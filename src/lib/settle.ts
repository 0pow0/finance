// Making the books agree with the bank, card by card. The bank decides. What the bank itself brought in is
// put right only when the card then matches to the cent. Otherwise nothing is touched, and `suspects` says
// where to look. What you entered yourself is never taken out without asking.

import { cardBalances, setOpening, type CardBalance } from './balances';
import { mergeCertain, untangle } from './cards';
import { addDays } from './dates';
import { NEAR, byHand, dropDoubles, feedOf, itemNames, on, waiting } from './doubles';
import {
  ADJUSTMENT_ACCOUNT, deleteTransaction, newId, upsertTransaction,
  type DeletedItem, type Ledger, type Transaction,
} from './ledger';
import type { Cents } from './money';

type Check = NonNullable<CardBalance['bank']>;

/** Whether the card matches the bank once entries worth `removed` are gone from it. */
function fits(bank: Check, removed: Cents): boolean {
  const left = bank.difference - removed;
  return left === 0 || (bank.pending !== 0 && left === bank.pending);
}

const sum = (card: string, txns: Transaction[]) => txns.reduce((s, t) => s + on(card, t), 0);

/** A card's entries that the check counts, and the ones among them that the bank doesn't confirm. */
function counted(ledger: Ledger, card: string, asOf: string) {
  const entries = ledger.transactions.filter((t) => t.date <= asOf && on(card, t) !== 0);
  const bank = entries.filter((t) => feedOf(t.externalId));
  const start = bank.map((t) => t.date).sort()[0];
  const early = new Set(waiting(ledger, card));
  const gone = new Set(ledger.bankBalances?.[card]?.unlisted);
  return {
    bank,
    opening: entries.find((t) => t.externalId === `opening:${card}`),
    adjusted: entries.filter((t) => on(ADJUSTMENT_ACCOUNT, t) !== 0),
    byHand: entries.filter((t) => byHand(t) && t.date >= start && !early.has(t)),
    unlisted: bank.filter((t) => gone.has(t.id)),
  };
}

/** Bring a ledger that just took in new bank data in line with the bank. Running it again changes nothing. */
export function settleBooks(ledger: Ledger): Ledger {
  let l = dropDoubles(mergeCertain(dropDoubles(untangle(ledger))));
  for (const { account: { name: card }, bank } of cardBalances(l)) {
    if (bank?.status === 'mismatch') l = settleCard(l, card, bank, ledger.transactions.filter((t) => t.externalId === `opening:${card}`));
  }
  return markMatched(l);
}

function settleCard(ledger: Ledger, card: string, check: Check, openings: Transaction[]): Ledger {
  const { bank, opening, ...doubtful } = counted(ledger, card, check.asOf);
  // Two phones that each read a first file set their own starting balance. The right one goes with the older file.
  const other = openings.find((t) => t.id !== opening?.id && fits(check, (opening ? on(card, opening) : 0) - on(card, t)));
  if (other) return setOpening(ledger, card, on(card, other));
  const groups = [...doubtful.adjusted.slice(-6).map((t) => [t]), doubtful.unlisted].filter((g) => g.length);
  const choices = Array.from({ length: 1 << groups.length }, (_, m) => groups.filter((_g, i) => (m >> i) & 1).flat())
    .sort((a, b) => a.length - b.length);
  const without = (drop: Transaction[]) => drop.reduce((l, t) => deleteTransaction(l, t.id), ledger);
  for (const drop of choices) if (fits(check, sum(card, drop))) return without(drop);
  // Older purchases that came in later were part of the starting balance already.
  const since = ledger.bankBalances?.[card]?.matched?.from ?? (opening && addDays(opening.date, 1));
  for (const drop of choices) {
    const older = earliest(bank.filter((t) => !drop.includes(t)), card, since, (moved) => fits(check, sum(card, drop) + moved));
    if (older) return setOpening(without(drop), card, (opening ? on(card, opening) : 0) - sum(card, older));
  }
  // Two cards were put together, and the later one's starting balance was kept: it includes what the other had before.
  for (const feed of new Set(bank.map((t) => feedOf(t.externalId)))) {
    const first = bank.filter((t) => feedOf(t.externalId) === feed).map((t) => t.date).sort()[0];
    const older = bank.filter((t) => feedOf(t.externalId) !== feed && t.date <= addDays(first, NEAR));
    if (older.length && fits(check, sum(card, older))) return setOpening(ledger, card, (opening ? on(card, opening) : 0) - sum(card, older));
  }
  return ledger;
}

/** The earliest entries (whole days, all before `since`) if the card matches once they are part of its starting balance. */
function earliest(bank: Transaction[], card: string, since: string | undefined, match: (moved: Cents) => boolean): Transaction[] | undefined {
  const day = (t: Transaction) => t.posted ?? t.date;
  const sorted = [...bank].sort((a, b) => day(a).localeCompare(day(b)));
  let late = since ? sorted.filter((t) => t.date < since).length : 0;
  if (since && !late) return undefined;
  let moved = 0;
  for (let i = 0; i + 1 < sorted.length; i++) {
    moved += on(card, sorted[i]);
    if (since && sorted[i].date < since) late--;
    if (!late && day(sorted[i + 1]) > day(sorted[i]) && match(moved)) return sorted.slice(0, i + 1);
  }
  return undefined;
}

/** Note the day each card last matched the bank, to tell later where a difference began. */
function markMatched(ledger: Ledger): Ledger {
  const balances = { ...ledger.bankBalances };
  let changed = false;
  for (const { account, bank } of cardBalances(ledger)) {
    if (!bank || bank.status === 'mismatch') continue;
    const from = ledger.transactions.filter((t) => on(account.name, t) !== 0 && !t.externalId?.startsWith('opening:'))
      .map((t) => t.date).sort()[0] ?? bank.asOf;
    const old = balances[account.name].matched;
    if (old && old.on >= bank.asOf && old.from === from) continue;
    balances[account.name] = { ...balances[account.name], matched: { on: bank.asOf, from } };
    changed = true;
  }
  return changed ? { ...ledger, bankBalances: balances } : ledger;
}

/** Something that may explain why a card doesn't match the bank. */
export interface Suspect {
  kind: 'deleted' | 'adjustment' | 'unlisted' | 'by hand' | 'twice' | 'amount';
  /** What to take out. */
  txn?: Transaction;
  /** For 'twice': the other one. */
  like?: Transaction;
  /** For 'deleted': what to put back. */
  item?: DeletedItem;
  /** Whether that alone makes the card match. */
  fixes: boolean;
}

/** Where to look on a card that doesn't match the bank, the likeliest first. */
export function suspects(ledger: Ledger, c: CardBalance): Suspect[] {
  const check = c.bank;
  if (check?.status !== 'mismatch') return [];
  const card = c.account.name;
  const { bank, adjusted, unlisted, byHand: hand } = counted(ledger, card, check.asOf);
  const have = new Set(ledger.transactions.map((t) => t.externalId));
  const out: Suspect[] = (ledger.bankBalances?.[card]?.deleted ?? [])
    .filter((d) => !have.has(d.externalId) && d.date <= check.asOf)
    .map((item) => ({ kind: 'deleted', item, fixes: fits(check, -item.amount) }));
  const listed = new Set<Transaction>();
  const add = (kind: Suspect['kind'], txn: Transaction, like?: Transaction) => {
    if (!listed.has(txn)) out.push({ kind, txn, ...(like ? { like } : {}), fixes: fits(check, on(card, txn)) });
    listed.add(txn);
  };
  adjusted.forEach((t) => add('adjustment', t));
  unlisted.forEach((t) => add('unlisted', t));
  hand.forEach((t) => add('by hand', t));
  // The same store and amount within a few days. Since the card last matched, or else anywhere.
  const matched = ledger.bankBalances?.[card]?.matched?.on;
  const recent = bank.filter((t) => !matched || (t.posted ?? t.date) >= addDays(matched, -5)).sort((a, b) => a.date.localeCompare(b.date));
  recent.forEach((t, i) => {
    const names = itemNames(t.payee, t.narration);
    const like = recent.slice(0, i).reverse().find((x) => on(card, x) === on(card, t) && x.date >= addDays(t.date, -5)
      && !listed.has(x) && itemNames(x.payee, x.narration).some((n) => names.includes(n)));
    if (like) add('twice', t, like);
  });
  bank.filter((t) => fits(check, on(card, t))).forEach((t) => add('amount', t));
  return out.sort((a, b) => Number(b.fixes) - Number(a.fixes));
}

/** What the card's balance loses when a suspect is settled. */
const effect = (card: string, s: Suspect): Cents => (s.item ? -s.item.amount : on(card, s.txn!));

/** When no suspect alone explains the difference: the two or three that do together. */
export function together(c: CardBalance, list: Suspect[]): Suspect[] {
  const check = c.bank;
  if (!check || list.some((s) => s.fixes)) return [];
  const few = list.slice(0, 40).map((s) => ({ s, cents: effect(c.account.name, s) }));
  const find = (start: number, more: number, soFar: Cents): Suspect[] | undefined => {
    for (let i = start; i < few.length; i++) {
      const now = soFar + few[i].cents;
      if (more === 1) {
        if (fits(check, now)) return [few[i].s];
        continue;
      }
      const rest = find(i + 1, more - 1, now);
      if (rest) return [few[i].s, ...rest];
    }
    return undefined;
  };
  return find(0, 2, 0) ?? find(0, 3, 0) ?? [];
}

/** Do what a suspect suggests: put the deleted entry back, or take the wrong one out. */
export const resolve = (ledger: Ledger, card: string, s: Suspect): Ledger =>
  (s.item ? putBack(ledger, card, s.item) : deleteTransaction(ledger, s.txn!.id));

/** Put a deleted bank transaction back. */
export function putBack(ledger: Ledger, card: string, item: DeletedItem): Ledger {
  return upsertTransaction(ledger, {
    id: newId(), date: item.date, flag: '!', payee: item.payee, narration: '',
    postings: [{ account: item.category, amount: -item.amount }, { account: card, amount: item.amount }],
    tags: [], source: 'simplefin', externalId: item.externalId,
  });
}
