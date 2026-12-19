import { useState } from 'react';
import { time } from '../format.js';

const CloudIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
    <path d="M7 18a5 5 0 0 1-.6-9.96A6 6 0 0 1 18 8.5a4.5 4.5 0 0 1-.5 9.5z" />
    <path d="M9.5 13.5l2 2 3.5-3.5" />
  </svg>
);

const LABELS = { off: 'Sync', syncing: 'Syncing…', synced: 'Synced', error: 'Sync error' };

/** Header button that opens the sync panel. */
export function SyncButton({ sync, open, onToggle }) {
  const label = LABELS[sync.status] ?? 'Sync';
  return (
    <button
      type="button"
      className={`theme-toggle sync-button sync-${sync.status}`}
      onClick={onToggle}
      aria-expanded={open}
      aria-controls="sync-panel"
      aria-label={`${label}: sync your list across devices`}
    >
      <CloudIcon />
      <span className="theme-label" aria-hidden="true">{label}</span>
    </button>
  );
}

/** Lets the user create a sync code or enter one from another device. */
export default function SyncPanel({ sync, available, onClose }) {
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  async function join(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await sync.join(draft);
      setDraft('');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(sync.code);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard blocked: the code is still on screen to copy by hand */
    }
  }

  return (
    <section id="sync-panel" className="card sync-panel" aria-label="Sync across devices">
      <div className="sync-head">
        <h2>Sync across devices</h2>
        <button type="button" className="icon" onClick={onClose} aria-label="Close sync panel">
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3 3l10 10M13 3L3 13" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          </svg>
        </button>
      </div>

      {available === false ? (
        <p className="muted">
          Sync isn’t set up on the server yet. Connect a free Upstash Redis database to this project in Vercel
          (Storage → Upstash → Redis), then redeploy. The README has the steps.
        </p>
      ) : sync.code ? (
        <>
          <p className="muted">
            Enter this code on your other devices to keep the same list everywhere. Keep it private: anyone with it can
            see and change your list.
          </p>
          <div className="sync-code-row">
            <code className="sync-code">{sync.code}</code>
            <button type="button" className="secondary" onClick={copy}>
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
          <p className={sync.status === 'error' ? 'error' : 'muted small'} role="status">
            {sync.status === 'error'
              ? `Couldn’t sync: ${sync.error}. Will try again.`
              : sync.status === 'syncing'
                ? 'Syncing…'
                : sync.at
                  ? `Synced at ${time(sync.at)}. Checks for changes every 2 minutes.`
                  : ''}
          </p>
          <button type="button" className="link-button" onClick={sync.leave}>
            Turn off sync on this device
          </button>
        </>
      ) : sync.siteList ? (
        <>
          <p className="muted">
            This site keeps one list for every browser and device, so there is nothing to set up. Changes you make here
            show up everywhere within about 2 minutes.
          </p>
          <p className={sync.status === 'error' ? 'error' : 'muted small'} role="status">
            {sync.status === 'error'
              ? `Couldn’t load the list: ${sync.error}. Will try again.`
              : sync.at
                ? `Up to date at ${time(sync.at)}.`
                : 'Loading…'}
          </p>
        </>
      ) : (
        <div className="sync-options">
          <div className="sync-option">
            <h3>First device</h3>
            <p className="muted">Create a code and save this device’s list under it.</p>
            <button type="button" className="primary" onClick={sync.create} disabled={sync.status === 'syncing'}>
              Create sync code
            </button>
          </div>
          <form className="sync-option" onSubmit={join}>
            <h3>Already have a code?</h3>
            <div className="field">
              <label htmlFor="sync-code">Sync code from your other device</label>
              <input
                id="sync-code"
                value={draft}
                onChange={(e) => {
                  setDraft(e.target.value.toUpperCase());
                  setError('');
                }}
                placeholder="ABCD-EFGH-JKLM-NPQR"
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck="false"
              />
            </div>
            <button type="submit" className="primary" disabled={busy || !draft.trim()}>
              {busy ? 'Connecting…' : 'Use this code'}
            </button>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
          </form>
        </div>
      )}
    </section>
  );
}
