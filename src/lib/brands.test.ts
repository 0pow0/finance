import { describe, expect, it } from 'vitest';
import { MARKS } from '../ui/marks';
import { BRAND_IDS, brandOf } from './brands';

const expectAll = (list: Array<[string, string | undefined]>) => {
  for (const [payee, brand] of list) expect(brandOf(payee), payee).toBe(brand);
};

describe('brandOf', () => {
  it('knows a store however the bill writes it', () => {
    expectAll([
      ["Denny's", 'dennys'], ['Denny’s', 'dennys'], ['DENNYS 1234', 'dennys'], ["Macy's", 'macys'], ['MACY S #123', 'macys'],
      ['COSTCO WHSE #0123', 'costco'], ['AMZN Mktp US*AB12C3', 'amazon'], ['Amazon.com', 'amazon'], ['WAL-MART #1234', 'walmart'],
      ['The North Face', 'northface'], ['Barnes & Noble', 'barnesnoble'], ['H&M', 'hm'], ['AT&T', 'att'], ['Consolidated Edison', 'coned'], ['PG&E', 'pge'],
      ['7-Eleven 12345', 'seveneleven'], ['85°C Bakery Cafe', 'cafe85'], ['USPS PO 0123', 'usps'], ['Hotels.com', 'hotels'], ['Holiday Inn Express', 'ihg'],
    ]);
  });

  it('takes the more exact name', () => {
    expectAll([
      ['Uber', 'uber'], ['Uber Eats', 'ubereats'], ['UBER *EATS PENDING', 'ubereats'], ['Apple', 'apple'], ['Apple Music', 'applemusic'],
      ['Disneyland', 'disney'], ['Disney Plus', 'disneyplus'], ['Google *YouTube Premium', 'youtube'], ['Microsoft', 'microsoft'], ['Microsoft*Xbox Game Pass', 'xbox'],
    ]);
  });

  it('sees the store behind a payment service', () => {
    expectAll([['PayPal', 'paypal'], ['PayPal Inst Xfer', 'paypal'], ['PayPal *eBay', 'ebay'], ['Etsy - Klarna', 'etsy'], ['Klarna Etsy', 'etsy'], ['PayPal *Corner Books', 'paypal']]);
  });

  it('keeps away from names that only look like one', () => {
    expectAll([
      ['Delta', 'delta'], ['Delta Air Lines', 'delta'], ['Delta Dental', undefined], ['Gap', 'gap'], ['Gap Insurance', undefined], ['Arco 12345', 'arco'], ['Arco Iris Bakery', undefined],
      ['Subway 4321', 'subway'], ['Subway Tile Outlet', undefined], ['Square One Books', undefined], ['Applebee Farm', undefined], ['Corner Bakery', undefined], ['', undefined],
    ]);
  });

  it('has a mark for every store, and no mark nobody asks for', () => {
    expect(BRAND_IDS.filter((id) => !MARKS[id])).toEqual([]);
    expect(Object.keys(MARKS).filter((id) => !BRAND_IDS.includes(id))).toEqual(['visa', 'mastercard']);
  });
});
