import { useState } from 'react';

const VALID = /^[A-Z][A-Z0-9.-]{0,9}$/;

export default function AddTicker({ symbols, onAdd }) {
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');

  function submit(e) {
    e.preventDefault();
    const symbol = draft.trim().toUpperCase();
    if (!VALID.test(symbol)) return setError('Enter a ticker symbol like GOOGL.');
    if (symbols.includes(symbol)) {
      setDraft('');
      return setError(`${symbol} is already on your watchlist.`);
    }
    onAdd(symbol);
    setDraft('');
    setError('');
  }

  return (
    <form className="add" onSubmit={submit} noValidate>
      <div className="field">
        <label htmlFor="ticker">Add a stock</label>
        <input
          id="ticker"
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value.toUpperCase());
            setError('');
          }}
          placeholder="Ticker, e.g. GOOGL"
          autoComplete="off"
          spellCheck="false"
          aria-invalid={Boolean(error)}
          aria-describedby={error ? 'ticker-error' : undefined}
        />
      </div>
      <button type="submit" className="primary">Add</button>
      {error && (
        <p id="ticker-error" className="error field-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
