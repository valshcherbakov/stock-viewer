import { useState } from 'react';
import { fetchQuotes, fetchStatus } from './api.js';
import { time } from './format.js';
import { useFetch } from './useFetch.js';
import { useWatchlist } from './useWatchlist.js';
import AddTicker from './components/AddTicker.jsx';
import WatchlistTable from './components/WatchlistTable.jsx';
import DetailPanel from './components/DetailPanel.jsx';

const QUOTE_REFRESH_MS = 60_000;

const SOURCE_NAMES = { finnhub: 'Finnhub', twelvedata: 'Twelve Data', sample: 'sample data' };

export default function App() {
  const list = useWatchlist();
  const [range, setRange] = useState('1D');
  const status = useFetch('status', fetchStatus);
  const quotes = useFetch(list.symbols.length ? list.symbols.join(',') : null, () => fetchQuotes(list.symbols), QUOTE_REFRESH_MS);

  const bySymbol = Object.fromEntries((quotes.data?.quotes ?? []).map((q) => [q.symbol, q]));
  const errors = quotes.data?.errors ?? {};
  const selectedQuote = list.selected ? bySymbol[list.selected] : null;
  const usingSample = status.data && (status.data.quotes === 'sample' || status.data.history === 'sample');
  const updatedAt = quotes.data?.quotes?.length ? Math.max(...quotes.data.quotes.map((q) => q.time)) : null;

  return (
    <div className="page">
      <div className="container">
        <header className="header">
          <div className="title">
            <h1>My watchlist</h1>
            <p className="muted">
              {status.data
                ? `Quotes via ${SOURCE_NAMES[status.data.quotes]}, history via ${SOURCE_NAMES[status.data.history]}`
                : 'Connecting to the data server…'}
              {' · Refreshes every 60 s'}
              {updatedAt ? ` · Last price ${time(updatedAt)}` : ''}
            </p>
          </div>
          <AddTicker symbols={list.symbols} onAdd={list.add} />
        </header>

        {usingSample && (
          <p className="notice" role="status">
            Showing sample prices. Add your free API keys to <code>.env</code> (see README) and restart to see real
            market data.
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
            onSelect={list.select}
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
