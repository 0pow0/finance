import { afterEach, describe, expect, it, vi } from 'vitest';
import { toB64 } from './crypto';
import { createPasskey, passkeySecret, PasskeyUnsupportedError } from './passkey';

/** A made-up phone that keeps its passkeys in Apple Passwords, or in a password manager without "prf". */
function phone({ prf = false, early = false, handle = true, checked = true } = {}) {
  const userIds = new Map<string, Uint8Array>();
  const asked: { create: PublicKeyCredentialCreationOptions[]; get: PublicKeyCredentialRequestOptions[] } = { create: [], get: [] };
  const secretOf = (id: string) => new Uint8Array(32).fill([...userIds.keys()].indexOf(id) + 1).buffer;
  vi.stubGlobal('window', { PublicKeyCredential: {} });
  vi.stubGlobal('navigator', { credentials: {
    create: async ({ publicKey: o }: { publicKey: PublicKeyCredentialCreationOptions }) => {
      asked.create.push(o);
      const rawId = crypto.getRandomValues(new Uint8Array(16));
      userIds.set(toB64(rawId), new Uint8Array(o.user.id as Uint8Array<ArrayBuffer>));
      const results = early ? { first: secretOf(toB64(rawId)) } : undefined;
      return { rawId: rawId.buffer, getClientExtensionResults: () => (prf ? { prf: { enabled: true, results } } : {}) };
    },
    get: async ({ publicKey: o }: { publicKey: PublicKeyCredentialRequestOptions }) => {
      asked.get.push(o);
      const id = toB64(o.allowCredentials![0].id as Uint8Array<ArrayBuffer>);
      const authenticatorData = new Uint8Array(37);
      authenticatorData[32] = checked ? 0x05 : 0x01;
      return {
        response: { authenticatorData: authenticatorData.buffer, userHandle: handle ? userIds.get(id)!.slice().buffer : null },
        getClientExtensionResults: () => (prf ? { prf: { results: { first: secretOf(id) } } } : {}),
      };
    },
  } });
  return { asked, userIds };
}

describe('passkeys', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('takes the secret made for this, where the passkey has one (Apple Passwords)', async () => {
    phone({ prf: true });
    const made = await createPasskey('Test');
    expect(made).toMatchObject({ via: 'prf', secret: undefined });
    const secret = await passkeySecret(made.credentialId, made.salt, made.via);
    expect(secret).toEqual(new Uint8Array(32).fill(1));

    phone({ prf: true, early: true });
    expect(await createPasskey('Test')).toMatchObject({ via: 'prf', secret });
  });

  it('works with a password manager that has no secret to give (Bitwarden)', async () => {
    const { asked, userIds } = phone();
    const made = await createPasskey('Test');
    expect(made).toMatchObject({ via: 'handle', secret: undefined });
    const secret = await passkeySecret(made.credentialId, made.salt, made.via);
    expect(secret).toHaveLength(32);
    expect(secret).toEqual(userIds.get(made.credentialId));
    expect(await passkeySecret(made.credentialId, made.salt, made.via)).toEqual(secret);

    // Every passkey has its own, and what stays on the phone doesn't tell it.
    const other = await createPasskey('Test');
    expect(await passkeySecret(other.credentialId, other.salt, other.via)).not.toEqual(secret);
    expect(JSON.stringify(made)).not.toContain(toB64(secret));
    expect(asked.create.every((o) => o.authenticatorSelection?.userVerification === 'required')).toBe(true);
    expect(asked.get.every((o) => o.userVerification === 'required')).toBe(true);
  });

  it('keeps to the way it was set up, whatever the password manager learns later', async () => {
    const { userIds } = phone();
    const made = await createPasskey('Test');
    const later = phone({ prf: true });
    later.userIds.set(made.credentialId, userIds.get(made.credentialId)!);
    expect(await passkeySecret(made.credentialId, made.salt, made.via)).toEqual(userIds.get(made.credentialId));
  });

  it('says so when a passkey gives nothing', async () => {
    phone({ handle: false });
    const made = await createPasskey('Test');
    await expect(passkeySecret(made.credentialId, made.salt, made.via)).rejects.toThrow(PasskeyUnsupportedError);
    await expect(passkeySecret(made.credentialId, made.salt, 'prf')).rejects.toThrow(/save the passkey to Apple Passwords/);
  });

  it('takes nothing from a password manager that asked nobody', async () => {
    phone({ checked: false });
    const made = await createPasskey('Test');
    await expect(passkeySecret(made.credentialId, made.salt, made.via)).rejects.toThrow(/didn’t check that it’s you/);
  });

  it('says so on a phone without passkeys', async () => {
    vi.stubGlobal('window', {});
    await expect(createPasskey('Test')).rejects.toThrow(/Update iOS/);
  });
});
