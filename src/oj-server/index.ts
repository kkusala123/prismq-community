import { detectLocalOjRuntimes } from '../server/services/ojJudge.js';
import { createOjJudgeHttpServer } from './server.js';

const port = Math.max(1, Number(process.env.OJ_PORT || 3080) || 3080);
const host = (process.env.OJ_HOST || '0.0.0.0').trim() || '0.0.0.0';
const token = (process.env.OJ_JUDGE_TOKEN || '').trim();

const server = createOjJudgeHttpServer({ token });

server.listen(port, host, () => {
  void detectLocalOjRuntimes(true).then((runtimes) => {
    const enabledLangs = Object.entries(runtimes)
      .filter(([, info]) => info?.available)
      .map(([lang, info]) => `${lang}(${info?.binary})`)
      .join(', ');
    console.log(
      `[kaoshibao-oj] listening on http://${host}:${port} | tokenAuth=${token ? 'enabled' : 'disabled'} | runtimes=${enabledLangs || 'none'}`
    );
  });
});

function shutdown(signal: string): void {
  console.log(`[kaoshibao-oj] received ${signal}, closing server...`);
  server.close(() => {
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 5000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
