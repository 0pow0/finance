// Daily bank import, run by GitHub Actions in the private data repo.
//
// Fetches recent Chase/Amex transactions from SimpleFIN Bridge and saves them to inbox/ encrypted
// with the household's import PUBLIC key (config/import-public-key.json, written by the app).
// This job can encrypt but never decrypt; the phones decrypt and merge them on their next sync.
//
// Secrets: SIMPLEFIN_SETUP_TOKEN (one-time setup token from SimpleFIN Bridge).
// The setup token is exchanged for an access URL once; the access URL is stored encrypted in
// config/simplefin-access.enc.json, keyed by the setup-token secret.
//
// Never prints tokens, URLs, or transaction details: only counts.

import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { decryptWithSecret, encryptWithSecret, sealImport } from './ecies.mjs';

const DATA = process.env.DATA_DIR || '.';
const PUBLIC_KEY = join(DATA, 'config/import-public-key.json');
const ACCESS = join(DATA, 'config/simplefin-access.enc.json');
// Always this far back, so a card that was just added, or a bank connected again after weeks, arrives complete.
// The phone widget reads the same days.
const DAYS = 45;
// On the first run of a month also the days before that: what a bank listed late, took back or changed, and the
// older purchases of a new card. SimpleFIN gives up to 90 days per request.
const MORE = 88;
const LAST_FULL = join(DATA, 'config/last-full-fetch.json');
const ALLOW_HTTP = process.env.ALLOW_INSECURE_HTTP === '1'; // tests only

function stop(message, code = 1) {
  console.log(message);
  process.exit(code);
}

function checkUrl(u) {
  const url = new URL(u);
  if (url.protocol !== 'https:' && !(ALLOW_HTTP && url.protocol === 'http:')) throw new Error('SimpleFIN URL must use https');
  return url;
}

async function claim(setupToken) {
  let claimUrl;
  try {
    claimUrl = checkUrl(Buffer.from(setupToken, 'base64').toString('utf8').trim());
  } catch {
    stop('SIMPLEFIN_SETUP_TOKEN does not look like a SimpleFIN setup token. Copy it again from SimpleFIN Bridge.');
  }
  const res = await fetch(claimUrl, { method: 'POST', headers: { 'Content-Length': '0' } });
  if (res.status === 403) {
    stop('This SimpleFIN setup token was already used or has expired. Create a new one in SimpleFIN Bridge, update the SIMPLEFIN_SETUP_TOKEN secret, and run again.');
  }
  if (!res.ok) stop(`SimpleFIN setup failed (HTTP ${res.status}).`);
  const accessUrl = (await res.text()).trim();
  checkUrl(accessUrl);
  return accessUrl;
}

async function accessUrl(setupToken) {
  if (existsSync(ACCESS)) {
    try {
      return await decryptWithSecret(setupToken, await readFile(ACCESS, 'utf8'));
    } catch {
      console.log('Stored SimpleFIN access could not be unlocked with the current secret; treating the secret as a new setup token.');
    }
  }
  const url = await claim(setupToken);
  await mkdir(join(DATA, 'config'), { recursive: true });
  await writeFile(ACCESS, (await encryptWithSecret(setupToken, url)) + '\n');
  console.log('Connected to SimpleFIN.');
  return url;
}

async function fetchAccounts(access, full) {
  const url = checkUrl(access);
  const auth = Buffer.from(`${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`).toString('base64');
  const base = `${url.protocol}//${url.host}${url.pathname.replace(/\/$/, '')}`;
  const start = Math.floor(Date.now() / 1000) - DAYS * 86400;
  const ask = (query) => fetch(`${base}/accounts?${query}`, { headers: { Authorization: `Basic ${auth}` } });
  const res = await ask(`start-date=${start}&pending=1`);
  if (res.status === 402) stop('SimpleFIN Bridge says payment is required. Check your SimpleFIN subscription.');
  if (res.status === 403) {
    stop('SimpleFIN access was revoked. Create a new setup token in SimpleFIN Bridge, update the SIMPLEFIN_SETUP_TOKEN secret, and delete config/simplefin-access.enc.json.');
  }
  if (!res.ok) stop(`SimpleFIN request failed (HTTP ${res.status}).`);
  const data = await res.json();
  if (!full) return { data };
  const before = await ask(`start-date=${start - MORE * 86400}&end-date=${start + 86400}`).catch(() => null);
  if (!before?.ok) {
    console.log('Older transactions could not be fetched. The next run tries again.');
    return { data };
  }
  const older = new Map(((await before.json()).accounts ?? []).map((a) => [a.id, a.transactions ?? []]));
  for (const a of data.accounts ?? []) {
    const listed = new Set((a.transactions ?? []).map((t) => t.id));
    a.transactions = [...(older.get(a.id) ?? []).filter((t) => !t.pending && !listed.has(t.id)), ...(a.transactions ?? [])];
  }
  return { data, complete: true };
}

async function main() {
  const setupToken = (process.env.SIMPLEFIN_SETUP_TOKEN || '').trim();
  if (!setupToken) stop('Add the SIMPLEFIN_SETUP_TOKEN secret to this repo (Settings → Secrets and variables → Actions).');
  if (!existsSync(PUBLIC_KEY)) {
    stop('No import key yet. Open the app and connect sync (Settings → Sync) so it can publish its key, then run again.', 0);
  }
  const { kid, publicJwk } = JSON.parse(await readFile(PUBLIC_KEY, 'utf8'));

  const lastFull = existsSync(LAST_FULL) ? JSON.parse(await readFile(LAST_FULL, 'utf8')).at : '';
  const { data, complete } = await fetchAccounts(await accessUrl(setupToken), lastFull.slice(0, 7) !== new Date().toISOString().slice(0, 7));

  const messages = [...(data.errors ?? []), ...(data.errlist ?? []).map((e) => e.msg ?? String(e))];
  for (const m of messages) console.log(`SimpleFIN notice: ${m}`);

  const accounts = [];
  const transactions = [];
  for (const a of data.accounts ?? []) {
    let pendingCents = 0;
    for (const t of a.transactions ?? []) if (t.pending) pendingCents += Math.round(Number(t.amount) * 100) || 0;
    accounts.push({
      id: String(a.id),
      name: String(a.name ?? ''),
      org: String(a.org?.name ?? a.org?.domain ?? ''),
      currency: String(a.currency ?? 'USD'),
      // What the bank reports, for the balance check in the app.
      ...(a.balance !== undefined ? { balance: String(a.balance), balanceDate: Number(a['balance-date'] ?? 0) || null } : {}),
      pending: (pendingCents / 100).toFixed(2),
    });
    for (const t of a.transactions ?? []) {
      // Pending charges are sent too, flagged, so the app can show them; they're not booked until posted.
      transactions.push({
        ...(t.pending ? { pending: true } : {}),
        id: String(t.id),
        account: String(a.id),
        posted: Number(t.posted),
        transactedAt: t.transacted_at ? Number(t.transacted_at) : null,
        amount: String(t.amount),
        description: String(t.description ?? ''),
        payee: t.payee ? String(t.payee) : undefined,
      });
    }
  }
  const pendingTotal = transactions.filter((t) => t.pending).length;
  console.log(`Fetched ${transactions.length - pendingTotal} posted and ${pendingTotal} pending transactions from ${accounts.length} accounts.`);

  // How fresh each bank's data is (dates and counts only; no amounts or merchants).
  const day = (unix) => (unix ? new Date(unix * 1000).toISOString().slice(0, 10) : 'unknown');
  const when = (unix) => (unix ? new Date(unix * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : 'unknown');
  for (const [i, a] of (data.accounts ?? []).entries()) {
    const txns = a.transactions ?? [];
    const posted = txns.filter((t) => !t.pending).map((t) => Number(t.posted) || 0);
    const pendingCount = txns.filter((t) => t.pending).length;
    const pendingDates = txns.filter((t) => t.pending).map((t) => Number(t.transacted_at || t.posted) || 0).filter(Boolean);
    const ageDays = a['balance-date'] ? Math.floor((Date.now() / 1000 - Number(a['balance-date'])) / 86400) : null;
    if (ageDays !== null && ageDays >= 2) {
      console.log(`::warning::Account ${i + 1} (${a.org?.name ?? 'bank'}): SimpleFIN data is ${ageDays} days old. Reconnect this bank in SimpleFIN Bridge.`);
    }
    console.log(
      `Account ${i + 1} (${a.org?.name ?? a.org?.domain ?? 'bank'}): bank data from ${when(Number(a['balance-date']))}` +
      `${ageDays !== null ? ` (${ageDays} day${ageDays === 1 ? '' : 's'} old)` : ''}, ` +
      `newest posted ${posted.length ? day(Math.max(...posted)) : 'none'}, ${pendingCount} pending` +
      `${pendingDates.length ? ` (newest ${day(Math.max(...pendingDates))})` : ''}`,
    );
  }
  if (!accounts.length) return; // still send balances on days without new transactions

  const fetchedAt = new Date().toISOString();
  const sealed = await sealImport(publicJwk, kid, { v: 1, fetchedAt, accounts, transactions });
  await mkdir(join(DATA, 'inbox'), { recursive: true });
  const name = `${fetchedAt.replace(/[:.]/g, '-')}.json`;
  await writeFile(join(DATA, 'inbox', name), JSON.stringify(sealed) + '\n');
  if (complete) await writeFile(LAST_FULL, JSON.stringify({ at: fetchedAt }) + '\n');
  console.log(`Saved encrypted import inbox/${name}. Phones will pick it up on their next sync.`);
}

main().catch((e) => stop(`Import failed: ${e?.message ?? e}`));
