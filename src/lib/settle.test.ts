import { afterEach, describe, expect, it, vi } from 'vitest';
import { adjustToBank, cardBalances, setOpening } from './balances';
import { counted } from './bankview';
import { fromBeancount, toBeancount } from './beancount';
import { countedOnce, keepApart, shortTitle } from './cards';
import { addDays } from './dates';
import { on } from './doubles';
import { applyImport, type ImportPayload } from './importer';
import { deleteTransaction, newLedger, setPeople, simpleTxn, startOver, updateAccount, upsertTransaction, type Ledger, type Transaction } from './ledger';
import { keepTogether, questions, takeApart } from './questions';
import { cardChecks, keep, putBack, resolve, settleBooks, suspects, together, unsure } from './settle';
import { FakeBank, beanCheck, hasBeanCheck } from './testing';

const read = (l: Ledger, ...files: ImportPayload[]) => settleBooks(files.reduce((x, f) => applyImport(x, f).ledger, l));
const purchases = (l: Ledger) => l.transactions.filter((t) => t.externalId?.startsWith('simplefin:'));
const START = '2026-10-01';
const D = (n: number) => addDays(START, n);
const SHOPS = ['COSTCO WHSE #0423', 'SHELL OIL 5742', 'SAFEWAY #1211', 'BLUE BOTTLE COFFEE', 'TARGET 00012', 'TRADER JOES #77'];

const conn = (id: string, card: string, name: string, org = 'Chase Bank') => ({ id, card, name, org });
function shop(bank: FakeBank, card: string, from: number, to: number, seed = 1) {
  for (let n = from; n <= to; n++) bank.buy(card, D(n), 3 + ((n * 37 + seed * 101) % 90) * 1.01, SHOPS[(n + seed) % SHOPS.length], D(n + 1));
}
/** The app and the real bean-check agree on which cards are off. */
function expectOff(l: Ledger, off: string[]) {
  expect(cardChecks(l).filter((c) => c.bank?.status === 'mismatch').map((c) => c.account.label).sort()).toEqual([...off].sort());
  if (hasBeanCheck) expect(beanCheck(toBeancount(l))).toHaveLength(off.length);
}
const open = (l: Ledger) => l.accounts.filter((a) => a.name.startsWith('Liabilities:') && !a.deleted && !a.closed && cardBalances(l).some((c) => c.account.name === a.name));

describe('one bank login connected twice at the same time', () => {
  function twice() {
    const bank = new FakeBank([conn('a1', 'freedom', 'Chase Freedom (1234)'), conn('a2', 'sapphire', 'Chase Sapphire (9876)')], { freedom: 20000, sapphire: 310055 });
    shop(bank, 'freedom', 1, 25);
    shop(bank, 'sapphire', 1, 25, 2);
    return bank;
  }
  const second = [conn('b1', 'freedom', 'Chase Freedom (1234)', 'Chase Bank Ana'), conn('b2', 'sapphire', 'Chase Sapphire (9876)', 'Chase Bank Ana')];

  it('shows each card once, and all match', () => {
    const bank = twice();
    let l = read(newLedger(START), bank.file(D(20), 30));
    expectOff(l, []);
    bank.connections.push(...second);
    l = read(l, bank.file(D(26), 45));
    expect(open(l)).toHaveLength(2);
    expect(purchases(l)).toHaveLength(50);
    expectOff(l, []);
    shop(bank, 'freedom', 27, 32);
    l = read(l, bank.file(D(33)), bank.file(D(33), 45, '21:00'));
    expect(open(l)).toHaveLength(2);
    expect(purchases(l)).toHaveLength(56);
    expectOff(l, []);
  });

  it('also when a card is hardly used; with nothing to go by, it asks', () => {
    for (const name of ['Chase Freedom (1234)', 'Chase Freedom']) {
      for (const n of [0, 1, 2, 3]) {
        for (const owed of [0, 20000]) {
          for (const joined of [10, 14]) {
            const bank = new FakeBank([conn('a1', 'freedom', name)], { freedom: owed });
            shop(bank, 'freedom', 1, n);
            let l = read(newLedger(START), ...(joined > 10 ? [bank.file(D(10))] : []));
            bank.connections.push(conn('b1', 'freedom', name, 'Chase Bank Ana'));
            l = read(l, bank.file(D(joined)));
            l = read(l, bank.file(D(20), 45));
            expect([...counted(l).values()].reduce((s, c) => s + c, 0)).toBe(bank.bought.reduce((s, b) => s + b.cents, 0));
            const asked = questions(l, cardBalances(l)).map((q) => q.kind);
            expect([open(l).length, asked]).toEqual(n || name.includes('1234') ? [1, []] : [2, ['same']]);
          }
        }
      }
    }
  });

  it('goes on with the connection that is left when either one is removed', () => {
    for (const kept of ['a', 'b']) {
      const bank = twice();
      bank.connections.push(...second);
      let l = read(newLedger(START), bank.file(D(26), 45));
      expect(open(l)).toHaveLength(2);
      expectOff(l, []);
      bank.connections = bank.connections.filter((c) => c.id.startsWith(kept));
      shop(bank, 'freedom', 27, 32);
      shop(bank, 'sapphire', 27, 32, 2);
      l = read(l, bank.file(D(33)));
      l = read(l, bank.file(D(33), 45, '21:00'));
      expect(open(l)).toHaveLength(2);
      expect(purchases(l)).toHaveLength(62);
      expectOff(l, []);
      // And when it comes back.
      bank.connections = twice().connections.concat(second);
      shop(bank, 'freedom', 34, 36);
      l = read(l, bank.file(D(38)), bank.file(D(38), 45, '21:00'));
      expect(open(l)).toHaveLength(2);
      expect(purchases(l)).toHaveLength(65);
      expectOff(l, []);
    }
  });

  it('leaves the same kind of card of two people apart', () => {
    const bank = new FakeBank([conn('a', 'ana', 'Chase Freedom (1234)', 'Chase Bank Ana'), conn('b', 'ben', 'Chase Freedom (5678)', 'Chase Bank Ben')], { ana: 1000, ben: 99900 });
    shop(bank, 'ana', 1, 25);
    shop(bank, 'ben', 1, 25, 3);
    let l = read(newLedger(START), bank.file(D(20), 30));
    l = read(l, bank.file(D(27), 45));
    expect(open(l)).toHaveLength(2);
    expect(purchases(l)).toHaveLength(50);
    expectOff(l, []);
    // Both connected again at once.
    bank.connections = bank.connections.map((c) => ({ ...c, id: `${c.id}2` }));
    shop(bank, 'ana', 28, 30);
    l = read(l, bank.file(D(32), 45));
    l = read(l, bank.file(D(32), 45, '21:00'));
    expect(open(l)).toHaveLength(2);
    expect(purchases(l)).toHaveLength(53);
    expectOff(l, []);
  });
});

describe('a bank login that needs attention stays listed, with its old data', () => {
  const ana = 'Chase Bank Ana';
  const spent = (l: Ledger) => [...counted(l).values()].reduce((s, c) => s + c, 0);
  const bought = (bank: FakeBank, day: number) => bank.bought.filter((b) => b.date <= D(day)).reduce((s, b) => s + b.cents, 0);
  /** Every purchase the bank has by a day is here once, on one card that matches the bank today, and nothing is asked. */
  function expectRight(l: Ledger, bank: FakeBank, day: number) {
    expect(open(l)).toHaveLength(1);
    expect(spent(l)).toBe(bought(bank, day));
    const ids = purchases(l).map((t) => t.externalId!.split('-').pop()!);
    expect([...ids].sort()).toEqual(bank.bought.filter((b) => b.posted <= D(day)).map((b) => b.id).sort());
    const [card] = cardBalances(l).filter((c) => c.account.name === open(l)[0].name);
    expect([card.owed, card.bank?.status]).toEqual([bank.balance('freedom', D(day)), 'match']);
    expect(questions(l, cardBalances(l))).toEqual([]);
  }

  for (const name of ['Chase Freedom (1234)', 'Chase Freedom']) {
    it(`${name}: the new connection takes over`, () => {
      const bank = new FakeBank([conn('a1', 'freedom', name)], { freedom: 20000 });
      shop(bank, 'freedom', 1, 45);
      let l = newLedger(START);
      for (let n = 10; n <= 20; n++) l = read(l, bank.file(D(n)));
      bank.stuck.a1 = D(20);
      bank.connections.push(conn('b1', 'freedom', name, ana));
      for (let n = 24; n <= 44; n++) {
        l = read(l, bank.file(D(n)));
        expectRight(l, bank, n);
      }
      expectOff(l, []);
    });

    it(`${name}: connected again only after two weeks, and a longer import fills the gap`, () => {
      const bank = new FakeBank([conn('a1', 'freedom', name)], { freedom: 20000 });
      shop(bank, 'freedom', 1, 45);
      let l = newLedger(START);
      for (let n = 10; n <= 20; n++) l = read(l, bank.file(D(n)));
      bank.stuck.a1 = D(20);
      l = read(l, bank.file(D(34)));
      bank.connections.push(conn('b1', 'freedom', name, ana));
      l = read(l, bank.file(D(35)), bank.file(D(36)));
      // Until then it asks: the same card, or what is missing on it.
      expect(questions(l, cardBalances(l))).toHaveLength(1);
      l = read(l, bank.file(D(37), 45));
      expectRight(l, bank, 37);
      for (let n = 38; n <= 44; n++) l = read(l, bank.file(D(n)));
      expectRight(l, bank, 44);
      expectOff(l, []);
    });

    it(`${name}: of two connections, either one can stop and come back`, () => {
      for (const first of ['a1', 'b1']) {
        const bank = new FakeBank([conn('a1', 'freedom', name), conn('b1', 'freedom', name, ana)], { freedom: 20000 });
        shop(bank, 'freedom', 1, 70);
        let l = newLedger(START);
        for (let n = 10; n <= 20; n++) l = read(l, bank.file(D(n)));
        expectRight(l, bank, 20);
        bank.stuck = { [first]: D(20) };
        for (let n = 21; n <= 40; n++) {
          l = read(l, bank.file(D(n)));
          expectRight(l, bank, n);
        }
        bank.stuck = {};
        l = read(l, bank.file(D(41)));
        expectRight(l, bank, 41);
        bank.stuck = { [first === 'a1' ? 'b1' : 'a1']: D(41) };
        for (let n = 42; n <= 60; n++) l = read(l, bank.file(D(n)));
        expectRight(l, bank, 60);
        bank.connections = bank.connections.filter((c) => c.id === first);
        for (let n = 61; n <= 69; n++) l = read(l, bank.file(D(n)));
        expectRight(l, bank, 69);
        expectOff(l, []);
      }
    });
  }

  it('leaves the same kind of card of another person alone', () => {
    const bank = new FakeBank([conn('a1', 'freedom', 'Chase Freedom')], { freedom: 20000, bens: 50000 });
    shop(bank, 'freedom', 1, 45);
    shop(bank, 'bens', 1, 45, 2);
    let l = newLedger(START);
    for (let n = 10; n <= 20; n++) l = read(l, bank.file(D(n)));
    bank.stuck.a1 = D(20);
    bank.connections.push(conn('c1', 'bens', 'Chase Freedom', 'Chase Bank Ben'));
    for (let n = 24; n <= 44; n++) l = read(l, bank.file(D(n)));
    expect(open(l)).toHaveLength(2);
    expectOff(l, []);
    bank.stuck = {};
    l = read(l, bank.file(D(45), 45));
    expect(open(l)).toHaveLength(2);
    expect(purchases(l)).toHaveLength(bank.bought.filter((b) => b.posted <= D(45)).length);
    expect(spent(l)).toBe(bought(bank, 45));
    expectOff(l, []);
  });

  it('asks when the two have no days in common, and keeps to the answer', () => {
    const bank = new FakeBank([conn('a1', 'freedom', 'Chase Freedom')], { freedom: 20000, bens: 50000 });
    shop(bank, 'freedom', 1, 50);
    shop(bank, 'bens', 24, 50, 2);
    let l = newLedger(START);
    for (let n = 10; n <= 20; n++) l = read(l, bank.file(D(n)));
    bank.stuck.a1 = D(20);
    l = read(l, bank.file(D(34)));
    bank.connections.push(conn('c1', 'bens', 'Chase Freedom', 'Chase Bank Ben'));
    l = read(l, bank.file(D(35)));
    const asked = questions(l, cardBalances(l));
    expect(asked.map((q) => q.kind)).toEqual(['same']);
    l = keepApart(l, open(l)[0].name, open(l)[1].name);
    for (let n = 36; n <= 40; n++) l = read(l, bank.file(D(n)));
    expect(questions(l, cardBalances(l))).toEqual([]);
    bank.stuck = {};
    l = read(l, bank.file(D(45), 45));
    expect(open(l)).toHaveLength(2);
    expect(questions(l, cardBalances(l))).toEqual([]);
    expect(purchases(l)).toHaveLength(bank.bought.filter((b) => b.posted <= D(45)).length);
    expect(spent(l)).toBe(bought(bank, 45));
    expectOff(l, []);
  });
});

describe('what older versions of the app left behind', () => {
  const unchecked = (l: Ledger): Ledger => ({ // they didn't note when a card last matched
    ...l, bankBalances: Object.fromEntries(Object.entries(l.bankBalances!).map(([c, { matched: _, ...b }]) => [c, b])),
  });
  /** One card put into another, and the bank account `moved` with it. */
  function putInto(l: Ledger, from: string, into: string, moved: string): Ledger {
    const at = '2026-10-30T12:00:00.000Z';
    const opening = l.transactions.find((t) => t.externalId === `opening:${from}`)!;
    const { [from]: balance, ...others } = l.bankBalances!;
    return unchecked({
      ...l,
      transactions: l.transactions.filter((t) => t !== opening).map((t) => (on(from, t)
        ? { ...t, postings: t.postings.map((p) => (p.account === from ? { ...p, account: into } : p)), updatedAt: at } : t)),
      tombstones: { ...l.tombstones, [opening.id]: { at, externalId: opening.externalId } },
      accounts: l.accounts.map((a) => (a.name === from ? { ...a, deleted: true, closed: true, updatedAt: at } : a)),
      importAccounts: { ...l.importAccounts, [moved]: { ...l.importAccounts![moved], account: into, updatedAt: at } },
      bankBalances: { ...others, [into]: balance },
    });
  }

  it('the cards of two people that were put into one come apart again', () => {
    for (const [from, into] of [['ana', 'ben'], ['ben', 'ana']]) {
      const bank = new FakeBank([conn('ana', 'ana', 'Chase Freedom'), conn('ben', 'ben', 'Chase Freedom')], { ana: 1000, ben: 99900 });
      shop(bank, 'ana', 1, 30);
      shop(bank, 'ben', 1, 30, 3);
      let l = read(newLedger(START), bank.file(D(20), 30));
      bank.connections = bank.connections.map((c) => ({ ...c, id: `${c.id}2` }));
      l = read(l, bank.file(D(32), 45));
      const cards = ['ana', 'ben'].map((id) => l.importAccounts![id].account!);
      const on2 = (x: Ledger) => ['ana2', 'ben2'].map((id) => x.importAccounts![id].account);
      expect(on2(l)).toEqual(cards);

      const mine = l.importAccounts![from].account!;
      l = upsertTransaction(l, simpleTxn({ date: D(32), payee: 'Farmers market', amount: 1234, card: mine, category: 'Expenses:Gifts' }));
      l = putInto(l, mine, l.importAccounts![into].account!, `${from}2`);
      expect(new Set(on2(l)).size).toBe(1);
      l = settleBooks(l);
      expect(on2(l)).toEqual(cards);
      expect(settleBooks(l)).toBe(l);
      l = read(l, bank.file(D(33)));
      expect(open(l)).toHaveLength(2);
      for (const c of cards) expect(purchases(l).filter((t) => on(c, t))).toHaveLength(30);
      expect(on(mine, l.transactions.find((t) => t.payee === 'Farmers market')!)).toBe(-1234);
      expectOff(l, []);
    }
  });

  it('one card that was connected twice stays one card', () => {
    const bank = new FakeBank([conn('a', 'ana', 'Chase Freedom')], { ana: 1000 });
    shop(bank, 'ana', 1, 30);
    let l = read(newLedger(START), bank.file(D(20), 30));
    const card = l.importAccounts!.a.account!;
    bank.connections.push(conn('b', 'ana', 'Chase Freedom'));
    l = read(l, bank.file(D(32), 45));
    const at = '2026-10-30T12:00:00.000Z';
    const other = { ...l.accounts.find((a) => a.name === card)!, name: `${card}-2`, deleted: true, closed: true, updatedAt: at };
    l = unchecked({ ...l, accounts: [...l.accounts, other], importAccounts: {
      ...l.importAccounts, old: { ...l.importAccounts!.a, account: other.name }, b: { ...l.importAccounts!.a, account: card, updatedAt: at },
    } });
    l = read(settleBooks(l), bank.file(D(33)));
    expect(open(l)).toHaveLength(1);
    expect(purchases(l)).toHaveLength(30);
    expectOff(l, []);
  });

  it('the starting balance of a later connection is put right', () => {
    const bank = new FakeBank([conn('a', 'gold', 'Gold Card', 'American Express')], { gold: 80000 });
    shop(bank, 'gold', 1, 30);
    let l = read(newLedger(START), bank.file(D(32), 45));
    const card = l.importAccounts!.a.account!;
    const before = purchases(l).filter((t) => t.date < D(10)).reduce((s, t) => s + on(card, t), 0);
    l = setOpening(l, card, -80000 + before);
    l = unchecked({
      ...l, importAccounts: { ...l.importAccounts, b: l.importAccounts!.a },
      transactions: l.transactions.map((t) => (t.date < D(10) ? t : { ...t, externalId: t.externalId!.replace(':a:', ':b:') })),
    });
    expectOff(l, ['Amex Gold Card']);
    l = settleBooks(l);
    expectOff(l, []);
    expect(l.transactions.find((t) => t.externalId === `opening:${card}`)!.postings[0].amount).toBe(-80000);
  });
});

describe('what you enter yourself', () => {
  const CARD = (l: Ledger) => cardBalances(l)[0].account.name;
  const typed = (l: Ledger, date: string, dollars: number, payee: string, category = 'Expenses:Gifts') =>
    upsertTransaction(l, simpleTxn({ date, payee, amount: Math.round(dollars * 100), card: CARD(l), category }));
  function start() {
    const bank = new FakeBank([conn('a', 'freedom', 'Chase Freedom (1234)')], { freedom: 7700 });
    shop(bank, 'freedom', 1, 10);
    return { bank, l: read(newLedger(START), bank.file(D(12), 30)) };
  }

  it('counts at once without upsetting the check, and becomes the bank\'s purchase once the bank lists it', () => {
    const { bank, l: before } = start();
    let l = typed(before, D(12), 88.8, 'Birthday present');
    expect(cardBalances(l)[0]).toMatchObject({ bank: { status: 'match' } });
    expect(cardBalances(l)[0].owed).toBe(cardBalances(before)[0].owed + 8880);
    expectOff(l, []);

    bank.buy('freedom', D(12), 88.8, 'SQ *FLOWER SHOP SF', D(14));
    l = read(l, bank.file(D(13))); // still pending at the bank
    expect(l.transactions.filter((t) => on(CARD(l), t) === -8880)).toHaveLength(1);
    expectOff(l, []);

    l = read(l, bank.file(D(15)), bank.file(D(16)));
    const t = l.transactions.filter((x) => on(CARD(l), x) === -8880);
    expect(t).toHaveLength(1);
    expect(t[0]).toMatchObject({ payee: 'Birthday present', flag: '*', externalId: 'simplefin:a:a-t11' });
    expect(t[0].postings.map((p) => p.account)).toContain('Expenses:Gifts');
    expectOff(l, []);
  });

  it('is never taken out without asking; what the bank doesn\'t list in a week is asked about', () => {
    const { bank, l: before } = start();
    let l = typed(before, D(12), 88.8, 'Never happened');
    for (let n = 13; n <= 18; n++) { l = read(l, bank.file(D(n))); expectOff(l, []); }
    for (let n = 19; n <= 40; n += 7) {
      l = read(l, bank.file(D(n)));
      expectOff(l, ['Chase Freedom']);
      expect(l.transactions.some((t) => t.payee === 'Never happened')).toBe(true);
      expect(suspects(l, cardBalances(l)[0])[0]).toMatchObject({ kind: 'by hand', fixes: true, txn: { payee: 'Never happened' } });
    }
    l = settleBooks(deleteTransaction(l, suspects(l, cardBalances(l)[0])[0].txn!.id));
    expectOff(l, []);
  });
});

describe('a card that is off', () => {
  function start() {
    const bank = new FakeBank([conn('a', 'freedom', 'Chase Freedom (1234)'), conn('b', 'gold', 'Gold Card (71005)', 'American Express')], { freedom: 7700, gold: 123 });
    shop(bank, 'freedom', 1, 20);
    shop(bank, 'gold', 1, 20, 4);
    return { bank, l: read(newLedger(START), bank.file(D(21), 30)) };
  }

  it('says which purchase was deleted, and putting it back makes it match', () => {
    const { bank, l: before } = start();
    const gone = purchases(before)[7];
    let l = settleBooks(deleteTransaction(before, gone.id));
    expect(cardBalances(l).filter((c) => c.bank!.status === 'mismatch')).toHaveLength(1);
    l = read(l, bank.file(D(22), 30));
    const off = cardBalances(l).find((c) => c.bank!.status === 'mismatch')!;
    expectOff(l, [off.account.label]);
    const [first] = suspects(l, off);
    expect(first).toMatchObject({ kind: 'deleted', fixes: true, item: { externalId: gone.externalId, payee: gone.payee } });
    l = read(putBack(l, off.account.name, first.item!), bank.file(D(23), 30));
    expectOff(l, []);
    expect(purchases(l)).toHaveLength(40);
  });

  it('does not suspect a purchase only because its amount is what the card is off by', () => {
    const { bank, l: before } = start();
    shop(bank, 'freedom', 21, 32);
    const l = read(before, bank.file(D(31)));
    bank.owed.freedom -= bank.bought.at(-5)!.cents;
    expectOff(read(l, bank.file(D(32))), []);
    const off = read(l, bank.file(D(35)));
    expectOff(off, ['Chase Freedom']);
    expect(suspects(off, cardBalances(off).find((c) => c.bank!.status === 'mismatch')!)).toEqual([]);
  });

  it('puts an amount that was changed back to the bank\'s', () => {
    const { bank, l: before } = start();
    const t = purchases(before)[7];
    const wrong: Transaction = { ...t, postings: t.postings.map((p) => ({ ...p, amount: p.amount * 3 })) };
    const l = upsertTransaction(before, wrong);
    expect(cardBalances(l).filter((c) => c.bank!.status === 'mismatch')).toHaveLength(1);
    expectOff(read(l, bank.file(D(22), 30)), []);
  });

  it('moves purchases that come in later, from before the first import, out of the starting balance', () => {
    const bank = new FakeBank([conn('a', 'freedom', 'Chase Freedom (1234)')], { freedom: 7700 });
    shop(bank, 'freedom', 1, 40);
    let l = read(newLedger(D(35)), bank.file(D(35), 10));
    expectOff(l, []);
    l = read(l, bank.file(D(36), 45));
    expectOff(l, []);
    expect(purchases(l)).toHaveLength(35);
    expect(l.transactions.find((t) => t.payee === 'Starting balance')!.postings[0].amount).toBe(-7700);
  });

  it('a second look changes nothing, and neither does an old file', () => {
    const { bank, l } = start();
    expect(settleBooks(l)).toBe(l);
    const again = read(l, bank.file(D(15), 30));
    expect(purchases(again)).toHaveLength(40);
    expectOff(again, []);
  });

  it('the exported book reads back the same and is as green', () => {
    const { bank, l: before } = start();
    bank.buy('gold', D(21), 42, 'HERTZ RENT', D(24));
    bank.countsPending = true;
    const l = read(before, bank.file(D(22)));
    expect(cardBalances(l).map((c) => c.bank!.status).sort()).toEqual(['match', 'pending']);
    const text = toBeancount(l);
    if (hasBeanCheck) expect(beanCheck(text)).toEqual([]);
    const back = fromBeancount(text);
    const plain = (x: Ledger) => x.transactions.map(({ updatedAt: _, ...t }) => t).sort((a, b) => a.id.localeCompare(b.id));
    expect(plain(back)).toEqual(plain(l));
    expect(cardBalances(back).map((c) => c.bank!.status).sort()).toEqual(['match', 'pending']);
  });

  it('goes on as before after a restore from an exported book', () => {
    const { bank, l: before } = start();
    shop(bank, 'gold', 21, 22);
    const l = read(fromBeancount(toBeancount(before)), bank.file(D(23), 45));
    expect(open(l)).toHaveLength(2);
    expect(purchases(l)).toHaveLength(42);
    expectOff(l, []);
  });

  it('a purchase you typed in that the bank has not listed yet keeps its date in the export', () => {
    const { bank, l: before } = start();
    const card = open(before)[0].name;
    const l = upsertTransaction(before, simpleTxn({ date: D(21), payee: 'Dumplings', amount: 2100, card, category: 'Expenses:Food:Restaurants' }));
    expectOff(l, []);
    const back = fromBeancount(toBeancount(l));
    expect(back.transactions.find((t) => t.payee === 'Dumplings')!.date).toBe(D(21));
    expectOff(read(back, bank.file(D(22), 30)), []);
  });

  it('two bank accounts you put on one card are added up', () => {
    const bank = new FakeBank([conn('a', 'ana', 'Chase Freedom'), conn('b', 'ben', 'Chase Sapphire')], { ana: 1000, ben: 99900 });
    shop(bank, 'ana', 1, 20);
    shop(bank, 'ben', 1, 20, 3);
    const first = read(newLedger(START), bank.file(D(1)));
    const card = first.importAccounts!.a.account!;
    const both = { ...newLedger(START), accounts: first.accounts, importAccounts: { a: first.importAccounts!.a, b: { ...first.importAccounts!.b, account: card } } };
    let l = read(both, bank.file(D(20), 30));
    l = read(l, bank.file(D(22)));
    expect(purchases(l).filter((t) => on(card, t))).toHaveLength(40);
    expectOff(l, []);
    expect(cardBalances(l).find((c) => c.account.name === card)!.bank!.owed).toBe(bank.balance('ana', D(22)) + bank.balance('ben', D(22)));
  });

  it('after starting over, the next import sets everything up again', () => {
    const { bank, l: before } = start();
    let l = startOver(before);
    l = read(l, bank.file(D(22), 45));
    expectOff(l, []);
    expect(purchases(l)).toHaveLength(40);
  });
});

describe('a balance that is ahead of what the bank lists', () => {
  type Row = ImportPayload['transactions'][number];
  function start(days = 20) {
    const bank = new FakeBank([conn('a', 'freedom', 'Chase Freedom (1234)')], { freedom: 7700 });
    for (let n = 1; n <= days; n++) bank.buy('freedom', D(n), 10 + n ** 3 * 0.17, SHOPS[n % SHOPS.length], D(n + 1));
    return bank;
  }
  /** The file without some purchases, though its balance counts them. */
  const without = (file: ImportPayload, missing: (t: Row) => boolean) => ({ ...file, transactions: file.transactions.filter((t) => !missing(t)) });
  const opening = (l: Ledger) => l.transactions.find((t) => t.payee === 'Starting balance')?.postings[0].amount;
  const status = (l: Ledger) => cardBalances(l)[0].bank!.status;
  const asks = (l: Ledger) => questions(l, cardChecks(l)).map((q) => q.kind);
  const sum = (xs: Iterable<number>) => [...xs].reduce((s, x) => s + x, 0);
  const spent = (l: Ledger) => sum(counted(l).values());
  const owed = (bank: FakeBank, n: number) => bank.balance('freedom', D(n)) / 100;
  const pay = (bank: FakeBank, n: number, dollars: number) => bank.buy('freedom', D(n), -dollars, 'Payment Thank You-Mobile');
  /** As older versions left it: they didn't note how the starting balance came about. */
  const older = (l: Ledger): Ledger => ({
    ...l, bankBalances: Object.fromEntries(Object.entries(l.bankBalances!).map(([k, { matched: _m, trial: _t, ...b }]) => [k, b])),
  });

  it('on the first day: the starting balance is put right when the bank lists the rest', () => {
    const bank = start();
    let l = read(newLedger(START), without(bank.file(D(10), 30), (t) => t.id === 'a-t8' || t.id === 'a-t9'));
    expect(opening(l)).toBeLessThan(-7700);
    for (let n = 11; n <= 24; n++) {
      l = read(l, n < 13 ? without(bank.file(D(n)), (t) => t.id === 'a-t8') : bank.file(D(n)));
      expect(status(l)).toBe('match');
    }
    expect(opening(l)).toBe(-7700);
    expect(purchases(l)).toHaveLength(20);
    expectOff(l, []);
  });

  it('every day: the card matches all the time, and the starting balance is right once a day is quiet', () => {
    const bank = start();
    const today = (n: number) => without(bank.file(D(n)), (t) => !t.pending && t.posted === Date.parse(`${D(n)}T18:00:00Z`) / 1000);
    let l = read(newLedger(START), today(10));
    for (let n = 11; n <= 32; n++) {
      l = read(l, today(n));
      expect(status(l)).toBe('match');
    }
    expect(opening(l)).toBe(-7700);
    expect(purchases(l)).toHaveLength(20);
    expect(Object.values(l.bankBalances!)[0]).toMatchObject({ matched: { on: D(32) } });
  });

  it('because it counts what is pending: the starting balance is put right on the next day', () => {
    const bank = start();
    bank.countsPending = true;
    let l = read(newLedger(START), bank.file(D(10), 30));
    for (let n = 11; n <= 24; n++) {
      l = read(l, bank.file(D(n)));
      expect(opening(l)).toBe(-7700);
      expect(status(l)).toBe(n <= 20 ? 'pending' : 'match');
    }
    expectOff(l, []);
  });

  /** An older version set the starting balance while a purchase was missing. On days 20 and 50 the statement is paid. */
  function payer(change: (bank: FakeBank) => void = () => undefined) {
    const bank = start(55);
    pay(bank, 20, owed(bank, 14));
    pay(bank, 50, owed(bank, 44) - 12.34);
    bank.buy('freedom', D(47), -12.34, 'TARGET 00012'); // a refund after the statement
    change(bank);
    const l = older(read(newLedger(START), without(bank.file(D(25), 30), (t) => t.id === 'a-t24')));
    return { bank, l: read(l, bank.file(D(32)), bank.file(D(40)), bank.file(D(48))) };
  }

  it('on a card from an older version: once two payments show it, the starting balance is put right', () => {
    const { bank, l: before } = payer();
    expectOff(before, ['Chase Freedom']);
    expect(asks(before)).toEqual(['off']);
    const l = read(before, bank.file(D(56)));
    expectOff(l, []);
    expect(opening(l)).toBe(-7700);
    expect(purchases(l)).toHaveLength(bank.bought.length);
  });

  it('on a card from an older version: it asks when something you entered may be why, or when the payments disagree', () => {
    const { bank, l: before } = payer();
    const typed = simpleTxn({ date: D(5), payee: 'Present', amount: 500, card: cardBalances(before)[0].account.name, category: 'Expenses:Shopping' });
    expectOff(read(upsertTransaction(before, typed), bank.file(D(56))), ['Chase Freedom']);
    const between = { ...purchases(before)[22], id: 'between', externalId: 'simplefin:a:gone' };
    expectOff(read(upsertTransaction(before, between), bank.file(D(56))), ['Chase Freedom']);
  });

  it('a purchase that was listed much later, or a refund, was in the balance all along', () => {
    const bank = start(50);
    bank.buy('freedom', D(6), -184.5, 'REI #41 REFUND');
    const refund = bank.bought.at(-1)!.id;
    const hidden = (n: number, days = 10) => without(bank.file(D(n), days), (t) => t.id === `a-${refund}`);
    let l = read(newLedger(START), hidden(20, 30), hidden(25), hidden(30), hidden(35));
    expectOff(l, []);
    expect(opening(l)).toBe(-7700 + 18450);
    l = read(l, bank.file(D(38), 45));
    expectOff(l, []);
    expect(opening(l)).toBe(-7700);
    expect(purchases(l)).toHaveLength(38);
  });

  it('a purchase that was listed much later is asked about when it looks like one that is here already', () => {
    const bank = start(50);
    const before = read(newLedger(START), bank.file(D(20), 30), bank.file(D(25)), bank.file(D(30)), bank.file(D(35)));
    const file = bank.file(D(38), 45);
    const l = read(before, { ...file, transactions: [...file.transactions, { ...file.transactions.find((t) => t.id === 'a-t8')!, id: 'a-again' }] });
    expectOff(l, ['Chase Freedom']);
    expect(suspects(l, cardBalances(l)[0])).toMatchObject([{ kind: 'twice', fixes: true, txn: { externalId: 'simplefin:a:a-again' } }]);
  });

  it('after the card has matched: the app waits a week for what the bank will list, and then asks', () => {
    const bank = start(40);
    const late = (n: number) => without(bank.file(D(n), 30), (t) => t.id === 'a-t20');
    let l = read(newLedger(START), bank.file(D(10), 30), bank.file(D(20)));
    for (const n of [21, 24, 27]) {
      l = read(l, late(n));
      expect(cardChecks(l)[0].bank).toMatchObject({ status: 'lag', until: D(27), difference: bank.bought[19].cents });
      expect(asks(l)).toEqual([]);
      expectOff(l, []);
    }
    const off = read(l, late(28));
    expect(asks(off)).toEqual(['off']);
    expectOff(off, ['Chase Freedom']);
    for (const next of [read(l, bank.file(D(28), 30)), read(off, bank.file(D(29), 30))]) {
      expect(status(next)).toBe('match');
      expectOff(next, []);
      expect(opening(next)).toBe(-7700);
    }
  });

  it('after the card has matched: it waits only three days when the bank has less, since something may be here twice', () => {
    const bank = start(40);
    const payment = pay(bank, 20, 30).id;
    const late = (n: number) => without(bank.file(D(n), 30), (t) => t.id === `a-${payment}`);
    let l = read(newLedger(START), bank.file(D(10), 30), bank.file(D(19)));
    for (const n of [20, 22]) {
      l = read(l, late(n));
      expect(cardChecks(l)[0].bank).toMatchObject({ status: 'lag', until: D(22), difference: -3000 });
      expect(asks(l)).toEqual([]);
      expectOff(l, []);
    }
    expect(asks(read(l, late(23)))).toEqual(['off']);
    expectOff(read(l, late(23)), ['Chase Freedom']);
    expectOff(read(l, bank.file(D(23))), []);
  });

  it('after the card has matched: a bank that always lists a day late never makes the app ask', () => {
    const bank = new FakeBank([conn('a', 'freedom', 'Chase Freedom (1234)')], { freedom: 7700 });
    const sunday = (n: number) => n % 7 === 3; // START is a Thursday, and nothing posts on a Sunday
    for (let n = 1; n <= 90; n++) {
      if (n < 7 || n > 19) bank.buy('freedom', D(n), 10 + n ** 3 * 0.17, SHOPS[n % SHOPS.length], D(sunday(n + 1) ? n + 2 : n + 1));
    }
    let l = newLedger(START);
    const seen: Record<string, number> = {};
    for (let n = 10; n <= 90; n++) {
      l = read(l, without(bank.file(D(n), 30), (t) => t.posted === Date.parse(`${D(n)}T18:00:00Z`) / 1000));
      const s = cardChecks(l)[0].bank!.status;
      seen[s] = (seen[s] ?? 0) + 1;
      expect(asks(l)).toEqual([]);
    }
    expect(seen).toEqual({ match: 21, lag: 60 });
    expect(opening(l)).toBe(-7700);
  });

  it('after the card has matched: it asks at once when something here may be why', () => {
    const bank = start(40);
    const before = read(newLedger(START), bank.file(D(10), 30), bank.file(D(20)));
    const typed = simpleTxn({ date: D(5), payee: 'Present', amount: 500, card: cardBalances(before)[0].account.name, category: 'Expenses:Shopping' });
    for (const changed of [deleteTransaction(before, purchases(before)[7].id), upsertTransaction(before, typed)]) {
      for (const l of [changed, read(changed, bank.file(D(21), 30))]) {
        expect(asks(l)).toEqual(['off']);
        expectOff(l, ['Chase Freedom']);
      }
    }
  });

  describe('with a clock that goes along', () => {
    afterEach(() => { vi.useRealTimers(); });
    const noon = (n: number) => vi.setSystemTime(new Date(`${D(n)}T20:00:00Z`));
    /** A day when the bank's balance counts a purchase that its list doesn't have yet, and the day after. */
    function outOfStep(bank: FakeBank, l: Ledger, n: number, days = 10) {
      noon(n);
      const t = bank.bought.find((b) => b.date === D(n - 1))!;
      const day = read(l, without(bank.file(D(n), days), (x) => x.id === `a-${t.id}`));
      expect(cardChecks(day)[0].bank).toMatchObject({ status: 'lag', difference: t.cents });
      expect(asks(day)).toEqual([]);
      expectOff(day, []);
      noon(n + 1);
      const next = read(day, bank.file(D(n + 1), days));
      expect(status(next)).toBe('match');
      expectOff(next, []);
      return next;
    }

    it('a refund that the bank never listed: you add it, say that it is right, and that is that', () => {
      for (const first of [20, 35]) { // the starting balance still on trial, or not any more
        vi.useFakeTimers({ toFake: ['Date'] });
        const bank = start(60);
        bank.buy('freedom', D(6), -184.5, 'REI #41 REFUND');
        const refund = `a-${bank.bought.at(-1)!.id}`;
        const hidden = (n: number, days = 10) => without(bank.file(D(n), days), (t) => t.id === refund);
        let l = newLedger(START);
        for (let n = 20; n <= first; n += 5) { noon(n); l = read(l, hidden(n, n === 20 ? 30 : 10)); }
        expect(opening(l)).toBe(-7700 + 18450);
        const card = cardBalances(l)[0].account.name;
        const before = spent(l);
        l = upsertTransaction(l, simpleTxn({ date: D(6), payee: 'REI refund', amount: -18450, card, category: 'Expenses:Shopping' }));
        expect([asks(l), spent(l)]).toEqual([['off'], before]);
        expect(suspects(l, cardBalances(l)[0])).toMatchObject([{ kind: 'by hand', fixes: true }]);
        const asked = l;
        const added = unsure(l, cardBalances(l)[0])!;
        l = keep(l, card, added);
        expect([status(l), opening(l), asks(l), spent(l)]).toEqual(['match', -7700, [], before - 18450]);
        expectOff(l, []);
        expect(counted(fromBeancount(toBeancount(l))).get(added.id)).toBe(-18450);
        // From then on, it is no reason to ask when the bank is out of step.
        noon(first + 5);
        l = read(l, hidden(first + 5));
        noon(first + 9);
        l = outOfStep(bank, read(l, hidden(first + 9)), first + 10);
        expect(opening(l)).toBe(-7700);
        // And if the bank lists it after all, it is there once.
        for (const x of [asked, l]) {
          noon(first + 12);
          const all = read(x, bank.file(D(first + 12), 60));
          expect(all.transactions.filter((t) => on(card, t) === 18450)).toMatchObject([{ payee: 'REI refund', externalId: `simplefin:a:${refund}` }]);
          expect([status(all), opening(all), asks(all)]).toEqual(['match', -7700, []]);
          expectOff(all, []);
          expect(spent(all)).toBe(sum(bank.bought.filter((b) => b.date <= D(first + 12)).map((b) => b.cents)));
        }
      }
    });

    it('asks about two that you added one after the other', () => {
      const bank = start(60);
      bank.buy('freedom', D(6), -184.5, 'REI #41 REFUND');
      bank.buy('freedom', D(8), 31.07, 'ZARA 3311');
      const both = bank.bought.slice(-2).map((t) => `a-${t.id}`);
      let l = read(newLedger(START), without(bank.file(D(20), 30), (t) => both.includes(t.id)));
      const card = cardBalances(l)[0].account.name;
      const before = spent(l);
      const add = (date: string, payee: string, amount: number) => {
        l = upsertTransaction(l, simpleTxn({ date, payee, amount, card, category: 'Expenses:Shopping' }));
      };
      add(D(6), 'REI refund', -18450);
      add(D(8), 'Zara', 3107);
      const next = () => unsure(l, cardBalances(l)[0]);
      expect([asks(l), next()?.payee]).toEqual([['off'], 'REI refund']);
      l = keep(l, card, next()!);
      expect([asks(l), next()?.payee]).toEqual([['off'], 'Zara']);
      const gone = deleteTransaction(l, next()!.id);
      expect([status(gone), asks(gone), spent(gone)]).toEqual(['match', [], before - 18450]);
      l = keep(l, card, next()!);
      expect([status(l), asks(l), next(), spent(l), opening(l)]).toEqual(['match', [], undefined, before - 18450 + 3107, -7700]);
      expectOff(l, []);
    });

    it('what you deleted or adjusted before the card last matched is no reason to ask', () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const bank = start(60);
      noon(20);
      const before = read(newLedger(START), bank.file(D(10), 30), bank.file(D(20)));
      noon(21);
      const gone = purchases(before).find((t) => t.date === D(17))!;
      let l = deleteTransaction(before, gone.id);
      expect(asks(l)).toEqual(['off']);
      l = read(l, bank.file(D(21)));
      expect(asks(l)).toEqual(['off']);
      l = adjustToBank(l, cardBalances(l)[0]);
      expectOff(l, []);
      noon(23);
      l = read(l, bank.file(D(23)));
      expect(Object.values(l.bankBalances!)[0].deleted).toMatchObject([{ externalId: gone.externalId }]);
      expect(status(l)).toBe('match');
      l = outOfStep(bank, l, 25);
      expect(l.transactions.some((t) => t.payee === 'Balance adjustment')).toBe(true);
      // What you delete now is one.
      l = deleteTransaction(l, purchases(l).find((t) => t.date === D(22))!.id);
      noon(27);
      expect(asks(read(l, without(bank.file(D(27)), (t) => t.id === `a-${bank.bought.find((b) => b.date === D(26))!.id}`)))).toEqual(['off']);
    });
  });

  it('counts only one of the charges that are pending: the card is fine, and so is what you typed in for them', () => {
    const bank = start(40);
    bank.buy('freedom', D(20), 88.8, 'IKEA EMERYVILLE', D(22));
    const before = read(newLedger(START), bank.file(D(10), 30), bank.file(D(19)));
    const file = bank.file(D(20));
    const l = read(before, { ...file, accounts: file.accounts.map((a) => ({ ...a, balance: (Number(a.balance) - 88.8).toFixed(2) })) });
    expect(cardChecks(l)[0].bank).toMatchObject({ status: 'pending', difference: 8880, holds: [{ amount: 8880 }] });
    const card = cardBalances(l)[0].account.name;
    const typed = (amount: number) => upsertTransaction(l, simpleTxn({ date: D(20), payee: 'Typed in', amount, card, category: 'Expenses:Shopping' }));
    for (const [x, left] of [[l, 1], [typed(8880), 0], [typed(bank.bought[19].cents), 1]] as const) {
      expectOff(x, []);
      expect(toBeancount(x).split('pending: TRUE')).toHaveLength(left + 1);
      const back = fromBeancount(toBeancount(x));
      // A restored ledger knows what you typed in, but not until the next import that the bank shows it as pending.
      expectOff(back, left ? [] : ['Chase Freedom']);
      expectOff(read(back, bank.file(D(23))), []);
      expect(purchases(read(back, bank.file(D(23))))).toHaveLength(23);
    }
  });
});

describe('what the app asks', () => {
  const asked = (l: Ledger) => questions(l, cardChecks(l));
  const kinds = (l: Ledger) => asked(l).map((q) => q.kind);
  const roundTrip = (l: Ledger) => fromBeancount(toBeancount(l));

  it('whether two cards with one name are the same, when it can\'t tell, and remembers the answer', () => {
    const bank = new FakeBank([conn('a', 'ana', 'Chase Freedom'), conn('b', 'ben', 'Chase Freedom')], { ana: 1000, ben: 99900 });
    shop(bank, 'ana', 1, 20);
    bank.buy('ben', D(6), 12.34, 'IKEA EMERYVILLE', D(7));
    bank.buy('ben', D(15), 43.21, 'UNIQLO 044', D(16));
    let l = read(newLedger(START), bank.file(D(21), 30));
    expect(open(l)).toHaveLength(2);
    expect(kinds(l)).toEqual([]);
    bank.connections = bank.connections.filter((c) => c.id === 'b');
    l = read(l, bank.file(D(22)));
    expect(kinds(l)).toEqual(['same']);

    const [q] = asked(l);
    if (q.kind !== 'same') throw new Error(q.kind);
    for (const apart of [keepApart(l, q.from.name, q.into.name), roundTrip(keepApart(l, q.from.name, q.into.name))]) {
      expect(kinds(apart)).toEqual([]);
      // Also when the bank is connected again.
      bank.connections = [conn('b2', 'ben', 'Chase Freedom')];
      const next = read(apart, bank.file(D(24), 45), bank.file(D(25), 45));
      expect(open(next)).toHaveLength(2);
      expect(purchases(next)).toHaveLength(22);
      expect(kinds(next)).toEqual([]);
      expectOff(next, []);
    }
  });

  it('doesn\'t ask about cards that plainly are two', () => {
    const bank = new FakeBank([conn('a', 'ana', 'Chase Freedom'), conn('b', 'ben', 'Chase Freedom')], { ana: 1000, ben: 99900 });
    shop(bank, 'ana', 1, 20);
    shop(bank, 'ben', 1, 20, 3);
    let l = read(newLedger(START), bank.file(D(21), 30));
    bank.connections = bank.connections.filter((c) => c.id === 'b');
    l = read(l, bank.file(D(22)));
    expect(open(l)).toHaveLength(2);
    expect(kinds(l)).toEqual([]);
  });

  it('whether two bank accounts on one card are one card', () => {
    const bank = new FakeBank([conn('a', 'ana', 'Chase Freedom'), conn('b', 'ben', 'Chase Sapphire')], { ana: 1000, ben: 99900 });
    shop(bank, 'ana', 1, 20);
    shop(bank, 'ben', 1, 20, 3);
    const first = read(newLedger(START), bank.file(D(1)));
    const card = first.importAccounts!.a.account!;
    const both = { ...newLedger(START), accounts: first.accounts, importAccounts: { a: first.importAccounts!.a, b: { ...first.importAccounts!.b, account: card } } };
    const l = read(both, bank.file(D(21), 30));
    expectOff(l, []);
    const [q] = asked(l);
    expect(kinds(l)).toEqual(['mixed']);
    if (q.kind !== 'mixed') throw new Error(q.kind);

    const one = keepTogether(l, q.card.name);
    expect(kinds(one)).toEqual([]);
    expect(kinds(read(roundTrip(one), bank.file(D(22))))).toEqual([]);

    const split = takeApart(l, q.card.name, q.feed);
    for (const two of [split, read(split, bank.file(D(22)))]) {
      expect(kinds(two)).toEqual([]);
      expect(open(two).map((a) => a.label).sort()).toEqual(['Chase Freedom', 'Chase Sapphire']);
      for (const a of open(two)) expect(purchases(two).filter((t) => on(a.name, t))).toHaveLength(20);
      expectOff(two, []);
    }
  });

  it('about a card that is off, and what it suggests puts it right', () => {
    const bank = new FakeBank([conn('a', 'freedom', 'Chase Freedom (1234)')], { freedom: 7700 });
    shop(bank, 'freedom', 1, 20);
    const all = read(newLedger(START), bank.file(D(21), 30));
    const off = (l: Ledger) => cardBalances(l)[0];

    const one = read(deleteTransaction(all, purchases(all)[7].id), bank.file(D(22), 30));
    expect(kinds(one)).toEqual(['off']);
    const [s] = suspects(one, off(one));
    expect(s).toMatchObject({ kind: 'deleted', fixes: true });
    const fixed = resolve(one, off(one).account.name, s);
    expect(kinds(fixed)).toEqual([]);
    expectOff(fixed, []);

    const two = read(purchases(all).slice(4, 6).reduce((l, t) => deleteTransaction(l, t.id), all), bank.file(D(22), 30));
    const list = suspects(two, off(two));
    expect(list.some((x) => x.fixes)).toBe(false);
    const group = together(off(two), list);
    expect(group.map((x) => x.item!.externalId).sort()).toEqual(purchases(all).slice(4, 6).map((t) => t.externalId).sort());
    expectOff(group.reduce((l, x) => resolve(l, off(two).account.name, x), two), []);
  });

  it('whose card it is, once there are people', () => {
    const bank = new FakeBank([conn('a', 'freedom', 'Chase Freedom (1234)')], { freedom: 7700 });
    shop(bank, 'freedom', 1, 20);
    const l = read(newLedger(START), bank.file(D(21), 30));
    expect(kinds(l)).toEqual([]);
    const people = setPeople(l, ['Ana', 'Ben']);
    expect(kinds(people)).toEqual(['owner']);
    expect(kinds(updateAccount(people, open(l)[0].name, { owner: 'Ben' }))).toEqual([]);
  });

  it('shows the last digits only where two cards have one name, and how much was counted once', () => {
    const bank = new FakeBank([conn('a', 'ana', 'Freedom (1234)', 'Chase Bank Ana'), conn('b', 'ben', 'Freedom (5678)', 'Chase Bank Ben'), conn('c', 'gold', 'Gold Card (71005)', 'American Express')]);
    for (const [i, c] of ['ana', 'ben', 'gold'].entries()) shop(bank, c, 1, 20, i + 1);
    let l = read(newLedger(START), bank.file(D(21), 30));
    const card = l.importAccounts!.a.account!;
    for (const a of open(l)) l = updateAccount(l, a.name, { label: a.name === l.importAccounts!.c.account ? 'Gold' : 'Freedom' });
    expect(open(l).map((a) => shortTitle(l, a)).sort()).toEqual(['Freedom ••1234', 'Freedom ••5678', 'Gold']);
    // The owner stands next to it, so the digits aren't needed once the two are two people's.
    const owned = (ben: string) => open(l).reduce((x, a) => updateAccount(x, a.name, { owner: a.name === l.importAccounts!.b.account ? ben : 'Ana' }), setPeople(l, ['Ana', 'Ben']));
    expect(open(owned('Ben')).map((a) => shortTitle(owned('Ben'), a)).sort()).toEqual(['Freedom', 'Freedom', 'Gold']);
    expect(open(owned('Ana')).map((a) => shortTitle(owned('Ana'), a)).sort()).toEqual(['Freedom ••1234', 'Freedom ••5678', 'Gold']);

    expect(countedOnce(l, card)).toBe(0);
    const copies = purchases(l).filter((t) => on(card, t)).slice(0, 4)
      .map((t) => ({ ...t, id: `${t.id}-2`, externalId: t.externalId!.replace(':a:a-', ':a9:a9-') }));
    l = settleBooks({ ...l, transactions: [...l.transactions, ...copies] });
    expect(countedOnce(l, card)).toBe(4);
    expect(purchases(l)).toHaveLength(60);
    expectOff(l, []);
  });
});
