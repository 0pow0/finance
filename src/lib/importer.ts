// Turns bank-feed data (from the daily SimpleFIN job) into ledger transactions awaiting review.

import { addDays, todayISO } from './dates';
import {
  OPENING_ACCOUNT, isCard, isCategory, newId, nowISO, toAccountComponent,
  type BankBalance, type DeletedItem, type ImportAccount, type Ledger, type PendingCharge, type Transaction,
} from './ledger';
import { onTrial } from './balances';
import { bankName, boughtOn, differ, guessOwners, inCommon, keptApart, mergeCards, sameBankCard, sameText, shortBank, untangle } from './cards';
import { NEAR, bankIds, feedOf, itemNames, matchListed, on, waiting, type Listed } from './doubles';
import { parseCents } from './money';
import { FALLBACK, classify, learnHistory, payeeKey, type History } from './classify';

/** What the daily job encrypts into inbox/*.json (see importer/import.mjs). */
export interface ImportPayload {
  v: 1;
  fetchedAt: string;
  accounts: Array<{
    id: string; name: string; org: string; currency: string;
    /** Bank-reported balance (negative = owed on a card), as of balanceDate (unix seconds). */
    balance?: string; balanceDate?: number | null;
    /** Sum of pending (not yet posted) transactions. */
    pending?: string;
  }>;
  transactions: Array<{
    id: string;
    account: string;
    posted: number;
    transactedAt?: number | null;
    amount: string;
    description: string;
    payee?: string;
    pending?: boolean;
  }>;
}

export function assertPayload(x: unknown): asserts x is ImportPayload {
  const p = x as ImportPayload;
  if (!p || p.v !== 1 || !Array.isArray(p.accounts) || !Array.isArray(p.transactions)) throw new Error('Bad import file');
}

/** Well-known merchants whose bank descriptions are hard to clean generically. */
const KNOWN_MERCHANTS: Array<[RegExp, string]> = [
  [/^(amzn|amazon)\b|amazon\.com|amzn mktp/i, 'Amazon'],
  [/uber\s*\*?\s*eats/i, 'Uber Eats'],
  [/^uber\b/i, 'Uber'],
  [/^lyft\b/i, 'Lyft'],
  [/^doordash\b/i, 'DoorDash'],
  [/^grubhub\b/i, 'Grubhub'],
  [/^instacart\b/i, 'Instacart'],
  [/^costco\b/i, 'Costco'],
  [/^trader joe/i, 'Trader Joe’s'],
  [/^whole ?foods/i, 'Whole Foods'],
  [/^cvs\b/i, 'CVS'],
  [/^walgreens\b/i, 'Walgreens'],
  [/^pg ?& ?e\b/i, 'PG&E'],
  [/^amc\b/i, 'AMC Theatres'],
  [/^netflix/i, 'Netflix'],
  [/^spotify/i, 'Spotify'],
  [/^apple\.com|^apple store/i, 'Apple'],
  [/^google\b/i, 'Google'],
  [/^target\b/i, 'Target'],
  [/^walmart|^wal-mart|^wm supercenter/i, 'Walmart'],
  [/^starbucks/i, 'Starbucks'],
  [/^(the )?home depot/i, 'The Home Depot'],
  [/^lowe'?s\b/i, 'Lowe’s'],
  [/^chipotle/i, 'Chipotle'],
  [/^mcdonald/i, 'McDonald’s'],
  [/^shell\b/i, 'Shell'],
  [/^chevron/i, 'Chevron'],
  [/^united airlines|^united \d/i, 'United Airlines'],
  [/^delta air/i, 'Delta Air Lines'],
  [/^southwest/i, 'Southwest Airlines'],
  [/^safeway/i, 'Safeway'],
  [/^7-eleven|^7 eleven/i, '7-Eleven'],
];

const SMALL_WORDS = new Set(['and', 'or', 'of', 'the', 'a', 'an', 'in', 'on', 'at', 'for', 'to', 'by']);
const KEEP_UPPER = /^(?:[A-Z]{2,3}|[A-Z]&[A-Z]|[A-Z]+&[A-Z]+)$/; // CVS, AMC, PG&E, H&M
const DROP_WORDS = /\b(WHSE|MKTPL|MKTP|PMT|PYMT|ONLINE|WEB|INC|LLC|CO|CORP|USA|US|STORE)\b/gi;

function titleCase(s: string): string {
  return s.split(' ').map((w, i) => {
    if (KEEP_UPPER.test(w) && !SMALL_WORDS.has(w.toLowerCase())) return w;
    const lower = w.toLowerCase();
    if (i > 0 && SMALL_WORDS.has(lower)) return lower;
    return lower.replace(/(^|[-/])([a-z])/g, (_, sep, c) => sep + c.toUpperCase());
  }).join(' ');
}

/** "TST* BLUE BOTTLE COFFEE #123 OAKLAND CA" -> "Blue Bottle Coffee" (best effort). */
export function cleanPayee(raw: string): string {
  const original = raw.trim().replace(/\s+/g, ' ');
  for (const [re, name] of KNOWN_MERCHANTS) if (re.test(original)) return name;
  let s = original.replace(/^(SQ|TST|PY|SP|DD|PP|IC|PAYPAL|APL|BT|CKE|SPO|FS)\s*\*\s*/i, '');
  const star = s.indexOf('*');
  if (star > 0) s = s.slice(0, star); // "MERCHANT*REFERENCE": keep the merchant
  s = s.replace(/\s+(#\s*\d+|\d{3,}).*$/, ''); // store numbers and what follows
  s = s.replace(/\s+[A-Z][A-Z]+(?:\s+[A-Z]+)?\s+[A-Z]{2}$/, ''); // trailing "CITY ST"
  s = s.replace(/\b(\w+) S\b/g, "$1'S"); // "JOE S" -> "JOE'S"
  s = s.replace(/\b[\w-]+\.(com|net|org)\b.*$/i, (m) => (s.trim() === m.trim() ? m : '')); // trailing web address
  if (s === s.toUpperCase()) s = s.replace(DROP_WORDS, ' ');
  s = s.replace(/[*#]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) s = original;
  if (s === s.toUpperCase()) {
    s = titleCase(s).replace(/'S\b/g, "’s").replace(/'s\b/g, '’s');
    s = s.replace(/\.(Com|Net|Org|Io|Co)\b/g, (m) => m.toLowerCase());
  }
  return s;
}

const PAYMENT_RE = /payment|autopay|thank you|pymt|online transfer/i;

/** Best category guess: what you chose before for this store, else the merchant list, else Other. */
export function guessCategory(ledger: Ledger, payee: string, raw: string, history?: History): string {
  return classify(ledger, payee, raw, history);
}

/** Checking, savings and investment accounts: not credit cards, so skipped unless you turn them on. */
const NOT_A_CARD_RE = /checking|chk\b|ckg\b|savings|\bsav\b|money market|\bmma\b|brokerage|invest|retire|\bira\b|401|\bhsa\b|\bcd\b|certificate|deposit|mortgage|auto loan|student loan/i;

export function looksLikeBankAccount(acct: { name: string; org: string }): boolean {
  return NOT_A_CARD_RE.test(acct.name);
}

const withoutDigits = (name: string) => name.replace(/\s*\(?[.…]*\d{4}\)?\s*$/, '').trim(); // drop "(...1234)"

/** "CREDIT CARD" -> "Credit Card". Names that aren't all in capitals stay as they are. */
const calm = (name: string) => (/[a-z]/.test(name) ? name : name.replace(/[A-Z]{3,}/g, (w) => w[0] + w.slice(1).toLowerCase()));

/** A clear card name from the bank account, e.g. "Chase Sapphire Preferred", "Amex Gold Card". */
export function cardLabel(acct: { name: string; org: string }, asWritten = false): string {
  const bank = bankName(acct.org);
  const name = asWritten ? withoutDigits(acct.name) : calm(withoutDigits(acct.name));
  if (!name) return bank || acct.org;
  const said = bank === 'Amex' ? /american express|amex/i.test(name) : name.toLowerCase().includes(bank.toLowerCase());
  return said ? name : `${bank} ${name}`;
}

/** What the app called a card before: the bank was often in it twice, as in "Chase Ana Chase Sapphire". */
function oldLabel(acct: { name: string; org: string }): string {
  const bank = shortBank(acct.org);
  const name = withoutDigits(acct.name);
  if (!name) return bank || acct.org;
  return !bank || name.toLowerCase().includes(bank.toLowerCase()) ? name : `${bank} ${name}`;
}

const DEFAULT_CARD_LABELS = new Set(['Chase', 'American Express']);

/** Give cards a clear name in place of one the app made up before. A name you gave stays. */
function clearLabels(ledger: Ledger): Ledger {
  let changed = false;
  const accounts = ledger.accounts.map((a) => {
    if (!isCard(a.name) || a.deleted) return a;
    const feed = Object.values(ledger.importAccounts ?? {})
      .find((f) => f.account === a.name && (DEFAULT_CARD_LABELS.has(a.label) || [oldLabel(f), cardLabel(f, true)].includes(a.label)));
    if (!feed || cardLabel(feed) === a.label) return a;
    changed = true;
    return { ...a, label: cardLabel(feed), updatedAt: nowISO() };
  });
  return changed ? { ...ledger, accounts } : ledger;
}

/** What the bank lists for an account now, without what is pending. */
function listedFor(payload: ImportPayload, id: string): Listed[] {
  return payload.transactions.flatMap((t) => {
    const amount = t.account === id && !t.pending ? parseCents(t.amount) : null;
    if (!amount) return [];
    const raw = (t.payee || t.description || '').trim();
    return [{
      externalId: `simplefin:${t.account}:${t.id}`, amount, names: itemNames(cleanPayee(raw), raw),
      date: localDate(t.transactedAt || t.posted), posted: localDate(t.posted || t.transactedAt || 0),
    }];
  });
}

/** The card that has a bank account's purchases already. */
function homeOf(ledger: Ledger, feed: string): string | undefined {
  const own = ledger.transactions.filter((t) => feedOf(t.externalId) === feed);
  const [home] = ledger.accounts.filter((a) => isCard(a.name) && !a.closed)
    .map((a) => ({ name: a.name, count: own.filter((t) => on(a.name, t) !== 0).length }))
    .filter((x) => x.count).sort((x, y) => y.count - x.count);
  return home?.name;
}

/** Pick which ledger card a newly seen bank account should import into. `incoming` is what it lists. */
function autoMap(ledger: Ledger, mapped: Set<string>, acct: { name: string; org: string }, incoming: Listed[]): { account: string; create?: string } {
  const text = `${acct.org} ${acct.name}`.toLowerCase();
  const brand = /american express|amex/.test(text) ? /amex|american express/i : /chase/.test(text) ? /chase/i : null;
  // A card that no bank account goes into: one you added yourself, or one from a file the ledger was restored from.
  const [match] = ledger.accounts.filter((c) => isCard(c.name) && !c.closed && !mapped.has(c.name))
    .map((c) => ({ ...c, bought: boughtOn(ledger, c.name) }))
    .filter((c) => !differ(c.bought, incoming))
    .map((c) => ({ ...c, named: [cardLabel(acct), oldLabel(acct)].some((x) => sameText(c.label, x)), shared: inCommon(c.bought, incoming).shared }))
    .filter((c) => c.named || c.shared >= 3 || (brand?.test(`${c.name} ${c.label}`) && (c.shared || !c.bought.length)))
    .sort((x, y) => y.shared - x.shared || Number(y.named) - Number(x.named));
  if (match) return { account: match.name };
  // A new card account, named after the bank account.
  const base = `Liabilities:CreditCard:${toAccountComponent(acct.name || acct.org)}`;
  let name = base;
  for (let i = 2; ledger.accounts.some((a) => a.name === name); i++) name = `${base}-${i}`;
  return { account: name, create: cardLabel(acct) };
}

/** Money coming in that pays the card off, as opposed to a refund. Same rule as scriptable/budget.js. */
function isPaymentText(spend: number, t: { payee?: string; description?: string }): boolean {
  return spend < 0 && PAYMENT_RE.test(`${t.description ?? ''} ${t.payee ?? ''}`);
}

function localDate(unix: number): string {
  return todayISO(new Date(unix * 1000));
}

/** Add new bank transactions to the ledger (flagged for review). Returns how many were added. */
export function applyImport(ledger: Ledger, payload: ImportPayload): { ledger: Ledger; added: number } {
  const now = nowISO();
  ledger = untangle(ledger, (feed) => listedFor(payload, feed));
  let accounts = [...ledger.accounts];
  const importAccounts: Record<string, ImportAccount> = { ...ledger.importAccounts };
  // Bank accounts whose purchases are on a card already: the ledger was restored from a file, which doesn't have them.
  for (const a of payload.accounts) {
    const home = importAccounts[a.id] ? undefined : homeOf(ledger, a.id);
    if (home) importAccounts[a.id] = { name: a.name, org: a.org, account: home, updatedAt: now };
  }

  const mapped = new Set(Object.values(importAccounts).map((a) => a.account).filter((a): a is string => !!a));
  // Accounts we knew before but that are missing from this import: likely re-linked under a new id.
  const inPayload = new Set(payload.accounts.map((a) => a.id));
  const gone = new Map(Object.entries(importAccounts).filter(([id]) => !inPayload.has(id)));
  // A card that still arrives under a known id wasn't re-linked. A new account like it is a second connection
  // of it, or someone else's card; `findDuplicates` tells which.
  const arriving = new Set(payload.accounts.map((a) => importAccounts[a.id]?.account).filter((a): a is string => !!a));
  for (const a of payload.accounts) {
    if (importAccounts[a.id]) continue;
    // Same card name or last digits at the same bank (the connection's display name may change, e.g. "Chase Bank Rui").
    // With several candidates, prefer the one whose purchases this account lists too.
    const incoming = listedFor(payload, a.id);
    const bought = (o: ImportAccount) => boughtOn(ledger, o.account ?? o.copyOf);
    const [old] = [...gone].filter(([, o]) => sameBankCard(o, a) && !(o.account && arriving.has(o.account)) && !differ(bought(o), incoming))
      .map(([id, o]) => ({ id, ...o, shared: inCommon(bought(o), incoming).shared }))
      .sort((x, y) => y.shared - x.shared || Number(sameText(y.org, a.org)) - Number(sameText(x.org, a.org)));
    if (old) {
      gone.delete(old.id);
      const { account, copyOf } = old;
      if (account) arriving.add(account);
      importAccounts[a.id] = { name: a.name, org: a.org, account, ...(copyOf ? { copyOf } : {}), updatedAt: now };
      continue;
    }
    if ((a.currency && a.currency !== 'USD') || looksLikeBankAccount(a)) {
      importAccounts[a.id] = { name: a.name, org: a.org, account: null, updatedAt: now };
      continue;
    }
    const pick = autoMap({ ...ledger, accounts }, mapped, a, incoming);
    if (pick.create) accounts.push({ name: pick.account, label: pick.create, open: todayISO(), updatedAt: now });
    mapped.add(pick.account);
    importAccounts[a.id] = { name: a.name, org: a.org, account: pick.account, updatedAt: now };
  }

  // Two bank accounts on one card that list the same purchases are two connections of it.
  payload.accounts.forEach((a, i) => {
    const it = importAccounts[a.id];
    const first = payload.accounts.slice(0, i).find((b) => it.account && importAccounts[b.id].account === it.account);
    if (!first) return;
    const { shared, most } = inCommon(listedFor(payload, first.id), listedFor(payload, a.id));
    const sameBalance = !!parseCents(a.balance ?? '0') && a.balance === first.balance;
    if (shared >= most * 0.9 && (shared >= 3 || (sameBalance && shared === most))) {
      importAccounts[a.id] = { ...it, account: null, copyOf: it.account!, updatedAt: now };
    }
  });

  // Of a card's connections only the one with the newest data from the bank is read, so nothing counts twice. A bank
  // login that needs attention stays listed, with its old data. Same rule as scriptable/budget.js.
  const refreshed = (a: ImportPayload['accounts'][number]) => a.balanceDate || Date.parse(payload.fetchedAt) / 1000;
  for (const card of new Set(payload.accounts.map((a) => importAccounts[a.id].copyOf).filter((c): c is string => !!c))) {
    const its = payload.accounts.filter((a) => [importAccounts[a.id].account, importAccounts[a.id].copyOf].includes(card));
    const mains = its.filter((a) => !importAccounts[a.id].copyOf);
    const isRead = (a: { id: string }) => Number(importAccounts[a.id].account === card);
    const [best] = [...its].sort((x, y) => refreshed(y) - refreshed(x) || isRead(y) - isRead(x));
    const open = accounts.some((x) => x.name === card && !x.deleted);
    for (const a of its) {
      const { copyOf, ...it } = importAccounts[a.id];
      if (!copyOf && !open) continue;
      // Two bank accounts that you put on one card yourself are both read.
      const read = open && (mains.length > 1 ? !copyOf : a === best);
      const main = read && mains.length > 0;
      if (it.account === (read ? card : null) && !copyOf === main) continue;
      importAccounts[a.id] = { ...it, account: read ? card : null, ...(main ? {} : { copyOf: card }), updatedAt: now };
    }
  }

  // Purchases that are on a card already under another id: the card was connected again, or the bank renumbered them.
  for (const a of payload.accounts) {
    const target = importAccounts[a.id]?.account;
    if (!target) continue;
    ledger = matchListed(ledger, target, a.id, listedFor(payload, a.id), (feed) => inPayload.has(feed) && importAccounts[feed]?.account === target);
  }
  const ids = bankIds(ledger);
  const listedNow = new Set(payload.transactions.filter((t) => !t.pending).map((t) => `simplefin:${t.account}:${t.id}`));

  const seen = new Set<string>();
  for (const t of ledger.transactions) if (t.externalId) seen.add(t.externalId);
  const dropped = new Set(Object.values(ledger.tombstones ?? {}).map((x) => x.externalId).filter((x): x is string => !!x));
  for (const id of dropped) seen.add(id);

  const history = learnHistory(ledger);
  const mine = payload.transactions.filter((t) => importAccounts[t.account]?.account);
  ledger = { ...ledger, transactions: matchedToBank(ledger, { ...payload, transactions: mine }, now, history) };
  const working: Ledger = { ...ledger, accounts };
  const added: Transaction[] = [];
  const deleted: Array<DeletedItem & { card: string }> = [];
  for (const t of mine) {
    if (t.pending) continue;
    const target = importAccounts[t.account].account!;
    const externalId = `simplefin:${t.account}:${t.id}`;
    const bankAmount = parseCents(t.amount);
    if (bankAmount === null || bankAmount === 0) continue;

    const raw = (t.payee || t.description || '').trim();
    const payee = cleanPayee(raw) || 'Unknown';
    const spend = -bankAmount; // card purchases come as negative amounts
    const date = localDate(t.transactedAt || t.posted);
    const posted = localDate(t.posted || t.transactedAt || 0);
    const isPayment = isPaymentText(spend, t);
    const category = () => (isPayment ? 'Assets:Bank:Checking' : guessCategory(working, payee, raw, history));
    if (seen.has(externalId)) {
      const kept = ids.get(externalId)?.externalId;
      if (!kept && dropped.has(externalId)) {
        deleted.push({ card: target, externalId, date, payee: isPayment ? 'Card payment' : payee, amount: bankAmount, category: category() });
      }
      // Two ids that one account lists side by side are two purchases, whatever was noted before.
      if (!kept || kept === externalId || !listedNow.has(kept) || feedOf(kept) !== t.account) continue;
    }
    seen.add(externalId);

    const other = category();
    added.push({
      id: newId(),
      date,
      posted,
      flag: '!',
      payee: isPayment ? 'Card payment' : payee,
      narration: raw !== payee ? raw : '',
      postings: [
        { account: other, amount: spend },
        { account: target, amount: -spend },
      ],
      tags: [],
      source: 'simplefin',
      externalId,
      updatedAt: now,
    });
  }

  // Pending charges: replace each card's snapshot with what the bank shows now.
  const pendingCharges: NonNullable<Ledger['pendingCharges']> = { ...ledger.pendingCharges };
  const begun = new Set<string>();
  for (const a of payload.accounts) {
    const target = importAccounts[a.id]?.account;
    if (!target) continue;
    if (pendingCharges[target] && pendingCharges[target].fetchedAt > payload.fetchedAt) continue;
    const items: PendingCharge[] = begun.has(target) ? [...pendingCharges[target].items] : []; // two bank accounts on one card
    begun.add(target);
    for (const t of payload.transactions) {
      if (!t.pending || t.account !== a.id) continue;
      const cents = parseCents(t.amount);
      if (cents === null || cents === 0) continue;
      const raw = (t.payee || t.description || '').trim();
      const payee = cleanPayee(raw) || 'Unknown';
      items.push({
        id: `${t.account}:${t.id}`,
        date: localDate(t.transactedAt || t.posted || Date.parse(payload.fetchedAt) / 1000),
        payee,
        description: raw,
        amount: -cents,
        category: guessCategory(working, payee, raw, history),
        ...(isPaymentText(-cents, t) ? { payment: true } : {}),
      });
    }
    pendingCharges[target] = { fetchedAt: payload.fetchedAt, items: items.sort((x, y) => (x.date < y.date ? 1 : -1)) };
  }

  // Bank balances, and a starting balance per card so the ledger can match the bank.
  const bankBalances: Record<string, BankBalance> = { ...ledger.bankBalances };
  const allTxns = [...ledger.transactions, ...added];
  const taken = new Set(allTxns.map((t) => t.externalId));
  const reported = new Map<string, BankBalance & { parts: NonNullable<BankBalance['parts']> }>();
  for (const a of payload.accounts) {
    const target = importAccounts[a.id]?.account;
    const amount = a.balance !== undefined ? parseCents(a.balance) : null;
    if (!target || !isCard(target) || amount === null) continue;
    const asOf = localDate(a.balanceDate || Date.parse(payload.fetchedAt) / 1000);
    const pending = parseCents(a.pending ?? '0') ?? 0;
    const other = reported.get(target); // two bank accounts on one card: their balances add up
    reported.set(target, {
      amount: amount + (other?.amount ?? 0), asOf: other && other.asOf > asOf ? other.asOf : asOf,
      pending: pending + (other?.pending ?? 0), fetchedAt: payload.fetchedAt,
      ...(a.balanceDate ? { refreshedAt: new Date(a.balanceDate * 1000).toISOString() } : {}),
      parts: { ...other?.parts, [a.id]: { amount, pending } },
    });
  }
  const confirmed = new Set(added.map((t) => t.id));
  for (const [id, t] of ids) if (listedNow.has(id)) confirmed.add(t.id);
  const listedFrom = (feed: string) => mine.filter((t) => t.account === feed && !t.pending)
    .map((t) => localDate(t.posted || t.transactedAt || 0)).sort()[0] ?? '9999';
  for (const [target, { parts, ...balance }] of reported) {
    const { amount, asOf } = balance;
    const prev = bankBalances[target];
    if (!prev || payload.fetchedAt >= prev.fetchedAt) {
      // What the bank no longer lists, and what it lists that was deleted here, in case the card doesn't match.
      const start = Object.keys(parts).map(listedFrom).sort().pop()!;
      const unlisted = allTxns.filter((t) => feedOf(t.externalId) && on(target, t) !== 0 && !confirmed.has(t.id) &&
        ((t.posted ?? t.date) > start || prev?.unlisted?.includes(t.id))).map((t) => t.id);
      const missing = [
        ...(prev?.deleted ?? []).filter((d) => d.date <= start && !listedNow.has(d.externalId)),
        ...deleted.filter((d) => d.card === target).map(({ card: _, ...d }) => d),
      ];
      const before = prev?.matched && addDays(prev.matched.on, -NEAR);
      const late = [...(prev?.late ?? []), ...added.filter((t) => before && t.posted && t.posted < before && on(target, t) !== 0).map((t) => t.id)];
      bankBalances[target] = {
        ...balance,
        ...(Object.keys(parts).length > 1 ? { parts } : {}),
        ...(prev?.matched ? { matched: prev.matched } : {}),
        ...(prev?.trial ? { trial: prev.trial } : {}),
        ...(late.length ? { late } : {}),
        ...(unlisted.length ? { unlisted } : {}),
        ...(missing.length ? { deleted: missing } : {}),
      };
    }
    // The starting balance is set once: the first time the bank reports this card's balance. Older versions of the
    // app could lose it by putting two cards together.
    const openingId = `opening:${target}`;
    const lost = dropped.has(openingId) && !prev?.matched && !prev?.trial;
    if ((prev && !lost) || taken.has(openingId)) continue;
    taken.add(openingId);
    bankBalances[target] = onTrial(bankBalances[target]);
    const early = new Set(waiting({ ...ledger, transactions: allTxns, pendingCharges, bankBalances }, target));
    const onCard = allTxns.filter((t) => on(target, t) !== 0);
    const sum = onCard.filter((t) => t.date <= asOf && !early.has(t)).reduce((s, t) => s + on(target, t), 0);
    const diff = amount - sum;
    if (diff === 0) continue;
    const first = onCard.map((t) => t.date).sort()[0] ?? asOf;
    const opening: Transaction = {
      id: newId(),
      date: addDays(first < asOf ? first : asOf, -1),
      flag: '*',
      payee: 'Starting balance',
      narration: 'Balance owed before the first bank import',
      postings: [
        { account: target, amount: diff },
        { account: OPENING_ACCOUNT, amount: -diff },
      ],
      tags: [],
      source: 'import',
      externalId: openingId,
      updatedAt: now,
    };
    added.push(opening);
    allTxns.push(opening);
  }

  // Make sure every account used exists and opens on or before its first use.
  for (const t of added) {
    for (const p of t.postings) {
      const a = accounts.find((x) => x.name === p.account);
      if (!a) accounts.push({ name: p.account, label: p.account.split(':').pop()!.replace(/-/g, ' '), open: t.date, updatedAt: now });
      else if (t.date < a.open) accounts = accounts.map((x) => (x.name === p.account ? { ...x, open: t.date, updatedAt: now } : x));
    }
  }

  const newest = !ledger.lastImportAt || payload.fetchedAt >= ledger.lastImportAt;
  const lastImportAt = newest ? payload.fetchedAt : ledger.lastImportAt;
  const lastImportAccounts = newest ? payload.accounts.map((a) => a.id) : ledger.lastImportAccounts;
  const result: Ledger = {
    ...ledger, accounts, importAccounts, transactions: [...recategorized({ ...ledger, accounts, transactions: recleaned(ledger.transactions, now) }, now, history), ...added], lastImportAt,
    ...(Object.keys(bankBalances).length ? { bankBalances } : {}),
    ...(Object.keys(pendingCharges).length ? { pendingCharges } : {}),
    ...(lastImportAccounts ? { lastImportAccounts } : {}),
  };
  const repaired = repairRelinks(result);
  const removed = result.transactions.length - repaired.ledger.transactions.length;
  return {
    ledger: clearLabels(guessOwners(repaired.ledger)),
    added: Math.max(0, added.filter((t) => !t.externalId?.startsWith('opening:')).length - removed),
  };
}

/**
 * Undo duplicates left by a bank reconnect that wasn't recognized: a bank account re-added under a
 * new id (same card name or last digits, same bank) got its own new card. Move it back onto the original card,
 * drop transactions already imported there, the extra starting balance and the extra card.
 * Owners, categories and reviews on the original card are kept.
 */
export function repairRelinks(ledger: Ledger): { ledger: Ledger; repaired: number } {
  const current = new Set(ledger.lastImportAccounts ?? []);
  if (!current.size) return { ledger, repaired: 0 };
  let l = ledger;
  let repaired = 0;
  for (const nid of current) {
    const n = l.importAccounts?.[nid];
    if (!n?.account) continue;
    const cardNew = n.account;
    // Only repair cards that this bank account alone feeds.
    if (Object.entries(l.importAccounts ?? {}).some(([id, x]) => id !== nid && current.has(id) && x.account === cardNew)) continue;
    // A card that already took over an older connection is settled. Two people can have the same kind of card,
    // and both may have been reconnected.
    if (Object.values(l.importAccounts ?? {}).some((o) => o !== n && o.account === cardNew && sameBankCard(o, n))) continue;
    const account = (card: string) => l.accounts.find((a) => a.name === card);
    const ownerOf = (card: string) => account(card)?.owner;
    const live = (card: string) => Object.entries(l.importAccounts ?? {}).some(([id, x]) => current.has(id) && x.account === card);
    const mine = boughtOn(l, cardNew);
    const candidates = new Set(Object.entries(l.importAccounts ?? {}).filter(([oid, o]) =>
      oid !== nid && !current.has(oid) && o.account && o.account !== cardNew &&
      sameBankCard(o, n) && !live(o.account) && !keptApart(account(o.account), account(cardNew)) && !differ(boughtOn(l, o.account), mine) &&
      (!ownerOf(cardNew) || !ownerOf(o.account) || ownerOf(cardNew) === ownerOf(o.account)) &&
      l.accounts.some((a) => a.name === o.account && !a.deleted)).map(([, o]) => o.account!));
    const [best, next] = [...candidates].map((card) => ({ card, shared: inCommon(boughtOn(l, card), mine).shared }))
      .sort((x, y) => y.shared - x.shared);
    if (!best || best.shared === next?.shared) continue; // none, or can't tell which
    l = mergeCards(l, cardNew, best.card);
    repaired++;
  }
  return { ledger: l, repaired };
}

/** Remove imported transactions from one bank-feed account that haven't been reviewed yet. */
export function removeUnreviewedImports(ledger: Ledger, importAccountId: string): { ledger: Ledger; removed: number } {
  const prefix = `simplefin:${importAccountId}:`;
  const doomed = ledger.transactions.filter((t) => t.flag === '!' && t.externalId?.startsWith(prefix));
  const at = nowISO();
  const tombstones = { ...ledger.tombstones };
  for (const t of doomed) tombstones[t.id] = { at, externalId: t.externalId };
  const ids = new Set(doomed.map((t) => t.id));
  return {
    ledger: { ...ledger, transactions: ledger.transactions.filter((t) => !ids.has(t.id)), tombstones },
    removed: doomed.length,
  };
}

export function importedCount(ledger: Ledger, importAccountId: string): { total: number; unreviewed: number } {
  const prefix = `simplefin:${importAccountId}:`;
  let total = 0, unreviewed = 0;
  for (const t of ledger.transactions) {
    if (!t.externalId?.startsWith(prefix)) continue;
    total++;
    if (t.flag === '!') unreviewed++;
  }
  return { total, unreviewed };
}

/**
 * The bank decides the amount, the date and whether money in is a payment or a refund. Put those
 * back on imported transactions that say something else; categories and notes stay as you set them.
 */
function matchedToBank(ledger: Ledger, payload: ImportPayload, now: string, history: History): Transaction[] {
  const bank = new Map(payload.transactions.filter((t) => !t.pending).map((t) => [`simplefin:${t.account}:${t.id}`, t]));
  const byTxn = new Map<string, ImportPayload['transactions'][number]>();
  for (const [id, t] of bankIds(ledger)) if (bank.has(id) && (!byTxn.has(t.id) || id === t.externalId)) byTxn.set(t.id, bank.get(id)!);
  return ledger.transactions.map((t) => {
    const b = byTxn.get(t.id);
    const cents = b ? parseCents(b.amount) : null;
    if (!b || !cents || t.postings.length !== 2) return t;
    const card = t.postings.find((p) => isCard(p.account));
    const other = t.postings.find((p) => p !== card);
    if (!card || !other) return t;
    const spend = -cents;
    const date = localDate(b.transactedAt || b.posted);
    const isPayment = isPaymentText(spend, b);
    const raw = (b.payee || b.description || '').trim();
    const account = isPayment === !isCategory(other.account) ? other.account
      : isPayment ? 'Assets:Bank:Checking' : guessCategory(ledger, cleanPayee(raw) || 'Unknown', raw, history);
    const posted = localDate(b.posted || b.transactedAt || 0);
    if (t.date === date && t.posted === posted && other.amount === spend && card.amount === -spend && account === other.account) return t;
    return { ...t, date, posted, postings: [{ account, amount: spend }, { account: card.account, amount: -spend }], updatedAt: now };
  });
}

/** All pending charges, newest first, with the card they're on. */
export function allPending(ledger: Ledger): Array<PendingCharge & { card: string }> {
  return Object.entries(ledger.pendingCharges ?? {})
    .flatMap(([card, snap]) => snap.items.map((p) => ({ ...p, card })))
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

/** Re-apply the store-name cleanup to imported transactions that haven't been reviewed yet. */
function recleaned(txns: Transaction[], now: string): Transaction[] {
  return txns.map((t) => {
    if (t.source !== 'simplefin' || t.flag !== '!' || !t.narration || t.payee === 'Card payment') return t;
    const payee = cleanPayee(t.narration);
    return payee && payee !== t.payee ? { ...t, payee, updatedAt: now } : t;
  });
}

/**
 * Re-guess categories for imported purchases you haven't reviewed, and for reviewed ones left in
 * Other, so a better guess (or something you taught it since) applies to them too.
 */
function recategorized(ledger: Ledger, now: string, history: History): Transaction[] {
  return ledger.transactions.map((t) => {
    if (t.source !== 'simplefin' || t.payee === 'Card payment' || t.postings.length !== 2) return t;
    const i = t.postings.findIndex((p) => p.account.startsWith('Expenses:'));
    if (i < 0) return t;
    const current = t.postings[i].account;
    if (t.flag !== '!' && current !== FALLBACK) return t;
    const guess = classify(ledger, t.payee, t.narration || t.payee, history);
    if (guess === current || (t.flag !== '!' && guess === FALLBACK)) return t;
    return { ...t, postings: t.postings.map((p, j) => (j === i ? { ...p, account: guess } : p)), updatedAt: now };
  });
}

/** Put the latest rules for categories and card names to work on what's already here (e.g. right after an update). */
export const tidy = (ledger: Ledger): Ledger => clearLabels(recategorize(ledger));

/** Recategorize now, without waiting for the next import. */
export function recategorize(ledger: Ledger): Ledger {
  const now = nowISO();
  const transactions = recategorized(ledger, now, learnHistory(ledger));
  return transactions.every((t, i) => t === ledger.transactions[i]) ? ledger : { ...ledger, transactions };
}

/**
 * After you change a purchase's category, give the same store's other unreviewed purchases the
 * same category. Returns how many others changed.
 */
export function applyCategoryToSimilar(ledger: Ledger, edited: Transaction): { ledger: Ledger; changed: number } {
  const category = edited.postings.find((p) => p.account.startsWith('Expenses:'))?.account;
  if (!category || category === FALLBACK) return { ledger, changed: 0 };
  const key = payeeKey(edited.payee);
  if (!key) return { ledger, changed: 0 };
  const now = nowISO();
  let changed = 0;
  const transactions = ledger.transactions.map((t) => {
    if (t.id === edited.id || t.flag !== '!' || payeeKey(t.payee) !== key || t.postings.length !== 2) return t;
    const i = t.postings.findIndex((p) => p.account.startsWith('Expenses:'));
    if (i < 0 || t.postings[i].account === category) return t;
    changed++;
    return { ...t, postings: t.postings.map((p, j) => (j === i ? { ...p, account: category } : p)), updatedAt: now };
  });
  return changed ? { ledger: { ...ledger, transactions }, changed } : { ledger, changed: 0 };
}
