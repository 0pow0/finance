// The same purchase in the ledger twice. The bank feed gives a card that is connected again a new id, and
// all its purchases too, so their ids don't tell that they are already here. They are recognized by card,
// amount and date, and counted once. The dropped copy leaves a tombstone that says which one it was (`of`).

import { FALLBACK } from './classify';
import { addDays } from './dates';
import { isCard, nowISO, type Ledger, type PendingCharge, type Tombstone, type Transaction } from './ledger';
import type { Cents } from './money';

/** What a transaction adds to an account's balance. */
export const on = (account: string, t: Transaction): Cents =>
  t.postings.reduce((s, p) => (p.account === account ? s + p.amount : s), 0);

/** Entered by you or with Apple Pay, so the bank hasn't confirmed it. */
export const byHand = (t: Transaction) => !t.externalId && !t.postings.some((p) => p.account.startsWith('Equity:'));

/** The bank-feed account that a bank id belongs to. */
export const feedOf = (externalId?: string): string | undefined => /^simplefin:([^:]+):/.exec(externalId ?? '')?.[1];

interface Item {
  date: string;
  /** The day the bank posted it, when known. */
  posted?: string;
  /** On the card's side: negative for a purchase. */
  amount: Cents;
  /** Store name, as shown and as the bank wrote it. */
  names: string[];
}

/** A posted transaction as the bank lists it now. */
export interface Listed extends Item {
  externalId: string;
  posted: string;
}

/** A bank transaction in the ledger, with its own bank id and those of the copies dropped for it. */
interface Entry extends Item {
  t: Transaction;
  posted: string;
  ids: string[];
}

export const itemNames = (...names: string[]) => names.map((n) => n.trim().toLowerCase()).filter(Boolean);
export const NEAR = 5;
/** How many days the bank may take to list a purchase. */
export const SLOW = 7;
const daysApart = (a: string, b: string) => Math.round(Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000);

/**
 * Pair items of the same amount one to one, so two equal purchases on one day stay two. The same store on
 * the same day goes first, then the nearest days up to `near(a)` apart, then other names. Two purchases
 * alike are told apart by the day they posted.
 */
export function pairUp<A extends Item, B extends Item>(
  xs: A[], ys: B[], near: (a: A) => number, fits: (a: A, b: B) => boolean = () => true,
): Array<[A, B]> {
  const sameName = (a: A, b: B) => a.names.some((n) => b.names.includes(n));
  const passes: Array<(a: A, b: B) => boolean> = [(a, b) => !!a.posted && a.posted === b.posted && sameName(a, b), sameName, () => true];
  const left = new Map<Cents, B[]>();
  for (const b of ys) left.set(b.amount, [...(left.get(b.amount) ?? []), b]);
  const pairs: Array<[A, B]> = [];
  let rest = xs.filter((a) => left.has(a.amount));
  for (const alike of passes) {
    for (let d = 0; d <= NEAR && rest.length; d++) {
      rest = rest.filter((a) => {
        if (d > near(a)) return true;
        const list = left.get(a.amount)!;
        const i = list.findIndex((b) => daysApart(a.date, b.date) === d && alike(a, b) && fits(a, b));
        if (i < 0) return true;
        pairs.push([a, list.splice(i, 1)[0]]);
        return false;
      });
    }
  }
  return pairs;
}

/** One purchase posts on one day. Older versions of the app didn't note it. */
export const samePosted = (a: Transaction, b: Transaction) => !a.posted || !b.posted || a.posted === b.posted;

/** Finds the transaction that stands for an id now: itself, or the one it was a copy of. */
function standing(ledger: Ledger): (id?: string) => Transaction | undefined {
  const live = new Map(ledger.transactions.map((t) => [t.id, t]));
  return (id) => {
    for (let i = 0; id && !live.has(id) && i < 20; i++) id = ledger.tombstones?.[id]?.of;
    return id ? live.get(id) : undefined;
  };
}

/** Which transaction each bank id stands for. Ids of transactions you deleted stand for none. */
export function bankIds(ledger: Ledger): Map<string, Transaction> {
  const tombs = ledger.tombstones ?? {};
  const now = standing(ledger);
  const out = new Map<string, Transaction>();
  for (const t of ledger.transactions) if (t.externalId) out.set(t.externalId, t);
  const deleted = new Set(Object.values(tombs).filter((x) => !x.of).map((x) => x.externalId));
  for (const tomb of Object.values(tombs)) {
    if (!tomb.of || !tomb.externalId || out.has(tomb.externalId) || deleted.has(tomb.externalId)) continue;
    const t = now(tomb.of);
    if (t) out.set(tomb.externalId, t);
  }
  return out;
}

function entriesOn(ledger: Ledger, card: string): Entry[] {
  const ids = new Map<string, string[]>();
  for (const [ext, t] of bankIds(ledger)) ids.set(t.id, [...(ids.get(t.id) ?? []), ext]);
  const out: Entry[] = [];
  for (const t of ledger.transactions) {
    const own = t.postings.find((p) => p.account === card);
    if (own && feedOf(t.externalId)) {
      out.push({ t, ids: ids.get(t.id) ?? [], date: t.date, posted: t.posted ?? t.date, amount: own.amount, names: itemNames(t.payee, t.narration) });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.t.externalId!.localeCompare(b.t.externalId!));
}

const from = (e: Entry, feed: string) => e.ids.filter((id) => feedOf(id) === feed);

/** Of two copies, keep the one you reviewed or that has a category; else the first. */
function choose(a: Transaction, b: Transaction): [keep: Transaction, drop: Transaction] {
  const score = (t: Transaction) => (t.flag === '*' ? 2 : 0) + (t.postings.some((p) => p.account === FALLBACK) ? 0 : 1);
  return score(b) > score(a) ? [b, a] : [a, b];
}

/** Keep one of each pair; `noted` are bank ids not added at all, because the purchase is already here. */
function countOnce(ledger: Ledger, pairs: Array<[Transaction, Transaction]>, noted: Array<[externalId: string, of: string]> = []): Ledger {
  if (!pairs.length && !noted.length) return ledger;
  const at = nowISO();
  const tombstones: Record<string, Tombstone> = { ...ledger.tombstones };
  const tags = new Map<string, string[]>();
  const dropped = new Set<string>();
  for (const [a, b] of pairs) {
    const [keep, drop] = choose(a, b);
    dropped.add(drop.id);
    tombstones[drop.id] = { at, externalId: drop.externalId, of: keep.id };
    if (drop.tags.some((x) => !keep.tags.includes(x))) tags.set(keep.id, [...new Set([...keep.tags, ...drop.tags])]);
  }
  for (const [externalId, of] of noted) tombstones[`same:${externalId}`] = { at, externalId, of };
  return {
    ...ledger,
    tombstones,
    transactions: ledger.transactions.filter((t) => !dropped.has(t.id))
      .map((t) => (tags.has(t.id) ? { ...t, tags: tags.get(t.id)!, updatedAt: at } : t)),
  };
}

/** One transaction per bank id. Two phones that read the same file at once each add it. */
function oncePerId(ledger: Ledger): Ledger {
  const byId = new Map<string, Transaction[]>();
  for (const t of ledger.transactions) if (t.externalId) byId.set(t.externalId, [...(byId.get(t.externalId) ?? []), t]);
  let l = ledger;
  for (const copies of byId.values()) {
    if (copies.length < 2) continue;
    let [keep, ...rest] = [...copies].sort((a, b) => a.id.localeCompare(b.id));
    for (const t of rest) {
      l = countOnce(l, [[keep, t]]);
      keep = choose(keep, t)[0];
    }
  }
  return l;
}

/**
 * Before adding what the bank lists for account `feed`: find the purchases that are on the card already
 * under another id, either from an earlier connection of the card or because the bank renumbered them.
 * Copies are dropped, and ids not added yet are noted so that they never are.
 */
export function matchListed(ledger: Ledger, card: string, feed: string, listed: Listed[], isLive: (feed: string) => boolean): Ledger {
  if (!listed.length) return ledger;
  const start = listed.map((x) => x.posted).sort()[0]; // everything posted since is in the list
  const now = new Set(listed.map((x) => x.externalId));
  // Before that, only the same day will do. Older versions of the app didn't note the day a purchase posted.
  const near = (e: Entry) => (e.posted >= start ? NEAR : 0);
  let l = ledger;
  const feeds = new Set(entriesOn(l, card).flatMap((e) => e.ids.map((id) => feedOf(id)!)));
  for (const f of feeds) {
    if (f !== feed && isLive(f)) continue;
    const have = entriesOn(l, card);
    const home = new Map(have.flatMap((e) => e.ids.map((id): [string, Entry] => [id, e])));
    const loose = have.filter((e) => (f === feed
      ? from(e, f).length && (e.posted >= start || (!e.t.posted && e.date >= addDays(start, -NEAR))) && !e.ids.some((id) => now.has(id))
      : from(e, f).length && !from(e, feed).length && (e.posted >= start || !e.t.posted)));
    if (!loose.length) continue;
    const known = new Set([...Object.values(l.tombstones ?? {}), ...l.transactions].map((x) => x.externalId));
    const open = listed.filter((x) => {
      const h = home.get(x.externalId);
      return h ? !from(h, f).some((id) => !now.has(id)) : !known.has(x.externalId);
    });
    let pairs: Array<[Entry, Listed]>;
    if (f === feed) {
      pairs = pairUp(loose, open.filter((x) => !home.has(x.externalId)), near);
      const done = new Set(pairs.map(([e]) => e));
      pairs.push(...pairUp(loose.filter((e) => !done.has(e) && e.posted >= start), open.filter((x) => home.has(x.externalId)), () => 0,
        (e, x) => samePosted(e.t, home.get(x.externalId)!.t)));
    } else {
      pairs = pairUp(loose, open, near);
      // Another card that only misses in this import shares few purchases; the same card shares most.
      const days = have.filter((e) => from(e, f).length).map((e) => e.date);
      const expected = listed.filter((x) => x.date >= days[0] && x.posted <= days[days.length - 1]).length;
      const before = listed.filter((x) => home.has(x.externalId) && from(home.get(x.externalId)!, f).length).length;
      if ((before + pairs.length) * 2 < expected) continue;
    }
    l = countOnce(l,
      pairs.filter(([, x]) => home.has(x.externalId)).map(([e, x]) => [e.t, home.get(x.externalId)!.t]),
      pairs.filter(([, x]) => !home.has(x.externalId)).map(([e, x]) => [x.externalId, e.t.id]));
  }
  return l;
}

/** A card's entries made by hand. */
const handOn = (ledger: Ledger, card: string) => ledger.transactions.filter((t) => byHand(t) && on(card, t) !== 0)
  .map((t) => ({ t, date: t.date, amount: on(card, t), names: itemNames(t.payee, t.narration) }));

/** What you entered yourself and the bank then listed too is one purchase: the bank's, with your category, name and notes. */
function takeOverByHand(ledger: Ledger): Ledger {
  let l = ledger;
  for (const { name: card } of l.accounts.filter((a) => isCard(a.name))) {
    const hand = handOn(l, card);
    if (!hand.length) continue;
    const now = standing(l);
    const used = new Set(Object.values(l.tombstones ?? {}).filter((x) => x.of && !x.externalId).map((x) => now(x.of)?.id));
    const pairs = new Map(pairUp(hand, entriesOn(l, card).filter((e) => !used.has(e.t.id)), () => NEAR).map(([h, e]) => [e.t.id, h.t]));
    if (!pairs.size) continue;
    const at = nowISO();
    const tombstones: Record<string, Tombstone> = { ...l.tombstones };
    for (const [id, h] of pairs) tombstones[h.id] = { at, of: id };
    const taken = new Set([...pairs.values()]);
    l = {
      ...l,
      tombstones,
      transactions: l.transactions.filter((t) => !taken.has(t)).map((t) => {
        const h = pairs.get(t.id);
        return h ? {
          ...t, flag: '*', payee: h.payee || t.payee, narration: h.narration || t.narration, postings: h.postings,
          tags: [...new Set([...t.tags, ...h.tags])], updatedAt: at,
        } : t;
      }),
    };
  }
  return l;
}

/**
 * Entries made by hand that the bank has yet to post, so its balance doesn't have them: the ones it shows
 * as pending, with what it shows, and recent ones it may not know about yet.
 */
export function notPosted(ledger: Ledger, card: string): Array<[Transaction, PendingCharge | undefined]> {
  const hand = handOn(ledger, card);
  if (!hand.length) return [];
  const pending = (ledger.pendingCharges?.[card]?.items ?? [])
    .map((item) => ({ item, date: item.date, amount: -item.amount, names: itemNames(item.payee, item.description) }));
  const shown = new Map(pairUp(hand, pending, () => NEAR).map(([h, p]) => [h.t, p.item]));
  const asOf = ledger.bankBalances?.[card]?.asOf;
  return hand.filter(({ t }) => shown.has(t) || (!!asOf && t.date > addDays(asOf, -SLOW))).map(({ t }) => [t, shown.get(t)]);
}

export const waiting = (ledger: Ledger, card: string): Transaction[] => notPosted(ledger, card).map(([t]) => t);

/**
 * Drop the copies that are already in the ledger: purchases that an earlier connection of a card and a
 * later one both brought in, with the same date and amount, and those you entered yourself before the bank
 * listed them. Running it again changes nothing.
 */
export function dropDoubles(ledger: Ledger): Ledger {
  return takeOverByHand(dropReconnected(oncePerId(ledger)));
}

function dropReconnected(ledger: Ledger): Ledger {
  let l = ledger;
  if (!l.lastImportAccounts) return l;
  const current = new Set(l.lastImportAccounts);
  for (const { name: card } of l.accounts.filter((a) => isCard(a.name))) {
    const isLive = (f: string) => current.has(f) && ledger.importAccounts?.[f]?.account === card;
    const firstDay = new Map<string, string>();
    for (const e of entriesOn(l, card)) for (const id of e.ids) if (!firstDay.has(feedOf(id)!)) firstDay.set(feedOf(id)!, e.date);
    const order = [...firstDay.keys()].sort((a, b) =>
      Number(isLive(a)) - Number(isLive(b)) || firstDay.get(a)!.localeCompare(firstDay.get(b)!) || a.localeCompare(b));
    for (let i = 1; i < order.length; i++) {
      const have = entriesOn(l, card);
      const older = new Set(order.slice(0, i).filter((f) => !isLive(f)));
      const isOld = (e: Entry) => e.ids.some((id) => older.has(feedOf(id)!));
      const isNew = (e: Entry) => from(e, order[i]).length > 0;
      const pairs = pairUp(have.filter((e) => isOld(e) && !isNew(e)), have.filter((e) => isNew(e) && !isOld(e)), () => 0,
        (a, b) => samePosted(a.t, b.t));
      if (!pairs.length) continue;
      const days = have.filter(isOld).map((e) => e.date);
      const expected = have.filter((e) => isNew(e) && e.date >= days[0] && e.date <= days[days.length - 1]).length;
      const before = have.filter((e) => isOld(e) && isNew(e)).length;
      if ((before + pairs.length) * 2 < expected) continue; // two different cards put together
      l = countOnce(l, pairs.map(([a, b]) => [a.t, b.t]));
    }
  }
  return l;
}
