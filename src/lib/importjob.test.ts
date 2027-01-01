// Runs the real daily-import script against a fake SimpleFIN server.
import { execFile } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateImportKey, openImport } from './ecies';

const run = promisify(execFile);
let server: Server;
let port = 0;
let claims = 0;
let lastAuth = '';
let asked: URLSearchParams[] = [];
let busy = false;

beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/claim/abc') {
      claims++;
      res.end(claims === 1 ? `http://user1:secret%2Bpw@127.0.0.1:${port}/simplefin` : '');
      if (claims > 1) res.statusCode = 403;
      return;
    }
    if (req.url?.startsWith('/simplefin/accounts')) {
      lastAuth = req.headers.authorization ?? '';
      const query = new URL(req.url, 'http://x').searchParams;
      asked.push(query);
      const older = query.has('end-date');
      if (older && busy) {
        res.statusCode = 503;
        res.end();
        return;
      }
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({
        errors: ['Chase: please reauthenticate soon'],
        accounts: [{
          id: 'ACT-1', name: 'Sapphire', currency: 'USD', org: { name: 'Chase', domain: 'chase.com' },
          transactions: [
            ...(older ? [{ id: 'T0', posted: 1790460800, amount: '-7.00', description: 'TARGET' }] : []),
            { id: 'T1', posted: 1791460800, amount: '-12.50', description: 'STARBUCKS' }, // on the day that both cover
            ...(older ? [] : [{ id: 'T2', posted: 0, amount: '-3.00', description: 'PENDING', pending: true }]),
          ],
        }],
      }));
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as { port: number }).port;
});
afterAll(() => server.close());

describe('daily import job', () => {
  it('claims once, fetches, and writes an import only the phones can open', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'data-'));
    mkdirSync(join(dir, 'config'));
    const key = await generateImportKey();
    writeFileSync(join(dir, 'config/import-public-key.json'), JSON.stringify({ kid: key.kid, publicJwk: key.publicJwk }));
    const env = {
      ...process.env, DATA_DIR: dir, ALLOW_INSECURE_HTTP: '1',
      SIMPLEFIN_SETUP_TOKEN: Buffer.from(`http://127.0.0.1:${port}/claim/abc`).toString('base64'),
    };

    const first = await run('node', ['importer/import.mjs'], { env });
    expect(first.stdout).toContain('Connected to SimpleFIN');
    expect(first.stdout).toContain('Fetched 2 posted and 1 pending transactions from 1 accounts');
    expect(first.stdout).toContain('SimpleFIN notice: Chase: please reauthenticate soon');
    expect(first.stdout).not.toMatch(/secret|user1|STARBUCKS|127\.0\.0\.1/);
    expect(lastAuth).toBe(`Basic ${Buffer.from('user1:secret+pw').toString('base64')}`);

    const access = readFileSync(join(dir, 'config/simplefin-access.enc.json'), 'utf8');
    expect(access).not.toContain('secret');

    const files = () => readdirSync(join(dir, 'inbox')).sort();
    const newest = async () => {
      const sealed = JSON.parse(readFileSync(join(dir, 'inbox', files().at(-1)!), 'utf8'));
      return (await openImport(sealed, [key]) as { transactions: Array<{ id: string }> }).transactions.map((t) => t.id);
    };
    expect(files()).toHaveLength(1);
    expect(await newest()).toEqual(['T0', 'T1', 'T2']);

    // Far enough back for a card that was just added or connected again, and the first time three months more.
    const days = (name: string) => asked.map((q) => (q.has(name) ? Math.round((Date.now() / 1000 - Number(q.get(name))) / 86400) : null));
    expect(days('start-date')).toEqual([45, 133]);
    expect(days('end-date')).toEqual([null, 44]);

    // Second run reuses the stored access (the setup token is single-use).
    asked = [];
    const second = await run('node', ['importer/import.mjs'], { env });
    expect(second.stdout).not.toContain('Connected to SimpleFIN');
    expect(claims).toBe(1);
    expect(days('start-date')).toEqual([45]);
    expect(await newest()).toEqual(['T1', 'T2']);

    // Once a month it looks back again. When that fails, the rest still arrives, and the next run tries again.
    const noted = join(dir, 'config/last-full-fetch.json');
    writeFileSync(noted, JSON.stringify({ at: '2026-09-30T23:17:00.000Z' }));
    busy = true;
    const third = await run('node', ['importer/import.mjs'], { env });
    expect(third.stdout).toContain('Older transactions could not be fetched');
    expect(await newest()).toEqual(['T1', 'T2']);
    busy = false;
    await run('node', ['importer/import.mjs'], { env });
    expect(await newest()).toEqual(['T0', 'T1', 'T2']);
    expect(files()).toHaveLength(4);
    expect(JSON.parse(readFileSync(noted, 'utf8')).at.slice(0, 7)).toBe(new Date().toISOString().slice(0, 7));
  });

  it('waits politely until the app has published its key', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'data-'));
    const out = await run('node', ['importer/import.mjs'], { env: { ...process.env, DATA_DIR: dir, SIMPLEFIN_SETUP_TOKEN: 'x' } });
    expect(out.stdout).toContain('Open the app and connect sync');
  });
});
