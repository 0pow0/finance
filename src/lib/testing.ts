// Test helpers: the real Beancount checker, a made-up bank, and an in-memory stand-in for the GitHub data repo.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { addDays } from './dates';
import { ConflictError, type RepoClient, type RepoEntry, type RepoFile } from './github';
import type { ImportPayload } from './importer';

const [checker, ...checkerArgs] = (process.env.BEAN_CHECK || 'bean-check').split(' ');

/** Whether the real `bean-check` can be run: on PATH, or the command in BEAN_CHECK (may be "wsl.exe -e /path/to/bean-check"). */
export const hasBeanCheck = spawnSync(checker, [...checkerArgs, '--help'], { stdio: 'ignore' }).status === 0;

/** What the real `bean-check` says is wrong with a book. Nothing means it passes. */
export function beanCheck(text: string): string[] {
  const file = join(mkdtempSync(join(tmpdir(), 'ledger-')), 'book.beancount');
  writeFileSync(file, text);
  const path = /^wsl/i.test(checker) ? file.replace(/^(.):/, (_, drive: string) => `/mnt/${drive.toLowerCase()}`).split(sep).join('/') : file;
  const { status, stdout, stderr } = spawnSync(checker, [...checkerArgs, path], { encoding: 'utf8' });
  const errors = `${stdout}${stderr}`.split('\n').filter((l) => /^\S+:\d+:/.test(l)).map((l) => l.replace(/^\S+:\d+:\s*/, '').trim());
  if (status !== 0 && !errors.length) throw new Error(stderr || stdout);
  return errors;
}

interface Bought {
  id: string;
  card: string;
  date: string;
  /** The day it posts. */
  posted: string;
  /** Negative for money in. */
  cents: number;
  text: string;
}

/** A made-up bank, and the files the daily job would fetch from it. */
export class FakeBank {
  bought: Bought[] = [];
  /** Some banks count pending charges in the balance. */
  countsPending = false;
  /** Connections that need attention: still listed, with what they had on that day. */
  stuck: Record<string, string> = {};

  /** `owed` is what was owed on each card before its first purchase here. */
  constructor(public connections: Array<{ id: string; card: string; name: string; org: string }>, public owed: Record<string, number> = {}) {}

  buy(card: string, date: string, dollars: number, text: string, posted = date): Bought {
    const b = { id: `t${this.bought.length + 1}`, card, date, posted, cents: Math.round(dollars * 100), text };
    this.bought.push(b);
    return b;
  }

  /** What is owed on a card at the end of a day. */
  balance(card: string, day: string): number {
    return (this.owed[card] ?? 0) + this.bought
      .filter((b) => b.card === card && (b.posted <= day || (this.countsPending && b.date <= day))).reduce((s, b) => s + b.cents, 0);
  }

  /** The file fetched on a day: everything posted in the last `days` days, and what is pending. */
  file(day: string, days = 10, time = '20:00'): ImportPayload {
    const unix = (d: string) => Date.parse(`${d}T18:00:00Z`) / 1000;
    const dollars = (cents: number) => (-cents / 100).toFixed(2);
    const from = addDays(day, -days);
    const until = (c: { id: string }) => this.stuck[c.id] ?? day;
    const pending = (c: { id: string; card: string }) => this.bought.filter((b) => b.card === c.card && b.date <= until(c) && b.posted > until(c));
    const item = (c: { id: string }, b: Bought) => ({
      id: `${c.id}-${b.id}`, account: c.id, transactedAt: unix(b.date), amount: dollars(b.cents), description: b.text,
    });
    return {
      v: 1, fetchedAt: `${day}T${time}:00.000Z`,
      accounts: this.connections.map((c) => ({
        id: c.id, name: c.name, org: c.org, currency: 'USD', balance: dollars(this.balance(c.card, until(c))), balanceDate: unix(until(c)),
        pending: dollars(pending(c).reduce((s, b) => s + b.cents, 0)),
      })),
      transactions: this.connections.flatMap((c) => [
        ...this.bought.filter((b) => b.card === c.card && b.posted >= from && b.posted <= until(c)).map((b) => ({ ...item(c, b), posted: unix(b.posted) })),
        ...pending(c).map((b) => ({ ...item(c, b), posted: 0, pending: true })),
      ]),
    };
  }
}

export class FakeRepo implements RepoClient {
  files = new Map<string, { sha: string; text: string }>();
  private n = 0;
  /** Called just before a put is applied; lets tests simulate the other phone saving first. */
  beforePut?: (path: string) => void;

  set(path: string, text: string) {
    this.files.set(path, { sha: `sha${++this.n}`, text });
  }
  async getFile(path: string): Promise<RepoFile | null> {
    const f = this.files.get(path);
    return f ? { path, ...f } : null;
  }
  async putFile(path: string, text: string, sha: string | undefined): Promise<string> {
    this.beforePut?.(path);
    const cur = this.files.get(path);
    if ((cur && cur.sha !== sha) || (!cur && sha)) throw new ConflictError();
    this.set(path, text);
    return this.files.get(path)!.sha;
  }
  async deleteFile(path: string, sha: string): Promise<void> {
    if (this.files.get(path)?.sha === sha) this.files.delete(path);
  }
  async listDir(dir: string): Promise<RepoEntry[]> {
    return [...this.files.entries()]
      .filter(([p]) => p.startsWith(dir + '/'))
      .map(([p, f]) => ({ name: p.slice(dir.length + 1), path: p, sha: f.sha }));
  }
}
