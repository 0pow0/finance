import { useMemo, useState } from 'react';
import { lookAlikes } from '../lib/balances';
import { counted, livePending } from '../lib/bankview';
import { cardTitle, groupByOwner, shortTitle } from '../lib/cards';
import {
  SHARED, accountLabel, approveTransactions, isAccountUsed, isCard, isCategory, ownerMap, sortedTransactions, txnAmount, txnOwner, txnSides,
  type Ledger, type Transaction,
} from '../lib/ledger';
import { formatUSD } from '../lib/money';
import { cardChecks } from '../lib/settle';
import { AlikeNote, cards, shortDate } from './common';
import { Icon, StoreIcon } from './looks';

export function Activity({ ledger, onOpen, reviewOnly, setReviewOnly, onChange, toast }: {
  ledger: Ledger;
  onOpen: (t: Transaction) => void;
  reviewOnly: boolean;
  setReviewOnly: (v: boolean) => void;
  onChange: (l: Ledger) => void;
  toast: (m: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [card, setCard] = useState('');
  const [who, setWho] = useState('');
  const people = [...(ledger.people ?? []), ...(ledger.accounts.some((a) => isCard(a.name) && a.owner === SHARED) ? [SHARED] : [])];
  const [limit, setLimit] = useState(150);
  const used = useMemo(() => {
    const waiting = new Set(livePending(ledger).map((p) => p.card));
    return cards(ledger).filter((a) => waiting.has(a.name) || isAccountUsed(ledger, a.name));
  }, [ledger]);
  const alikes = useMemo(() => lookAlikes(ledger, cardChecks(ledger)), [ledger]);
  const counts = useMemo(() => counted(ledger), [ledger]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const owners = ownerMap(ledger);
    return sortedTransactions(ledger).filter((t) => {
      if (reviewOnly && t.flag !== '!') return false;
      if (who && txnOwner(ledger, t, owners) !== who) return false;
      if (card && !t.postings.some((p) => p.account === card)) return false;
      if (!q) return true;
      return (
        t.payee.toLowerCase().includes(q) ||
        t.narration.toLowerCase().includes(q) ||
        t.postings.some((p) => accountLabel(ledger, p.account).toLowerCase().includes(q))
      );
    });
  }, [ledger, query, card, reviewOnly, who]);

  const pending = useMemo(() => {
    if (reviewOnly) return [];
    const q = query.trim().toLowerCase();
    const owners = ownerMap(ledger);
    return livePending(ledger).filter((p) =>
      (!card || p.card === card) &&
      (!who || owners.get(p.card) === who) &&
      (!q || p.payee.toLowerCase().includes(q) || p.description.toLowerCase().includes(q)));
  }, [ledger, query, card, reviewOnly, who]);
  const pendingTotal = pending.reduce((s, p) => s + (p.payment ? 0 : p.amount), 0);

  const byDay = new Map<string, Transaction[]>();
  for (const t of filtered) byDay.set(t.date, [...(byDay.get(t.date) ?? []), t]);
  // Whole days only, so a day's total is right.
  const days: Array<[string, Transaction[]]> = [];
  let rows = 0;
  for (const day of byDay) {
    if (rows >= limit) break;
    days.push(day);
    rows += day[1].length;
  }

  /** "Ana · Chase Sapphire", with the owner only while everyone is shown. */
  const cardText = (name: string) => {
    const a = ledger.accounts.find((x) => x.name === name);
    if (!a) return accountLabel(ledger, name);
    return [!who && a.owner, shortTitle(ledger, a)].filter(Boolean).join(' · ');
  };

  return (
    <div className="stack">
      <h1>Activity</h1>
      <div className="search">
        <Icon name="search" />
        <input className="input" type="search" placeholder="Search payee, note, category" value={query} onChange={(e) => setQuery(e.target.value)} />
      </div>
      {people.length > 0 && (
        <div className="seg" role="tablist" aria-label="Whose transactions">
          {['', ...people].map((p) => (
            <button key={p} role="tab" aria-selected={who === p} className={who === p ? 'on' : ''} onClick={() => {
              setWho(p);
              if (p && ledger.accounts.find((a) => a.name === card)?.owner !== p) setCard('');
            }}>{p || 'Family'}</button>
          ))}
        </div>
      )}
      <div className="filters">
        <select className="input" aria-label="Card" value={card} onChange={(e) => setCard(e.target.value)}>
          <option value="">All cards</option>
          {groupByOwner(ledger, used.filter((a) => !who || a.owner === who), (a) => a.owner).map((g) => (
            <optgroup key={g.owner ?? ''} label={g.owner ?? 'No owner yet'}>
              {g.items.map((a) => <option key={a.name} value={a.name}>{cardTitle(ledger, a)}</option>)}
            </optgroup>
          ))}
        </select>
        <button className={`chip ${reviewOnly ? 'on' : ''}`} aria-pressed={reviewOnly} onClick={() => setReviewOnly(!reviewOnly)}>To review</button>
      </div>

      {reviewOnly && filtered.length > 0 && (
        <div className="card spread">
          <span className="small">Check the categories, tap any to fix, then approve.</span>
          <button className="btn primary" onClick={() => {
            onChange(approveTransactions(ledger, new Set(filtered.map((t) => t.id))));
            toast(`Approved ${filtered.length}`);
            setReviewOnly(false);
          }}>Approve {filtered.length}</button>
        </div>
      )}

      {pending.length > 0 && (
        <div>
          <div className="day-head">
            <span>Pending · not posted yet</span>
            {pendingTotal !== 0 && <span>{formatUSD(pendingTotal)}</span>}
          </div>
          <div className="list">
            {pending.map((p) => (
              <div className="row pending-row" key={`${p.card}:${p.id}`}>
                <StoreIcon payee={p.payee} account={p.payment ? undefined : p.category} />
                <div className="grow">
                  <div className="spread">
                    <span className="title">{p.payee}</span>
                    <span className={`amt muted ${p.amount < 0 ? 'good' : ''}`}>{p.amount < 0 ? `+${formatUSD(-p.amount)}` : formatUSD(p.amount)}</span>
                  </div>
                  <div className="tiny muted">{shortDate(p.date)} · {p.payment ? 'Payment' : accountLabel(ledger, p.category)} · {cardText(p.card)}</div>
                </div>
              </div>
            ))}
          </div>
          <p className="tiny muted pending-note">They count in the totals already. Once the bank posts them, usually in 1–3 days, they move into the list below.</p>
        </div>
      )}

      {filtered.length === 0 && pending.length === 0 && (
        <div className="card muted small">
          {ledger.transactions.length === 0 ? 'No spending yet. Tap + to add your first purchase.' : 'Nothing matches.'}
        </div>
      )}

      {days.map(([day, txns]) => {
        const spent = txns.reduce((s, t) => s + (counts.get(t.id) ?? 0), 0);
        return (
          <div key={day}>
            <div className="day-head">
              <span>{new Date(`${day}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}</span>
              {spent !== 0 && <span>{formatUSD(spent)}</span>}
            </div>
            <div className="list">
              {txns.map((t) => {
                const { from, to } = txnSides(t);
                const amt = txnAmount(t);
                const spending = t.postings.some((p) => isCategory(p.account));
                const kind = spending ? (to ? accountLabel(ledger, to.account) : '') : t.payee === 'Card payment' ? '' : 'Not spending';
                const own = t.postings.find((p) => isCard(p.account)) ?? from;
                return (
                  <button className="row" key={t.id} onClick={() => onOpen(t)}>
                    <StoreIcon payee={t.payee || t.narration} account={t.postings.find((p) => isCategory(p.account))?.account} dot={t.flag === '!'} />
                    <div className="grow">
                      <div className="spread">
                        <span className="title">{t.payee || t.narration || '(no payee)'}</span>
                        <span className={`amt ${!spending ? 'muted' : amt < 0 ? 'good' : ''}`}>
                          {spending && amt < 0 ? `+${formatUSD(-amt)}` : formatUSD(Math.abs(amt))}
                        </span>
                      </div>
                      <div className="tiny muted">{[kind, own && cardText(own.account)].filter(Boolean).join(' · ')}</div>
                      {spending && !counts.has(t.id) && <div className="tiny muted">Added by hand, not counted</div>}
                      <AlikeNote alike={alikes.get(t.id)} />
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
      {filtered.length > rows && <button className="btn block" onClick={() => setLimit(limit + 200)}>Show more</button>}
    </div>
  );
}
