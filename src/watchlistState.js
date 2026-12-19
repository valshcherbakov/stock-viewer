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

/**
 * The saved { symbols, selected, updatedAt, dirty } from its JSON, or null.
 * updatedAt is the server's time stamp of the synced copy this list came from;
 * dirty means this device changed the list and the server hasn't confirmed it yet.
 */
export function parseStored(json) {
  try {
    const saved = JSON.parse(json);
    if (Array.isArray(saved?.symbols)) {
      const symbols = parseList(saved.symbols.join(','));
      const selected = symbols.includes(saved.selected) ? saved.selected : symbols[0] ?? null;
      return { symbols, selected, updatedAt: Number(saved.updatedAt) || 0, dirty: saved.dirty === true };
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
 * With a sync code, the server's copy then replaces whatever was loaded (see reconcile).
 */
export function initialList(storedJson, search) {
  const stored = parseStored(storedJson);
  if (stored) return stored;
  const fromUrl = parseList(new URLSearchParams(search ?? '').get('list'));
  if (fromUrl.length) return { symbols: fromUrl, selected: fromUrl[0], updatedAt: 0, dirty: false };
  return { symbols: DEFAULT, selected: DEFAULT[0], updatedAt: 0, dirty: false };
}

/**
 * What to do after fetching the synced copy from the server.
 * The server is the source of truth: its copy always wins, unless this device has a
 * change it hasn't uploaded yet (dirty), or the server has no list for the code.
 * Device clocks are never compared, so a phone or PC whose clock is off can't keep
 * an old list or upload it over a newer one.
 * @returns {'take' | 'push' | 'same'}
 */
export function reconcile(local, remote) {
  if (!remote?.symbols) return 'push';
  if (local.dirty) return 'push';
  const same =
    remote.updatedAt === local.updatedAt &&
    remote.symbols.length === local.symbols.length &&
    remote.symbols.every((s, i) => s === local.symbols[i]);
  return same ? 'same' : 'take';
}
