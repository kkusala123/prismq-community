import { Router } from 'express';
import bcrypt from 'bcryptjs';
import type { DbClient } from '../db/client.js';
import { createAuthMiddlewares, type AuthTokenPayload } from '../middleware/auth.js';
import { getChinaDateString, getSystemPolicy } from './auth.js';
import {
  applyBankAnswerAuditFixes,
  runBankAnswerAuditBatch,
} from '../services/bankAnswerAudit.js';
import {
  getMaskedMailConfig,
  saveMailConfig,
  sendMail,
} from '../services/mailer.js';
import {
  callEmbeddingApi,
  getEmbeddingIndexStatus,
  getStoredEmbeddingConfig,
  saveStoredEmbeddingConfig,
  startRebuildAllEmbeddingsBackground,
  toPublicEmbeddingConfig,
} from '../services/embeddings.js';
import {
  AI_CALL_FEATURE_LABELS,
  isPresent,
  QUESTION_TYPE_LABELS,
  SECURITY_EVENT_LABELS,
  sanitizeDisplayName,
  type AdminAiCallFeatureStat,
  type AdminAiCallLogItem,
  type AdminAiCallLogsSummary,
  type AdminAiCallUserRank,
  type AdminAiJobCategory,
  type AdminAiJobDetail,
  type AdminAiJobExtractedDraftPreview,
  type AdminAiJobItem,
  type AdminAiJobsSummary,
  type AdminAiOpsResponse,
  type AdminAiOpsSnapshot,
  type AdminAuditLogItem,
  type AdminBankItem,
  type AdminExamGenerationLogItem,
  type AdminExamGenerationLogsResponse,
  type AdminExamItem,
  type AdminOverview,
  type AdminSecurityEventItem,
  type AdminSecurityEventsResponse,
  type AdminUsageDailyPoint,
  type AdminUsageResponse,
  type AdminUsageUserRank,
  type AdminUserItem,
  type AiCallFeature,
  type AiJobTelemetry,
  type BankAuditResultItem,
  type ExamGenerationLogQuestionItem,
  type ImportValidationSummary,
  type ParsedQuestionDraft,
  type QuestionOption,
  type QuestionType,
  type SecurityEventType,
  type UserRole,
} from '../../shared/types.js';
import { getAiJobManager } from '../services/aiJobs.js';
import { getBankAuditJobManager } from '../services/bankAuditJobs.js';
import {
  AiTelemetryCollector,
  callDeepSeekChat,
  getSystemAIConfig,
  normalizeAiJobTelemetry,
  runWithAiCallContext,
  runWithAiTelemetry,
} from '../services/deepseek.js';
import { normalizeAnswer } from '../services/grader.js';
import { DEFAULT_LOG_RETENTION_DAYS, pruneExpiredLogs } from '../services/logRetention.js';
import { getClamAvConfig, pingClamAv } from '../services/uploadSecurity.js';
import { getOjEngineStatus } from '../services/ojJudge.js';

export type AdminAiOpsChatRunner = (
  config: { baseUrl: string; apiKey: string; model: string; source?: 'personal' | 'system' | 'env' },
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>,
  options?: { temperature?: number; maxTokens?: number }
) => Promise<{ content: string; latencyMs: number; finishReason?: string }>;

let adminAiOpsChatRunnerForTesting: AdminAiOpsChatRunner | null = null;

export function setAdminAiOpsChatRunnerForTesting(fn: AdminAiOpsChatRunner | null): void {
  adminAiOpsChatRunnerForTesting = fn;
}

function parseAdminJsonValue<T>(raw: unknown, fallback: T): T {
  if (raw === null || raw === undefined) return fallback;
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  }
  return raw as T;
}

function toIsoOrNull(val: unknown): string | null {
  if (!val) return null;
  const d = val instanceof Date ? val : new Date(String(val));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function computeJobDurationMs(
  startedAt: string | null,
  finishedAt: string | null,
  createdAt: string,
  status: string
): number | null {
  const startIso = startedAt || createdAt;
  const startMs = Date.parse(startIso);
  if (!Number.isFinite(startMs)) return null;
  if (finishedAt) {
    const endMs = Date.parse(finishedAt);
    return Number.isFinite(endMs) ? Math.max(0, endMs - startMs) : null;
  }
  if (status === 'running' || status === 'queued') {
    return Math.max(0, Date.now() - startMs);
  }
  return null;
}

function resolveJobTelemetry(
  storedRaw: unknown,
  liveTelemetry: AiJobTelemetry | null,
  status: string
): AiJobTelemetry {
  const stored = normalizeAiJobTelemetry(storedRaw);
  if (liveTelemetry && (status === 'running' || status === 'queued' || liveTelemetry.callCount >= stored.callCount)) {
    return liveTelemetry;
  }
  return stored;
}

function mapExtractRowToAdminItem(
  r: Record<string, unknown>,
  liveTel: AiJobTelemetry | null
): AdminAiJobItem {
  const uname = String(r.username || '');
  const status = String(r.status || 'queued');
  const createdAt = toIsoOrNull(r.created_at) || new Date().toISOString();
  const startedAt = toIsoOrNull(r.started_at);
  const finishedAt = toIsoOrNull(r.finished_at);
  const updatedAt = toIsoOrNull(r.updated_at);
  const resultSummary = parseAdminJsonValue<Partial<ImportValidationSummary>>(r.result_summary, {});
  const sourceFilename = String(r.source_filename || '');
  const newBankTitle = String(r.new_bank_title || '');
  const importedBankId = r.imported_bank_id ? String(r.imported_bank_id) : null;
  const targetBankId = r.target_bank_id ? String(r.target_bank_id) : null;
  const bankTitle = String(
    r.imported_bank_title || r.target_bank_title || newBankTitle || ''
  );

  return {
    id: String(r.id),
    category: 'extract',
    userId: String(r.user_id),
    username: uname,
    nickname: sanitizeDisplayName(r.nickname, uname),
    jobType: String(r.job_type || 'extract'),
    status,
    title: sourceFilename || newBankTitle || '文本直传清洗任务',
    bankId: importedBankId || targetBankId,
    bankTitle,
    sourceFilename,
    sourceCharCount: Number(r.source_char_count ?? 0),
    progressPct: Number(r.progress_pct ?? 0),
    currentStep: Number(r.current_chunk ?? 0),
    totalSteps: Number(r.total_chunks ?? 0),
    progressMessage: String(r.progress_message || ''),
    modelUsed: String(r.model_used || ''),
    extractedCount: Number(resultSummary.total ?? 0),
    importedCount: Number(r.imported_count ?? 0),
    skippedCount: Number(r.skipped_count ?? 0),
    totalQuestions: 0,
    processedCount: 0,
    correctCount: 0,
    suspectCount: 0,
    incorrectCount: 0,
    appliedCount: 0,
    errorMessage: String(r.error_message || ''),
    createdAt,
    startedAt,
    finishedAt,
    updatedAt,
    durationMs: computeJobDurationMs(startedAt, finishedAt, createdAt, status),
    telemetry: resolveJobTelemetry(r.telemetry, liveTel, status),
  };
}

function mapAuditRowToAdminItem(
  r: Record<string, unknown>,
  liveTel: AiJobTelemetry | null
): AdminAiJobItem {
  const uname = String(r.username || '');
  const status = String(r.status || 'queued');
  const createdAt = toIsoOrNull(r.created_at) || new Date().toISOString();
  const startedAt = toIsoOrNull(r.started_at);
  const finishedAt = toIsoOrNull(r.finished_at);
  const updatedAt = toIsoOrNull(r.updated_at);
  const bankTitle = String(r.bank_title || '');

  return {
    id: String(r.id),
    category: 'audit',
    userId: String(r.user_id),
    username: uname,
    nickname: sanitizeDisplayName(r.nickname, uname),
    jobType: 'audit',
    status,
    title: bankTitle ? `题库 AI 校题 · ${bankTitle}` : '题库 AI 校题任务',
    bankId: r.bank_id ? String(r.bank_id) : null,
    bankTitle,
    sourceFilename: bankTitle,
    sourceCharCount: 0,
    progressPct: Number(r.progress_pct ?? 0),
    currentStep: Number(r.processed_count ?? 0),
    totalSteps: Number(r.total_questions ?? 0),
    progressMessage: String(r.progress_message || ''),
    modelUsed: String(r.model_used || ''),
    extractedCount: 0,
    importedCount: 0,
    skippedCount: 0,
    totalQuestions: Number(r.total_questions ?? 0),
    processedCount: Number(r.processed_count ?? 0),
    correctCount: Number(r.correct_count ?? 0),
    suspectCount: Number(r.suspect_count ?? 0),
    incorrectCount: Number(r.incorrect_count ?? 0),
    appliedCount: Number(r.applied_count ?? 0),
    errorMessage: String(r.error_message || ''),
    createdAt,
    startedAt,
    finishedAt,
    updatedAt,
    durationMs: computeJobDurationMs(startedAt, finishedAt, createdAt, status),
    telemetry: resolveJobTelemetry(r.telemetry, liveTel, status),
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(val: string): boolean {
  return UUID_RE.test(val);
}

function getChinaDateOffset(daysAgo: number): string {
  const now = new Date(Date.now() - daysAgo * 86400 * 1000);
  return getChinaDateString(now);
}

function getChinaDayUtcStartIso(chinaDateStr: string): string {
  return new Date(`${chinaDateStr}T00:00:00+08:00`).toISOString();
}

async function writeAuditLog(
  db: DbClient,
  actor: AuthTokenPayload,
  action: string,
  targetType: string,
  targetId: string,
  targetLabel: string,
  detail: Record<string, unknown> = {}
): Promise<void> {
  try {
    await db.query(
      `INSERT INTO admin_audit_logs (actor_id, actor_name, action, target_type, target_id, target_label, detail)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
      [actor.userId, actor.username, action, targetType, targetId, targetLabel, JSON.stringify(detail)]
    );
  } catch (err) {
    console.error('[admin audit log]', err);
  }
}

export function createAdminRouter(db: DbClient): Router {
  const router = Router();
  const { requireAuth, requireAdmin } = createAuthMiddlewares(db);

  router.use(requireAuth, requireAdmin);

  async function countActiveAdmins(): Promise<number> {
    const { rows } = await db.query<{ cnt: string | number }>(
      `SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND COALESCE(is_disabled, FALSE) = FALSE`
    );
    return Number(rows[0]?.cnt ?? 0);
  }

  /* -------------------- 1. 总览看板 -------------------- */
  router.get('/overview', async (_req, res) => {
    try {
      const todayDate = getChinaDateString();
      const last7dStart = getChinaDateOffset(6);
      const trendStart = getChinaDateOffset(13);
      const todayUtcStart = getChinaDayUtcStartIso(todayDate);
      const last7dUtcStart = getChinaDayUtcStartIso(last7dStart);

      const [
        policy,
        userStatsRes,
        activeCountRes,
        contentRes,
        learningRes,
        examRes,
        aiRes,
        usageRes,
        trendRes,
      ] = await Promise.all([
        getSystemPolicy(db),
        db.query<Record<string, unknown>>(
          `SELECT
             COUNT(*) AS total,
             COALESCE(SUM(CASE WHEN role = 'admin' THEN 1 ELSE 0 END), 0) AS admins,
             COALESCE(SUM(CASE WHEN COALESCE(is_disabled, FALSE) = TRUE THEN 1 ELSE 0 END), 0) AS disabled,
             COALESCE(SUM(COALESCE(total_active_seconds, 0)), 0) AS total_seconds
           FROM users`
        ),
        db.query<{ today_active: string | number; last7d_active: string | number }>(
          `SELECT
             (SELECT COUNT(DISTINCT user_id) FROM (
               SELECT user_id FROM user_usage_daily WHERE usage_date = $1 AND active_seconds > 0
               UNION
               SELECT id AS user_id FROM users WHERE last_active_at >= $2::timestamptz
             ) t1) AS today_active,
             (SELECT COUNT(DISTINCT user_id) FROM (
               SELECT user_id FROM user_usage_daily WHERE usage_date >= $3 AND active_seconds > 0
               UNION
               SELECT id AS user_id FROM users WHERE last_active_at >= $4::timestamptz
             ) t2) AS last7d_active`,
          [todayDate, todayUtcStart, last7dStart, last7dUtcStart]
        ),
        db.query<Record<string, unknown>>(
          `SELECT
             (SELECT COUNT(*) FROM question_banks) AS total_banks,
             (SELECT COUNT(*) FROM question_banks WHERE visibility = 'public') AS public_banks,
             (SELECT COUNT(*) FROM question_banks WHERE visibility = 'private') AS private_banks,
             (SELECT COUNT(*) FROM questions) AS total_questions,
             (SELECT COUNT(*) FROM questions WHERE star_rating > 0) AS rated_questions`
        ),
        db.query<Record<string, unknown>>(
          `SELECT
             COALESCE(SUM(answered_count), 0) AS total_answered,
             COALESCE(SUM(correct_count), 0) AS total_correct,
             COALESCE(SUM(wrong_count), 0) AS total_wrong
           FROM user_question_records`
        ),
        db.query<Record<string, unknown>>(
          `SELECT
             (SELECT COUNT(*) FROM exams) AS total_exams,
             (SELECT COUNT(*) FROM exams WHERE status = 'active') AS active_exams,
             (SELECT COUNT(*) FROM exam_submissions) AS total_submissions`
        ),
        db.query<Record<string, unknown>>(
          `SELECT
             (SELECT COUNT(*) FROM ai_conversion_jobs) + (SELECT COUNT(*) FROM bank_audit_jobs) AS total,
             (SELECT COUNT(*) FROM ai_conversion_jobs WHERE status IN ('queued', 'running')) +
               (SELECT COUNT(*) FROM bank_audit_jobs WHERE status IN ('queued', 'running')) AS running,
             (SELECT COUNT(*) FROM ai_conversion_jobs WHERE status = 'failed') +
               (SELECT COUNT(*) FROM bank_audit_jobs WHERE status = 'failed') AS failed`
        ),
        db.query<Record<string, unknown>>(
          `SELECT
             COALESCE(SUM(CASE WHEN usage_date = $1 THEN active_seconds ELSE 0 END), 0) AS today_seconds,
             COALESCE(SUM(CASE WHEN usage_date >= $2 THEN active_seconds ELSE 0 END), 0) AS last7d_seconds
           FROM user_usage_daily`,
          [todayDate, last7dStart]
        ),
        db.query<Record<string, unknown>>(
          `SELECT
             usage_date,
             COUNT(DISTINCT CASE WHEN active_seconds > 0 THEN user_id END) AS active_users,
             COALESCE(SUM(active_seconds), 0) AS active_seconds,
             COALESCE(SUM(practice_seconds), 0) AS practice_seconds,
             COALESCE(SUM(exam_seconds), 0) AS exam_seconds
           FROM user_usage_daily
           WHERE usage_date >= $1
           GROUP BY usage_date
           ORDER BY usage_date ASC`,
          [trendStart]
        ),
      ]);

      const uRow = userStatsRes.rows[0] || {};
      const aRow = activeCountRes.rows[0] || { today_active: 0, last7d_active: 0 };
      const cRow = contentRes.rows[0] || {};
      const lRow = learningRes.rows[0] || {};
      const eRow = examRes.rows[0] || {};
      const aiRow = aiRes.rows[0] || {};
      const usRow = usageRes.rows[0] || {};

      const totalCorrect = Number(lRow.total_correct ?? 0);
      const totalWrong = Number(lRow.total_wrong ?? 0);
      const totalAttempts = totalCorrect + totalWrong;
      const totalAnswered = Math.max(Number(lRow.total_answered ?? 0), totalAttempts);
      const accuracyPercent =
        totalAttempts > 0 ? Math.min(100, Math.round((totalCorrect / totalAttempts) * 100)) : 0;

      const trendMap = new Map<string, AdminUsageDailyPoint>();
      for (const r of trendRes.rows) {
        const d = String(r.usage_date);
        trendMap.set(d, {
          date: d,
          activeUsers: Number(r.active_users ?? 0),
          activeSeconds: Number(r.active_seconds ?? 0),
          practiceSeconds: Number(r.practice_seconds ?? 0),
          examSeconds: Number(r.exam_seconds ?? 0),
        });
      }

      const dailyTrend: AdminUsageDailyPoint[] = [];
      for (let i = 13; i >= 0; i -= 1) {
        const d = getChinaDateOffset(i);
        dailyTrend.push(
          trendMap.get(d) || {
            date: d,
            activeUsers: 0,
            activeSeconds: 0,
            practiceSeconds: 0,
            examSeconds: 0,
          }
        );
      }

      const overview: AdminOverview = {
        dbEngine: db.engine,
        policy,
        users: {
          total: Number(uRow.total ?? 0),
          admins: Number(uRow.admins ?? 0),
          disabled: Number(uRow.disabled ?? 0),
          todayActive: Number(aRow.today_active ?? 0),
          last7dActive: Number(aRow.last7d_active ?? 0),
        },
        content: {
          totalBanks: Number(cRow.total_banks ?? 0),
          publicBanks: Number(cRow.public_banks ?? 0),
          privateBanks: Number(cRow.private_banks ?? 0),
          totalQuestions: Number(cRow.total_questions ?? 0),
          ratedQuestions: Number(cRow.rated_questions ?? 0),
        },
        learning: {
          totalAnswered,
          totalCorrect,
          accuracyPercent,
        },
        exams: {
          totalExams: Number(eRow.total_exams ?? 0),
          activeExams: Number(eRow.active_exams ?? 0),
          totalSubmissions: Number(eRow.total_submissions ?? 0),
        },
        aiJobs: {
          total: Number(aiRow.total ?? 0),
          running: Number(aiRow.running ?? 0),
          failed: Number(aiRow.failed ?? 0),
        },
        usage: {
          todaySeconds: Number(usRow.today_seconds ?? 0),
          last7dSeconds: Number(usRow.last7d_seconds ?? 0),
          totalSeconds: Number(uRow.total_seconds ?? 0),
        },
        dailyTrend,
      };

      res.json(overview);
    } catch (err) {
      console.error('[admin overview]', err);
      res.status(500).json({ error: '加载系统管理概览失败' });
    }
  });

  /* -------------------- 2. 用户管理 -------------------- */
  router.get('/users', async (req, res) => {
    try {
      const q = String(req.query.q ?? '').trim();
      const role = String(req.query.role ?? '').trim();
      const status = String(req.query.status ?? '').trim();
      const sort = String(req.query.sort ?? 'usage_desc').trim();

      const todayDate = getChinaDateString();
      const last7dStart = getChinaDateOffset(6);

      const params: unknown[] = [todayDate, last7dStart];
      const clauses: string[] = ['1 = 1'];

      if (q) {
        params.push(`%${q}%`);
        clauses.push(
          `(u.username ILIKE $${params.length} OR u.nickname ILIKE $${params.length} OR u.email ILIKE $${params.length})`
        );
      }
      if (role === 'admin' || role === 'member') {
        params.push(role);
        clauses.push(`u.role = $${params.length}`);
      }
      if (status === 'disabled') {
        clauses.push(`COALESCE(u.is_disabled, FALSE) = TRUE`);
      } else if (status === 'active') {
        clauses.push(`COALESCE(u.is_disabled, FALSE) = FALSE`);
      }

      const orderMap: Record<string, string> = {
        usage_desc: 'COALESCE(u.total_active_seconds, 0) DESC, u.created_at DESC',
        last_active: 'u.last_active_at DESC NULLS LAST, u.created_at DESC',
        created_desc: 'u.created_at DESC',
        questions_desc: 'answered_count DESC, u.created_at DESC',
      };
      const orderBy = orderMap[sort] || orderMap.usage_desc;

      const { rows } = await db.query<Record<string, unknown>>(
        `SELECT
           u.id,
           u.username,
           u.email,
           u.nickname,
           u.role,
           COALESCE(u.is_disabled, FALSE) AS is_disabled,
           u.created_at,
           u.last_active_at,
           COALESCE(u.total_active_seconds, 0) AS total_active_seconds,
           COALESCE(usage_agg.today_seconds, 0) AS today_active_seconds,
           COALESCE(usage_agg.last7d_seconds, 0) AS last7d_active_seconds,
           COALESCE(usage_agg.practice_seconds, 0) AS practice_seconds,
           COALESCE(usage_agg.exam_seconds, 0) AS exam_seconds,
           COALESCE(bank_agg.bank_count, 0) AS bank_count,
           COALESCE(bank_agg.question_count, 0) AS question_count,
           COALESCE(rec_agg.answered_count, 0) AS answered_count,
           COALESCE(sub_agg.submission_count, 0) AS submission_count
         FROM users u
         LEFT JOIN (
           SELECT
             user_id,
             COALESCE(SUM(CASE WHEN usage_date = $1 THEN active_seconds ELSE 0 END), 0) AS today_seconds,
             COALESCE(SUM(CASE WHEN usage_date >= $2 THEN active_seconds ELSE 0 END), 0) AS last7d_seconds,
             COALESCE(SUM(practice_seconds), 0) AS practice_seconds,
             COALESCE(SUM(exam_seconds), 0) AS exam_seconds
           FROM user_usage_daily
           GROUP BY user_id
         ) usage_agg ON usage_agg.user_id = u.id
         LEFT JOIN (
           SELECT
             b.owner_id,
             COUNT(DISTINCT b.id) AS bank_count,
             COUNT(DISTINCT q.id) AS question_count
           FROM question_banks b
           LEFT JOIN questions q ON q.bank_id = b.id
           GROUP BY b.owner_id
         ) bank_agg ON bank_agg.owner_id = u.id
         LEFT JOIN (
           SELECT
             user_id,
             COALESCE(SUM(answered_count), 0) AS answered_count
           FROM user_question_records
           GROUP BY user_id
         ) rec_agg ON rec_agg.user_id = u.id
         LEFT JOIN (
           SELECT
             user_id,
             COUNT(*) AS submission_count
           FROM exam_submissions
           WHERE user_id IS NOT NULL
           GROUP BY user_id
         ) sub_agg ON sub_agg.user_id = u.id
         WHERE ${clauses.join(' AND ')}
         ORDER BY ${orderBy}`,
        params
      );

      const users: AdminUserItem[] = rows.map((r) => {
        const uname = String(r.username);
        return {
          id: String(r.id),
          username: uname,
          email: String(r.email),
          nickname: sanitizeDisplayName(r.nickname, uname),
          role: (r.role as UserRole) || 'member',
          isDisabled: Boolean(r.is_disabled),
          createdAt: new Date(String(r.created_at)).toISOString(),
          lastActiveAt: r.last_active_at ? new Date(String(r.last_active_at)).toISOString() : null,
          totalActiveSeconds: Number(r.total_active_seconds ?? 0),
          todayActiveSeconds: Number(r.today_active_seconds ?? 0),
          last7dActiveSeconds: Number(r.last7d_active_seconds ?? 0),
          practiceSeconds: Number(r.practice_seconds ?? 0),
          examSeconds: Number(r.exam_seconds ?? 0),
          bankCount: Number(r.bank_count ?? 0),
          questionCount: Number(r.question_count ?? 0),
          answeredCount: Number(r.answered_count ?? 0),
          submissionCount: Number(r.submission_count ?? 0),
        };
      });

      res.json({ users });
    } catch (err) {
      console.error('[admin list users]', err);
      res.status(500).json({ error: '获取用户列表失败' });
    }
  });

  router.post('/users', async (req, res) => {
    try {
      const username = String(req.body?.username ?? '').trim();
      const email = String(req.body?.email ?? '').trim().toLowerCase();
      const password = String(req.body?.password ?? '');
      const nickname = String(req.body?.nickname ?? username).trim();
      const role: UserRole = req.body?.role === 'admin' ? 'admin' : 'member';

      if (!/^[a-zA-Z0-9_\-]{3,32}$/.test(username)) {
        res.status(400).json({ error: '用户名需为 3~32 位字母、数字、下划线或短横线' });
        return;
      }
      if (!email || !email.includes('@')) {
        res.status(400).json({ error: '请输入有效的邮箱地址' });
        return;
      }
      if (password.length < 6) {
        res.status(400).json({ error: '初始密码长度不能少于 6 位' });
        return;
      }

      const { rows: dup } = await db.query<{ id: string }>(
        'SELECT id FROM users WHERE username = $1 OR email = $2',
        [username, email]
      );
      if (dup.length > 0) {
        res.status(409).json({ error: '用户名或邮箱已存在' });
        return;
      }

      const passwordHash = await bcrypt.hash(password, 10);
      const { rows: inserted } = await db.query<Record<string, unknown>>(
        `INSERT INTO users (username, email, password_hash, nickname, role, settings)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb)
         RETURNING id, username, email, nickname, role, COALESCE(is_disabled, FALSE) AS is_disabled, created_at`,
        [
          username,
          email,
          passwordHash,
          nickname || username,
          role,
          JSON.stringify({ removeAfterCorrectCount: 3, autoNextOnCorrect: true }),
        ]
      );

      const u = inserted[0];
      await writeAuditLog(db, req.user!, 'create_user', 'user', String(u.id), username, { role });

      res.status(201).json({
        user: {
          id: String(u.id),
          username: String(u.username),
          email: String(u.email),
          nickname: String(u.nickname),
          role: u.role as UserRole,
          isDisabled: Boolean(u.is_disabled),
          createdAt: new Date(String(u.created_at)).toISOString(),
        },
      });
    } catch (err) {
      console.error('[admin create user]', err);
      res.status(500).json({ error: '创建用户失败' });
    }
  });

  router.put('/users/:id', async (req, res) => {
    try {
      const targetId = String(req.params.id || '');
      if (!isUuid(targetId)) {
        res.status(404).json({ error: '用户不存在' });
        return;
      }

      const { rows } = await db.query<{
        id: string;
        username: string;
        nickname: string;
        role: UserRole;
        is_disabled: boolean;
      }>('SELECT id, username, nickname, role, COALESCE(is_disabled, FALSE) AS is_disabled FROM users WHERE id = $1', [
        targetId,
      ]);
      if (rows.length === 0) {
        res.status(404).json({ error: '用户不存在' });
        return;
      }

      const target = rows[0];
      const nextRole: UserRole =
        req.body?.role === 'admin' || req.body?.role === 'member' ? req.body.role : target.role;
      const nextDisabled = isPresent(req.body?.isDisabled)
        ? Boolean(req.body.isDisabled)
        : target.is_disabled;
      const currentNickname = sanitizeDisplayName(target.nickname, target.username);
      const nextNickname = isPresent(req.body?.nickname)
        ? sanitizeDisplayName(req.body.nickname, currentNickname)
        : currentNickname;

      if (target.id === req.user!.userId) {
        if (nextDisabled) {
          res.status(400).json({ error: '不能禁用当前登录的管理员账号' });
          return;
        }
        if (nextRole !== 'admin') {
          res.status(400).json({ error: '不能将当前登录的管理员账号降级为普通成员' });
          return;
        }
      }

      const wasActiveAdmin = target.role === 'admin' && !target.is_disabled;
      const willBeActiveAdmin = nextRole === 'admin' && !nextDisabled;
      if (wasActiveAdmin && !willBeActiveAdmin) {
        const activeAdmins = await countActiveAdmins();
        if (activeAdmins <= 1) {
          res.status(400).json({ error: '系统至少需要保留 1 位处于启用状态的管理员' });
          return;
        }
      }

      await db.query(
        `UPDATE users SET nickname = $1, role = $2, is_disabled = $3 WHERE id = $4`,
        [nextNickname, nextRole, nextDisabled, target.id]
      );

      await writeAuditLog(db, req.user!, 'update_user', 'user', target.id, target.username, {
        role: nextRole,
        isDisabled: nextDisabled,
        nickname: nextNickname,
      });

      res.json({
        ok: true,
        user: {
          id: target.id,
          username: target.username,
          nickname: nextNickname,
          role: nextRole,
          isDisabled: nextDisabled,
        },
      });
    } catch (err) {
      console.error('[admin update user]', err);
      res.status(500).json({ error: '更新用户信息失败' });
    }
  });

  router.post('/users/:id/reset-password', async (req, res) => {
    try {
      const targetId = String(req.params.id || '');
      if (!isUuid(targetId)) {
        res.status(404).json({ error: '用户不存在' });
        return;
      }
      const newPassword = String(req.body?.newPassword ?? '');
      if (newPassword.length < 6) {
        res.status(400).json({ error: '新密码长度不能少于 6 位' });
        return;
      }

      const { rows } = await db.query<{ id: string; username: string }>(
        'SELECT id, username FROM users WHERE id = $1',
        [targetId]
      );
      if (rows.length === 0) {
        res.status(404).json({ error: '用户不存在' });
        return;
      }

      const hash = await bcrypt.hash(newPassword, 10);
      await db.query('UPDATE users SET password_hash = $1 WHERE id = $2', [hash, rows[0].id]);
      await writeAuditLog(db, req.user!, 'reset_password', 'user', rows[0].id, rows[0].username);

      res.json({ ok: true });
    } catch (err) {
      console.error('[admin reset password]', err);
      res.status(500).json({ error: '重置用户密码失败' });
    }
  });

  router.delete('/users/:id', async (req, res) => {
    try {
      const targetId = String(req.params.id || '');
      if (!isUuid(targetId)) {
        res.status(404).json({ error: '用户不存在' });
        return;
      }
      if (targetId === req.user!.userId) {
        res.status(400).json({ error: '不能删除当前正在使用的管理员账号' });
        return;
      }

      const { rows } = await db.query<{
        id: string;
        username: string;
        role: UserRole;
        is_disabled: boolean;
      }>('SELECT id, username, role, COALESCE(is_disabled, FALSE) AS is_disabled FROM users WHERE id = $1', [
        targetId,
      ]);
      if (rows.length === 0) {
        res.status(404).json({ error: '用户不存在' });
        return;
      }

      const target = rows[0];
      if (target.role === 'admin' && !target.is_disabled) {
        const activeAdmins = await countActiveAdmins();
        if (activeAdmins <= 1) {
          res.status(400).json({ error: '无法删除系统中最后一位可用管理员' });
          return;
        }
      }

      await db.query('DELETE FROM users WHERE id = $1', [target.id]);
      await writeAuditLog(db, req.user!, 'delete_user', 'user', target.id, target.username);

      res.json({ ok: true });
    } catch (err) {
      console.error('[admin delete user]', err);
      res.status(500).json({ error: '删除用户失败' });
    }
  });

  /* -------------------- 3. 使用时长查询与趋势统计 -------------------- */
  router.get('/usage', async (req, res) => {
    try {
      const rawDays = String(req.query.days || '7').trim();
      const allowedDays = new Set(['1', '7', '30', '90', 'all']);
      const days = allowedDays.has(rawDays) ? rawDays : '7';
      const userIdFilter = String(req.query.userId || '').trim();
      const q = String(req.query.q || '').trim();

      const dayNum = days === 'all' ? null : Number(days);
      const startDate = dayNum !== null ? getChinaDateOffset(dayNum - 1) : null;

      const dailyWhere: string[] = [];
      const dailyParams: unknown[] = [];
      if (startDate) {
        dailyParams.push(startDate);
        dailyWhere.push(`usage_date >= $${dailyParams.length}`);
      }
      if (userIdFilter && isUuid(userIdFilter)) {
        dailyParams.push(userIdFilter);
        dailyWhere.push(`user_id = $${dailyParams.length}`);
      }
      const dailyWhereSql = dailyWhere.length > 0 ? `WHERE ${dailyWhere.join(' AND ')}` : '';

      const trendRes = await db.query<Record<string, unknown>>(
        `SELECT
           usage_date,
           COUNT(DISTINCT CASE WHEN active_seconds > 0 THEN user_id END) AS active_users,
           COALESCE(SUM(active_seconds), 0) AS active_seconds,
           COALESCE(SUM(practice_seconds), 0) AS practice_seconds,
           COALESCE(SUM(exam_seconds), 0) AS exam_seconds
         FROM user_usage_daily
         ${dailyWhereSql}
         GROUP BY usage_date
         ORDER BY usage_date ASC`,
        dailyParams
      );

      const trendMap = new Map<string, AdminUsageDailyPoint>();
      for (const r of trendRes.rows) {
        const d = String(r.usage_date);
        trendMap.set(d, {
          date: d,
          activeUsers: Number(r.active_users ?? 0),
          activeSeconds: Number(r.active_seconds ?? 0),
          practiceSeconds: Number(r.practice_seconds ?? 0),
          examSeconds: Number(r.exam_seconds ?? 0),
        });
      }

      const dailyTrend: AdminUsageDailyPoint[] = [];
      if (dayNum !== null && dayNum <= 31) {
        for (let i = dayNum - 1; i >= 0; i -= 1) {
          const d = getChinaDateOffset(i);
          dailyTrend.push(
            trendMap.get(d) || {
              date: d,
              activeUsers: 0,
              activeSeconds: 0,
              practiceSeconds: 0,
              examSeconds: 0,
            }
          );
        }
      } else {
        dailyTrend.push(...Array.from(trendMap.values()));
      }

      const rankJoinParts: string[] = ['d.user_id = u.id'];
      const rankParams: unknown[] = [];
      if (startDate) {
        rankParams.push(startDate);
        rankJoinParts.push(`d.usage_date >= $${rankParams.length}`);
      }
      const rankWhereParts: string[] = ['1 = 1'];
      if (userIdFilter && isUuid(userIdFilter)) {
        rankParams.push(userIdFilter);
        rankWhereParts.push(`u.id = $${rankParams.length}`);
      }
      if (q) {
        rankParams.push(`%${q}%`);
        rankWhereParts.push(
          `(u.username ILIKE $${rankParams.length} OR u.nickname ILIKE $${rankParams.length} OR u.email ILIKE $${rankParams.length})`
        );
      }

      const rankRes = await db.query<Record<string, unknown>>(
        `SELECT
           u.id AS user_id,
           u.username,
           u.nickname,
           u.role,
           COALESCE(u.is_disabled, FALSE) AS is_disabled,
           u.last_active_at,
           COALESCE(SUM(d.active_seconds), 0) AS active_seconds,
           COALESCE(SUM(d.practice_seconds), 0) AS practice_seconds,
           COALESCE(SUM(d.exam_seconds), 0) AS exam_seconds,
           COUNT(DISTINCT CASE WHEN d.active_seconds > 0 THEN d.usage_date END) AS active_days,
           COALESCE(MAX(d.last_path), '') AS last_path
         FROM users u
         LEFT JOIN user_usage_daily d ON ${rankJoinParts.join(' AND ')}
         WHERE ${rankWhereParts.join(' AND ')}
         GROUP BY u.id
         ORDER BY COALESCE(SUM(d.active_seconds), 0) DESC, u.last_active_at DESC NULLS LAST, u.created_at DESC`,
        rankParams
      );

      const userRanking: AdminUsageUserRank[] = rankRes.rows.map((r) => {
        const uname = String(r.username);
        return {
          userId: String(r.user_id),
          username: uname,
          nickname: sanitizeDisplayName(r.nickname, uname),
          role: (r.role as UserRole) || 'member',
          isDisabled: Boolean(r.is_disabled),
          activeSeconds: Number(r.active_seconds ?? 0),
          practiceSeconds: Number(r.practice_seconds ?? 0),
          examSeconds: Number(r.exam_seconds ?? 0),
          activeDays: Number(r.active_days ?? 0),
          lastActiveAt: r.last_active_at ? new Date(String(r.last_active_at)).toISOString() : null,
          lastPath: String(r.last_path || ''),
        };
      });

      const totalSeconds = userRanking.reduce((s, u) => s + u.activeSeconds, 0);
      const practiceSeconds = userRanking.reduce((s, u) => s + u.practiceSeconds, 0);
      const examSeconds = userRanking.reduce((s, u) => s + u.examSeconds, 0);
      const activeUsers = userRanking.filter((u) => u.activeSeconds > 0).length;

      let userDaily: AdminUsageResponse['userDaily'];
      if (userIdFilter && isUuid(userIdFilter)) {
        const uParams: unknown[] = [userIdFilter];
        const uDateClause = startDate ? `AND usage_date >= $2` : '';
        if (startDate) uParams.push(startDate);
        const { rows: uDailyRows } = await db.query<Record<string, unknown>>(
          `SELECT usage_date, active_seconds, practice_seconds, exam_seconds, heartbeat_count, last_path
           FROM user_usage_daily
           WHERE user_id = $1 ${uDateClause}
           ORDER BY usage_date DESC`,
          uParams
        );
        userDaily = uDailyRows.map((r) => ({
          date: String(r.usage_date),
          activeSeconds: Number(r.active_seconds ?? 0),
          practiceSeconds: Number(r.practice_seconds ?? 0),
          examSeconds: Number(r.exam_seconds ?? 0),
          heartbeatCount: Number(r.heartbeat_count ?? 0),
          lastPath: String(r.last_path || ''),
        }));
      }

      const payload: AdminUsageResponse = {
        days,
        startDate,
        summary: {
          totalSeconds,
          practiceSeconds,
          examSeconds,
          activeUsers,
          avgSecondsPerActiveUser: activeUsers > 0 ? Math.round(totalSeconds / activeUsers) : 0,
        },
        dailyTrend,
        userRanking,
        ...(userDaily ? { userDaily } : {}),
      };

      res.json(payload);
    } catch (err) {
      console.error('[admin usage]', err);
      res.status(500).json({ error: '查询使用时长统计失败' });
    }
  });

  /* -------------------- 4. 全站题库管理 -------------------- */
  router.get('/banks', async (req, res) => {
    try {
      const q = String(req.query.q ?? '').trim();
      const visibility = String(req.query.visibility ?? '').trim();
      const ownerId = String(req.query.ownerId ?? '').trim();

      const params: unknown[] = [];
      const clauses: string[] = ['1 = 1'];
      if (q) {
        params.push(`%${q}%`);
        clauses.push(
          `(b.title ILIKE $${params.length} OR b.category ILIKE $${params.length} OR u.username ILIKE $${params.length} OR u.nickname ILIKE $${params.length})`
        );
      }
      if (visibility === 'public' || visibility === 'private') {
        params.push(visibility);
        clauses.push(`b.visibility = $${params.length}`);
      }
      if (ownerId && isUuid(ownerId)) {
        params.push(ownerId);
        clauses.push(`b.owner_id = $${params.length}`);
      }

      const { rows } = await db.query<Record<string, unknown>>(
        `SELECT
           b.*,
           u.username AS owner_username,
           u.nickname AS owner_nickname,
           (SELECT COUNT(*) FROM questions q WHERE q.bank_id = b.id) AS question_count,
           (SELECT COUNT(*) FROM questions q WHERE q.bank_id = b.id AND q.star_rating > 0) AS rated_count,
           (SELECT COUNT(*) FROM chapters c WHERE c.bank_id = b.id) AS chapter_count,
           (SELECT COUNT(*) FROM bank_shares bs WHERE bs.bank_id = b.id) AS shared_user_count
         FROM question_banks b
         JOIN users u ON u.id = b.owner_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY b.updated_at DESC`,
        params
      );

      const banks: AdminBankItem[] = rows.map((r) => {
        const ownerUname = String(r.owner_username || '');
        return {
          id: String(r.id),
          ownerId: String(r.owner_id),
          ownerUsername: ownerUname,
          ownerNickname: sanitizeDisplayName(r.owner_nickname, ownerUname),
          title: String(r.title),
          description: String(r.description || ''),
          category: String(r.category || '默认分类'),
          visibility: (r.visibility as 'private' | 'public') || 'private',
          cloneCount: Number(r.clone_count ?? 0),
          questionCount: Number(r.question_count ?? 0),
          ratedCount: Number(r.rated_count ?? 0),
          chapterCount: Number(r.chapter_count ?? 0),
          shareEnabled: Boolean(r.share_enabled),
          sharedUserCount: Number(r.shared_user_count ?? 0),
          createdAt: new Date(String(r.created_at)).toISOString(),
          updatedAt: new Date(String(r.updated_at)).toISOString(),
        };
      });

      res.json({ banks });
    } catch (err) {
      console.error('[admin list banks]', err);
      res.status(500).json({ error: '获取全站题库列表失败' });
    }
  });

  router.put('/banks/:id', async (req, res) => {
    try {
      const bankId = String(req.params.id || '');
      if (!isUuid(bankId)) {
        res.status(404).json({ error: '题库不存在' });
        return;
      }

      const { rows } = await db.query<{
        id: string;
        owner_id: string;
        title: string;
        description: string;
        category: string;
        visibility: 'private' | 'public';
        share_enabled: boolean;
        share_code: string | null;
        share_password: string;
      }>('SELECT * FROM question_banks WHERE id = $1', [bankId]);
      if (rows.length === 0) {
        res.status(404).json({ error: '题库不存在' });
        return;
      }

      const bank = rows[0];
      const nextTitle = isPresent(req.body?.title)
        ? String(req.body.title).trim() || bank.title
        : bank.title;
      const nextDesc = isPresent(req.body?.description)
        ? String(req.body.description).trim()
        : bank.description;
      const nextCat = isPresent(req.body?.category)
        ? String(req.body.category).trim() || bank.category
        : bank.category;
      const nextVis =
        req.body?.visibility === 'public' || req.body?.visibility === 'private'
          ? req.body.visibility
          : bank.visibility;

      let nextOwnerId = bank.owner_id;
      if (isPresent(req.body?.ownerId) && String(req.body.ownerId) !== bank.owner_id) {
        const candidateOwner = String(req.body.ownerId).trim();
        if (!isUuid(candidateOwner)) {
          res.status(400).json({ error: '目标归属用户不存在' });
          return;
        }
        const { rows: ownerRows } = await db.query<{ id: string }>(
          'SELECT id FROM users WHERE id = $1',
          [candidateOwner]
        );
        if (ownerRows.length === 0) {
          res.status(400).json({ error: '目标归属用户不存在' });
          return;
        }
        nextOwnerId = candidateOwner;
      }

      const disableShare = Boolean(req.body?.disableShare);
      const nextShareEnabled = disableShare ? false : Boolean(bank.share_enabled);
      const nextShareCode = disableShare ? null : bank.share_code;
      const nextSharePassword = disableShare ? '' : bank.share_password;

      await db.query(
        `UPDATE question_banks
         SET owner_id = $1, title = $2, description = $3, category = $4, visibility = $5,
             share_enabled = $6, share_code = $7, share_password = $8, updated_at = NOW()
         WHERE id = $9`,
        [
          nextOwnerId,
          nextTitle,
          nextDesc,
          nextCat,
          nextVis,
          nextShareEnabled,
          nextShareCode,
          nextSharePassword,
          bank.id,
        ]
      );

      if (nextOwnerId !== bank.owner_id) {
        await db.query('DELETE FROM bank_shares WHERE bank_id = $1 AND user_id = $2', [
          bank.id,
          nextOwnerId,
        ]);
      }

      await writeAuditLog(db, req.user!, 'update_bank', 'bank', bank.id, nextTitle, {
        visibility: nextVis,
        ownerId: nextOwnerId,
        disableShare,
      });

      res.json({ ok: true });
    } catch (err) {
      console.error('[admin update bank]', err);
      res.status(500).json({ error: '更新题库失败' });
    }
  });

  router.delete('/banks/:id', async (req, res) => {
    try {
      const bankId = String(req.params.id || '');
      if (!isUuid(bankId)) {
        res.status(404).json({ error: '题库不存在' });
        return;
      }
      const { rows } = await db.query<{ id: string; title: string }>(
        'SELECT id, title FROM question_banks WHERE id = $1',
        [bankId]
      );
      if (rows.length === 0) {
        res.status(404).json({ error: '题库不存在' });
        return;
      }

      await db.query('DELETE FROM question_banks WHERE id = $1', [rows[0].id]);
      await writeAuditLog(db, req.user!, 'delete_bank', 'bank', rows[0].id, rows[0].title);

      res.json({ ok: true });
    } catch (err) {
      console.error('[admin delete bank]', err);
      res.status(500).json({ error: '删除题库失败' });
    }
  });

  // 管理端：针对任意题库发起分批全局 AI 答案校验
  router.post('/banks/:id/ai-audit-answers', async (req, res) => {
    try {
      const bankId = String(req.params.id || '');
      if (!isUuid(bankId)) {
        res.status(404).json({ error: '题库不存在' });
        return;
      }

      const { rows: bankRows } = await db.query<{ id: string; title: string }>(
        'SELECT id, title FROM question_banks WHERE id = $1',
        [bankId]
      );
      if (bankRows.length === 0) {
        res.status(404).json({ error: '题库不存在' });
        return;
      }
      const bankTitle = String(bankRows[0].title);

      const offset = Math.max(0, Math.floor(Number(req.body?.offset ?? 0) || 0));
      const limit = Math.min(30, Math.max(1, Math.floor(Number(req.body?.limit ?? 12) || 12)));
      const autoApplyHighConfidence = Boolean(req.body?.autoApplyHighConfidence);

      const result = await runBankAnswerAuditBatch(db, {
        bankId,
        bankTitle,
        userId: req.user!.userId,
        offset,
        limit,
        autoApplyHighConfidence,
      });

      if (result.processedCount > 0) {
        await writeAuditLog(db, req.user!, 'audit_bank_answers', 'bank', bankId, bankTitle, {
          offset,
          processedCount: result.processedCount,
          totalQuestions: result.totalQuestions,
          ...result.summary,
          autoApplyHighConfidence,
        });
      }

      res.json(result);
    } catch (err) {
      console.error('[admin ai-audit-answers]', err);
      const msg = err instanceof Error ? err.message : 'AI 全局答案校验失败';
      const status = msg.includes('API Key') ? 400 : 500;
      res.status(status).json({ error: msg });
    }
  });

  // 管理端：采纳 AI 答案校验修正并落库
  router.post('/banks/:id/ai-audit-answers/apply', async (req, res) => {
    try {
      const bankId = String(req.params.id || '');
      if (!isUuid(bankId)) {
        res.status(404).json({ error: '题库不存在' });
        return;
      }

      const rawFixes = Array.isArray(req.body?.fixes)
        ? (req.body.fixes as Array<Record<string, unknown>>)
        : [];
      if (rawFixes.length === 0) {
        res.status(400).json({ error: '请至少选择 1 道需要修正的题目' });
        return;
      }

      const { rows: bankRows } = await db.query<{ id: string; title: string }>(
        'SELECT id, title FROM question_banks WHERE id = $1',
        [bankId]
      );
      if (bankRows.length === 0) {
        res.status(404).json({ error: '题库不存在' });
        return;
      }
      const bankTitle = String(bankRows[0].title);

      const { appliedCount, skippedCount } = await applyBankAnswerAuditFixes(db, bankId, rawFixes);

      await writeAuditLog(db, req.user!, 'apply_ai_answer_audit', 'bank', bankId, bankTitle, {
        requestedCount: rawFixes.length,
        appliedCount,
        skippedCount,
      });

      res.json({ ok: true, appliedCount, skippedCount });
    } catch (err) {
      console.error('[admin apply ai-audit-answers]', err);
      res.status(500).json({ error: '应用答案修正失败' });
    }
  });

  /* -------------------- 5. 全站考场与 AI 任务管理 -------------------- */
  router.get('/exams', async (_req, res) => {
    try {
      const { rows } = await db.query<Record<string, unknown>>(
        `SELECT
           e.*,
           u.username AS creator_username,
           u.nickname AS creator_nickname,
           b.title AS bank_title,
           (SELECT COUNT(*) FROM exam_submissions s WHERE s.exam_id = e.id) AS submission_count,
           (SELECT ROUND(AVG(s.score)::numeric, 1) FROM exam_submissions s WHERE s.exam_id = e.id) AS avg_score,
           (SELECT ROUND(100.0 * COALESCE(SUM(CASE WHEN s.is_passed THEN 1 ELSE 0 END), 0) / NULLIF(COUNT(*), 0), 0)
            FROM exam_submissions s WHERE s.exam_id = e.id) AS pass_rate
         FROM exams e
         JOIN users u ON u.id = e.creator_id
         LEFT JOIN question_banks b ON b.id = e.bank_id
         ORDER BY e.created_at DESC
         LIMIT 200`
      );

      const exams: AdminExamItem[] = rows.map((r) => {
        const snapshot = Array.isArray(r.questions_snapshot) ? r.questions_snapshot : [];
        const creatorUname = String(r.creator_username || '');
        return {
          id: String(r.id),
          creatorId: String(r.creator_id),
          creatorUsername: creatorUname,
          creatorNickname: sanitizeDisplayName(r.creator_nickname, creatorUname),
          bankId: r.bank_id ? String(r.bank_id) : null,
          bankTitle: String(r.bank_title || ''),
          title: String(r.title),
          examType: r.exam_type as 'mock' | 'published',
          shareCode: String(r.share_code),
          status: r.status as 'active' | 'closed',
          questionCount: snapshot.length,
          durationMinutes: Number(r.duration_minutes ?? 60),
          submissionCount: Number(r.submission_count ?? 0),
          avgScore: r.avg_score !== null && r.avg_score !== undefined ? Number(r.avg_score) : null,
          passRate: r.pass_rate !== null && r.pass_rate !== undefined ? Number(r.pass_rate) : null,
          createdAt: new Date(String(r.created_at)).toISOString(),
        };
      });

      res.json({ exams });
    } catch (err) {
      console.error('[admin list exams]', err);
      res.status(500).json({ error: '获取全站考场列表失败' });
    }
  });

  router.put('/exams/:id', async (req, res) => {
    try {
      const examId = String(req.params.id || '');
      if (!isUuid(examId)) {
        res.status(404).json({ error: '考试不存在' });
        return;
      }
      const { rows } = await db.query<{ id: string; title: string; status: string }>(
        'SELECT id, title, status FROM exams WHERE id = $1',
        [examId]
      );
      if (rows.length === 0) {
        res.status(404).json({ error: '考试不存在' });
        return;
      }
      const cur = rows[0];
      const nextStatus =
        req.body?.status === 'active' || req.body?.status === 'closed'
          ? req.body.status
          : cur.status;
      const nextTitle = isPresent(req.body?.title)
        ? String(req.body.title).trim() || cur.title
        : cur.title;

      await db.query('UPDATE exams SET status = $1, title = $2 WHERE id = $3', [
        nextStatus,
        nextTitle,
        cur.id,
      ]);
      await writeAuditLog(db, req.user!, 'update_exam', 'exam', cur.id, nextTitle, {
        status: nextStatus,
      });
      res.json({ ok: true });
    } catch (err) {
      console.error('[admin update exam]', err);
      res.status(500).json({ error: '更新考试状态失败' });
    }
  });

  router.delete('/exams/:id', async (req, res) => {
    try {
      const examId = String(req.params.id || '');
      if (!isUuid(examId)) {
        res.status(404).json({ error: '考试不存在' });
        return;
      }
      const { rows } = await db.query<{ id: string; title: string }>(
        'SELECT id, title FROM exams WHERE id = $1',
        [examId]
      );
      if (rows.length === 0) {
        res.status(404).json({ error: '考试不存在' });
        return;
      }
      await db.query('DELETE FROM exams WHERE id = $1', [rows[0].id]);
      await writeAuditLog(db, req.user!, 'delete_exam', 'exam', rows[0].id, rows[0].title);
      res.json({ ok: true });
    } catch (err) {
      console.error('[admin delete exam]', err);
      res.status(500).json({ error: '删除考试失败' });
    }
  });

  router.get('/ai-jobs', async (req, res) => {
    try {
      const categoryFilter = String(req.query.category || 'all').trim();
      const statusFilter = String(req.query.status || 'all').trim();
      const limitParam = Number(req.query.limit ?? 100);
      const limit = Number.isFinite(limitParam) ? Math.min(200, Math.max(1, Math.floor(limitParam))) : 100;

      const aiManager = getAiJobManager(db);
      const auditManager = getBankAuditJobManager(db);

      const [extractRes, auditRes] = await Promise.all([
        db.query<Record<string, unknown>>(
          `SELECT
             j.id, j.user_id, j.job_type, j.status, j.source_filename, j.source_char_count,
             j.target_bank_id, j.new_bank_title, j.progress_pct, j.current_chunk, j.total_chunks,
             j.progress_message, j.model_used, j.result_summary,
             j.imported_bank_id, j.imported_count, j.skipped_count, j.telemetry, j.error_message,
             j.created_at, j.started_at, j.finished_at, j.updated_at,
             u.username, u.nickname,
             tb.title AS target_bank_title,
             ib.title AS imported_bank_title
           FROM ai_conversion_jobs j
           JOIN users u ON u.id = j.user_id
           LEFT JOIN question_banks tb ON tb.id = j.target_bank_id
           LEFT JOIN question_banks ib ON ib.id = j.imported_bank_id
           ORDER BY j.created_at DESC
           LIMIT 100`
        ),
        db.query<Record<string, unknown>>(
          `SELECT
             a.id, a.bank_id, a.user_id, a.status, a.total_questions, a.processed_count,
             a.correct_count, a.suspect_count, a.incorrect_count, a.applied_count,
             a.progress_pct, a.progress_message, a.model_used, a.telemetry, a.error_message,
             a.created_at, a.started_at, a.finished_at, a.updated_at,
             u.username, u.nickname,
             qb.title AS bank_title
           FROM bank_audit_jobs a
           JOIN users u ON u.id = a.user_id
           LEFT JOIN question_banks qb ON qb.id = a.bank_id
           ORDER BY a.created_at DESC
           LIMIT 100`
        ),
      ]);

      const extractItems = extractRes.rows.map((r) =>
        mapExtractRowToAdminItem(r, aiManager.getLiveTelemetry(String(r.id)))
      );
      const auditItems = auditRes.rows.map((r) =>
        mapAuditRowToAdminItem(r, auditManager.getLiveTelemetry(String(r.id)))
      );

      const allJobs = [...extractItems, ...auditItems].sort(
        (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)
      );

      let totalLatencyMs = 0;
      let totalCompletionTokens = 0;
      let totalPromptTokens = 0;
      let totalTokens = 0;
      let activeTokensPerSec = 0;
      let running = 0;
      let queued = 0;
      let completed = 0;
      let failed = 0;
      let cancelled = 0;
      let totalImportedCount = 0;
      let totalAppliedCount = 0;

      for (const job of allJobs) {
        if (job.status === 'running') {
          running += 1;
          activeTokensPerSec += job.telemetry.currentTokensPerSec || 0;
        } else if (job.status === 'queued') {
          queued += 1;
        } else if (job.status === 'completed') {
          completed += 1;
        } else if (job.status === 'failed') {
          failed += 1;
        } else if (job.status === 'cancelled') {
          cancelled += 1;
        }
        totalPromptTokens += job.telemetry.promptTokens || 0;
        totalCompletionTokens += job.telemetry.completionTokens || 0;
        totalTokens += job.telemetry.totalTokens || 0;
        totalLatencyMs += job.telemetry.totalLatencyMs || 0;
        totalImportedCount += job.importedCount || 0;
        totalAppliedCount += job.appliedCount || 0;
      }

      const summary: AdminAiJobsSummary = {
        total: allJobs.length,
        running,
        queued,
        completed,
        failed,
        cancelled,
        extractCount: extractItems.length,
        auditCount: auditItems.length,
        totalPromptTokens,
        totalCompletionTokens,
        totalTokens,
        activeTokensPerSec: Math.round(activeTokensPerSec * 10) / 10,
        avgTokensPerSec:
          totalLatencyMs > 0
            ? Math.round((totalCompletionTokens / (totalLatencyMs / 1000)) * 10) / 10
            : 0,
        totalImportedCount,
        totalAppliedCount,
      };

      const filteredJobs = allJobs
        .filter((j) => {
          if (categoryFilter === 'extract' || categoryFilter === 'audit') {
            if (j.category !== categoryFilter) return false;
          }
          if (statusFilter && statusFilter !== 'all') {
            if (statusFilter === 'active') {
              return j.status === 'running' || j.status === 'queued';
            }
            if (j.status !== statusFilter) return false;
          }
          return true;
        })
        .slice(0, limit);

      res.json({ jobs: filteredJobs, summary });
    } catch (err) {
      console.error('[admin list ai jobs]', err);
      res.status(500).json({ error: '获取全站 AI 任务列表失败' });
    }
  });

  router.get('/ai-jobs/:category/:id', async (req, res) => {
    try {
      const category = String(req.params.category || '') as AdminAiJobCategory;
      const jobId = String(req.params.id || '');
      if ((category !== 'extract' && category !== 'audit') || !isUuid(jobId)) {
        res.status(404).json({ error: 'AI 任务不存在' });
        return;
      }

      if (category === 'extract') {
        const { rows } = await db.query<Record<string, unknown>>(
          `SELECT
             j.id, j.user_id, j.job_type, j.status, j.source_filename, j.source_char_count,
             j.options, j.target_bank_id, j.new_bank_title, j.auto_import,
             j.progress_pct, j.current_chunk, j.total_chunks, j.progress_message,
             j.model_used, j.detected_answer_key, j.result_drafts, j.result_summary,
             j.imported_bank_id, j.imported_count, j.skipped_count, j.telemetry, j.error_message,
             j.created_at, j.started_at, j.finished_at, j.updated_at,
             u.username, u.nickname,
             tb.title AS target_bank_title,
             ib.title AS imported_bank_title
           FROM ai_conversion_jobs j
           JOIN users u ON u.id = j.user_id
           LEFT JOIN question_banks tb ON tb.id = j.target_bank_id
           LEFT JOIN question_banks ib ON ib.id = j.imported_bank_id
           WHERE j.id = $1`,
          [jobId]
        );
        if (rows.length === 0) {
          res.status(404).json({ error: 'AI 任务不存在' });
          return;
        }
        const r = rows[0];
        const baseItem = mapExtractRowToAdminItem(
          r,
          getAiJobManager(db).getLiveTelemetry(jobId)
        );
        const drafts = parseAdminJsonValue<ParsedQuestionDraft[]>(r.result_drafts, []);
        const summary = parseAdminJsonValue<ImportValidationSummary>(r.result_summary, {
          total: drafts.length,
          validCount: 0,
          errorCount: 0,
          warningCount: 0,
          duplicateCount: 0,
        });
        const typeCounts = new Map<QuestionType, number>();
        for (const d of drafts) {
          typeCounts.set(d.type, (typeCounts.get(d.type) ?? 0) + 1);
        }
        const typeBreakdown = Array.from(typeCounts.entries()).map(([type, count]) => ({
          type,
          label: QUESTION_TYPE_LABELS[type] || type,
          count,
        }));
        const draftPreviews: AdminAiJobExtractedDraftPreview[] = drafts
          .slice(0, 200)
          .map((d, idx) => ({
            index: idx + 1,
            type: d.type,
            stem: String(d.stem || ''),
            answer: String(d.answer || ''),
            explanation: String(d.explanation || ''),
            chapterTitle: String(d.chapterTitle || ''),
            optionCount: Array.isArray(d.options) ? d.options.length : 0,
            valid: !Array.isArray(d.errors) || d.errors.length === 0,
            duplicate: Boolean(d.isDuplicate),
            warnings: Array.isArray(d.warnings) ? d.warnings : [],
            errors: Array.isArray(d.errors) ? d.errors : [],
          }));

        const detail: AdminAiJobDetail = {
          ...baseItem,
          extractedCount: Math.max(baseItem.extractedCount, drafts.length),
          autoImport: Boolean(r.auto_import),
          newBankTitle: String(r.new_bank_title || ''),
          importedBankId: r.imported_bank_id ? String(r.imported_bank_id) : null,
          importedBankTitle: String(r.imported_bank_title || ''),
          detectedAnswerKey: Boolean(r.detected_answer_key),
          options: parseAdminJsonValue<Record<string, unknown>>(r.options, {}),
          resultSummary: summary,
          typeBreakdown,
          draftPreviews,
          draftTotalCount: drafts.length,
          autoApplyHighConfidence: false,
          auditItems: [],
        };
        res.json({ job: detail });
        return;
      }

      const { rows } = await db.query<Record<string, unknown>>(
        `SELECT
           a.id, a.bank_id, a.user_id, a.status, a.total_questions, a.processed_count,
           a.correct_count, a.suspect_count, a.incorrect_count, a.applied_count,
           a.auto_apply_high_confidence, a.progress_pct, a.progress_message, a.model_used,
           a.items, a.telemetry, a.error_message,
           a.created_at, a.started_at, a.finished_at, a.updated_at,
           u.username, u.nickname,
           qb.title AS bank_title
         FROM bank_audit_jobs a
         JOIN users u ON u.id = a.user_id
         LEFT JOIN question_banks qb ON qb.id = a.bank_id
         WHERE a.id = $1`,
        [jobId]
      );
      if (rows.length === 0) {
        res.status(404).json({ error: 'AI 校题任务不存在' });
        return;
      }
      const r = rows[0];
      const baseItem = mapAuditRowToAdminItem(
        r,
        getBankAuditJobManager(db).getLiveTelemetry(jobId)
      );
      const auditItems = parseAdminJsonValue<BankAuditResultItem[]>(r.items, []);
      const detail: AdminAiJobDetail = {
        ...baseItem,
        autoImport: false,
        newBankTitle: '',
        importedBankId: null,
        importedBankTitle: '',
        detectedAnswerKey: false,
        options: {},
        resultSummary: null,
        typeBreakdown: [],
        draftPreviews: [],
        draftTotalCount: 0,
        autoApplyHighConfidence: Boolean(r.auto_apply_high_confidence),
        auditItems,
      };
      res.json({ job: detail });
    } catch (err) {
      console.error('[admin get ai job detail]', err);
      res.status(500).json({ error: '获取 AI 任务详情失败' });
    }
  });

  router.post('/ai-jobs/:category/:id/cancel', async (req, res) => {
    try {
      const category = String(req.params.category || '') as AdminAiJobCategory;
      const jobId = String(req.params.id || '');
      if ((category !== 'extract' && category !== 'audit') || !isUuid(jobId)) {
        res.status(404).json({ error: 'AI 任务不存在' });
        return;
      }

      const result =
        category === 'extract'
          ? await getAiJobManager(db).adminCancelJob(jobId)
          : await getBankAuditJobManager(db).adminCancelJob(jobId);

      if (!result) {
        res.status(404).json({ error: 'AI 任务不存在' });
        return;
      }

      await writeAuditLog(
        db,
        req.user!,
        'cancel_ai_job',
        category === 'extract' ? 'ai_job' : 'bank_audit_job',
        jobId,
        `${category}:${jobId}`
      );
      res.json({ ok: true, status: result.status });
    } catch (err) {
      console.error('[admin cancel ai job]', err);
      res.status(500).json({ error: '终止 AI 任务失败' });
    }
  });

  router.delete('/ai-jobs/:category/:id', async (req, res) => {
    try {
      const category = String(req.params.category || '') as AdminAiJobCategory;
      const jobId = String(req.params.id || '');
      if ((category !== 'extract' && category !== 'audit') || !isUuid(jobId)) {
        res.status(404).json({ error: 'AI 任务不存在' });
        return;
      }

      if (category === 'extract') {
        const { rows } = await db.query<{ id: string; status: string; source_filename: string }>(
          'SELECT id, status, source_filename FROM ai_conversion_jobs WHERE id = $1',
          [jobId]
        );
        if (rows.length === 0) {
          res.status(404).json({ error: 'AI 任务不存在' });
          return;
        }
        if (rows[0].status === 'running' || rows[0].status === 'queued') {
          res.status(400).json({ error: '运行或排队中的 AI 任务请先终止后再清理' });
          return;
        }
        await db.query('DELETE FROM ai_conversion_jobs WHERE id = $1', [rows[0].id]);
        await writeAuditLog(
          db,
          req.user!,
          'delete_ai_job',
          'ai_job',
          rows[0].id,
          rows[0].source_filename || rows[0].id
        );
        res.json({ ok: true });
        return;
      }

      const { rows } = await db.query<{ id: string; status: string }>(
        'SELECT id, status FROM bank_audit_jobs WHERE id = $1',
        [jobId]
      );
      if (rows.length === 0) {
        res.status(404).json({ error: 'AI 校题任务不存在' });
        return;
      }
      if (rows[0].status === 'running' || rows[0].status === 'queued') {
        res.status(400).json({ error: '运行或排队中的 AI 校题任务请先终止后再清理' });
        return;
      }
      await db.query('DELETE FROM bank_audit_jobs WHERE id = $1', [rows[0].id]);
      await writeAuditLog(
        db,
        req.user!,
        'delete_ai_job',
        'bank_audit_job',
        rows[0].id,
        rows[0].id
      );
      res.json({ ok: true });
    } catch (err) {
      console.error('[admin delete ai job by category]', err);
      res.status(500).json({ error: '删除 AI 任务记录失败' });
    }
  });

  router.delete('/ai-jobs/:id', async (req, res) => {
    try {
      const jobId = String(req.params.id || '');
      if (!isUuid(jobId)) {
        res.status(404).json({ error: 'AI 任务不存在' });
        return;
      }
      const { rows } = await db.query<{ id: string; status: string; source_filename: string }>(
        'SELECT id, status, source_filename FROM ai_conversion_jobs WHERE id = $1',
        [jobId]
      );
      if (rows.length === 0) {
        res.status(404).json({ error: 'AI 任务不存在' });
        return;
      }
      if (rows[0].status === 'running' || rows[0].status === 'queued') {
        res.status(400).json({ error: '运行或排队中的 AI 任务请先终止后再清理' });
        return;
      }
      await db.query('DELETE FROM ai_conversion_jobs WHERE id = $1', [rows[0].id]);
      await writeAuditLog(
        db,
        req.user!,
        'delete_ai_job',
        'ai_job',
        rows[0].id,
        rows[0].source_filename || rows[0].id
      );
      res.json({ ok: true });
    } catch (err) {
      console.error('[admin delete ai job]', err);
      res.status(500).json({ error: '删除 AI 任务记录失败' });
    }
  });

  router.get('/ai-call-logs', async (req, res) => {
    try {
      const featureFilter = String(req.query.feature || 'all').trim();
      const statusFilter = String(req.query.status || 'all').trim();
      const userIdFilter = String(req.query.userId || '').trim();
      const q = String(req.query.q || '').trim();
      const daysParam = String(req.query.days || '30').trim();
      const limitParam = Number(req.query.limit ?? 80);
      const limit = Number.isFinite(limitParam) ? Math.min(200, Math.max(1, Math.floor(limitParam))) : 80;

      let windowStartIso: string | null = null;
      if (daysParam === '1') {
        windowStartIso = getChinaDayUtcStartIso(getChinaDateOffset(0));
      } else if (daysParam === '7') {
        windowStartIso = getChinaDayUtcStartIso(getChinaDateOffset(6));
      } else if (daysParam !== 'all') {
        windowStartIso = getChinaDayUtcStartIso(getChinaDateOffset(29));
      }
      const todayStartIso = getChinaDayUtcStartIso(getChinaDateString());

      const baseWhere = windowStartIso ? 'WHERE l.created_at >= $1::timestamptz' : '';
      const baseParams = windowStartIso ? [windowStartIso] : [];

      const aggParams = windowStartIso ? [todayStartIso, windowStartIso] : [todayStartIso];
      const aggWhere = windowStartIso ? 'WHERE created_at >= $2::timestamptz' : '';

      const logClauses: string[] = [];
      const logParams: unknown[] = [];
      const pushParam = (val: unknown) => {
        logParams.push(val);
        return `$${logParams.length}`;
      };

      if (windowStartIso) {
        logClauses.push(`l.created_at >= ${pushParam(windowStartIso)}::timestamptz`);
      }
      if (featureFilter && featureFilter !== 'all') {
        logClauses.push(`l.feature = ${pushParam(featureFilter)}`);
      }
      if (statusFilter === 'ok' || statusFilter === 'error') {
        logClauses.push(`l.status = ${pushParam(statusFilter)}`);
      }
      if (userIdFilter && isUuid(userIdFilter)) {
        logClauses.push(`l.user_id = ${pushParam(userIdFilter)}`);
      }
      if (q) {
        const pat = `%${q}%`;
        const p = pushParam(pat);
        logClauses.push(
          `(COALESCE(u.username, '') ILIKE ${p} OR COALESCE(u.nickname, '') ILIKE ${p} OR l.model ILIKE ${p} OR l.target_label ILIKE ${p} OR l.error_message ILIKE ${p})`
        );
      }

      const logWhereSql = logClauses.length > 0 ? `WHERE ${logClauses.join(' AND ')}` : '';
      const limitPlaceholder = pushParam(limit);

      const [featureAggRes, userRankRes, logsRes] = await Promise.all([
        db.query<Record<string, unknown>>(
          `SELECT
             feature,
             status,
             COUNT(*) AS cnt,
             COALESCE(SUM(prompt_tokens), 0) AS pt,
             COALESCE(SUM(completion_tokens), 0) AS ct,
             COALESCE(SUM(total_tokens), 0) AS tt,
             COALESCE(SUM(latency_ms), 0) AS lat,
             COALESCE(SUM(CASE WHEN created_at >= $1::timestamptz THEN 1 ELSE 0 END), 0) AS today_cnt,
             COALESCE(SUM(CASE WHEN created_at >= $1::timestamptz THEN total_tokens ELSE 0 END), 0) AS today_tt
           FROM ai_api_call_logs
           ${aggWhere}
           GROUP BY feature, status`,
          aggParams
        ),
        db.query<Record<string, unknown>>(
          `SELECT
             l.user_id,
             COALESCE(u.username, 'system') AS username,
             MAX(u.nickname) AS nickname,
             COUNT(*) AS cnt,
             COALESCE(SUM(CASE WHEN l.feature = 'explain' THEN 1 ELSE 0 END), 0) AS explain_cnt,
             COALESCE(SUM(l.prompt_tokens), 0) AS pt,
             COALESCE(SUM(l.completion_tokens), 0) AS ct,
             COALESCE(SUM(l.total_tokens), 0) AS tt,
             MAX(l.created_at) AS last_call_at
           FROM ai_api_call_logs l
           LEFT JOIN users u ON u.id = l.user_id
           ${baseWhere ? `${baseWhere} AND l.user_id IS NOT NULL` : 'WHERE l.user_id IS NOT NULL'}
           GROUP BY l.user_id, u.username
           ORDER BY tt DESC, cnt DESC
           LIMIT 20`,
          baseParams
        ),
        db.query<Record<string, unknown>>(
          `SELECT
             l.id, l.user_id, l.feature, l.target_type, l.target_id, l.target_label,
             l.model, l.config_source, l.endpoint_host,
             l.prompt_tokens, l.completion_tokens, l.total_tokens, l.estimated,
             l.latency_ms, l.tokens_per_sec, l.status, l.finish_reason, l.error_message,
             l.created_at,
             u.username, u.nickname
           FROM ai_api_call_logs l
           LEFT JOIN users u ON u.id = l.user_id
           ${logWhereSql}
           ORDER BY l.created_at DESC
           LIMIT ${limitPlaceholder}`,
          logParams
        ),
      ]);

      let totalCalls = 0;
      let okCalls = 0;
      let errorCalls = 0;
      let todayCalls = 0;
      let todayTokens = 0;
      let totalPromptTokens = 0;
      let totalCompletionTokens = 0;
      let totalTokens = 0;
      let totalLatencyMs = 0;

      const featureMap = new Map<AiCallFeature, AdminAiCallFeatureStat>();
      for (const r of featureAggRes.rows) {
        const rawFeat = String(r.feature || 'other') as AiCallFeature;
        const feature: AiCallFeature =
          rawFeat in AI_CALL_FEATURE_LABELS ? rawFeat : 'other';
        const cnt = Number(r.cnt ?? 0);
        const pt = Number(r.pt ?? 0);
        const ct = Number(r.ct ?? 0);
        const tt = Number(r.tt ?? 0);
        const lat = Number(r.lat ?? 0);
        const tCnt = Number(r.today_cnt ?? 0);
        const tTt = Number(r.today_tt ?? 0);

        totalCalls += cnt;
        if (String(r.status) === 'error') {
          errorCalls += cnt;
        } else {
          okCalls += cnt;
        }
        todayCalls += tCnt;
        todayTokens += tTt;
        totalPromptTokens += pt;
        totalCompletionTokens += ct;
        totalTokens += tt;
        totalLatencyMs += lat;

        const existing = featureMap.get(feature) || {
          feature,
          label: AI_CALL_FEATURE_LABELS[feature],
          callCount: 0,
          totalTokens: 0,
          promptTokens: 0,
          completionTokens: 0,
        };
        existing.callCount += cnt;
        existing.totalTokens += tt;
        existing.promptTokens += pt;
        existing.completionTokens += ct;
        featureMap.set(feature, existing);
      }

      const byFeature = Array.from(featureMap.values()).sort(
        (a, b) => b.totalTokens - a.totalTokens || b.callCount - a.callCount
      );

      const byUser: AdminAiCallUserRank[] = userRankRes.rows.map((r) => {
        const uname = String(r.username || '');
        return {
          userId: String(r.user_id),
          username: uname,
          nickname: sanitizeDisplayName(r.nickname, uname),
          callCount: Number(r.cnt ?? 0),
          explainCount: Number(r.explain_cnt ?? 0),
          promptTokens: Number(r.pt ?? 0),
          completionTokens: Number(r.ct ?? 0),
          totalTokens: Number(r.tt ?? 0),
          lastCallAt: toIsoOrNull(r.last_call_at) || new Date().toISOString(),
        };
      });

      const logs: AdminAiCallLogItem[] = logsRes.rows.map((r) => {
        const rawFeat = String(r.feature || 'other') as AiCallFeature;
        const feature: AiCallFeature =
          rawFeat in AI_CALL_FEATURE_LABELS ? rawFeat : 'other';
        const uname = String(r.username || '');
        const rawSrc = String(r.config_source || 'unknown');
        return {
          id: String(r.id),
          userId: r.user_id ? String(r.user_id) : null,
          username: uname,
          nickname: uname ? sanitizeDisplayName(r.nickname, uname) : '系统任务',
          feature,
          featureLabel: AI_CALL_FEATURE_LABELS[feature],
          targetType: String(r.target_type || ''),
          targetId: String(r.target_id || ''),
          targetLabel: String(r.target_label || ''),
          model: String(r.model || ''),
          configSource:
            rawSrc === 'personal' || rawSrc === 'system' || rawSrc === 'env'
              ? rawSrc
              : 'unknown',
          endpointHost: String(r.endpoint_host || ''),
          promptTokens: Number(r.prompt_tokens ?? 0),
          completionTokens: Number(r.completion_tokens ?? 0),
          totalTokens: Number(r.total_tokens ?? 0),
          estimated: Boolean(r.estimated),
          latencyMs: Number(r.latency_ms ?? 0),
          tokensPerSec: Number(r.tokens_per_sec ?? 0),
          status: String(r.status) === 'error' ? 'error' : 'ok',
          finishReason: String(r.finish_reason || ''),
          errorMessage: String(r.error_message || ''),
          createdAt: toIsoOrNull(r.created_at) || new Date().toISOString(),
        };
      });

      const summary: AdminAiCallLogsSummary = {
        totalCalls,
        okCalls,
        errorCalls,
        todayCalls,
        todayTokens,
        totalPromptTokens,
        totalCompletionTokens,
        totalTokens,
        avgTokensPerSec:
          totalLatencyMs > 0
            ? Math.round((totalCompletionTokens / (totalLatencyMs / 1000)) * 10) / 10
            : 0,
        avgLatencyMs: totalCalls > 0 ? Math.round(totalLatencyMs / totalCalls) : 0,
        byFeature,
        byUser,
      };

      res.json({ logs, summary });
    } catch (err) {
      console.error('[admin ai call logs]', err);
      res.status(500).json({ error: '获取全站 AI API 调用日志失败' });
    }
  });

  /* -------------------- 6. 注册策略与审计日志 -------------------- */
  router.get('/policy', async (_req, res) => {
    try {
      const policy = await getSystemPolicy(db);
      res.json({ policy });
    } catch (err) {
      console.error('[admin get policy]', err);
      res.status(500).json({ error: '读取系统策略失败' });
    }
  });

  router.put('/policy', async (req, res) => {
    try {
      const current = await getSystemPolicy(db);
      const nextPolicy = {
        allowRegistration: isPresent(req.body?.allowRegistration)
          ? Boolean(req.body.allowRegistration)
          : current.allowRegistration,
        allowWechatAutoRegister: isPresent(req.body?.allowWechatAutoRegister)
          ? Boolean(req.body.allowWechatAutoRegister)
          : current.allowWechatAutoRegister,
        requireEmailVerificationOnRegister: isPresent(req.body?.requireEmailVerificationOnRegister)
          ? Boolean(req.body.requireEmailVerificationOnRegister)
          : Boolean(current.requireEmailVerificationOnRegister),
        enableExamResultEmailNotifications: isPresent(req.body?.enableExamResultEmailNotifications)
          ? Boolean(req.body.enableExamResultEmailNotifications)
          : Boolean(current.enableExamResultEmailNotifications),
      };
      await db.query(
        `INSERT INTO system_settings (key, value, updated_at)
         VALUES ('system_policy', $1::jsonb, NOW())
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
        [JSON.stringify(nextPolicy)]
      );
      await writeAuditLog(db, req.user!, 'update_policy', 'policy', 'system_policy', '系统策略', nextPolicy);
      res.json({ policy: nextPolicy });
    } catch (err) {
      console.error('[admin put policy]', err);
      res.status(500).json({ error: '更新系统策略失败' });
    }
  });

  router.get('/mail-config', async (_req, res) => {
    try {
      const config = await getMaskedMailConfig(db);
      res.json({ config });
    } catch (err) {
      console.error('[admin get mail-config]', err);
      res.status(500).json({ error: '读取系统邮件配置失败' });
    }
  });

  router.put('/mail-config', async (req, res) => {
    try {
      const config = await saveMailConfig(db, {
        provider: req.body?.provider,
        fromName: req.body?.fromName,
        fromEmail: req.body?.fromEmail,
        smtpHost: req.body?.smtpHost,
        smtpPort: req.body?.smtpPort !== undefined ? Number(req.body.smtpPort) : undefined,
        smtpSecure: req.body?.smtpSecure !== undefined ? Boolean(req.body.smtpSecure) : undefined,
        smtpUser: req.body?.smtpUser,
        smtpPass: typeof req.body?.smtpPass === 'string' ? req.body.smtpPass : undefined,
        clearSmtpPass: Boolean(req.body?.clearSmtpPass),
        resendApiKey: typeof req.body?.resendApiKey === 'string' ? req.body.resendApiKey : undefined,
        clearResendApiKey: Boolean(req.body?.clearResendApiKey),
      });
      await writeAuditLog(db, req.user!, 'update_mail_config', 'mail', 'mail_config', '邮件发信配置', {
        provider: config.provider,
        fromEmail: config.fromEmail,
        smtpHost: config.smtpHost,
        smtpPort: config.smtpPort,
        enabled: config.enabled,
      });
      res.json({ config });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '保存邮件配置失败';
      res.status(400).json({ error: msg });
    }
  });

  router.post('/mail-config/test', async (req, res) => {
    try {
      const to = String(req.body?.to ?? '').trim();
      if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
        res.status(400).json({ error: '请输入有效的测试收件邮箱地址' });
        return;
      }
      const { messageId, latencyMs } = await sendMail(db, {
        to,
        subject: '【棱题 · PrismQ】邮件服务连通性测试',
        text: '您好，这是一封来自「棱题 · PrismQ」管理后台的测试邮件。如果您收到本邮件，说明系统邮件发送通道（验证码 / 找回密码）已配置成功！',
        html: `<div style="font-family:sans-serif;padding:24px;background:#F7F8FA;"><div style="max-width:480px;margin:0 auto;background:#fff;border:1px solid #E6E9EF;border-radius:14px;padding:24px;color:#1E293B;"><div style="font-weight:700;color:#2554A8;margin-bottom:8px;">棱题 · PrismQ</div><h3 style="margin:0 0 12px;">邮件服务测试成功</h3><p style="font-size:14px;line-height:1.6;color:#475569;margin:0;">您好，如果您收到这封邮件，说明系统邮件发信服务已配置正常，可用于注册邮箱验证码、找回密码与通知发送。</p></div></div>`,
      });
      res.json({ ok: true, latencyMs, messageId: messageId || '' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '发送测试邮件失败';
      res.status(400).json({ error: msg });
    }
  });

  router.get('/audit-logs', async (req, res) => {
    try {
      const limit = Math.min(200, Math.max(1, Number(req.query.limit ?? 50) || 50));
      const { rows } = await db.query<Record<string, unknown>>(
        `SELECT * FROM admin_audit_logs ORDER BY created_at DESC LIMIT $1`,
        [limit]
      );
      const logs: AdminAuditLogItem[] = rows.map((r) => ({
        id: String(r.id),
        actorId: r.actor_id ? String(r.actor_id) : null,
        actorName: String(r.actor_name || ''),
        action: String(r.action),
        targetType: String(r.target_type),
        targetId: String(r.target_id || ''),
        targetLabel: String(r.target_label || ''),
        detail: (r.detail as Record<string, unknown>) || {},
        createdAt: new Date(String(r.created_at)).toISOString(),
      }));
      res.json({ logs });
    } catch (err) {
      console.error('[admin audit logs]', err);
      res.status(500).json({ error: '读取审计日志失败' });
    }
  });

  /**
   * GET /api/admin/security-events
   * 管理员查看上传杀毒/宏拦截、Zip炸弹、扫描器探测与登录保护日志及 ClamAV 引擎状态
   */
  router.get('/security-events', async (req, res) => {
    try {
      const limit = Math.min(200, Math.max(1, Number(req.query.limit ?? 80) || 80));
      const eventTypeFilter = String(req.query.type ?? '').trim();
      const hasValidTypeFilter =
        eventTypeFilter !== '' &&
        eventTypeFilter !== 'all' &&
        Object.prototype.hasOwnProperty.call(SECURITY_EVENT_LABELS, eventTypeFilter);

      const thirtyDaysAgoIso = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
      const chinaTodayStartIso = new Date(`${getChinaDateString()}T00:00:00+08:00`).toISOString();

      const clamCfg = getClamAvConfig();
      const [clamOnline, ojStatus, summaryRes, byTypeRes, listRes] = await Promise.all([
        pingClamAv(1500),
        getOjEngineStatus(),
        db.query<Record<string, unknown>>(
          `SELECT
             COUNT(*)::int AS total_count,
             COUNT(*) FILTER (WHERE created_at >= $2)::int AS today_count,
             COUNT(*) FILTER (WHERE severity = 'high')::int AS high_count
           FROM security_events
           WHERE created_at >= $1`,
          [thirtyDaysAgoIso, chinaTodayStartIso]
        ),
        db.query<Record<string, unknown>>(
          `SELECT event_type, COUNT(*)::int AS count
           FROM security_events
           WHERE created_at >= $1
           GROUP BY event_type
           ORDER BY count DESC`,
          [thirtyDaysAgoIso]
        ),
        hasValidTypeFilter
          ? db.query<Record<string, unknown>>(
              `SELECT se.*, u.username AS joined_username, u.nickname AS joined_nickname
               FROM security_events se
               LEFT JOIN users u ON u.id = se.user_id
               WHERE se.event_type = $1
               ORDER BY se.created_at DESC
               LIMIT $2`,
              [eventTypeFilter, limit]
            )
          : db.query<Record<string, unknown>>(
              `SELECT se.*, u.username AS joined_username, u.nickname AS joined_nickname
               FROM security_events se
               LEFT JOIN users u ON u.id = se.user_id
               ORDER BY se.created_at DESC
               LIMIT $1`,
              [limit]
            ),
      ]);

      const summaryRow = summaryRes.rows[0] ?? {};
      const byType = byTypeRes.rows.map((row) => {
        const eventType = String(row.event_type) as SecurityEventType;
        return {
          eventType,
          label: SECURITY_EVENT_LABELS[eventType] || eventType,
          count: Number(row.count || 0),
        };
      });

      const events: AdminSecurityEventItem[] = listRes.rows.map((row) => {
        const eventType = String(row.event_type) as SecurityEventType;
        const severityRaw = String(row.severity || 'warn');
        const severity: 'info' | 'warn' | 'high' =
          severityRaw === 'high' || severityRaw === 'info' ? severityRaw : 'warn';
        const username =
          sanitizeDisplayName(row.joined_nickname) ||
          sanitizeDisplayName(row.joined_username) ||
          (row.user_id ? '已注销用户' : '匿名/未登录');

        return {
          id: String(row.id),
          eventType,
          eventLabel: SECURITY_EVENT_LABELS[eventType] || eventType,
          severity,
          userId: row.user_id ? String(row.user_id) : null,
          username,
          clientIp: String(row.client_ip || ''),
          path: String(row.path || ''),
          method: String(row.method || 'GET'),
          detail: String(row.detail || ''),
          createdAt: new Date(String(row.created_at)).toISOString(),
        };
      });

      const payload: AdminSecurityEventsResponse = {
        clamav: {
          enabled: clamCfg.enabled,
          online: clamOnline,
          host: clamCfg.host,
          port: clamCfg.port,
        },
        oj: {
          mode: ojStatus.mode,
          enabled: ojStatus.remoteConfigured,
          online:
            ojStatus.mode === 'remote'
              ? ojStatus.remoteOnline
              : Object.values(ojStatus.runtimes).some((r) => Boolean(r?.available)),
          url: ojStatus.remoteUrl || 'local',
          languages: Object.entries(ojStatus.runtimes)
            .filter(([, r]) => Boolean(r?.available))
            .map(([lang]) => lang),
        },
        summary: {
          totalCount: Number(summaryRow.total_count || 0),
          todayCount: Number(summaryRow.today_count || 0),
          highSeverityCount: Number(summaryRow.high_count || 0),
          byType,
        },
        events,
      };
      res.json(payload);
    } catch (err) {
      console.error('[admin security events]', err);
      res.status(500).json({ error: '读取安全防护日志失败' });
    }
  });

  async function buildAdminAiOpsContext() {
    const sevenDaysAgoIso = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const sevenDaysDate = getChinaDateOffset(6);
    const clamCfg = getClamAvConfig();

    const [
      sysAiCfg,
      clamOnline,
      ojStatus,
      usersSummaryRes,
      userListRes,
      contentRes,
      aiCalls7dRes,
      aiFeatures7dRes,
      recentFailedJobsRes,
      secSummaryRes,
      secEventsRes,
      activeUsers7dRes,
    ] = await Promise.all([
      getSystemAIConfig(db),
      pingClamAv(1000),
      getOjEngineStatus(),
      db.query<Record<string, unknown>>(
        `SELECT
           COUNT(*)::int AS total_users,
           COUNT(*) FILTER (WHERE COALESCE(is_disabled, FALSE) = TRUE)::int AS disabled_users,
           COUNT(*) FILTER (WHERE created_at >= $1)::int AS recent_7d_new
         FROM users`,
        [sevenDaysAgoIso]
      ),
      db.query<Record<string, unknown>>(
        `SELECT username, nickname, role, COALESCE(is_disabled, FALSE) AS is_disabled,
                created_at, last_active_at, COALESCE(total_active_seconds, 0) AS total_active_seconds
         FROM users
         ORDER BY created_at DESC
         LIMIT 50`
      ),
      db.query<Record<string, unknown>>(
        `SELECT
           (SELECT COUNT(*)::int FROM question_banks) AS total_banks,
           (SELECT COUNT(*)::int FROM questions) AS total_questions,
           (SELECT COUNT(*)::int FROM exams) AS total_exams`
      ),
      db.query<Record<string, unknown>>(
        `SELECT
           COUNT(*)::int AS total_calls,
           COUNT(*) FILTER (WHERE status = 'error')::int AS failed_calls,
           COALESCE(SUM(total_tokens), 0)::bigint AS total_tokens
         FROM ai_api_call_logs
         WHERE created_at >= $1`,
        [sevenDaysAgoIso]
      ),
      db.query<Record<string, unknown>>(
        `SELECT feature, COUNT(*)::int AS calls, COALESCE(SUM(total_tokens), 0)::bigint AS tokens
         FROM ai_api_call_logs
         WHERE created_at >= $1
         GROUP BY feature
         ORDER BY tokens DESC
         LIMIT 10`,
        [sevenDaysAgoIso]
      ),
      db.query<Record<string, unknown>>(
        `SELECT id, job_type, source_filename, error_message, created_at
         FROM ai_conversion_jobs
         WHERE status = 'failed' AND created_at >= $1
         ORDER BY created_at DESC
         LIMIT 8`,
        [sevenDaysAgoIso]
      ),
      db.query<Record<string, unknown>>(
        `SELECT
           COUNT(*)::int AS total_events,
           COUNT(*) FILTER (WHERE severity = 'high')::int AS high_events
         FROM security_events
         WHERE created_at >= $1`,
        [sevenDaysAgoIso]
      ),
      db.query<Record<string, unknown>>(
        `SELECT event_type, severity, client_ip, path, method, detail, created_at
         FROM security_events
         WHERE created_at >= $1
         ORDER BY created_at DESC
         LIMIT 10`,
        [sevenDaysAgoIso]
      ),
      db.query<Record<string, unknown>>(
        `SELECT COUNT(DISTINCT user_id)::int AS active_users
         FROM user_usage_daily
         WHERE usage_date >= $1 AND active_seconds > 0`,
        [sevenDaysDate]
      ),
    ]);

    const uRow = usersSummaryRes.rows[0] ?? {};
    const cRow = contentRes.rows[0] ?? {};
    const aRow = aiCalls7dRes.rows[0] ?? {};
    const sRow = secSummaryRes.rows[0] ?? {};
    const actRow = activeUsers7dRes.rows[0] ?? {};

    const snapshot: AdminAiOpsSnapshot = {
      generatedAt: new Date().toISOString(),
      dbEngine: db.engine,
      clamavOnline: clamOnline,
      clamavEnabled: clamCfg.enabled,
      ojOnline:
        ojStatus.mode === 'remote'
          ? ojStatus.remoteOnline
          : Object.values(ojStatus.runtimes).some((r) => Boolean(r?.available)),
      ojMode: ojStatus.mode,
      systemAiConfigured: Boolean(sysAiCfg.apiKey && sysAiCfg.apiKey.trim()),
      systemAiModel: sysAiCfg.model || 'deepseek-chat',
      totalUsers: Number(uRow.total_users ?? 0),
      disabledUsers: Number(uRow.disabled_users ?? 0),
      recent7dNewUsers: Number(uRow.recent_7d_new ?? 0),
      activeUsers7d: Number(actRow.active_users ?? 0),
      totalBanks: Number(cRow.total_banks ?? 0),
      totalQuestions: Number(cRow.total_questions ?? 0),
      totalExams: Number(cRow.total_exams ?? 0),
      aiCalls7d: Number(aRow.total_calls ?? 0),
      aiFailedCalls7d: Number(aRow.failed_calls ?? 0),
      aiTokens7d: Number(aRow.total_tokens ?? 0),
      securityEvents7d: Number(sRow.total_events ?? 0),
      highSecurityEvents7d: Number(sRow.high_events ?? 0),
    };

    const contextForAi = {
      snapshot,
      usersRecent50: userListRes.rows.map((r) => ({
        username: String(r.username || ''),
        nickname: sanitizeDisplayName(r.nickname, String(r.username || '')),
        role: String(r.role || 'member'),
        disabled: Boolean(r.is_disabled),
        createdAt: toIsoOrNull(r.created_at),
        lastActiveAt: toIsoOrNull(r.last_active_at),
        totalActiveMinutes: Math.round(Number(r.total_active_seconds ?? 0) / 60),
      })),
      aiCallsByFeature7d: aiFeatures7dRes.rows.map((r) => ({
        feature: AI_CALL_FEATURE_LABELS[String(r.feature) as AiCallFeature] || String(r.feature),
        calls: Number(r.calls ?? 0),
        tokens: Number(r.tokens ?? 0),
      })),
      recentFailedAiJobs: recentFailedJobsRes.rows.map((r) => ({
        kind: String(r.job_type || ''),
        source: String(r.source_filename || ''),
        error: String(r.error_message || '').slice(0, 160),
        createdAt: toIsoOrNull(r.created_at),
      })),
      recentSecurityEvents: secEventsRes.rows.map((r) => ({
        type:
          SECURITY_EVENT_LABELS[String(r.event_type) as SecurityEventType] ||
          String(r.event_type || ''),
        severity: String(r.severity || 'warn'),
        ip: String(r.client_ip || ''),
        path: `${String(r.method || 'GET')} ${String(r.path || '')}`,
        detail: String(r.detail || '').slice(0, 160),
        createdAt: toIsoOrNull(r.created_at),
      })),
    };

    return { sysAiCfg, snapshot, contextForAi };
  }

  /**
   * GET /api/admin/ai-ops/snapshot
   * 获取 AI 运维面板实时只读健康快照（不消耗 AI Token）
   */
  router.get('/ai-ops/snapshot', async (_req, res) => {
    try {
      const { snapshot } = await buildAdminAiOpsContext();
      res.json({ snapshot });
    } catch (err) {
      console.error('[admin ai ops snapshot]', err);
      res.status(500).json({ error: '读取系统运维快照失败' });
    }
  });

  /**
   * POST /api/admin/ai-ops
   * 管理员使用系统公共 AI API 进行全站智能巡检或运维问答
   */
  router.post('/ai-ops', async (req, res) => {
    try {
      const mode: 'inspect' | 'chat' = req.body?.mode === 'inspect' ? 'inspect' : 'chat';
      const rawPrompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';

      if (mode === 'chat' && !rawPrompt) {
        res.status(400).json({ error: '请输入需要咨询或分析的运维问题' });
        return;
      }

      const { sysAiCfg, snapshot, contextForAi } = await buildAdminAiOpsContext();
      if (!sysAiCfg.apiKey || !sysAiCfg.apiKey.trim()) {
        res.status(400).json({ error: '系统公共 AI API 尚未配置，请先在「系统设置」中配置全局 AI API Key' });
        return;
      }

      const effectivePrompt =
        mode === 'inspect'
          ? '请对当前棱题 (PrismQ) 站点运行状态进行全面运维巡检：1) 核心组件健康度（数据库/ClamAV/系统AI配置）；2) 用户增长与活跃留存；3) 近7天 AI 调用成功率、Token 消耗与失败原因排查；4) 安全拦截趋势与风险点；5) 给出3条可直接执行的优先级建议。'
          : rawPrompt;

      const messages: Array<{ role: 'system' | 'user'; content: string }> = [
        {
          role: 'system',
          content:
            '你是「棱题 PrismQ」的资深 SRE/系统运维专家。请严格基于下方注入的实时系统遥测 JSON（绝对禁止编造不存在的数值、用户名、IP 或报错），使用简洁、结构化的简体中文回答管理员提问并给出可落地的运维建议。',
        },
        {
          role: 'user',
          content: `【当前站点实时只读快照 JSON（东八区/UTC 时间以 ISO 为准）】\n${JSON.stringify(
            contextForAi,
            null,
            2
          )}\n\n【管理员指令】\n${effectivePrompt}`,
        },
      ];

      const collector = new AiTelemetryCollector();
      const runner = adminAiOpsChatRunnerForTesting || callDeepSeekChat;
      const aiResult = await runWithAiCallContext(
        {
          db,
          userId: req.user?.userId || null,
          feature: 'admin_ops',
          targetType: 'system',
          targetLabel: mode === 'inspect' ? '全站智能巡检' : effectivePrompt.slice(0, 60),
          configSource: 'system',
        },
        () =>
          runWithAiTelemetry(collector, () =>
            runner(
              {
                baseUrl: sysAiCfg.baseUrl,
                apiKey: sysAiCfg.apiKey,
                model: sysAiCfg.model,
                source: 'system',
              },
              messages,
              { temperature: 0.3, maxTokens: 1800 }
            )
          )
      );

      const telemetry = collector.snapshot();
      const payload: AdminAiOpsResponse = {
        mode,
        prompt: effectivePrompt,
        answer: aiResult.content,
        model: telemetry.modelActual || sysAiCfg.model || 'deepseek-chat',
        generatedAt: new Date().toISOString(),
        usage: {
          promptTokens: telemetry.promptTokens,
          completionTokens: telemetry.completionTokens,
          totalTokens: telemetry.totalTokens,
          latencyMs: aiResult.latencyMs,
        },
        snapshot,
      };
      res.json(payload);
    } catch (err) {
      console.error('[admin ai ops]', err);
      res.status(500).json({
        error: err instanceof Error ? err.message : 'AI 运维分析调用失败',
      });
    }
  });

  /**
   * GET /api/admin/exam-generation-logs
   * 查询近期（默认保留 3 天）试卷生成日志，并与当前题库实时答案逐题比对以排查“考试答案与刷题不一致”
   */
  router.get('/exam-generation-logs', async (req, res) => {
    try {
      const limit = Math.min(100, Math.max(1, Number(req.query.limit ?? 30) || 30));
      const { rows } = await db.query<Record<string, unknown>>(
        `SELECT l.*, u.username AS creator_username, u.nickname AS creator_nickname
         FROM exam_generation_logs l
         LEFT JOIN users u ON u.id = l.creator_id
         ORDER BY l.created_at DESC
         LIMIT $1`,
        [limit]
      );

      const questionIdSet = new Set<string>();
      const parsedPerRow: Array<{
        row: Record<string, unknown>;
        rawQuestions: Array<Record<string, unknown>>;
      }> = [];

      for (const row of rows) {
        const rawQuestions = parseAdminJsonValue<Array<Record<string, unknown>>>(
          row.questions_log,
          []
        );
        for (const q of rawQuestions) {
          const qid = String(q.questionId || '').trim();
          if (isUuid(qid)) questionIdSet.add(qid);
        }
        parsedPerRow.push({ row, rawQuestions });
      }

      const liveAnswerMap = new Map<string, string>();
      if (questionIdSet.size > 0) {
        const ids = Array.from(questionIdSet);
        const { rows: liveRows } = await db.query<{ id: string; answer: string }>(
          `SELECT id, answer FROM questions WHERE id = ANY($1::uuid[])`,
          [ids]
        );
        for (const lr of liveRows) {
          liveAnswerMap.set(String(lr.id), String(lr.answer ?? ''));
        }
      }

      const logs: AdminExamGenerationLogItem[] = parsedPerRow.map(({ row, rawQuestions }) => {
        let mismatchCount = 0;
        let deletedQuestionCount = 0;

        const questions: ExamGenerationLogQuestionItem[] = rawQuestions.map((rawQ, idx) => {
          const qid = String(rawQ.questionId || '').trim();
          const qType = (String(rawQ.type || 'single') as QuestionType) || 'single';
          const snapshotAns = String(rawQ.answer ?? '');
          const hasLive = qid ? liveAnswerMap.has(qid) : false;
          const liveAnswer = hasLive ? liveAnswerMap.get(qid)! : null;

          if (!hasLive) {
            deletedQuestionCount += 1;
          }
          const answerMismatch =
            hasLive &&
            normalizeAnswer(qType, snapshotAns) !== normalizeAnswer(qType, liveAnswer || '');
          if (answerMismatch) {
            mismatchCount += 1;
          }

          return {
            index: Number(rawQ.index ?? idx + 1) || idx + 1,
            questionId: qid,
            bankId: rawQ.bankId ? String(rawQ.bankId) : undefined,
            type: qType,
            stem: String(rawQ.stem ?? ''),
            options: Array.isArray(rawQ.options) ? (rawQ.options as QuestionOption[]) : [],
            answer: snapshotAns,
            liveAnswer,
            answerMismatch,
            explanation: rawQ.explanation ? String(rawQ.explanation) : '',
            score: rawQ.score !== undefined ? Number(rawQ.score) : undefined,
          };
        });

        const creatorName =
          sanitizeDisplayName(row.creator_nickname) ||
          sanitizeDisplayName(row.creator_username) ||
          '未知用户';

        return {
          id: String(row.id),
          examId: row.exam_id ? String(row.exam_id) : null,
          creatorId: row.creator_id ? String(row.creator_id) : null,
          creatorName,
          examTitle: String(row.exam_title || ''),
          examType: String(row.exam_type || 'mock'),
          sourceBankIds: parseAdminJsonValue<string[]>(row.source_bank_ids, []),
          shuffleQuestions: Boolean(row.shuffle_questions),
          shuffleOptions: Boolean(row.shuffle_options),
          questionCount: Number(row.question_count ?? questions.length),
          mismatchCount,
          deletedQuestionCount,
          assemblyMeta: parseAdminJsonValue<Record<string, unknown>>(row.assembly_meta, {}),
          questions,
          createdAt: toIsoOrNull(row.created_at) || new Date().toISOString(),
        };
      });

      const payload: AdminExamGenerationLogsResponse = {
        retentionDays: DEFAULT_LOG_RETENTION_DAYS,
        logs,
      };
      res.json(payload);
    } catch (err) {
      console.error('[admin exam generation logs]', err);
      res.status(500).json({ error: '读取试卷生成日志失败' });
    }
  });

  /**
   * POST /api/admin/logs/prune
   * 管理员手工触发清理超过 3 天的运行日志（保留系统审计日志 admin_audit_logs）
   */
  router.post('/logs/prune', async (req, res) => {
    try {
      const summary = await pruneExpiredLogs(db, DEFAULT_LOG_RETENTION_DAYS);
      await writeAuditLog(db, req.user!, 'prune_expired_logs', 'system', 'logs', '3天日志清理', {
        deleted: summary.deleted,
      });
      res.json(summary);
    } catch (err) {
      console.error('[admin prune logs]', err);
      res.status(500).json({ error: '清理过期日志失败' });
    }
  });

  // -------------------- 语义向量（BGE-M3 Embedding）配置与全站索引管理 --------------------
  router.get('/embedding-config', async (_req, res) => {
    try {
      const cfg = await getStoredEmbeddingConfig(db);
      res.json({ config: toPublicEmbeddingConfig(cfg) });
    } catch (err) {
      console.error('[get embedding config]', err);
      res.status(500).json({ error: '读取 Embedding 配置失败' });
    }
  });

  router.put('/embedding-config', async (req, res) => {
    try {
      const saved = await saveStoredEmbeddingConfig(db, {
        enabled: req.body?.enabled !== undefined ? Boolean(req.body.enabled) : undefined,
        baseUrl: req.body?.baseUrl !== undefined ? String(req.body.baseUrl) : undefined,
        apiKey: req.body?.apiKey !== undefined ? String(req.body.apiKey) : undefined,
        model: req.body?.model !== undefined ? String(req.body.model) : undefined,
      });
      await writeAuditLog(
        db,
        req.user!,
        'update_embedding_config',
        'system',
        'embedding_config',
        `${saved.model} (${saved.enabled ? '已启用' : '已停用'})`
      );
      res.json({ config: toPublicEmbeddingConfig(saved) });
    } catch (err) {
      console.error('[put embedding config]', err);
      res.status(400).json({ error: err instanceof Error ? err.message : '保存 Embedding 配置失败' });
    }
  });

  router.post('/embedding-config/test', async (req, res) => {
    try {
      const stored = await getStoredEmbeddingConfig(db);
      const baseUrl = req.body?.baseUrl ? String(req.body.baseUrl).trim() : stored.baseUrl;
      const model = req.body?.model ? String(req.body.model).trim() : stored.model;
      const apiKey = req.body?.apiKey ? String(req.body.apiKey).trim() : stored.apiKey;
      const started = Date.now();
      const [vec] = await callEmbeddingApi({ baseUrl, apiKey, model }, ['棱题 PrismQ 语义向量连通性测试'], 10000);
      res.json({
        ok: true,
        model,
        dim: vec.length,
        latencyMs: Date.now() - started,
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Embedding 接口连通性测试失败',
      });
    }
  });

  router.get('/embedding-index/status', async (_req, res) => {
    try {
      const status = await getEmbeddingIndexStatus(db);
      res.json({ status });
    } catch (err) {
      console.error('[embedding index status]', err);
      res.status(500).json({ error: '读取向量索引状态失败' });
    }
  });

  router.post('/embedding-index/rebuild', async (req, res) => {
    try {
      const cfg = await getStoredEmbeddingConfig(db);
      if (!cfg.enabled) {
        res.status(400).json({ error: '请先启用并保存 Embedding 模型配置后再构建全站向量索引' });
        return;
      }
      const force = Boolean(req.body?.force);
      const outcome = startRebuildAllEmbeddingsBackground(db, { force });
      await writeAuditLog(
        db,
        req.user!,
        'rebuild_embedding_index',
        'system',
        'question_embeddings',
        force ? '全站强制重建向量索引' : '全站增量构建向量索引'
      );
      res.status(202).json({
        ...outcome,
        status: await getEmbeddingIndexStatus(db),
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : '触发向量索引构建失败',
      });
    }
  });

  return router;
}
