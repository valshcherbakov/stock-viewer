import { useEffect, useState } from 'react';
import { fetchAdvice } from '../api.js';
import { time } from '../format.js';

const ICON = { buy: '▲', hold: '■', sell: '▼' };

/** "Financial adviser" button: on click, a rule-based buy / hold / sell read for one stock. */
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
    return <p className="adviser muted small" role="status">Reading {symbol}’s trend and momentum…</p>;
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
  return (
    <section className="adviser" aria-label={`Adviser read for ${symbol}`}>
      <div className="adviser-head">
        <h3>Adviser</h3>
        <span className={`verdict verdict-${a.verdict}`}>
          <span aria-hidden="true">{ICON[a.verdict]}</span> {a.label}
        </span>
      </div>
      {a.entry && (
        <p className="adviser-entry">
          <strong>When to enter: </strong>
          {a.entry}
        </p>
      )}
      <ul className="adviser-reasons">
        {a.reasons.map((r) => <li key={r}>{r}</li>)}
      </ul>
      <p className="muted small">
        Based on daily prices{a.source === 'sample' ? ' (sample data)' : ''}, as of {time(a.asOf)}. This is an automatic reading of
        chart signals, not financial advice. Nothing can reliably time the market.
      </p>
      <button className="secondary" onClick={() => setState({ status: 'idle' })}>Close</button>
    </section>
  );
}
