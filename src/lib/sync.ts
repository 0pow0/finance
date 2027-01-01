// One sync round with the private data repo:
//   1. read the synced ledger and merge it with this phone's copy,
//   2. fold in any new bank imports waiting in inbox/,
//   3. check every card against the bank, and put right what is certain,
//   4. save the merged ledger back (retrying if the other phone saved at the same moment),
//   5. publish the import public key for the daily job,
//   6. hand the result to the app, then clear processed imports.

import { generateImportKey, openImport, type SealedImport } from './ecies';
import { ConflictError, type RepoClient, type RepoFile } from './github';
import { applyImport, assertPayload } from './importer';
import type { Ledger } from './ledger';
import { canonical, mergeLedgers } from './merge';
import { settleBooks } from './settle';

export const LEDGER_PATH = 'ledger.enc.json';
export const INBOX_DIR = 'inbox';
export const PUBLIC_KEY_PATH = 'config/import-public-key.json';
/** Imports read at once. One at a time, a few weeks' backlog outlasts the time the app stays open. */
const READ_BATCH = 8;

export interface SyncDeps {
  client: RepoClient;
  /** Encrypt the ledger with the household key (file contents). */
  seal: (l: Ledger) => Promise<string>;
  /** Decrypt the synced file; throws if it belongs to a different household key. */
  open: (text: string) => Promise<Ledger>;
  device: string;
  /** Called once the merged ledger is saved, before the slow inbox cleanup, so an interrupted cleanup loses nothing. */
  onSaved?: (r: SyncResult) => Promise<void>;
}

export interface SyncResult {
  ledger: Ledger;
  imported: number;
  pushed: boolean;
}

export async function syncLedger(local: Ledger, deps: SyncDeps): Promise<SyncResult> {
  const { client } = deps;
  for (let attempt = 0; ; attempt++) {
    const remoteFile = await client.getFile(LEDGER_PATH);
    const remote = remoteFile ? await deps.open(remoteFile.text) : null;
    let merged = remote ? mergeLedgers(local, remote) : mergeLedgers(local, local);

    if (!merged.importKeys?.length) merged = { ...merged, importKeys: [await generateImportKey()] };

    // What's already here has to be right before new purchases and balances are added to it.
    merged = settleBooks(merged);

    // Bank imports waiting for us.
    const inbox = await client.listDir(INBOX_DIR);
    const processed: typeof inbox = [];
    let imported = 0;
    inbox.sort((a, b) => a.name.localeCompare(b.name));
    const files: (RepoFile | null)[] = [];
    for (let i = 0; i < inbox.length; i += READ_BATCH) {
      files.push(...(await Promise.all(inbox.slice(i, i + READ_BATCH).map((e) => client.getFile(e.path)))));
    }
    for (const [i, entry] of inbox.entries()) {
      const file = files[i];
      if (!file) continue;
      try {
        const payload = await openImport(JSON.parse(file.text) as SealedImport, merged.importKeys ?? []);
        assertPayload(payload);
        const res = applyImport(merged, payload);
        merged = res.ledger;
        imported += res.added;
        processed.push({ ...entry, sha: file.sha });
      } catch (e) {
        console.warn(`Skipping import ${entry.name}:`, (e as Error).message);
        continue;
      }
      // After each one, as if the app had been open all the time: it has to know when a card last matched.
      merged = settleBooks(merged);
    }

    let pushed = false;
    if (!remote || canonical(merged) !== canonical(remote)) {
      try {
        await client.putFile(LEDGER_PATH, await deps.seal(merged), remoteFile?.sha, `Sync from ${deps.device}`);
        pushed = true;
      } catch (e) {
        if (e instanceof ConflictError && attempt < 4) continue; // the other phone saved first; merge again
        throw e;
      }
    }

    // Publish the import public key (oldest key wins, so both phones agree).
    const current = merged.importKeys![0];
    const keyFile = await client.getFile(PUBLIC_KEY_PATH);
    const wanted = JSON.stringify({ kid: current.kid, publicJwk: current.publicJwk }, null, 2) + '\n';
    if (!keyFile || keyFile.text !== wanted) {
      try {
        await client.putFile(PUBLIC_KEY_PATH, wanted, keyFile?.sha, 'Update import public key');
      } catch (e) {
        if (!(e instanceof ConflictError)) throw e;
      }
    }

    const result: SyncResult = { ledger: merged, imported, pushed };
    await deps.onSaved?.(result);

    // Imports are now safely inside the synced ledger. Any left over are skipped as duplicates and cleared next time.
    try {
      for (const entry of processed) await client.deleteFile(entry.path, entry.sha, 'Imported');
    } catch (e) {
      console.warn('Inbox cleanup stopped:', (e as Error).message);
    }

    return result;
  }
}
