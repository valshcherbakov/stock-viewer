import { describe, expect, it } from 'vitest';
import { DEFAULT, initialList, parseList, parseStored, reconcile, setupLink, syncCodeFromLink } from './watchlistState.js';

const saved = (symbols, updatedAt = 1000, selected = symbols[0]) => JSON.stringify({ symbols, selected, updatedAt });

describe('initialList', () => {
  it('uses the list saved on this device over the page address', () => {
    const s = initialList(saved(['GOOG', 'META', 'AMD'], 5000, 'META'), '?list=AAPL,MSFT');
    expect(s).toEqual({ symbols: ['GOOG', 'META', 'AMD'], selected: 'META', updatedAt: 5000, dirty: false });
  });

  it('keeps an empty saved list instead of falling back to defaults', () => {
    expect(initialList(saved([], 5000), '').symbols).toEqual([]);
  });

  it('uses the page address when nothing is saved, marked as oldest', () => {
    expect(initialList(null, '?list=goog,meta')).toEqual({ symbols: ['GOOG', 'META'], selected: 'GOOG', updatedAt: 0, dirty: false });
  });

  it('falls back to defaults with updatedAt 0 so a synced list wins', () => {
    expect(initialList(null, '')).toEqual({ symbols: DEFAULT, selected: DEFAULT[0], updatedAt: 0, dirty: false });
    expect(initialList('not json', '?list=')).toMatchObject({ symbols: DEFAULT, updatedAt: 0 });
  });
});

describe('parseStored', () => {
  it('drops bad symbols and fixes a missing selection', () => {
    expect(parseStored(JSON.stringify({ symbols: ['aapl', 'bad!', 'AAPL'], selected: 'X', updatedAt: '7' }))).toEqual({
      symbols: ['AAPL'],
      selected: 'AAPL',
      updatedAt: 7,
      dirty: false,
    });
    expect(parseStored(JSON.stringify({ symbols: ['AAPL'], updatedAt: 7, dirty: true })).dirty).toBe(true);
    expect(parseStored('{}')).toBeNull();
  });
});

describe('parseList', () => {
  it('uppercases, trims and removes duplicates', () => {
    expect(parseList(' aapl, msft,AAPL,,brk.b ')).toEqual(['AAPL', 'MSFT', 'BRK.B']);
  });
});

describe('reconcile', () => {
  const local = (symbols, updatedAt, dirty = false) => ({ symbols, selected: symbols[0], updatedAt, dirty });

  it('takes the server copy even when this device\'s clock stamped its old list later', () => {
    // An old list saved on a device whose clock ran ahead must not beat the server's list.
    expect(reconcile(local(['AAPL'], 9_999_999_999_999), { symbols: ['AAPL', 'MSFT'], updatedAt: 2000 })).toBe('take');
  });

  it('takes the server copy over a list loaded from defaults or an old link', () => {
    expect(reconcile(local(DEFAULT, 0), { symbols: ['GOOG'], updatedAt: 2000 })).toBe('take');
  });

  it('uploads a change this device has not saved to the server yet', () => {
    expect(reconcile(local(['AAPL', 'NVDA'], 1000, true), { symbols: ['AAPL'], updatedAt: 2000 })).toBe('push');
  });

  it('uploads when the server has no list for the code', () => {
    expect(reconcile(local(['AAPL'], 0), { symbols: null, updatedAt: 0 })).toBe('push');
  });

  it('does nothing when both already match', () => {
    expect(reconcile(local(['AAPL', 'MSFT'], 2000), { symbols: ['AAPL', 'MSFT'], updatedAt: 2000 })).toBe('same');
    expect(reconcile(local(['AAPL', 'MSFT'], 1000), { symbols: ['AAPL', 'MSFT'], updatedAt: 2000 })).toBe('take');
  });
});

describe('setup link', () => {
  it('reads the code after #sync=, in any case or spacing', () => {
    expect(syncCodeFromLink('#sync=ABCD-EFGH-JKLM-NPQR')).toBe('ABCD-EFGH-JKLM-NPQR');
    expect(syncCodeFromLink('#sync=abcdefghjklmnpqr')).toBe('ABCD-EFGH-JKLM-NPQR');
  });

  it('ignores a missing, short or mistyped code', () => {
    expect(syncCodeFromLink('')).toBeNull();
    expect(syncCodeFromLink('#sync=ABCD-EFGH')).toBeNull();
    expect(syncCodeFromLink('#sync=ABCD-EFGH-JKLM-NPQ0')).toBeNull(); // 0 is never in a code
    expect(syncCodeFromLink('#other=1')).toBeNull();
  });

  it('builds a link that reads back to the same code', () => {
    const link = setupLink('https://stock-viewer-sage.vercel.app', 'ABCD-EFGH-JKLM-NPQR');
    expect(link).toBe('https://stock-viewer-sage.vercel.app/#sync=ABCD-EFGH-JKLM-NPQR');
    expect(syncCodeFromLink(new URL(link).hash)).toBe('ABCD-EFGH-JKLM-NPQR');
  });
});
