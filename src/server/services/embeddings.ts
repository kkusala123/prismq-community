import crypto from 'node:crypto';
import type { DbClient } from '../db/client.js';
import {
  nativeBatchCosineTopK,
  nativeClusterVectorsGreedy,
  nativeCosineSimilarityNormalized,
  nativeNormalizeVectorL2,
} from './nativeAccel.js';
import {
  QUESTION_TYPE_LABELS,
  type EmbeddingConfigPublic,
  type EmbeddingIndexStatus,
  type QuestionItem,
  type QuestionOption,
  type QuestionType,
  type SimilarQuestionItem,
  type WeaknessClusterItem,
} from '../../shared/types.js';

export interface StoredEmbeddingConfig {
  enabled: boolean;
  baseUrl: string;
  apiKey: string;
  model: string;
}

export type EmbeddingRunner = (params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  inputs: string[];
  timeoutMs: number;
}) => Promise<number[][]>;

const EMBEDDING_SETTINGS_KEY = 'embedding_config';
const DEFAULT_EMBEDDING_BASE_URL = 'http://127.0.0.1:8788/v1';
const DEFAULT_EMBEDDING_MODEL = 'bge-m3';
const EMBEDDING_BATCH_SIZE = 32;

let embeddingRunnerForTesting: EmbeddingRunner | null = null;

interface IndexRunState {
  running: boolean;
  processedInCurrentRun: number;
  totalInCurrentRun: number;
  lastError: string | null;
}

const indexRunState: IndexRunState = {
  running: false,
  processedInCurrentRun: 0,
  totalInCurrentRun: 0,
  lastError: null,
};

export function setEmbeddingRunnerForTesting(runner: EmbeddingRunner | null): void {
  embeddingRunnerForTesting = runner;
}

export function maskSecretKey(raw: string): string {
  const s = raw.trim();
  if (!s) return '';
  if (s.length <= 8) return '****';
  return `${s.slice(0, 4)}****${s.slice(-4)}`;
}

export function normalizeEmbeddingBaseUrl(raw: string): string {
  let u = raw.trim().replace(/\/+$/, '');
  if (!u) return DEFAULT_EMBEDDING_BASE_URL;
  u = u.replace(/\/embeddings$/i, '');
  if (!u.toLowerCase().endsWith('/v1') && !/\/v\d+$/i.test(u)) {
    u = `${u}/v1`;
  }
  return u;
}

export async function getStoredEmbeddingConfig(db: DbClient): Promise<StoredEmbeddingConfig> {
  const { rows } = await db.query<{ value: unknown }>(
    `SELECT value FROM system_settings WHERE key = $1`,
    [EMBEDDING_SETTINGS_KEY]
  );
  const raw = (rows[0]?.value && typeof rows[0].value === 'object' ? rows[0].value : {}) as Record<
    string,
    unknown
  >;
  const enabled = Boolean(raw.enabled);
  const baseUrl = normalizeEmbeddingBaseUrl(
    typeof raw.baseUrl === 'string' && raw.baseUrl.trim() ? raw.baseUrl : DEFAULT_EMBEDDING_BASE_URL
  );
  const apiKey = typeof raw.apiKey === 'string' ? raw.apiKey.trim() : '';
  const model =
    typeof raw.model === 'string' && raw.model.trim() ? raw.model.trim() : DEFAULT_EMBEDDING_MODEL;
  return { enabled, baseUrl, apiKey, model };
}

export function toPublicEmbeddingConfig(cfg: StoredEmbeddingConfig): EmbeddingConfigPublic {
  return {
    enabled: cfg.enabled,
    baseUrl: cfg.baseUrl,
    model: cfg.model,
    hasApiKey: cfg.apiKey.length > 0,
    apiKeyMasked: maskSecretKey(cfg.apiKey),
  };
}

export async function saveStoredEmbeddingConfig(
  db: DbClient,
  patch: Partial<StoredEmbeddingConfig>
): Promise<StoredEmbeddingConfig> {
  const prev = await getStoredEmbeddingConfig(db);
  const next: StoredEmbeddingConfig = {
    enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : prev.enabled,
    baseUrl:
      patch.baseUrl !== undefined
        ? normalizeEmbeddingBaseUrl(String(patch.baseUrl))
        : prev.baseUrl,
    apiKey:
      patch.apiKey !== undefined
        ? String(patch.apiKey).trim() || prev.apiKey
        : prev.apiKey,
    model:
      patch.model !== undefined
        ? String(patch.model).trim() || DEFAULT_EMBEDDING_MODEL
        : prev.model,
  };

  await db.query(
    `INSERT INTO system_settings (key, value, updated_at)
     VALUES ($1, $2::jsonb, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [EMBEDDING_SETTINGS_KEY, JSON.stringify(next)]
  );
  return next;
}

export function normalizeVectorL2(vec: number[]): Float32Array {
  return nativeNormalizeVectorL2(vec);
}

export function encodeVectorBase64(vec: Float32Array): string {
  return Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength).toString('base64');
}

export function decodeVectorBase64(b64: string): Float32Array | null {
  if (!b64) return null;
  const buf = Buffer.from(b64, 'base64');
  if (buf.byteLength === 0 || buf.byteLength % 4 !== 0) return null;
  const copy = new Uint8Array(buf.byteLength);
  copy.set(buf);
  return new Float32Array(copy.buffer);
}

export function cosineSimilarityNormalized(a: Float32Array, b: Float32Array): number {
  return nativeCosineSimilarityNormalized(a, b);
}

export async function callEmbeddingApi(
  cfg: Pick<StoredEmbeddingConfig, 'baseUrl' | 'apiKey' | 'model'>,
  inputs: string[],
  timeoutMs = 15000
): Promise<Float32Array[]> {
  if (inputs.length === 0) return [];
  const cleaned = inputs.map((t) => t.trim().slice(0, 2800) || ' ');

  if (embeddingRunnerForTesting) {
    const raw = await embeddingRunnerForTesting({
      baseUrl: cfg.baseUrl,
      apiKey: cfg.apiKey,
      model: cfg.model,
      inputs: cleaned,
      timeoutMs,
    });
    return raw.map(normalizeVectorL2);
  }

  const endpoint = `${normalizeEmbeddingBaseUrl(cfg.baseUrl)}/embeddings`;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (cfg.apiKey) {
    headers.Authorization = `Bearer ${cfg.apiKey}`;
  }

  const res = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: cfg.model || DEFAULT_EMBEDDING_MODEL,
      input: cleaned,
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Embedding 接口失败 (HTTP ${res.status}): ${errText.slice(0, 200)}`);
  }

  const data = (await res.json()) as {
    data?: Array<{ index?: number; embedding?: number[] }>;
  };
  const items = Array.isArray(data?.data) ? [...data.data] : [];
  items.sort((a, b) => Number(a.index ?? 0) - Number(b.index ?? 0));
  if (items.length !== cleaned.length) {
    throw new Error(`Embedding 返回数量不匹配 (${items.length} / ${cleaned.length})`);
  }

  return items.map((item) => {
    if (!Array.isArray(item.embedding) || item.embedding.length === 0) {
      throw new Error('Embedding 向量维度为空');
    }
    return normalizeVectorL2(item.embedding);
  });
}

function buildQuestionEmbeddingText(row: {
  type: QuestionType;
  stem: string;
  options: unknown;
  answer: string;
  chapter_title?: string | null;
  tags?: unknown;
}): string {
  const typeLabel = QUESTION_TYPE_LABELS[row.type] || String(row.type || 'single');
  const opts = Array.isArray(row.options)
    ? (row.options as QuestionOption[])
        .map((o) => `${o.key}.${o.content}`)
        .join(' ')
    : '';
  const tags = Array.isArray(row.tags) ? (row.tags as string[]).join(' ') : '';
  const chapter = row.chapter_title ? String(row.chapter_title).trim() : '';
  return [
    `[${typeLabel}]`,
    chapter ? `章节:${chapter}` : '',
    String(row.stem || '').trim(),
    opts ? `选项:${opts}` : '',
    row.answer ? `答案:${String(row.answer).trim()}` : '',
    tags ? `标签:${tags}` : '',
  ]
    .filter(Boolean)
    .join(' | ')
    .slice(0, 2400);
}

function computeEmbeddingHash(model: string, text: string): string {
  return crypto.createHash('sha256').update(`${model}\n${text}`).digest('hex').slice(0, 32);
}

export async function isEmbeddingReady(db: DbClient): Promise<StoredEmbeddingConfig | null> {
  const cfg = await getStoredEmbeddingConfig(db);
  if (!cfg.enabled) return null;
  if (!embeddingRunnerForTesting && !cfg.baseUrl) return null;
  return cfg;
}

export async function getEmbeddingIndexStatus(db: DbClient): Promise<EmbeddingIndexStatus> {
  const [cfg, totalRes, idxRes] = await Promise.all([
    getStoredEmbeddingConfig(db),
    db.query<{ cnt: string | number }>('SELECT COUNT(*) AS cnt FROM questions'),
    db.query<{ cnt: string | number; latest: Date | string | null }>(
      'SELECT COUNT(*) AS cnt, MAX(updated_at) AS latest FROM question_embeddings WHERE dim > 0'
    ),
  ]);
  const latestRaw = idxRes.rows[0]?.latest;
  return {
    totalQuestions: Number(totalRes.rows[0]?.cnt ?? 0),
    indexedQuestions: Number(idxRes.rows[0]?.cnt ?? 0),
    running: indexRunState.running,
    processedInCurrentRun: indexRunState.processedInCurrentRun,
    totalInCurrentRun: indexRunState.totalInCurrentRun,
    lastIndexedAt: latestRaw ? new Date(String(latestRaw)).toISOString() : null,
    lastError: indexRunState.lastError,
    model: cfg.model,
  };
}

interface QuestionForEmbedRow {
  id: string;
  bank_id: string;
  type: QuestionType;
  stem: string;
  options: unknown;
  answer: string;
  chapter_title: string | null;
  tags: unknown;
  existing_hash: string | null;
  existing_dim: number | null;
}

async function embedAndUpsertRows(
  db: DbClient,
  cfg: StoredEmbeddingConfig,
  rows: QuestionForEmbedRow[]
): Promise<number> {
  if (rows.length === 0) return 0;
  const pending: Array<{ row: QuestionForEmbedRow; text: string; hash: string }> = [];
  for (const row of rows) {
    const text = buildQuestionEmbeddingText(row);
    const hash = computeEmbeddingHash(cfg.model, text);
    if (row.existing_hash === hash && Number(row.existing_dim ?? 0) > 0) {
      continue;
    }
    pending.push({ row, text, hash });
  }
  if (pending.length === 0) return 0;

  let indexed = 0;
  for (let i = 0; i < pending.length; i += EMBEDDING_BATCH_SIZE) {
    const slice = pending.slice(i, i + EMBEDDING_BATCH_SIZE);
    const vectors = await callEmbeddingApi(
      cfg,
      slice.map((s) => s.text),
      25000
    );
    for (let j = 0; j < slice.length; j += 1) {
      const vec = vectors[j];
      const item = slice[j];
      await db.query(
        `INSERT INTO question_embeddings (question_id, bank_id, model, content_hash, dim, vector_b64, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, NOW())
         ON CONFLICT (question_id) DO UPDATE SET
           bank_id = EXCLUDED.bank_id,
           model = EXCLUDED.model,
           content_hash = EXCLUDED.content_hash,
           dim = EXCLUDED.dim,
           vector_b64 = EXCLUDED.vector_b64,
           updated_at = NOW()`,
        [
          item.row.id,
          item.row.bank_id,
          cfg.model,
          item.hash,
          vec.length,
          encodeVectorBase64(vec),
        ]
      );
      indexed += 1;
    }
  }
  return indexed;
}

export async function indexQuestionsByIds(
  db: DbClient,
  questionIds: string[],
  cfgOverride?: StoredEmbeddingConfig
): Promise<number> {
  if (questionIds.length === 0) return 0;
  const cfg = cfgOverride ?? (await isEmbeddingReady(db));
  if (!cfg) return 0;

  const { rows } = await db.query<QuestionForEmbedRow>(
    `SELECT q.id, q.bank_id, q.type, q.stem, q.options, q.answer, q.tags,
            c.title AS chapter_title,
            qe.content_hash AS existing_hash, qe.dim AS existing_dim
     FROM questions q
     LEFT JOIN chapters c ON c.id = q.chapter_id
     LEFT JOIN question_embeddings qe ON qe.question_id = q.id
     WHERE q.id = ANY($1::uuid[])`,
    [questionIds]
  );
  return embedAndUpsertRows(db, cfg, rows);
}

export async function indexBankQuestions(
  db: DbClient,
  bankId: string,
  limit = 200
): Promise<number> {
  const cfg = await isEmbeddingReady(db);
  if (!cfg) return 0;
  const { rows } = await db.query<QuestionForEmbedRow>(
    `SELECT q.id, q.bank_id, q.type, q.stem, q.options, q.answer, q.tags,
            c.title AS chapter_title,
            qe.content_hash AS existing_hash, qe.dim AS existing_dim
     FROM questions q
     LEFT JOIN chapters c ON c.id = q.chapter_id
     LEFT JOIN question_embeddings qe ON qe.question_id = q.id
     WHERE q.bank_id = $1
       AND (qe.question_id IS NULL OR qe.dim = 0)
     ORDER BY q.sort_order ASC, q.created_at ASC
     LIMIT $2`,
    [bankId, limit]
  );
  return embedAndUpsertRows(db, cfg, rows);
}

export function scheduleBankEmbeddingIndex(db: DbClient, bankId: string): void {
  setImmediate(() => {
    void indexBankQuestions(db, bankId, 500).catch((err) => {
      console.warn('[embedding auto-index]', err instanceof Error ? err.message : err);
    });
  });
}

export async function rebuildAllEmbeddings(
  db: DbClient,
  options?: { force?: boolean }
): Promise<{ total: number; indexed: number }> {
  const cfg = await isEmbeddingReady(db);
  if (!cfg) {
    throw new Error('请先开启并配置 BGE-M3 语义向量服务后再构建索引');
  }

  const { rows } = await db.query<QuestionForEmbedRow>(
    `SELECT q.id, q.bank_id, q.type, q.stem, q.options, q.answer, q.tags,
            c.title AS chapter_title,
            ${options?.force ? 'NULL::text' : 'qe.content_hash'} AS existing_hash,
            ${options?.force ? '0::integer' : 'qe.dim'} AS existing_dim
     FROM questions q
     LEFT JOIN chapters c ON c.id = q.chapter_id
     LEFT JOIN question_embeddings qe ON qe.question_id = q.id
     ORDER BY q.created_at DESC`
  );

  indexRunState.running = true;
  indexRunState.lastError = null;
  indexRunState.processedInCurrentRun = 0;
  indexRunState.totalInCurrentRun = rows.length;

  let indexed = 0;
  try {
    for (let i = 0; i < rows.length; i += EMBEDDING_BATCH_SIZE) {
      const slice = rows.slice(i, i + EMBEDDING_BATCH_SIZE);
      indexed += await embedAndUpsertRows(db, cfg, slice);
      indexRunState.processedInCurrentRun = Math.min(rows.length, i + slice.length);
    }
    return { total: rows.length, indexed };
  } catch (err) {
    indexRunState.lastError = err instanceof Error ? err.message : '向量索引构建失败';
    throw err;
  } finally {
    indexRunState.running = false;
  }
}

export function startRebuildAllEmbeddingsBackground(
  db: DbClient,
  options?: { force?: boolean }
): { started: boolean; alreadyRunning: boolean } {
  if (indexRunState.running) {
    return { started: false, alreadyRunning: true };
  }
  indexRunState.running = true;
  indexRunState.lastError = null;
  indexRunState.processedInCurrentRun = 0;
  indexRunState.totalInCurrentRun = 0;

  setImmediate(() => {
    void rebuildAllEmbeddings(db, options).catch((err) => {
      console.error('[embedding rebuild background]', err);
    });
  });
  return { started: true, alreadyRunning: false };
}

const ACCESSIBLE_QUESTION_SQL = `(
  b.owner_id = $1
  OR b.visibility = 'public'
  OR $2 = 'admin'
  OR EXISTS (
    SELECT 1 FROM bank_shares bs
    WHERE bs.bank_id = b.id
      AND bs.user_id = $1
      AND (b.visibility = 'public' OR bs.via <> 'subscribe')
      AND (
        jsonb_array_length(COALESCE(bs.allowed_chapter_ids, '[]'::jsonb)) = 0
        OR (
          q.chapter_id IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM jsonb_array_elements_text(COALESCE(bs.allowed_chapter_ids, '[]'::jsonb)) v
            WHERE v = q.chapter_id::text
          )
        )
      )
  )
)`;

export async function semanticSearchQuestions(
  db: DbClient,
  params: {
    userId: string;
    role: string;
    query: string;
    bankId?: string;
    mode?: 'hybrid' | 'semantic' | 'keyword';
    limit?: number;
    mapRow: (row: Record<string, unknown>) => QuestionItem & { bankTitle?: string };
  }
): Promise<{
  items: Array<QuestionItem & { bankTitle?: string; similarityScore?: number; matchMode?: string }>;
  modeUsed: 'hybrid' | 'semantic' | 'keyword';
  semanticAvailable: boolean;
}> {
  const q = params.query.trim();
  const limit = Math.max(1, Math.min(80, params.limit ?? 60));
  const requestedMode = params.mode || 'hybrid';
  const cfg = requestedMode === 'keyword' ? null : await isEmbeddingReady(db);
  const semanticAvailable = Boolean(cfg);

  const runKeywordSearch = async () => {
    const sqlParams: unknown[] = [params.userId, params.role, `%${q}%`];
    const clauses: string[] = [
      ACCESSIBLE_QUESTION_SQL,
      `(q.stem ILIKE $3 OR q.explanation ILIKE $3 OR q.options::text ILIKE $3 OR q.answer ILIKE $3)`,
    ];
    if (params.bankId) {
      sqlParams.push(params.bankId);
      clauses.push(`q.bank_id = $${sqlParams.length}`);
    }
    const { rows } = await db.query<Record<string, unknown>>(
      `SELECT
         q.*, b.title AS bank_title, c.title AS chapter_title,
         r.answered_count, r.correct_count, r.wrong_count, r.consecutive_correct,
         r.in_mistake_book, r.is_mastered, r.is_favorited, r.note, r.last_answer, r.last_is_correct
       FROM questions q
       JOIN question_banks b ON b.id = q.bank_id
       LEFT JOIN chapters c ON c.id = q.chapter_id
       LEFT JOIN user_question_records r ON r.question_id = q.id AND r.user_id = $1
       WHERE ${clauses.join(' AND ')}
       ORDER BY CASE WHEN q.stem ILIKE $3 THEN 0 ELSE 1 END, q.created_at DESC
       LIMIT ${limit}`,
      sqlParams
    );
    return rows.map((row) => ({
      ...params.mapRow(row),
      matchMode: 'keyword',
    }));
  };

  if (!cfg) {
    return {
      items: await runKeywordSearch(),
      modeUsed: 'keyword',
      semanticAvailable: false,
    };
  }

  try {
    const [qVec] = await callEmbeddingApi(cfg, [q], 6000);
    const sqlParams: unknown[] = [params.userId, params.role];
    const bankClause = params.bankId ? (sqlParams.push(params.bankId), `AND q.bank_id = $${sqlParams.length}`) : '';

    const { rows } = await db.query<Record<string, unknown>>(
      `SELECT
         q.*, b.title AS bank_title, c.title AS chapter_title,
         r.answered_count, r.correct_count, r.wrong_count, r.consecutive_correct,
         r.in_mistake_book, r.is_mastered, r.is_favorited, r.note, r.last_answer, r.last_is_correct,
         qe.vector_b64, qe.dim
       FROM questions q
       JOIN question_banks b ON b.id = q.bank_id
       LEFT JOIN chapters c ON c.id = q.chapter_id
       LEFT JOIN user_question_records r ON r.question_id = q.id AND r.user_id = $1
       LEFT JOIN question_embeddings qe ON qe.question_id = q.id
       WHERE ${ACCESSIBLE_QUESTION_SQL} ${bankClause}
       ORDER BY q.created_at DESC
       LIMIT 2500`,
      sqlParams
    );

    const qLower = q.toLowerCase();
    const b64List = rows.map((row) => (typeof row.vector_b64 === 'string' ? row.vector_b64 : ''));
    const scored: Array<{
      score: number;
      sim: number;
      row: Record<string, unknown>;
      kwHit: boolean;
    }> = [];

    if (requestedMode === 'semantic') {
      const topHits = nativeBatchCosineTopK(qVec, b64List, 0.34, limit);
      for (const hit of topHits) {
        const row = rows[hit.index];
        const stemStr = String(row.stem || '').toLowerCase();
        const expStr = String(row.explanation || '').toLowerCase();
        const optStr = JSON.stringify(row.options || []).toLowerCase();
        const ansStr = String(row.answer || '').toLowerCase();
        const kwHit =
          stemStr.includes(qLower) ||
          optStr.includes(qLower) ||
          expStr.includes(qLower) ||
          ansStr.includes(qLower);
        scored.push({ score: hit.score, sim: hit.score, row, kwHit });
      }
    } else {
      const vecScores = nativeBatchCosineTopK(qVec, b64List, 0, 0);
      const simByIdx = new Map<number, number>();
      for (const vs of vecScores) {
        simByIdx.set(vs.index, vs.score);
      }

      for (let i = 0; i < rows.length; i += 1) {
        const row = rows[i];
        const stemStr = String(row.stem || '').toLowerCase();
        const expStr = String(row.explanation || '').toLowerCase();
        const optStr = JSON.stringify(row.options || []).toLowerCase();
        const ansStr = String(row.answer || '').toLowerCase();

        const stemHit = stemStr.includes(qLower);
        const otherHit =
          optStr.includes(qLower) || expStr.includes(qLower) || ansStr.includes(qLower);
        const kwHit = stemHit || otherHit;

        const sim = simByIdx.get(i) ?? 0;
        const kwBonus = stemHit ? 0.35 : otherHit ? 0.2 : 0;
        if (sim >= 0.34 || kwHit) {
          scored.push({ score: sim + kwBonus, sim, row, kwHit });
        }
      }
      scored.sort((a, b) => b.score - a.score);
    }

    const top = scored.slice(0, limit).map((entry) => ({
      ...params.mapRow(entry.row),
      similarityScore: entry.sim > 0 ? Number(entry.sim.toFixed(4)) : undefined,
      matchMode: entry.sim >= 0.34 ? (entry.kwHit ? 'hybrid' : 'semantic') : 'keyword',
    }));

    return {
      items: top,
      modeUsed: requestedMode === 'semantic' ? 'semantic' : 'hybrid',
      semanticAvailable,
    };
  } catch (err) {
    console.warn('[semantic search fallback]', err instanceof Error ? err.message : err);
    return {
      items: await runKeywordSearch(),
      modeUsed: 'keyword',
      semanticAvailable,
    };
  }
}

export async function findSimilarQuestions(
  db: DbClient,
  params: {
    userId: string;
    role: string;
    questionId: string;
    limit?: number;
  }
): Promise<{ items: SimilarQuestionItem[]; modeUsed: 'semantic' | 'fallback' }> {
  const limit = Math.max(1, Math.min(12, params.limit ?? 5));

  const { rows: targetRows } = await db.query<{
    id: string;
    bank_id: string;
    chapter_id: string | null;
    type: QuestionType;
    stem: string;
    options: unknown;
    answer: string;
    tags: unknown;
    chapter_title: string | null;
    vector_b64: string | null;
    dim: number | null;
  }>(
    `SELECT q.id, q.bank_id, q.chapter_id, q.type, q.stem, q.options, q.answer, q.tags,
            c.title AS chapter_title, qe.vector_b64, qe.dim
     FROM questions q
     JOIN question_banks b ON b.id = q.bank_id
     LEFT JOIN chapters c ON c.id = q.chapter_id
     LEFT JOIN question_embeddings qe ON qe.question_id = q.id
     WHERE q.id = $3 AND ${ACCESSIBLE_QUESTION_SQL}`,
    [params.userId, params.role, params.questionId]
  );
  if (targetRows.length === 0) {
    return { items: [], modeUsed: 'fallback' };
  }
  const target = targetRows[0];

  const cfg = await isEmbeddingReady(db);
  if (cfg) {
    try {
      let targetVec = target.vector_b64 ? decodeVectorBase64(target.vector_b64) : null;
      if (!targetVec) {
        await indexQuestionsByIds(db, [target.id], cfg);
        const [computed] = await callEmbeddingApi(
          cfg,
          [buildQuestionEmbeddingText(target)],
          6000
        );
        targetVec = computed;
      }

      // 懒加载补全所属题库少量未建索引题目，提升新导入题库的即时“举一反三”效果
      await indexBankQuestions(db, target.bank_id, 32).catch(() => 0);

      const { rows: candRows } = await db.query<{
        id: string;
        bank_id: string;
        bank_title: string;
        chapter_title: string | null;
        type: QuestionType;
        stem: string;
        options: unknown;
        answer: string;
        explanation: string;
        vector_b64: string;
        dim: number;
      }>(
        `SELECT q.id, q.bank_id, b.title AS bank_title, c.title AS chapter_title,
                q.type, q.stem, q.options, q.answer, q.explanation,
                qe.vector_b64, qe.dim
         FROM questions q
         JOIN question_banks b ON b.id = q.bank_id
         LEFT JOIN chapters c ON c.id = q.chapter_id
         JOIN question_embeddings qe ON qe.question_id = q.id
         WHERE q.id <> $3
           AND qe.dim = $4
           AND ${ACCESSIBLE_QUESTION_SQL}
         LIMIT 2000`,
        [params.userId, params.role, target.id, targetVec.length]
      );

      const topMatches = nativeBatchCosineTopK(
        targetVec,
        candRows.map((r) => r.vector_b64 || ''),
        0.42,
        limit
      );
      if (topMatches.length > 0) {
        return {
          items: topMatches.map(({ index, score: sim }) => {
            const row = candRows[index];
            return {
              questionId: String(row.id),
              bankId: String(row.bank_id),
              bankTitle: String(row.bank_title || ''),
              chapterTitle: String(row.chapter_title || ''),
              type: row.type,
              stem: String(row.stem || ''),
              options: Array.isArray(row.options) ? (row.options as QuestionOption[]) : [],
              answer: String(row.answer || ''),
              explanation: String(row.explanation || ''),
              similarityScore: Number(sim.toFixed(4)),
            };
          }),
          modeUsed: 'semantic',
        };
      }
    } catch (err) {
      console.warn('[similar questions fallback]', err instanceof Error ? err.message : err);
    }
  }

  const { rows: fallbackRows } = await db.query<{
    id: string;
    bank_id: string;
    bank_title: string;
    chapter_title: string | null;
    type: QuestionType;
    stem: string;
    options: unknown;
    answer: string;
    explanation: string;
  }>(
    `SELECT q.id, q.bank_id, b.title AS bank_title, c.title AS chapter_title,
            q.type, q.stem, q.options, q.answer, q.explanation
     FROM questions q
     JOIN question_banks b ON b.id = q.bank_id
     LEFT JOIN chapters c ON c.id = q.chapter_id
     WHERE q.id <> $3
       AND q.bank_id = $4
       AND ${ACCESSIBLE_QUESTION_SQL}
     ORDER BY
       CASE WHEN q.chapter_id = $5 THEN 0 ELSE 1 END,
       CASE WHEN q.type = $6 THEN 0 ELSE 1 END,
       q.sort_order ASC
     LIMIT $7`,
    [params.userId, params.role, target.id, target.bank_id, target.chapter_id, target.type, limit]
  );

  return {
    items: fallbackRows.map((row) => ({
      questionId: String(row.id),
      bankId: String(row.bank_id),
      bankTitle: String(row.bank_title || ''),
      chapterTitle: String(row.chapter_title || ''),
      type: row.type,
      stem: String(row.stem || ''),
      options: Array.isArray(row.options) ? (row.options as QuestionOption[]) : [],
      answer: String(row.answer || ''),
      explanation: String(row.explanation || ''),
      similarityScore: 0.5,
    })),
    modeUsed: 'fallback',
  };
}

function buildClusterLabel(
  entries: Array<{ chapterTitle: string; tags: string[]; stem: string; bankTitle: string }>
): string {
  const counts = new Map<string, number>();
  for (const e of entries) {
    const ch = e.chapterTitle.trim();
    if (ch && ch !== '未分章节' && ch !== '默认章节') {
      counts.set(ch, (counts.get(ch) ?? 0) + 2);
    }
    for (const tag of e.tags) {
      const clean = tag.trim();
      if (clean && clean !== '举一反三') {
        counts.set(clean, (counts.get(clean) ?? 0) + 1);
      }
    }
  }
  if (counts.size > 0) {
    const sorted = Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
    return sorted[0][0].slice(0, 28);
  }
  const sample = entries[0]?.stem.replace(/```[\s\S]*?```/g, ' ').replace(/\s+/g, ' ').trim() || '高频薄弱主题';
  return sample.slice(0, 18) + (sample.length > 18 ? '…' : '');
}

export async function clusterWeaknessQuestions(
  db: DbClient,
  params: { userId: string; role: string; bankId?: string }
): Promise<{
  clusters: WeaknessClusterItem[];
  totalAnalyzed: number;
  semanticAvailable: boolean;
}> {
  const sqlParams: unknown[] = [params.userId, params.role];
  const bankFilter = params.bankId ? (sqlParams.push(params.bankId), `AND q.bank_id = $${sqlParams.length}`) : '';

  const { rows } = await db.query<{
    id: string;
    bank_id: string;
    bank_title: string;
    chapter_title: string | null;
    type: QuestionType;
    stem: string;
    tags: unknown;
    wrong_count: number;
    in_mistake_book: boolean;
    vector_b64: string | null;
  }>(
    `SELECT q.id, q.bank_id, b.title AS bank_title, c.title AS chapter_title,
            q.type, q.stem, q.tags, r.wrong_count, r.in_mistake_book,
            qe.vector_b64
     FROM user_question_records r
     JOIN questions q ON q.id = r.question_id
     JOIN question_banks b ON b.id = q.bank_id
     LEFT JOIN chapters c ON c.id = q.chapter_id
     LEFT JOIN question_embeddings qe ON qe.question_id = q.id
     WHERE r.user_id = $1
       AND (r.in_mistake_book = TRUE OR r.wrong_count > 0)
       AND ${ACCESSIBLE_QUESTION_SQL}
       ${bankFilter}
     ORDER BY r.in_mistake_book DESC, r.wrong_count DESC, r.updated_at DESC
     LIMIT 200`,
    sqlParams
  );

  if (rows.length === 0) {
    return { clusters: [], totalAnalyzed: 0, semanticAvailable: Boolean(await isEmbeddingReady(db)) };
  }

  const cfg = await isEmbeddingReady(db);
  if (cfg) {
    const missingIds = rows.filter((r) => !r.vector_b64).slice(0, 64).map((r) => r.id);
    if (missingIds.length > 0) {
      await indexQuestionsByIds(db, missingIds, cfg).catch(() => 0);
      const { rows: refreshed } = await db.query<{ id: string; vector_b64: string }>(
        `SELECT question_id AS id, vector_b64 FROM question_embeddings WHERE question_id = ANY($1::uuid[])`,
        [missingIds]
      );
      const vecMap = new Map(refreshed.map((r) => [r.id, r.vector_b64]));
      for (const row of rows) {
        if (!row.vector_b64 && vecMap.has(row.id)) {
          row.vector_b64 = vecMap.get(row.id)!;
        }
      }
    }
  }

  const itemsWithVec = rows.map((row) => ({
    id: String(row.id),
    bankTitle: String(row.bank_title || ''),
    chapterTitle: String(row.chapter_title || ''),
    tags: Array.isArray(row.tags) ? (row.tags as string[]) : [],
    stem: String(row.stem || ''),
    wrongCount: Math.max(1, Number(row.wrong_count ?? 1)),
    vecB64: typeof row.vector_b64 === 'string' ? row.vector_b64 : '',
  }));

  const vectorizedCount = itemsWithVec.filter((x) => x.vecB64.length > 0).length;
  if (cfg && vectorizedCount >= 2) {
    const rawGroups = nativeClusterVectorsGreedy(
      itemsWithVec.map((x) => x.vecB64),
      0.7
    );
    const clusters = rawGroups.map((memberIndices) => ({
      members: memberIndices.map((idx) => itemsWithVec[idx]),
    }));

    const formatted: WeaknessClusterItem[] = clusters
      .map((c, idx) => ({
        clusterId: `cluster-${idx + 1}`,
        label: buildClusterLabel(c.members),
        questionCount: c.members.length,
        totalWrongCount: c.members.reduce((acc, m) => acc + m.wrongCount, 0),
        questionIds: c.members.map((m) => m.id),
        sampleStems: c.members.slice(0, 3).map((m) => m.stem.slice(0, 80)),
        bankTitles: Array.from(new Set(c.members.map((m) => m.bankTitle).filter(Boolean))),
      }))
      .sort((a, b) => b.totalWrongCount - a.totalWrongCount || b.questionCount - a.questionCount)
      .slice(0, 12);

    return {
      clusters: formatted,
      totalAnalyzed: rows.length,
      semanticAvailable: true,
    };
  }

  // Fallback：按章节或题库归类
  const groupMap = new Map<string, typeof itemsWithVec>();
  for (const item of itemsWithVec) {
    const key = item.chapterTitle || item.bankTitle || '综合错题';
    const list = groupMap.get(key) ?? [];
    list.push(item);
    groupMap.set(key, list);
  }
  const fallbackClusters: WeaknessClusterItem[] = Array.from(groupMap.entries())
    .map(([label, members], idx) => ({
      clusterId: `group-${idx + 1}`,
      label,
      questionCount: members.length,
      totalWrongCount: members.reduce((acc, m) => acc + m.wrongCount, 0),
      questionIds: members.map((m) => m.id),
      sampleStems: members.slice(0, 3).map((m) => m.stem.slice(0, 80)),
      bankTitles: Array.from(new Set(members.map((m) => m.bankTitle).filter(Boolean))),
    }))
    .sort((a, b) => b.totalWrongCount - a.totalWrongCount)
    .slice(0, 12);

  return {
    clusters: fallbackClusters,
    totalAnalyzed: rows.length,
    semanticAvailable: false,
  };
}

export interface RagExplainReference {
  id: string;
  stem: string;
  answer: string;
  explanation: string;
  similarity: number;
}

export async function retrieveRagReferencesForExplain(
  db: DbClient,
  params: {
    userId: string;
    role: string;
    questionId?: string;
    stem: string;
    options?: QuestionOption[];
    limit?: number;
  }
): Promise<RagExplainReference[]> {
  try {
    const cfg = await isEmbeddingReady(db);
    if (!cfg) return [];

    const limit = Math.max(1, Math.min(5, params.limit ?? 3));
    const queryText = [
      params.stem.trim(),
      Array.isArray(params.options) && params.options.length > 0
        ? `选项:${params.options.map((o) => `${o.key}.${o.content}`).join(' ')}`
        : '',
    ]
      .filter(Boolean)
      .join(' | ')
      .slice(0, 2000);

    const [qVec] = await callEmbeddingApi(cfg, [queryText], 2500);

    const { rows } = await db.query<{
      id: string;
      stem: string;
      answer: string;
      explanation: string;
      vector_b64: string;
      dim: number;
    }>(
      `SELECT q.id, q.stem, q.answer, q.explanation, qe.vector_b64, qe.dim
       FROM questions q
       JOIN question_banks b ON b.id = q.bank_id
       JOIN question_embeddings qe ON qe.question_id = q.id
       WHERE qe.dim = $3
         AND LENGTH(BTRIM(COALESCE(q.explanation, ''))) >= 6
         ${params.questionId ? 'AND q.id <> $4' : ''}
         AND ${ACCESSIBLE_QUESTION_SQL}
       LIMIT 1500`,
      params.questionId
        ? [params.userId, params.role, qVec.length, params.questionId]
        : [params.userId, params.role, qVec.length]
    );

    const topHits = nativeBatchCosineTopK(
      qVec,
      rows.map((r) => r.vector_b64 || ''),
      0.56,
      limit
    );
    return topHits.map(({ index, score: sim }) => {
      const row = rows[index];
      return {
        id: String(row.id),
        stem: String(row.stem || '').slice(0, 240),
        answer: String(row.answer || '').slice(0, 120),
        explanation: String(row.explanation || '').slice(0, 320),
        similarity: Number(sim.toFixed(4)),
      };
    });
  } catch (err) {
    console.warn('[rag explain retrieve skipped]', err instanceof Error ? err.message : err);
    return [];
  }
}
