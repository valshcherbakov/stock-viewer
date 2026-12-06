import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchSyncedList, saveSyncedList } from './api.js';

const KEY = 'stock-viewer:watchlist';
const SYNC_KEY = 'stock-viewer:sync-code';
const DEFAULT = ['AAPL', 'MSFT', 'NVDA', 'TSLA', 'AMZN'];
const VALID = /^[A-Z][A-Z0-9.-]{0,9}$/;
const PULL_MS = 2 * 60_000;
// Same alphabet as the server (no 0/O/1/I so codes are easy to type).
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function parseList(raw) {
  const out = [];
  for (const part of String(raw ?? '').split(',')) {
    const s = part.trim().toUpperCase();
    if (VALID.test(s) && !out.includes(s)) out.push(s);
  }
  return out;
}

const storage = {
  get(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      if (value == null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    } catch {
      /* private browsing can block storage */
    }
  },
};

/** 16 random characters shown as XXXX-XXXX-XXXX-XXXX. */
export function newSyncCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const chars = Array.from(bytes, (b) => ALPHABET.at(b % 32)).join('');
  return chars.match(/.{4}/g).join('-');
}

export function formatSyncCode(raw) {
  const s = String(raw ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return s.match(/.{1,4}/g)?.join('-') ?? '';
}

function readStored() {
  try {
    const saved = JSON.parse(storage.get(KEY));
    if (Array.isArray(saved?.symbols)) return saved;
  } catch {
    /* broken storage */
  }
  return null;
}

/**
 * Where the list comes from on load: the page address (?list=…), then this
 * browser's storage, then the defaults. With sync on, the server copy then wins.
 */
function load() {
  const fromUrl = parseList(new URLSearchParams(window.location.search).get('list'));
  const stored = readStored();
  const updatedAt = stored?.updatedAt ?? 0;
  if (fromUrl.length) {
    const selected = stored?.selected && fromUrl.includes(stored.selected) ? stored.selected : fromUrl[0];
    return { symbols: fromUrl, selected, updatedAt };
  }
  if (stored) return { symbols: stored.symbols, selected: stored.selected ?? stored.symbols[0] ?? null, updatedAt };
  return { symbols: DEFAULT, selected: DEFAULT[0], updatedAt: 0 };
}

function saveLocal(state) {
  storage.set(KEY, JSON.stringify(state));
  const url = new URL(window.location.href);
  if (state.symbols.length) url.searchParams.set('list', state.symbols.join(','));
  else url.searchParams.delete('list');
  const next = url.toString().replace(/%2C/gi, ',');
  if (next !== window.location.href) window.history.replaceState(null, '', next);
}

/**
 * Watchlist symbols and the selected one. Saved in this browser and the page
 * address; with a sync code, also kept in step with the user's other devices.
 */
export function useWatchlist() {
  const [state, setState] = useState(load);
  const [code, setCode] = useState(() => storage.get(SYNC_KEY));
  const [sync, setSync] = useState({ status: code ? 'syncing' : 'off', error: null, at: null });
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => saveLocal(state), [state]);

  const push = useCallback(async (c, symbols, updatedAt) => {
    setSync((s) => ({ ...s, status: 'syncing' }));
    try {
      await saveSyncedList(c, symbols, updatedAt);
      setSync({ status: 'synced', error: null, at: Date.now() });
    } catch (err) {
      setSync({ status: 'error', error: err.message, at: null });
    }
  }, []);

  /** Fetch the server copy; take it if newer, upload ours if the server has none or older. */
  const pull = useCallback(
    async (c, { preferServer = false } = {}) => {
      try {
        const remote = await fetchSyncedList(c);
        const local = stateRef.current;
        if (remote.symbols && (preferServer || remote.updatedAt > local.updatedAt)) {
          setState((s) => ({
            symbols: remote.symbols,
            selected: remote.symbols.includes(s.selected) ? s.selected : remote.symbols[0] ?? null,
            updatedAt: remote.updatedAt,
          }));
          setSync({ status: 'synced', error: null, at: Date.now() });
        } else if (!remote.symbols || remote.updatedAt < local.updatedAt) {
          await push(c, local.symbols, local.updatedAt || Date.now());
        } else {
          setSync({ status: 'synced', error: null, at: Date.now() });
        }
      } catch (err) {
        setSync({ status: 'error', error: err.message, at: null });
      }
    },
    [push],
  );

  // While sync is on: pull now, every 2 minutes, and whenever the page comes back into view.
  useEffect(() => {
    if (!code) return undefined;
    pull(code);
    const id = setInterval(() => document.visibilityState === 'visible' && pull(code), PULL_MS);
    const onVisible = () => document.visibilityState === 'visible' && pull(code);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [code, pull]);

  /** Apply a user change to the list and upload it when sync is on. */
  const change = (fn) => {
    const prev = stateRef.current;
    const next = fn(prev);
    if (next === prev) return;
    const stamped = { ...next, updatedAt: Date.now() };
    setState(stamped);
    if (code && stamped.symbols !== prev.symbols) push(code, stamped.symbols, stamped.updatedAt);
  };

  return {
    symbols: state.symbols,
    selected: state.selected,
    select: (symbol) => setState((s) => ({ ...s, selected: symbol })),
    add: (symbol) => change((s) => (s.symbols.includes(symbol) ? s : { ...s, symbols: [...s.symbols, symbol], selected: symbol })),
    remove: (symbol) =>
      change((s) => {
        const symbols = s.symbols.filter((x) => x !== symbol);
        return { ...s, symbols, selected: s.selected === symbol ? symbols[0] ?? null : s.selected };
      }),
    sync: {
      ...sync,
      code: code ? formatSyncCode(code) : null,
      /** Start syncing with a brand-new code; uploads this device's list. */
      create: () => {
        const c = newSyncCode();
        storage.set(SYNC_KEY, c);
        setSync({ status: 'syncing', error: null, at: null });
        const local = stateRef.current;
        const updatedAt = Date.now();
        setState({ ...local, updatedAt });
        push(c, local.symbols, updatedAt).then(() => setCode(c));
      },
      /** Join an existing code from another device; its saved list replaces this one. */
      join: async (raw) => {
        const c = formatSyncCode(raw);
        const plain = c.replace(/-/g, '');
        if (plain.length < 16 || [...plain].some((ch) => !ALPHABET.includes(ch))) {
          throw new Error('That isn’t a valid code. A sync code has 16 letters and numbers, like ABCD-EFGH-JKLM-NPQR (no 0, O, 1 or I).');
        }
        const remote = await fetchSyncedList(c);
        if (!remote.symbols) throw new Error('No list is saved under that code. Check it and try again.');
        storage.set(SYNC_KEY, c);
        setState((s) => ({
          symbols: remote.symbols,
          selected: remote.symbols.includes(s.selected) ? s.selected : remote.symbols[0] ?? null,
          updatedAt: remote.updatedAt,
        }));
        setSync({ status: 'synced', error: null, at: Date.now() });
        setCode(c);
      },
      /** Stop syncing on this device; keeps the current list here. */
      leave: () => {
        storage.set(SYNC_KEY, null);
        setCode(null);
        setSync({ status: 'off', error: null, at: null });
      },
    },
  };
}
