// Telling cards apart: which bank account feeds a card, whose it is, and which cards are really the same one.

import { addDays } from './dates';
import { NEAR, bankIds, byHand, feedOf, itemNames, on, pairUp, samePosted, type Listed } from './doubles';
import { ADJUSTMENT_ACCOUNT, isCard, isCategory, nowISO, toAccountComponent, type Account, type ImportAccount, type Ledger, type Transaction } from './ledger';
import type { Cents } from './money';

export const sameText = (x: string, y: string) => x.trim().toLowerCase() === y.trim().toLowerCase();

/** "Chase Bank" -> "Chase", "American Express" -> "Amex". */
export function shortBank(org: string): string {
  if (/american express|amex/i.test(org)) return 'Amex';
  return org.replace(/\b(bank|n\.?a\.?|card services|financial|credit card)\b/gi, '').replace(/\s+/g, ' ').trim();
}

const BANKS = ['chase', 'american express', 'amex', 'citi', 'capital one', 'discover', 'wells fargo', 'bank of america', 'us bank', 'barclays', 'apple card'];
const knownBank = (org: string) => BANKS.find((b) => org.toLowerCase().includes(b));

/** "Chase Bank", "Chase Bank Ana", "JPMorgan Chase" all count as Chase. */
function bankBrand(org: string): string {
  const known = knownBank(org);
  if (known) return known === 'amex' ? 'american express' : known;
  return shortBank(org).toLowerCase().split(' ')[0] ?? org.toLowerCase();
}

/** The bank alone, without the rest of the login's name: "Chase Bank Ana" -> "Chase", "Citibank" -> "Citi". */
export function bankName(org: string): string {
  const known = knownBank(org);
  if (!known || bankBrand(org) === 'american express') return shortBank(org);
  const i = org.toLowerCase().indexOf(known);
  return org.slice(i, i + known.length);
}

const sameBank = (x: string, y: string) => bankBrand(x) === bankBrand(y);

/** The card number's last digits in a bank account's name: "Sapphire (...1234)" -> "1234". */
const lastFour = (name: string): string | undefined => name.match(/(?<!\d)(\d{4,5})\)?\s*$/)?.[1];

interface Named { name: string; org: string }

/** The same last digits at the same bank. */
const sameNumber = (x: Named, y: Named) => sameBank(x.org, y.org) && !!lastFour(x.name) && lastFour(x.name) === lastFour(y.name);

/** The same card added to the bank feed again: same name, or the same last digits, at the same bank. */
export const sameBankCard = (x: Named, y: Named) => sameNumber(x, y) || (sameBank(x.org, y.org) && sameText(x.name, y.name));

const isLive = (ledger: Ledger, id: string) => !ledger.lastImportAccounts || ledger.lastImportAccounts.includes(id);

/** The bank accounts that feed a card, the ones still arriving first. */
function feeds(ledger: Ledger, card: string): Array<ImportAccount & { id: string; live: boolean }> {
  return Object.entries(ledger.importAccounts ?? {})
    .filter(([, a]) => a.account === card)
    .map(([id, a]) => ({ ...a, id, live: isLive(ledger, id) }))
    .sort((a, b) => Number(b.live) - Number(a.live) || (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
}

/** A card's name with its last digits, when the bank gives them: "Chase Sapphire ••1234". */
export function cardTitle(ledger: Ledger, card: Account): string {
  const digits = feeds(ledger, card.name).map((f) => lastFour(f.name)).find(Boolean);
  return digits && !card.label.includes(digits) ? `${card.label} ••${digits}` : card.label;
}

/** A card's name for next to its owner: the last digits only when another card could be meant. */
export function shortTitle(ledger: Ledger, card: Account): string {
  const unclear = (a: Account) => a.name !== card.name && sameText(a.label, card.label) && (a.owner === card.owner || !a.owner || !card.owner);
  return openCards(ledger).some(unclear) ? cardTitle(ledger, card) : card.label;
}

/** "Chase Sapphire · Ana", kept together when the line breaks. */
export function cardAndOwner(ledger: Ledger, a: Account, owner = true): string {
  return `${shortTitle(ledger, a)}${owner && a.owner ? `\u00a0·\u00a0${a.owner}` : ''}`;
}

/** Bank accounts still arriving that go into the same card. More than one means two cards got mixed. */
export const liveFeeds = (ledger: Ledger, card: string) => feeds(ledger, card).filter((f) => f.live);

export interface CardInfo {
  /** Name of the bank login the card comes from, e.g. "Chase Bank Ana". */
  login?: string;
  connected: boolean;
  /** Purchases and refunds on it. */
  count: number;
  recent: Transaction[];
}

/** What helps to recognize a card. */
export function cardInfo(ledger: Ledger, card: string): CardInfo {
  const [feed] = feeds(ledger, card);
  const txns = ledger.transactions.filter((t) => on(card, t) !== 0 && t.postings.some((p) => isCategory(p.account)));
  return {
    login: feed?.org,
    connected: !!feed?.live,
    count: txns.length,
    recent: [...txns].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 3),
  };
}

const openCards = (ledger: Ledger) => ledger.accounts.filter((a) => isCard(a.name) && !a.closed && !a.deleted);

/** Items grouped by person, in the order of `people`, then shared cards, then the ones with no owner. */
export function groupByOwner<T>(ledger: Ledger, items: T[], owner: (x: T) => string | undefined): Array<{ owner?: string; items: T[] }> {
  const people = ledger.people ?? [];
  const names = [...people, ...new Set(items.map(owner).filter((o): o is string => !!o && !people.includes(o)))];
  return [
    ...names.map((n) => ({ owner: n, items: items.filter((x) => owner(x) === n) })),
    { items: items.filter((x) => !owner(x)) },
  ].filter((g) => g.items.length);
}

/** When the bank login is named after one person ("Chase Bank Ana"), its cards with no owner are theirs. */
export function guessOwners(ledger: Ledger): Ledger {
  const words = (s: string) => ` ${s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
  let changed = false;
  const accounts = ledger.accounts.map((a) => {
    if (!isCard(a.name) || a.owner || a.deleted) return a;
    const [feed] = feeds(ledger, a.name);
    const named = feed ? (ledger.people ?? []).filter((p) => words(feed.org).includes(words(p))) : [];
    if (named.length !== 1) return a;
    changed = true;
    return { ...a, owner: named[0], updatedAt: nowISO() };
  });
  return changed ? { ...ledger, accounts } : ledger;
}

/** A card's bank transactions. */
const bankTxns = (ledger: Ledger, card: string) =>
  ledger.transactions.filter((t) => t.externalId?.startsWith('simplefin:') && t.postings.some((p) => p.account === card));
const amountOn = (t: Transaction, card: string) => t.postings.find((p) => p.account === card)!.amount;
/** What the bank lists of a card starts and ends on a day by when it posted, not by when it was bought. */
const listedOn = (t: Transaction) => t.posted ?? t.date;

/** What the bank lists of a card. */
export interface Bought {
  date: string;
  posted: string;
  amount: Cents;
  names: string[];
}

export const boughtOn = (ledger: Ledger, card?: string | null, feed?: string): Bought[] => (card ? bankTxns(ledger, card) : [])
  .filter((t) => !feed || feedOf(t.externalId) === feed)
  .map((t) => ({ date: t.date, posted: listedOn(t), amount: amountOn(t, card!), names: itemNames(t.payee, t.narration) }));

/** On the days that both lists cover: how many purchases are on both, and how many the longer and the shorter one have. */
export function inCommon(xs: Bought[], ys: Bought[]): { shared: number; most: number; least: number } {
  const days = [xs, ys].map((list) => list.map((t) => t.posted).sort());
  const start = days.map((d) => d[0] ?? '9999').sort()[1];
  const end = days.map((d) => d[d.length - 1] ?? '').sort()[0];
  const covered = (t: Bought) => t.posted >= start && t.posted <= end;
  const counts = [xs, ys].map((list) => list.filter(covered).length);
  return {
    shared: pairUp(xs, ys, () => NEAR).filter(([x, y]) => covered(x) || covered(y)).length,
    most: Math.max(...counts),
    least: Math.min(...counts),
  };
}

/** Other purchases on the same days: two cards, even if the bank calls them the same. */
export function differ(xs: Bought[], ys: Bought[]): boolean {
  const { shared, most } = inCommon(xs, ys);
  return shared * 2 < most;
}

/** Each has purchases on the same days that the other lacks: two cards beyond doubt. */
function twoCards(xs: Bought[], ys: Bought[]): boolean {
  const { shared, least } = inCommon(xs, ys);
  return least - shared >= 3 && shared * 2 < least;
}

/** Transactions on `from` that the bank also reported on `into` (same dates and amount), each with its twin. */
function twins(ledger: Ledger, from: string, into: string): Map<string, Transaction> {
  const items = (card: string) => bankTxns(ledger, card)
    .map((t) => ({ t, date: t.date, posted: t.posted, amount: amountOn(t, card), names: itemNames(t.payee, t.narration) }));
  const pairs = pairUp(items(from), items(into), () => 0, (x, y) => feedOf(x.t.externalId) !== feedOf(y.t.externalId) && samePosted(x.t, y.t));
  return new Map(pairs.map(([x, y]) => [x.t.id, y.t]));
}

/** How many transactions mergeCards would count once instead of twice. */
export const sharedCount = (ledger: Ledger, from: string, into: string) => twins(ledger, from, into).size;

/** When the bank last gave data for a card. */
const refreshed = (ledger: Ledger, card: string) => {
  const b = ledger.bankBalances?.[card];
  return b?.refreshedAt ?? b?.fetchedAt ?? '';
};

/** Whether both cards are still getting their own data from the bank. A connection that stopped stays in the import. */
function bothConnected(ledger: Ledger, x: string, y: string): boolean {
  const days = [x, y].map((c) => refreshed(ledger, c).slice(0, 10)).sort();
  return [x, y].every((c) => liveFeeds(ledger, c).length > 0) && (!days[0] || addDays(days[0], 2) >= days[1]);
}

export interface Duplicate {
  from: Account;
  into: Account;
  shared: number;
  /** Beyond doubt the same card, so there is no need to ask. */
  certain: boolean;
}

/** Pairs of cards that look like one card: the same purchases on both, or an old connection of the same card. */
export function findDuplicates(ledger: Ledger): Duplicate[] {
  const cards = openCards(ledger).map((a) => ({ a, feeds: feeds(ledger, a.name), txns: bankTxns(ledger, a.name) }));
  const out: Duplicate[] = [];
  for (let i = 0; i < cards.length; i++) {
    for (let j = i + 1; j < cards.length; j++) {
      const x = cards[i], y = cards[j];
      if (keptApart(x.a, y.a)) continue;
      if (!x.feeds.some((f) => y.feeds.some((g) => sameBank(f.org, g.org)))) continue;
      const shared = sharedCount(ledger, x.a.name, y.a.name);
      // Compare only the days both cards cover.
      const days = [x, y].map((c) => c.txns.map(listedOn).sort());
      const start = days.map((d) => d[0] ?? '').sort()[1];
      const end = days.map((d) => d[d.length - 1] ?? '').sort()[0];
      const counts = days.map((d) => d.filter((date) => date >= start && date <= end).length);
      const inBoth = Math.min(...counts);
      const most = Math.max(...counts);
      const any = (alike: (f: Named, g: Named) => boolean) => x.feeds.some((f) => y.feeds.some((g) => alike(f, g)));
      const sameCard = any(sameBankCard);
      const ownersDiffer = !!x.a.owner && !!y.a.owner && x.a.owner !== y.a.owner;
      const samePurchases = shared >= 3 && shared >= inBoth * 0.6;
      const reconnected = sameCard && !ownersDiffer && !bothConnected(ledger, x.a.name, y.a.name)
        && !twoCards(boughtOn(ledger, x.a.name), boughtOn(ledger, y.a.name));
      const oneNumber = any(sameNumber) && shared >= most * 0.6;
      const [owed, other] = [x, y].map((c) => ledger.bankBalances?.[c.a.name]?.amount);
      const sameBalance = !!owed && owed === other;
      // A card that is hardly used: one name, and nothing on one that isn't on the other.
      const alike = sameCard && shared === most && (shared > 0 || sameBalance || (owed === 0 && other === 0 && !ownersDiffer));
      if (!samePurchases && !reconnected && !oneNumber && !alike) continue;
      // Every purchase on both, or nearly, can't be chance. With few of them, the bank's name for the card has to agree,
      // and with one or two also the balance. Same rule as scriptable/budget.js.
      const certain = !ownersDiffer && (oneNumber || (shared >= 5 && shared >= most * 0.9) || (alike && shared >= (sameBalance ? 1 : 3)));
      // Keep the card that has an owner, else the one with more history.
      const keepX = !!x.a.owner !== !!y.a.owner ? !!x.a.owner : x.txns.length >= y.txns.length;
      out.push(keepX ? { from: y.a, into: x.a, shared, certain } : { from: x.a, into: y.a, shared, certain });
    }
  }
  return out;
}

/** How many purchases on a card came in twice and are counted once now. */
export function countedOnce(ledger: Ledger, card: string): number {
  const mine = new Set(ledger.transactions.filter((t) => on(card, t) !== 0).map((t) => t.id));
  return Object.entries(ledger.tombstones ?? {})
    .filter(([id, t]) => t.of && mine.has(t.of) && t.externalId && !id.startsWith('same:')).length;
}

/** Two cards that look alike are two cards, you said. */
export function keepApart(ledger: Ledger, x: string, y: string): Ledger {
  const other: Record<string, string> = { [x]: y, [y]: x };
  return {
    ...ledger,
    accounts: ledger.accounts.map((a) => (other[a.name] && !a.notSame?.includes(other[a.name])
      ? { ...a, notSame: [...(a.notSame ?? []), other[a.name]], updatedAt: nowISO() } : a)),
  };
}

export const keptApart = (x: Account | undefined, y: Account | undefined) => !!x && !!y && (!!x.notSame?.includes(y.name) || !!y.notSame?.includes(x.name));

/** Put together the cards that are beyond doubt the same one. */
export function mergeCertain(ledger: Ledger): Ledger {
  let l = ledger;
  for (let i = 0; i < 20; i++) {
    const d = findDuplicates(l).find((x) => x.certain);
    if (!d) break;
    l = mergeCards(l, d.from.name, d.into.name);
  }
  return skipCopies(l);
}

/** Two connections that both bring one card the same purchases: read one of them, skip the other. */
function skipCopies(ledger: Ledger): Ledger {
  let l = ledger;
  for (const { name: card } of openCards(ledger)) {
    const broughtBy = (feed: string) => boughtOn(l, card, feed);
    const last = (feed: string) => broughtBy(feed).map((t) => t.posted).sort().pop() ?? '';
    const [main, ...others] = liveFeeds(l, card).sort((a, b) =>
      last(b.id).localeCompare(last(a.id)) || (a.updatedAt ?? '').localeCompare(b.updatedAt ?? '') || a.id.localeCompare(b.id));
    for (const f of others) {
      const { shared, most } = inCommon(broughtBy(main.id), broughtBy(f.id));
      if (shared < 3 || shared < most * 0.9) continue;
      const waiting = l.pendingCharges?.[card];
      l = {
        ...l,
        importAccounts: { ...l.importAccounts, [f.id]: { name: f.name, org: f.org, account: null, copyOf: card, updatedAt: nowISO() } },
        ...(waiting ? { pendingCharges: { ...l.pendingCharges, [card]: { ...waiting, items: waiting.items.filter((x) => !x.id.startsWith(`${f.id}:`)) } } } : {}),
      };
    }
  }
  return l;
}

/**
 * Turn two cards that are really one into one: everything on `from` moves to `into`, transactions the
 * bank reported on both are kept once, and `from` goes away. The owner, name and reviews of `into` are
 * kept. If both bank accounts are still arriving, only the one with the newer data is imported from now on.
 */
export function mergeCards(ledger: Ledger, from: string, into: string): Ledger {
  if (from === into || !isCard(from) || !isCard(into)) return ledger;
  const now = nowISO();
  const twin = twins(ledger, from, into);
  const reviews = new Map<string, Transaction>(); // kept copy -> the dropped copy you had reviewed
  for (const t of ledger.transactions) {
    const kept = twin.get(t.id);
    if (kept && kept.flag === '!' && t.flag !== '!') reviews.set(kept.id, t);
  }
  // Once the bank has reported a balance, a card's starting balance is settled (none means zero).
  const settled = !!ledger.bankBalances?.[into] || ledger.transactions.some((t) => t.externalId === `opening:${into}`);
  const move = (t: Transaction) => t.postings.map((p) => (p.account === from ? { ...p, account: into } : p));
  const tombstones = { ...ledger.tombstones };
  const transactions: Transaction[] = [];
  for (const t of ledger.transactions) {
    const opening = t.externalId === `opening:${from}`;
    const review = reviews.get(t.id);
    if (twin.has(t.id) || (opening && settled)) {
      tombstones[t.id] = { at: now, externalId: t.externalId, ...(twin.has(t.id) ? { of: twin.get(t.id)!.id } : {}) };
    } else if (review) {
      transactions.push({ ...review, id: t.id, externalId: t.externalId, postings: move(review), updatedAt: now });
    } else if (t.postings.some((p) => p.account === from)) {
      transactions.push({ ...t, postings: move(t), ...(opening ? { externalId: `opening:${into}` } : {}), updatedAt: now });
    } else {
      transactions.push(t);
    }
  }
  const [its, others] = [into, from].map((c) => liveFeeds(ledger, c).length);
  const keepFeed = its > 0 && !(its === 1 && others > 0 && refreshed(ledger, from) > refreshed(ledger, into));
  const skipped = keepFeed ? from : into;
  const importAccounts = Object.fromEntries(Object.entries(ledger.importAccounts ?? {}).map(([id, a]): [string, ImportAccount] => {
    const moved = a.copyOf === from ? { ...a, copyOf: into } : a;
    if (a.account === skipped && isLive(ledger, id)) return [id, { ...moved, account: null, copyOf: into, updatedAt: now }];
    if (a.account === from) return [id, { ...moved, account: into, updatedAt: now }];
    return [id, moved === a ? a : { ...moved, updatedAt: now }];
  }));
  const moveNewer = <T extends { fetchedAt: string }>(m: Record<string, T>) => {
    const out = { ...m };
    if (out[from] && !keepFeed && (!out[into] || out[from].fetchedAt >= out[into].fetchedAt)) out[into] = out[from];
    delete out[from];
    return out;
  };
  const { owner, art } = ledger.accounts.find((a) => a.name === from) ?? {};
  const first = transactions.filter((t) => t.postings.some((p) => p.account === into)).map((t) => t.date).sort()[0];
  const balances = ledger.bankBalances && moveNewer(ledger.bankBalances);
  if (settled && balances?.[into]) {
    // The card keeps its starting balance, and what is known about that.
    const { trial: _trial, late: _late, ...rest } = balances[into];
    const { trial, late } = ledger.bankBalances![into] ?? {};
    balances[into] = { ...rest, ...(trial ? { trial } : {}), ...(late ? { late } : {}) };
  }
  return {
    ...ledger,
    transactions,
    tombstones,
    importAccounts,
    accounts: ledger.accounts.map((a) => {
      if (a.name === from) return { ...a, deleted: true, closed: true, updatedAt: now };
      if (a.name !== into) return a;
      return { ...a, ...(!a.owner && owner ? { owner } : {}), ...(!a.art && art ? { art } : {}), ...(first && first < a.open ? { open: first } : {}), updatedAt: now };
    }),
    ...(balances ? { bankBalances: balances } : {}),
    ...(ledger.pendingCharges ? { pendingCharges: moveNewer(ledger.pendingCharges) } : {}),
  };
}

/**
 * Two people can have the same kind of card. When both were connected again at once, older versions of the app
 * took them for one: all purchases went onto one card, and the other was deleted. This brings the other back,
 * with what its own bank accounts brought in. `listed` is what the bank lists for an account now.
 */
export function untangle(ledger: Ledger, listed: (feed: string) => Listed[] = () => []): Ledger {
  let l = ledger;
  for (const { name: mixed } of openCards(ledger)) {
    const live = liveFeeds(l, mixed).map((f) => f.id);
    if (live.length < 2) continue;
    const bought = new Map(live.map((f) => [f, new Map<string, Bought>(listed(f).map((x) => [x.externalId, x]))]));
    for (const [id, t] of bankIds(l)) {
      const feed = feedOf(id);
      if (!feed || on(mixed, t) === 0) continue;
      const item = { date: t.date, posted: listedOn(t), amount: on(mixed, t), names: itemNames(t.payee, t.narration) };
      bought.set(feed, (bought.get(feed) ?? new Map<string, Bought>()).set(id, item));
    }
    // The bank accounts that belong together, by the purchases they share.
    const same = (x: string, y: string) => {
      const { shared, most } = inCommon([...bought.get(x)!.values()], [...bought.get(y)!.values()]);
      return shared >= 3 && shared * 2 >= most;
    };
    let groups: string[][] = [];
    for (const f of bought.keys()) {
      const mine = groups.filter((g) => g.some((x) => same(x, f)));
      groups = [...groups.filter((g) => !mine.includes(g)), [...mine.flat(), f]];
    }
    groups = groups.filter((g) => g.some((f) => live.includes(f)));
    // The deleted card still has its old bank account. The ones that moved with its purchases have its time.
    const links = Object.entries(l.importAccounts ?? {});
    const lost = (g: string[]) => l.accounts.find((a) => a.deleted && links.some(([id, x]) => x.account === a.name
      && (g.includes(id) || (!!a.updatedAt && g.some((f) => l.importAccounts?.[f]?.updatedAt === a.updatedAt)))))?.name;
    if (groups.every(lost)) continue;
    const items = (g: string[]) => g.flatMap((f) => [...bought.get(f)!.values()]);
    for (const g of groups) {
      const card = lost(g);
      if (!card || !groups.some((x) => x !== g && twoCards(items(x), items(g)))) continue;
      l = bringBack(l, card, mixed, new Set([...g, ...links.filter(([, x]) => x.account === card).map(([id]) => id)]));
    }
  }
  return l;
}

/** Undo a merge of `card` into `mixed`, for the bank accounts in `its`. */
function bringBack(ledger: Ledger, card: string, mixed: string, its: Set<string>): Ledger {
  const now = nowISO();
  const merged = ledger.accounts.find((a) => a.name === card)!.updatedAt; // everything it changed has this time
  const from = (externalId?: string) => its.has(feedOf(externalId) ?? '');
  const own = (t: Transaction) => from(t.externalId) ||
    ((byHand(t) || on(ADJUSTMENT_ACCOUNT, t) !== 0) && !!merged && t.updatedAt === merged);
  const transactions = ledger.transactions.map((t) => (on(mixed, t) !== 0 && own(t)
    ? { ...t, postings: t.postings.map((p) => (p.account === mixed ? { ...p, account: card } : p)), updatedAt: now } : t));
  const first = transactions.filter((t) => on(card, t) !== 0).map((t) => t.date).sort()[0];
  // Its next import sets its balance and starting balance. For the other card's balance, no telling which of the two it was.
  const { [mixed]: _m, [card]: _c, ...bankBalances } = ledger.bankBalances ?? {};
  const pending = ledger.pendingCharges?.[mixed];
  const isOwn = (x: { id: string }) => its.has(x.id.slice(0, x.id.lastIndexOf(':')));
  return {
    ...ledger,
    transactions,
    tombstones: Object.fromEntries(Object.entries(ledger.tombstones ?? {}).filter(([, x]) => x.of || x.at !== merged || !from(x.externalId))),
    accounts: ledger.accounts.map((a) => {
      if (a.name !== card) return a;
      const { deleted: _deleted, closed: _closed, ...open } = a;
      return { ...open, ...(first && first < a.open ? { open: first } : {}), updatedAt: now };
    }),
    importAccounts: Object.fromEntries(Object.entries(ledger.importAccounts ?? {})
      .map(([id, a]) => [id, its.has(id) && a.account === mixed ? { ...a, account: card, updatedAt: now } : a])),
    bankBalances,
    ...(pending ? {
      pendingCharges: {
        ...ledger.pendingCharges,
        [card]: { ...pending, items: pending.items.filter(isOwn) },
        [mixed]: { ...pending, items: pending.items.filter((x) => !isOwn(x)) },
      },
    } : {}),
  };
}

/** Give one bank account its own card again, with everything that was imported from it. */
export function splitCard(ledger: Ledger, id: string, label: string): Ledger {
  const feed = ledger.importAccounts?.[id];
  const old = feed?.account;
  if (!feed || !old || !isCard(old)) return ledger;
  const now = nowISO();
  const base = `Liabilities:CreditCard:${toAccountComponent(feed.name || feed.org)}`;
  let name = base;
  for (let i = 2; ledger.accounts.some((a) => a.name === name); i++) name = `${base}-${i}`;
  const transactions = ledger.transactions.map((t) => (t.externalId?.startsWith(`simplefin:${id}:`)
    ? { ...t, postings: t.postings.map((p) => (p.account === old ? { ...p, account: name } : p)), updatedAt: now } : t));
  const open = transactions.filter((t) => t.postings.some((p) => p.account === name)).map((t) => t.date).sort()[0] ?? now.slice(0, 10);
  return {
    ...ledger,
    transactions,
    accounts: [...ledger.accounts, { name, label, open, updatedAt: now }],
    importAccounts: { ...ledger.importAccounts, [id]: { name: feed.name, org: feed.org, account: name, updatedAt: now } },
  };
}
