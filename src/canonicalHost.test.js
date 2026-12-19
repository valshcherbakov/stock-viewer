import { describe, expect, it } from 'vitest';
import { canonicalUrl } from './canonicalHost.js';

const prod = {
  env: 'production',
  productionHost: 'stock-viewer-sage.vercel.app',
  deploymentHosts: ['stock-viewer-abc123-val.vercel.app', 'stock-viewer-git-main-val.vercel.app'],
};

describe('canonicalUrl', () => {
  it('forwards a production deployment address to the main domain, keeping the path and list', () => {
    expect(canonicalUrl('https://stock-viewer-abc123-val.vercel.app/?list=AAPL,MSFT', prod)).toBe(
      'https://stock-viewer-sage.vercel.app/?list=AAPL,MSFT',
    );
    expect(canonicalUrl('https://stock-viewer-git-main-val.vercel.app/', prod)).toBe('https://stock-viewer-sage.vercel.app/');
  });

  it('stays on the main domain', () => {
    expect(canonicalUrl('https://stock-viewer-sage.vercel.app/?list=AAPL', prod)).toBeNull();
  });

  it('never moves preview deployments, local dev or unknown hosts', () => {
    expect(canonicalUrl('https://stock-viewer-abc123-val.vercel.app/', { ...prod, env: 'preview' })).toBeNull();
    expect(canonicalUrl('http://localhost:5173/', prod)).toBeNull();
    expect(canonicalUrl('https://stock-viewer-other-val.vercel.app/', prod)).toBeNull();
    expect(canonicalUrl('https://stock-viewer-abc123-val.vercel.app/', {})).toBeNull();
  });
});
