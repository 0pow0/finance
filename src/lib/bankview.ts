import { monthOf } from './dates';
import { allPending } from './importer';
import { isCategory, ownerMap, simpleTxn, txnOwner, type Ledger, type Transaction } from './ledger';
import type { Cents } from './money';

const PENDING = 'pending:';

export const fromBank = (t: Transaction) => !!t.externalId?.startsWith('simplefin:');
export const isPendingTxn = (t: Transaction) => t.id.startsWith(PENDING);

/** The first day covered by the bank feed. Before it, entries made by hand are all there is. */
function feedStart(ledger: Ledger): string | undefined {
  return ledger.transactions.filter(fromBank).map((t) => t.date).sort()[0];
}

/** Pending charges on the cards that still arrive. On any other card the last ones would stay forever. */
export function livePending(ledger: Ledger): ReturnType<typeof allPending> {
  const current = ledger.lastImportAccounts;
  const fed = new Set(Object.entries(ledger.importAccounts ?? {})
    .filter(([id]) => !current || current.includes(id)).map(([, a]) => a.account));
  return allPending(ledger).filter((p) => fed.has(p.card));
}

/**
 * The ledger as the bank sees it, for spending and budget totals: what SimpleFIN reports, posted and
 * pending. Once the bank feed has started, entries made by hand are left out, except those you were asked
 * about and kept. For reading only, never saved. Without those, scriptable/budget.js must give the same
 * total (bankview.test.ts).
 */
export function bankView(ledger: Ledger): Ledger {
  const start = feedStart(ledger);
  const pending = livePending(ledger)
    .filter((p) => !p.payment)
    .map((p): Transaction => ({
      ...simpleTxn({ date: p.date, payee: p.payee, amount: p.amount, card: p.card, category: p.category, source: 'simplefin' }),
      id: PENDING + p.id,
    }));
  return {
    ...ledger,
    transactions: [...ledger.transactions.filter((t) => !start || t.date < start || fromBank(t) || t.kept), ...pending],
  };
}

const spent = (t: Transaction) => t.postings.filter((p) => isCategory(p.account)).reduce((s, p) => s + p.amount, 0);

/** What each transaction adds to the spending totals, by id. One that doesn't count isn't in it. */
export function counted(ledger: Ledger): Map<string, Cents> {
  return new Map(bankView(ledger).transactions.filter((t) => spent(t) !== 0).map((t) => [t.id, spent(t)]));
}

/** How much of a month's total in `view` hasn't posted yet, optionally for one person. */
export function pendingSpent(view: Ledger, month: string, person?: string): Cents {
  const owners = ownerMap(view);
  return view.transactions
    .filter((t) => isPendingTxn(t) && monthOf(t.date) === month && (!person || txnOwner(view, t, owners) === person))
    .reduce((s, t) => s + spent(t), 0);
}

/** Spending entered by hand that bankView leaves out of a month's total, or with `kept`, that it includes. */
export function handEntered(ledger: Ledger, month: string, kept = false): Cents {
  const start = feedStart(ledger);
  if (!start) return 0;
  return ledger.transactions
    .filter((t) => monthOf(t.date) === month && t.date >= start && !fromBank(t) && !!t.kept === kept)
    .reduce((s, t) => s + spent(t), 0);
}
