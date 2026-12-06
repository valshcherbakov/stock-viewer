const nf2 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const price = (n) => (n == null || !Number.isFinite(n) ? '—' : nf2.format(n));
export const signed = (n) => (n == null || !Number.isFinite(n) ? '—' : `${n >= 0 ? '+' : '−'}${nf2.format(Math.abs(n))}`);
export const percent = (n) => (n == null || !Number.isFinite(n) ? '—' : `${signed(n)}%`);

export function volume(n) {
  if (!n) return '—';
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(0)}K`;
  return String(n);
}

export const time = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/** Map values to "x,y x,y" SVG points inside a w×h box. */
export function toPoints(values, w, h, pad = 4) {
  if (values.length < 2) return '';
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const span = hi - lo || 1;
  return values
    .map((v, i) => `${((i / (values.length - 1)) * w).toFixed(1)},${(h - pad - ((v - lo) / span) * (h - pad * 2)).toFixed(1)}`)
    .join(' ');
}
