export const DEFAULT = ['AAPL', 'MSFT', 'NVDA', 'TSLA', 'AMZN'];
const VALID = /^[A-Z][A-Z0-9.-]{0,9}$/;

/** "aapl, msft,,BAD!" -> ['AAPL', 'MSFT'] */
export function parseList(raw) {
  const out = [];
  for (const part of String(raw ?? '').split(',')) {
    const s = part.trim().toUpperCase();
    if (VALID.test(s) && !out.includes(s)) out.push(s);
  }
  return out;
}

/** The saved { symbols, selected, updatedAt } from its JSON, or null. */
export function parseStored(json) {
  try {
    const saved = JSON.parse(json);
    if (Array.isArray(saved?.symbols)) {
      const symbols = parseList(saved.symbols.join(','));
      const selected = symbols.includes(saved.selected) ? saved.selected : symbols[0] ?? null;
      return { symbols, selected, updatedAt: Number(saved.updatedAt) || 0 };
    }
  } catch {
    /* broken storage */
  }
  return null;
}

/**
 * The list to show on launch.
 * 1. The list last saved on this device (it is always the newest this device has seen,
 *    including the last synced copy), so an old bookmark or link never replaces it.
 * 2. Else the page address (?list=…), for a bookmark opened in a fresh browser.
 * 3. Else the defaults.
 * Lists from 2 and 3 get updatedAt 0, so a synced copy on the server always wins over them
 * and they are never uploaded over it.
 */
export function initialList(storedJson, search) {
  const stored = parseStored(storedJson);
  if (stored) return stored;
  const fromUrl = parseList(new URLSearchParams(search ?? '').get('list'));
  if (fromUrl.length) return { symbols: fromUrl, selected: fromUrl[0], updatedAt: 0 };
  return { symbols: DEFAULT, selected: DEFAULT[0], updatedAt: 0 };
}
