import type { DbClient } from '../db/client.js';
import type {
  AiJobTelemetry,
  BankAuditJobDetail,
  BankAuditJobStatus,
  BankAuditJobSummary,
  BankAuditResultItem,
  QuestionOption,
  QuestionType,
  UserRole,
} from '../../shared/types.js';
import { normalizeCodeInText } from '../../shared/codeFormatter.js';
import { normalizeCanonicalAnswer } from '../../shared/questionSchema.js';
import { maskModelNameForRole, sanitizeAiErrorMessage } from './aiJobs.js';
import { applyBankAnswerAuditFixes } from './bankAnswerAudit.js';
import {
  aiAuditBankAnswersBatch,
  AiTelemetryCollector,
  resolveEffectiveAIConfig,
  runWithAiCallContext,
  runWithAiTelemetry,
  type AnswerAuditItemResult,
  type AnswerAuditQuestionInput,
  type ResolvedAIConfig,
} from './deepseek.js';

export type BankAuditBatchRunnerFn = (
  config: ResolvedAIConfig,
  items: AnswerAuditQuestionInput[]
) => Promise<AnswerAuditItemResult[]>;

interface AuditJobRow {
  id: string;
  bank_id: string;
  user_id: string;
  status: string;
  total_questions: number;
  processed_count: number;
  correct_count: number;
  suspect_count: number;
  incorrect_count: number;
  applied_count: number;
  auto_apply_high_confidence: boolean;
  progress_pct: number;
  progress_message: string;
  model_used: string;
  items?: unknown;
  error_message: string;
  created_at: Date | string;
  started_at: Date | string | null;
  finished_at: Date | string | null;
  updated_at: Date | string;
}

const SUMMARY_COLUMNS = `
  id, bank_id, user_id, status, total_questions, processed_count,
  correct_count, suspect_count, incorrect_count, applied_count,
  auto_apply_high_confidence, progress_pct, progress_message,
  model_used, error_message, created_at, started_at, finished_at, updated_at
`;

const DETAIL_COLUMNS = `
  ${SUMMARY_COLUMNS},
  items
`;

function parseJsonValue<T>(raw: unknown, fallback: T): T {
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

function toIsoString(val: Date | string | null | undefined): string | null {
  if (!val) return null;
  const d = val instanceof Date ? val : new Date(val);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function rowToSummary(row: AuditJobRow): BankAuditJobSummary {
  return {
    id: String(row.id),
    bankId: String(row.bank_id),
    userId: String(row.user_id),
    status: (row.status as BankAuditJobStatus) || 'queued',
    totalQuestions: Number(row.total_questions ?? 0),
    processedCount: Number(row.processed_count ?? 0),
    correctCount: Number(row.correct_count ?? 0),
    suspectCount: Number(row.suspect_count ?? 0),
    incorrectCount: Number(row.incorrect_count ?? 0),
    appliedCount: Number(row.applied_count ?? 0),
    autoApplyHighConfidence: Boolean(row.auto_apply_high_confidence),
    progressPct: Number(row.progress_pct ?? 0),
    progressMessage: String(row.progress_message || ''),
    modelUsed: String(row.model_used || ''),
    errorMessage: String(row.error_message || ''),
    createdAt: toIsoString(row.created_at) || new Date().toISOString(),
    startedAt: toIsoString(row.started_at),
    finishedAt: toIsoString(row.finished_at),
    updatedAt: toIsoString(row.updated_at) || new Date().toISOString(),
  };
}

function rowToDetail(row: AuditJobRow): BankAuditJobDetail {
  return {
    ...rowToSummary(row),
    items: parseJsonValue<BankAuditResultItem[]>(row.items, []),
  };
}

function computeStats(items: BankAuditResultItem[]): {
  correctCount: number;
  suspectCount: number;
  incorrectCount: number;
  appliedCount: number;
} {
  let correctCount = 0;
  let suspectCount = 0;
  let incorrectCount = 0;
  let appliedCount = 0;
  for (const item of items) {
    if (item.verdict === 'correct') correctCount += 1;
    else if (item.verdict === 'suspect') suspectCount += 1;
    else if (item.verdict === 'incorrect') incorrectCount += 1;
    if (item.applied) appliedCount += 1;
  }
  return { correctCount, suspectCount, incorrectCount, appliedCount };
}

export class BankAuditJobManager {
  private readonly db: DbClient;
  private auditor: BankAuditBatchRunnerFn = aiAuditBankAnswersBatch;
  private readonly maxConcurrency = 2;
  private readonly pendingQueue: string[] = [];
  private readonly activeRunners = new Map<string, Promise<void>>();
  private readonly runningControllers = new Map<string, AbortController>();
  private readonly liveTelemetry = new Map<string, AiTelemetryCollector>();

  constructor(db: DbClient) {
    this.db = db;
  }

  getLiveTelemetry(jobId: string): AiJobTelemetry | null {
    const collector = this.liveTelemetry.get(jobId);
    return collector ? collector.snapshot() : null;
  }

  /** 测试替身注入点，传入 null 恢复真实 aiAuditBankAnswersBatch */
  setAuditorForTesting(fn: BankAuditBatchRunnerFn | null): void {
    this.auditor = fn ?? aiAuditBankAnswersBatch;
  }

  /** 等待后台队列落库完成 */
  async waitForIdle(): Promise<void> {
    while (this.pendingQueue.length > 0 || this.activeRunners.size > 0) {
      const promises = Array.from(this.activeRunners.values());
      if (promises.length > 0) {
        await Promise.allSettled(promises);
      } else {
        await new Promise((r) => setTimeout(r, 15));
      }
    }
  }

  async recoverInterruptedJobs(): Promise<{ recoveredFailed: number; requeued: number }> {
    const failedRes = await this.db.query<{ id: string }>(
      `UPDATE bank_audit_jobs
       SET status = 'failed',
           error_message = '服务重启导致后台校题中断，可重新提交任务',
           progress_message = '后台校题因服务重启中断',
           finished_at = NOW(),
           updated_at = NOW()
       WHERE status = 'running'
       RETURNING id`
    );

    const queuedRes = await this.db.query<{ id: string }>(
      `SELECT id FROM bank_audit_jobs
       WHERE status = 'queued'
       ORDER BY created_at ASC`
    );

    for (const row of queuedRes.rows) {
      this.enqueue(String(row.id));
    }

    return {
      recoveredFailed: failedRes.rowCount,
      requeued: queuedRes.rowCount,
    };
  }

  async createJob(params: {
    bankId: string;
    bankTitle: string;
    userId: string;
    userRole: UserRole;
    autoApplyHighConfidence?: boolean;
  }): Promise<{ job: BankAuditJobDetail; reused: boolean }> {
    const existingRes = await this.db.query<AuditJobRow>(
      `SELECT ${DETAIL_COLUMNS}
       FROM bank_audit_jobs
       WHERE bank_id = $1 AND status IN ('queued', 'running')
       ORDER BY created_at DESC
       LIMIT 1`,
      [params.bankId]
    );
    if (existingRes.rows.length > 0) {
      return { job: rowToDetail(existingRes.rows[0]), reused: true };
    }

    const countRes = await this.db.query<{ cnt: string | number }>(
      'SELECT COUNT(*) AS cnt FROM questions WHERE bank_id = $1',
      [params.bankId]
    );
    const totalQuestions = Number(countRes.rows[0]?.cnt ?? 0);
    if (totalQuestions <= 0) {
      throw new Error('当前题库暂无题目，无需提交 AI 校题');
    }

    const config = await resolveEffectiveAIConfig(this.db, params.userId);
    const displayModel = maskModelNameForRole(config, params.userRole);

    const inserted = await this.db.query<AuditJobRow>(
      `INSERT INTO bank_audit_jobs (
         bank_id, user_id, status, total_questions, auto_apply_high_confidence,
         progress_pct, progress_message, model_used
       )
       VALUES ($1, $2, 'queued', $3, $4, 0, $5, $6)
       RETURNING ${DETAIL_COLUMNS}`,
      [
        params.bankId,
        params.userId,
        totalQuestions,
        Boolean(params.autoApplyHighConfidence),
        `「${params.bankTitle}」已加入后台 AI 校题队列（共 ${totalQuestions} 题）...`,
        displayModel,
      ]
    );

    const detail = rowToDetail(inserted.rows[0]);
    this.enqueue(detail.id);
    return { job: detail, reused: false };
  }

  async listBankJobs(bankId: string, limit = 10): Promise<BankAuditJobSummary[]> {
    const safeLimit = Math.min(30, Math.max(1, limit));
    const res = await this.db.query<AuditJobRow>(
      `SELECT ${SUMMARY_COLUMNS}
       FROM bank_audit_jobs
       WHERE bank_id = $1
       ORDER BY created_at DESC
       LIMIT $2`,
      [bankId, safeLimit]
    );
    return res.rows.map(rowToSummary);
  }

  async getJobDetail(bankId: string, jobId: string): Promise<BankAuditJobDetail | null> {
    const res = await this.db.query<AuditJobRow>(
      `SELECT ${DETAIL_COLUMNS}
       FROM bank_audit_jobs
       WHERE id = $1 AND bank_id = $2`,
      [jobId, bankId]
    );
    return res.rows.length > 0 ? rowToDetail(res.rows[0]) : null;
  }

  async cancelJob(bankId: string, jobId: string): Promise<BankAuditJobDetail | null> {
    const existing = await this.getJobDetail(bankId, jobId);
    if (!existing) return null;

    if (existing.status === 'queued' || existing.status === 'running') {
      const qIdx = this.pendingQueue.indexOf(jobId);
      if (qIdx >= 0) {
        this.pendingQueue.splice(qIdx, 1);
      }
      const controller = this.runningControllers.get(jobId);
      if (controller) {
        controller.abort();
      }
      const updated = await this.db.query<AuditJobRow>(
        `UPDATE bank_audit_jobs
         SET status = 'cancelled',
             progress_message = '校题任务已手动取消',
             finished_at = COALESCE(finished_at, NOW()),
             updated_at = NOW()
         WHERE id = $1 AND bank_id = $2 AND status IN ('queued', 'running')
         RETURNING ${DETAIL_COLUMNS}`,
        [jobId, bankId]
      );
      if (updated.rows.length > 0) {
        return rowToDetail(updated.rows[0]);
      }
    }

    return this.getJobDetail(bankId, jobId);
  }

  async adminCancelJob(jobId: string, reason = '管理员手动终止校题任务'): Promise<BankAuditJobSummary | null> {
    const res = await this.db.query<AuditJobRow>(
      `SELECT ${SUMMARY_COLUMNS} FROM bank_audit_jobs WHERE id = $1`,
      [jobId]
    );
    if (res.rows.length === 0) return null;
    const existing = rowToSummary(res.rows[0]);
    if (existing.status === 'completed' || existing.status === 'failed' || existing.status === 'cancelled') {
      return existing;
    }

    const qIdx = this.pendingQueue.indexOf(jobId);
    if (qIdx >= 0) {
      this.pendingQueue.splice(qIdx, 1);
    }
    const controller = this.runningControllers.get(jobId);
    if (controller) {
      controller.abort(new Error(reason));
    }

    const collector = this.liveTelemetry.get(jobId);
    if (collector) {
      collector.finishJob('cancelled');
    }

    const updated = await this.db.query<AuditJobRow>(
      `UPDATE bank_audit_jobs
       SET status = 'cancelled',
           progress_message = $2,
           telemetry = COALESCE($3::jsonb, telemetry),
           finished_at = COALESCE(finished_at, NOW()),
           updated_at = NOW()
       WHERE id = $1 AND status IN ('queued', 'running')
       RETURNING ${SUMMARY_COLUMNS}`,
      [jobId, reason, collector ? JSON.stringify(collector.snapshot()) : null]
    );
    if (updated.rows.length > 0) {
      return rowToSummary(updated.rows[0]);
    }
    const latest = await this.db.query<AuditJobRow>(
      `SELECT ${SUMMARY_COLUMNS} FROM bank_audit_jobs WHERE id = $1`,
      [jobId]
    );
    return latest.rows[0] ? rowToSummary(latest.rows[0]) : existing;
  }

  async updateJobItem(
    bankId: string,
    jobId: string,
    questionId: string,
    patch: { suggestedAnswer?: string; suggestedExplanation?: string }
  ): Promise<BankAuditJobDetail | null> {
    const job = await this.getJobDetail(bankId, jobId);
    if (!job) return null;

    let found = false;
    const nextItems = job.items.map((item) => {
      if (item.questionId !== questionId) return item;
      found = true;
      const nextAnsRaw =
        patch.suggestedAnswer !== undefined ? String(patch.suggestedAnswer) : item.suggestedAnswer;
      const nextAns =
        patch.suggestedAnswer !== undefined
          ? normalizeCanonicalAnswer(item.type, nextAnsRaw) || nextAnsRaw.trim()
          : item.suggestedAnswer;
      const nextExp =
        patch.suggestedExplanation !== undefined
          ? normalizeCodeInText(String(patch.suggestedExplanation).trim())
          : item.suggestedExplanation;
      return {
        ...item,
        suggestedAnswer: nextAns,
        suggestedExplanation: nextExp,
      };
    });

    if (!found) {
      throw new Error('未在当前校题结果中找到该题目');
    }

    const updated = await this.db.query<AuditJobRow>(
      `UPDATE bank_audit_jobs
       SET items = $3::jsonb,
           updated_at = NOW()
       WHERE id = $1 AND bank_id = $2
       RETURNING ${DETAIL_COLUMNS}`,
      [jobId, bankId, JSON.stringify(nextItems)]
    );
    return updated.rows.length > 0 ? rowToDetail(updated.rows[0]) : null;
  }

  async applyJobFixes(
    bankId: string,
    jobId: string,
    rawFixes: Array<Record<string, unknown>>
  ): Promise<{
    ok: true;
    appliedCount: number;
    skippedCount: number;
    appliedIds: string[];
    errors: string[];
    job: BankAuditJobDetail | null;
  }> {
    const job = await this.getJobDetail(bankId, jobId);
    if (!job) {
      throw new Error('校题任务不存在');
    }

    const applyRes = await applyBankAnswerAuditFixes(this.db, bankId, rawFixes);
    const appliedSet = new Set(applyRes.appliedIds);
    const fixMap = new Map<string, { answer: string; explanation?: string }>();
    for (const raw of rawFixes) {
      const qid = String(raw?.questionId || '').trim();
      if (!qid || !appliedSet.has(qid)) continue;
      fixMap.set(qid, {
        answer: String(raw?.answer ?? '').trim(),
        explanation:
          raw?.explanation !== undefined ? String(raw.explanation ?? '').trim() : undefined,
      });
    }

    let nextJob: BankAuditJobDetail | null = job;
    if (applyRes.appliedIds.length > 0) {
      const nextItems = job.items.map((item) => {
        const fix = fixMap.get(item.questionId);
        if (!fix) return item;
        const normalizedAns =
          normalizeCanonicalAnswer(item.type, fix.answer) || fix.answer.trim();
        return {
          ...item,
          verdict: 'correct' as const,
          originalAnswer: item.originalAnswer ?? item.currentAnswer,
          currentAnswer: normalizedAns,
          suggestedAnswer: normalizedAns,
          suggestedExplanation:
            fix.explanation !== undefined && fix.explanation.length > 0
              ? normalizeCodeInText(fix.explanation)
              : item.suggestedExplanation,
          applied: true,
        };
      });

      const stats = computeStats(nextItems);
      const updated = await this.db.query<AuditJobRow>(
        `UPDATE bank_audit_jobs
         SET items = $3::jsonb,
             correct_count = $4,
             suspect_count = $5,
             incorrect_count = $6,
             applied_count = $7,
             updated_at = NOW()
         WHERE id = $1 AND bank_id = $2
         RETURNING ${DETAIL_COLUMNS}`,
        [
          jobId,
          bankId,
          JSON.stringify(nextItems),
          stats.correctCount,
          stats.suspectCount,
          stats.incorrectCount,
          stats.appliedCount,
        ]
      );
      if (updated.rows.length > 0) {
        nextJob = rowToDetail(updated.rows[0]);
      }
    }

    return {
      ...applyRes,
      job: nextJob,
    };
  }

  private enqueue(jobId: string): void {
    if (!this.pendingQueue.includes(jobId) && !this.activeRunners.has(jobId)) {
      this.pendingQueue.push(jobId);
    }
    this.pump();
  }

  private pump(): void {
    while (this.activeRunners.size < this.maxConcurrency && this.pendingQueue.length > 0) {
      const jobId = this.pendingQueue.shift()!;
      if (this.activeRunners.has(jobId)) continue;
      const promise = this.runJob(jobId).finally(() => {
        this.activeRunners.delete(jobId);
        this.pump();
      });
      this.activeRunners.set(jobId, promise);
    }
  }

  private async runAuditChunkWithFallback(
    config: ResolvedAIConfig,
    chunk: AnswerAuditQuestionInput[],
    signal: AbortSignal,
    depth = 0
  ): Promise<AnswerAuditItemResult[]> {
    if (signal.aborted) {
      const err = new Error('任务已取消');
      err.name = 'AbortError';
      throw err;
    }

    try {
      return await this.auditor(config, chunk);
    } catch (err) {
      if (signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
        throw err;
      }
      if (depth === 0) {
        try {
          return await this.auditor(config, chunk);
        } catch (retryErr) {
          if (chunk.length > 1) {
            const mid = Math.ceil(chunk.length / 2);
            const left = await this.runAuditChunkWithFallback(
              config,
              chunk.slice(0, mid),
              signal,
              depth + 1
            );
            const right = await this.runAuditChunkWithFallback(
              config,
              chunk.slice(mid),
              signal,
              depth + 1
            );
            return [...left, ...right];
          }
          throw retryErr;
        }
      }
      if (chunk.length > 1 && depth < 2) {
        const mid = Math.ceil(chunk.length / 2);
        const left = await this.runAuditChunkWithFallback(
          config,
          chunk.slice(0, mid),
          signal,
          depth + 1
        );
        const right = await this.runAuditChunkWithFallback(
          config,
          chunk.slice(mid),
          signal,
          depth + 1
        );
        return [...left, ...right];
      }
      throw err;
    }
  }

  private async runJob(jobId: string): Promise<void> {
    const claimed = await this.db.query<AuditJobRow>(
      `UPDATE bank_audit_jobs
       SET status = 'running',
           started_at = COALESCE(started_at, NOW()),
           progress_pct = 5,
           progress_message = '正在初始化题库 AI 校题任务...',
           updated_at = NOW()
       WHERE id = $1 AND status = 'queued'
       RETURNING ${DETAIL_COLUMNS}`,
      [jobId]
    );

    if (claimed.rows.length === 0) return;

    const job = rowToDetail(claimed.rows[0]);
    const controller = new AbortController();
    this.runningControllers.set(jobId, controller);
    const collector = new AiTelemetryCollector({ currentPhase: 'initializing' });
    this.liveTelemetry.set(jobId, collector);

    let userRole: UserRole = 'member';
    let resolvedConfig: ResolvedAIConfig | undefined;

    try {
      const userRes = await this.db.query<{ role: string }>(
        'SELECT role FROM users WHERE id = $1',
        [job.userId]
      );
      userRole = userRes.rows[0]?.role === 'admin' ? 'admin' : 'member';
      resolvedConfig = await resolveEffectiveAIConfig(this.db, job.userId);
      collector.setConfigMeta({
        model: resolvedConfig.model,
        source: resolvedConfig.source,
        baseUrl: resolvedConfig.baseUrl,
      });
      const displayModel = maskModelNameForRole(resolvedConfig, userRole);

      const { rows: targetRows } = await this.db.query<{
        id: string;
        type: QuestionType;
        stem: string;
        options: QuestionOption[];
        answer: string;
        explanation: string;
      }>(
        `SELECT id, type, stem, options, answer, explanation
         FROM questions
         WHERE bank_id = $1
         ORDER BY sort_order ASC, created_at ASC, id ASC`,
        [job.bankId]
      );

      const totalQuestions = targetRows.length;
      if (totalQuestions === 0) {
        collector.finishJob('completed');
        await this.db.query(
          `UPDATE bank_audit_jobs
           SET status = 'completed',
               total_questions = 0,
               processed_count = 0,
               progress_pct = 100,
               progress_message = '题库暂无题目',
               model_used = $2,
               telemetry = $3::jsonb,
               finished_at = NOW(),
               updated_at = NOW()
           WHERE id = $1 AND status = 'running'`,
          [jobId, displayModel, JSON.stringify(collector.snapshot())]
        );
        return;
      }

      await this.db.query(
        `UPDATE bank_audit_jobs
         SET total_questions = $2,
             model_used = $3,
             progress_message = $4,
             telemetry = $5::jsonb,
             updated_at = NOW()
         WHERE id = $1 AND status = 'running'`,
        [
          jobId,
          totalQuestions,
          displayModel,
          `已连接 ${displayModel}，开始分批核验 ${totalQuestions} 道试题...`,
          JSON.stringify(collector.snapshot()),
        ]
      );

      const auditInputs: AnswerAuditQuestionInput[] = targetRows.map((q) => ({
        id: String(q.id),
        type: q.type,
        stem: String(q.stem || ''),
        options: Array.isArray(q.options) ? q.options : [],
        answer: String(q.answer || ''),
        explanation: String(q.explanation || ''),
      }));
      const inputMap = new Map(auditInputs.map((q) => [q.id, q]));

      const accumulatedItems: BankAuditResultItem[] = [];
      const batchSize = 6;
      const totalBatches = Math.max(1, Math.ceil(auditInputs.length / batchSize));

      const bankTitleRes = await this.db.query<{ title: string }>(
        'SELECT title FROM question_banks WHERE id = $1',
        [job.bankId]
      );
      const bankTitle = bankTitleRes.rows[0]?.title || job.bankId;

      await runWithAiCallContext(
        {
          db: this.db,
          userId: job.userId,
          feature: 'audit_job',
          targetType: 'bank_audit_job',
          targetId: jobId,
          targetLabel: `${bankTitle} (${totalQuestions} 题)`,
          configSource: resolvedConfig.source,
        },
        () =>
          runWithAiTelemetry(collector, async () => {
        for (let start = 0; start < auditInputs.length; start += batchSize) {
          if (controller.signal.aborted) {
            return;
          }
          const statusCheck = await this.db.query<{ status: string }>(
            'SELECT status FROM bank_audit_jobs WHERE id = $1',
            [jobId]
          );
          if (statusCheck.rows[0]?.status !== 'running') {
            return;
          }

          const batchNo = Math.floor(start / batchSize) + 1;
          const chunk = auditInputs.slice(start, start + batchSize);
          collector.setPhase(
            'auditing',
            `校题第 ${batchNo}/${totalBatches} 批 (${start + 1}~${start + chunk.length})`
          );

          const batchResults = await this.runAuditChunkWithFallback(
            resolvedConfig!,
            chunk,
            controller.signal
          );

          if (controller.signal.aborted) {
            return;
          }

          const appliedIds = new Set<string>();
          if (job.autoApplyHighConfidence) {
            const autoFixes = batchResults
              .filter(
                (r) =>
                  r.verdict === 'incorrect' && r.confidence >= 90 && Boolean(r.suggestedAnswer)
              )
              .map((r) => ({
                questionId: r.id,
                answer: r.suggestedAnswer,
                explanation: r.suggestedExplanation || undefined,
              }));
            if (autoFixes.length > 0) {
              const autoRes = await applyBankAnswerAuditFixes(this.db, job.bankId, autoFixes);
              for (const qid of autoRes.appliedIds) {
                appliedIds.add(qid);
              }
            }
          }

          for (const r of batchResults) {
            const q = inputMap.get(r.id);
            const isAutoApplied = appliedIds.has(r.id);
            accumulatedItems.push({
              questionId: r.id,
              type: q?.type || 'single',
              stem: q?.stem || '',
              options: q?.options || [],
              verdict: isAutoApplied ? 'correct' : r.verdict,
              originalAnswer: r.currentAnswer,
              originalExplanation: q?.explanation || '',
              currentAnswer:
                isAutoApplied && r.suggestedAnswer ? r.suggestedAnswer : r.currentAnswer,
              suggestedAnswer: r.suggestedAnswer,
              confidence: r.confidence,
              reason: r.reason,
              suggestedExplanation: r.suggestedExplanation,
              applied: isAutoApplied,
            });
          }

          const processedCount = accumulatedItems.length;
          const stats = computeStats(accumulatedItems);
          const pct =
            processedCount >= totalQuestions
              ? 98
              : Math.min(97, Math.max(8, Math.round((processedCount / totalQuestions) * 95)));
          const progressMsg = `正在后台逐批核验答案：${processedCount} / ${totalQuestions} 题（疑似错答 ${stats.incorrectCount}、存疑 ${stats.suspectCount}）`;

          await this.db.query(
            `UPDATE bank_audit_jobs
             SET processed_count = $2,
                 correct_count = $3,
                 suspect_count = $4,
                 incorrect_count = $5,
                 applied_count = $6,
                 progress_pct = $7,
                 progress_message = $8,
                 items = $9::jsonb,
                 telemetry = $10::jsonb,
                 updated_at = NOW()
             WHERE id = $1 AND status = 'running'`,
            [
              jobId,
              processedCount,
              stats.correctCount,
              stats.suspectCount,
              stats.incorrectCount,
              stats.appliedCount,
              pct,
              progressMsg,
              JSON.stringify(accumulatedItems),
              JSON.stringify(collector.snapshot()),
            ]
          );
        }
      })
      );

      if (controller.signal.aborted) {
        return;
      }

      collector.finishJob('completed');
      const finalStats = computeStats(accumulatedItems);
      const doneMsg = `AI 校题完成：共核验 ${accumulatedItems.length} 题，疑似错答 ${finalStats.incorrectCount} 题、存疑 ${finalStats.suspectCount} 题${
        finalStats.appliedCount > 0 ? `（已自动修正 ${finalStats.appliedCount} 题）` : ''
      }`;

      await this.db.query(
        `UPDATE bank_audit_jobs
         SET status = 'completed',
             processed_count = $2,
             correct_count = $3,
             suspect_count = $4,
             incorrect_count = $5,
             applied_count = $6,
             progress_pct = 100,
             progress_message = $7,
             items = $8::jsonb,
             telemetry = $9::jsonb,
             finished_at = NOW(),
             updated_at = NOW()
         WHERE id = $1 AND status = 'running'`,
        [
          jobId,
          accumulatedItems.length,
          finalStats.correctCount,
          finalStats.suspectCount,
          finalStats.incorrectCount,
          finalStats.appliedCount,
          doneMsg,
          JSON.stringify(accumulatedItems),
          JSON.stringify(collector.snapshot()),
        ]
      );
    } catch (err) {
      const currentStatusRes = await this.db
        .query<{ status: string }>('SELECT status FROM bank_audit_jobs WHERE id = $1', [jobId])
        .catch(() => ({ rows: [] as Array<{ status: string }> }));
      const currentStatus = currentStatusRes.rows[0]?.status;

      if (
        controller.signal.aborted ||
        currentStatus === 'cancelled' ||
        (err instanceof Error && err.name === 'AbortError')
      ) {
        collector.finishJob('cancelled');
        if (currentStatus === 'running' || currentStatus === 'queued') {
          await this.db
            .query(
              `UPDATE bank_audit_jobs
               SET status = 'cancelled',
                   error_message = '',
                   progress_message = '校题任务已手动取消',
                   telemetry = $2::jsonb,
                   finished_at = COALESCE(finished_at, NOW()),
                   updated_at = NOW()
               WHERE id = $1 AND status IN ('queued', 'running')`,
              [jobId, JSON.stringify(collector.snapshot())]
            )
            .catch(() => undefined);
        }
        return;
      }

      if (!currentStatus) return;

      collector.finishJob('failed');
      const safeErr = sanitizeAiErrorMessage(err, userRole, resolvedConfig, '后台 AI 校题失败');
      console.error(`[bank audit job ${jobId}]`, err);
      await this.db
        .query(
          `UPDATE bank_audit_jobs
           SET status = 'failed',
               error_message = $2,
               progress_message = '后台 AI 校题失败',
               telemetry = $3::jsonb,
               finished_at = NOW(),
               updated_at = NOW()
           WHERE id = $1 AND status IN ('queued', 'running')`,
          [jobId, safeErr, JSON.stringify(collector.snapshot())]
        )
        .catch(() => undefined);
    } finally {
      this.runningControllers.delete(jobId);
      this.liveTelemetry.delete(jobId);
    }
  }
}

const managersByDb = new WeakMap<DbClient, BankAuditJobManager>();

export function getBankAuditJobManager(db: DbClient): BankAuditJobManager {
  let manager = managersByDb.get(db);
  if (!manager) {
    manager = new BankAuditJobManager(db);
    managersByDb.set(db, manager);
  }
  return manager;
}
