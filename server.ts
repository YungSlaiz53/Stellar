import path from 'node:path';
import dotenv from 'dotenv';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { createFarmFundApiApp } from './appFactory';
import { getBitcoinConfig } from './bitcoinService';

dotenv.config();

const PORT = Number(process.env.PORT || 3000);

async function startServer() {
  const app = createFarmFundApiApp();

  // Vite dev middleware or static production build
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const cfg = getBitcoinConfig();
  app.listen(PORT, '0.0.0.0', () => {
    console.log(
      `FarmFund Bitcoin & Lightning Server (${cfg.network}) listening on http://localhost:${PORT}`
    );
  });
}

void startServer();
