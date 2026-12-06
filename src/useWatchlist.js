import { useEffect, useState } from 'react';

const KEY = 'stock-viewer:watchlist';
const DEFAULT = ['AAPL', 'MSFT', 'NVDA', 'TSLA', 'AMZN'];

function load() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY));
    if (Array.isArray(saved?.symbols)) return saved;
  } catch {
    /* ignore broken storage */
  }
  return { symbols: DEFAULT, selected: DEFAULT[0] };
}

/** Watchlist symbols and the selected one, saved in this browser. */
export function useWatchlist() {
  const [state, setState] = useState(load);

  useEffect(() => {
    localStorage.setItem(KEY, JSON.stringify(state));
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
