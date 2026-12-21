import type { DbClient } from '../db/client.js';
import {
  aiAuditBankAnswersBatch,
  resolveEffectiveAIConfig,
  runWithAiCallContext,
} from './deepseek.js';
import { normalizeCodeInText } from '../../shared/codeFormatter.js';
import { normalizeAndValidateDraft } from '../../shared/questionSchema.js';
import type { QuestionOption, QuestionType } from '../../shared/types.js';
import { bumpBankContentVersion } from './bankShare.js';

export interface BankAnswerAuditResultItem {
  questionId: string;
  type: QuestionType;
  stem: string;
  options: QuestionOption[];
  verdict: 'correct' | 'suspect' | 'incorrect';
  currentAnswer: string;
  suggestedAnswer: string;
  confidence: number;
  reason: string;
  suggestedExplanation: string;
  applied: boolean;
}

export interface BankAnswerAuditBatchResponse {
  bankId: string;
  bankTitle: string;
  totalQuestions: number;
  offset: number;
  processedCount: number;
  nextOffset: number;
  hasMore: boolean;
  modelUsed: string;
  summary: {
    correctCount: number;
    suspectCount: number;
    incorrectCount: number;
    appliedCount: number;
  };
  items: BankAnswerAuditResultItem[];
}

export async function runBankAnswerAuditBatch(
  db: DbClient,
  params: {
    bankId: string;
    bankTitle: string;
    userId: string;
    offset: number;
    limit: number;
    autoApplyHighConfidence: boolean;
  }
): Promise<BankAnswerAuditBatchResponse> {
  const { bankId, bankTitle, userId, autoApplyHighConfidence } = params;
  const offset = Math.max(0, Math.floor(Number(params.offset) || 0));
  const limit = Math.min(30, Math.max(1, Math.floor(Number(params.limit) || 12)));

  const { rows: countRows } = await db.query<{ cnt: string | number }>(
    'SELECT COUNT(*) AS cnt FROM questions WHERE bank_id = $1',
    [bankId]
  );
  const totalQuestions = Number(countRows[0]?.cnt ?? 0);

  const { rows: targetRows } = await db.query<{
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
     ORDER BY sort_order ASC, created_at ASC, id ASC
     LIMIT $2 OFFSET $3`,
    [bankId, limit, offset]
  );

  if (targetRows.length === 0) {
    return {
      bankId,
      bankTitle,
      totalQuestions,
      offset,
      processedCount: 0,
      nextOffset: offset,
      hasMore: false,
      modelUsed: '',
      summary: {
        correctCount: 0,
        suspectCount: 0,
        incorrectCount: 0,
        appliedCount: 0,
      },
      items: [],
    };
  }

  const config = await resolveEffectiveAIConfig(db, userId);
  const auditInput = targetRows.map((q) => ({
    id: String(q.id),
    type: q.type,
    stem: String(q.stem || ''),
    options: Array.isArray(q.options) ? q.options : [],
    answer: String(q.answer || ''),
    explanation: String(q.explanation || ''),
  }));
  const questionMap = new Map(auditInput.map((q) => [q.id, q]));

  const audited = await runWithAiCallContext(
    {
      db,
      userId,
      feature: 'audit',
      targetType: 'bank',
      targetId: bankId,
      targetLabel: `${bankTitle} (${auditInput.length} 题)`,
      configSource: config.source,
    },
    () => aiAuditBankAnswersBatch(config, auditInput)
  );

  let appliedCount = 0;
  const appliedIds = new Set<string>();
  if (autoApplyHighConfidence) {
    const autoFixes = audited.filter(
      (r) => r.verdict === 'incorrect' && r.confidence >= 90 && Boolean(r.suggestedAnswer)
    );
    if (autoFixes.length > 0) {
      await db.withTransaction(async (tx) => {
        for (const fix of autoFixes) {
          const q = questionMap.get(fix.id);
          if (!q) continue;
          const check = normalizeAndValidateDraft(
            {
              type: q.type,
              stem: q.stem,
              options: q.options,
              answer: fix.suggestedAnswer,
              explanation: q.explanation || fix.suggestedExplanation,
            },
            0
          );
          if (check.errors.length > 0) continue;
          const nextExp = q.explanation.trim() ? q.explanation : fix.suggestedExplanation;
          await tx.query(
            `UPDATE questions
             SET answer = $1, explanation = $2, updated_at = NOW()
             WHERE id = $3 AND bank_id = $4`,
            [check.answer, nextExp, q.id, bankId]
          );
          appliedIds.add(q.id);
          appliedCount += 1;
        }
        if (appliedIds.size > 0) {
          await bumpBankContentVersion(tx, bankId, `AI 校题自动修正了 ${appliedIds.size} 道题答案`);
        }
      });
    }
  }

  const items: BankAnswerAuditResultItem[] = audited.map((r) => {
    const q = questionMap.get(r.id);
    return {
      questionId: r.id,
      type: q?.type || 'single',
      stem: q?.stem || '',
      options: q?.options || [],
      verdict: r.verdict,
      currentAnswer: r.currentAnswer,
      suggestedAnswer: r.suggestedAnswer,
      confidence: r.confidence,
      reason: r.reason,
      suggestedExplanation: r.suggestedExplanation,
      applied: appliedIds.has(r.id),
    };
  });

  const summary = {
    correctCount: items.filter((i) => i.verdict === 'correct').length,
    suspectCount: items.filter((i) => i.verdict === 'suspect').length,
    incorrectCount: items.filter((i) => i.verdict === 'incorrect').length,
    appliedCount,
  };
  const nextOffset = offset + targetRows.length;
  const hasMore = nextOffset < totalQuestions;

  return {
    bankId,
    bankTitle,
    totalQuestions,
    offset,
    processedCount: targetRows.length,
    nextOffset,
    hasMore,
    modelUsed: config.model,
    summary,
    items,
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function applyBankAnswerAuditFixes(
  db: DbClient,
  bankId: string,
  rawFixes: Array<Record<string, unknown>>
): Promise<{
  ok: true;
  appliedCount: number;
  skippedCount: number;
  appliedIds: string[];
  errors: string[];
}> {
  let appliedCount = 0;
  let skippedCount = 0;
  const appliedIds: string[] = [];
  const errors: string[] = [];

  await db.withTransaction(async (tx) => {
    for (const item of rawFixes) {
      const qid = String(item?.questionId || '').trim();
      const newAns = String(item?.answer ?? '').trim();
      const newExp = String(item?.explanation ?? '').trim();
      if (!UUID_RE.test(qid) || !newAns) {
        skippedCount += 1;
        errors.push(`题目 ${qid || '(未知)'} 答案不能为空`);
        continue;
      }

      const { rows: qRows } = await tx.query<{
        id: string;
        type: QuestionType;
        stem: string;
        options: QuestionOption[];
        explanation: string;
      }>(
        `SELECT id, type, stem, options, explanation
         FROM questions
         WHERE id = $1 AND bank_id = $2`,
        [qid, bankId]
      );
      if (qRows.length === 0) {
        skippedCount += 1;
        errors.push(`题目 ${qid} 不存在或不属于当前题库`);
        continue;
      }
      const q = qRows[0];
      const check = normalizeAndValidateDraft(
        {
          type: q.type,
          stem: q.stem,
          options: Array.isArray(q.options) ? q.options : [],
          answer: newAns,
        },
        0
      );
      if (check.errors.length > 0) {
        skippedCount += 1;
        errors.push(`题目「${q.stem.slice(0, 18)}…」修正失败：${check.errors[0]}`);
        continue;
      }

      const finalExp = newExp ? normalizeCodeInText(newExp) : q.explanation;
      await tx.query(
        `UPDATE questions
         SET answer = $1, explanation = $2, updated_at = NOW()
         WHERE id = $3 AND bank_id = $4`,
        [check.answer, finalExp, qid, bankId]
      );
      appliedIds.push(qid);
      appliedCount += 1;
    }

    if (appliedCount > 0) {
      await bumpBankContentVersion(tx, bankId, `AI 校题合并修正了 ${appliedCount} 道题答案`);
    }
  });

  return { ok: true, appliedCount, skippedCount, appliedIds, errors };
}
