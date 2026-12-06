import { fetchHistory } from '../api.js';
import { percent, price, signed, toPoints, volume } from '../format.js';
import { useFetch } from '../useFetch.js';

// Sparklines cost one Twelve Data call per stock, so they refresh slowly to stay
// inside the free 8 calls/min and 800 calls/day.
const SPARK_REFRESH_MS = 15 * 60_000;

function Sparkline({ points, up }) {
  const line = points?.length ? toPoints(points.map((p) => p.c), 120, 32) : '';
  return (
    <svg className="spark" width="120" height="32" viewBox="0 0 120 32" preserveAspectRatio="none" aria-hidden="true">
      {line ? <polyline points={line} className={up ? 'up-stroke' : 'down-stroke'} /> : <line x1="0" y1="16" x2="120" y2="16" className="placeholder-stroke" />}
    </svg>
  );
}

function Row({ symbol, quote, error, selected, onSelect, onRemove }) {
  const day = useFetch(`${symbol}:1D`, () => fetchHistory(symbol, '1D'), SPARK_REFRESH_MS);
  const up = (quote?.change ?? 0) >= 0;
  return (
    <tr className={selected ? 'row selected' : 'row'}>
      <td className="c-sym">
        <button className="sym" onClick={() => onSelect(symbol)} aria-pressed={selected}>
          <span className="ticker">{symbol}</span>
          <span className="name">{error ? error : quote?.name ?? 'Loading…'}</span>
        </button>
      </td>
      <td className="c-price num right">{price(quote?.price)}</td>
      <td className={`c-change num right ${quote ? (up ? 'up' : 'down') : ''}`}>
        {quote ? (
          <>
            <span className="chg-abs">
              {up ? '▲ ' : '▼ '}
              {signed(quote.change)}
            </span>
            <span className="chg-pct">
              <span className="arrow-m" aria-hidden="true">{up ? '▲ ' : '▼ '}</span>
              {percent(quote.changePercent)}
            </span>
          </>
        ) : (
          '—'
        )}
      </td>
      <td className="c-spark">
        <Sparkline points={day.data?.points} up={up} />
      </td>
      <td className="c-vol num right muted">{volume(day.data?.dayVolume)}</td>
      <td className="c-remove right">
        <button className="icon" onClick={() => onRemove(symbol)} aria-label={`Remove ${symbol}`}>
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3 3l10 10M13 3L3 13" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          </svg>
        </button>
      </td>
    </tr>
  );
}

export default function WatchlistTable({ symbols, quotes, errors, loading, selected, onSelect, onRemove }) {
  return (
    <section className="card table-card" aria-label="Watchlist">
      <div className="scroll-x">
        <table>
          <thead>
            <tr>
              <th scope="col">Symbol</th>
              <th scope="col" className="right">Price</th>
              <th scope="col" className="right">Change</th>
              <th scope="col">Today</th>
              <th scope="col" className="right">Volume</th>
              <th scope="col"><span className="sr-only">Remove</span></th>
            </tr>
          </thead>
          <tbody>
            {symbols.map((s) => (
              <Row
                key={s}
                symbol={s}
                quote={quotes[s]}
                error={errors[s]}
                selected={s === selected}
                onSelect={onSelect}
                onRemove={onRemove}
              />
            ))}
          </tbody>
        </table>
      </div>
      {symbols.length === 0 && <p className="empty">Your watchlist is empty. Add a ticker above to start.</p>}
      {loading && symbols.length > 0 && <p className="sr-only" role="status">Loading prices…</p>}
    </section>
  );
}
