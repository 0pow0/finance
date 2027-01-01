// On a card that doesn't match its bank: what may be wrong, with a button for each to put it right.

import { useMemo, useState } from 'react';
import { adjustToBank, type CardBalance } from '../lib/balances';
import { on } from '../lib/doubles';
import type { Ledger } from '../lib/ledger';
import { formatUSD, type Cents } from '../lib/money';
import { keep, resolve, suspects, together, type Suspect } from '../lib/settle';
import { shortDate } from './common';
import { useConfirm } from './confirm';
import { Glyph } from './looks';

const signed = (c: Cents) => (c < 0 ? `−${formatUSD(-c)}` : formatUSD(c));

/** What a suspect is: the store, the amount, and the day. */
export const about = (card: string, s: Suspect) => ({
  store: s.item ? s.item.payee : s.txn!.payee || s.txn!.narration,
  amount: signed(s.item ? -s.item.amount : -on(card, s.txn!)),
  day: shortDate(s.item ? s.item.date : s.txn!.date),
});

function why(s: Suspect): string {
  switch (s.kind) {
    case 'deleted': return 'Deleted here, but the bank lists it';
    case 'adjustment': return 'An adjustment from before';
    case 'unlisted': return 'The bank no longer lists it';
    case 'by hand': return 'Added by hand, not from the bank';
    case 'twice': return `Same store and amount as on ${shortDate(s.like!.date)}`;
    case 'amount': return `Same amount as ${s.like!.payee || s.like!.narration} on ${shortDate(s.like!.date)}`;
  }
}

/** How far off a card is, in words. */
export const offBy = (c: CardBalance) =>
  `The bank says you owe ${formatUSD(Math.abs(c.bank!.difference))} ${c.bank!.difference > 0 ? 'more' : 'less'} than this app.`;

/** Do what suspects suggest. Before anything is taken out, it asks. */
export function useSettle(ledger: Ledger, card: string, onChange: (l: Ledger) => void) {
  const ask = useConfirm();
  return async (picked: Suspect[]) => {
    const out = picked.filter((s) => s.txn).map((s) => about(card, s));
    if (out.length && !(await ask({
      title: out.length === 1 ? 'Remove this from the books?' : `Remove these ${out.length} from the books?`,
      message: `${out.map((x) => `${x.store}, ${x.amount}, ${x.day}`).join('; ')}.`,
      confirmLabel: 'Remove', danger: true,
    }))) return;
    onChange(picked.reduce((l, s) => resolve(l, card, s), ledger));
  };
}

export function CardCheck({ ledger, card, onChange }: { ledger: Ledger; card: CardBalance; onChange: (l: Ledger) => void }) {
  const ask = useConfirm();
  const settle = useSettle(ledger, card.account.name, onChange);
  const [all, setAll] = useState(false);
  const list = useMemo(() => suspects(ledger, card), [ledger, card]);
  const group = useMemo(() => together(card, list), [card, list]);
  const bank = card.bank;
  if (bank?.status !== 'mismatch') return null;
  const name = card.account.name;
  const matched = ledger.bankBalances?.[name]?.matched?.on;
  const opening = ledger.transactions.find((t) => t.externalId === `opening:${name}`);
  const before = opening ? -on(name, opening) : 0;

  return (
    <div className="stack">
      <div className="card sum">
        <Glyph name="warning" color="#e08a00" />
        <span className="grow">
          <strong>{offBy(card)}</strong>
          <span className="small muted">{matched ? `It matched until ${shortDate(matched)}.` : 'It hasn’t matched yet.'}</span>
        </span>
      </div>

      {group.length > 0 && (
        <div className="card stack">
          <strong className="small">These {group.length} together are exactly what’s off:</strong>
          {group.map((s) => {
            const x = about(name, s);
            return (
              <div className="spread small" key={s.txn?.id ?? s.item!.externalId}>
                <span className="title">{x.store} · {x.day}</span>
                <span className="amt">{x.amount}</span>
              </div>
            );
          })}
          <button className="btn block" onClick={() => settle(group)}>
            {group.every((s) => s.item) ? 'Put them back' : group.some((s) => s.item) ? 'Put them right' : 'Remove them'}
          </button>
        </div>
      )}

      {list.length > 0 && (
        <div>
          <h3>What may be wrong</h3>
          <div className="list">
            {(all ? list : list.slice(0, 5)).map((s) => {
              const x = about(name, s);
              return (
                <div className="row" key={s.txn?.id ?? s.item!.externalId}>
                  <div className="grow">
                    <div className="title">{x.store}</div>
                    <div className="tiny muted">{x.day} · {x.amount}</div>
                    <div className="tiny muted">{why(s)}</div>
                    {s.fixes && <div className="tiny good">✓ The card matches {s.item ? 'with' : 'without'} it</div>}
                  </div>
                  {s.kind === 'by hand' && !s.txn!.kept && (s.fixes || group.includes(s)) && (
                    <button className="btn small-btn" onClick={() => onChange(keep(ledger, name, s.txn!))}>Keep</button>
                  )}
                  <button className="btn small-btn" onClick={() => settle([s])}>{s.item ? 'Put back' : 'Remove'}</button>
                </div>
              );
            })}
            {!all && list.length > 5 && (
              <button className="row" onClick={() => setAll(true)}><span className="grow small">Show {list.length - 5} more</span></button>
            )}
          </div>
        </div>
      )}

      <div className="card stack">
        <span className="small">
          {list.length ? 'None of these?' : 'Nothing here looks wrong by itself.'}{' '}
          {matched
            ? `You can add a ${formatUSD(Math.abs(bank.difference))} “Balance adjustment” on ${shortDate(bank.asOf)}. It doesn’t count as spending.`
            : `This card never matched its bank, so what you owed before its first purchase here is probably wrong. Taking the bank’s number changes it from ${signed(before)} to ${signed(before + bank.difference)}.`}
        </span>
        <button className="btn block" onClick={async () => {
          if (await ask({
            title: 'Use the bank’s number?',
            message: 'Do this only when every purchase below is right. The card then matches the bank.',
            confirmLabel: 'Use the bank’s number',
          })) onChange(adjustToBank(ledger, card));
        }}>Use the bank’s number</button>
      </div>
    </div>
  );
}
