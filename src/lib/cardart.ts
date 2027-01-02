/**
 * The banks' own pictures of common credit cards. They aren't copied into this repo: the app shows each one
 * straight from the bank's website, for the cards that a family has.
 */
export interface CardArt {
  id: string;
  bank: string;
  name: string;
  /** Tells the card by its name in the ledger. */
  match: RegExp;
  url: string;
  /** What lies around the card in the picture, as shares of it: left, top, right, bottom. */
  crop?: [number, number, number, number];
}

type Row = [id: string, name: string, match: RegExp, file: string, crop?: CardArt['crop']];
const from = (bank: string, url: (file: string) => string, rows: Row[]): CardArt[] =>
  rows.map(([id, name, match, file, crop]) => ({ id, bank, name, match, url: url(file), ...(crop ? { crop } : {}) }));

const CHASE = 'https://creditcards.chase.com/content/dam/';
const CAPITAL_ONE = 'https://ecm.capitalone.com/WCM/';
/** Discover's pictures have a wide shadow around the card. */
const SHADOW: CardArt['crop'] = [0.105, 0.005, 0.116, 0.196];

/** Within a bank the more exact names come first. */
export const CARD_ART: CardArt[] = [
  ...from('Chase', (f) => `https://www.chase.com/content/dam/unified-assets/card-art/chase-freedom/${f}.png`, [
    ['freedom-flex', 'Freedom Flex', /freedom flex/i, 'freedom-flex/card_freedom_Flex_MC'],
    ['freedom-unlimited', 'Freedom Unlimited', /freedom unlimited/i, 'freedom-unlimited/card_freedom_unlimited_chip_RFID_V'],
  ]),
  ...from('Chase', (f) => `${CHASE}${f}.png`, [
    ['sapphire-reserve', 'Sapphire Reserve', /sapphire reserve/i, 'jpmc-marketplace/card-art/sapphire_reserve_card_Halo'],
    ['sapphire-preferred', 'Sapphire Preferred', /sapphire/i, 'jpmc-camoh/ccc-sapphire/dual/hero/card_sapphire_pref_new'],
  ]),
  ...from('Chase', (f) => `${CHASE}jpmc-marketplace/card-art/${f}.png`, [
    ['freedom-rise', 'Freedom Rise', /freedom rise/i, 'freedom_rise_alt_card2'],
    ['slate', 'Slate', /\bslate\b/i, 'slate_dagger_card'],
    ['prime-visa', 'Prime Visa', /\bprime\b/i, 'prime-visa'],
    ['amazon-visa', 'Amazon Visa', /amazon/i, 'amazon-visa'],
    ['united-quest', 'United Quest', /united.*quest/i, 'united_quest_new_card'],
    ['united-club', 'United Club', /united.*club/i, 'united_club_new_infinite_card'],
    ['united-gateway', 'United Gateway', /united.*gateway/i, 'united_gateway_new_ribbon_card'],
    ['united-explorer', 'United Explorer', /united/i, 'united_explorer_new_card'],
    ['marriott-boundless', 'Marriott Bonvoy Boundless', /boundless/i, 'marriott-bonvoy-boundless-card'],
    ['marriott-bountiful', 'Marriott Bonvoy Bountiful', /bountiful/i, 'marriott_bonvoy_bountiful_card'],
    ['marriott-bold', 'Marriott Bonvoy Bold', /(marriott|bonvoy).*\bbold\b/i, 'marriott_bonvoy_bold_card_NAF'],
    ['hyatt', 'World of Hyatt', /hyatt/i, 'world_of_hyatt_card'],
    ['southwest-priority', 'Southwest Priority', /(southwest|rapid rewards).*priority/i, 'swa_priority_card-2'],
    ['southwest-premier', 'Southwest Premier', /(southwest|rapid rewards).*premier/i, 'swa_premier_card'],
    ['southwest-plus', 'Southwest Plus', /(southwest|rapid rewards).*plus/i, 'swa_plus_card_New'],
    ['ihg-premier', 'IHG One Rewards Premier', /\bihg\b.*premier/i, 'ihgpremiercardart2026'],
    ['ihg-traveler', 'IHG One Rewards Traveler', /\bihg\b/i, 'ihg-one-rewardscard'],
    ['ink-cash', 'Ink Business Cash', /\bink\b.*cash/i, 'ink_cash_card'],
    ['ink-unlimited', 'Ink Business Unlimited', /\bink\b.*unlimited/i, 'ink_unlimited_card'],
    ['ink-preferred', 'Ink Business Preferred', /\bink\b.*preferred/i, 'ink_preferred_card'],
    ['disney', 'Disney Visa', /disney/i, 'disney_vintage_mickey_Jan_2026'],
    ['doordash', 'DoorDash Rewards', /doordash/i, 'doordash_card'],
    ['instacart', 'Instacart', /instacart/i, 'instacart_card'],
  ]),
  ...from('American Express', (f) => `https://icm.aexp-static.com/Internet/Acquisition/US_en/AppContent/OneSite/category/cardarts/${f}.png`, [
    ['delta-reserve', 'Delta SkyMiles Reserve', /(?=.*(delta|skymiles)).*reserve/i, 'delta-reserve'],
    ['delta-platinum', 'Delta SkyMiles Platinum', /(?=.*(delta|skymiles)).*platinum/i, 'platinum-delta-skymiles'],
    ['delta-gold', 'Delta SkyMiles Gold', /(?=.*(delta|skymiles)).*gold/i, 'gold-delta-skymiles'],
    ['delta-blue', 'Delta SkyMiles Blue', /(?=.*(delta|skymiles)).*blue/i, 'delta-blue'],
    ['amex-platinum', 'Platinum', /(?=.*(amex|american express)).*platinum|^platinum card/i, 'platinum-card'],
    ['amex-gold', 'Gold', /(?=.*(amex|american express)).*gold|^gold card/i, 'gold-card'],
    ['amex-green', 'Green', /(?=.*(amex|american express)).*green|^green card/i, 'green-card'],
    ['blue-cash-preferred', 'Blue Cash Preferred', /blue cash preferred/i, 'blue-cash-preferred'],
    ['blue-cash-everyday', 'Blue Cash Everyday', /blue cash/i, 'blue-cash-everyday'],
    ['amex-everyday', 'Amex EveryDay', /everyday/i, 'amex-everyday'],
    ['cash-magnet', 'Cash Magnet', /cash magnet/i, 'cash-magnet'],
    ['hilton-aspire', 'Hilton Honors Aspire', /hilton.*aspire/i, 'hilton-honors-aspire'],
    ['hilton-surpass', 'Hilton Honors Surpass', /hilton.*surpass/i, 'hilton-honors-surpass'],
    ['hilton', 'Hilton Honors', /hilton/i, 'hilton-honors'],
    ['marriott-bevy', 'Marriott Bonvoy Bevy', /\bbevy\b/i, 'marriott-bonvoy-bevy-card'],
    ['marriott-brilliant', 'Marriott Bonvoy Brilliant', /(marriott|bonvoy).*brilliant/i, 'marriott-bonvoy-brilliant-card'],
  ]),
  ...from('Citi', (f) => `https://www.citi.com/content/dam/cfs/uspb/usmkt/cards/en/static/images/${f}/${f}_306x192.webp`, [
    ['double-cash', 'Double Cash', /double cash/i, 'citi-double-cash-credit-card'],
    ['costco', 'Costco Anywhere Visa', /costco/i, 'citi-costco-anywhere-visa-credit-card'],
    ['strata-elite', 'Strata Elite', /strata elite/i, 'citi-strata-elite-credit-card'],
    ['strata-premier', 'Strata Premier', /strata premier|citi.*premier/i, 'citi-strata-premier-credit-card'],
    ['strata', 'Strata', /\bstrata\b/i, 'citi-strata-credit-card'],
    ['simplicity', 'Simplicity', /simplicity/i, 'citi-simplicity-credit-card'],
    ['diamond-preferred', 'Diamond Preferred', /diamond preferred/i, 'citi-diamond-preferred-credit-card'],
    ['aadvantage-mileup', 'AAdvantage MileUp', /mile ?up/i, 'aadvantage-mile-up-credit-card'],
    ['aadvantage-platinum', 'AAdvantage Platinum Select', /aadvantage/i, 'citi-aadvantage-platinum-elite-credit-card'],
  ]),
  ...from('Capital One', (f) => `${CAPITAL_ONE}card/products/${f}.png`, [
    ['venture-x', 'Venture X', /venture ?x/i, 'venture-x-card-art'],
    ['venture-one', 'VentureOne', /venture ?one/i, 'ventureone_cardart_prim_323x203'],
    ['venture', 'Venture', /\bventure\b/i, 'venture_cardart_prim_323x203-1'],
    ['savor-one', 'SavorOne', /savor ?one/i, 'savorone-2025-cardart'],
    ['savor', 'Savor', /\bsavor\b/i, 'new-savor-card-art'],
    ['quicksilver', 'Quicksilver', /quicksilver/i, 'quicksilver_cardart'],
    ['capital-one-platinum', 'Platinum', /capital one.*platinum/i, 'plat_cardart_prim_323x203'],
  ]),
  ...from('Discover', (f) => `${CAPITAL_ONE}dfs-card/products/${f}-shadow.png`, [
    ['discover-chrome', 'Discover it Chrome', /discover.*chrome/i, 'cardart-cash-chrome', SHADOW],
    ['discover-student', 'Discover it Student', /discover.*student/i, 'cardart-student-it-iridescent', SHADOW],
    ['discover', 'Discover it', /discover/i, 'cardart-cashit-with', SHADOW],
  ]),
  ...from('Wells Fargo', (f) => `https://creditcards.wellsfargo.com/rv/next/images/cards/${f}.webp`, [
    ['active-cash', 'Active Cash', /active cash/i, 'active-cash'],
    ['autograph-journey', 'Autograph Journey', /autograph journey/i, 'autograph-journey'],
    ['autograph', 'Autograph', /autograph/i, 'autograph'],
    ['reflect', 'Reflect', /\breflect\b/i, 'reflect'],
  ]),
];

/** Said of a card that should have no picture. */
export const NO_ART = 'none';

/** The picture for a card: the one that was chosen for it, otherwise the one that fits its name. */
export function artOf(card: { label: string; art?: string }): CardArt | undefined {
  if (card.art === NO_ART) return undefined;
  return CARD_ART.find((a) => a.id === card.art) ?? CARD_ART.find((a) => a.match.test(card.label));
}

/** The websites the pictures come from. The app may load pictures from these and no others. */
export const ART_HOSTS = [...new Set(CARD_ART.map((a) => new URL(a.url).origin))];
