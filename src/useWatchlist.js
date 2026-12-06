import { useEffect, useState } from 'react';

const KEY = 'stock-viewer:watchlist';
const DEFAULT = ['AAPL', 'MSFT', 'NVDA', 'TSLA', 'AMZN'];
const VALID = /^[A-Z][A-Z0-9.-]{0,9}$/;

function parseList(raw) {
  const out = [];
  for (const part of String(raw ?? '').split(',')) {
    const s = part.trim().toUpperCase();
    if (VALID.test(s) && !out.includes(s)) out.push(s);
  }
  return out;
}

function readStorage() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY));
    if (Array.isArray(saved?.symbols)) return saved;
  } catch {
    /* storage blocked or broken */
  }
  return null;
}

/**
 * Where the list comes from, in order: the page address (?list=AAPL,MSFT, so a
 * bookmark or home-screen icon keeps it), then this browser's storage, then the defaults.
 */
function load() {
  const fromUrl = parseList(new URLSearchParams(window.location.search).get('list'));
  const stored = readStorage();
  if (fromUrl.length) {
    const selected = stored?.selected && fromUrl.includes(stored.selected) ? stored.selected : fromUrl[0];
    return { symbols: fromUrl, selected };
  }
  if (stored) return { symbols: stored.symbols, selected: stored.selected ?? stored.symbols[0] ?? null };
  return { symbols: DEFAULT, selected: DEFAULT[0] };
}

function save(state) {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    /* private browsing can block storage; the address still keeps the list */
  }
  const url = new URL(window.location.href);
  if (state.symbols.length) url.searchParams.set('list', state.symbols.join(','));
  else url.searchParams.delete('list');
  // Keep commas readable in the address bar.
  const next = url.toString().replace(/%2C/gi, ',');
  if (next !== window.location.href) window.history.replaceState(null, '', next);
}

/** Watchlist symbols and the selected one, saved in this browser and in the page address. */
export function useWatchlist() {
  const [state, setState] = useState(load);

  useEffect(() => {
    save(state);
  }, [state]);

  return {
    symbols: state.symbols,
    selected: state.selected,
    select: (symbol) => setState((s) => ({ ...s, selected: symbol })),
    add: (symbol) => setState((s) => (s.symbols.includes(symbol) ? s : { symbols: [...s.symbols, symbol], selected: symbol })),
    remove: (symbol) =>
      setState((s) => {
        const symbols = s.symbols.filter((x) => x !== symbol);
        return { symbols, selected: s.selected === symbol ? symbols[0] ?? null : s.selected };
      }),
  };
}
