import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cookieParser from 'cookie-parser';
import dotenv from 'dotenv';
import { registerRoutes } from './src/server/routes';
import { store } from './src/server/store';
import { attachRealtimeServer } from './src/server/realtime';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.basename(__dirname) === 'dist' ? path.resolve(__dirname, '..') : __dirname;

const app = express();
const PORT = Number(process.env.PORT || 3000);

app.set('trust proxy', 1);
app.set('view engine', 'ejs');
app.set('views', path.join(rootDir, 'views'));

app.use(cookieParser());
app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use('/static', express.static(path.join(rootDir, 'public', 'static')));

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
  await store.initialize();
  const server = http.createServer(app);
  attachRealtimeServer(server);
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`SOCIALYZE server running on http://0.0.0.0:${PORT}`);
  });
}

void start();
