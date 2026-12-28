import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApiApp, type CreateAppOptions } from './server/app.ts';

export { createApiApp };
export type { CreateAppOptions };

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = createApiApp();
  const port = Number(process.env.PORT) || 3000;
  const isProd = process.env.NODE_ENV === 'production';
  const distDir = path.resolve(__dirname, 'dist');

  if (!isProd) {
    const { createServer } = await import('vite');
    const vite = await createServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    // Vite 8's /@vite/client still invokes transport.connect() unconditionally even when hmr/ws are false.
    // Skip only that call so the preview never logs WebSocket errors while keeping all client exports intact.
    app.get('/@vite/client', async (req, res, next) => {
      try {
        const result = await vite.transformRequest(req.originalUrl);
        const connectNeedle = 'transport.connect(createHMRHandler(handleMessage));';
        const sendNeedle = 'else throw new SendBeforeConnectError("send was called before connect");';
        if (!result?.code || !result.code.includes(connectNeedle)) {
          next();
          return;
        }
        const patched = result.code
          .replace(connectNeedle, '/* HMR WebSocket disabled in server.ts */')
          .replace(sendNeedle, 'else return; /* HMR disabled in server.ts */');
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.send(patched);
      } catch {
        next();
      }
    });
    app.use(vite.middlewares);
  } else if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.use((req, res, next) => {
      if (req.method === 'GET' || req.method === 'HEAD') {
        const indexFile = path.join(distDir, 'index.html');
        if (fs.existsSync(indexFile)) {
          res.sendFile(indexFile);
          return;
        }
      }
      next();
    });
  } else {
    app.use((_req, res) => {
      res.status(503).send('Application build not found. Run npm run build first.');
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`Yankho Life OS listening on http://0.0.0.0:${port}`);
  });
}

// Only start HTTP listener when executed directly as entrypoint (not imported in tests)
const isDirectEntry =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectEntry) {
  startServer().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}
