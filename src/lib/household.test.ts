// Months of a made-up household: two people, several cards, payments, refunds and repeats, while cards are
// connected again or twice, miss in a file, and two phones each read and enter things. After every sync each
// card has to match its bank to the cent, with every purchase once. `SEEDS=100` tries more of them.
import { describe, expect, it } from 'vitest';
import { cardBalances } from './balances';
import { toBeancount } from './beancount';
import { addDays } from './dates';
import { applyImport, type ImportPayload } from './importer';
import { newId, newLedger, upsertTransaction, type Ledger } from './ledger';
import { mergeLedgers } from './merge';
import { settleBooks } from './settle';
import { FakeBank, beanCheck, hasBeanCheck } from './testing';

const SHOPS: Array<[string, number]> = [
  ['COSTCO WHSE #0423', 180], ['SHELL OIL 5742', 60], ['SAFEWAY #1211', 90], ['BLUE BOTTLE COFFEE', 7], ['TARGET 00012', 70],
  ['TRADER JOES #77', 80], ['CHIPOTLE 1523', 15], ['AMZN MKTP US*2K4', 45], ['UBER *TRIP', 25], ['NETFLIX.COM', 15.49], ['SQ *NOODLE HOUSE', 40],
];
const START = '2026-08-01';
const DAYS = 110;

/** The same throws every time for one seed. */
function dice(seed: number) {
  let s = seed * 7919 + 1;
  return (n: number) => {
    s = (s * 48271) % 2147483647;
    return s % n;
  };
}
type Dice = ReturnType<typeof dice>;

function household(roll: Dice, digits: boolean): FakeBank {
  const card = (id: string, name: string, last: string, org: string) => ({ id, card: id, name: digits ? `${name} (${last})` : name, org });
  const bank = new FakeBank([
    card('f1', 'Chase Freedom', '1234', 'Chase Bank'), card('f2', 'Chase Freedom', '5678', 'Chase Bank'),
    card('s1', 'Chase Sapphire Preferred', '9012', 'Chase Bank'), card('d1', 'Discover it Card', '3456', 'Discover Credit Card'),
    card('g1', 'American Express Gold Card', '71005', 'American Express'),
  ], { f1: 120_00, f2: 0, s1: 2345_67, d1: 15_01, g1: 800_00 });
  for (let n = 0; n < DAYS; n++) {
    const day = addDays(START, n);
    for (const { card: c } of bank.connections) {
      for (let k = roll(4); k > 0; k--) {
        const [name, usual] = SHOPS[roll(SHOPS.length)];
        const dollars = usual < 20 ? usual : Math.round(usual * (50 + roll(100))) / 100;
        const b = bank.buy(c, day, dollars, name, addDays(day, roll(4)));
        if (roll(12) === 0) bank.buy(c, day, dollars, name, b.posted); // the same thing twice
        if (roll(25) === 0) bank.buy(c, addDays(day, 2), -dollars, name, addDays(day, 4)); // returned
      }
      if (n % 30 === 20) bank.buy(c, day, -Math.max(1, bank.balance(c, day) / 100), 'AUTOMATIC PAYMENT - THANK YOU');
    }
  }
  return bank;
}

/** Something happens to one bank's login. */
function change(bank: FakeBank, roll: Dice, n: number): string {
  const all = bank.connections;
  const org = all[roll(all.length)].org.split(' ')[0];
  const mine = all.filter((c) => c.org.startsWith(org));
  const names = [...new Set(mine.map((c) => c.org))];
  const again = mine.map((c) => ({ ...c, id: `${c.card}x${n}`, org: `${c.org.replace(/ [0-9]+$/, '')} ${n}` }));
  if (names.length > 1) {
    const out = names[roll(names.length)];
    bank.connections = all.filter((c) => c.org !== out);
    return `${out} taken out`;
  }
  if (roll(2)) {
    bank.connections = [...all.filter((c) => !mine.includes(c)), ...again];
    return `${org} connected again`;
  }
  bank.connections = roll(2) ? [...all, ...again] : [...again, ...all];
  return `${org} connected twice`;
}

const read = (l: Ledger, ...files: ImportPayload[]) => settleBooks(files.reduce((x, f) => applyImport(x, f).ledger, l));

/** What is wrong with the ledger, as text that says where to look. */
function wrong(l: Ledger, bank: FakeBank, since: Map<string, string>, until: Map<string, string>): string[] {
  const out: string[] = [];
  const used = new Map<string, string>();
  for (const card of new Set(bank.connections.map((c) => c.card))) {
    const feeds = bank.connections.filter((c) => c.card === card).map((c) => l.importAccounts?.[c.id]).filter((a) => !!a);
    if (!feeds.length) continue; // hasn't arrived yet
    const accounts = new Set(feeds.map((a) => a.account ?? a.copyOf ?? 'none'));
    if (accounts.size !== 1) { out.push(`${card} is on ${[...accounts].join(' and ')}`); continue; }
    const [account] = accounts;
    if (used.has(account)) out.push(`${card} and ${used.get(account)} are both on ${account}`);
    used.set(account, card);
    const check = cardBalances(l).find((c) => c.account.name === account)?.bank;
    if (check?.status !== 'match') out.push(`${card}: ${JSON.stringify(check)}`);
    const due = bank.bought.filter((b) => b.card === card && b.posted >= since.get(card)! && b.posted <= until.get(card)!).map((b) => `${b.date} ${-b.cents}`);
    const extra = l.transactions.filter((t) => t.externalId?.startsWith('simplefin:') && t.postings.some((p) => p.account === account))
      .filter((t) => {
        const i = due.indexOf(`${t.date} ${t.postings.find((p) => p.account === account)!.amount}`);
        return i < 0 || !due.splice(i, 1);
      });
    if (due.length || extra.length) out.push(`${card}: missing ${due.join(', ')}; extra ${extra.map((t) => `${t.date} ${t.externalId}`).join(', ')}`);
  }
  return out;
}

describe('a household over some months', () => {
  for (let seed = 1; seed <= Number(process.env.SEEDS ?? 6); seed++) {
    it(`always matches the bank (${seed})`, () => {
      const roll = dice(seed);
      const bank = household(roll, seed % 2 === 0);
      let a = newLedger(addDays(START, 20)), b = a, older = a; // two phones, and a copy that one of them kept for long
      const happened: string[] = [];
      const since = new Map<string, string>(), until = new Map<string, string>();
      for (let n = 20; n < DAYS; n++) {
        const day = addDays(START, n);
        if (n > 30 && roll(12) === 0) happened.push(`${day} ${change(bank, roll, n)}`);
        if (roll(4) === 0) { // entered by hand before the bank lists it
          const x = bank.bought.find((p) => p.date === day && p.posted > day && p.cents > 0);
          const account = bank.connections.map((c) => (c.card === x?.card ? a.importAccounts?.[c.id]?.account : null)).find(Boolean);
          if (x && account) {
            b = upsertTransaction(b, {
              id: newId(), date: day, flag: '*', payee: x.text.slice(0, 6), narration: '', tags: [], source: 'manual',
              postings: [{ account: 'Expenses:Gifts', amount: x.cents }, { account, amount: -x.cents }],
            });
          }
        }
        if (roll(7) === 0) continue; // no file that day
        const days = roll(5) === 0 ? 45 : 10;
        let file = bank.file(day, days);
        const missing = roll(8) === 0 ? bank.connections[roll(bank.connections.length)].id : '';
        file = { ...file, accounts: file.accounts.filter((x) => x.id !== missing), transactions: file.transactions.filter((t) => t.account !== missing) };
        const files = missing || roll(3) ? [file] : [file, bank.file(day, 10, '22:00')];
        for (const c of bank.connections.filter((x) => x.id !== missing)) {
          const from = addDays(day, -days);
          if (from < (since.get(c.card) ?? '9999')) since.set(c.card, from);
          until.set(c.card, day);
        }
        if (roll(2)) a = read(mergeLedgers(a, b), ...files); else b = read(mergeLedgers(b, a), ...files);
        if (roll(4) === 0) { a = read(a, ...files); b = read(b, ...files); } // both read them at once
        if (roll(20) === 0) b = mergeLedgers(b, older);
        a = settleBooks(mergeLedgers(a, b));
        if (roll(20) === 0) older = a;
        expect(wrong(a, bank, since, until), `${day}, after: ${happened.join('; ') || 'nothing special'}`).toEqual([]);
        expect(settleBooks(a)).toBe(a);
      }
      if (hasBeanCheck) expect(beanCheck(toBeancount(a))).toEqual([]);
    }, 60_000);
  }
});
