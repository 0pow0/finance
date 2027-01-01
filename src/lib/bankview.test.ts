import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cardBalances } from './balances';
import { bankView, counted, fromBank, handEntered, livePending, pendingSpent } from './bankview';
import { budgetReport, categoryEntries, categorySpending, spendingByPerson } from './budget';
import { addDays, monthOf } from './dates';
import { applyImport, type ImportPayload } from './importer';
import { isCard, newLedger, setPeople, simpleTxn, updateAccount, upsertTransaction, type Ledger } from './ledger';
import { questions } from './questions';
import { settleBooks } from './settle';
import { FakeBank } from './testing';

interface SfTxn { id: string; posted: number; transacted_at?: number; amount: string; description: string; payee?: string; pending?: boolean }
interface SfAccount { id: string; name: string; currency: string; org: { name: string }; transactions: SfTxn[]; balance?: string; 'balance-date'?: number }

// The phone widget's own rules, taken from the script itself.
const script = readFileSync('scriptable/budget.js', 'utf8');
const rules = script.slice(script.indexOf('// ==== 计算规则：'), script.indexOf('// ==== 计算规则结束'));
const summarize = new Function(`${rules}; return summarize;`)() as
  (d: { accounts: SfAccount[] }, skip: string[], from: Date, to: Date) => { spent: number; pending: number; cards: Array<[string, number]> };
const widget = (accounts: SfAccount[], y: number, m: number) => summarize({ accounts }, [], new Date(y, m - 1, 1), new Date(y, m, 1));

/** The same bank data as importer/import.mjs sends it to the app. */
const payload = (accounts: SfAccount[], fetchedAt: string): ImportPayload => ({
  v: 1, fetchedAt,
  accounts: accounts.map((a) => ({ id: a.id, name: a.name, org: a.org.name, currency: a.currency, balance: a.balance, balanceDate: a['balance-date'] })),
  transactions: accounts.flatMap((a) => a.transactions.map((t) => ({
    ...(t.pending ? { pending: true } : {}), id: t.id, account: a.id, posted: t.posted,
    transactedAt: t.transacted_at ?? null, amount: t.amount, description: t.description, payee: t.payee,
  }))),
});
/** And back again. */
const simplefin = (p: ImportPayload): SfAccount[] => p.accounts.map((a) => ({
  id: a.id, name: a.name, currency: a.currency, org: { name: a.org }, balance: a.balance, 'balance-date': a.balanceDate ?? undefined,
  transactions: p.transactions.filter((t) => t.account === a.id).map((t) => ({
    id: t.id, posted: t.posted, transacted_at: t.transactedAt ?? undefined, amount: t.amount, description: t.description, payee: t.payee, pending: t.pending,
  })),
}));
const at = (d: string) => new Date(`${d}T12:00:00`).getTime() / 1000;
const cents = (dollars: number) => Math.round(dollars * 100);
/** What each card spent in a month, largest first. */
function byCard(l: Ledger, month: string): number[] {
  const counts = counted(l), cards = new Map<string, number>();
  for (const t of bankView(l).transactions) {
    const card = t.postings.find((p) => isCard(p.account))?.account;
    if (card && monthOf(t.date) === month) cards.set(card, (cards.get(card) ?? 0) + (counts.get(t.id) ?? 0));
  }
  return [...cards.values()].filter(Boolean).sort((x, y) => y - x);
}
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

  it('agrees with the phone widget when accounts are connected twice, one of them with old data or a shorter history', () => {
    const rnd = dice(23);
    const now = at('2027-01-10');
    let twice = 0;
    for (let run = 0; run < 200; run++) {
      const accounts = randomBank(rnd).flatMap((a): SfAccount[] => {
        const one = { ...a, balance: String(-rnd(3) * 50.25), 'balance-date': now };
        if (rnd(2)) return [one];
        twice++;
        const until = rnd(2) ? now - rnd(40 * 86400) : now, since = rnd(2) ? now - rnd(50 * 86400) : 0;
        const transactions = a.transactions.filter((t) => (t.transacted_at ?? t.posted) <= until && (t.pending || t.posted >= since))
          .map((t) => ({ ...t, id: `x${t.id}`, ...(t.posted > until ? { posted: 0, pending: true } : {}) }));
        const other = { ...one, id: `${a.id}x`, org: { name: `${a.org.name}${rnd(2) ? ' Ana' : ''}` }, 'balance-date': until, transactions };
        return rnd(2) ? [one, other] : [other, one];
      });
      const ledger = settleBooks(applyImport(newLedger('2026-11-01'), payload(accounts, '2027-01-10T20:00:00Z')).ledger);
      for (const [y, m] of [[2026, 11], [2026, 12], [2027, 1]]) {
        const month = `${y}-${String(m).padStart(2, '0')}`;
        const w = widget(accounts, y, m);
        expect([run, month, cents(w.spent), cents(w.pending)]).toEqual([run, month, total(ledger, month), pendingSpent(bankView(ledger), month)]);
      }
    }
    expect(twice).toBeGreaterThan(300);
  });

  it('tells two people with the same card apart in the phone widget', () => {
    const card = (id: string, login: string, spent: string): SfAccount => ({ id, name: 'Freedom', currency: 'USD', org: { name: login }, transactions: [{ id, posted: at('2026-12-05'), amount: spent, description: 'COSTCO' }] });
    const other = { ...card('g', 'American Express', '-7.00'), name: 'Gold Card' };
    expect(widget([card('a', 'Chase Bank Ana', '-10.00'), card('b', 'Chase Bank Ben', '-30.00'), other], 2026, 12).cards)
      .toEqual([['Ben · Freedom', 30], ['Ana · Freedom', 10], ['Gold Card', 7]]);
  });

  it('agrees with the phone widget day after day, while cards are added, connected again or twice, or need attention', () => {
    let right = 0;
    for (let seed = 1; seed <= 15; seed++) {
      const rnd = dice(seed * 7919);
      const START = '2026-10-01', names = [['Freedom (1234)', 'Freedom (5678)'], ['Freedom', 'Freedom']][rnd(2)];
      const bank = new FakeBank([
        { id: 'a', card: 'a', name: names[0], org: 'Chase Bank Ana' },
        { id: 'b', card: 'b', name: names[1], org: 'Chase Bank Ben' },
      ], { a: 12000, b: 0, c: 4550 });
      const added = rnd(45);   // the day a third card is connected, with purchases from before
      let l = newLedger(START);
      for (let n = 0; n < 75; n++) {
        const today = addDays(START, n);
        for (const card of ['a', 'b', 'c']) {
          for (let k = rnd(card === 'c' ? 9 : 3); k > 0 && k < 3; k--) bank.buy(card, today, (rnd(20000) + 100) / 100, 'COSTCO', addDays(today, rnd(4)));
          if (!rnd(30)) bank.buy(card, today, -(rnd(20000) + 100) / 100, 'AUTOPAY PAYMENT', addDays(today, 1));
        }
        if (n === added) bank.connections.push({ id: 'c', card: 'c', name: 'Gold Card', org: 'American Express' });
        const i = rnd(bank.connections.length), one = bank.connections[i];
        if (!rnd(12)) bank.stuck[one.id] = today;
        else if (!rnd(12)) bank.stuck = {};
        else if (!rnd(15)) {
          const again = { ...one, id: `${one.card}${n}` };
          if (rnd(2)) bank.connections.splice(i, 1, again);
          else bank.connections.push(again);
        }
        const file = bank.file(today, 45);
        l = settleBooks(applyImport(l, file).ledger);
        const month = monthOf(today), w = widget(simplefin(file), +month.slice(0, 4), +month.slice(5));
        expect([seed, today, cents(w.spent), cents(w.pending)]).toEqual([seed, today, total(l, month), pendingSpent(bankView(l), month)]);
        expect([seed, today, ...w.cards.map(([, spent]) => cents(spent)).filter(Boolean)]).toEqual([seed, today, ...byCard(l, month)]);
        // And both are what the bank really has, unless a card has no working connection or the app still has to ask.
        const live = ['a', 'b', 'c'].every((card) => bank.connections.some((c) => c.card === card && (bank.stuck[c.id] ?? today) === today));
        if (live && !questions(l, cardBalances(l)).length) {
          right++;
          expect([seed, today, total(l, month)]).toEqual([seed, today, sum(bank.bought.filter((x) => monthOf(x.date) === month && x.cents > 0).map((x) => x.cents))]);
        }
      }
    }
    expect(right).toBeGreaterThan(500);
  }, 60_000);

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
