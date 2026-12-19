import { useEffect, useState } from 'react';
import { fetchAdvice } from '../api.js';
import { time } from '../format.js';

const ICON = { buy: '▲', hold: '■', sell: '▼' };
const LEAN = {
  1: { cls: 'buy', icon: '▲', text: 'Positive' },
  0: { cls: 'hold', icon: '■', text: 'Neutral' },
  [-1]: { cls: 'sell', icon: '▼', text: 'Negative' },
};
const TREND_LEAN = { buy: 1, hold: 0, sell: -1 };
const TONE = {
  1: { cls: 'up', icon: '▲', label: 'Upbeat headline' },
  0: { cls: 'flat', icon: '■', label: 'Neutral headline' },
  [-1]: { cls: 'down', icon: '▼', label: 'Worrying headline' },
};

/** Small badge for one part of the read: never colour alone, always icon + word. */
function Lean({ lean, verdict }) {
  const l = LEAN[verdict ? TREND_LEAN[verdict] : lean];
  if (!l) return null;
  return (
    <span className={`lean verdict-${l.cls}`}>
      <span aria-hidden="true">{l.icon}</span> {l.text}
    </span>
  );
}

/**
 * "Financial adviser" button: on click, a rule-based buy / hold / sell read for one stock,
 * from its price trend plus earnings, valuation, analyst ratings and news.
 */
export default function AdviserPanel({ symbol }) {
  const [state, setState] = useState({ status: 'idle' });

  // A new stock starts closed again, so an old read never shows under a new symbol.
  useEffect(() => setState({ status: 'idle' }), [symbol]);

  async function run() {
    setState({ status: 'loading' });
    try {
      setState({ status: 'done', data: await fetchAdvice(symbol) });
    } catch (err) {
      setState({ status: 'error', message: err.message });
    }
  }

  if (state.status === 'idle') {
    return (
      <button className="secondary adviser-button" onClick={run}>
        Financial adviser
      </button>
    );
  }
  if (state.status === 'loading') {
    return <p className="adviser muted small" role="status">Reading {symbol}’s trend, earnings, valuation and news…</p>;
  }
  if (state.status === 'error') {
    return (
      <div className="adviser" role="alert">
        <p className="error">Couldn’t get the adviser read: {state.message}</p>
        <button className="secondary" onClick={run}>Try again</button>
      </div>
    );
  }

  const a = state.data;
  const f = a.fundamentals;
  const t = a.trend;
  return (
    <section className="adviser" aria-label={`Adviser read for ${symbol}`}>
      <div className="adviser-head">
        <h3>Adviser</h3>
        <span className={`verdict verdict-${a.overall.verdict}`}>
          <span aria-hidden="true">{ICON[a.overall.verdict]}</span> {a.overall.label}
        </span>
      </div>
      {a.overall.summary && <p className="adviser-summary">{a.overall.summary}</p>}
      {f?.earningsSoon && (
        <p className="adviser-alert" role="note">
          <strong>Heads up: </strong>
          {f.earningsSoon.note}
        </p>
      )}
      {t?.entry && (
        <p className="adviser-entry">
          <strong>When to enter: </strong>
          {t.entry}
        </p>
      )}

      <div className="adviser-part">
        <h4>
          Price trend <Lean verdict={t?.verdict} />
        </h4>
        {t ? (
          <ul className="adviser-reasons">
            {t.reasons.map((r) => <li key={r}>{r}</li>)}
          </ul>
        ) : (
          <p className="muted small">Not available right now ({a.trendError}). Try again in a minute.</p>
        )}
      </div>

      {f?.parts.map((p) => (
        <div className="adviser-part" key={p.key}>
          <h4>
            {p.title} <Lean lean={p.lean} />
          </h4>
          <p className="adviser-part-summary">{p.summary}</p>
          {p.details.length > 0 && (
            <ul className="adviser-reasons">
              {p.details.map((d) => <li key={d}>{d}</li>)}
            </ul>
          )}
          {p.key === 'news' && f.headlines.length > 0 && (
            <ul className="adviser-news">
              {f.headlines.map((h) => (
                <li key={h.headline}>
                  <span className={`tone tone-${TONE[h.tone].cls}`} aria-label={TONE[h.tone].label} title={TONE[h.tone].label}>
                    {TONE[h.tone].icon}
                  </span>
                  <span>
                    {h.url ? <a href={h.url} target="_blank" rel="noopener noreferrer">{h.headline}</a> : h.headline}
                    {h.source && <span className="muted small"> · {h.source}</span>}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      ))}

      <p className="muted small">
        Price trend from daily prices{t?.source === 'sample' ? ' (sample data)' : ''}; earnings, valuation, analyst ratings and news
        from Finnhub{f?.source === 'sample' ? ' (sample data)' : ''}{f?.source === 'unavailable' ? ' (not available right now)' : ''}, as of {time(a.asOf)}.
        News tone is a simple keyword count, not a reading of the articles. This is an automatic, rule-based reading, not financial
        advice. Nothing can reliably time the market.
      </p>
      <button className="secondary" onClick={() => setState({ status: 'idle' })}>Close</button>
    </section>
  );
}
