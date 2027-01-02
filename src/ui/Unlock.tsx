import { useCallback, useEffect, useRef, useState } from 'react';
import { describePasskeyError, passkeySecret, PasskeyUnsupportedError } from '../lib/passkey';
import { checkPassphrase, eraseVault, loadVault, resetPassphrase, unlockVault, unlockWithPasskey, type Session } from '../lib/vault';
import { Icon } from './looks';
import { useConfirm } from './confirm';

/** After Face ID's window closed, how long (ms) the app counts as still being in front. */
const SETTLE = 1000;

export function Unlock({ auto, onReady, onErased }: {
  /** Ask for Face ID right away, without a tap. Coming back to the app later always does. */
  auto: boolean;
  /** `pass` is the passphrase, if it was typed. */
  onReady: (s: Session, pass?: string) => void;
  onErased: () => void;
}) {
  const ask = useConfirm();
  const [mode, setMode] = useState<'start' | 'pass' | 'forgot'>('start');
  const [pass, setPass] = useState('');
  const [recovery, setRecovery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [hasFaceId, setHasFaceId] = useState<boolean>(); // undefined until the vault is read
  useEffect(() => {
    loadVault().then((v) => setHasFaceId(!!v?.passkey)).catch(() => setHasFaceId(false));
  }, []);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(describePasskeyError(e));
    } finally {
      setBusy(false);
    }
  }

  const go = (to: typeof mode) => {
    setMode(to);
    setPass('');
    setError('');
  };

  const running = useRef(false);
  const endedAt = useRef(0);
  const ready = useRef(onReady);
  ready.current = onReady;
  const faceId = useCallback(async (byItself: boolean) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError('');
    try {
      ready.current(await unlockWithPasskey(passkeySecret));
    } catch (e) {
      if (e instanceof PasskeyUnsupportedError) setHasFaceId(false); // after the passphrase, the app offers a new one
      // Nobody tapped anything, so closing Face ID's window is no error: the button is right there.
      if (!byItself || !['NotAllowedError', 'AbortError'].includes((e as Error).name)) setError(describePasskeyError(e));
    } finally {
      running.current = false;
      endedAt.current = Date.now();
      setBusy(false);
    }
  }, []);

  // Once each time the app comes to the front. A window that was closed never comes back by itself.
  const asked = useRef(!auto);
  useEffect(() => {
    if (!hasFaceId || mode !== 'start') return;
    let timer = 0;
    const askSoon = (tries: number) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (asked.current || document.visibilityState !== 'visible') return;
        if (!document.hasFocus() && tries > 0) return askSoon(tries - 1); // still coming to the front
        asked.current = true;
        void faceId(true);
      }, 100);
    };
    const onVisibility = () => {
      if (running.current || Date.now() - endedAt.current < SETTLE) return;
      if (document.visibilityState === 'hidden') asked.current = false;
      else askSoon(10);
    };
    document.addEventListener('visibilitychange', onVisibility);
    askSoon(10);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [hasFaceId, mode, faceId]);

  if (mode === 'forgot') {
    const passError = pass ? checkPassphrase(pass) : null;
    return (
      <div className="center-screen">
        <h1>Reset passphrase</h1>
        <p className="muted small">Enter your household key, then choose a new passphrase for this phone.</p>
        <label className="field">
          <span>Household key</span>
          <textarea className="input" rows={3} autoCapitalize="characters" autoCorrect="off" spellCheck={false}
            value={recovery} onChange={(e) => setRecovery(e.target.value)} />
        </label>
        <label className="field">
          <span>New passphrase</span>
          <input className="input" type="password" autoComplete="new-password" value={pass} onChange={(e) => setPass(e.target.value)} />
        </label>
        {passError && <p className="error">{passError}</p>}
        {error && <p className="error">{error}</p>}
        <button className="btn primary block" disabled={busy || !recovery || !pass || !!passError}
          onClick={() => run(async () => onReady(await resetPassphrase(recovery, pass), pass))}>
          {busy ? 'Unlocking…' : 'Reset and unlock'}
        </button>
        <button className="btn link" onClick={() => go('pass')}>Back</button>
        <hr />
        <button className="btn danger block" onClick={async () => {
          if (await ask({
            title: 'Erase this phone’s ledger?',
            message: 'This permanently deletes the ledger stored on this phone. Without a backup, it cannot be recovered.',
            confirmLabel: 'Erase', danger: true, typeToConfirm: 'DELETE',
          })) {
            await eraseVault();
            onErased();
          }
        }}>Erase this phone’s ledger</button>
      </div>
    );
  }

  const withFace = hasFaceId && mode === 'start';
  return (
    <div className="center-screen lock">
      <div className="lock-top">
        <img className="logo" src="./icon-192.png" alt="" />
        <h1>Household Ledger</h1>
      </div>
      {withFace && (
        <div className="lock-face">
          <button className="face-btn" disabled={busy} onClick={() => void faceId(false)}>
            <span className="face-icon"><Icon name="faceid" /></span>
            {busy ? 'Waiting for Face ID…' : 'Unlock with Face ID'}
          </button>
          {error && <p className="error center">{error}</p>}
          <button className="btn link" onClick={() => go('pass')}>Use passphrase</button>
        </div>
      )}
      {hasFaceId !== undefined && !withFace && (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); void run(async () => onReady(await unlockVault(pass), pass)); }}>
          <input className="input" type="password" aria-label="Passphrase" placeholder="Passphrase" autoComplete="current-password"
            autoFocus value={pass} onChange={(e) => setPass(e.target.value)} />
          {error && <p className="error">{error}</p>}
          <button className="btn primary block" disabled={!pass || busy}>{busy ? 'Unlocking…' : 'Unlock'}</button>
          <div className="lock-links">
            {hasFaceId && <button type="button" className="btn link" onClick={() => { asked.current = true; go('start'); void faceId(false); }}>Use Face ID</button>}
            <button type="button" className="btn link" onClick={() => go('forgot')}>Forgot passphrase?</button>
          </div>
        </form>
      )}
    </div>
  );
}
