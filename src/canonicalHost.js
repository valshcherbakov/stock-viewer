/**
 * Vercel gives every deployment its own address (like stock-viewer-abc123-val.vercel.app).
 * Each address is a separate website to the browser, with its own saved list and sync code,
 * so opening a production deployment from the Vercel dashboard showed the default stocks.
 * For production builds, those per-deployment addresses now forward to the main domain,
 * where the user's list and sync code are saved. Preview (PR) deployments are left alone.
 */

/**
 * The main-domain URL to move to, or null to stay.
 * @param {string} href the current page address
 * @param {{ env?: string, productionHost?: string, deploymentHosts?: string[] }} vercel build-time info
 */
export function canonicalUrl(href, { env, productionHost, deploymentHosts = [] } = {}) {
  if (env !== 'production' || !productionHost) return null;
  const url = new URL(href);
  const host = url.hostname.toLowerCase();
  const main = productionHost.toLowerCase();
  if (host === main || !deploymentHosts.some((h) => h && h.toLowerCase() === host)) return null;
  url.protocol = 'https:';
  url.host = main;
  return url.toString();
}
