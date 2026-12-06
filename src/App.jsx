import { useState } from 'react';
import { fetchQuotes, fetchStatus } from './api.js';
import { time } from './format.js';
import { useFetch } from './useFetch.js';
import { useWatchlist } from './useWatchlist.js';
import { useTheme } from './useTheme.js';
import AddTicker from './components/AddTicker.jsx';
import WatchlistTable from './components/WatchlistTable.jsx';
import DetailPanel from './components/DetailPanel.jsx';
import ConnectionPills from './components/ConnectionPills.jsx';
import ThemeToggle from './components/ThemeToggle.jsx';
import SyncPanel, { SyncButton } from './components/SyncPanel.jsx';

const QUOTE_REFRESH_MS = 60_000;
const STATUS_REFRESH_MS = 5 * 60_000;

export default function App() {
  const list = useWatchlist();
  const theme = useTheme();
  const [range, setRange] = useState('1D');
  const [syncOpen, setSyncOpen] = useState(false);
  const status = useFetch('status', fetchStatus, STATUS_REFRESH_MS);
  const quotes = useFetch(list.symbols.length ? list.symbols.join(',') : null, () => fetchQuotes(list.symbols), QUOTE_REFRESH_MS);

  const bySymbol = Object.fromEntries((quotes.data?.quotes ?? []).map((q) => [q.symbol, q]));
  const errors = quotes.data?.errors ?? {};
  const selectedQuote = list.selected ? bySymbol[list.selected] : null;
  const usingSample = status.data && (status.data.quotes === 'sample' || status.data.history === 'sample');
  // On narrow screens the detail panel sits under the list, so bring it into view.
  const selectStock = (symbol) => {
    list.select(symbol);
    if (window.matchMedia('(max-width: 900px)').matches) {
      requestAnimationFrame(() => document.getElementById('detail')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    }
  };
  const updatedAt = quotes.data?.quotes?.length ? Math.max(...quotes.data.quotes.map((q) => q.time)) : null;

  return (
    <div className="page">
      <div className="container">
        <header className="header">
          <div className="title">
            <div className="title-row">
              <h1>My watchlist</h1>
              <div className="header-buttons">
                <SyncButton sync={list.sync} open={syncOpen} onToggle={() => setSyncOpen((o) => !o)} />
                <ThemeToggle theme={theme.theme} onToggle={theme.toggle} />
              </div>
            </div>
            <ConnectionPills providers={status.data?.providers} unreachable={Boolean(status.error) && !status.data} />
            <p className="muted">
              Refreshes every 60 s
              {updatedAt ? ` · Last price ${time(updatedAt)}` : ''}
            </p>
          </div>
          <AddTicker symbols={list.symbols} onAdd={list.add} />
        </header>

        {syncOpen && <SyncPanel sync={list.sync} available={status.data?.sync} onClose={() => setSyncOpen(false)} />}

        {usingSample && (
          <p className="notice" role="status">
            Showing sample prices. To see real market data, add your API keys in Vercel (Settings → Environment
            Variables, then redeploy), or in <code>.env</code> when running locally.
          </p>
        )}
        {status.error && (
          <p className="error" role="alert">
            Can’t reach the data server. Is <code>npm run dev</code> running?
          </p>
        )}
        {quotes.error && !status.error && (
          <p className="error" role="alert">Couldn’t refresh prices: {quotes.error}</p>
        )}

        <div className="layout">
          <WatchlistTable
            symbols={list.symbols}
            quotes={bySymbol}
            errors={errors}
            loading={quotes.loading && !quotes.data}
            selected={list.selected}
            onSelect={selectStock}
            onRemove={list.remove}
          />
          {list.selected && (
            <DetailPanel
              key={list.selected}
              symbol={list.selected}
              quote={selectedQuote}
              error={errors[list.selected]}
              range={range}
              onRange={setRange}
            />
          )}
        </div>
      </div>
    </div>
  );
}
