import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { bankView, counted, fromBank, handEntered, livePending, pendingSpent } from './bankview';
import { budgetReport, categoryEntries, categorySpending, spendingByPerson } from './budget';
import { monthOf } from './dates';
import { applyImport, type ImportPayload } from './importer';
import { isCard, newLedger, setPeople, simpleTxn, updateAccount, upsertTransaction, type Ledger } from './ledger';

interface SfTxn { id: string; posted: number; transacted_at?: number; amount: string; description: string; payee?: string; pending?: boolean }
interface SfAccount { id: string; name: string; currency: string; org: { name: string }; transactions: SfTxn[] }

// The phone widget's own rules, taken from the script itself.
const script = readFileSync('scriptable/budget.js', 'utf8');
const rules = script.slice(script.indexOf('// ==== 计算规则：'), script.indexOf('// ==== 计算规则结束'));
const summarize = new Function(`${rules}; return summarize;`)() as
  (d: { accounts: SfAccount[] }, skip: string[], from: Date, to: Date) => { spent: number; pending: number };
const widget = (accounts: SfAccount[], y: number, m: number) => summarize({ accounts }, [], new Date(y, m - 1, 1), new Date(y, m, 1));

/** The same bank data as importer/import.mjs sends it to the app. */
const payload = (accounts: SfAccount[], fetchedAt: string): ImportPayload => ({
  v: 1, fetchedAt,
  accounts: accounts.map((a) => ({ id: a.id, name: a.name, org: a.org.name, currency: a.currency })),
  transactions: accounts.flatMap((a) => a.transactions.map((t) => ({
    ...(t.pending ? { pending: true } : {}), id: t.id, account: a.id, posted: t.posted,
    transactedAt: t.transacted_at ?? null, amount: t.amount, description: t.description, payee: t.payee,
  }))),
});
const at = (d: string) => new Date(`${d}T12:00:00`).getTime() / 1000;
const cents = (dollars: number) => Math.round(dollars * 100);
const total = (l: Ledger, month: string) => budgetReport(bankView(l), month).totalSpent;

const bank = (): SfAccount[] => [
  { id: 'c1', name: 'Freedom', currency: 'USD', org: { name: 'Chase' }, transactions: [
    { id: 'a', posted: at('2026-12-05'), amount: '-100.10', description: 'COSTCO WHSE' },
    { id: 'b', posted: at('2026-12-02'), transacted_at: at('2026-11-30'), amount: '-40.00', description: 'SHELL OIL' },
    { id: 'c', posted: at('2026-12-10'), amount: '500.00', description: 'AUTOMATIC PYMT', payee: 'Chase' },
    { id: 'd', posted: at('2026-12-11'), amount: '20.05', description: 'TARGET REFUND' },
    { id: 'e', posted: 0, transacted_at: at('2026-12-30'), amount: '-50.25', description: 'SQ *BLUE BOTTLE', pending: true },
    { id: 'f', posted: 0, transacted_at: at('2026-12-30'), amount: '300.00', description: 'Payment Thank You', pending: true },
  ] },
  { id: 'k1', name: 'Total Checking', currency: 'USD', org: { name: 'Chase' }, transactions: [
    { id: 'z', posted: at('2026-12-06'), amount: '-2850.00', description: 'RENT' },
  ] },
];

/** Made-up bank data: several accounts, pending charges, refunds and payments. */
const randomBank = (rnd: (n: number) => number): SfAccount[] => {
  const names = ['Freedom Unlimited', 'Gold Card', 'Discover it', 'Total Checking', 'Savings', 'Blue Cash (1234)', 'HSA', 'Quicksilver'];
  const texts = ['COSTCO', 'Payment Thank You-Mobile', 'AUTOPAY', 'AMZN MKTP', 'UBER', 'ONLINE TRANSFER', 'REFUND', 'PAYMENT FEE'];
  return names.slice(0, 1 + rnd(names.length)).map((name, i): SfAccount => ({
    id: `acc${i}`, name, currency: rnd(12) ? 'USD' : 'CAD', org: { name: ['Chase', 'American Express', 'Discover'][rnd(3)] },
    transactions: Array.from({ length: rnd(15) }, (_, j): SfTxn => {
      const day = at('2026-11-20') + rnd(50 * 86400), pending = !rnd(4);
      return { id: `t${j}`, posted: pending ? 0 : day, ...(pending || rnd(2) ? { transacted_at: day - rnd(3) * 86400 } : {}),
        amount: ((rnd(60000) - 45000) / 100).toFixed(2), description: texts[rnd(texts.length)], ...(rnd(2) ? { payee: texts[rnd(texts.length)] } : {}), pending };
    }),
  }));
};
const dice = (seed: number) => (n: number) => (seed = (seed * 48271) % 2147483647) % n;
const sum = (xs: Iterable<number>) => [...xs].reduce((s, x) => s + x, 0);

describe('one source of truth: the bank feed', () => {
  it('counts pending, skips payments, and matches the phone widget', () => {
    const { ledger } = applyImport(newLedger('2026-12-01'), payload(bank(), '2026-12-31T12:00:00Z'));
    expect(total(ledger, '2026-12')).toBe(10010 - 2005 + 5025);
    expect(pendingSpent(bankView(ledger), '2026-12')).toBe(5025);
    expect(cents(widget(bank(), 2026, 12).spent)).toBe(total(ledger, '2026-12'));
    expect(cents(widget(bank(), 2026, 11).spent)).toBe(total(ledger, '2026-11'));
  });

  it('leaves out entries made by hand, and the next import undoes edits to bank amounts', () => {
    let { ledger } = applyImport(newLedger('2026-12-01'), payload(bank(), '2026-12-31T12:00:00Z'));
    const before = total(ledger, '2026-12');
    ledger = upsertTransaction(ledger, simpleTxn({ date: '2026-12-20', payee: 'Cash', amount: 7700, card: 'Liabilities:CreditCard:Chase', category: 'Expenses:Other' }));
    expect(total(ledger, '2026-12')).toBe(before);
    expect(handEntered(ledger, '2026-12')).toBe(7700);

    const costco = ledger.transactions.find((t) => t.externalId === 'simplefin:c1:a')!;
    const card = costco.postings[1].account;
    ledger = upsertTransaction(ledger, { ...costco, flag: '*', date: '2026-11-05', postings: [{ account: 'Expenses:Gifts', amount: 1 }, { account: card, amount: -1 }] });
    expect(total(ledger, '2026-12')).not.toBe(before);
    ({ ledger } = applyImport(ledger, payload(bank(), '2026-12-31T18:00:00Z')));
    expect(total(ledger, '2026-12')).toBe(before);
    expect(ledger.transactions.find((t) => t.id === costco.id)).toMatchObject({ flag: '*', postings: [{ account: 'Expenses:Gifts', amount: 10010 }, { amount: -10010 }] });
  });

  it('keeps entries made by hand from before the bank feed', () => {
    let { ledger } = applyImport(newLedger('2026-10-01'), payload(bank(), '2026-12-31T12:00:00Z'));
    ledger = upsertTransaction(ledger, simpleTxn({ date: '2026-10-09', payee: 'Cash', amount: 1200, card: 'Liabilities:CreditCard:Chase', category: 'Expenses:Other' }));
    expect(total(ledger, '2026-10')).toBe(1200);
  });

  it('agrees with the phone widget on random bank data', () => {
    const rnd = dice(7);
    for (let run = 0; run < 200; run++) {
      const accounts = randomBank(rnd);
      const { ledger } = applyImport(newLedger('2026-11-01'), payload(accounts, '2027-01-10T12:00:00Z'));
      for (const [y, m] of [[2026, 11], [2026, 12], [2027, 1]]) {
        const month = `${y}-${String(m).padStart(2, '0')}`;
        const w = widget(accounts, y, m);
        expect([run, month, cents(w.spent), cents(w.pending)]).toEqual([run, month, total(ledger, month), pendingSpent(bankView(ledger), month)]);
      }
    }
  });

  it('drops the pending charges of a card that no longer arrives', () => {
    let { ledger } = applyImport(newLedger('2026-12-01'), payload(bank(), '2026-12-31T12:00:00Z'));
    expect(livePending(ledger)).toHaveLength(2);
    ({ ledger } = applyImport(ledger, payload([bank()[1]], '2027-01-05T12:00:00Z')));
    expect(livePending(ledger)).toEqual([]);
    expect(total(ledger, '2026-12')).toBe(10010 - 2005);
  });

  it('adds up to the same total by person, by category, by purchase and by day', () => {
    const rnd = dice(11);
    for (let run = 0; run < 80; run++) {
      let { ledger } = applyImport(newLedger('2026-11-01'), payload(randomBank(rnd), '2027-01-10T12:00:00Z'));
      ledger = ledger.accounts.filter((a) => isCard(a.name))
        .reduce((l, a, i) => updateAccount(l, a.name, { owner: ['Ana', 'Ben', undefined][i % 3] }), setPeople(ledger, ['Ana', 'Ben']));
      ledger = upsertTransaction(ledger, simpleTxn({ date: '2026-12-20', payee: 'Cash', amount: 7700, card: ledger.accounts.find((a) => isCard(a.name))!.name, category: 'Expenses:Other' }));
      const view = bankView(ledger);
      const counts = counted(ledger);
      for (const month of ['2026-11', '2026-12', '2027-01']) {
        const whole = total(ledger, month);
        const people = spendingByPerson(view, month);
        expect(sum(people.values())).toBe(whole);
        for (const person of [undefined, 'Ana', 'Ben']) {
          const rows = categorySpending(view, month, person);
          expect(sum(rows.map((r) => r.spent))).toBe(person ? people.get(person) ?? 0 : whole);
          for (const r of rows) {
            const list = categoryEntries(view, r.account, month, { person });
            expect(sum(list.map((e) => e.amount))).toBe(r.spent);
            expect(new Set(list.map((e) => e.t.id)).size).toBe(list.length);
          }
        }
        expect(sum(view.transactions.filter((t) => monthOf(t.date) === month).map((t) => counts.get(t.id) ?? 0))).toBe(whole);
      }
      // Payments never count. An entry by hand counts only while there is no bank data yet.
      const bankStart = ledger.transactions.filter(fromBank).map((t) => t.date).sort()[0];
      expect(ledger.transactions.filter((t) => counts.has(t.id) && t.payee === 'Card payment')).toEqual([]);
      expect(ledger.transactions.some((t) => counts.has(t.id) && t.payee === 'Cash')).toBe(!bankStart || '2026-12-20' < bankStart);
    }
  });
});
