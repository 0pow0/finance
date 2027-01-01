// Making the books agree with the bank, card by card. The bank decides. What the bank itself brought in is
// put right only when the card then matches to the cent. Otherwise nothing is touched, and `suspects` says
// where to look. What you entered yourself is never taken out without asking.

import { AHEAD, cardBalances, restart, setOpening, type CardBalance } from './balances';
import { mergeCertain, untangle } from './cards';
import { addDays } from './dates';
import { NEAR, SLOW, byHand, dropDoubles, feedOf, itemNames, on, waiting } from './doubles';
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
  for (const c of cardBalances(l)) {
    if (c.bank?.status === 'mismatch') l = settleCard(l, c, ledger.transactions.filter((t) => t.externalId === `opening:${c.account.name}`));
  }
  return markMatched(l);
}

function settleCard(ledger: Ledger, c: CardBalance, openings: Transaction[]): Ledger {
  const card = c.account.name;
  const check = c.bank!;
  const { bank, opening, ...doubtful } = counted(ledger, card, check.asOf);
  const bb = ledger.bankBalances![card];
  const { matched, trial, late } = bb;
  const start = opening ? on(card, opening) : 0;
  // Two phones that each read a first file set their own starting balance. The right one goes with the older file.
  const other = openings.find((t) => t.id !== opening?.id && fits(check, start - on(card, t)));
  if (other) return setOpening(ledger, card, on(card, other));
  // The bank counts what is pending, so the balance that the starting balance was set from had it already.
  if (trial?.pending && fits(check, trial.pending)) {
    const l = setOpening(ledger, card, start - trial.pending);
    return { ...l, bankBalances: { ...l.bankBalances, [card]: { ...bb, trial: { ...trial, pending: 0 } } } };
  }
  const groups = [...doubtful.adjusted.slice(-6).map((t) => [t]), doubtful.unlisted].filter((g) => g.length);
  const choices = Array.from({ length: 1 << groups.length }, (_, m) => groups.filter((_g, i) => (m >> i) & 1).flat())
    .sort((a, b) => a.length - b.length);
  const without = (drop: Transaction[]) => drop.reduce((l, t) => deleteTransaction(l, t.id), ledger);
  for (const drop of choices) if (fits(check, sum(card, drop))) return without(drop);
  // Older purchases that came in later were part of the starting balance already.
  const begin = matched?.from ?? (opening && addDays(opening.date, 1));
  for (const drop of choices) {
    const older = earliest(bank.filter((t) => !drop.includes(t)), card, begin, (moved) => fits(check, sum(card, drop) + moved));
    if (older) return setOpening(without(drop), card, start - sum(card, older));
  }
  // Two cards were put together, and the later one's starting balance was kept: it includes what the other had before.
  for (const feed of new Set(bank.map((t) => feedOf(t.externalId)))) {
    const day = bank.filter((t) => feedOf(t.externalId) === feed).map((t) => t.date).sort()[0];
    const older = bank.filter((t) => feedOf(t.externalId) !== feed && t.date <= addDays(day, NEAR));
    if (older.length && fits(check, sum(card, older))) return setOpening(ledger, card, start - sum(card, older));
  }
  // What the bank listed only after the card had matched was in its balance all along, unless it is here twice.
  const behind = bank.filter((t) => late?.includes(t.id));
  if (behind.length && fits(check, sum(card, behind)) && !behind.some((t) => alike(card, t, bank).length)) return setOpening(ledger, card, start - sum(card, behind));
  // On trial, the starting balance follows the bank: its balance may have been ahead of its list. But if the bank sent
  // nothing new since the card matched, something was changed here. On an older card, your payments may tell.
  const since = trial ? (bb.fetchedAt > trial.at ? check.asOf : undefined) : matched ? undefined : offSince(ledger, c);
  return since && !explained(ledger, c, since) ? restart(ledger, c) : ledger;
}

/** The bank's other entries with the same amount within a few days of one. */
const alike = (card: string, t: Transaction, bank: Transaction[]) => bank.filter((x) =>
  x !== t && on(card, x) === on(card, t) && x.date >= addDays(t.date, -NEAR) && x.date <= addDays(t.date, NEAR));

/** Whether something on a card through `day` may be why it is off. Then the app asks. */
function explained(ledger: Ledger, c: CardBalance, day: string): boolean {
  const list = suspects(ledger, c).filter((s) => (s.item ?? s.txn!).date <= day);
  const yours = (s: Suspect) => ['deleted', 'adjustment', 'by hand'].includes(s.kind) && isNew(ledger, c.account.name, s);
  return list.some((s) => s.fixes || yours(s)) || together(c, list).length > 0;
}

/** Whether you deleted or added it after the card last matched, and haven't been asked about it yet. */
function isNew(ledger: Ledger, card: string, { kind, item, txn }: Suspect): boolean {
  const { trial, matched } = ledger.bankBalances![card];
  const last = trial?.at ?? matched?.on;
  if (txn?.kept) return false;
  if (!last) return true;
  if (item) return Object.values(ledger.tombstones ?? {}).some((t) => t.externalId === item.externalId && t.at >= last);
  // What you enter counts only once the bank had time to list it.
  return !txn!.updatedAt || txn!.updatedAt >= last || (kind === 'by hand' && txn!.date > addDays(last.slice(0, 10), -SLOW));
}

/**
 * The day since when a card has been off by what it is off now, as your payments tell. People pay what the bank
 * says they owe at the end of a statement, less what came back since. With the difference, two payments or more
 * have to be that to the cent, and none may be it without.
 */
function offSince(ledger: Ledger, c: CardBalance): string | undefined {
  const card = c.account.name;
  const early = new Set(waiting(ledger, card));
  const entries = ledger.transactions.filter((t) => !early.has(t) && on(card, t) !== 0);
  const begin = entries.map((t) => t.date).sort()[0];
  const statement = (payment: Transaction, off: Cents): string | undefined => {
    for (let day = addDays(payment.date, -45); day < payment.date; day = addDays(day, 1)) {
      if (day < begin) continue;
      const owed = off - sum(card, entries.filter((t) => t.date <= day));
      const back = sum(card, entries.filter((t) => t.date > day && t.date < payment.date && on(card, t) > 0));
      if (owed - back === on(card, payment)) return day;
    }
    return undefined;
  };
  const days: string[] = [];
  for (const t of entries.filter((x) => on(card, x) > 0 && x.postings.some((p) => p.account.startsWith('Assets:')))) {
    const [off, even] = [c.bank!.difference, 0].map((x) => statement(t, x));
    if (even && !off) return undefined; // the card was right then
    if (off && !even) days.push(off);
  }
  return days.length > 1 ? days.sort()[0] : undefined;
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
  for (const { account: { name: card }, bank } of cardBalances(ledger)) {
    if (!bank || bank.status === 'mismatch') continue;
    const { trial, late, ...rest } = balances[card];
    // A starting balance on trial was made to fit. That it still does proves nothing until the bank has listed all it may have counted.
    const open = trial && (bank.asOf <= trial.until || (trial.pending !== 0 && trial.pending === -bank.pending));
    const from = ledger.transactions.filter((t) => on(card, t) !== 0 && !t.externalId?.startsWith('opening:'))
      .map((t) => t.date).sort()[0] ?? bank.asOf;
    const old = rest.matched;
    const same = old && old.on >= bank.asOf && old.from === from;
    if (!late && (open ? trial.at === rest.fetchedAt : same && !trial)) continue;
    balances[card] = { ...rest, ...(open ? { trial: { ...trial, at: rest.fetchedAt } } : { matched: same ? old : { on: bank.asOf, from } }) };
    changed = true;
  }
  return changed ? { ...ledger, bankBalances: balances } : ledger;
}

/** Days that a bank's balance may be behind what it lists. Not as many as `AHEAD`, since something may be here twice. */
const BEHIND = 3;

/**
 * Every card against its bank, as the app shows it. When a card matched until a few days ago and nothing here
 * explains what it is off by now, the bank's balance and its list are most likely out of step. They get a few
 * days before the app asks.
 */
export function cardChecks(ledger: Ledger): CardBalance[] {
  return cardBalances(ledger).map((c) => {
    const since = ledger.bankBalances?.[c.account.name]?.matched?.on;
    if (c.bank?.status !== 'mismatch' || !since) return c;
    const until = addDays(since, c.bank.difference > 0 ? AHEAD : BEHIND);
    const waits = c.bank.asOf > since && c.bank.asOf <= until && !explained(ledger, c, c.bank.asOf);
    return waits ? { ...c, bank: { ...c.bank, status: 'lag', until } } : c;
  });
}

/** Something that may explain why a card doesn't match the bank. */
export interface Suspect {
  kind: 'deleted' | 'adjustment' | 'unlisted' | 'by hand' | 'twice' | 'amount';
  /** What to take out. */
  txn?: Transaction;
  /** For 'twice' and 'amount': the other one. */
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
  // The same amount twice within a few days: at one store, or else if it is just what the card is off by.
  // Since the card last matched, or else anywhere.
  const { matched, late = [] } = ledger.bankBalances?.[card] ?? {};
  const isLate = (t: Transaction) => Number(late.includes(t.id));
  const all = [...bank].sort((a, b) => isLate(a) - isLate(b) || a.date.localeCompare(b.date));
  all.forEach((t, i) => {
    if (matched && !isLate(t) && (t.posted ?? t.date) < addDays(matched.on, -NEAR)) return;
    const names = itemNames(t.payee, t.narration);
    const near = alike(card, t, all.slice(0, i).reverse()).filter((x) => !listed.has(x));
    const like = near.find((x) => itemNames(x.payee, x.narration).some((n) => names.includes(n)));
    if (like) add('twice', t, like);
    else if (near.length && fits(check, on(card, t))) add('amount', t, near[0]);
  });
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

/** What you entered, when that alone is what the card is off by: the first one that you haven't confirmed. */
export function unsure(ledger: Ledger, c: CardBalance): Transaction | undefined {
  const list = suspects(ledger, c);
  const fixes = list.filter((s) => s.fixes);
  const why = fixes.length === 1 ? fixes : together(c, list);
  return why.every((s) => s.kind === 'by hand' && !s.txn!.kept) ? why[0]?.txn : undefined;
}

/** Do what a suspect suggests: put the deleted entry back, or take the wrong one out. */
export const resolve = (ledger: Ledger, card: string, s: Suspect): Ledger =>
  (s.item ? putBack(ledger, card, s.item) : deleteTransaction(ledger, s.txn!.id));

/**
 * What you entered is right, though the bank doesn't list it, so it counts. The bank's balance had it when the
 * starting balance was set, so it goes out of that.
 */
export function keep(ledger: Ledger, card: string, t: Transaction): Ledger {
  const opening = ledger.transactions.find((x) => x.externalId === `opening:${card}`);
  return setOpening(upsertTransaction(ledger, { ...t, kept: true }), card, (opening ? on(card, opening) : 0) - on(card, t));
}

/** Put a deleted bank transaction back. */
export function putBack(ledger: Ledger, card: string, item: DeletedItem): Ledger {
  return upsertTransaction(ledger, {
    id: newId(), date: item.date, flag: '!', payee: item.payee, narration: '',
    postings: [{ account: item.category, amount: -item.amount }, { account: card, amount: item.amount }],
    tags: [], source: 'simplefin', externalId: item.externalId,
  });
}
