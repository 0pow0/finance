import { describe, expect, it } from 'vitest';
import { cardBalances, setOpening } from './balances';
import { fromBeancount, toBeancount } from './beancount';
import { addDays } from './dates';
import { on } from './doubles';
import { applyImport, type ImportPayload } from './importer';
import { deleteTransaction, newLedger, simpleTxn, startOver, upsertTransaction, type Ledger, type Transaction } from './ledger';
import { putBack, settleBooks, suspects } from './settle';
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
  expect(cardBalances(l).filter((c) => c.bank?.status === 'mismatch').map((c) => c.account.label).sort()).toEqual([...off].sort());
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
    l = read(l, bank.file(D(22), 30));
    const off = cardBalances(l).find((c) => c.bank!.status === 'mismatch')!;
    expectOff(l, [off.account.label]);
    const [first] = suspects(l, off);
    expect(first).toMatchObject({ kind: 'deleted', fixes: true, item: { externalId: gone.externalId, payee: gone.payee } });
    l = read(putBack(l, off.account.name, first.item!), bank.file(D(23), 30));
    expectOff(l, []);
    expect(purchases(l)).toHaveLength(40);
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
