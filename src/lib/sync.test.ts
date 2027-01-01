import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error plain JS module shared with the daily import job
import { sealImport } from '../../importer/ecies.mjs';
import { cardBalances } from './balances';
import { addDays } from './dates';
import { generateImportKey, openImport } from './ecies';
import { applyImport } from './importer';
import { newId, simpleTxn, upsertTransaction, deleteTransaction, type Ledger } from './ledger';
import { questions } from './questions';
import { cardChecks, settleBooks } from './settle';
import { INBOX_DIR, LEDGER_PATH, PUBLIC_KEY_PATH, syncLedger } from './sync';
import { FakeBank, FakeRepo } from './testing';
import { createVault, eraseVault, restoreVault, type Session } from './vault';

const CARD = 'Liabilities:CreditCard:Chase';

function deps(repo: FakeRepo, s: Session, device: string) {
  return { client: repo, seal: (l: Ledger) => s.sealForSync(l), open: (t: string) => s.openFromSync(t), device };
}

describe('ecies', () => {
  it('the import job and the app agree', async () => {
    const key = await generateImportKey();
    const sealed = await sealImport(key.publicJwk, key.kid, { hello: 'bank' });
    expect(JSON.stringify(sealed)).not.toContain('bank');
    expect(await openImport(sealed, [key])).toEqual({ hello: 'bank' });
    const other = await generateImportKey();
    await expect(openImport(sealed, [{ ...other, kid: key.kid }])).rejects.toThrow();
  });
});

describe('sync', () => {
  beforeEach(() => eraseVault());

  async function twoPhones() {
    const { session: a, recoveryKey } = await createVault('phone a passphrase');
    const backup = await a.exportBackup();
    await eraseVault();
    const b = await restoreVault(recoveryKey, 'phone b passphrase', backup);
    return { a, b };
  }

  it('two phones converge, deletions propagate, and nothing readable is stored', async () => {
    const repo = new FakeRepo();
    const { a, b } = await twoPhones();
    let la = upsertTransaction(a.ledger, simpleTxn({ date: '2026-10-08', payee: 'Costco', amount: 100, card: CARD, category: 'Expenses:Food:Groceries' }));
    let lb = upsertTransaction(b.ledger, simpleTxn({ date: '2026-10-08', payee: 'Shell', amount: 200, card: CARD, category: 'Expenses:Transport:Gas' }));

    la = (await syncLedger(la, deps(repo, a, 'A'))).ledger;
    lb = (await syncLedger(lb, deps(repo, b, 'B'))).ledger;
    la = (await syncLedger(la, deps(repo, a, 'A'))).ledger;
    expect(la.transactions.map((t) => t.payee).sort()).toEqual(['Costco', 'Shell']);
    expect(lb.transactions.map((t) => t.payee).sort()).toEqual(['Costco', 'Shell']);

    for (const [, f] of repo.files) expect(f.text).not.toMatch(/Costco|Shell/);
    expect(JSON.parse(repo.files.get(PUBLIC_KEY_PATH)!.text).kid).toBe(la.importKeys![0].kid);

    lb = deleteTransaction(lb, lb.transactions.find((t) => t.payee === 'Costco')!.id);
    lb = (await syncLedger(lb, deps(repo, b, 'B'))).ledger;
    la = (await syncLedger(la, deps(repo, a, 'A'))).ledger;
    expect(la.transactions.map((t) => t.payee)).toEqual(['Shell']);

    // Nothing changed: no new write.
    const sha = repo.files.get(LEDGER_PATH)!.sha;
    expect((await syncLedger(la, deps(repo, a, 'A'))).pushed).toBe(false);
    expect(repo.files.get(LEDGER_PATH)!.sha).toBe(sha);
  });

  it('retries when the other phone saves at the same moment', async () => {
    const repo = new FakeRepo();
    const { a, b } = await twoPhones();
    const lb = upsertTransaction(b.ledger, simpleTxn({ date: '2026-10-08', payee: 'From B', amount: 1, card: CARD, category: 'Expenses:Misc' }));
    await syncLedger(lb, deps(repo, b, 'B'));
    let raced = false;
    const bSnapshot = repo.files.get(LEDGER_PATH)!.text;
    const lb2 = upsertTransaction(lb, simpleTxn({ date: '2026-10-08', payee: 'Also from B', amount: 1, card: CARD, category: 'Expenses:Misc' }));
    const bSealed = await b.sealForSync(lb2);
    repo.beforePut = (path) => {
      if (path === LEDGER_PATH && !raced) { raced = true; repo.set(LEDGER_PATH, bSealed); }
    };
    const la = upsertTransaction(a.ledger, simpleTxn({ date: '2026-10-08', payee: 'From A', amount: 1, card: CARD, category: 'Expenses:Misc' }));
    const res = await syncLedger(la, deps(repo, a, 'A'));
    expect(raced).toBe(true);
    expect(bSnapshot).not.toBe(bSealed);
    expect(res.ledger.transactions.map((t) => t.payee).sort()).toEqual(['Also from B', 'From A', 'From B']);
  });

  it('imports bank transactions from the inbox once, then clears it', async () => {
    const repo = new FakeRepo();
    const { a } = await twoPhones();
    let la = (await syncLedger(a.ledger, deps(repo, a, 'A'))).ledger;
    const pub = JSON.parse(repo.files.get(PUBLIC_KEY_PATH)!.text);
    const payload = {
      v: 1, fetchedAt: '2026-10-08T11:00:00Z',
      accounts: [{ id: 'ACT1', name: 'Sapphire', org: 'Chase', currency: 'USD' }],
      transactions: [{ id: 'T1', account: 'ACT1', posted: 1791460800, amount: '-12.50', description: 'STARBUCKS STORE 123' }],
    };
    repo.set(`${INBOX_DIR}/2026-10-08.json`, JSON.stringify(await sealImport(pub.publicJwk, pub.kid, payload)));
    const res = await syncLedger(la, deps(repo, a, 'A'));
    expect(res.imported).toBe(1);
    la = res.ledger;
    expect(la.transactions[0]).toMatchObject({ payee: 'Starbucks', flag: '!' });
    expect(la.transactions[0].postings[0]).toEqual({ account: 'Expenses:Food:Coffee', amount: 1250 });
    expect(await repo.listDir(INBOX_DIR)).toHaveLength(0);
  });

  it('delivers a long backlog even when the inbox cleanup is cut off, without duplicates later', async () => {
    const repo = new FakeRepo();
    const { a } = await twoPhones();
    const la = (await syncLedger(a.ledger, deps(repo, a, 'A'))).ledger;
    const pub = JSON.parse(repo.files.get(PUBLIC_KEY_PATH)!.text);
    for (let i = 0; i < 20; i++) {
      const fetchedAt = new Date(Date.UTC(2026, 9, 8 + i, 11)).toISOString();
      const at = Date.parse(fetchedAt) / 1000;
      repo.set(`${INBOX_DIR}/${fetchedAt.replace(/[:.]/g, '-')}.json`, JSON.stringify(await sealImport(pub.publicJwk, pub.kid, {
        v: 1, fetchedAt,
        accounts: [{ id: 'ACT1', name: 'Sapphire', org: 'Chase', currency: 'USD', balance: '-10.00', balanceDate: at }],
        transactions: [{ id: `T${i}`, account: 'ACT1', posted: at, amount: '-1.00', description: `SHOP ${i}` }],
      })));
    }
    const remove = repo.deleteFile.bind(repo);
    let removed = 0;
    repo.deleteFile = async (...args) => {
      if (++removed > 3) throw new Error('offline');
      return remove(...args);
    };
    let shown: Ledger | undefined;
    const res = await syncLedger(la, { ...deps(repo, a, 'A'), onSaved: async (r) => { expect(removed).toBe(0); shown = r.ledger; } });
    const bought = (l: Ledger) => l.transactions.filter((t) => t.source === 'simplefin').length;
    expect(bought(shown!)).toBe(20);
    expect(await repo.listDir(INBOX_DIR)).toHaveLength(17);

    repo.deleteFile = remove;
    const next = await syncLedger(res.ledger, deps(repo, a, 'A'));
    expect(next.imported).toBe(0);
    expect(bought(next.ledger)).toBe(20);
    expect(Object.values(next.ledger.bankBalances!)[0].refreshedAt).toBe(Object.values(shown!.bankBalances!)[0].refreshedAt);
    expect(await repo.listDir(INBOX_DIR)).toHaveLength(0);
  });

  it('reads the files of two weeks at once as if the app had been open every day', async () => {
    const repo = new FakeRepo();
    const { a } = await twoPhones();
    const bank = new FakeBank([{ id: 'a1', card: 'freedom', name: 'Chase Freedom', org: 'Chase Bank' }], { freedom: 12300 });
    const day = (n: number) => addDays('2026-10-01', n);
    for (let n = 1; n <= 24; n++) bank.buy('freedom', day(n), 10 + n ** 3 * 0.17, `SHOP ${n}`, day(n + 1));
    const la = (await syncLedger(a.ledger, deps(repo, a, 'A'))).ledger;
    const pub = JSON.parse(repo.files.get(PUBLIC_KEY_PATH)!.text);
    for (let n = 10; n <= 24; n++) {
      const file = bank.file(day(n), 30);
      if (n === 24) file.transactions = file.transactions.filter((t) => t.id !== 'a1-t23'); // counted, but not listed yet
      repo.set(`${INBOX_DIR}/${day(n)}.json`, JSON.stringify(await sealImport(pub.publicJwk, pub.kid, file)));
    }
    const res = await syncLedger(la, deps(repo, a, 'A'));
    expect(res.imported).toBe(22);
    expect(cardChecks(res.ledger).map((c) => c.bank)).toMatchObject([{ status: 'lag', until: day(30), difference: bank.bought[22].cents }]);
    expect(questions(res.ledger, cardChecks(res.ledger))).toEqual([]);
    expect(res.ledger.transactions.find((t) => t.payee === 'Starting balance')!.postings[0].amount).toBe(-12300);
  });

  it('purchases an older version added twice are gone on both phones after one sync, and stay gone', async () => {
    const repo = new FakeRepo();
    const { a, b } = await twoPhones();
    const bank = new FakeBank([{ id: 'a1', card: 'freedom', name: 'Chase Freedom', org: 'Chase Bank' }], { freedom: 12300 });
    const buy = (n: number) => bank.buy('freedom', addDays('2026-10-01', n), 10 + n, `SHOP ${n}`, addDays('2026-10-02', n));
    for (let n = 0; n < 9; n++) buy(n);
    const clean = settleBooks(applyImport(a.ledger, bank.file('2026-10-12', 30)).ledger);
    bank.connections = [{ ...bank.connections[0], id: 'b1' }];
    const doubled: Ledger = {
      ...clean,
      importAccounts: { ...clean.importAccounts, b1: clean.importAccounts!.a1 },
      transactions: clean.transactions.flatMap((t) => (t.externalId?.startsWith('simplefin:')
        ? [t, { ...t, id: newId(), externalId: t.externalId.replace(':a1:', ':b1:') }] : [t])),
    };
    const bought = (l: Ledger) => l.transactions.filter((t) => t.source === 'simplefin').length;
    const right = (l: Ledger, n: number) => {
      expect(bought(l)).toBe(n);
      expect(cardBalances(l).map((c) => c.bank?.status)).toEqual(['match']);
    };
    expect(bought(doubled)).toBe(18);

    let la = (await syncLedger(doubled, deps(repo, a, 'A'))).ledger;
    right(la, 9);
    let lb = (await syncLedger({ ...doubled, importKeys: la.importKeys }, deps(repo, b, 'B'))).ledger;
    right(lb, 9);

    buy(12);
    const pub = JSON.parse(repo.files.get(PUBLIC_KEY_PATH)!.text);
    repo.set(`${INBOX_DIR}/2026-10-15.json`, JSON.stringify(await sealImport(pub.publicJwk, pub.kid, bank.file('2026-10-15', 45))));
    lb = (await syncLedger(lb, deps(repo, b, 'B'))).ledger;
    right(lb, 10);
    la = (await syncLedger(la, deps(repo, a, 'A'))).ledger;
    right(la, 10);
  });

  it('refuses data from a different household key', async () => {
    const repo = new FakeRepo();
    const one = await createVault('household one pass');
    await syncLedger(one.session.ledger, deps(repo, one.session, 'one'));
    const two = await createVault('household two pass');
    await expect(syncLedger(two.session.ledger, deps(repo, two.session, 'two'))).rejects.toThrow(/different household key/);
  });
});
