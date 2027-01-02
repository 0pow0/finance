import { useMemo, useState } from 'react';
import { counted, fromBank } from '../lib/bankview';
import { cardTitle, groupByOwner, shortTitle } from '../lib/cards';
import { isValidDate, todayISO } from '../lib/dates';
import {
  accountLabel, isCard, isCategory, newId, sortedTransactions, txnSides,
  type Account, type Ledger, type Transaction,
} from '../lib/ledger';
import { centsToDecimal, formatUSD, parseCents } from '../lib/money';
import { Sheet, cards, categories, categoryGroup, shortDate, transferAccounts } from './common';
import { useConfirm } from './confirm';
import { CardPicture, CategoryIcon, SpendingIcon, StoreIcon, cardParts } from './looks';

/** The most recent category and card used with this payee, to pre-fill the form. */
function lastUse(ledger: Ledger, payee: string): { category?: string; card?: string } {
  const p = payee.trim().toLowerCase();
  if (!p) return {};
  const t = sortedTransactions(ledger).find((x) => x.payee.trim().toLowerCase() === p);
  if (!t) return {};
  const { from, to } = txnSides(t);
  return { category: to?.account, card: from?.account };
}

export function TxnEditor({ ledger, txn, onSave, onDelete, onClose }: {
  ledger: Ledger;
  txn?: Transaction;
  onSave: (t: Transaction) => void;
  onDelete?: (id: string) => void;
  onClose: () => void;
}) {
  const ask = useConfirm();
  const cardList = groupByOwner(ledger, cards(ledger), (a) => a.owner).flatMap((g) => g.items);
  const isOpen = (name?: string | null) => cardList.some((a) => a.name === name);
  const catList = categories(ledger);
  const sides = txn ? txnSides(txn) : undefined;
  // Purchases, refunds and card payments are editable here; starting balances and adjustments aren't.
  const simple = !txn || (txn.postings.length === 2 && !!sides?.to && /^(Expenses|Assets):/.test(sides.to.account));
  const initialAmount = sides?.to?.amount ?? 0;
  // The bank decides the amount, date, card and payment-or-purchase; the store, category and note are yours.
  const bank = !!txn && fromBank(txn);
  const bankPayment = bank && !isCategory(sides?.to?.account ?? '');
  const uncounted = txn ? !bank && isCategory(sides?.to?.account ?? '') && !counted(ledger).has(txn.id) : ledger.transactions.some(fromBank);

  const [amount, setAmount] = useState(txn ? centsToDecimal(Math.abs(initialAmount)) : '');
  const [refund, setRefund] = useState(initialAmount < 0);
  const [payee, setPayee] = useState(txn?.payee ?? '');
  const [note, setNote] = useState(txn?.narration ?? '');
  const [date, setDate] = useState(txn?.date ?? todayISO());
  const [card, setCard] = useState(() => {
    const last = localStorage.getItem('lastCard');
    return sides?.from?.account ?? (isOpen(last) ? last! : cardList[0]?.name ?? '');
  });
  const [category, setCategory] = useState(sides?.to?.account ?? '');
  const [touchedCategory, setTouchedCategory] = useState(!!txn);
  const [error, setError] = useState('');

  const payees = useMemo(
    () => [...new Set(sortedTransactions(ledger).map((t) => t.payee).filter(Boolean))].slice(0, 200),
    [ledger],
  );

  const recentCats = useMemo(() => {
    const seen: string[] = [];
    for (const t of sortedTransactions(ledger)) {
      for (const p of t.postings) if (isCategory(p.account) && !seen.includes(p.account)) seen.push(p.account);
      if (seen.length >= 6) break;
    }
    return seen;
  }, [ledger]);

  function onPayee(v: string) {
    setPayee(v);
    if (!touchedCategory) {
      const u = lastUse(ledger, v);
      if (u.category) setCategory(u.category);
      if (u.card && !txn && isOpen(u.card)) setCard(u.card);
    }
  }

  function save() {
    const cents = parseCents(amount);
    if (cents === null || cents === 0) return setError('Enter an amount.');
    if (cents < 0) return setError('Use the Refund switch instead of a negative amount.');
    if (!payee.trim()) return setError('Enter where you spent it.');
    if (!category) return setError('Pick a category.');
    if (!card) return setError('Pick a card.');
    if (!isValidDate(date)) return setError('Pick a valid date.');
    const signed = refund ? -cents : cents;
    localStorage.setItem('lastCard', card);
    onSave({
      id: txn?.id ?? newId(),
      date,
      flag: '*', // saving from the editor counts as reviewed
      payee: payee.trim(),
      narration: note.trim(),
      postings: [
        { account: category, amount: signed },
        { account: card, amount: -signed },
      ],
      tags: txn?.tags ?? [],
      source: txn?.source ?? 'manual',
      externalId: txn?.externalId,
      ...(txn?.posted ? { posted: txn.posted } : {}),
      ...(txn?.kept ? { kept: true } : {}),
    });
  }

  async function remove(t: Transaction) {
    if (await ask({ title: 'Delete this transaction?', message: `${t.payee || t.narration} on ${shortDate(t.date)}`, confirmLabel: 'Delete', danger: true })) {
      onDelete?.(t.id);
    }
  }

  const cardText = (a: Account) => [a.owner, shortTitle(ledger, a)].filter(Boolean).join(' · ');

  const facts = (note: string) => {
    const own = ledger.accounts.find((a) => isCard(a.name) && txn?.postings.some((p) => p.account === a.name));
    return (
      <div className="card center facts">
        {txn && <StoreIcon payee={txn.payee || txn.narration} account={txn.postings.find((p) => isCategory(p.account))?.account} letter />}
        <p className="big-number">{formatUSD(Math.abs(txn?.postings[0]?.amount ?? 0))}</p>
        <p className="muted">{new Date(`${date}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}</p>
        {own && <p className="facts-card"><CardPicture ledger={ledger} card={own} /><span>{[own.owner, cardTitle(ledger, own)].filter(Boolean).join(' · ')}</span></p>}
        <p className="tiny muted">{note}</p>
      </div>
    );
  };

  if (!simple && txn) {
    const split = txn.postings.length > 2;
    const opening = !!txn.externalId?.startsWith('opening:');
    return (
      <Sheet title={split ? 'Transaction' : txn.payee || 'Transaction'} onClose={onClose} viewOnly>
        <div className="stack">
          {split ? (<>
            <p className="muted small">This transaction has several parts (split). Splits can be viewed here and edited in the Beancount file.</p>
            <div className="list">
              {txn.postings.map((p, i) => (
                <div className="row" key={i}>
                  <span className="grow">{accountLabel(ledger, p.account)}</span>
                  <span className="amt">{formatUSD(p.amount)}</span>
                </div>
              ))}
            </div>
          </>) : facts(
            bank ? 'From the bank. Paying a card isn’t spending, its purchases already are.'
              : opening ? 'What was owed before the first purchase in this app. It isn’t spending.'
                : `${txn.narration ? `${txn.narration}. ` : ''}It isn’t spending.`)}
          {onDelete && !bank && !opening && <button className="btn danger block" onClick={() => remove(txn)}>Delete</button>}
        </div>
      </Sheet>
    );
  }

  const own = cardList.find((c) => c.name === card);
  const digits = own && cardParts(cardTitle(ledger, own)).digits;
  const groups = new Map<string, typeof catList>();
  for (const c of catList) {
    const g = categoryGroup(c.name);
    groups.set(g, [...(groups.get(g) ?? []), c]);
  }

  return (
    <Sheet title={!txn ? 'New spending' : !bank ? 'Edit' : bankPayment ? 'Card payment' : refund ? 'Refund' : 'Purchase'} onClose={onClose}>
      <div className="stack">
        {bank ? facts('Amount, date and card come from the bank.') : (
          <>
            <div className="amount-wrap">
              <span className="amount-currency">$</span>
              <input className="amount-input" inputMode="decimal" placeholder="0.00" autoFocus={!txn}
                style={{ width: `${Math.max(4, amount.length) + 0.6}ch` }}
                value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="Amount" />
            </div>
            <div className="seg">
              <button className={!refund ? 'on' : ''} onClick={() => setRefund(false)}>Purchase</button>
              <button className={refund ? 'on' : ''} onClick={() => setRefund(true)}>Refund</button>
            </div>
          </>
        )}

        <label className="field">
          <span>Where</span>
          <input className="input" list="payees" autoCapitalize="words" value={payee} onChange={(e) => onPayee(e.target.value)} placeholder="Trader Joe’s" />
          <datalist id="payees">{payees.map((p) => <option key={p} value={p} />)}</datalist>
        </label>

        <div className="field">
          <span>Category</span>
          {recentCats.length > 0 && !bankPayment && (
            <div className="chips">
              {recentCats.map((c) => (
                <button key={c} className={`chip ${category === c ? 'on' : ''}`}
                  onClick={() => { setCategory(c); setTouchedCategory(true); }}>
                  <CategoryIcon account={c} />{accountLabel(ledger, c)}
                </button>
              ))}
            </div>
          )}
          <div className="pick">
            {category && <SpendingIcon account={isCategory(category) ? category : undefined} />}
            <select className="input" aria-label="Category" value={category} onChange={(e) => { setCategory(e.target.value); setTouchedCategory(true); }}>
              <option value="">Choose a category…</option>
              {!bankPayment && [...groups].map(([g, list]) => (
                <optgroup key={g} label={g}>
                  {list.map((c) => <option key={c.name} value={c.name}>{c.label}</option>)}
                </optgroup>
              ))}
              {(!bank || bankPayment) && (
                <optgroup label="Transfers">
                  {transferAccounts(ledger).map((c) => <option key={c.name} value={c.name}>Card payment from {c.label}</option>)}
                </optgroup>
              )}
            </select>
          </div>
        </div>

        {!bank && (
          <>
            <div className="field">
              <span className="spread"><span>Card</span>{digits && <span>••{digits}</span>}</span>
              <div className="pick">
                {own && <CardPicture ledger={ledger} card={own} />}
                <select className="input" aria-label="Card" value={card} onChange={(e) => setCard(e.target.value)}>
                  {!own && <option value="">Choose a card…</option>}
                  {cardList.map((c) => <option key={c.name} value={c.name}>{cardText(c)}</option>)}
                </select>
              </div>
            </div>

            <label className="field">
              <span>Date</span>
              <input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            </label>
          </>
        )}

        <label className="field">
          <span>Note (optional)</span>
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} />
        </label>

        {error && <p className="error">{error}</p>}
        <button className="btn primary block" onClick={save}>{txn?.flag === '!' ? 'Save as reviewed' : 'Save'}</button>
        {txn && onDelete && !bank && <button className="btn danger block" onClick={() => remove(txn)}>Delete</button>}
        {!bank && uncounted && (
          <p className="tiny muted center">
            {txn ? 'Added by hand. It counts in the totals once the bank lists it, or once you confirm it when the app asks.'
              : 'Card purchases arrive from the bank by themselves. One you add by hand counts once the bank lists it, or once you confirm it when the app asks.'}
          </p>
        )}
      </div>
    </Sheet>
  );
}
