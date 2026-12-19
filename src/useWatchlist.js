import { useCallback, useEffect, useRef, useState } from 'react';
import { SITE_LIST, fetchSyncedList, saveSyncedList } from './api.js';
import { initialList, reconcile } from './watchlistState.js';

const KEY = 'stock-viewer:watchlist';
const SYNC_KEY = 'stock-viewer:sync-code';
const PULL_MS = 2 * 60_000;
// Same alphabet as the server (no 0/O/1/I so codes are easy to type).
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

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

/** The list to show on launch: this device's last list, else ?list=…, else the defaults.
 * With a sync code, the server's copy replaces it as soon as it arrives. */
function load() {
  return initialList(storage.get(KEY), window.location.search);
}

/** Ask the browser not to clear this site's storage (sync code and list) when space runs low. */
function keepStorage() {
  navigator.storage?.persist?.().catch(() => {});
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
  const [ownCode, setCode] = useState(() => storage.get(SYNC_KEY));
  // The site's own list (SITE_SYNC_CODE on the server), used when this browser has no code.
  const [siteList, setSiteList] = useState(false);
  const code = ownCode || (siteList ? SITE_LIST : null);
  const [sync, setSync] = useState({ status: ownCode ? 'syncing' : 'off', error: null, at: null });
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => saveLocal(state), [state]);

  /** Upload a list; the server stamps it with its own clock, and we keep that stamp. */
  const push = useCallback(async (c, symbols) => {
    setSync((s) => ({ ...s, status: 'syncing' }));
    try {
      const saved = await saveSyncedList(c, symbols);
      // Mark it confirmed, unless the list changed again while this upload ran.
      setState((s) => (s.symbols === symbols ? { ...s, updatedAt: saved.updatedAt, dirty: false } : s));
      setSync({ status: 'synced', error: null, at: Date.now() });
    } catch (err) {
      setSync({ status: 'error', error: err.message, at: null });
    }
  }, []);

  /**
   * Fetch the server copy and show it. Upload ours instead only when this device has an
   * unsaved change or the server has no list for the code (see reconcile).
   */
  const pull = useCallback(
    async (c) => {
      try {
        const remote = await fetchSyncedList(c);
        const local = stateRef.current;
        const action = reconcile(local, remote);
        if (action === 'take') {
          setState((s) =>
            s.dirty
              ? s // the user changed the list while we were fetching; that change uploads next
              : {
                  symbols: remote.symbols,
                  selected: remote.symbols.includes(s.selected) ? s.selected : remote.symbols[0] ?? null,
                  updatedAt: remote.updatedAt,
                  dirty: false,
                },
          );
          setSync({ status: 'synced', error: null, at: Date.now() });
        } else if (action === 'push') {
          await push(c, local.symbols);
        } else {
          setSync({ status: 'synced', error: null, at: Date.now() });
        }
      } catch (err) {
        setSync({ status: 'error', error: err.message, at: null });
      }
    },
    [push],
  );

  // With no code of its own, check once whether the site has one list for every browser.
  useEffect(() => {
    if (ownCode || siteList) return;
    fetchSyncedList(SITE_LIST)
      .then(() => setSiteList(true))
      .catch(() => {}); // 400 or 501: the site has no shared list, so sync stays off
  }, [ownCode, siteList]);

  // While sync is on: pull now, every 2 minutes, and whenever the page comes back into view.
  useEffect(() => {
    if (!code) return undefined;
    keepStorage();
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
    const listChanged = next.symbols !== prev.symbols;
    const marked = { ...next, dirty: Boolean(code) && (prev.dirty || listChanged) };
    stateRef.current = marked;
    setState(marked);
    if (code && listChanged) push(code, marked.symbols);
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
      code: ownCode ? formatSyncCode(ownCode) : null,
      /** True when this browser shows the site's one shared list without a code of its own. */
      siteList: !ownCode && siteList,
      /** Start syncing with a brand-new code; uploads this device's list. */
      create: () => {
        const c = newSyncCode();
        storage.set(SYNC_KEY, c);
        setSync({ status: 'syncing', error: null, at: null });
        push(c, stateRef.current.symbols).then(() => setCode(c));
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
          dirty: false,
        }));
        setSync({ status: 'synced', error: null, at: Date.now() });
        setCode(c);
      },
      /** Stop syncing on this device; keeps the current list here. */
      leave: () => {
        storage.set(SYNC_KEY, null);
        setState((s) => ({ ...s, dirty: false }));
        setCode(null);
        setSync({ status: 'off', error: null, at: null });
      },
    },
  };
}
