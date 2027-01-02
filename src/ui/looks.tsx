// What things look like: the icons, and a color for each category, person and card.

import { useState, type CSSProperties, type ReactNode } from 'react';
import { brandOf } from '../lib/brands';
import { artOf, type CardArt } from '../lib/cardart';
import { cardTitle } from '../lib/cards';
import { ALL_SPENDING, SHARED, type Account, type Ledger } from '../lib/ledger';
import { MARKS, type Mark } from './marks';

/** Drawn with lines in a box of 24 by 24. */
const PATHS: Record<string, string> = {
  home: 'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z',
  list: 'M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01',
  plus: 'M12 5v14M5 12h14',
  gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
  chevL: 'M15 18l-6-6 6-6',
  chevR: 'M9 18l6-6-6-6',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM16.2 16.2 21 21',
  warning: 'M12 4 2.8 20h18.4zM12 10v4.5M12 17.2h.01',
  question: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.6 9.4a2.5 2.5 0 1 1 3.6 2.3c-.8.4-1.2.9-1.2 1.8M12 16.6h.01',
  faceid: 'M3 8V6a3 3 0 0 1 3-3h2M16 3h2a3 3 0 0 1 3 3v2M21 16v2a3 3 0 0 1-3 3h-2M8 21H6a3 3 0 0 1-3-3v-2M8.5 8.8v1.7M15.5 8.8v1.7M12.2 8.8v4.4h-1M8.7 15.6c2 1.7 4.6 1.7 6.6 0',
  lock: 'M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0v4',
  key: 'M8 20a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM10.9 13.1 20 4M16.5 7.5l3 3M14 10l2 2',
  phone: 'M8 2.5h8a2 2 0 0 1 2 2v15a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2v-15a2 2 0 0 1 2-2zM11 18.2h2',
  sun: 'M12 16.2a4.2 4.2 0 1 0 0-8.4 4.2 4.2 0 0 0 0 8.4zM12 2.2v1.9M12 19.9v1.9M2.2 12h1.9M19.9 12h1.9M5.1 5.1l1.3 1.3M17.6 17.6l1.3 1.3M18.9 5.1l-1.3 1.3M6.4 17.6l-1.3 1.3',
  moon: 'M20.5 14.2A8.7 8.7 0 0 1 9.8 3.5a8.7 8.7 0 1 0 10.7 10.7z',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7.5V12l3 2',
  pencil: 'M4 20l1-4.5L16.5 4a2 2 0 0 1 2.8 0l.7.7a2 2 0 0 1 0 2.8L8.5 19z',
  sync: 'M20 11.5A8 8 0 0 0 6 6.8L4 9M4 4v5h5M4 12.5a8 8 0 0 0 14 4.7l2-2.2M20 20v-5h-5',
  back: 'M4 5v5h5M4.6 10A8 8 0 1 1 4 13.5',
  up: 'M12 15V4M8 8l4-4 4 4M5 13v6a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-6',
  down: 'M12 4v11M8 11l4 4 4-4M5 15v4a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-4',
  file: 'M6 3h8l5 5v13H6zM14 3v5h5',
  trash: 'M4 7h16M9 7V4.5h6V7M6 7l1 13.5h10L18 7M10 11v5.5M14 11v5.5',
  people: 'M9 11.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20a6.5 6.5 0 0 1 13 0M16 4.8a3.5 3.5 0 0 1 0 6.4M18.5 14.2a6.5 6.5 0 0 1 3 5.8',
  card: 'M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 10h18M7 15h3',
  bank: 'M3.5 9.5 12 4l8.5 5.5zM5.5 10v7M10 10v7M14 10v7M18.5 10v7M3.5 20h17',
  wallet: 'M4 6.5V17a2.5 2.5 0 0 0 2.5 2.5h11A2.5 2.5 0 0 0 20 17v-6a2.5 2.5 0 0 0-2.5-2.5H6a2 2 0 0 1 0-4h11M16 14h.01',
  swap: 'M4 8h15M15 4l4 4-4 4M20 16H5M9 12l-4 4 4 4',
  // categories
  cart: 'M3 4h2.2l2.3 11.2a1.5 1.5 0 0 0 1.5 1.2h8.3a1.5 1.5 0 0 0 1.5-1.2L20.5 8H6M9.5 20.2h.01M17 20.2h.01',
  fork: 'M7 3v18M4 3v5a3 3 0 0 0 6 0V3M17 21V3c-2.2 1-3.5 3.6-3.5 7 0 2 1.2 3 3.5 3',
  cup: 'M4 9h13v5a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5zM17 10.5h1.5a2.5 2.5 0 0 1 0 5H17M8 3v2.5M12.5 3v2.5',
  fuel: 'M4 21V5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v16M3 21h12M4 11h10M14 8l3.5 3v6a1.6 1.6 0 0 0 3.2 0V9L17.5 6',
  parking: 'M8 20V4h5.5a4.5 4.5 0 0 1 0 9H8',
  car: 'M4 16v-3.5L6 7.4A2 2 0 0 1 7.9 6h8.2A2 2 0 0 1 18 7.4l2 5.1V16a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1zM4.5 12h15M7 17v2M17 17v2',
  bolt: 'M13 2 5 13.5h6L10.5 22 19 10h-6z',
  house: 'M4 11.2 12 4l8 7.2V20H4zM10 20v-5h4v5',
  bag: 'M5.5 8h13l1 12.5h-15zM8.5 8V7a3.5 3.5 0 0 1 7 0v1',
  shirt: 'M8.5 3 3 6l1.8 4.4L7 9.5V21h10V9.5l2.2.9L21 6l-5.5-3a3.5 3.5 0 0 1-7 0z',
  heart: 'M12 20.5S3.5 15.6 3.5 9.4A4.6 4.6 0 0 1 12 7a4.6 4.6 0 0 1 8.5 2.4c0 6.2-8.5 11.1-8.5 11.1z',
  ticket: 'M3 9V6.5h18V9a3 3 0 0 0 0 6v2.5H3V15a3 3 0 0 0 0-6zM14 7v2M14 11.5v1M14 15v2',
  repeat: 'M4 11a6.5 6.5 0 0 1 6.5-6.5H19M16 1.5l3 3-3 3M20 13a6.5 6.5 0 0 1-6.5 6.5H5M8 22.5l-3-3 3-3',
  plane: 'M10.2 13.8 3 11.5l1.5-1.5 6.5.6 5-5a2 2 0 0 1 2.9 2.9l-5 5 .6 6.5L13 21.5z',
  gift: 'M4 12h16v9H4zM3 8h18v4H3zM12 8v13M12 8C9.5 8 7 7.2 7 5.2 7 3.8 8 3 9.2 3 11 3 12 5.2 12 8zM12 8c2.5 0 5-.8 5-2.8C17 3.8 16 3 14.8 3 13 3 12 5.2 12 8z',
  sparkle: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 16v4M17 18h4',
  percent: 'M18 6 6 18M9 7.5a2 2 0 1 1-4 0 2 2 0 0 1 4 0zM19 16.5a2 2 0 1 1-4 0 2 2 0 0 1 4 0z',
  dots: 'M6 12h.01M12 12h.01M18 12h.01',
  tag: 'M3.5 12.5v-8a1 1 0 0 1 1-1h8l8 8a1.5 1.5 0 0 1 0 2.1l-6.9 6.9a1.5 1.5 0 0 1-2.1 0zM8 8h.01',
};

export function Icon({ name }: { name: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={name === 'dots' ? 3.2 : 2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={PATHS[name]} />
    </svg>
  );
}

/** Sets the color that the styles use for an icon, a bar or a card. */
export const colored = (color: string) => ({ '--c': color }) as CSSProperties;

/** At the end of a row that opens something. */
export const Chevron = () => <span className="chev"><Icon name="chevR" /></span>;

/** An icon on a square in its color, with a dot for what needs a look. */
export function Glyph({ name, color, dot }: { name: string; color: string; dot?: boolean }) {
  return (
    <span className="glyph" style={colored(color)}>
      <Icon name={name} />
      {dot && <span className="new-dot on" role="img" aria-label="Needs review" />}
    </span>
  );
}

/** Icon and color by what a category is called, tried from top to bottom. */
const CATEGORIES: Array<[RegExp, string, string]> = [
  [/grocer/i, 'cart', '#22a06b'],
  [/coffee|cafe|\btea\b/i, 'cup', '#a0643c'],
  [/dining|restaurant|takeout|food/i, 'fork', '#f07c2e'],
  [/\bgas\b|fuel/i, 'fuel', '#e5484d'],
  [/parking|toll/i, 'parking', '#5b6b88'],
  [/rideshare|taxi|transport|\bcar\b|auto/i, 'car', '#0e9bd1'],
  [/utilit|internet|phone/i, 'bolt', '#e0a008'],
  [/cloth|shoes/i, 'shirt', '#b048c8'],
  [/shopping/i, 'bag', '#d6409f'],
  [/health|medical|pharmacy|doctor/i, 'heart', '#f0617a'],
  [/entertain|movie|game/i, 'ticket', '#7c5cff'],
  [/subscri/i, 'repeat', '#5a67e8'],
  [/travel|flight|hotel/i, 'plane', '#0d9aa8'],
  [/gift|donat/i, 'gift', '#e2557b'],
  [/personal|beauty|hair/i, 'sparkle', '#e07aa8'],
  [/\bfee|interest|\btax/i, 'percent', '#7a8599'],
  [/home|suppl|\brent\b|furnit/i, 'house', '#8b6fd6'],
  [/misc|other/i, 'dots', '#8a93a6'],
];

/** For a category no rule knows: always the same color for the same name. */
const SPARE = ['#0e9bd1', '#8b6fd6', '#d6409f', '#22a06b', '#e0a008', '#5a67e8', '#e2557b', '#0d9aa8'];
const spare = (name: string) => SPARE[[...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 9973, 7) % SPARE.length];

/** "Expenses:Food:Dining" goes by "Dining", and by "Food" if that says nothing. */
export function categoryLook(account: string): { name: string; color: string } {
  if (account === ALL_SPENDING) return { name: 'wallet', color: '#2f6fed' };
  for (const part of account.split(':').slice(1).reverse()) {
    const rule = CATEGORIES.find(([words]) => words.test(part.replace(/-/g, ' ')));
    if (rule) return { name: rule[1], color: rule[2] };
  }
  return { name: 'tag', color: spare(account) };
}

export const CategoryIcon = ({ account, dot }: { account: string; dot?: boolean }) => <Glyph {...categoryLook(account)} dot={dot} />;

/** What a transaction was for. Without an account it only moved money, like a card payment. */
export const SpendingIcon = ({ account, dot }: { account?: string; dot?: boolean }) =>
  account ? <CategoryIcon account={account} dot={dot} /> : <Glyph name="swap" color="#8a93a6" dot={dot} />;

/** Size of the letters on a tile, by the length of the longest word. */
const LETTERS = [19, 19, 16, 13, 11, 9.5, 8.5, 7.5, 7];

/** The mark of a well-known store. Others get the icon of the category or, where the whole list has the same one, their first letter. */
export function StoreIcon({ payee, account, dot, letter }: { payee: string; account?: string; dot?: boolean; letter?: boolean }) {
  const brand = account && brandOf(payee);
  const first = letter && /[\p{L}\p{N}]/u.exec(payee)?.[0].toUpperCase();
  const mark: Mark | undefined = brand ? MARKS[brand] : account && first ? { tile: categoryLook(account).color, text: first } : undefined;
  if (!mark) return <SpendingIcon account={account} dot={dot} />;
  const words = mark.text?.split(' ') ?? [];
  return (
    <span className="glyph store" style={colored(mark.tile)}>
      {mark.d ? (
        <svg viewBox={mark.box ?? '0 0 480 480'} aria-hidden>
          {mark.d.map(([d, color], i) => <path key={i} d={d} fill={color ?? mark.ink ?? '#fff'} />)}
        </svg>
      ) : (
        <b style={{ color: mark.ink, fontSize: LETTERS[Math.max(...words.map((w) => w.length))] }} aria-hidden>{words.map((w) => <i key={w}>{w}</i>)}</b>
      )}
      {dot && <span className="new-dot on" role="img" aria-label="Needs review" />}
    </span>
  );
}

const PEOPLE = ['#2f6fed', '#0f9f8f', '#8e5bd9', '#d97b16', '#d6409f'];

export function Avatar({ ledger, name }: { ledger: Ledger; name?: string }) {
  const i = name ? (ledger.people ?? []).indexOf(name) : -1;
  const color = i >= 0 ? PEOPLE[i % PEOPLE.length] : name === SHARED ? '#5b6b88' : '#8a93a6';
  return <span className="avatar" style={colored(color)} aria-hidden>{name ? [...name][0].toUpperCase() : '?'}</span>;
}

/** The colors of a card without a picture: one runs into the other, and the text on it. */
type CardColors = [from: string, to: string, ink?: string];

/** Near the colors of the real cards, by name, the more exact ones first. Small text stays readable on all of them. */
const CARDS: Array<[RegExp, CardColors]> = [
  [/reserve/i, ['#2f4168', '#0c1424']],
  [/sapphire/i, ['#2263b3', '#0f2f66']],
  [/freedom flex/i, ['#4a58c0', '#232a6e']],
  [/freedom/i, ['#0c6c8a', '#0a4a6b']],
  [/platinum|quicksilver/i, ['#e1e5ea', '#a3acb7', '#1b2431']],
  [/gold/i, ['#ecd08c', '#bd9340', '#2e2005']],
  [/amex|american express|delta|skymiles/i, ['#1e68a3', '#0f4a7e']],
  [/discover/i, ['#ad4810', '#7a2f08']],
  [/costco|citi|double cash/i, ['#2265a3', '#0e3a69']],
  [/savor/i, ['#a33a2c', '#5f1a13']],
  [/capital one|venture/i, ['#27496f', '#0e1f34']],
  [/apple/i, ['#f7f7f9', '#d3d6db', '#1d1d1f']],
  [/bilt/i, ['#34363c', '#131417']],
  [/amazon|prime/i, ['#33475c', '#141d27']],
  [/target/i, ['#b8121d', '#6f0810']],
  [/bank of america|wells fargo/i, ['#b0222d', '#660d16']],
  [/chase/i, ['#1f5fb0', '#0d3468']],
];

/** For a card whose name says nothing: always the same one for the same number. */
const SPARE_CARDS: CardColors[] = [['#53627b', '#293346'], ['#5d5285', '#2f2849'], ['#2c6a61', '#14403a'], ['#7c4f5f', '#432733']];

/** "Chase Freedom ••5678" in its two parts. */
export function cardParts(title: string): { name: string; digits: string } {
  const m = /^(.*?)\s*••(\d{4,5})$/.exec(title);
  return m ? { name: m[1], digits: m[2] } : { name: title, digits: '' };
}

function cardColors(title: string): CSSProperties {
  const { name, digits } = cardParts(title);
  const [from, to, ink = '#fff'] = CARDS.find(([words]) => words.test(name))?.[1] ?? SPARE_CARDS[Number(digits) % SPARE_CARDS.length];
  return { '--c': from, '--c2': to, color: ink } as CSSProperties;
}

/** The pictures that showed already. They don't start with the plain card again. */
const seen = new Set<string>();

/** Lays the card in the picture over its frame, with what is around it outside. */
function fit([left, top, right, bottom] = [0.01, 0.01, 0.01, 0.01]): CSSProperties {
  const [w, h] = [1 - left - right, 1 - top - bottom];
  const share = (x: number) => `${(x * 100).toFixed(2)}%`;
  return { width: share(1 / w), height: share(1 / h), left: share(-left / w), top: share(-top / h) };
}

/** One of the banks' pictures. Until it is there, and if it can't be had, what is inside shows. */
export function CardArtwork({ art, size = '', lazy, style, children }: {
  art?: CardArt;
  size?: '' | 'mid' | 'full';
  /** Only loaded once it is about to be seen. */
  lazy?: boolean;
  style?: CSSProperties;
  children?: ReactNode;
}) {
  const url = art?.url ?? '';
  const [shown, setShown] = useState(seen.has(url));
  const [failed, setFailed] = useState(false);
  const fail = () => {
    seen.delete(url);
    setShown(false);
    setFailed(true);
    // The service worker keeps what came, and can't tell a picture from an error page.
    if ('caches' in window) void caches.open('card-pictures-v1').then((c) => c.delete(url)).catch(() => {});
  };
  return (
    <span className={`mini-card ${size} ${shown ? 'shown' : ''}`} style={style}>
      {!shown && children}
      {art && !failed && (
        // The address last, or the browser would fetch it before it knows the rest.
        <img alt="" referrerPolicy="no-referrer" loading={lazy ? 'lazy' : undefined} style={fit(art.crop)}
          onLoad={() => { seen.add(url); setShown(true); }} onError={fail} src={url} />
      )}
    </span>
  );
}

/** A card as the bank pictures it, or a plain one in its color with the last digits of its number. */
export function CardPicture({ ledger, card, size }: { ledger: Ledger; card: Account; size?: 'mid' | 'full' }) {
  const title = cardTitle(ledger, card);
  const art = artOf(card);
  return <CardArtwork key={art?.id} art={art} size={size} style={cardColors(title)}>{cardParts(title).digits}</CardArtwork>;
}
