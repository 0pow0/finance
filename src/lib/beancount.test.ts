import { describe, expect, it } from 'vitest';
import { fromBeancount, toBeancount } from './beancount';
import { ALL_SPENDING, newLedger, setBudget, simpleTxn, updateAccount, upsertTransaction, type Ledger } from './ledger';
import { beanCheck, hasBeanCheck } from './testing';

function sample(): Ledger {
  let l = newLedger('2026-10-01');
  l = setBudget(l, { account: 'Expenses:Food:Groceries', from: '2026-10', amount: 60000, mode: 'rollover' });
  l = setBudget(l, { account: 'Expenses:Food:Dining', from: '2026-10', amount: 25050, mode: 'fixed' });
  l = setBudget(l, { account: ALL_SPENDING, from: '2026-10', amount: 500000, mode: 'fixed' });
  l = upsertTransaction(l, simpleTxn({
    date: '2026-10-03', payee: 'Trader Joe\'s', narration: 'weekly "big" shop \\ snacks',
    amount: 8423, card: 'Liabilities:CreditCard:Chase', category: 'Expenses:Food:Groceries',
  }));
  l = upsertTransaction(l, simpleTxn({
    date: '2026-09-28', payee: 'Shell', amount: 4510, card: 'Liabilities:CreditCard:Amex',
    category: 'Expenses:Transport:Gas', source: 'simplefin', flag: '!', externalId: 'TRN-123',
  }));
  l = upsertTransaction(l, { ...simpleTxn({
    date: '2026-10-05', payee: 'Target', amount: -1999, card: 'Liabilities:CreditCard:Amex',
    category: 'Expenses:Shopping:General', source: 'applepay',
  }), tags: ['refund'] });
  return l;
}

describe('beancount', () => {
  it('round-trips the ledger', () => {
    const l = sample();
    const back = fromBeancount(toBeancount(l));
    const strip = <T extends { updatedAt?: string }>(x: T) => ({ ...x, updatedAt: undefined });
    const byId = (x: Ledger) => [...x.transactions].sort((a, b) => a.id.localeCompare(b.id)).map(strip);
    expect(byId(back)).toEqual(byId(l));
    expect(back.budgets.map(strip)).toEqual(l.budgets.map(strip));
    expect(back.title).toBe(l.title);
    const gas = back.accounts.find((a) => a.name === 'Expenses:Transport:Gas')!;
    expect(gas.label).toBe('Gas');
    // Opened on first use, which is earlier than the ledger's creation date.
    expect(toBeancount(l)).toContain('2026-09-28 open Expenses:Transport:Gas USD');
  });

  it('keeps what you said about a card', () => {
    const card = 'Liabilities:CreditCard:Chase';
    const said = { label: 'My card', owner: 'Ana', combined: true, art: 'freedom-flex' };
    const text = toBeancount(updateAccount(sample(), card, said));
    expect(text).toContain('  picture: "freedom-flex"');
    expect(fromBeancount(text).accounts.find((a) => a.name === card)).toMatchObject(said);
  });

  it('reads hand-written Beancount with elided amounts and comments', () => {
    const text = `
; my ledger
option "operating_currency" "USD"
2026-01-01 open Liabilities:CreditCard:Chase USD
2026-01-01 open Expenses:Food:Dining

2026-01-02 * "Cafe" "lunch" #work ; comment
  Expenses:Food:Dining   12.50 USD
  Liabilities:CreditCard:Chase

2026-01-03 txn "just a narration"
  Expenses:Food:Dining   1 USD
  Liabilities:CreditCard:Chase  -1 USD
2026-01-31 balance Liabilities:CreditCard:Chase  -13.50 USD
`;
    const l = fromBeancount(text);
    expect(l.transactions).toHaveLength(2);
    expect(l.transactions[0]).toMatchObject({ payee: 'Cafe', narration: 'lunch', tags: ['work'] });
    expect(l.transactions[0].postings[1]).toEqual({ account: 'Liabilities:CreditCard:Chase', amount: -1250 });
    expect(l.transactions[1]).toMatchObject({ payee: '', narration: 'just a narration' });
  });

  it('rejects non-USD and unbalanced transactions', () => {
    expect(() => fromBeancount('2026-01-01 * "x"\n  Expenses:A  1 EUR\n  Assets:B  -1 EUR\n')).toThrow(/USD/);
    expect(() => fromBeancount('2026-01-01 * "x"\n  Expenses:A  1 USD\n  Assets:B  -2 USD\n')).toThrow(/balance/);
  });

  it.skipIf(!hasBeanCheck)('output passes the real bean-check', () => {
    expect(beanCheck(toBeancount(sample()))).toEqual([]);
  });
});
