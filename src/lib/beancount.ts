// Read and write the Beancount text format (https://beancount.github.io/docs/).
// The writer produces files that pass `bean-check`. The reader understands the subset
// this app writes, plus common hand-written forms (elided posting amounts, comments, tags).

import type { CardBalance } from './balances';
import { FALLBACK } from './classify';
import { addDays } from './dates';
import { notPosted, on } from './doubles';
import { centsToDecimal, parseCents } from './money';
import {
  ALL_SPENDING,
  LEDGER_VERSION,
  isCard,
  isValidAccountName,
  newId,
  simpleTxn,
  type Account,
  type BudgetEntry,
  type Ledger,
  type Posting,
  type Transaction,
  type TxnSource,
} from './ledger';
import { cardChecks } from './settle';

function quote(s: string): string {
  return `"${s.replace(/[\r\n]+/g, ' ').replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function tagify(tag: string): string {
  return tag.replace(/[^A-Za-z0-9_/.-]/g, '-');
}

interface Entry {
  t: Transaction;
  /** The bank's balance has it, but it hasn't posted yet. */
  pending?: boolean;
  /** The day it was bought, when it is listed on another day. */
  bought?: string;
}

/**
 * The transactions as the balance checks should count them. What hasn't posted yet counts only if the
 * bank's balance has it: those go before the check, the others after it.
 */
function entries(ledger: Ledger, checks: CardBalance[]): Entry[] {
  const out = new Map<string, Entry>(ledger.transactions.map((t) => [t.id, { t }]));
  for (const { account: { name: card }, bank } of checks) {
    if (!bank) continue;
    const holds = new Set(bank.holds);
    const early = notPosted(ledger, card);
    const counted = early.flatMap(([t, shown]) => (shown && holds.has(shown) ? [t] : []));
    for (const [t] of early) {
      const counts = counted.includes(t);
      const date = counts === (t.date <= bank.asOf) ? t.date : counts ? bank.asOf : addDays(bank.asOf, 1);
      if (date !== t.date) out.set(t.id, { t: { ...t, date }, bought: t.date });
    }
    if (bank.status !== 'pending' && bank.status !== 'lag') continue;
    const entered = new Set(early.map(([, shown]) => shown));
    const left = bank.difference + counted.reduce((s, t) => s + on(card, t), 0);
    let items = [...holds].filter((x) => !entered.has(x));
    if (items.reduce((s, x) => s + x.amount, 0) !== left) {
      const [payee, description] = bank.status === 'lag' ? ['Waiting for the bank', 'Its balance and its list are out of step'] : ['Pending charges', ''];
      items = [{ id: `${card}:pending`, date: bank.asOf, payee, description, amount: left, category: FALLBACK }];
    }
    for (const x of items) {
      if (!x.amount) continue;
      const date = x.date < bank.asOf ? x.date : bank.asOf;
      const t = simpleTxn({
        date, payee: x.payment ? 'Card payment' : x.payee, narration: x.description === x.payee ? '' : x.description, amount: x.amount,
        card, category: x.payment ? 'Assets:Bank:Checking' : x.category, source: 'simplefin', flag: '!',
      });
      out.set(x.id, { t: { ...t, id: x.id }, pending: true, ...(date !== x.date ? { bought: x.date } : {}) });
    }
  }
  return [...out.values()].sort((a, b) => (a.t.date < b.t.date ? -1 : a.t.date > b.t.date ? 1 : 0));
}

export function toBeancount(ledger: Ledger): string {
  const checks = cardChecks(ledger);
  const txns = entries(ledger, checks);
  const out: string[] = [];
  out.push(`option "title" ${quote(ledger.title)}`);
  out.push(`option "operating_currency" "${ledger.currency}"`);
  out.push('');

  // Open each account on or before the first date it is used.
  const firstUse = new Map<string, string>();
  for (const { t } of txns) {
    for (const p of t.postings) {
      const cur = firstUse.get(p.account);
      if (!cur || t.date < cur) firstUse.set(p.account, t.date);
    }
  }
  const accounts = [...ledger.accounts].sort((a, b) => a.name.localeCompare(b.name));
  for (const a of accounts) {
    const used = firstUse.get(a.name);
    if (a.deleted && !used) continue;
    const open = used && used < a.open ? used : a.open;
    out.push(`${open} open ${a.name} ${ledger.currency}`);
    out.push(`  label: ${quote(a.label)}`);
    if (a.owner) out.push(`  owner: ${quote(a.owner)}`);
    if (a.notSame?.length) out.push(`  not_same: ${quote(a.notSame.join(' '))}`);
    if (a.combined) out.push('  combined: TRUE');
    if (a.art) out.push(`  picture: ${quote(a.art)}`);
  }
  out.push('');

  for (const b of ledger.budgets) {
    // "Expenses" alone is no account in Beancount, so the budget for all spending has a name of its own.
    const what = b.account === ALL_SPENDING ? '"total-budget"' : `"budget" ${b.account}`;
    out.push(`${b.from}-01 custom ${what} "monthly" ${centsToDecimal(b.amount)} ${ledger.currency}`);
    out.push(`  mode: ${quote(b.mode)}`);
  }
  if (ledger.budgets.length) out.push('');

  for (const { t, pending, bought } of txns) {
    const tags = t.tags.map((x) => ` #${tagify(x)}`).join('');
    out.push(`${t.date} ${t.flag} ${quote(t.payee)} ${quote(t.narration)}${tags}`);
    out.push(`  id: ${quote(t.id)}`);
    out.push(`  source: ${quote(t.source)}`);
    if (t.externalId) out.push(`  external_id: ${quote(t.externalId)}`);
    if (t.posted) out.push(`  posted: ${t.posted}`);
    if (bought) out.push(`  bought: ${bought}`);
    if (t.kept) out.push('  kept: TRUE');
    if (pending) out.push('  pending: TRUE');
    for (const p of t.postings) {
      out.push(`  ${p.account}  ${centsToDecimal(p.amount)} ${ledger.currency}`);
    }
    out.push('');
  }

  // Every card is checked against the balance its bank reported, so bean-check fails on a card that is off.
  // Beancount checks a balance at the start of the given day: use the day after the bank's "as of" date.
  for (const { account: { name: card }, bank } of checks) {
    if (!bank) {
      if (isCard(card)) out.push(`; ${card} isn't checked: its bank gives no balance.`);
      continue;
    }
    if (bank.status === 'mismatch') {
      const since = ledger.bankBalances?.[card]?.matched?.on;
      out.push(`; ${card} is off by ${centsToDecimal(bank.difference)}: the bank says ${centsToDecimal(bank.owed)} is owed, `
        + `the ledger says ${centsToDecimal(bank.ledgerOwed)}. ${since ? `It last matched on ${since}.` : 'It has never matched.'}`);
    }
    out.push(`${addDays(bank.asOf, 1)} balance ${card}  ${centsToDecimal(-bank.owed)} ${ledger.currency}`);
  }
  return out.join('\n');
}

export class BeancountParseError extends Error {
  constructor(public line: number, message: string) {
    super(`Line ${line}: ${message}`);
  }
}

function unquote(s: string): string {
  return s.slice(1, -1).replace(/\\(["\\])/g, '$1');
}

const STR = String.raw`"(?:[^"\\]|\\.)*"`;
const DATE = String.raw`\d{4}-\d{2}-\d{2}`;
const OPEN_RE = new RegExp(String.raw`^(${DATE})\s+open\s+(\S+)(?:\s+([A-Z,]+))?\s*$`);
const CLOSE_RE = new RegExp(String.raw`^(${DATE})\s+close\s+(\S+)\s*$`);
const TXN_RE = new RegExp(String.raw`^(${DATE})\s+(\*|!|txn)\s*((?:${STR}\s*){0,2})((?:\s*[#^][^\s]+)*)\s*$`);
const BUDGET_RE = new RegExp(
  String.raw`^(${DATE})\s+custom\s+(?:"total-budget"|"budget"\s+(\S+))\s+"monthly"\s+(-?[\d,]+(?:\.\d+)?)\s+([A-Z]+)\s*$`,
);
const BALANCE_RE = new RegExp(String.raw`^(${DATE})\s+balance\s+(\S+)\s+(-?[\d,]*\.?\d+)\s+([A-Z]+)\s*$`);
const META_RE = new RegExp(String.raw`^\s+([a-z][A-Za-z0-9_-]*):\s*(.*?)\s*$`);
const POSTING_RE = /^\s+(?:[*!]\s+)?([A-Z][A-Za-z0-9:-]+)(?:\s+(-?[\d,]*\.?\d+)\s+([A-Z]+))?\s*(?:;.*)?$/;
const STR_G = new RegExp(STR, 'g');

interface Block {
  line: number;
  head: string;
  body: Array<{ line: number; text: string }>;
}

function metaValue(v: string): string {
  return v.startsWith('"') ? unquote(v) : v;
}

export function fromBeancount(text: string): Ledger {
  const ledger: Ledger = {
    version: LEDGER_VERSION,
    title: 'Household',
    currency: 'USD',
    accounts: [],
    transactions: [],
    budgets: [],
  };

  // Group lines into directive blocks: an unindented head and its indented body.
  const blocks: Block[] = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((raw, i) => {
    const lineNo = i + 1;
    if (/^\s*(;.*)?$/.test(raw) || /^\s*[*#]/.test(raw) && !/^\s/.test(raw)) return;
    if (/^\s/.test(raw)) {
      const block = blocks[blocks.length - 1];
      if (!block) throw new BeancountParseError(lineNo, 'Indented line without a directive');
      block.body.push({ line: lineNo, text: raw.replace(/\s;.*$/, '') });
    } else {
      blocks.push({ line: lineNo, head: raw.replace(/\s;[^"]*$/, ''), body: [] });
    }
  });

  const accounts = new Map<string, Account>();
  const notYetPosted: Posting[] = [];

  for (const b of blocks) {
    const meta = new Map<string, string>();
    const rest: Array<{ line: number; text: string }> = [];
    for (const l of b.body) {
      const m = META_RE.exec(l.text);
      if (m && !/^\s+[A-Z]/.test(l.text)) meta.set(m[1], metaValue(m[2]));
      else rest.push(l);
    }

    let m: RegExpExecArray | null;
    if (b.head.startsWith('option ')) {
      const [key, value] = (b.head.match(STR_G) ?? []).map(unquote);
      if (key === 'title' && value) ledger.title = value;
      if (key === 'operating_currency' && value && value !== 'USD') {
        throw new BeancountParseError(b.line, `Only USD is supported (found ${value})`);
      }
    } else if ((m = OPEN_RE.exec(b.head))) {
      const [, date, name, cur] = m;
      if (!isValidAccountName(name)) throw new BeancountParseError(b.line, `Invalid account ${name}`);
      if (cur && cur.split(',').some((c) => c !== 'USD')) {
        throw new BeancountParseError(b.line, `Only USD is supported (account ${name})`);
      }
      const owner = meta.get('owner');
      const notSame = meta.get('not_same')?.split(' ').filter(Boolean);
      const art = meta.get('picture');
      accounts.set(name, {
        name, label: meta.get('label') ?? defaultLabel(name), open: date,
        ...(owner ? { owner } : {}),
        ...(notSame?.length ? { notSame } : {}),
        ...(meta.get('combined') === 'TRUE' ? { combined: true } : {}),
        ...(art ? { art } : {}),
      });
    } else if ((m = CLOSE_RE.exec(b.head))) {
      const acct = accounts.get(m[2]);
      if (acct) acct.closed = true;
    } else if ((m = BUDGET_RE.exec(b.head))) {
      const [, date, account = ALL_SPENDING, amount, cur] = m;
      if (cur !== 'USD') throw new BeancountParseError(b.line, `Only USD is supported (found ${cur})`);
      const cents = parseCents(amount);
      if (cents === null) throw new BeancountParseError(b.line, `Bad amount ${amount}`);
      const mode = meta.get('mode') === 'fixed' ? 'fixed' : 'rollover';
      ledger.budgets.push({ account, from: date.slice(0, 7), amount: cents, mode } satisfies BudgetEntry);
    } else if ((m = TXN_RE.exec(b.head))) {
      const [, date, flag, strs, tagStr] = m;
      const strings = (strs.match(STR_G) ?? []).map(unquote);
      const [payee, narration] = strings.length === 2 ? strings : ['', strings[0] ?? ''];
      const tags = (tagStr.match(/#[^\s]+/g) ?? []).map((t) => t.slice(1));
      const postings: Posting[] = [];
      let elided: string | null = null;
      for (const l of rest) {
        const pm = POSTING_RE.exec(l.text);
        if (!pm) throw new BeancountParseError(l.line, `Unsupported posting: ${l.text.trim()}`);
        const [, account, amount, cur] = pm;
        if (!amount) {
          if (elided) throw new BeancountParseError(l.line, 'Only one posting may omit its amount');
          elided = account;
          continue;
        }
        if (cur !== 'USD') throw new BeancountParseError(l.line, `Only USD is supported (found ${cur})`);
        const cents = parseCents(amount);
        if (cents === null) throw new BeancountParseError(l.line, `Bad amount ${amount}`);
        postings.push({ account, amount: cents });
      }
      const sum = postings.reduce((s, p) => s + p.amount, 0);
      if (elided) postings.push({ account: elided, amount: -sum });
      else if (sum !== 0) throw new BeancountParseError(b.line, 'Transaction does not balance');
      if (meta.get('pending') === 'TRUE') {
        notYetPosted.push(...postings);
        continue;
      }
      const source = (meta.get('source') ?? 'import') as TxnSource;
      const t: Transaction = {
        id: meta.get('id') ?? newId(),
        date: meta.get('bought') ?? date,
        flag: flag === '!' ? '!' : '*',
        payee,
        narration,
        postings,
        tags,
        source: ['manual', 'applepay', 'simplefin', 'import'].includes(source) ? source : 'import',
      };
      const ext = meta.get('external_id');
      if (ext) t.externalId = ext;
      const posted = meta.get('posted');
      if (posted) t.posted = posted;
      if (meta.get('kept') === 'TRUE') t.kept = true;
      ledger.transactions.push(t);
    } else if ((m = BALANCE_RE.exec(b.head))) {
      const [, date, account, amount, cur] = m;
      const cents = parseCents(amount);
      if (cur === 'USD' && cents !== null) {
        ledger.bankBalances = { ...ledger.bankBalances, [account]: { amount: cents, asOf: addDays(date, -1), pending: 0, fetchedAt: `${date}T00:00:00.000Z` } };
      }
    } else if (/^\d{4}-\d{2}-\d{2}\s+(balance|note|document|event|price|pad|commodity|custom|query)\b/.test(b.head)) {
      // Valid Beancount, but not something this app tracks yet.
    } else if (/^(plugin|include|pushtag|poptag|pushmeta|popmeta)\b/.test(b.head)) {
      // Ignored.
    } else {
      throw new BeancountParseError(b.line, `Unrecognized line: ${b.head}`);
    }
  }

  for (const [card, bal] of Object.entries(ledger.bankBalances ?? {})) {
    bal.pending = notYetPosted.reduce((s, p) => (p.account === card ? s + p.amount : s), 0) || 0;
  }

  // Accounts used without an open directive get one on first use.
  for (const t of ledger.transactions) {
    for (const p of t.postings) {
      if (!accounts.has(p.account)) {
        accounts.set(p.account, { name: p.account, label: defaultLabel(p.account), open: t.date });
      }
    }
  }
  ledger.accounts = [...accounts.values()];
  const people = [...new Set(ledger.accounts.map((a) => a.owner).filter((o): o is string => !!o && o !== 'Shared'))];
  if (people.length) ledger.people = people;
  return ledger;
}

function defaultLabel(name: string): string {
  return name.split(':').slice(-1)[0].replace(/-/g, ' ');
}
