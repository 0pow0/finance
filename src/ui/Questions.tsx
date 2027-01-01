// At the top of Home: what the app can't know by itself about the cards, one question at a time.

import { useMemo } from 'react';
import type { CardBalance } from '../lib/balances';
import { cardInfo, cardTitle, keepApart, mergeCards } from '../lib/cards';
import { SHARED, txnAmount, updateAccount, type Account, type Ledger, type Transaction } from '../lib/ledger';
import { formatUSD } from '../lib/money';
import { keepTogether, questions, takeApart, type Question } from '../lib/questions';
import { keep, suspects, unsure, type Suspect } from '../lib/settle';
import { about, offBy, useSettle } from './CardCheck';
import { shortDate } from './common';
import { Glyph } from './looks';

export function Questions({ ledger, balances, later, setLater, onChange, onCheck }: {
  ledger: Ledger;
  balances: CardBalance[];
  /** Keys of the questions put off until the app is opened again. */
  later: string[];
  setLater: (keys: string[]) => void;
  onChange: (l: Ledger) => void;
  onCheck: (card: string) => void;
}) {
  const open = useMemo(() => questions(ledger, balances).filter((q) => !later.includes(q.key)), [ledger, balances, later]);
  const [q] = open;
  if (!q) return null;
  return (
    <div className="card stack question">
      <div className="spread">
        <span className="hstack small muted"><Glyph name="question" color="#e08a00" />{open.length === 1 ? '1 question' : `${open.length} questions`}</span>
        <button className="btn link small-link" onClick={() => setLater([...later, q.key])}>Later</button>
      </div>
      <Body q={q} ledger={ledger} onChange={onChange} onCheck={onCheck} />
    </div>
  );
}

function Body({ q, ledger, onChange, onCheck }: { q: Question; ledger: Ledger; onChange: (l: Ledger) => void; onCheck: (card: string) => void }) {
  switch (q.kind) {
    case 'same': return (
      <>
        <strong>Are these the same card?</strong>
        {[q.into, q.from].map((a) => <CardFacts key={a.name} ledger={ledger} card={a} />)}
        <span className="small">
          {q.shared ? `${q.shared} purchase${q.shared === 1 ? ' is' : 's are'} on both.` : 'The bank gives them the same name.'}
        </span>
        <div className="hstack">
          <button className="btn grow-btn" onClick={() => onChange(mergeCards(ledger, q.from.name, q.into.name))}>Same card</button>
          <button className="btn grow-btn" onClick={() => onChange(keepApart(ledger, q.from.name, q.into.name))}>Two cards</button>
        </div>
      </>
    );
    case 'mixed': {
      const feed = ledger.importAccounts![q.feed];
      return (
        <>
          <strong>One card or two?</strong>
          <CardFacts ledger={ledger} card={q.card} />
          <span className="small">It gets purchases from two bank accounts. The other one is {feed.name} from {feed.org}.</span>
          <div className="hstack">
            <button className="btn grow-btn" onClick={() => onChange(keepTogether(ledger, q.card.name))}>One card</button>
            <button className="btn grow-btn" onClick={() => onChange(takeApart(ledger, q.card.name, q.feed))}>Two cards</button>
          </div>
        </>
      );
    }
    case 'off': {
      const name = q.card.account.name;
      const yours = unsure(ledger, q.card);
      if (yours) return <Added ledger={ledger} card={q.card} txn={yours} onChange={onChange} />;
      const [first] = suspects(ledger, q.card);
      const x = first?.fixes ? about(name, first) : undefined;
      return (
        <>
          <strong>{cardTitle(ledger, q.card.account)}{q.card.account.owner ? ` · ${q.card.account.owner}` : ''} doesn’t match the bank</strong>
          <span className="small">{offBy(q.card)}{x ? ` It matches ${first.item ? 'with' : 'without'} ${x.store}, ${x.amount}, ${x.day}.` : ''}</span>
          <button className="btn block" onClick={() => onCheck(name)}>See what may be wrong</button>
        </>
      );
    }
    case 'owner': return (
      <>
        <strong>Whose card is this?</strong>
        <CardFacts ledger={ledger} card={q.card} recent />
        <div className="chips">
          {[...(ledger.people ?? []), SHARED].map((p) => (
            <button className="chip" key={p} onClick={() => onChange(updateAccount(ledger, q.card.name, { owner: p }))}>{p}</button>
          ))}
        </div>
      </>
    );
  }
}

/** Something you added to a card that the bank doesn't list, and that is why the card is off. */
function Added({ ledger, card: { account }, txn, onChange }: { ledger: Ledger; card: CardBalance; txn: Transaction; onChange: (l: Ledger) => void }) {
  const settle = useSettle(ledger, account.name, onChange);
  const s: Suspect = { kind: 'by hand', txn, fixes: true };
  const x = about(account.name, s);
  return (
    <>
      <strong>Is this right?</strong>
      <div>
        <div className="spread"><span className="title">{x.store}</span><span className="amt">{x.amount}</span></div>
        <div className="tiny muted">{x.day} · {cardTitle(ledger, account)}{account.owner ? ` · ${account.owner}` : ''}</div>
      </div>
      <span className="small">You added it, and the bank doesn’t list it. If it really happened, keep it. Then it counts in the totals.</span>
      <div className="hstack">
        <button className="btn grow-btn" onClick={() => onChange(keep(ledger, account.name, txn))}>Keep it</button>
        <button className="btn grow-btn" onClick={() => settle([s])}>Remove it</button>
      </div>
    </>
  );
}

/** What helps to recognize a card. */
function CardFacts({ ledger, card, recent = false }: { ledger: Ledger; card: Account; recent?: boolean }) {
  const info = cardInfo(ledger, card.name);
  const facts = [
    card.owner, info.login, `${info.count} purchase${info.count === 1 ? '' : 's'}`, info.connected || !info.login ? '' : 'no longer connected',
  ].filter(Boolean);
  return (
    <div>
      <div>{cardTitle(ledger, card)}</div>
      <div className="tiny muted">{facts.join(' · ')}</div>
      {recent && info.recent.map((t) => (
        <div className="tiny muted" key={t.id}>{shortDate(t.date)} · {t.payee || t.narration} · {formatUSD(Math.abs(txnAmount(t)))}</div>
      ))}
    </div>
  );
}
