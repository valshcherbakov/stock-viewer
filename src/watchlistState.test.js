import { describe, expect, it } from 'vitest';
import { DEFAULT, initialList, parseList, parseStored } from './watchlistState.js';

const saved = (symbols, updatedAt = 1000, selected = symbols[0]) => JSON.stringify({ symbols, selected, updatedAt });

describe('initialList', () => {
  it('uses the list saved on this device over the page address', () => {
    const s = initialList(saved(['GOOG', 'META', 'AMD'], 5000, 'META'), '?list=AAPL,MSFT');
    expect(s).toEqual({ symbols: ['GOOG', 'META', 'AMD'], selected: 'META', updatedAt: 5000 });
  });

  it('keeps an empty saved list instead of falling back to defaults', () => {
    expect(initialList(saved([], 5000), '').symbols).toEqual([]);
  });

  it('uses the page address when nothing is saved, marked as oldest', () => {
    expect(initialList(null, '?list=goog,meta')).toEqual({ symbols: ['GOOG', 'META'], selected: 'GOOG', updatedAt: 0 });
  });

  it('falls back to defaults with updatedAt 0 so a synced list wins', () => {
    expect(initialList(null, '')).toEqual({ symbols: DEFAULT, selected: DEFAULT[0], updatedAt: 0 });
    expect(initialList('not json', '?list=')).toMatchObject({ symbols: DEFAULT, updatedAt: 0 });
  });
});

describe('parseStored', () => {
  it('drops bad symbols and fixes a missing selection', () => {
    expect(parseStored(JSON.stringify({ symbols: ['aapl', 'bad!', 'AAPL'], selected: 'X', updatedAt: '7' }))).toEqual({
      symbols: ['AAPL'],
      selected: 'AAPL',
      updatedAt: 7,
    });
    expect(parseStored('{}')).toBeNull();
  });
});

describe('parseList', () => {
  it('uppercases, trims and removes duplicates', () => {
    expect(parseList(' aapl, msft,AAPL,,brk.b ')).toEqual(['AAPL', 'MSFT', 'BRK.B']);
  });
});
