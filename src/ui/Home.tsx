import { useMemo, useState, type ReactNode } from 'react';
import { lookAlikes, type Alike, type CardBalance } from '../lib/balances';
import { bankView, fromBank, handEntered, isPendingTxn, livePending, pendingSpent } from '../lib/bankview';
import { CARD_ART, NO_ART, artOf } from '../lib/cardart';
import { cardInfo, cardTitle, countedOnce, groupByOwner } from '../lib/cards';
import {
  budgetFor, budgetReport, categoryEntries, categorySpending, spendingByCard, spendingByPerson, usualSpending, type BudgetRow,
} from '../lib/budget';
import { addMonths, monthLabel, monthOf, todayISO } from '../lib/dates';
import {
  ALL_SPENDING, SHARED, accountLabel, isAccountUsed, isCard, isCategory, setBudget, sortedTransactions, txnSides, updateAccount,
  type Account, type BudgetMode, type Ledger, type Transaction,
} from '../lib/ledger';
import { centsToDecimal, formatUSD, parseCents, type Cents } from '../lib/money';
import { cardChecks } from '../lib/settle';
import { CardCheck } from './CardCheck';
import { AlikeNote, Sheet, categories, shortDate } from './common';
import { Avatar, CardArtwork, CardPicture, CategoryIcon, Chevron, Glyph, Icon, StoreIcon, cardParts, categoryLook, colored } from './looks';
import { Questions } from './Questions';

export function Home({ ledger, status, month, setMonth, onChange, later, setLater, reviewCount, onReview, person, setPerson, onOpenSettings, onOpenTxn }: {
  ledger: Ledger;
  /** Whose ledger it is, and when it was last synced. */
  status: ReactNode;
  month: string;
  setMonth: (m: string) => void;
  onChange: (l: Ledger) => void;
  /** Questions put off until the app is opened again. */
  later: string[];
  setLater: (keys: string[]) => void;
  reviewCount: number;
  onReview: () => void;
  person: string | null;
  setPerson: (p: string | null) => void;
  onOpenSettings: () => void;
  onOpenTxn: (t: Transaction) => void;
}) {
  const [viewing, setViewing] = useState<string | null>(null);
  const [viewingCard, setViewingCard] = useState<string | null>(null);
  const balances = useMemo(() => cardChecks(ledger), [ledger]);
  const alikes = useMemo(() => lookAlikes(ledger, balances), [ledger, balances]);
  const view = useMemo(() => bankView(ledger), [ledger]);
  const report = useMemo(() => budgetReport(view, month), [view, month]);
  const onCards = useMemo(() => spendingByCard(view, month), [view, month]);
  const byPerson = useMemo(() => spendingByPerson(view, month), [view, month]);
  const pending = pendingSpent(view, month);
  const byHand = handEntered(ledger, month);
  const kept = handEntered(ledger, month, true);
  const people = ledger.people ?? [];
  const hasShared = ledger.accounts.some((a) => isCard(a.name) && a.owner === SHARED);
  const views = [...people, ...(hasShared ? [SHARED] : [])];
  const current = person && views.includes(person) ? person : null;
  const shown = current ? balances.filter((c) => c.account.owner === current) : balances;
  const [editing, setEditing] = useState<string | null>(null);
  const [editingAll, setEditingAll] = useState(false);
  const thisMonth = monthOf(todayISO());
  // A budget inside another one is in that one's numbers already.
  const topRows = report.rows.filter((r) => !report.rows.some((p) => p.account !== r.account && r.account.startsWith(p.account + ':')));
  const left = report.total ? report.total.remaining : report.totalAvailable - topRows.reduce((s, r) => s + r.spent, 0);
  const budgets = report.total ? [report.total, ...report.rows] : report.rows;
  const included = [pending !== 0 && `${formatUSD(pending)} pending`, kept !== 0 && `${formatUSD(kept)} added by hand`].filter(Boolean);

  return (
    <div className="stack">
      <header>
        <div className="top">
          <h1>{monthLabel(month)}</h1>
          <div className="hstack">
            <button className="round-btn" aria-label="Previous month" onClick={() => setMonth(addMonths(month, -1))}><Icon name="chevL" /></button>
            <button className="round-btn" aria-label="Next month" disabled={month >= thisMonth} onClick={() => setMonth(addMonths(month, 1))}><Icon name="chevR" /></button>
          </div>
        </div>
        {status}
      </header>

      {views.length > 0 && (
        <div className="seg" role="tablist" aria-label="Whose spending">
          <button role="tab" aria-selected={!current} className={!current ? 'on' : ''} onClick={() => setPerson(null)}>Family</button>
          {views.map((p) => (
            <button key={p} role="tab" aria-selected={current === p} className={current === p ? 'on' : ''} onClick={() => setPerson(p)}>{p}</button>
          ))}
        </div>
      )}

      {current ? (
        <TotalCard label={current === SHARED ? 'Shared cards spent' : `${current} spent`} total={byPerson.get(current) ?? 0}
          parts={categorySpending(view, month, current)}>
          {report.totalSpent > 0 && (
            <div className="spread">
              <span className="muted small">Share of family</span>
              <span className="mid-number">{Math.round(((byPerson.get(current) ?? 0) / report.totalSpent) * 100)}%</span>
            </div>
          )}
          {pendingSpent(view, month, current) !== 0 && <p className="tiny muted">Includes {formatUSD(pendingSpent(view, month, current))} pending</p>}
          {ledger.accounts.some((a) => isCard(a.name) && a.owner === current && !a.closed && !a.deleted)
            ? <CheckLine ledger={ledger} cards={shown} />
            : <p className="tiny muted">No cards assigned yet (Settings → Cards).</p>}
        </TotalCard>
      ) : (
        <TotalCard label="Spent" total={report.totalSpent} parts={[...topRows, ...report.unbudgeted]} budget={report.total}>
          {budgets.length > 0 && (
            <div className="spread">
              <span className="muted small">
                {left < 0 ? 'Over budget' : report.total ? `Left of ${formatUSD(report.total.available)}` : 'Left in budgets'}
              </span>
              <span className={`mid-number ${left < 0 ? 'bad' : 'good'}`}>{formatUSD(Math.abs(left))}</span>
            </div>
          )}
          {included.length > 0 && <p className="tiny muted">Includes {included.join(' and ')}</p>}
          {byHand !== 0 && <p className="tiny muted">Not counted: {formatUSD(byHand)} added by hand</p>}
          <CheckLine ledger={ledger} cards={shown} />
        </TotalCard>
      )}

      <OldData ledger={ledger} balances={shown} person={current} />
      <Questions ledger={ledger} balances={balances} later={later} setLater={setLater} onChange={onChange} onCheck={setViewingCard} />

      {reviewCount > 0 && !current && (
        <div className="list">
          <button className="row" onClick={onReview}>
            <Glyph name="check" color="#2f6fed" />
            <span className="grow"><strong>{reviewCount}</strong> new transaction{reviewCount === 1 ? '' : 's'} to review</span>
            <Chevron />
          </button>
        </div>
      )}

      {current ? (
        <PersonView ledger={view} month={month} person={current} onPick={setViewing}
          cards={<CardsSection ledger={ledger} balances={shown} month={month} spent={onCards} person={current} onPick={setViewingCard} />} />
      ) : (<>
      <ByPerson ledger={ledger} byPerson={byPerson} views={views}
        onPick={setPerson} onOpenSettings={onOpenSettings} />

      <div className="section-head">
        <h3>Budgets</h3>
        <button className="btn link small-link" onClick={() => setEditingAll(true)}>{budgets.length ? 'Edit' : 'Set budgets'}</button>
      </div>
      {budgets.length === 0 ? (
        <div className="card muted small">
          No budgets yet. Set one for all your spending, one for each category, or both, to see how much is left each month.
        </div>
      ) : (
        <div className="list">
          {budgets.map((r) => <BudgetLine key={r.account} ledger={ledger} row={r} onClick={() => setViewing(r.account)} />)}
        </div>
      )}

      {report.unbudgeted.length > 0 && (
        <>
          <h3>Other spending</h3>
          <div className="list">
            {report.unbudgeted.map((u) => (
              <button className="row" key={u.account} onClick={() => setViewing(u.account)}>
                <CategoryIcon account={u.account} />
                <span className="grow title">{accountLabel(ledger, u.account)}</span>
                <span className="amt">{formatUSD(u.spent)}</span>
              </button>
            ))}
          </div>
        </>
      )}

      <CardsSection ledger={ledger} balances={balances} month={month} spent={onCards} onPick={setViewingCard} />

      </>)}

      {viewingCard && balances.find((b) => b.account.name === viewingCard) && (
        <CardBalanceSheet ledger={ledger} alikes={alikes} month={month} spent={onCards.get(viewingCard) ?? 0} card={balances.find((b) => b.account.name === viewingCard)!}
          onClose={() => setViewingCard(null)}
          onOpenTxn={(t) => { setViewingCard(null); onOpenTxn(t); }}
          onChange={onChange} />
      )}

      {viewing && (
        <CategorySheet ledger={view} alikes={alikes} account={viewing} month={month} person={current}
          budgeted={!current && budgets.some((r) => r.account === viewing)}
          onClose={() => setViewing(null)}
          onOpenTxn={(t) => { setViewing(null); onOpenTxn(t); }}
          onEditBudget={() => { setEditing(viewing); setViewing(null); }} />
      )}

      {editing && (
        <BudgetEditor ledger={ledger} account={editing} month={month}
          onClose={() => setEditing(null)}
          onSave={(l) => { onChange(l); setEditing(null); }} />
      )}

      {editingAll && (
        <BudgetsSheet ledger={ledger} view={view} month={month}
          onClose={() => setEditingAll(false)}
          onSave={(l) => { onChange(l); setEditingAll(false); }} />
      )}
    </div>
  );
}

/** What was spent in the month, and a strip that shows what it went to. With a budget the strip fills up towards it. */
function TotalCard({ label, total, parts, budget, children }: {
  label: string;
  total: number;
  parts: Array<{ account: string; spent: number }>;
  budget?: BudgetRow;
  children: ReactNode;
}) {
  const sorted = parts.filter((p) => p.spent > 0).sort((a, b) => b.spent - a.spent);
  const room = budget ? Math.max(0, budget.remaining) : 0;
  return (
    <div className="card total-card stack">
      <div>
        <p className="muted small">{label}</p>
        <p className="big-number">{formatUSD(total)}</p>
      </div>
      {(sorted.length > 1 || budget) && (
        <div className="split" aria-hidden>
          {sorted.map((p) => <span key={p.account} style={{ ...colored(categoryLook(p.account).color), flexGrow: p.spent }} />)}
          {room > 0 && <i style={{ flexGrow: room }} />}
        </div>
      )}
      {children}
    </div>
  );
}

function BudgetLine({ ledger, row, onClick }: { ledger: Ledger; row: BudgetRow; onClick: () => void }) {
  const pct = row.available > 0 ? Math.min(100, (row.spent / row.available) * 100) : row.spent > 0 ? 100 : 0;
  const state = row.remaining < 0 ? 'over' : pct >= 85 ? 'warn' : '';
  return (
    <button className="row" onClick={onClick}>
      <CategoryIcon account={row.account} />
      <div className="grow stack" style={{ gap: 7 }}>
        <div className="spread">
          <span className="title">{accountLabel(ledger, row.account)}</span>
          <span className={`amt ${row.remaining < 0 ? 'bad' : ''}`}>
            {row.remaining < 0 ? `${formatUSD(-row.remaining)} over` : `${formatUSD(row.remaining)} left`}
          </span>
        </div>
        <div className={`bar ${state}`}><div style={{ width: `${pct}%` }} /></div>
        <span className="tiny muted">
          {formatUSD(row.spent)} of {formatUSD(row.available)}
          {row.mode === 'rollover' && row.carried !== 0 && ` · ${row.carried > 0 ? '+' : ''}${formatUSD(row.carried)} rolled over`}
        </span>
      </div>
    </button>
  );
}

/** "600" instead of "600.00", as you would type it. */
const typedAmount = (c: Cents) => centsToDecimal(c).replace(/\.00$/, '');
const wholeUSD = (c: Cents) => formatUSD(Math.round(c / 100) * 100).replace(/\.00$/, '');

const AMOUNT = {
  inputMode: 'decimal', pattern: String.raw`\s*\$?\d[\d,]*(\.\d{0,2})?\s*`, title: 'An amount like 500 or 120.50',
} as const;

/** Every budget in one place: one for all spending, and one for each category. */
function BudgetsSheet({ ledger, view, month, onSave, onClose }: {
  ledger: Ledger;
  /** What counts as spending, for what a month usually costs. */
  view: Ledger;
  month: string;
  onSave: (l: Ledger) => void;
  onClose: () => void;
}) {
  const [typed, setTyped] = useState<Record<string, string>>({});
  const usual = useMemo(() => usualSpending(view, month), [view, month]);
  const current = (a: string) => budgetFor(ledger.budgets, a, month);
  // The ones you spend most on come first.
  const names = useMemo(() => {
    const open = categories(ledger).map((c) => c.name);
    const budgeted = ledger.budgets.map((b) => b.account).filter((a) => a !== ALL_SPENDING && budgetFor(ledger.budgets, a, month));
    return [...new Set([...open, ...budgeted])].sort((a, b) => usual(b) - usual(a) || accountLabel(ledger, a).localeCompare(accountLabel(ledger, b)));
  }, [ledger, month, usual]);

  const text = (a: string) => typed[a] ?? (current(a) ? typedAmount(current(a)!.amount) : '');
  /** An empty field is no budget. */
  const cents = (a: string) => parseCents(text(a)) ?? 0;
  const set = names.filter((a) => cents(a) > 0);
  // A budget inside another one is in that one's amount already.
  const sum = set.filter((a) => !set.some((b) => a.startsWith(b + ':'))).reduce((s, a) => s + cents(a), 0);
  const all = cents(ALL_SPENDING);

  function save() {
    let next = ledger;
    for (const a of Object.keys(typed)) {
      const old = current(a);
      if (cents(a) === (old?.amount ?? 0)) continue;
      next = setBudget(next, { account: a, from: month, amount: cents(a), mode: cents(a) && old ? old.mode : 'fixed' });
    }
    onSave(next);
  }

  const line = (a: string) => (
    <label className="row budget" key={a}>
      <CategoryIcon account={a} />
      <span className="grow">
        <span className="title">{accountLabel(ledger, a)}</span>
        {usual(a) > 0 && <span className="tiny muted">Usually {wholeUSD(usual(a))}</span>}
      </span>
      <input className="input" {...AMOUNT} placeholder="None" value={text(a)}
        onChange={(e) => setTyped({ ...typed, [a]: e.target.value })} />
    </label>
  );

  return (
    <Sheet title="Monthly budgets" onClose={onClose} action={<button className="btn link" form="budgets">Save</button>}>
      <form id="budgets" className="stack" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <div className="list">{line(ALL_SPENDING)}</div>
        <div className="section-head">
          <h3>Categories</h3>
          {sum > 0 && <span className="small muted">{all > 0 ? `${wholeUSD(sum)} of ${wholeUSD(all)}` : `${wholeUSD(sum)} in all`}</span>}
        </div>
        <div className="list">{names.map(line)}</div>
        <p className="tiny muted">
          From {monthLabel(month)} on, every month starts with these amounts. To carry over what’s left, open a budget and choose Roll over.
        </p>
        <button className="btn primary block">Save budgets</button>
      </form>
    </Sheet>
  );
}

/** One budget, and what happens to what's left of it. */
function BudgetEditor({ ledger, account, month, onSave, onClose }: {
  ledger: Ledger;
  account: string;
  month: string;
  onSave: (l: Ledger) => void;
  onClose: () => void;
}) {
  const existing = budgetFor(ledger.budgets, account, month);
  const [amount, setAmount] = useState(existing ? typedAmount(existing.amount) : '');
  const [mode, setMode] = useState<BudgetMode>(existing?.mode ?? 'fixed');
  const [error, setError] = useState('');

  function save(stop = false) {
    const cents = stop ? 0 : parseCents(amount);
    if (cents === null || cents < 0) return setError('Enter a monthly amount.');
    onSave(setBudget(ledger, { account, from: month, amount: cents, mode: stop ? 'fixed' : mode }));
  }

  return (
    <Sheet title={existing ? 'Edit budget' : 'New budget'} onClose={onClose}>
      <div className="stack">
        <div className="card sum">
          <CategoryIcon account={account} />
          <span className="grow">{accountLabel(ledger, account)}</span>
        </div>
        <label className="field">
          <span>Monthly amount</span>
          <input className="input" inputMode="decimal" placeholder="$500" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </label>
        <div className="field">
          <span>When the month ends</span>
          <div className="seg">
            <button className={mode === 'fixed' ? 'on' : ''} onClick={() => setMode('fixed')}>Start fresh</button>
            <button className={mode === 'rollover' ? 'on' : ''} onClick={() => setMode('rollover')}>Roll over</button>
          </div>
          <p className="tiny muted">
            {mode === 'rollover'
              ? 'Money left over is added to next month. Overspending is taken from next month.'
              : 'Every month starts with the same amount. Leftovers don’t carry over.'}
          </p>
        </div>
        <p className="tiny muted">Applies from {monthLabel(month)} onward. Earlier months keep their old budget.</p>
        {error && <p className="error">{error}</p>}
        <button className="btn primary block" onClick={() => save()}>Save budget</button>
        {existing && <button className="btn danger block" onClick={() => save(true)}>Stop this budget</button>}
      </div>
    </Sheet>
  );
}

function ByPerson({ ledger, byPerson, views, onPick, onOpenSettings }: {
  ledger: Ledger;
  byPerson: Map<string, number>;
  views: string[];
  onPick: (p: string) => void;
  onOpenSettings: () => void;
}) {
  if (!views.length) {
    return (
      <button className="card spread" onClick={onOpenSettings}>
        <span className="small">See each person’s spending: add your names and pick whose card is whose.</span>
        <span className="badge">Set up</span>
      </button>
    );
  }
  const unassigned = byPerson.get('') ?? 0;
  const cardsWithoutOwner = ledger.accounts.filter((a) => isCard(a.name) && !a.closed && !a.deleted && !a.owner && isAccountUsed(ledger, a.name)).length;
  return (
    <div className="tiles">
      {views.map((p) => (
        <button className="card tile" key={p} onClick={() => onPick(p)}>
          <span className="hstack"><Avatar ledger={ledger} name={p} /><span className="title">{p}</span></span>
          <span className="mid-number">{formatUSD(byPerson.get(p) ?? 0)}</span>
        </button>
      ))}
      {(unassigned !== 0 || cardsWithoutOwner > 0) && (
        <button className="card tile wide" onClick={onOpenSettings}>
          <Avatar ledger={ledger} />
          <span className="grow">
            <span className="title">No owner yet</span>
            {cardsWithoutOwner > 0 && (
              <span className="tiny muted">{cardsWithoutOwner === 1 ? '1 card needs an owner' : `${cardsWithoutOwner} cards need an owner`}</span>
            )}
          </span>
          <span className="amt">{formatUSD(unassigned)}</span>
        </button>
      )}
    </div>
  );
}

function PersonView({ ledger, month, person, cards, onPick }: {
  ledger: Ledger;
  month: string;
  person: string;
  /** Their cards with what they owe. */
  cards: ReactNode;
  onPick: (account: string) => void;
}) {
  const cats = categorySpending(ledger, month, person);
  const max = Math.max(1, ...cats.map((c) => c.spent));
  return (
    <>
      <h3>By category</h3>
      {cats.length === 0 ? (
        <div className="card muted small">No spending this month.</div>
      ) : (
        <div className="list">
          {cats.map((c) => (
            <button className="row" key={c.account} onClick={() => onPick(c.account)}>
              <CategoryIcon account={c.account} />
              <div className="grow stack" style={{ gap: 7 }}>
                <div className="spread">
                  <span className="title">{accountLabel(ledger, c.account)}</span>
                  <span className="amt">{formatUSD(c.spent)}</span>
                </div>
                <div className="bar" style={colored(categoryLook(c.account).color)}><div style={{ width: `${Math.max(0, (c.spent / max) * 100)}%` }} /></div>
              </div>
            </button>
          ))}
        </div>
      )}
      <p className="tiny muted">Budgets are for the whole family. Switch to Family to see them.</p>
      {cards}
    </>
  );
}

/** The transactions behind one category's total for the month (and person, if one is selected). */
function CategorySheet({ ledger, alikes, account, month, person, budgeted, onClose, onOpenTxn, onEditBudget }: {
  ledger: Ledger;
  account: string;
  month: string;
  person: string | null;
  alikes: Map<string, Alike>;
  /** The total of a budget has its subcategories in it. */
  budgeted: boolean;
  onClose: () => void;
  onOpenTxn: (t: Transaction) => void;
  onEditBudget: () => void;
}) {
  const rows = categoryEntries(ledger, account, month, { person: person ?? undefined, sub: budgeted });
  const total = rows.reduce((s, r) => s + r.amount, 0);

  return (
    <Sheet title={accountLabel(ledger, account)} onClose={onClose} viewOnly>
      <div className="stack">
        <div className="card sum">
          <CategoryIcon account={account} />
          <span className="grow muted small">{monthLabel(month)}{person ? ` · ${person}` : ''}</span>
          <span className="mid-number">{formatUSD(total)}</span>
        </div>
        {rows.length === 0 ? (
          <div className="card muted small">No transactions in this category this month.</div>
        ) : (
          <div className="list">
            {rows.map(({ t, amount }) => {
              const { from } = txnSides(t);
              const card = from ? ledger.accounts.find((a) => a.name === from.account) : undefined;
              return (
                <button className="row" key={t.id} disabled={isPendingTxn(t)} onClick={() => onOpenTxn(t)}>
                  <StoreIcon payee={t.payee || t.narration} account={account} dot={t.flag === '!'} letter />
                  <div className="grow">
                    <div className="spread">
                      <span className="title">{t.payee || t.narration || '(no payee)'}</span>
                      <span className={`amt ${amount < 0 ? 'good' : ''}`}>{amount < 0 ? `+${formatUSD(-amount)}` : formatUSD(amount)}</span>
                    </div>
                    <div className="tiny muted">
                      {[shortDate(t.date), isPendingTxn(t) && 'Pending', !person && card?.owner].filter(Boolean).join(' · ')}
                      {card && <> · <CardPicture ledger={ledger} card={card} />{cardTitle(ledger, card)}</>}
                    </div>
                    <AlikeNote alike={alikes.get(t.id)} />
                  </div>
                </button>
              );
            })}
          </div>
        )}
        {!person && (
          <button className="btn block" onClick={onEditBudget}>{budgeted ? 'Edit budget' : 'Set a monthly budget'}</button>
        )}
      </div>
    </Sheet>
  );
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);
}

/** Hours since SimpleFIN last got data from the bank, when known. */
function hoursOld(b: { refreshedAt?: string; asOf: string }, today: string): number {
  if (b.refreshedAt) return (Date.now() - Date.parse(b.refreshedAt)) / 3_600_000;
  return daysBetween(b.asOf, today) * 24;
}

/** "Dec 31, 10:00 AM", kept together when the line breaks. */
function refreshedText(b: { refreshedAt?: string; asOf: string }): string {
  const at = b.refreshedAt
    ? new Date(b.refreshedAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
    : shortDate(b.asOf);
  return at.replace(/\s/g, '\u00a0');
}

function statusLine(c: CardBalance): { text: string; cls: string } {
  if (!c.bank) return { text: 'No bank balance yet', cls: 'muted' };
  const { status, difference } = c.bank;
  const amount = formatUSD(Math.abs(difference));
  if (status === 'match') return { text: '✓ Matches bank', cls: 'good' };
  if (status === 'pending') return { text: `Matches once ${formatUSD(difference)} pending posts`, cls: 'muted' };
  if (status === 'lag') return { text: `Bank shows ${amount} ${difference > 0 ? 'more' : 'less'}, waiting for its update`, cls: 'muted' };
  return { text: `⚠ Off by ${amount}`, cls: 'bad' };
}

/** SimpleFIN normally gets new bank data about once a day; past this many hours the connection needs attention. */
const OLD_HOURS = 30;

/** Cards that have a balance from the bank, the oldest data first. */
function byAge(ledger: Ledger, cards: CardBalance[]): Array<{ card: CardBalance; old: boolean; at: string }> {
  const today = todayISO();
  return cards
    .flatMap((card) => {
      const b = ledger.bankBalances?.[card.account.name];
      return b ? [{ card, hours: hoursOld(b, today), at: refreshedText(b) }] : [];
    })
    .sort((a, b) => b.hours - a.hours)
    .map(({ card, hours, at }) => ({ card, old: hours >= OLD_HOURS, at }));
}

function OldData({ ledger, balances, person }: { ledger: Ledger; balances: CardBalance[]; person: string | null }) {
  const withBank = byAge(ledger, balances);
  const old = withBank.filter((c) => c.old);
  if (!old.length) return null;
  const named = (c: CardBalance) => `${cardTitle(ledger, c.account)}${!person && c.account.owner ? ` (${c.account.owner})` : ''}`;
  return (
    <div className="card stack">
      <div className="sum"><Glyph name="warning" color="#e08a00" /><strong className="grow">Bank data hasn’t updated since {old[0].at}</strong></div>
      <span className="small">
        SimpleFIN stopped getting new data for {old.length === withBank.length && old.length > 1 ? 'these cards' : old.map((c) => named(c.card)).join(', ')}.
        Open SimpleFIN Bridge, sign in to the bank again (or reconnect it), and new transactions will arrive with the next import.
      </span>
    </div>
  );
}

/** Whether the numbers can be trusted: how the cards compare with the bank, in one line. */
function CheckLine({ ledger, cards }: { ledger: Ledger; cards: CardBalance[] }) {
  if (!cards.length) return null;
  const count = (n: number) => `${n} card${n === 1 ? '' : 's'}`;
  const checked = cards.filter((c) => c.bank).length;
  const off = cards.filter((c) => c.bank?.status === 'mismatch').length;
  const lag = cards.filter((c) => c.bank?.status === 'lag').length;
  const even = checked - lag;
  const at = byAge(ledger, cards).find((c) => !c.old)?.at;
  const [cls, text] = !checked ? ['muted', 'Not checked yet. Balances arrive with the next bank import.']
    : off ? ['bad', cards.length === 1 ? '⚠ The card doesn’t match the bank' : `⚠ ${off} of ${count(cards.length)} ${off === 1 ? 'doesn’t' : 'don’t'} match the bank`]
    : !even ? ['muted', 'Waiting for the bank’s next update']
    : even < cards.length ? ['good', `✓ ${count(even)} match${even === 1 ? 'es' : ''} the bank${lag ? `, ${lag} ${lag === 1 ? 'is' : 'are'} waiting for it` : ''}${checked < cards.length ? `, ${cards.length - checked} can’t be checked` : ''}`]
    : ['good', checked === 1 ? '✓ The card matches the bank' : `✓ All ${count(checked)} match the bank`];
  return <p className="tiny bits"><span className={cls}>{text}</span>{at && <span className="muted">{at}</span>}</p>;
}

const shortMonth = (month: string) => monthLabel(month).slice(0, 3);

function CardsSection({ ledger, balances, month, spent, person, onPick }: {
  ledger: Ledger;
  balances: CardBalance[];
  month: string;
  /** What was bought on each card in that month. */
  spent: Map<string, number>;
  /** Set when these are one person's cards. */
  person?: string;
  onPick: (account: string) => void;
}) {
  if (!balances.length) return null;
  const pendingByCard: Record<string, number> = {};
  for (const p of livePending(ledger)) pendingByCard[p.card] = (pendingByCard[p.card] ?? 0) + p.amount;
  const stale = byAge(ledger, balances).filter((c) => c.old).map((c) => c.card);
  const groups = groupByOwner(ledger, balances, (c) => c.account.owner);
  const heads = !person && groups.some((g) => g.owner);
  const sum = (list: CardBalance[]) => formatUSD(list.reduce((s, c) => s + c.owed, 0));
  return (
    <>
      <div className="section-head">
        <h3>Cards</h3>
        <span className="small muted">{person && person !== SHARED ? `${person} owes` : 'You owe'} {sum(balances)}</span>
      </div>
      {groups.map((g) => (
        <div key={g.owner ?? ''}>
          {heads && <div className="day-head"><span>{g.owner ?? 'No owner yet'}</span><span>{sum(g.items)}</span></div>}
          <div className="list">
            {g.items.map((c) => {
              const st = statusLine(c);
              const info = cardInfo(ledger, c.account.name);
              const pending = c.bank?.status === 'pending' ? 0 : pendingByCard[c.account.name] ?? 0;
              const facts = [
                pending !== 0 ? `${formatUSD(pending)} pending` : '',
                info.login && (!c.account.owner || !info.connected) ? `From ${info.login}${info.connected ? '' : ', no longer connected'}` : '',
                stale.includes(c) ? `Bank data from ${refreshedText(ledger.bankBalances![c.account.name])}` : '',
              ].filter(Boolean);
              const { name, digits } = cardParts(cardTitle(ledger, c.account));
              return (
                <button className="row" key={c.account.name} onClick={() => onPick(c.account.name)}>
                  <CardPicture ledger={ledger} card={c.account} size="mid" />
                  <div className="grow">
                    <div className="title full">{name}</div>
                    <div className="spread">
                      <span className="tiny muted">{digits && `••${digits}`}</span>
                      <span className="amt">{formatUSD(c.owed)}</span>
                    </div>
                    <div className="tiny bits">
                      <span className={st.cls}>{st.text}</span>
                      {facts.map((f) => <span key={f} className="muted">{f}</span>)}
                    </div>
                    <div className="tiny muted">{formatUSD(spent.get(c.account.name) ?? 0)} spent in {shortMonth(month)}</div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </>
  );
}

/** The banks' pictures to choose from, the ones of this card's bank first. */
function PictureSheet({ card, login = '', onPick, onClose }: { card: Account; login?: string; onPick: (art: string) => void; onClose: () => void }) {
  const now = artOf(card);
  const own = (bank: string) => now?.bank === bank || [login, card.label].some((s) => s.toLowerCase().includes(bank.toLowerCase()));
  const banks = [...new Set(CARD_ART.map((a) => a.bank))].sort((a, b) => Number(own(b)) - Number(own(a)));
  return (
    <Sheet title="Card picture" onClose={onClose}>
      <div className="stack">
        {banks.map((bank) => (
          <div key={bank}>
            <h3>{bank}</h3>
            <div className="pictures">
              {CARD_ART.filter((a) => a.bank === bank).map((a) => (
                <button key={a.id} aria-pressed={a === now} onClick={() => onPick(a.id)}>
                  <CardArtwork art={a} size="full" lazy />
                  <span>{a.name}</span>
                </button>
              ))}
            </div>
          </div>
        ))}
        <button className="btn block" onClick={() => onPick(NO_ART)}>No picture</button>
      </div>
    </Sheet>
  );
}

function CardBalanceSheet({ ledger, alikes, month, spent, card, onClose, onOpenTxn, onChange }: {
  ledger: Ledger;
  month: string;
  /** What was bought on it in that month. */
  spent: number;
  alikes: Map<string, Alike>;
  card: CardBalance;
  onClose: () => void;
  onOpenTxn: (t: Transaction) => void;
  onChange: (l: Ledger) => void;
}) {
  const [limit, setLimit] = useState(15);
  const [choosing, setChoosing] = useState(false);
  const { name, owner } = card.account;
  const mine = sortedTransactions(ledger).filter((t) => t.postings.some((p) => p.account === name));
  const b = card.bank;
  const asOf = b ? shortDate(b.asOf) : '';
  const info = cardInfo(ledger, name);
  const twice = countedOnce(ledger, name);
  const pending = livePending(ledger).filter((p) => p.card === name);
  const people = ledger.people ?? [];
  const title = cardParts(cardTitle(ledger, card.account));
  if (choosing) {
    return <PictureSheet card={card.account} login={info.login} onClose={() => setChoosing(false)}
      onPick={(art) => { onChange(updateAccount(ledger, name, { art })); setChoosing(false); }} />;
  }
  return (
    <Sheet title={title.name} onClose={onClose} viewOnly>
      <div className="stack">
        <div className="card-hero">
          <CardPicture ledger={ledger} card={card.account} size="full" />
          <p className="small muted bits">
            {title.digits && <span>••{title.digits}</span>}
            {owner && <span>{owner}</span>}
            <button className="btn link" onClick={() => setChoosing(true)}>{artOf(card.account) ? 'Change picture' : 'Choose a picture'}</button>
          </p>
        </div>
        <div className="card stack">
          <div className="figures">
            <span><span>{card.owed < 0 ? 'In credit' : owner && owner !== SHARED ? `${owner} owes` : 'You owe'}</span><b>{formatUSD(Math.abs(card.owed))}</b></span>
            <span><span>Spent in {shortMonth(month)}</span><b>{formatUSD(spent)}</b></span>
          </div>
          {b?.status !== 'mismatch' && <p className={`small ${statusLine(card).cls}`}>{b?.status === 'match' ? `✓ Matches the bank on ${asOf}` : statusLine(card).text}</p>}
          {b && b.status !== 'match' && (
            <>
              <div className="spread"><span className="muted small">Bank says on {asOf}</span><span className="amt">{formatUSD(b.owed)}</span></div>
              {b.ledgerOwed !== card.owed && <div className="spread"><span className="muted small">This app on {asOf}</span><span className="amt">{formatUSD(b.ledgerOwed)}</span></div>}
              {b.pending !== 0 && <div className="spread"><span className="muted small">Pending at the bank</span><span className="amt">{formatUSD(b.pending)}</span></div>}
            </>
          )}
          {b?.status === 'pending' && (
            <p className="tiny muted">The bank includes charges that haven’t posted yet. They’ll be imported once they post, and the check will pass.</p>
          )}
          {b?.status === 'lag' && (
            <p className="tiny muted">The card matched a few days ago, and nothing here looks wrong. Banks sometimes count something a day or two before they list it, or the other way round. If this doesn’t match after {shortDate(b.until!)}, the app will ask you.</p>
          )}
          {!b && <p className="tiny muted">The bank’s balance arrives with the next daily import.</p>}
          {info.login && <p className="tiny muted">From {info.login}{info.connected ? '' : ', no longer connected'}</p>}
          {twice > 0 && <p className="tiny muted">{twice === 1 ? '1 purchase came in twice and is counted once.' : `${twice} purchases came in twice and are counted once.`}</p>}
        </div>

        <CardCheck ledger={ledger} card={card} onChange={onChange} />

        {people.length > 0 && (
          <div>
            <h3>Whose card</h3>
            <div className="chips">
              {[...people, SHARED].map((p) => (
                <button key={p} className={`chip ${owner === p ? 'on' : ''}`} aria-pressed={owner === p}
                  onClick={() => owner !== p && onChange(updateAccount(ledger, name, { owner: p }))}>{p}</button>
              ))}
            </div>
          </div>
        )}

        {pending.length > 0 && (
          <div>
            <h3>Pending · not posted yet</h3>
            <div className="list">
              {pending.map((p) => (
                <div className="row" key={p.id}>
                  <StoreIcon payee={p.payee} account={p.payment ? undefined : p.category} />
                  <div className="grow">
                    <div className="title">{p.payee}</div>
                    <div className="tiny muted">{shortDate(p.date)}{!p.payment && ` · ${accountLabel(ledger, p.category)}`}</div>
                  </div>
                  <span className="amt muted">{formatUSD(p.amount)}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        <div>
          <h3>Recent on this card</h3>
          <div className="list">
            {mine.slice(0, limit).map((t) => {
              const amt = -t.postings.filter((p) => p.account === name).reduce((s, p) => s + p.amount, 0);
              const category = t.postings.find((p) => isCategory(p.account))?.account;
              return (
                <button className="row" key={t.id} onClick={() => onOpenTxn(t)}>
                  <StoreIcon payee={t.payee || t.narration} account={category} />
                  <div className="grow">
                    <div className="title">{t.payee || t.narration}</div>
                    <div className="tiny muted">{[shortDate(t.date), category && accountLabel(ledger, category), category && !fromBank(t) && 'Added by hand'].filter(Boolean).join(' · ')}</div>
                    <AlikeNote alike={alikes.get(t.id)} />
                  </div>
                  <span className={`amt ${amt < 0 ? 'good' : ''}`}>{amt < 0 ? `−${formatUSD(-amt)}` : formatUSD(amt)}</span>
                </button>
              );
            })}
            {mine.length > limit && (
              <button className="row" onClick={() => setLimit(limit + 50)}><span className="grow small">Show more</span></button>
            )}
          </div>
        </div>
      </div>
    </Sheet>
  );
}
