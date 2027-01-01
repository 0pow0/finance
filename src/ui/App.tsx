import { useCallback, useEffect, useRef, useState } from 'react';
import { monthOf, todayISO } from '../lib/dates';
import { deleteTransaction, markReplaced, upsertTransaction, type Ledger, type Transaction } from '../lib/ledger';
import { applyCategoryToSimilar, tidy } from '../lib/importer';
import { faceIdReady } from '../lib/passkey';
import { loadVault, requestPersistence, type Session } from '../lib/vault';
import { Activity } from './Activity';
import { FaceIdSheet } from './FaceId';
import { Home } from './Home';
import { Icon } from './looks';
import { Settings, type Page } from './Settings';
import { Setup } from './Setup';
import { TxnEditor } from './TxnEditor';
import { Unlock } from './Unlock';
import { describeStatus, useSync } from './useSync';

type Screen = 'loading' | 'setup' | 'locked' | 'open';
type Tab = 'home' | 'activity' | 'settings';

const KEY = { autoLock: 'autoLockMinutes', faceIdOffer: 'faceIdOffer' };

function remembered(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function remember(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // not persisted; fine
  }
}

export function App() {
  const [screen, setScreen] = useState<Screen>('loading');
  const [session, setSession] = useState<Session | null>(null);
  const [ledger, setLedger] = useState<Ledger | null>(null);
  const [tab, setTab] = useState<Tab>('home');
  const [page, setPage] = useState<Page | null>(null);
  const [month, setMonth] = useState(monthOf(todayISO()));
  const [editing, setEditing] = useState<Transaction | 'new' | null>(null);
  const [reviewOnly, setReviewOnly] = useState(false);
  const [person, setPerson] = useState<string | null>(null);
  const [later, setLater] = useState<string[]>([]);
  const [toastMsg, setToastMsg] = useState('');
  const [autoLock, setAutoLockState] = useState(() => Number(remembered(KEY.autoLock)) || 5);
  /** Whether the lock screen may ask for Face ID by itself: not when someone just locked the app in front of them. */
  const [askAtOnce, setAskAtOnce] = useState(true);
  /** The passphrase, from typing it until the offer to use Face ID is answered. */
  const [offer, setOffer] = useState<string | null>(null);
  const lastActive = useRef(Date.now());
  const away = useRef(false);
  const ledgerRef = useRef<Ledger | null>(null);
  ledgerRef.current = ledger;

  useEffect(() => {
    loadVault()
      .then((v) => setScreen(v ? 'locked' : 'setup'))
      .catch(() => setScreen('setup'));
  }, []);

  const toast = useCallback((msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(''), 3000);
  }, []);

  const lock = useCallback((cameBack = false) => {
    setSession(null);
    setLedger(null);
    setEditing(null);
    setOffer(null);
    setAskAtOnce(cameBack);
    setScreen('locked');
  }, []);

  // Auto-lock after inactivity, and when coming back to the app after being away too long.
  useEffect(() => {
    if (screen !== 'open') return;
    const bump = () => (lastActive.current = Date.now());
    const check = () => {
      if (Date.now() - lastActive.current > autoLock * 60_000) lock(away.current);
    };
    const onVisible = () => {
      away.current = true;
      if (document.visibilityState !== 'visible') return;
      check();
      away.current = false;
    };
    bump();
    window.addEventListener('pointerdown', bump);
    window.addEventListener('keydown', bump);
    document.addEventListener('visibilitychange', onVisible);
    const timer = setInterval(check, 15_000);
    return () => {
      window.removeEventListener('pointerdown', bump);
      window.removeEventListener('keydown', bump);
      document.removeEventListener('visibilitychange', onVisible);
      clearInterval(timer);
    };
  }, [screen, autoLock, lock]);

  function opened(s: Session, pass?: string) {
    if (pass && !s.hasPasskey && remembered(KEY.faceIdOffer) !== 'no') {
      void faceIdReady().then((ok) => ok && setOffer(pass));
    }
    setSession(s);
    setLedger(s.ledger);
    setTab('home');
    setLater([]);
    setScreen('open');
    requestPersistence();
  }

  const apply = useCallback(async (next: Ledger) => {
    if (!session) return;
    await session.save(next);
    ledgerRef.current = next;
    setLedger(next);
  }, [session]);

  // Put the latest category and card-name rules to work once per unlock.
  const tidiedFor = useRef<Session | null>(null);
  useEffect(() => {
    if (!session || !ledger || tidiedFor.current === session) return;
    tidiedFor.current = session;
    const next = tidy(ledger);
    if (next !== ledger) void apply(next).then(() => sync.requestSync());
  });

  const onImported = useCallback((n: number) => toast(`${n} new bank transaction${n === 1 ? '' : 's'} to review`), [toast]);
  const sync = useSync(session, ledgerRef, apply, onImported);

  async function commit(next: Ledger) {
    try {
      await apply(next);
      sync.requestSync();
    } catch (e) {
      toast(`Couldn’t save: ${(e as Error).message}`);
    }
  }

  function setAutoLock(m: number) {
    setAutoLockState(m);
    remember(KEY.autoLock, String(m));
  }

  if (screen === 'loading') return null;
  if (screen === 'setup') return <Setup onReady={opened} />;
  if (screen === 'locked' || !session || !ledger) {
    return <Unlock auto={askAtOnce} onReady={opened} onErased={() => setScreen('setup')} />;
  }

  const reviewCount = ledger.transactions.filter((t) => t.flag === '!').length;
  const daysSinceBackup = session.lastBackupAt
    ? (Date.now() - new Date(session.lastBackupAt).getTime()) / 86_400_000
    : Infinity;

  const broken = sync.status.state === 'error';
  const status = !sync.device?.sync ? <p className="sync-line">{ledger.title}</p> : (
    <button className={`sync-line ${broken ? 'bad' : ''}`} onClick={() => (broken ? setTab('settings') : void sync.syncNow())}>
      <span className={`status-dot ${sync.status.state}`} />{ledger.title} · {broken ? 'Sync problem' : describeStatus(sync.status)}
    </button>
  );

  return (
    <div className="app">
      {tab === 'home' && (
        <>
          {!sync.device?.sync && ledger.transactions.length > 0 && daysSinceBackup > 7 && (
            <button className="card notice small" onClick={() => setTab('settings')}>
              {session.lastBackupAt ? 'It’s been over a week since your last backup.' : 'You haven’t made a backup yet.'}{' '}
              Turn on sync (Settings → Sync) or download an encrypted backup weekly.
            </button>
          )}
          <Home ledger={ledger} status={status} month={month} setMonth={setMonth} onChange={commit} later={later} setLater={setLater} reviewCount={reviewCount}
            onReview={() => { setReviewOnly(true); setTab('activity'); }}
            person={person} setPerson={setPerson} onOpenSettings={() => { setPage(ledger.people?.length ? 'cards' : 'people'); setTab('settings'); }} onOpenTxn={setEditing} />
        </>
      )}
      {tab === 'activity' && (
        <Activity ledger={ledger} onOpen={setEditing} reviewOnly={reviewOnly} setReviewOnly={setReviewOnly}
          onChange={commit} toast={toast} />
      )}
      {tab === 'settings' && (
        <Settings page={page} setPage={setPage} session={session} ledger={ledger} onChange={commit} onReplace={(l) => commit(markReplaced(l))} onLock={() => lock()}
          sync={sync}
          onErased={() => { setSession(null); setLedger(null); setScreen('setup'); }}
          autoLock={autoLock} setAutoLock={setAutoLock} toast={toast} />
      )}

      {editing && (
        <TxnEditor ledger={ledger} txn={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onSave={async (t) => {
            const category = (x: Transaction) => x.postings.find((p) => p.account.startsWith('Expenses:'))?.account;
            const changedCategory = editing !== 'new' && category(editing) !== category(t);
            const similar = changedCategory ? applyCategoryToSimilar(upsertTransaction(ledger, t), t) : null;
            await commit(similar ? similar.ledger : upsertTransaction(ledger, t));
            setEditing(null);
            toast(similar?.changed
              ? `Updated, plus ${similar.changed} other ${t.payee} purchase${similar.changed === 1 ? '' : 's'}`
              : editing === 'new' ? 'Saved' : 'Updated');
          }}
          onDelete={async (id) => {
            await commit(deleteTransaction(ledger, id));
            setEditing(null);
            toast('Deleted');
          }} />
      )}

      {offer && (
        <FaceIdSheet session={session} known={offer} onClose={() => setOffer(null)}
          onNever={() => { remember(KEY.faceIdOffer, 'no'); setOffer(null); }}
          onDone={() => { setOffer(null); toast('Face ID is on'); }} />
      )}

      {toastMsg && <div className="toast" role="status">{toastMsg}</div>}

      <nav className="tabbar">
        <div className="tabbar-inner">
          <div className="tabs">
            <button className={tab === 'home' ? 'on' : ''} onClick={() => setTab('home')}><Icon name="home" />Home</button>
            <button className={tab === 'activity' ? 'on' : ''} onClick={() => { setReviewOnly(false); setTab('activity'); }}>
              <Icon name="list" />Activity
            </button>
            <button className={tab === 'settings' ? 'on' : ''} onClick={() => setTab('settings')}><Icon name="gear" />Settings</button>
          </div>
          <button className="add" aria-label="Add spending" onClick={() => setEditing('new')}><Icon name="plus" /></button>
        </div>
      </nav>
    </div>
  );
}
