import { describe, expect, it } from 'vitest';
import { adjustToBank, cardBalances, lookAlikes } from './balances';
import { fromBeancount, toBeancount } from './beancount';
import { applyImport, type ImportPayload } from './importer';
import { deleteTransaction, newLedger } from './ledger';
import { settleBooks } from './settle';
import { beanCheck, hasBeanCheck } from './testing';

const unix = (d: string) => Date.parse(`${d}T18:00:00Z`) / 1000;
const CHASE = 'Liabilities:CreditCard:Chase';

function payload(fetchedAt: string, balance: string, txns: ImportPayload['transactions'], pending = '0.00'): ImportPayload {
  return {
    v: 1, fetchedAt,
    accounts: [{ id: 'c1', name: 'Sapphire', org: 'Chase', currency: 'USD', balance, balanceDate: unix(fetchedAt.slice(0, 10)), pending }],
    transactions: txns,
  };
}
const t1 = { id: 'a', account: 'c1', posted: unix('2026-10-02'), amount: '-40.00', description: 'SHELL' };
const t2 = { id: 'b', account: 'c1', posted: unix('2026-10-05'), amount: '-60.00', description: 'COSTCO' };
const t3 = { id: 'c', account: 'c1', posted: unix('2026-10-08'), amount: '-25.00', description: 'TARGET' };

function chase(l: Parameters<typeof cardBalances>[0]) {
  return cardBalances(l).find((c) => c.account.name === CHASE)!;
}

describe('card balances', () => {
  it('adds a starting balance so the first check matches, then catches a missing transaction', () => {
    // Bank says you owe 1,100.00; the 30-day history only explains 100.00 of it.
    let ledger = settleBooks(applyImport(newLedger('2026-10-01'), payload('2026-10-06T11:00:00Z', '-1100.00', [t1, t2])).ledger);
    const opening = ledger.transactions.find((t) => t.payee === 'Starting balance')!;
    expect(opening.date).toBe('2026-10-01');
    expect(opening.postings).toEqual([
      { account: CHASE, amount: -100000 },
      { account: 'Equity:Opening-Balances', amount: 100000 },
    ]);
    expect(chase(ledger)).toMatchObject({ owed: 110000, bank: { owed: 110000, status: 'match', difference: 0 } });

    // A week later: new purchase arrives, bank agrees.
    ledger = settleBooks(applyImport(ledger, payload('2026-10-14T11:00:00Z', '-1125.00', [t1, t2, t3])).ledger);
    expect(chase(ledger).bank!.status).toBe('match');
    expect(ledger.transactions.filter((t) => t.payee === 'Starting balance')).toHaveLength(1);

    // Someone deletes a real purchase by mistake: the check flags it.
    const costco = ledger.transactions.find((t) => t.payee === 'Costco')!;
    const broken = deleteTransaction(ledger, costco.id);
    expect(chase(broken).bank).toMatchObject({ status: 'mismatch', difference: 6000 });

    // Adjusting books the difference and the check passes again.
    const fixed = adjustToBank(broken, chase(broken));
    expect(chase(fixed).bank!.status).toBe('match');
    expect(fixed.transactions.some((t) => t.payee === 'Balance adjustment')).toBe(true);
  });

  it('corrects the starting balance of a card that never matched, rather than booking an adjustment', () => {
    const { ledger } = applyImport(newLedger('2026-10-01'), payload('2026-10-06T11:00:00Z', '-1100.00', [t1, t2]));
    const broken = deleteTransaction(ledger, ledger.transactions.find((t) => t.payee === 'Costco')!.id);
    const fixed = adjustToBank(broken, chase(broken));
    expect(chase(fixed).bank!.status).toBe('match');
    expect(fixed.transactions.map((t) => t.payee).sort()).toEqual(['Shell', 'Starting balance']);
  });

  it('explains a difference that equals pending charges', () => {
    let { ledger } = applyImport(newLedger('2026-10-01'), payload('2026-10-06T11:00:00Z', '-100.00', [t1, t2]));
    ledger = applyImport(ledger, payload('2026-10-07T11:00:00Z', '-112.00', [t1, t2], '-12.00')).ledger;
    expect(chase(ledger).bank).toMatchObject({ status: 'pending', difference: 1200 });
  });

  it('exports balance checks that bean-check accepts, and reads them back', () => {
    const { ledger } = applyImport(newLedger('2026-10-01'), payload('2026-10-06T11:00:00Z', '-1100.00', [t1, t2]));
    const text = toBeancount(ledger);
    expect(text).toContain('2026-10-07 balance Liabilities:CreditCard:Chase  -1100.00 USD');
    expect(fromBeancount(text).bankBalances![CHASE]).toMatchObject({ amount: -110000, asOf: '2026-10-06' });
    if (hasBeanCheck) expect(beanCheck(text)).toEqual([]);
  });
});

describe('two purchases that look exactly alike', () => {
  const coffee = (id: string) => ({ id, account: 'c1', posted: unix('2026-10-09'), amount: '-6.75', description: 'BLUE BOTTLE COFFEE' });
  const first = ['2026-10-03', '2026-10-11'].reduce((l, day) => settleBooks(applyImport(l, payload(`${day}T18:00:00Z`, '-40.00', [t1])).ledger), newLedger('2026-10-01'));
  const next = (balance: string) => settleBooks(applyImport(first, payload('2026-10-12T18:00:00Z', balance, [t1, coffee('x'), coffee('y')])).ledger);
  const alike = (l: ReturnType<typeof next>) => [...lookAlikes(l, cardBalances(l))].map(([id, a]) => [l.transactions.find((t) => t.id === id)!.externalId, a]);

  it('are real when the card matches the bank, and look like a mistake when it does not', () => {
    expect(alike(next('-53.50'))).toEqual([['simplefin:c1:x', { count: 2, real: true }], ['simplefin:c1:y', { count: 2, real: true }]]);
    expect(alike(next('-60.00')).map(([, a]) => a)).toEqual([{ count: 2, real: false }, { count: 2, real: false }]);
  });

  it('are left alone on a card the bank gives no balance for', () => {
    const file = payload('2026-10-10T18:00:00Z', '0.00', [t1, coffee('x'), coffee('y')]);
    const bare = { ...file, accounts: [{ id: 'c1', name: 'Sapphire', org: 'Chase', currency: 'USD' }] };
    expect(alike(settleBooks(applyImport(newLedger('2026-10-01'), bare).ledger))).toEqual([]);
  });
});

describe('start over and balances', () => {
  it('clears balances on both phones so a new starting balance is set', async () => {
    const { startOver } = await import('./ledger');
    const { mergeLedgers } = await import('./merge');
    const { ledger: before } = applyImport(newLedger('2026-10-01'), payload('2026-10-06T11:00:00Z', '-1100.00', [t1, t2]));
    await new Promise((r) => setTimeout(r, 5));
    const fresh = startOver(before);
    const merged = mergeLedgers(before, fresh); // the other phone still has the old balances
    expect(merged.bankBalances ?? {}).toEqual({});
    const again = applyImport(merged, payload('2026-10-09T11:00:00Z', '-1125.00', [t1, t2, t3])).ledger;
    expect(again.transactions.filter((t) => t.payee === 'Starting balance')).toHaveLength(1);
    expect(chase(again).bank!.status).toBe('match');
  });
});
