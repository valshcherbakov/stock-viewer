import { time } from '../format.js';

const PROVIDERS = [
  { id: 'finnhub', name: 'Finnhub', role: 'live prices' },
  { id: 'twelvedata', name: 'Twelve Data', role: 'charts' },
];

function label(state) {
  if (!state) return 'Checking…';
  if (state.ok) return 'Connected';
  return state.configured ? 'Error' : 'Not connected';
}

function details(p, state) {
  if (!state) return `${p.name} (${p.role}): checking connection`;
  const parts = [`${p.name} (${p.role}): ${state.message}`];
  if (state.dailyUsage != null && state.dailyLimit) parts.push(`${state.dailyUsage} of ${state.dailyLimit} daily credits used`);
  if (state.checkedAt) parts.push(`checked ${time(state.checkedAt)}`);
  return parts.join(' · ');
}

/** Green/red pills showing whether each market data provider is connected. */
export default function ConnectionPills({ providers, unreachable }) {
  return (
    <ul className="pills" aria-label="Data connections">
      {PROVIDERS.map((p) => {
        const state = unreachable ? { ok: false, configured: true, message: 'Data server unreachable' } : providers?.[p.id];
        const tone = !state ? 'pending' : state.ok ? 'ok' : 'bad';
        return (
          <li key={p.id} className={`pill pill-${tone}`} title={details(p, state)}>
            <span className="dot" aria-hidden="true" />
            <span className="pill-name">{p.name}</span>
            <span className="pill-state">{label(state)}</span>
            <span className="sr-only">. {details(p, state)}</span>
          </li>
        );
      })}
    </ul>
  );
}
