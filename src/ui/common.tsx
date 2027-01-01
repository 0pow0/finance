import { useEffect, type ReactNode } from 'react';
import type { Alike } from '../lib/balances';
import type { Ledger } from '../lib/ledger';
import { isCard, isCategory } from '../lib/ledger';

export function Sheet({ title, onClose, children, action, viewOnly, plain }: {
  title: string;
  onClose: () => void;
  /** Nothing in it is waiting to be saved, so it closes with Done. */
  viewOnly?: boolean;
  /** Without the bar at the top. What's in it has its own way out. */
  plain?: boolean;
  children: ReactNode;
  action?: ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" role="dialog" aria-label={title} onClick={(e) => e.stopPropagation()}>
        {!plain && (
          <div className="sheet-head">
            <button className="btn link sheet-cancel" onClick={onClose}>{viewOnly ? 'Done' : 'Cancel'}</button>
            <h2 className="sheet-title">{title}</h2>
            <div className="sheet-action">{action}</div>
          </div>
        )}
        {children}
      </div>
    </div>
  );
}

/** "Dec 31" */
export function shortDate(d: string): string {
  return new Date(`${d}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

const PATHS: Record<string, string> = {
  home: 'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z',
  list: 'M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01',
  plus: 'M12 5v14M5 12h14',
  gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
  chevL: 'M15 18l-6-6 6-6',
  chevR: 'M9 18l6-6-6-6',
  lock: 'M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0v4',
  faceid: 'M3 8V6a3 3 0 0 1 3-3h2M16 3h2a3 3 0 0 1 3 3v2M21 16v2a3 3 0 0 1-3 3h-2M8 21H6a3 3 0 0 1-3-3v-2M8.5 8.8v1.7M15.5 8.8v1.7M12.2 8.8v4.4h-1M8.7 15.6c2 1.7 4.6 1.7 6.6 0',
};

export function Icon({ name }: { name: keyof typeof PATHS | string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={PATHS[name]} />
    </svg>
  );
}

/** Save a file. On iPhone this opens the share sheet ("Save to Files"); elsewhere it downloads. */
export async function saveFile(name: string, text: string, type: string): Promise<void> {
  const file = new File([text], name, { type });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return;
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw e;
    }
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function readFileText(accept: string): Promise<string | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.onchange = async () => {
      const f = input.files?.[0];
      resolve(f ? await f.text() : null);
    };
    input.click();
  });
}

/** On a purchase that looks exactly like another one: whether both are real. */
export function AlikeNote({ alike }: { alike?: Alike }) {
  if (!alike) return null;
  const times = alike.count === 2 ? 'twice' : `${alike.count} times`;
  return alike.real
    ? <div className="tiny muted">The bank lists this purchase {times}</div>
    : <div className="tiny warn">Here {times}, and the card doesn’t match the bank</div>;
}

export function cards(ledger: Ledger) {
  return ledger.accounts.filter((a) => isCard(a.name) && !a.closed && !a.deleted);
}

export function categories(ledger: Ledger) {
  return ledger.accounts
    .filter((a) => isCategory(a.name) && !a.closed && !a.deleted)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Bank accounts, offered as "transfer" targets (e.g. paying the card from checking). */
export function transferAccounts(ledger: Ledger) {
  return ledger.accounts.filter((a) => a.name.startsWith('Assets:') && !a.closed && !a.deleted);
}

/** "Food › Groceries"-style label with the parent group, for pickers. */
export function categoryGroup(name: string): string {
  const parts = name.split(':');
  return parts.length > 2 ? parts[1].replace(/-/g, ' ') : 'General';
}
