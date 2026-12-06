import { fetchDetails, fetchHistory } from '../api.js';
import { percent, price, signed, toPoints } from '../format.js';
import { useFetch } from '../useFetch.js';
import AdviserPanel from './AdviserPanel.jsx';

const RANGES = ['1D', '1W', '1M', '1Y'];
const RANGE_NAMES = { '1D': 'the last day', '1W': 'the last week', '1M': 'the last month', '1Y': 'the last year' };

function Chart({ points, up, label }) {
  if (!points || points.length < 2) return <div className="chart chart-empty">No chart data</div>;
  const line = toPoints(points.map((p) => p.c), 400, 160);
  return (
    <svg className="chart" viewBox="0 0 400 160" preserveAspectRatio="none" role="img" aria-label={label}>
      <polygon points={`0,160 ${line} 400,160`} className={up ? 'up-fill' : 'down-fill'} />
      <polyline points={line} className={up ? 'up-stroke' : 'down-stroke'} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export default function DetailPanel({ symbol, quote, error, range, onRange }) {
  const details = useFetch(symbol, () => fetchDetails(symbol));
  const hist = useFetch(`${symbol}:${range}`, () => fetchHistory(symbol, range), null, { keepPrevious: false });
  const up = (quote?.change ?? 0) >= 0;
  const pts = hist.data?.points;
  const rangeUp = pts?.length > 1 ? pts[pts.length - 1].c >= pts[0].c : up;
  const rangePct = pts?.length > 1 ? ((pts[pts.length - 1].c - pts[0].c) / pts[0].c) * 100 : null;

  const stats = [
    ['Open', quote?.open],
    ['Prev close', quote?.prevClose],
    ['Day high', quote?.high],
    ['Day low', quote?.low],
    ['52-wk high', details.data?.week52High],
    ['52-wk low', details.data?.week52Low],
  ];

  return (
    <aside id="detail" className="card detail" aria-label={`${symbol} details`}>
      <div>
        <p className="muted small">{details.data?.name ?? quote?.name ?? ' '}</p>
        <h2>{symbol}</h2>
      </div>
      {error ? (
        <p className="error">{error}</p>
      ) : (
        <div className="big-price">
          <span className="num big">{price(quote?.price)}</span>
          {quote && (
            <span className={`num ${up ? 'up' : 'down'}`}>
              {up ? '▲ ' : '▼ '}
              {signed(quote.change)} ({percent(quote.changePercent)})
            </span>
          )}
        </div>
      )}
      <div className="segmented" role="group" aria-label="Chart range">
        {RANGES.map((r) => (
          <button key={r} aria-pressed={r === range} onClick={() => onRange(r)}>
            {r}
          </button>
        ))}
      </div>
      {pts ? (
        <>
          <Chart points={pts} up={rangeUp} label={`${symbol} price, ${range} range`} />
          {rangePct != null && (
            <p className={`num small ${rangeUp ? 'up' : 'down'}`}>
              {rangeUp ? '▲ ' : '▼ '}
              {percent(rangePct)} over {RANGE_NAMES[range]}
            </p>
          )}
        </>
      ) : hist.error ? (
        <div className="chart chart-empty" role="alert">
          <span>
            Couldn’t load the {range} chart: {hist.error}
            <br />
            Trying again in {hist.retryInSec} s.
          </span>
        </div>
      ) : (
        <div className="chart chart-empty" role="status">Loading {range} chart…</div>
      )}
      <dl className="stats">
        {stats.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd className="num">{price(v)}</dd>
          </div>
        ))}
      </dl>
      <AdviserPanel symbol={symbol} />
    </aside>
  );
}
