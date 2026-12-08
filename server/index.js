// Local server: runs the API (server/api.js) on PORT, and in production mode
// (`npm run build && npm start`) also serves the built app from dist/.
// On Vercel this file is not used: api/index.js serves the API and Vercel serves dist/.

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
if (existsSync(join(root, '.env'))) process.loadEnvFile(join(root, '.env'));

const { handleApiRequest } = await import('./api.js');
const PORT = Number(process.env.PORT) || 8787;

const dist = join(root, 'dist');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

async function serveStatic(url, res) {
  const rel = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, '');
  let file = join(dist, rel);
  if (!file.startsWith(dist) || !existsSync(file) || rel === '') file = join(dist, 'index.html');
  try {
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' });
    res.end(data);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found. Run `npm run dev` for development, or `npm run build` before `npm start`.');
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const isApi = url.pathname.startsWith('/api/') || url.pathname.startsWith('/.well-known/oauth-');
  if (!isApi) return serveStatic(url, res);
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = chunks.length ? Buffer.concat(chunks) : undefined;
  const response = await handleApiRequest(new Request(url, { method: req.method, headers: req.headers, body }));
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(await response.text());
});

server.listen(PORT, () => {
  console.log(`API server on http://localhost:${PORT}`);
  console.log(`  quotes:  ${process.env.FINNHUB_API_KEY ? 'Finnhub' : 'sample data (set FINNHUB_API_KEY in .env)'}`);
  console.log(`  history: ${process.env.TWELVE_DATA_API_KEY ? 'Twelve Data' : 'sample data (set TWELVE_DATA_API_KEY in .env)'}`);
});
