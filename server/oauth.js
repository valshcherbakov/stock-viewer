// Sign-in for the MCP server, so only someone who knows a list's sync code can
// use it. Claude's custom connectors sign in with OAuth 2.1: Claude opens our
// sign-in page, the person types their sync code, and Claude gets a token that
// stands for that one list. The token never contains the sync code; the server
// keeps only SHA-256 hashes of codes and tokens in Redis.
//
// Pure helpers only (no network, no Redis); the routes live in server/api.js.

export const SCOPE = 'watchlist';
export const AUTH_CODE_TTL_SECONDS = 5 * 60;
export const ACCESS_TOKEN_TTL_SECONDS = 24 * 3600;
export const REFRESH_TOKEN_TTL_SECONDS = 90 * 24 * 3600;

/** https://host for the request, as the person typed it in Claude (http only for localhost). */
export function publicOrigin(request) {
  const url = new URL(request.url);
  const host = request.headers.get('x-forwarded-host')?.split(',')[0].trim() || request.headers.get('host') || url.host;
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host);
  const proto = local ? request.headers.get('x-forwarded-proto')?.split(',')[0].trim() || url.protocol.replace(':', '') : 'https';
  return `${proto}://${host}`;
}

export const mcpUrl = (origin) => `${origin}/api/mcp`;

/** RFC 9728 protected resource metadata. */
export function protectedResourceMetadata(origin) {
  return {
    resource: mcpUrl(origin),
    authorization_servers: [origin],
    scopes_supported: [SCOPE],
    bearer_methods_supported: ['header'],
    resource_name: 'Stock Viewer watchlist',
  };
}

/** RFC 8414 authorization server metadata. */
export function authorizationServerMetadata(origin) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/api/oauth-authorize`,
    token_endpoint: `${origin}/api/oauth-token`,
    registration_endpoint: `${origin}/api/oauth-register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: [SCOPE],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  };
}

/**
 * Where the sign-in may send the person back to. Only Claude's own callback and
 * a loopback address (Claude Code on the person's computer) are allowed, so a
 * sign-in code can never be sent to another website.
 */
export function allowedRedirect(uri) {
  let u;
  try { u = new URL(uri); } catch { return false; }
  if (u.username || u.password || u.hash) return false;
  if (u.protocol === 'https:' && u.host === 'claude.ai' && u.pathname === '/api/mcp/auth_callback') return true;
  if (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)) return true;
  return false;
}

/** Client ids: from our registration ("mcp_client_…") or a Client ID Metadata Document URL. */
export function validClientId(id) {
  const s = String(id ?? '');
  if (/^mcp_client_[A-Za-z0-9_-]{16,64}$/.test(s)) return true;
  try {
    const u = new URL(s);
    return u.protocol === 'https:' && u.pathname !== '/' && s.length <= 512;
  } catch {
    return false;
  }
}

const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** A random, URL-safe secret with a readable prefix. */
export function randomToken(prefix, bytes = 32) {
  return `${prefix}${b64url(crypto.getRandomValues(new Uint8Array(bytes)))}`;
}

export async function sha256Base64url(text) {
  return b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))));
}

/** PKCE S256: does the verifier match the challenge sent at sign-in? */
export async function pkceMatches(verifier, challenge) {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(String(verifier ?? ''))) return false;
  return (await sha256Base64url(verifier)) === challenge;
}

/** Redis keys: only hashes of secrets are stored. */
export const tokenKey = async (kind, token) => `mcp:${kind}:${await sha256Base64url(token)}`;

/** The authorization request's parameters, or an error message. */
export function parseAuthorizeParams(params) {
  const get = (k) => params.get(k) ?? '';
  const p = {
    clientId: get('client_id'),
    redirectUri: get('redirect_uri'),
    state: get('state'),
    challenge: get('code_challenge'),
    method: get('code_challenge_method'),
    responseType: get('response_type'),
    resource: get('resource'),
    scope: get('scope'),
  };
  if (!allowedRedirect(p.redirectUri)) return { error: 'This sign-in link is not from Claude (unknown redirect address).' };
  if (!validClientId(p.clientId)) return { error: 'Missing or invalid client_id.' };
  if (p.responseType !== 'code') return { error: 'response_type must be code.', redirect: true, p };
  if (p.method !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(p.challenge)) return { error: 'A PKCE S256 code_challenge is required.', redirect: true, p };
  return { p };
}

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** The sign-in page: one field for the sync code. */
export function signInPage({ p, error = '', origin }) {
  const hidden = {
    client_id: p.clientId, redirect_uri: p.redirectUri, state: p.state, code_challenge: p.challenge,
    code_challenge_method: p.method, response_type: p.responseType, resource: p.resource, scope: p.scope,
  };
  const back = new URL(p.redirectUri);
  const to = back.host === 'claude.ai' ? 'Claude (claude.ai)' : `an app on this computer (${back.host})`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Connect your watchlist</title>
<style>
  :root { --bg: #f6f7f9; --card: #fff; --text: #111827; --muted: #4b5563; --border: #d1d5db; --accent: #1d4ed8; --accent-text: #fff; --error: #b42318; }
  @media (prefers-color-scheme: dark) { :root { --bg: #0b1220; --card: #111a2e; --text: #e5e7eb; --muted: #9ca3af; --border: #334155; --accent: #3b82f6; --accent-text: #fff; --error: #f97066; } }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 16px; background: var(--bg); color: var(--text); font: 16px/1.5 Inter, system-ui, -apple-system, sans-serif; }
  main { width: 100%; max-width: 420px; background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 24px; }
  h1 { font-size: 20px; margin: 0 0 8px; }
  p { color: var(--muted); margin: 0 0 16px; }
  label { display: block; font-weight: 600; margin-bottom: 6px; }
  input { width: 100%; min-height: 44px; padding: 8px 12px; font: 18px/1.2 'JetBrains Mono', ui-monospace, monospace; letter-spacing: 1px; text-transform: uppercase; color: var(--text); background: var(--bg); border: 1px solid var(--border); border-radius: 8px; }
  button { width: 100%; min-height: 44px; margin-top: 16px; font: inherit; font-weight: 600; color: var(--accent-text); background: var(--accent); border: 0; border-radius: 8px; cursor: pointer; }
  .error { color: var(--error); font-weight: 600; }
  .small { font-size: 14px; margin-top: 16px; margin-bottom: 0; }
</style>
</head>
<body>
<main>
  <h1>Connect your watchlist</h1>
  <p>${escapeHtml(to)} is asking to read and change your Stock Viewer watchlist. Type your sync code to allow it.</p>
  ${error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : ''}
  <form method="post" action="${escapeHtml(origin)}/api/oauth-authorize">
    ${Object.entries(hidden).map(([k, v]) => `<input type="hidden" name="${k}" value="${escapeHtml(v)}">`).join('\n    ')}
    <label for="sync_code">Sync code</label>
    <input id="sync_code" name="sync_code" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="XXXX-XXXX-XXXX-XXXX" required>
    <button type="submit">Allow</button>
  </form>
  <p class="small">Find the code on the website under Sync. It stays private: only a scrambled copy is stored, and you can disconnect Claude at any time in Claude's settings.</p>
</main>
</body>
</html>`;
}

/** Plain error page for sign-in links that can't be trusted. */
export function errorPage(message) {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Sign-in problem</title></head><body style="font:16px/1.5 system-ui,sans-serif;padding:24px"><h1 style="font-size:20px">Sign-in problem</h1><p>${escapeHtml(message)}</p></body></html>`;
}

/** The URL to send the person back to Claude with (code or error). */
export function redirectBack(redirectUri, params) {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v) u.searchParams.set(k, v);
  return u.toString();
}
