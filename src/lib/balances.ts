// What you owe on each card, and whether it matches what the bank reports (like Beancount's
// `balance` check). A mismatch means a transaction is missing, duplicated, or has a wrong amount.

import { fromBank, isPendingTxn } from './bankview';
import { addDays, todayISO } from './dates';
import { on, waiting } from './doubles';
import {
  ADJUSTMENT_ACCOUNT, OPENING_ACCOUNT, deleteTransaction, isCard, newId, upsertTransaction,
  type Account, type BankBalance, type Ledger, type PendingCharge, type Transaction,
} from './ledger';
import type { Cents } from './money';

/**
 * Off by what hasn't posted yet is 'pending'. Off for a few days at most is 'lag': the bank's balance and its list
 * are most likely out of step (see `cardChecks`).
 */
export type CheckStatus = 'match' | 'pending' | 'lag' | 'mismatch';

export interface CardBalance {
  account: Account;
  /** What the ledger says you owe today (positive = owed). */
  owed: Cents;
  bank?: {
    /** What the bank says you owe (positive = owed). */
    owed: Cents;
    asOf: string;
    /** What the ledger said you owed at the end of asOf. */
    ledgerOwed: Cents;
    /** bank - ledger, as owed amounts. Positive = the bank says you owe more. */
    difference: Cents;
    pending: Cents;
    status: CheckStatus;
    /** With 'pending': the charges that the bank's balance has already. */
    holds?: PendingCharge[];
    /** With 'lag': the last day before the app asks. */
    until?: string;
  };
}

const total = (account: string, txns: Transaction[], through?: string): Cents =>
  txns.reduce((s, t) => (through && t.date > through ? s : s + on(account, t)), 0);

/** What the bank reports for a card, without the bank accounts that no longer go into it. */
export function bankSays(ledger: Ledger, card: string): { amount: Cents; pending: Cents } | undefined {
  const bb = ledger.bankBalances?.[card];
  const parts = Object.entries(bb?.parts ?? {}).filter(([id]) => ledger.importAccounts?.[id]?.account === card).map(([, p]) => p);
  if (!parts.length) return bb;
  return { amount: parts.reduce((s, p) => s + p.amount, 0), pending: parts.reduce((s, p) => s + p.pending, 0) };
}

/** With more pending charges than this, some of them add up to nearly anything. */
const FEW = 10;

/** The pending charges that a card is off by: all of them, or else the oldest ones that add up to it. */
function held(items: PendingCharge[], difference: Cents): PendingCharge[] {
  const sum = (list: PendingCharge[]) => list.reduce((s, x) => s + x.amount, 0);
  if (sum(items) === difference) return items;
  const few = [...items].sort((a, b) => a.date.localeCompare(b.date)).slice(0, FEW);
  for (let m = 1; m < 1 << few.length; m++) {
    const some = few.filter((_x, i) => (m >> i) & 1);
    if (sum(some) === difference) return some;
  }
  return [];
}

/** The bank's number for a card against the ledger's. Entries made by hand that are still pending don't count yet. */
function checkCard(ledger: Ledger, card: string): CardBalance['bank'] {
  const bb = ledger.bankBalances?.[card];
  if (!bb) return undefined;
  const early = new Set(waiting(ledger, card));
  const posted = ledger.transactions.filter((t) => !early.has(t) && on(card, t) !== 0);
  const says = bankSays(ledger, card)!;
  const owed = -says.amount || 0;
  const pending = -says.pending || 0;
  const at = (asOf: string): NonNullable<CardBalance['bank']> => {
    const ledgerOwed = -total(card, posted, asOf) || 0;
    const difference = owed - ledgerOwed;
    const check = { owed, asOf, ledgerOwed, difference, pending };
    if (!difference) return { ...check, status: 'match' };
    const holds = held(ledger.pendingCharges?.[card]?.items ?? [], difference);
    return holds.length || difference === pending ? { ...check, status: 'pending', holds } : { ...check, status: 'mismatch' };
  };
  const check = at(bb.asOf);
  // Some banks date a purchase after the balance that already counts it.
  const last = posted.map((t) => t.date).sort().pop();
  const later = check.status === 'mismatch' && last && last > bb.asOf ? at(last) : check;
  return later.status === 'mismatch' ? check : later;
}

export function cardBalances(ledger: Ledger): CardBalance[] {
  return ledger.accounts
    .filter((a) => isCard(a.name) && !a.deleted && (!a.closed || ledger.bankBalances?.[a.name]))
    .map((account) => {
      const owed = -total(account.name, ledger.transactions) || 0;
      const bank = checkCard(ledger, account.name);
      return bank ? { account, owed, bank } : { account, owed };
    })
    // Only cards that have something to show: a balance owed or a bank-reported balance.
    .filter((c) => c.owed !== 0 || c.bank);
}

export interface Alike {
  count: number;
  /** The card matches the bank with all of them, so each one is a purchase of its own. */
  real: boolean;
}

/** Bank purchases that look exactly alike (store, day, card, amount), by id. A list says so, or they look like a mistake. */
export function lookAlikes(ledger: Ledger, balances: CardBalance[]): Map<string, Alike> {
  const groups = new Map<string, { card: string; ids: string[] }>();
  for (const t of ledger.transactions) {
    const paid = t.postings.find((p) => isCard(p.account));
    if (!paid || !fromBank(t) || isPendingTxn(t)) continue;
    const key = JSON.stringify([t.date, t.payee, paid.account, paid.amount]);
    groups.set(key, { card: paid.account, ids: [...(groups.get(key)?.ids ?? []), t.id] });
  }
  const real = new Map(balances.flatMap((c): [string, boolean][] => c.bank ? [[c.account.name, c.bank.status !== 'mismatch']] : []));
  return new Map([...groups.values()].filter((g) => g.ids.length > 1 && real.has(g.card))
    .flatMap((g) => g.ids.map((id): [string, Alike] => [id, { count: g.ids.length, real: real.get(g.card)! }])));
}

/** Set what was owed on a card before its first entry here, in ledger sign. */
export function setOpening(ledger: Ledger, card: string, amount: Cents): Ledger {
  const externalId = `opening:${card}`;
  const old = ledger.transactions.find((t) => t.externalId === externalId);
  if (!amount) return old ? deleteTransaction(ledger, old.id) : ledger;
  const first = ledger.transactions.filter((t) => t !== old && on(card, t) !== 0).map((t) => t.date).sort()[0];
  return upsertTransaction(ledger, {
    id: old?.id ?? newId(),
    date: first ? addDays(first, -1) : old?.date ?? todayISO(),
    flag: '*',
    payee: 'Starting balance',
    narration: 'Balance owed before the first bank import',
    postings: [
      { account: card, amount },
      { account: OPENING_ACCOUNT, amount: -amount },
    ],
    tags: old?.tags ?? [],
    source: 'import',
    externalId,
  });
}

/** Days that a bank's balance may be ahead of what it lists. */
export const AHEAD = 7;

/** For a card whose starting balance was just set from this report. */
export const onTrial = (bb: BankBalance): BankBalance =>
  ({ ...bb, trial: { at: bb.fetchedAt, until: addDays(bb.asOf, AHEAD), pending: bb.pending } });

/** Set the starting balance so that the card matches what the bank says now. */
export function restart(ledger: Ledger, { account: { name: card }, bank }: CardBalance): Ledger {
  const opening = ledger.transactions.find((t) => t.externalId === `opening:${card}`);
  const l = setOpening(ledger, card, (opening ? on(card, opening) : 0) - bank!.difference);
  return { ...l, bankBalances: { ...l.bankBalances, [card]: onTrial(l.bankBalances![card]) } };
}

/**
 * Take the bank's number when nothing explains the difference. On a card that never matched, what was owed
 * before the first import was wrong; on one that did, the difference is booked as a "Balance adjustment".
 */
export function adjustToBank(ledger: Ledger, card: CardBalance): Ledger {
  if (!card.bank || card.bank.difference === 0) return ledger;
  if (!ledger.bankBalances?.[card.account.name]?.matched) return restart(ledger, card);
  const amount = -card.bank.difference; // ledger sign: owing more is negative
  const t: Transaction = {
    id: newId(),
    date: card.bank.asOf,
    flag: '*',
    payee: 'Balance adjustment',
    narration: 'Matched to the balance reported by the bank',
    postings: [
      { account: card.account.name, amount },
      { account: ADJUSTMENT_ACCOUNT, amount: -amount },
    ],
    tags: [],
    source: 'manual',
  };
  return upsertTransaction(ledger, t);
}
