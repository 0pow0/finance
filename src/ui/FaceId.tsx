// Turning on Face ID: from Settings, or offered right after the passphrase was typed.

import { useState } from 'react';
import { createPasskey, describePasskeyError, passkeySecret, PasskeyUnsupportedError, type PasskeyVia } from '../lib/passkey';
import type { Session } from '../lib/vault';
import { Sheet } from './common';
import { Icon } from './looks';

export function FaceIdSheet({ session, known, onClose, onNever, onDone }: {
  session: Session;
  /** The passphrase, if it was typed a moment ago. Then this is an offer, with "Not now". */
  known?: string;
  onClose: () => void;
  onNever?: () => void;
  onDone: () => void;
}) {
  const [pass, setPass] = useState(known ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // iPhones give a passkey's secret when it is used, not when it is made, so they may need a second tap.
  const [created, setCreated] = useState<{ credentialId: string; salt: string; via: PasskeyVia } | null>(null);

  async function turnOn() {
    setBusy(true);
    setError('');
    let made = created;
    try {
      if (!made) {
        await session.verifyPassphrase(pass);
        const { secret, ...passkey } = await createPasskey('Household Ledger');
        if (secret) {
          await session.enablePasskey(pass, { ...passkey, secret });
          return onDone();
        }
        setCreated(passkey);
        made = passkey;
      }
      await session.enablePasskey(pass, { ...made, secret: await passkeySecret(made.credentialId, made.salt, made.via) });
      onDone();
    } catch (e) {
      if (e instanceof PasskeyUnsupportedError) setCreated(null); // the next try makes a new one
      // Right after the passkey was made, the phone may want a tap first. That's no error: the button asks for it.
      if (!(made && !created && (e as Error).name === 'NotAllowedError')) setError(describePasskeyError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet title="Face ID" onClose={onClose} plain={!!known}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void turnOn(); }}>
        <div className="hero">
          <span className="hero-icon"><Icon name="faceid" /></span>
          <h2>{created ? 'One more look' : 'Unlock with Face ID'}</h2>
          <p className="small muted">
            {created
              ? 'The passkey is saved. Confirm with Face ID once to finish.'
              : 'The app asks for Face ID as soon as you open it. Your passphrase keeps working too.'}
          </p>
        </div>
        {!known && !created && (
          <label className="field">
            <span>Your passphrase</span>
            <input className="input" type="password" autoComplete="current-password" value={pass} onChange={(e) => setPass(e.target.value)} />
          </label>
        )}
        {error && <p className="error">{error}</p>}
        <button className="btn primary block" disabled={busy || !pass}>
          {busy ? 'Waiting for Face ID…' : created ? 'Confirm with Face ID' : 'Turn on Face ID'}
        </button>
        {known && <button type="button" className="btn link block" onClick={onNever}>Not now</button>}
        {!created && (
          <p className="tiny muted center">It saves a passkey, in Apple Passwords or a password manager like Bitwarden.</p>
        )}
      </form>
    </Sheet>
  );
}
