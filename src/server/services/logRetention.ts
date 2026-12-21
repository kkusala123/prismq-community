import type { DbClient } from '../db/client.js';

export const DEFAULT_LOG_RETENTION_DAYS = 3;

export interface LogPruneSummary {
  cutoffIso: string;
  retentionDays: number;
  deleted: {
    aiApiCallLogs: number;
    securityEvents: number;
    examGenerationLogs: number;
    emailVerificationCodes: number;
    aiConversionJobs: number;
    bankAuditJobs: number;
    total: number;
  };
}

async function deleteBefore(db: DbClient, sql: string, cutoffIso: string): Promise<number> {
  try {
    const res = await db.query(sql, [cutoffIso]);
    return Number(res.rowCount || 0);
  } catch (err) {
    console.warn('[log-retention] skip query due to error:', err instanceof Error ? err.message : err);
    return 0;
  }
}

/**
 * 清理超过指定天数（默认 3 天）的各类运行与业务日志，
 * 严格保留管理员系统审计日志（admin_audit_logs）。
 */
export async function pruneExpiredLogs(
  db: DbClient,
  retentionDays = DEFAULT_LOG_RETENTION_DAYS
): Promise<LogPruneSummary> {
  const days = Math.max(1, Math.floor(retentionDays || DEFAULT_LOG_RETENTION_DAYS));
  const cutoffIso = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

  const [
    aiApiCallLogs,
    securityEvents,
    examGenerationLogs,
    emailVerificationCodes,
    aiConversionJobs,
    bankAuditJobs,
  ] = await Promise.all([
    deleteBefore(db, `DELETE FROM ai_api_call_logs WHERE created_at < $1`, cutoffIso),
    deleteBefore(db, `DELETE FROM security_events WHERE created_at < $1`, cutoffIso),
    deleteBefore(db, `DELETE FROM exam_generation_logs WHERE created_at < $1`, cutoffIso),
    deleteBefore(db, `DELETE FROM email_verification_codes WHERE created_at < $1`, cutoffIso),
    deleteBefore(
      db,
      `DELETE FROM ai_conversion_jobs WHERE status IN ('completed', 'failed', 'cancelled') AND created_at < $1`,
      cutoffIso
    ),
    deleteBefore(
      db,
      `DELETE FROM bank_audit_jobs WHERE status IN ('completed', 'failed', 'cancelled') AND created_at < $1`,
      cutoffIso
    ),
  ]);

  const total =
    aiApiCallLogs +
    securityEvents +
    examGenerationLogs +
    emailVerificationCodes +
    aiConversionJobs +
    bankAuditJobs;

  return {
    cutoffIso,
    retentionDays: days,
    deleted: {
      aiApiCallLogs,
      securityEvents,
      examGenerationLogs,
      emailVerificationCodes,
      aiConversionJobs,
      bankAuditJobs,
      total,
    },
  };
}

let retentionStartupTimer: ReturnType<typeof setTimeout> | null = null;
let retentionIntervalTimer: ReturnType<typeof setInterval> | null = null;

export function startLogRetentionScheduler(db: DbClient): void {
  stopLogRetentionScheduler();

  const runOnce = async () => {
    try {
      const summary = await pruneExpiredLogs(db, DEFAULT_LOG_RETENTION_DAYS);
      if (summary.deleted.total > 0) {
        console.log(
          `[log-retention] 已自动清理超过 ${summary.retentionDays} 天日志共 ${summary.deleted.total} 条 (系统审计保留)`
        );
      }
    } catch (err) {
      console.warn('[log-retention] scheduled prune failed:', err);
    }
  };

  retentionStartupTimer = setTimeout(() => {
    void runOnce();
  }, 5000);
  retentionStartupTimer.unref();

  // 每 6 小时巡检清理一次过期日志（保留 3 天，除系统审计日志外）
  retentionIntervalTimer = setInterval(() => {
    void runOnce();
  }, 6 * 60 * 60 * 1000);
  retentionIntervalTimer.unref();
}

export function stopLogRetentionScheduler(): void {
  if (retentionStartupTimer) {
    clearTimeout(retentionStartupTimer);
    retentionStartupTimer = null;
  }
  if (retentionIntervalTimer) {
    clearInterval(retentionIntervalTimer);
    retentionIntervalTimer = null;
  }
}
