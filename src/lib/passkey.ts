// Face ID / Touch ID unlock using a passkey.
// The passkey gives us a secret only after the person passes Face ID; that secret is turned into a
// key that unlocks the household key on this phone. Nothing about the passkey is synced by us.
//
// The secret comes in one of two ways:
// - "prf": the WebAuthn extension made for this (Apple Passwords, iOS 18+).
// - "handle": the user ID inside the passkey, for password managers without "prf" (Bitwarden). It is random
//   and we never store it, so only the passkey has it. That makes it as safe as the password manager, which
//   still can't open the ledger by itself: the wrapped household key is only on this phone.

import { fromB64, toB64 } from './crypto';

export type PasskeyVia = 'prf' | 'handle';

const random = (n: number) => crypto.getRandomValues(new Uint8Array(n));
const HANDLE_BYTES = 32;
/** Long enough to unlock a password manager first. */
const TIMEOUT = 300_000;

/** This passkey can't unlock the app. Only a new one helps. */
export class PasskeyUnsupportedError extends Error {}

const noPasskeys = () =>
  new Error('This phone can’t use Face ID for the app yet. Update iOS, and open the app from its Home Screen icon.');
const noSecret = () =>
  new PasskeyUnsupportedError('This passkey doesn’t unlock the app. Set up Face ID again, and save the passkey to Apple Passwords this time.');

/** A readable message for errors from the Face ID / passkey prompts. */
export function describePasskeyError(e: unknown): string {
  const err = e as Error;
  if (err?.name === 'NotAllowedError') return 'Face ID was cancelled or timed out. Tap the button to try again.';
  if (err?.name === 'InvalidStateError') return 'A passkey for this app already exists on this phone. Try again.';
  if (err?.name === 'SecurityError') return 'Face ID only works on the app’s real address (0pow0.github.io).';
  return err?.message ?? String(e);
}

export function passkeysAvailable(): boolean {
  return typeof window !== 'undefined' && !!window.PublicKeyCredential && !!navigator.credentials;
}

/** Whether this phone has Face ID or Touch ID set up, so that it's worth offering. */
export async function faceIdReady(): Promise<boolean> {
  if (!passkeysAvailable()) return false;
  try {
    return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
  } catch {
    return false;
  }
}

type PrfResults = { enabled?: boolean; results?: { first?: ArrayBuffer | Uint8Array } };
const prfOf = (cred: PublicKeyCredential) =>
  (cred.getClientExtensionResults() as { prf?: PrfResults }).prf;

function bytes(x: ArrayBuffer | Uint8Array): Uint8Array<ArrayBuffer> {
  return new Uint8Array(x instanceof Uint8Array ? x.slice().buffer : x);
}

/**
 * Create a passkey on this phone (asks for Face ID). Returns its id and salt and how it gives its secret, plus
 * the secret if it's known by now. With "prf", iPhones usually tell it only when the passkey is used: then call
 * passkeySecret() from a second tap.
 */
export async function createPasskey(displayName: string): Promise<{
  credentialId: string; salt: string; via: PasskeyVia; secret?: Uint8Array<ArrayBuffer>;
}> {
  if (!passkeysAvailable()) throw noPasskeys();
  const salt = random(32);
  const handle = random(HANDLE_BYTES);
  const cred = (await navigator.credentials.create({
    publicKey: {
      rp: { name: 'Household Ledger' },
      user: { id: handle, name: 'household-ledger', displayName },
      challenge: random(32),
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { residentKey: 'required', userVerification: 'required', authenticatorAttachment: 'platform' },
      timeout: TIMEOUT,
      extensions: { prf: { eval: { first: salt } } } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null;
  if (!cred) throw noSecret();
  const prf = prfOf(cred);
  const first = prf?.results?.first;
  return {
    credentialId: toB64(new Uint8Array(cred.rawId)),
    salt: toB64(salt),
    ...(first || prf?.enabled ? { via: 'prf', secret: first && bytes(first) } : { via: 'handle', secret: handle }),
  };
}

/** Use the passkey (asks for Face ID) and return its secret. */
export async function passkeySecret(credentialId: string, salt: string, via: PasskeyVia): Promise<Uint8Array<ArrayBuffer>> {
  if (!passkeysAvailable()) throw noPasskeys();
  const cred = (await navigator.credentials.get({
    publicKey: {
      challenge: random(32),
      allowCredentials: [{ type: 'public-key', id: fromB64(credentialId) }],
      userVerification: 'required',
      timeout: TIMEOUT,
      ...(via === 'prf' && { extensions: { prf: { eval: { first: fromB64(salt) } } } as AuthenticationExtensionsClientInputs }),
    },
  })) as PublicKeyCredential | null;
  if (!cred) throw noSecret();
  if (via === 'prf') {
    const first = prfOf(cred)?.results?.first;
    if (!first) throw noSecret();
    return bytes(first);
  }
  const { authenticatorData, userHandle } = cred.response as AuthenticatorAssertionResponse;
  if (userHandle?.byteLength !== HANDLE_BYTES) throw noSecret();
  // Unlike "prf", nothing ties the user ID to Face ID, so make sure that somebody was checked.
  const checked = new Uint8Array(authenticatorData)[32] & 0x04;
  if (!checked) throw new Error('Your password manager didn’t check that it’s you. Turn on Face ID in its settings, then try again.');
  return bytes(userHandle);
}
