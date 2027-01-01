// What the app can't know by itself about the cards, so it asks you.

import { adjustToBank, bankSays, cardBalances, setOpening, type CardBalance } from './balances';
import { findDuplicates, keepApart, liveFeeds, splitCard } from './cards';
import { feedOf } from './doubles';
import { cardLabel } from './importer';
import { updateAccount, type Account, type Ledger, type PendingCharge } from './ledger';

export type Question = { key: string } & (
  /** Two cards that may be one. */
  | { kind: 'same'; from: Account; into: Account; shared: number }
  /** Two bank accounts that go into one card, each with its own purchases. */
  | { kind: 'mixed'; card: Account; feed: string }
  /** A card that doesn't match the bank. */
  | { kind: 'off'; card: CardBalance }
  /** A card that could be anyone's. */
  | { kind: 'owner'; card: Account }
);

/** Everything to ask, first what may settle the rest. */
export function questions(ledger: Ledger, balances: CardBalance[]): Question[] {
  const cards = balances.map((c) => c.account).filter((a) => !a.closed);
  const same = findDuplicates(ledger).filter((d) => !d.certain);
  const mixed = cards.filter((a) => !a.combined && liveFeeds(ledger, a.name).length > 1);
  return [
    ...same.map(({ from, into, shared }): Question => ({ key: `same:${from.name}:${into.name}`, kind: 'same', from, into, shared })),
    ...mixed.map((card): Question => ({ key: `mixed:${card.name}`, kind: 'mixed', card, feed: liveFeeds(ledger, card.name)[1].id })),
    ...balances.filter((c) => c.bank?.status === 'mismatch').map((card): Question => ({ key: `off:${card.account.name}`, kind: 'off', card })),
    ...(ledger.people?.length ? cards.filter((a) => !a.owner) : []).map((card): Question => ({ key: `owner:${card.name}`, kind: 'owner', card })),
  ];
}

/** The bank accounts that go into a card are all one card, you said. */
export const keepTogether = (ledger: Ledger, card: string): Ledger => updateAccount(ledger, card, { combined: true });

/** They are two cards, you said: the bank account `feed` gets its own, with its purchases and what the bank says you owe. */
export function takeApart(ledger: Ledger, card: string, feed: string): Ledger {
  const split = splitCard(ledger, feed, cardLabel(ledger.importAccounts![feed]));
  const other = split.importAccounts![feed].account!;
  let l = keepApart(split, card, other);
  const held = l.pendingCharges?.[card];
  if (held) {
    const its = (x: PendingCharge) => x.id.startsWith(`${feed}:`);
    l = {
      ...l,
      pendingCharges: {
        ...l.pendingCharges,
        [card]: { ...held, items: held.items.filter((x) => !its(x)) },
        [other]: { ...held, items: held.items.filter(its) },
      },
    };
  }
  const { [card]: both, ...balances } = l.bankBalances ?? {};
  const part = both?.parts?.[feed];
  // Without a balance for each, the next import sets both, and what was owed before.
  if (!both || !part) return { ...setOpening(l, card, 0), bankBalances: balances };
  const { matched: _matched, trial: _trial, late: _late, parts, deleted = [], ...same } = both;
  const { amount, pending } = bankSays(l, card)!;
  const rest = Object.fromEntries(Object.entries(parts!).filter(([id]) => id !== feed));
  l = {
    ...l,
    bankBalances: {
      ...balances,
      [card]: {
        ...same, amount, pending, deleted: deleted.filter((d) => feedOf(d.externalId) !== feed),
        ...(Object.keys(rest).length > 1 ? { parts: rest } : {}),
      },
      [other]: { ...same, ...part, deleted: deleted.filter((d) => feedOf(d.externalId) === feed) },
    },
  };
  // What was owed before the first import was noted for both together.
  for (const c of cardBalances(l)) {
    if ([card, other].includes(c.account.name) && c.bank?.status === 'mismatch') l = adjustToBank(l, c);
  }
  return l;
}
