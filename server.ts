import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cookieParser from 'cookie-parser';
import dotenv from 'dotenv';
import { registerRoutes } from './src/server/routes.js';
import { store } from './src/server/store.js';
import { attachRealtimeServer } from './src/server/realtime.js';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function resolveRootDir(): string {
  const candidates = [
    process.cwd(),
    __dirname,
    path.resolve(__dirname, '..'),
    path.resolve(__dirname, '../..'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'views'))) {
      return candidate;
    }
  }
  return path.basename(__dirname) === 'dist' ? path.resolve(__dirname, '..') : __dirname;
}

const rootDir = resolveRootDir();
const app = express();
const PORT = Number(process.env.PORT || 3000);

let initPromise: Promise<void> | null = null;
function ensureStoreReady(): Promise<void> {
  if (!initPromise) {
    initPromise = store.initialize().catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.set('view engine', 'ejs');
app.set('views', path.join(rootDir, 'views'));

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (req.secure || req.headers['x-forwarded-proto'] === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
});

app.use(cookieParser());
app.use(express.urlencoded({ extended: true, limit: '100kb' }));
app.use(express.json({ limit: '100kb' }));
app.use('/static', express.static(path.join(rootDir, 'public', 'static')));

app.use(async (_req, _res, next) => {
  try {
    await ensureStoreReady();
    next();
  } catch (err) {
    next(err);
  }
});

registerRoutes(app);

app.use((err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (
    err &&
    typeof err === 'object' &&
    'type' in err &&
    (err as { type?: string }).type === 'entity.parse.failed'
  ) {
    return res.status(400).send('JSON tidak valid.');
  }
  return next(err);
});

async function start() {
  await ensureStoreReady();
  const server = http.createServer(app);
  attachRealtimeServer(server);
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`SOCIALYZE server running on http://0.0.0.0:${PORT}`);
  });
}

if (!process.env.VERCEL) {
  void start();
}

export { app };
export default app;
