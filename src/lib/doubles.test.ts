import { describe, expect, it } from 'vitest';
import { cardBalances } from './balances';
import { toBeancount } from './beancount';
import { on } from './doubles';
import { applyImport, type ImportPayload } from './importer';
import { newLedger, upsertTransaction, type Ledger, type Transaction } from './ledger';
import { canonical, mergeLedgers } from './merge';
import { settleBooks } from './settle';
import { FakeBank, beanCheck, hasBeanCheck } from './testing';

const SHOPS = ['COSTCO WHSE #0423', 'SHELL OIL 5742', 'SAFEWAY #1211', 'BLUE BOTTLE COFFEE', 'TARGET 00012', 'TRADER JOES #77', 'PHILZ COFFEE', 'CHIPOTLE 1523'];

/** What one sync does with the files waiting for it. */
const read = (l: Ledger, ...files: ImportPayload[]) => settleBooks(files.reduce((x, f) => applyImport(x, f).ledger, l));
const purchases = (l: Ledger) => l.transactions.filter((t) => t.externalId?.startsWith('simplefin:'));
const day = (n: number) => `2026-${n > 30 ? '11' : '10'}-${String(n > 30 ? n - 30 : n).padStart(2, '0')}`;

/** Every card matches the bank to the cent, in the app and in the real bean-check, and no purchase is missing or there twice. */
function expectRight(l: Ledger, bank: FakeBank, cards: number, count = bank.bought.length) {
  expect(purchases(l)).toHaveLength(count);
  const checks = cardBalances(l);
  expect(checks.map((c) => c.bank?.status)).toEqual(Array(cards).fill('match'));
  if (hasBeanCheck) expect(beanCheck(toBeancount(l))).toEqual([]);
}

/** One card at Chase with 30 days of purchases. */
function household(connection = 'old'): FakeBank {
  const bank = new FakeBank([{ id: connection, card: 'freedom', name: 'Chase Freedom (1234)', org: 'Chase Bank' }], { freedom: 50000 });
  for (let n = 1; n <= 30; n++) bank.buy('freedom', day(n), 5 + n * 1.37, SHOPS[n % SHOPS.length], day(Math.min(n + 1, 31)));
  return bank;
}
/** The same card added to the bank feed again: everything gets new ids. */
const reconnect = (bank: FakeBank, id = 'new') => { bank.connections = bank.connections.map((c) => ({ ...c, id })); };

describe('a card that is connected again', () => {
  it('counts each purchase once, however often the same days are read', () => {
    const bank = household();
    let l = read(newLedger('2026-10-01'), bank.file(day(20), 30));
    reconnect(bank);
    l = read(l, bank.file(day(31), 45));
    expectRight(l, bank, 1);
    l = read(l, bank.file(day(31), 45, '21:00'));
    expectRight(l, bank, 1);
    l = read(l, bank.file(day(31), 10, '22:00'));
    expectRight(l, bank, 1);
    expect(l.accounts.filter((a) => a.name.startsWith('Liabilities:') && !a.deleted && a.label.includes('Freedom'))).toHaveLength(1);
  });

  it('also when two files wait and when the app reads the same file twice', () => {
    const bank = household();
    let l = read(newLedger('2026-10-01'), bank.file(day(20), 30));
    reconnect(bank);
    const big = bank.file(day(31), 45);
    l = read(l, big, bank.file(day(31), 10, '21:00'), big);
    expectRight(l, bank, 1);
    l = read(l, big);
    expectRight(l, bank, 1);
  });

  it('also when the new connection dates purchases some days off', () => {
    const bank = household();
    let l = read(newLedger('2026-10-01'), bank.file(day(20), 30));
    reconnect(bank);
    const shifted = bank.file(day(31), 45);
    shifted.transactions = shifted.transactions.map((t, i) => ({ ...t, transactedAt: t.posted - (i % 4) * 86400 }));
    l = read(l, shifted);
    l = read(l, shifted);
    expectRight(l, bank, 1);
  });

  it('keeps purchases that really happened twice on one day', () => {
    const bank = household();
    for (let i = 0; i < 2; i++) bank.buy('freedom', day(12), 4.5, 'BLUE BOTTLE COFFEE');
    let l = read(newLedger('2026-10-01'), bank.file(day(20), 30));
    expectRight(l, bank, 1, purchases(l).length);
    expect(purchases(l).filter((t) => t.postings[0].amount === 450)).toHaveLength(2);
    reconnect(bank);
    l = read(l, bank.file(day(31), 45));
    l = read(l, bank.file(day(31), 45, '21:00'));
    expectRight(l, bank, 1);
    expect(purchases(l).filter((t) => t.postings[0].amount === 450)).toHaveLength(2);
  });

  it('when the bank gives all purchases of a card new numbers', () => {
    const bank = household();
    let l = read(newLedger('2026-10-01'), bank.file(day(20), 30));
    const renumber = (p: ImportPayload) => ({ ...p, transactions: p.transactions.map((t) => ({ ...t, id: `x${t.id}` })) });
    l = read(l, renumber(bank.file(day(31), 45)));
    l = read(l, renumber(bank.file(day(31), 45, '21:00')));
    expectRight(l, bank, 1);
  });
});

describe('a ledger that already has purchases twice', () => {
  /** What the app made of a reconnect before this was fixed: the new connection's purchases added to those already here. */
  function doubled(bank: FakeBank, before: Ledger, file: ImportPayload): Ledger {
    const alone = applyImport(newLedger('2026-10-01'), file).ledger;
    const card = before.accounts.find((a) => a.name.startsWith('Liabilities:') && a.label.includes('Freedom'))!.name;
    const copies = purchases(alone).map((t): Transaction => ({
      ...t, postings: t.postings.map((p) => (p.account.startsWith('Liabilities:') ? { ...p, account: card } : p)),
    })).map(({ posted: _, ...t }) => t);
    const id = bank.connections[0].id;
    const feed = Object.values(before.importAccounts!)[0];
    return {
      ...before,
      transactions: [...before.transactions, ...copies],
      importAccounts: { ...before.importAccounts, [id]: { ...feed } },
      bankBalances: { [card]: { ...Object.values(alone.bankBalances!)[0] } },
      lastImportAt: file.fetchedAt,
      lastImportAccounts: [id],
    };
  }

  it('is put right, keeps what you reviewed, and matches the bank', () => {
    const bank = household();
    let l = read(newLedger('2026-10-01'), bank.file(day(20), 30));
    const mine = purchases(l)[3];
    l = upsertTransaction(l, { ...mine, flag: '*', payee: 'Dinner with A', postings: mine.postings.map((p) => (on(p.account, mine) > 0 ? { ...p, account: 'Expenses:Gifts' } : p)) });
    reconnect(bank);
    const bad = doubled(bank, l, bank.file(day(31), 45));
    expect(purchases(bad).length).toBe(49);
    expect(cardBalances(bad)[0].bank!.status).toBe('mismatch');
    if (hasBeanCheck) expect(beanCheck(toBeancount(bad))).toHaveLength(1);

    const good = settleBooks(bad);
    expectRight(good, bank, 1);
    expect(purchases(good).find((t) => t.payee === 'Dinner with A')!.postings.map((p) => p.account)).toContain('Expenses:Gifts');
    expect(settleBooks(good)).toBe(good);
    // It stays right with the files that come later, and on the other phone that still has the doubled copy.
    expectRight(read(good, bank.file(day(31), 45, '21:00')), bank, 1);
    expectRight(settleBooks(mergeLedgers(bad, good)), bank, 1);
    expectRight(settleBooks(mergeLedgers(good, bad)), bank, 1);
  });

  it('also when two phones clean it up at the same time', () => {
    const bank = household();
    const l = read(newLedger('2026-10-01'), bank.file(day(20), 30));
    reconnect(bank);
    const bad = doubled(bank, l, bank.file(day(31), 45));
    const a = settleBooks(bad), b = settleBooks(bad);
    const ab = settleBooks(mergeLedgers(a, b)), ba = settleBooks(mergeLedgers(b, a));
    expectRight(ab, bank, 1);
    expect(canonical(ab)).toBe(canonical(ba));
  });

  it('also when an "adjust to bank" was booked on top', () => {
    const bank = household();
    const l = read(newLedger('2026-10-01'), bank.file(day(20), 30));
    reconnect(bank);
    const bad = doubled(bank, l, bank.file(day(31), 45));
    const check = cardBalances(bad)[0];
    const patched = upsertTransaction(bad, {
      id: 'adj', date: check.bank!.asOf, flag: '*', payee: 'Balance adjustment', narration: '', tags: [], source: 'manual',
      postings: [{ account: check.account.name, amount: -check.bank!.difference }, { account: 'Equity:Adjustments', amount: check.bank!.difference }],
    });
    expect(cardBalances(patched)[0].bank!.status).toBe('match');
    const good = settleBooks(patched);
    expectRight(good, bank, 1);
    expect(good.transactions.some((t) => t.payee === 'Balance adjustment')).toBe(false);
  });
});
