import crypto from 'node:crypto';
import http from 'node:http';
import {
  detectLocalOjRuntimes,
  getLocalOjQueueMetrics,
  judgeProgrammingSubmissionLocal,
  runCodeInSandboxLocal,
} from '../server/services/ojJudge.js';
import type { OjLanguage, OjProblemConfig } from '../shared/types.js';

const MAX_BODY_BYTES = 256 * 1024;

function normalizeLanguage(raw: unknown): OjLanguage {
  if (
    raw === 'cpp' ||
    raw === 'c' ||
    raw === 'javascript' ||
    raw === 'typescript' ||
    raw === 'java'
  ) {
    return raw;
  }
  return 'python3';
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function tokensEqualConstantTime(expected: string, provided: string): boolean {
  const digestA = crypto.createHash('sha256').update(expected, 'utf8').digest();
  const digestB = crypto.createHash('sha256').update(provided, 'utf8').digest();
  return crypto.timingSafeEqual(digestA, digestB);
}

function extractAuthToken(req: http.IncomingMessage): string {
  const headerToken = req.headers['x-oj-token'];
  if (typeof headerToken === 'string' && headerToken.trim()) {
    return headerToken.trim();
  }
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string') {
    const m = authHeader.match(/^Bearer\s+(.+)$/i);
    if (m) return m[1].trim();
  }
  return '';
}

class BodyTooLargeError extends Error {
  constructor() {
    super('Payload exceeds maximum limit');
  }
}

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    req.on('data', (chunk: Buffer) => {
      if (settled) return;
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        settled = true;
        reject(new BodyTooLargeError());
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          resolve(parsed as Record<string, unknown>);
        } else {
          reject(new SyntaxError('JSON root must be an object'));
        }
      } catch (err) {
        reject(err);
      }
    });

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

export function createOjJudgeHttpServer(options?: {
  token?: string;
  version?: string;
}): http.Server {
  const expectedToken = (options?.token ?? process.env.OJ_JUDGE_TOKEN ?? '').trim();
  const version = (options?.version ?? '1.0.0').trim() || '1.0.0';

  return http.createServer(async (req, res) => {
    const urlPath = (req.url || '/').split('?')[0];
    const method = (req.method || 'GET').toUpperCase();

    try {
      if (method === 'GET' && urlPath === '/health') {
        const [runtimes, queue] = await Promise.all([
          detectLocalOjRuntimes(),
          Promise.resolve(getLocalOjQueueMetrics()),
        ]);
        sendJson(res, 200, {
          status: 'ok',
          service: 'kaoshibao-oj',
          version,
          uptimeSec: Math.round(process.uptime()),
          ...queue,
          runtimes,
        });
        return;
      }

      if (urlPath.startsWith('/v1/')) {
        if (expectedToken) {
          const provided = extractAuthToken(req);
          if (!provided || !tokensEqualConstantTime(expectedToken, provided)) {
            sendJson(res, 401, { error: 'Unauthorized OJ token' });
            return;
          }
        }
      }

      if (method === 'POST' && urlPath === '/v1/run') {
        const body = await readJsonBody(req);
        const code = String(body.code ?? '');
        if (code.length > 60_000) {
          sendJson(res, 413, { error: 'Code length exceeds 60KB limit' });
          return;
        }
        const result = await runCodeInSandboxLocal({
          language: normalizeLanguage(body.language),
          code,
          stdin: body.stdin !== undefined ? String(body.stdin) : '',
          timeoutMs: body.timeoutMs !== undefined ? Number(body.timeoutMs) : undefined,
          memoryLimitMb: body.memoryLimitMb !== undefined ? Number(body.memoryLimitMb) : undefined,
          config:
            body.config && typeof body.config === 'object'
              ? (body.config as Partial<OjProblemConfig>)
              : null,
        });
        sendJson(res, 200, { ...result, judgedBy: 'kaoshibao-oj' });
        return;
      }

      if (method === 'POST' && urlPath === '/v1/judge') {
        const body = await readJsonBody(req);
        const userCode = String(body.userCode ?? '');
        if (userCode.length > 60_000) {
          sendJson(res, 413, { error: 'Submission code length exceeds 60KB limit' });
          return;
        }
        const result = await judgeProgrammingSubmissionLocal({
          stem: String(body.stem ?? ''),
          referenceAnswer: String(body.referenceAnswer ?? ''),
          userCode,
          language: normalizeLanguage(body.language),
          maxScore: body.maxScore !== undefined ? Number(body.maxScore) : 10,
          config:
            body.config && typeof body.config === 'object'
              ? (body.config as Partial<OjProblemConfig>)
              : null,
        });
        sendJson(res, 200, { ...result, judgedBy: 'kaoshibao-oj' });
        return;
      }

      sendJson(res, 404, { error: 'Not Found' });
    } catch (err) {
      if (err instanceof BodyTooLargeError) {
        sendJson(res, 413, { error: err.message });
        return;
      }
      if (err instanceof SyntaxError) {
        sendJson(res, 400, { error: 'Malformed JSON body' });
        return;
      }
      console.error('[kaoshibao-oj error]', err);
      sendJson(res, 500, { error: 'Internal OJ judge error' });
    }
  });
}
