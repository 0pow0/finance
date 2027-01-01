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
