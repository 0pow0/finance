import { useState, type ComponentProps, type ReactNode } from 'react';
import { fromBeancount, toBeancount } from '../lib/beancount';
import { cardInfo, cardTitle, groupByOwner, liveFeeds } from '../lib/cards';
import { todayISO } from '../lib/dates';
import {
  SHARED, addAccount, deleteAccounts, isAccountUsed, isCard, isCategory, removePerson, renamePerson, setPeople, startOver, toAccountComponent, updateAccount,
  type Account, type ImportAccount, type Ledger,
} from '../lib/ledger';
import { keepTogether } from '../lib/questions';
import { checkPassphrase, eraseVault, type Session } from '../lib/vault';
import { Sheet, categoryGroup, readFileText, saveFile } from './common';
import { useConfirm } from './confirm';
import { FaceIdSheet } from './FaceId';
import { Avatar, CardPicture, CategoryIcon, Chevron, Glyph, Icon, cardParts } from './looks';
import { chooseTheme, chosenTheme } from './theme';
import { describeStatus, timeAgo, type SyncControls } from './useSync';
import { importedCount, removeUnreviewedImports } from '../lib/importer';

type Dialog =
  | { kind: 'account'; type: 'card' | 'category'; account?: Account }
  | { kind: 'passphrase' }
  | { kind: 'reveal' }
  | { kind: 'sync' }
  | { kind: 'person'; name?: string }
  | { kind: 'faceid' }
  | { kind: 'bank'; id: string };

/** A list that opens from a line of the settings. What it opens lies above it, and leads back to it. */
export type Page = 'bank' | 'people' | 'cards' | 'categories';

/** One line: what it is and how it's set. */
function Item({ icon, color, label, hint, value, danger, onClick }: {
  icon: ComponentProps<typeof Glyph>['name'];
  color: string;
  label: string;
  hint?: string;
  value?: ReactNode;
  danger?: boolean;
  onClick: () => void;
}) {
  return (
    <button className="row" onClick={onClick}>
      <Glyph name={icon} color={color} />
      <span className={`grow ${danger ? 'bad' : ''}`}>
        {label}
        {hint && <span className="tiny muted block">{hint}</span>}
      </span>
      {value && <span className="settings-row-value">{value}</span>}
      <Chevron />
    </button>
  );
}

export function Settings({ session, ledger, onChange, onReplace, onLock, onErased, autoLock, setAutoLock, toast, sync, page, setPage }: {
  session: Session;
  sync: SyncControls;
  ledger: Ledger;
  onChange: (l: Ledger) => void;
  onReplace: (l: Ledger) => void;
  onLock: () => void;
  onErased: () => void;
  autoLock: number;
  setAutoLock: (m: number) => void;
  toast: (msg: string) => void;
  page: Page | null;
  setPage: (p: Page | null) => void;
}) {
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const ask = useConfirm();
  const [theme, setTheme] = useState(chosenTheme);
  const [showHidden, setShowHidden] = useState(false);
  const [, setFaceIdTick] = useState(0); // re-render after Face ID changes
  const cardAccounts = ledger.accounts.filter((a) => isCard(a.name) && !a.deleted);
  const activeCards = cardAccounts.filter((a) => !a.closed);
  const hiddenCards = cardAccounts.filter((a) => a.closed);
  const unusedOwnerless = activeCards.filter((a) => !a.owner && !isAccountUsed(ledger, a.name));
  const catAccounts = ledger.accounts.filter((a) => isCategory(a.name) && !a.deleted).sort((a, b) => a.name.localeCompare(b.name));
  const catGroups = [...new Set(catAccounts.map((a) => categoryGroup(a.name)))]
    .sort((a, b) => Number(a === 'General') - Number(b === 'General') || a.localeCompare(b));
  const lastBackup = session.lastBackupAt ? new Date(session.lastBackupAt).toLocaleDateString() : 'never';

  const bankAccounts = Object.entries(ledger.importAccounts ?? {})
    .filter(([id]) => !ledger.lastImportAccounts || ledger.lastImportAccounts.includes(id));
  // Escape closes only what lies on top.
  const closePage = () => { if (!dialog) setPage(null); };

  async function guard(fn: () => Promise<void>) {
    try {
      await fn();
    } catch (e) {
      if ((e as Error).name !== 'AbortError') toast((e as Error).message);
    }
  }

  const unowned = activeCards.filter((a) => !a.owner && isAccountUsed(ledger, a.name)).length;
  const people = ledger.people ?? [];
  const on = !!sync.device?.sync;
  const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

  return (
    <div className="stack settings">
      <h1>Settings</h1>

      <h3>Sync</h3>
      <div className="list">
        {on ? (
          <>
            <div className="row">
              <Glyph name="sync" color={sync.status.state === 'error' ? '#e5484d' : '#2f6fed'} />
              <span className="grow">{describeStatus(sync.status)}</span>
              <button className="btn small-btn" disabled={sync.status.state === 'syncing'} onClick={() => void sync.syncNow()}>Sync now</button>
            </div>
            <Item icon="file" color="#5b6b88" label="Data repo" value={sync.device!.sync!.repo} onClick={() => setDialog({ kind: 'sync' })} />
          </>
        ) : (
          <Item icon="sync" color="#2f6fed" label="Set up sync" value="Off" onClick={() => setDialog({ kind: 'sync' })} />
        )}
        <Item icon="bank" color="#22a06b" label="Bank accounts" onClick={() => setPage('bank')}
          value={ledger.lastImportAt ? `Updated ${timeAgo(ledger.lastImportAt)}` : on ? 'Waiting for data' : 'Needs sync'} />
      </div>

      <h3>Appearance</h3>
      <div className="seg" role="group" aria-label="Appearance">
        {([['auto', 'phone', 'Auto'], ['light', 'sun', 'Light'], ['dark', 'moon', 'Dark']] as const).map(([value, icon, label]) => (
          <button key={value} className={theme === value ? 'on' : ''} aria-pressed={theme === value} onClick={() => {
            chooseTheme(value);
            setTheme(value);
          }}>
            <Icon name={icon} />{label}
          </button>
        ))}
      </div>

      <h3>Security</h3>
      <div className="list">
        <Item icon="faceid" color="#22a06b" label="Unlock with Face ID" value={session.hasPasskey ? 'On' : 'Off'} onClick={async () => {
          if (!session.hasPasskey) return setDialog({ kind: 'faceid' });
          if (await ask({ title: 'Turn off Face ID?', message: 'You’ll unlock with your passphrase on this phone.', confirmLabel: 'Turn off' })) {
            await session.disablePasskey();
            toast('Face ID turned off');
            setFaceIdTick((n) => n + 1);
          }
        }} />
        <label className="row">
          <Glyph name="clock" color="#f07c2e" />
          <span className="grow">Auto-lock</span>
          <select className="input inline-select" value={autoLock} onChange={(e) => setAutoLock(Number(e.target.value))}>
            <option value={1}>1 minute</option>
            <option value={5}>5 minutes</option>
            <option value={15}>15 minutes</option>
            <option value={60}>1 hour</option>
          </select>
        </label>
        <Item icon="pencil" color="#2f6fed" label="Change passphrase" onClick={() => setDialog({ kind: 'passphrase' })} />
        <Item icon="key" color="#e0a008" label="Show household key" onClick={() => setDialog({ kind: 'reveal' })} />
        <Item icon="lock" color="#5b6b88" label="Lock now" onClick={onLock} />
      </div>

      <h3>Household</h3>
      <div className="list">
        <Item icon="people" color="#8e5bd9" label="People" value={people.length ? people.join(', ') : 'Add names'} onClick={() => setPage('people')} />
        <Item icon="card" color="#1f5196" label="Cards" onClick={() => setPage('cards')}
          value={unowned && people.length ? <span className="warn">{unowned === 1 ? '1 needs an owner' : `${unowned} need an owner`}</span> : String(activeCards.length)} />
        <Item icon="tag" color="#d6409f" label="Categories" value={String(catAccounts.filter((a) => !a.closed).length)} onClick={() => setPage('categories')} />
      </div>

      <h3>Backup &amp; files</h3>
      <div className="list">
        <Item icon="down" color="#0e9bd1" label="Download encrypted backup" hint={`Last one: ${lastBackup}`} onClick={() => guard(async () => {
          await saveFile(`household-ledger-backup-${todayISO()}.json`, await session.exportBackup(), 'application/json');
          toast('Encrypted backup saved');
        })} />
        <Item icon="back" color="#5a67e8" label="Restore from backup…" onClick={() => guard(async () => {
          const text = await readFileText('.json,application/json');
          if (!text) return;
          const restored = await session.readBackup(text);
          if (await ask({
            title: 'Restore backup?',
            message: `This replaces everything on this phone with the backup (${restored.transactions.length} transactions).`,
            confirmLabel: 'Replace with backup', danger: true,
          })) {
            onReplace(restored);
            toast('Backup restored');
          }
        })} />
        <Item icon="up" color="#0d9aa8" label="Export Beancount file" hint="Not encrypted" onClick={() => guard(async () => {
          if (!(await ask({
            title: 'Export unencrypted file?',
            message: 'The Beancount file is not encrypted. Only save it somewhere private, not in a shared or cloud folder.',
            confirmLabel: 'Export',
          }))) return;
          await saveFile(`household-${todayISO()}.beancount`, toBeancount(ledger), 'text/plain');
        })} />
        <Item icon="file" color="#8a93a6" label="Import Beancount file…" onClick={() => guard(async () => {
          const text = await readFileText('.beancount,.bean,.txt,text/plain');
          if (!text) return;
          const imported = fromBeancount(text);
          if (await ask({
            title: 'Import Beancount file?',
            message: `This replaces everything on this phone with the file (${imported.transactions.length} transactions, ${imported.budgets.length} budgets).`,
            confirmLabel: 'Replace with file', danger: true,
          })) {
            onReplace(imported);
            toast('Beancount file imported');
          }
        })} />
      </div>

      <h3>Remove</h3>
      <div className="list">
        <Item icon="trash" color="#e5484d" label="Start over: remove all transactions" danger onClick={async () => {
          if (await ask({
            title: 'Remove all transactions?',
            message: `This removes all ${ledger.transactions.length} transactions on both phones. People, cards, categories, budgets and bank connections stay. Bank transactions come back with the next import.`,
            confirmLabel: 'Remove all transactions', danger: true, typeToConfirm: 'DELETE',
          })) {
            onChange(startOver(ledger));
            toast('All transactions removed');
          }
        }} />
        <Item icon="trash" color="#e5484d" label="Erase this phone’s ledger" danger onClick={async () => {
          if (await ask({
            title: 'Erase this phone’s ledger?',
            message: 'This permanently deletes the ledger on this phone. Make sure you have a backup and your household key.',
            confirmLabel: 'Erase', danger: true, typeToConfirm: 'DELETE',
          })) {
            await eraseVault();
            onErased();
          }
        }} />
      </div>

      <div className="tiny muted center settings-foot">
        <p>Your ledger and its backups are encrypted (AES-256). Nobody can read them without your household key.</p>
        <p>Household Ledger v{__APP_VERSION__} · key {session.keyId.slice(0, 8)}</p>
      </div>

      {page === 'bank' && (
        <Sheet title="Bank accounts" onClose={closePage} viewOnly>
          <div className="stack">
            <p className="small muted">
              {ledger.lastImportAt
                ? `Last bank import ${timeAgo(ledger.lastImportAt)}`
                : on
                  ? 'Waiting for the first daily import from SimpleFIN.'
                  : 'Bank import arrives through sync. Set up sync first.'}
            </p>
            {bankAccounts.length > 0 && (
              <div className="list">
                {bankAccounts.map(([id, a]) => {
                  const card = ledger.accounts.find((x) => x.name === (a.account ?? a.copyOf));
                  return (
                    <button className="row" key={id} onClick={() => setDialog({ kind: 'bank', id })}>
                      {card ? <CardPicture ledger={ledger} card={card} /> : <Glyph name="bank" color="#8a93a6" />}
                      <span className="grow">
                        <span className="block">{a.name}</span>
                        <span className="tiny muted block">{[a.org, feedNote(ledger, a)].filter(Boolean).join(' · ')}</span>
                      </span>
                      <Chevron />
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </Sheet>
      )}

      {page === 'people' && (
        <Sheet title="People" onClose={closePage} viewOnly>
          <div className="list">
            {people.map((p) => (
              <button className="row" key={p} onClick={() => setDialog({ kind: 'person', name: p })}>
                <Avatar ledger={ledger} name={p} />
                <span className="grow">{p}</span>
                <span className="settings-row-value">{plural(activeCards.filter((a) => a.owner === p).length, 'card')}</span>
                <Chevron />
              </button>
            ))}
            <button className="row add-row" onClick={() => setDialog({ kind: 'person' })}><Icon name="plus" />Add a person</button>
          </div>
        </Sheet>
      )}

      {page === 'cards' && (
        <Sheet title="Cards" onClose={closePage} viewOnly>
          {groupByOwner(ledger, showHidden ? cardAccounts : activeCards, (a) => a.owner).map((g) => (
            <div key={g.owner ?? ''}>
              {people.length > 0 && <div className="day-head"><span>{g.owner ?? 'No owner yet'}</span></div>}
              <div className="list">
                {g.items.map((a) => {
                  const { name, digits } = cardParts(cardTitle(ledger, a));
                  const facts = [digits && `••${digits}`, !cardInfo(ledger, a.name).connected && 'Not connected to a bank'].filter(Boolean);
                  return (
                    <button className="row" key={a.name} onClick={() => setDialog({ kind: 'account', type: 'card', account: a })}>
                      <CardPicture ledger={ledger} card={a} />
                      <span className="grow">
                        <span className="block">{name}</span>
                        {facts.length > 0 && <span className="tiny muted block">{facts.join(' · ')}</span>}
                      </span>
                      {a.closed && <span className="badge">Hidden</span>}
                      <Chevron />
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
          <div className="stack after-list">
            <div className="list">
              <button className="row add-row" onClick={() => setDialog({ kind: 'account', type: 'card' })}><Icon name="plus" />Add a card</button>
              {hiddenCards.length > 0 && (
                <button className="row" onClick={() => setShowHidden(!showHidden)}>
                  <span className="grow muted">{showHidden ? 'Hide' : 'Show'} {plural(hiddenCards.length, 'hidden card')}</span>
                </button>
              )}
            </div>
            {unusedOwnerless.length > 0 && (
              <button className="btn block" onClick={async () => {
                if (await ask({
                  title: `Remove ${plural(unusedOwnerless.length, 'unused card')}?`,
                  message: `${unusedOwnerless.map((a) => a.label).join(', ')}. These have no owner, no transactions and no bank connection.`,
                  confirmLabel: 'Remove', danger: true,
                })) {
                  onChange(deleteAccounts(ledger, unusedOwnerless.map((a) => a.name)));
                  toast('Removed');
                }
              }}>Remove {plural(unusedOwnerless.length, 'unused card')} without an owner</button>
            )}
          </div>
        </Sheet>
      )}

      {page === 'categories' && (
        <Sheet title="Categories" onClose={closePage} viewOnly>
          {catGroups.map((g) => (
            <div key={g}>
              <div className="day-head"><span>{g}</span></div>
              <div className="list">
                {catAccounts.filter((a) => categoryGroup(a.name) === g).map((a) => (
                  <button className="row" key={a.name} onClick={() => setDialog({ kind: 'account', type: 'category', account: a })}>
                    <CategoryIcon account={a.name} />
                    <span className="grow">{a.label}</span>
                    {a.closed && <span className="badge">Hidden</span>}
                    <Chevron />
                  </button>
                ))}
              </div>
            </div>
          ))}
          <div className="list after-list">
            <button className="row add-row" onClick={() => setDialog({ kind: 'account', type: 'category' })}><Icon name="plus" />Add a category</button>
          </div>
        </Sheet>
      )}

      {dialog?.kind === 'account' && (
        <AccountSheet ledger={ledger} type={dialog.type} account={dialog.account} onClose={() => setDialog(null)}
          onSave={(l) => { onChange(l); setDialog(null); }} />
      )}
      {dialog?.kind === 'passphrase' && <PassphraseSheet session={session} onClose={() => setDialog(null)} toast={toast} />}
      {dialog?.kind === 'reveal' && <RevealSheet session={session} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'faceid' && (
        <FaceIdSheet session={session} onClose={() => setDialog(null)}
          onDone={() => { setDialog(null); setFaceIdTick((n) => n + 1); toast('Face ID is on for this phone'); }} />
      )}
      {dialog?.kind === 'sync' && <SyncSheet sync={sync} onClose={() => setDialog(null)} toast={toast} />}
      {dialog?.kind === 'person' && (
        <PersonSheet ledger={ledger} name={dialog.name} onClose={() => setDialog(null)}
          onSave={(l) => { onChange(l); setDialog(null); }} />
      )}
      {dialog?.kind === 'bank' && (
        <BankAccountSheet ledger={ledger} id={dialog.id} onClose={() => setDialog(null)}
          onSave={(l) => { onChange(l); setDialog(null); }} />
      )}
    </div>
  );
}

function AccountSheet({ ledger, type, account, onSave, onClose }: {
  ledger: Ledger;
  type: 'card' | 'category';
  account?: Account;
  onSave: (l: Ledger) => void;
  onClose: () => void;
}) {
  const ask = useConfirm();
  const groups = [...new Set(ledger.accounts.filter((a) => isCategory(a.name) && a.name.split(':').length > 2)
    .map((a) => a.name.split(':')[1]))].sort();
  const [label, setLabel] = useState(account?.label ?? '');
  const [group, setGroup] = useState('');
  const [owner, setOwner] = useState(account?.owner ?? '');
  const [error, setError] = useState('');

  function save() {
    const name = label.trim();
    if (!name) return setError('Enter a name.');
    try {
      const ownerPatch = type === 'card' ? { owner: owner || undefined } : {};
      if (account) return onSave(updateAccount(ledger, account.name, { label: name, ...ownerPatch }));
      const component = toAccountComponent(name);
      const full = type === 'card'
        ? `Liabilities:CreditCard:${component}`
        : `Expenses:${group ? `${group}:` : ''}${component}`;
      const added = addAccount(ledger, full, name, todayISO());
      onSave(type === 'card' && owner ? updateAccount(added, full, ownerPatch) : added);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <Sheet title={account ? 'Edit' : type === 'card' ? 'New card' : 'New category'} onClose={onClose}>
      <div className="stack">
        <label className="field">
          <span>Name</span>
          <input className="input" autoFocus value={label} onChange={(e) => setLabel(e.target.value)}
            placeholder={type === 'card' ? 'Amex Gold' : 'Pet supplies'} />
        </label>
        {!account && type === 'category' && (
          <label className="field">
            <span>Group</span>
            <select className="input" value={group} onChange={(e) => setGroup(e.target.value)}>
              <option value="">None</option>
              {groups.map((g) => <option key={g} value={g}>{g.replace(/-/g, ' ')}</option>)}
            </select>
          </label>
        )}
        {type === 'card' && (
          <label className="field">
            <span>Belongs to</span>
            <select className="input" value={owner} onChange={(e) => setOwner(e.target.value)}>
              <option value="">Not set</option>
              {(ledger.people ?? []).map((p) => <option key={p} value={p}>{p}</option>)}
              <option value={SHARED}>Shared (family card)</option>
            </select>
            {!ledger.people?.length && <span className="tiny muted">Add people in Settings → People first.</span>}
          </label>
        )}
        {account && <p className="tiny muted">Beancount account: {account.name}</p>}
        {error && <p className="error">{error}</p>}
        <button className="btn primary block" onClick={save}>Save</button>
        {account && (
          <button className="btn block" onClick={() => onSave(updateAccount(ledger, account.name, { closed: !account.closed }))}>
            {account.closed ? 'Show in pickers again' : 'Hide from pickers'}
          </button>
        )}
        {account && (isAccountUsed(ledger, account.name) ? (
          <p className="tiny muted">This {type} has transactions{type === 'card' ? ' or a bank connection' : ''}, so it can be hidden but not removed.</p>
        ) : (
          <button className="btn danger block" onClick={async () => {
            if (await ask({ title: `Remove ${account.label}?`, message: 'It has no transactions, so nothing else changes.', confirmLabel: 'Remove', danger: true })) {
              onSave(deleteAccounts(ledger, [account.name]));
            }
          }}>Remove {type === 'card' ? 'card' : 'category'}</button>
        ))}
      </div>
    </Sheet>
  );
}

function PassphraseSheet({ session, onClose, toast }: { session: Session; onClose: () => void; toast: (m: string) => void }) {
  const [oldP, setOldP] = useState('');
  const [newP, setNewP] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const check = newP ? checkPassphrase(newP) : null;
  return (
    <Sheet title="Change passphrase" onClose={onClose}>
      <div className="stack">
        <label className="field"><span>Current passphrase</span>
          <input className="input" type="password" autoComplete="current-password" value={oldP} onChange={(e) => setOldP(e.target.value)} />
        </label>
        <label className="field"><span>New passphrase</span>
          <input className="input" type="password" autoComplete="new-password" value={newP} onChange={(e) => setNewP(e.target.value)} />
        </label>
        {(check || error) && <p className="error">{check ?? error}</p>}
        <button className="btn primary block" disabled={busy || !oldP || !newP || !!check} onClick={async () => {
          setBusy(true);
          try {
            await session.changePassphrase(oldP, newP);
            toast('Passphrase changed');
            onClose();
          } catch (e) {
            setError((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}>Change</button>
      </div>
    </Sheet>
  );
}

function RevealSheet({ session, onClose }: { session: Session; onClose: () => void }) {
  const [pass, setPass] = useState('');
  const [key, setKey] = useState('');
  const [error, setError] = useState('');
  return (
    <Sheet title="Household key" onClose={onClose}>
      <div className="stack">
        {key ? (
          <>
            <div className="recovery">{key}</div>
            <p className="small muted">Use this to set up the other phone. Keep it private.</p>
          </>
        ) : (
          <>
            <label className="field"><span>Enter your passphrase to show the key</span>
              <input className="input" type="password" autoComplete="current-password" value={pass} onChange={(e) => setPass(e.target.value)} />
            </label>
            {error && <p className="error">{error}</p>}
            <button className="btn primary block" disabled={!pass} onClick={async () => {
              try {
                setKey(await session.revealRecoveryKey(pass));
              } catch (e) {
                setError((e as Error).message);
              }
            }}>Show</button>
          </>
        )}
      </div>
    </Sheet>
  );
}

function SyncSheet({ sync, onClose, toast }: { sync: SyncControls; onClose: () => void; toast: (m: string) => void }) {
  const current = sync.device?.sync;
  const ask = useConfirm();
  const [repo, setRepo] = useState(current?.repo ?? '');
  const [token, setToken] = useState('');
  const [name, setName] = useState(current?.deviceName ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function connect() {
    setBusy(true);
    setError('');
    try {
      await sync.connect(repo, token || current?.token || '', name);
      toast('Sync connected');
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet title="Sync" onClose={onClose}>
      <div className="stack">
        <p className="small">
          Both phones save the ledger, encrypted with your household key, to a private GitHub repo. GitHub only ever
          sees scrambled data.
        </p>
        <ol className="steps">
          <li>On GitHub, create a <strong>private</strong> repo (for example <code>finance-data</code>).</li>
          <li>
            Create a token: GitHub → Settings → Developer settings → Fine-grained tokens → Generate. Under
            <em> Repository access</em> pick only that repo; under <em>Permissions → Contents</em> choose
            <strong> Read and write</strong>.
          </li>
          <li>Paste the repo name and token below. Each phone can use its own token.</li>
        </ol>
        <label className="field">
          <span>Data repo (owner/name)</span>
          <input className="input" autoCapitalize="off" autoCorrect="off" spellCheck={false} placeholder="yourname/finance-data"
            value={repo} onChange={(e) => setRepo(e.target.value)} />
        </label>
        <label className="field">
          <span>{current ? 'New token (leave empty to keep the current one)' : 'GitHub token'}</span>
          <input className="input" type="password" autoComplete="off" autoCapitalize="off" spellCheck={false}
            placeholder="github_pat_…" value={token} onChange={(e) => setToken(e.target.value)} />
        </label>
        <label className="field">
          <span>Name for this phone</span>
          <input className="input" placeholder="e.g. Alex’s iPhone" value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <p className="tiny muted">The token is stored encrypted on this phone only and is never synced.</p>
        {error && <p className="error">{error}</p>}
        <button className="btn primary block" disabled={busy || !repo.trim() || (!token.trim() && !current)} onClick={connect}>
          {busy ? 'Checking…' : current ? 'Save' : 'Connect'}
        </button>
        {current && (
          <button className="btn danger block" onClick={async () => {
            if (await ask({
              title: 'Turn off sync on this phone?',
              message: 'This phone keeps its data but stops syncing. The other phone and the data repo are not affected.',
              confirmLabel: 'Turn off', danger: true,
            })) {
              await sync.disconnect();
              toast('Sync turned off');
              onClose();
            }
          }}>Turn off sync on this phone</button>
        )}
      </div>
    </Sheet>
  );
}

/** Where a bank account goes, when that isn't simply the card of the same name. */
function feedNote(ledger: Ledger, a: ImportAccount): string {
  const name = a.account ?? a.copyOf;
  if (!name) return 'Not imported';
  if (!a.account) return 'Connected twice, this one is skipped';
  const card = ledger.accounts.find((x) => x.name === name);
  const label = card ? cardTitle(ledger, card) : name;
  const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  return plain(label) === plain(a.name) ? '' : `Goes into ${label}`;
}

function BankAccountSheet({ ledger, id, onSave, onClose }: {
  ledger: Ledger;
  id: string;
  onSave: (l: Ledger) => void;
  onClose: () => void;
}) {
  const ask = useConfirm();
  const acct = ledger.importAccounts?.[id];
  const [target, setTarget] = useState(acct?.account ?? '');
  if (!acct) return null;
  const options = ledger.accounts.filter((a) => (isCard(a.name) || a.name.startsWith('Assets:')) && !a.closed && !a.deleted);
  const counts = importedCount(ledger, id);

  async function save() {
    let next: Ledger = {
      ...ledger,
      importAccounts: { ...ledger.importAccounts, [id]: { ...acct!, account: target || null, copyOf: undefined, updatedAt: new Date().toISOString() } },
    };
    // You put a second bank account on the card yourself, so the app needn't ask about it.
    if (target && target !== acct!.account && liveFeeds(next, target).length > 1) next = keepTogether(next, target);
    if (!target && counts.unreviewed > 0 && await ask({
      title: 'Remove its imported transactions?',
      message: `${counts.unreviewed} transaction${counts.unreviewed === 1 ? '' : 's'} from this account are waiting for review. Remove them too? Ones you already approved stay.`,
      confirmLabel: `Remove ${counts.unreviewed}`, danger: true,
    })) {
      next = removeUnreviewedImports(next, id).ledger;
    }
    onSave(next);
  }

  return (
    <Sheet title="Bank account" onClose={onClose}>
      <div className="stack">
        <p><strong>{acct.name}</strong> <span className="muted">· {acct.org}</span></p>
        <p className="small muted">
          {counts.total ? `${counts.total} imported${counts.unreviewed ? `, ${counts.unreviewed} waiting for review` : ''}.` : 'Nothing imported from this account yet.'}
        </p>
        <label className="field">
          <span>Import its transactions into</span>
          <select className="input" value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value="">Don’t import this account</option>
            {options.map((a) => <option key={a.name} value={a.name}>{cardTitle(ledger, a)}{a.owner ? ` · ${a.owner}` : ''}</option>)}
          </select>
        </label>
        <p className="tiny muted">
          {acct.copyOf && !target
            ? 'This card is connected twice at SimpleFIN. This connection is skipped so nothing counts twice, and takes over if the other one stops.'
            : 'Checking and savings accounts are off by default, so paychecks and transfers don’t count as spending. Turning an account on picks up its transactions with the next import, about the last 45 days.'}
        </p>
        <button className="btn primary block" onClick={save}>Save</button>
      </div>
    </Sheet>
  );
}

function PersonSheet({ ledger, name, onSave, onClose }: {
  ledger: Ledger;
  name?: string;
  onSave: (l: Ledger) => void;
  onClose: () => void;
}) {
  const ask = useConfirm();
  const [value, setValue] = useState(name ?? '');
  const [error, setError] = useState('');
  const people = ledger.people ?? [];

  function save() {
    const v = value.trim();
    if (!v) return setError('Enter a name.');
    if (v === SHARED) return setError('“Shared” is reserved for family cards.');
    if (v !== name && people.includes(v)) return setError('That name is already in the list.');
    onSave(name ? renamePerson(ledger, name, v) : setPeople(ledger, [...people, v]));
  }

  return (
    <Sheet title={name ? 'Edit person' : 'Add a person'} onClose={onClose}>
      <div className="stack">
        <label className="field">
          <span>Name</span>
          <input className="input" autoFocus value={value} onChange={(e) => setValue(e.target.value)} placeholder="e.g. Rui" />
        </label>
        <p className="tiny muted">Then open Settings → Cards and choose whose each card is.</p>
        {error && <p className="error">{error}</p>}
        <button className="btn primary block" onClick={save}>Save</button>
        {name && (
          <button className="btn danger block" onClick={async () => {
            if (await ask({
              title: `Remove ${name}?`,
              message: 'Their cards stay, but won’t have an owner until you pick one.',
              confirmLabel: 'Remove', danger: true,
            })) onSave(removePerson(ledger, name));
          }}>Remove {name}</button>
        )}
      </div>
    </Sheet>
  );
}
