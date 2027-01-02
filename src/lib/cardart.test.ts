import { describe, expect, it } from 'vitest';
import { ART_HOSTS, CARD_ART, NO_ART, artOf } from './cardart';

const named = (label: string) => artOf({ label })?.id;

describe('pictures of cards', () => {
  it('finds the picture by the name of the card', () => {
    const names: Array<[string, string]> = [
      ['Chase Freedom Flex', 'freedom-flex'],
      ['Freedom Unlimited', 'freedom-unlimited'],
      ['Chase Sapphire Reserve', 'sapphire-reserve'],
      ['Chase Sapphire Preferred', 'sapphire-preferred'],
      ['Prime Visa', 'prime-visa'],
      ['Ink Business Preferred', 'ink-preferred'],
      ['American Express Gold Card', 'amex-gold'],
      ['Gold Card', 'amex-gold'],
      ['Platinum Card', 'amex-platinum'],
      ['Delta SkyMiles® Gold American Express Card', 'delta-gold'],
      ['Gold Delta SkyMiles', 'delta-gold'],
      ['Blue Cash Everyday', 'blue-cash-everyday'],
      ['Blue Cash Preferred', 'blue-cash-preferred'],
      ['Amex EveryDay', 'amex-everyday'],
      ['Costco Anywhere Visa Card by Citi', 'costco'],
      ['Citi Double Cash Card', 'double-cash'],
      ['Citi AAdvantage Platinum Select', 'aadvantage-platinum'],
      ['Capital One Venture X', 'venture-x'],
      ['VentureOne', 'venture-one'],
      ['Capital One Venture', 'venture'],
      ['SavorOne', 'savor-one'],
      ['Capital One Platinum', 'capital-one-platinum'],
      ['Discover it Card', 'discover'],
      ['Discover it Chrome', 'discover-chrome'],
      ['Wells Fargo Autograph Journey', 'autograph-journey'],
    ];
    expect(names.map(([name]) => [name, named(name)])).toEqual(names);
  });

  it('finds none when the name says nothing', () => {
    for (const label of ['CREDIT CARD', 'Visa', 'Chase', 'Chase Freedom', 'Store card', 'Golden State Bank Visa', '']) expect([label, named(label)]).toEqual([label, undefined]);
  });

  it('takes the chosen picture, or none if that was chosen', () => {
    expect(artOf({ label: 'CREDIT CARD', art: 'venture' })?.id).toBe('venture');
    expect(artOf({ label: 'Chase Freedom Flex', art: 'venture' })?.id).toBe('venture');
    expect(artOf({ label: 'Chase Freedom Flex', art: NO_ART })).toBeUndefined();
    // One that this version doesn't know.
    expect(artOf({ label: 'Chase Freedom Flex', art: 'not-there' })?.id).toBe('freedom-flex');
  });

  it('has every picture once, each from a bank’s own website', () => {
    expect(new Set(CARD_ART.map((a) => a.id)).size).toBe(CARD_ART.length);
    expect(new Set(CARD_ART.map((a) => a.url)).size).toBe(CARD_ART.length);
    for (const a of CARD_ART) expect(a.url).toMatch(/^https:\/\/[\w./-]+\.(png|webp)$/);
    for (const host of ART_HOSTS) expect(host).toMatch(/\.(chase|aexp-static|citi|capitalone|wellsfargo)\.com$/);
  });
});
