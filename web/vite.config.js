import { defineConfig } from 'vite';
import * as claude from './api/claude.js';
import * as connect from './api/connect.js';
import * as mcp from './api/mcp/[key].js';
import * as notes from './api/notes.js';
import * as setup from './api/setup.js';
import * as whatsapp from './api/whatsapp.js';

// Runs the Vercel functions in api/ during local development and preview.
const api = {
  name: 'local-api',
  configureServer: ({ middlewares }) => void middlewares.use(serveApi),
  configurePreviewServer: ({ middlewares }) => void middlewares.use(serveApi),
};

async function serveApi(req, res, next) {
  const path = req.url.split('?')[0];
  const routes = {
    '/api/notes': notes,
    '/api/connect': connect,
    '/api/claude': claude,
    '/api/setup': setup,
    '/api/whatsapp': whatsapp,
  };
  const route = path.startsWith('/api/mcp/') ? mcp : routes[path];
  if (!route) return next();
  const handler = route[req.method];
  if (!handler) return res.writeHead(405).end();
  const chunks = await Array.fromAsync(req);
  const headers = Object.entries(req.headers).filter(([, value]) => typeof value === 'string');
  const body = chunks.length ? Buffer.concat(chunks) : undefined;
  const url = `http://${req.headers.host}${req.url}`;
  const response = await handler(new Request(url, { method: req.method, headers, body }));
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(Buffer.from(await response.arrayBuffer()));
}

export default defineConfig({
  plugins: [api],
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    rolldownOptions: { input: ['index.html', 'setup.html', 'privacy.html'] },
  },
});
