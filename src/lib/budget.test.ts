import { describe, expect, it } from 'vitest';
import { budgetFor, budgetReport, categoryEntries, categorySpending, spendingByCard, spendingByPerson, usualSpending } from './budget';
import {
  ALL_SPENDING, SHARED, addAccount, newLedger, renamePerson, setBudget, setPeople, simpleTxn, updateAccount, upsertTransaction, type Ledger,
} from './ledger';

const CARD = 'Liabilities:CreditCard:Chase';
const GROC = 'Expenses:Food:Groceries';
const DINE = 'Expenses:Food:Dining';

function spend(l: Ledger, date: string, category: string, cents: number): Ledger {
  return upsertTransaction(l, simpleTxn({ date, payee: 'x', amount: cents, card: CARD, category }));
}

describe('budgets', () => {
  it('rolls leftover and overspending into the next month', () => {
    let l = newLedger('2026-01-01');
    l = setBudget(l, { account: GROC, from: '2026-01', amount: 50000, mode: 'rollover' });
    l = spend(l, '2026-01-10', GROC, 40000); // $100 left
    l = spend(l, '2026-02-10', GROC, 70000); // 500 + 100 - 700 = -100
    const jan = budgetReport(l, '2026-01').rows[0];
    expect(jan).toMatchObject({ assigned: 50000, carried: 0, spent: 40000, remaining: 10000 });
    const feb = budgetReport(l, '2026-02').rows[0];
    expect(feb).toMatchObject({ carried: 10000, available: 60000, spent: 70000, remaining: -10000 });
    const mar = budgetReport(l, '2026-03').rows[0];
    expect(mar).toMatchObject({ carried: -10000, available: 40000, spent: 0 });
  });

  it('fixed mode does not carry over, and switching modes takes effect from that month', () => {
    let l = newLedger('2026-01-01');
    l = setBudget(l, { account: GROC, from: '2026-01', amount: 50000, mode: 'fixed' });
    l = spend(l, '2026-01-10', GROC, 10000);
    expect(budgetReport(l, '2026-02').rows[0]).toMatchObject({ carried: 0, available: 50000 });

    l = setBudget(l, { account: GROC, from: '2026-02', amount: 60000, mode: 'rollover' });
    // Jan was fixed, so nothing carries into Feb even though Feb is rollover.
    expect(budgetReport(l, '2026-02').rows[0]).toMatchObject({ carried: 0, assigned: 60000 });
    expect(budgetReport(l, '2026-03').rows[0]).toMatchObject({ carried: 60000, available: 120000 });
  });

  it('counts refunds and reports unbudgeted spending without double counting', () => {
    let l = newLedger('2026-01-01');
    l = setBudget(l, { account: 'Expenses:Food', from: '2026-01', amount: 80000, mode: 'fixed' });
    l = setBudget(l, { account: GROC, from: '2026-01', amount: 50000, mode: 'fixed' });
    l = spend(l, '2026-01-02', GROC, 20000);
    l = spend(l, '2026-01-03', GROC, -5000); // refund
    l = spend(l, '2026-01-04', DINE, 3000);
    l = spend(l, '2026-01-05', 'Expenses:Travel', 9000);
    const r = budgetReport(l, '2026-01');
    expect(r.rows.find((x) => x.account === GROC)!.spent).toBe(15000);
    expect(r.rows.find((x) => x.account === 'Expenses:Food')!.spent).toBe(18000);
    expect(r.unbudgeted).toEqual([{ account: 'Expenses:Travel', spent: 9000 }]);
    expect(r.totalSpent).toBe(27000);
    expect(r.totalAvailable).toBe(80000); // parent only, children are inside it
  });

  it('hides months before a budget starts', () => {
    let l = newLedger('2026-01-01');
    l = setBudget(l, { account: GROC, from: '2026-03', amount: 100, mode: 'fixed' });
    expect(budgetReport(l, '2026-02').rows).toHaveLength(0);
  });
});


describe('the budget for all spending', () => {
  const start = () => {
    let l = setBudget(newLedger('2026-01-01'), { account: ALL_SPENDING, from: '2026-01', amount: 300000, mode: 'fixed' });
    l = spend(l, '2026-01-05', GROC, 40000);
    l = spend(l, '2026-01-06', DINE, 15000);
    return spend(l, '2026-01-07', 'Expenses:Shopping:General', -5000); // a refund
  };

  it('counts every category, and leaves the lists of the categories as they are', () => {
    const l = setBudget(start(), { account: GROC, from: '2026-01', amount: 50000, mode: 'fixed' });
    const report = budgetReport(l, '2026-01');
    expect(report.total).toMatchObject({ assigned: 300000, available: 300000, spent: 50000, remaining: 250000 });
    expect(report.total!.spent).toBe(report.totalSpent);
    expect(report.rows.map((r) => r.account)).toEqual([GROC]);
    expect(report.totalAvailable).toBe(50000);
    expect(report.unbudgeted).toEqual([
      { account: DINE, spent: 15000 }, { account: 'Expenses:Shopping:General', spent: -5000 },
    ]);
    expect(categoryEntries(l, ALL_SPENDING, '2026-01', { sub: true })).toHaveLength(3);
  });

  it('is there only from its first month until it is stopped', () => {
    let l = setBudget(start(), { account: ALL_SPENDING, from: '2026-03', amount: 0, mode: 'fixed' });
    l = spend(l, '2026-03-02', GROC, 1000);
    expect(budgetReport(l, '2025-12').total).toBeUndefined();
    expect(budgetReport(l, '2026-02').total).toMatchObject({ spent: 0, remaining: 300000 });
    expect(budgetReport(l, '2026-03').total).toBeUndefined();
  });
});

describe('a stopped budget', () => {
  it('no longer counts, also in a month with spending, and can be set again', () => {
    let l = setBudget(newLedger('2026-01-01'), { account: GROC, from: '2026-01', amount: 50000, mode: 'rollover' });
    l = setBudget(l, { account: GROC, from: '2026-02', amount: 0, mode: 'fixed' });
    l = spend(l, '2026-02-10', GROC, 7000);
    const feb = budgetReport(l, '2026-02');
    expect(feb.rows).toEqual([]);
    expect(feb.totalAvailable).toBe(0);
    expect(feb.unbudgeted).toEqual([{ account: GROC, spent: 7000 }]);
    expect(budgetFor(l.budgets, GROC, '2026-02')).toBeUndefined();

    l = setBudget(l, { account: GROC, from: '2026-03', amount: 60000, mode: 'rollover' });
    // What was left in January is gone: the budget was stopped in between.
    expect(budgetReport(l, '2026-03').rows).toMatchObject([{ assigned: 60000, carried: 0 }]);
  });
});

describe('what a month usually costs', () => {
  it('is the average of up to three months before it', () => {
    let l = newLedger('2026-01-01');
    expect(usualSpending(l, '2026-04')(GROC)).toBe(0);
    l = spend(l, '2025-12-31', GROC, 999999); // too long ago
    l = spend(l, '2026-02-10', GROC, 30000);
    l = spend(l, '2026-03-10', DINE, 9000); // a month without groceries counts too
    l = spend(l, '2026-04-01', GROC, 888888); // the month itself doesn't
    const usual = usualSpending(l, '2026-04');
    expect(usual(GROC)).toBe(15000);
    expect(usual('Expenses:Food')).toBe(19500);
    expect(usual(ALL_SPENDING)).toBe(19500);
  });
});

describe('per-person spending', () => {
  it('splits spending by card, and together that is the spending of the month', () => {
    const joint = 'Liabilities:CreditCard:Joint';
    let l = addAccount(newLedger('2026-10-01'), joint, 'Joint card', '2026-10-01');
    const buy = (date: string, card: string, c: number) =>
      (l = upsertTransaction(l, simpleTxn({ date, payee: 'x', amount: c, card, category: GROC })));
    buy('2026-10-05', CARD, 5000);
    buy('2026-10-06', CARD, -1000); // refund
    buy('2026-10-07', joint, 9000);
    buy('2026-10-08', 'Assets:Cash', 700);
    buy('2026-11-01', CARD, 300);

    const by = spendingByCard(l, '2026-10');
    expect(Object.fromEntries(by)).toEqual({ [CARD]: 4000, [joint]: 9000, '': 700 });
    expect([...by.values()].reduce((a, b) => a + b, 0)).toBe(budgetReport(l, '2026-10').totalSpent);
  });

  it('splits spending by card owner', () => {
    let l = setPeople(newLedger('2026-10-01'), ['Rui', 'Ziqi']);
    l = addAccount(l, 'Liabilities:CreditCard:Joint', 'Joint card', '2026-10-01');
    l = updateAccount(l, 'Liabilities:CreditCard:Chase', { owner: 'Rui' });
    l = updateAccount(l, 'Liabilities:CreditCard:Amex', { owner: 'Ziqi' });
    l = updateAccount(l, 'Liabilities:CreditCard:Joint', { owner: SHARED });
    const buy = (card: string, cat: string, c: number) =>
      (l = upsertTransaction(l, simpleTxn({ date: '2026-10-05', payee: 'x', amount: c, card, category: cat })));
    buy('Liabilities:CreditCard:Chase', GROC, 5000);
    buy('Liabilities:CreditCard:Chase', DINE, 2000);
    buy('Liabilities:CreditCard:Amex', GROC, 3000);
    buy('Liabilities:CreditCard:Amex', GROC, -1000); // refund
    buy('Liabilities:CreditCard:Joint', 'Expenses:Travel', 9000);

    const by = spendingByPerson(l, '2026-10');
    expect(Object.fromEntries(by)).toEqual({ Rui: 7000, Ziqi: 2000, Shared: 9000 });
    expect(categorySpending(l, '2026-10', 'Ziqi')).toEqual([{ account: GROC, spent: 2000 }]);
    expect(categorySpending(l, '2026-10').map((x) => x.account)).toEqual(['Expenses:Travel', GROC, DINE]);

    const renamed = renamePerson(l, 'Ziqi', 'Ziqi W');
    expect(renamed.people).toEqual(['Rui', 'Ziqi W']);
    expect(spendingByPerson(renamed, '2026-10').get('Ziqi W')).toBe(2000);
  });
});
