import React, { useEffect, useMemo, useState } from 'react';
import {
  Ban,
  Check,
  CheckCircle2,
  Clock,
  Loader2,
  RefreshCw,
  Save,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import type {
  BankAuditJobDetail,
  BankAuditJobStatus,
  BankAuditJobSummary,
  BankAuditResultItem,
} from '../../shared/types.js';
import { QUESTION_TYPE_LABELS } from '../../shared/types.js';
import { RichCodeText } from './RichCodeText';
import { Alert, Badge, Button, EmptyState, INPUT_CLS, Modal, TEXTAREA_CLS } from './ui';

interface DraftEditState {
  answer: string;
  explanation: string;
}

const STATUS_BADGE_MAP: Record<
  BankAuditJobStatus,
  { label: string; tone: 'neutral' | 'brand' | 'success' | 'warning' | 'danger' | 'ai' }
> = {
  queued: { label: '排队中', tone: 'warning' },
  running: { label: '后台校题中', tone: 'ai' },
  completed: { label: '已完成', tone: 'success' },
  failed: { label: '执行失败', tone: 'danger' },
  cancelled: { label: '已取消', tone: 'neutral' },
};

function formatShortTime(iso: string | null | undefined): string {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export const BankAnswerAuditModal: React.FC<{
  open: boolean;
  onClose: () => void;
  bankId: string;
  bankTitle: string;
  totalQuestions: number;
  apiBasePath?: string;
  autoStart?: boolean;
  onApplied?: (appliedCount: number) => void;
}> = ({
  open,
  onClose,
  bankId,
  bankTitle,
  totalQuestions,
  apiBasePath = '/api/banks',
  autoStart = false,
  onApplied,
}) => {
  const [jobs, setJobs] = useState<BankAuditJobSummary[]>([]);
  const [activeJob, setActiveJob] = useState<BankAuditJobDetail | null>(null);
  const [loadingInit, setLoadingInit] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [autoApplyHighConf, setAutoApplyHighConf] = useState(false);

  const [filterMode, setFilterMode] = useState<'issues' | 'unapplied' | 'all'>('issues');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [edits, setEdits] = useState<Record<string, DraftEditState>>({});
  const [savingDraftId, setSavingDraftId] = useState<string | null>(null);
  const [applyingId, setApplyingId] = useState<string | null>(null);
  const [applyingBatch, setApplyingBatch] = useState(false);

  const [errorMsg, setErrorMsg] = useState('');
  const [noticeMsg, setNoticeMsg] = useState('');

  const syncEditsAndSelectionFromJob = (job: BankAuditJobDetail, preserveLocalEdits = true) => {
    setEdits((prev) => {
      const next: Record<string, DraftEditState> = preserveLocalEdits ? { ...prev } : {};
      for (const item of job.items) {
        if (!preserveLocalEdits || !next[item.questionId]) {
          next[item.questionId] = {
            answer: item.suggestedAnswer || item.currentAnswer || '',
            explanation: item.suggestedExplanation || '',
          };
        }
      }
      return next;
    });

    setSelectedIds((prev) => {
      const validIds = new Set(job.items.map((x) => x.questionId));
      const next = new Set<string>();
      for (const qid of prev) {
        if (validIds.has(qid)) next.add(qid);
      }
      // 首次载入尚未手动勾选时，自动默认勾选未合并的疑似错答
      if (prev.size === 0) {
        for (const item of job.items) {
          if (item.verdict === 'incorrect' && !item.applied && Boolean(item.suggestedAnswer)) {
            next.add(item.questionId);
          }
        }
      }
      return next;
    });
  };

  const loadJobDetail = async (jobId: string, preserveLocalEdits = true) => {
    const res = await apiFetch<{ job: BankAuditJobDetail }>(
      `${apiBasePath}/${bankId}/ai-audit-jobs/${jobId}`
    );
    setActiveJob(res.job);
    setJobs((prev) => {
      const exists = prev.some((j) => j.id === res.job.id);
      if (!exists) return [res.job, ...prev];
      return prev.map((j) => (j.id === res.job.id ? res.job : j));
    });
    syncEditsAndSelectionFromJob(res.job, preserveLocalEdits);
    return res.job;
  };

  const submitAuditJob = async (autoApplyFlag = autoApplyHighConf) => {
    if (!bankId || submitting) return;
    setSubmitting(true);
    setErrorMsg('');
    setNoticeMsg('');
    try {
      const res = await apiFetch<{ job: BankAuditJobDetail; reused?: boolean }>(
        `${apiBasePath}/${bankId}/ai-audit-jobs`,
        {
          method: 'POST',
          json: { autoApplyHighConfidence: autoApplyFlag },
        }
      );
      setActiveJob(res.job);
      setJobs((prev) => [res.job, ...prev.filter((j) => j.id !== res.job.id)]);
      syncEditsAndSelectionFromJob(res.job, false);
      setNoticeMsg(
        res.reused
          ? '该题库已有正在运行的校题任务，已为您自动切换到实时进度视图。'
          : '已提交至后台 AI 校题队列，可随时关闭窗口，完成后随时回来查看与合并修正。'
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '提交 AI 校题任务失败');
    } finally {
      setSubmitting(false);
    }
  };

  // 打开弹窗时加载历史任务（如开启 autoStart 且暂无任务则自动提交）
  useEffect(() => {
    if (!open || !bankId) return;
    let cancelled = false;

    const initLoad = async () => {
      setLoadingInit(true);
      setErrorMsg('');
      setNoticeMsg('');
      setEdits({});
      setSelectedIds(new Set());
      setFilterMode('issues');
      try {
        const listRes = await apiFetch<{ jobs: BankAuditJobSummary[] }>(
          `${apiBasePath}/${bankId}/ai-audit-jobs?limit=10`
        );
        if (cancelled) return;
        const jobList = listRes.jobs || [];
        setJobs(jobList);
        if (jobList.length > 0) {
          await loadJobDetail(jobList[0].id, false);
        } else {
          setActiveJob(null);
          if (autoStart && totalQuestions > 0) {
            await submitAuditJob(false);
          }
        }
      } catch (err) {
        if (!cancelled) {
          setErrorMsg(err instanceof Error ? err.message : '加载 AI 校题记录失败');
        }
      } finally {
        if (!cancelled) {
          setLoadingInit(false);
        }
      }
    };

    void initLoad();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, bankId]);

  // 当活跃任务处于 queued / running 时，每 2 秒自动轮询一次进度
  useEffect(() => {
    if (!open || !bankId || !activeJob) return;
    if (activeJob.status !== 'queued' && activeJob.status !== 'running') return;

    const timer = window.setInterval(() => {
      void loadJobDetail(activeJob.id, true).catch(() => undefined);
    }, 2000);

    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, bankId, activeJob?.id, activeJob?.status]);

  const handleCancelJob = async () => {
    if (!activeJob || cancelling) return;
    setCancelling(true);
    setErrorMsg('');
    try {
      const res = await apiFetch<{ job: BankAuditJobDetail }>(
        `${apiBasePath}/${bankId}/ai-audit-jobs/${activeJob.id}/cancel`,
        { method: 'POST' }
      );
      setActiveJob(res.job);
      setJobs((prev) => prev.map((j) => (j.id === res.job.id ? res.job : j)));
      setNoticeMsg('已取消当前 AI 校题任务，已校完部分的结果仍可编辑与合并。');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '取消任务失败');
    } finally {
      setCancelling(false);
    }
  };

  const handleSaveDraft = async (item: BankAuditResultItem) => {
    if (!activeJob) return;
    const draft = edits[item.questionId] || {
      answer: item.suggestedAnswer || item.currentAnswer,
      explanation: item.suggestedExplanation || '',
    };
    setSavingDraftId(item.questionId);
    setErrorMsg('');
    try {
      const res = await apiFetch<{ job: BankAuditJobDetail }>(
        `${apiBasePath}/${bankId}/ai-audit-jobs/${activeJob.id}/items/${item.questionId}`,
        {
          method: 'PUT',
          json: {
            suggestedAnswer: draft.answer,
            suggestedExplanation: draft.explanation,
          },
        }
      );
      setActiveJob(res.job);
      setNoticeMsg('已暂存该题修正草稿。');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '保存修正草稿失败');
    } finally {
      setSavingDraftId(null);
    }
  };

  const handleApplyFixes = async (questionIds: string[], singleId?: string) => {
    if (!activeJob || questionIds.length === 0) return;
    const itemsById = new Map(activeJob.items.map((x) => [x.questionId, x]));
    const fixes = questionIds
      .map((qid) => {
        const item = itemsById.get(qid);
        const draft = edits[qid];
        const answer = (draft?.answer ?? item?.suggestedAnswer ?? '').trim();
        const explanation = (draft?.explanation ?? item?.suggestedExplanation ?? '').trim();
        return {
          questionId: qid,
          answer,
          explanation: explanation || undefined,
        };
      })
      .filter((f) => Boolean(f.answer));

    if (fixes.length === 0) {
      setErrorMsg('所选题目均未填写有效修正答案，请先输入目标答案后再合并。');
      return;
    }

    if (singleId) setApplyingId(singleId);
    else setApplyingBatch(true);
    setErrorMsg('');
    setNoticeMsg('');

    try {
      const res = await apiFetch<{
        ok: boolean;
        appliedCount: number;
        skippedCount: number;
        errors?: string[];
        job?: BankAuditJobDetail | null;
      }>(`${apiBasePath}/${bankId}/ai-audit-jobs/${activeJob.id}/apply`, {
        method: 'POST',
        json: { fixes },
      });

      if (res.job) {
        setActiveJob(res.job);
        setJobs((prev) => prev.map((j) => (j.id === res.job!.id ? res.job! : j)));
        syncEditsAndSelectionFromJob(res.job, true);
      }

      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const f of fixes) next.delete(f.questionId);
        return next;
      });

      if (res.skippedCount > 0 && res.errors?.length) {
        setErrorMsg(`部分题目未能写入：${res.errors[0]}`);
      }
      if (res.appliedCount > 0) {
        setNoticeMsg(`已成功将 ${res.appliedCount} 道题目的修改合并进当前题库！`);
        onApplied?.(res.appliedCount);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '合并答案修正进题库失败');
    } finally {
      setApplyingId(null);
      setApplyingBatch(false);
    }
  };

  const items = activeJob?.items || [];
  const isActiveRunning =
    activeJob?.status === 'queued' || activeJob?.status === 'running';
  const issueItems = useMemo(
    () => items.filter((i) => i.verdict !== 'correct' || i.applied),
    [items]
  );
  const unappliedIssueItems = useMemo(
    () => items.filter((i) => i.verdict !== 'correct' && !i.applied),
    [items]
  );
  const displayItems = useMemo(() => {
    if (filterMode === 'issues') return issueItems;
    if (filterMode === 'unapplied') return unappliedIssueItems;
    return items;
  }, [filterMode, items, issueItems, unappliedIssueItems]);

  const effectiveTotal = activeJob?.totalQuestions || totalQuestions;
  const processedCount = activeJob?.processedCount || 0;
  const progressPct =
    activeJob?.progressPct ??
    (effectiveTotal > 0 ? Math.round((processedCount / effectiveTotal) * 100) : 0);

  const selectedValidCount = useMemo(
    () => Array.from(selectedIds).filter((qid) => items.some((x) => x.questionId === qid && !x.applied)).length,
    [selectedIds, items]
  );

  const updateDraftField = (qid: string, patch: Partial<DraftEditState>, fallback: BankAuditResultItem) => {
    setEdits((prev) => {
      const curr = prev[qid] || {
        answer: fallback.suggestedAnswer || fallback.currentAnswer || '',
        explanation: fallback.suggestedExplanation || '',
      };
      return {
        ...prev,
        [qid]: { ...curr, ...patch },
      };
    });
  };

  const toggleSelect = (qid: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(qid)) next.delete(qid);
      else next.add(qid);
      return next;
    });
  };

  const toggleMultipleLetter = (item: BankAuditResultItem, key: string) => {
    const currAns = (
      edits[item.questionId]?.answer ??
      item.suggestedAnswer ??
      item.currentAnswer ??
      ''
    ).toUpperCase();
    const set = new Set(currAns.replace(/[^A-Z]/g, '').split('').filter(Boolean));
    if (set.has(key)) set.delete(key);
    else set.add(key);
    const sorted = Array.from(set).sort().join('');
    updateDraftField(item.questionId, { answer: sorted }, item);
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`AI 校题任务工作台 · ${bankTitle}`}
      maxWidthClass="max-w-4xl"
    >
      <div className="space-y-4">
        {/* 顶部任务控制区 */}
        <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3.5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2 text-xs font-bold text-indigo-950">
                <span>全库共 {effectiveTotal} 题</span>
                {activeJob?.modelUsed && <span>· 模型 {activeJob.modelUsed}</span>}
                {activeJob && (
                  <Badge tone={STATUS_BADGE_MAP[activeJob.status].tone}>
                    {STATUS_BADGE_MAP[activeJob.status].label}
                  </Badge>
                )}
              </div>
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-indigo-900">
                <input
                  type="checkbox"
                  checked={autoApplyHighConf}
                  disabled={Boolean(isActiveRunning) || submitting}
                  onChange={(e) => setAutoApplyHighConf(e.target.checked)}
                />
                高置信度错答（置信度 ≥ 90% 且答案合法）在后台自动合并入库
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {isActiveRunning ? (
                <>
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<RefreshCw className="h-3.5 w-3.5" />}
                    onClick={() => activeJob && void loadJobDetail(activeJob.id, true)}
                  >
                    刷新进度
                  </Button>
                  <Button
                    size="sm"
                    variant="danger"
                    loading={cancelling}
                    icon={!cancelling ? <Ban className="h-3.5 w-3.5" /> : undefined}
                    onClick={() => void handleCancelJob()}
                  >
                    取消任务
                  </Button>
                </>
              ) : (
                <Button
                  size="sm"
                  loading={submitting}
                  disabled={totalQuestions <= 0}
                  icon={!submitting ? <ShieldCheck className="h-3.5 w-3.5" /> : undefined}
                  onClick={() => void submitAuditJob(autoApplyHighConf)}
                >
                  {activeJob ? '提交新一轮 AI 校题' : '提交 AI 校题任务'}
                </Button>
              )}
            </div>
          </div>

          {/* 历史任务切换条 */}
          {jobs.length > 1 && (
            <div className="flex flex-wrap items-center gap-1.5 border-t border-indigo-200/70 pt-2 text-[11px]">
              <span className="inline-flex items-center gap-1 font-medium text-indigo-900">
                <Clock className="h-3 w-3" /> 最近记录：
              </span>
              {jobs.slice(0, 5).map((j) => {
                const active = j.id === activeJob?.id;
                return (
                  <button
                    key={j.id}
                    type="button"
                    onClick={() => void loadJobDetail(j.id, false)}
                    className={`rounded-md border px-2 py-0.5 transition ${
                      active
                        ? 'border-indigo-600 bg-indigo-600 font-semibold text-white'
                        : 'border-indigo-200 bg-white text-indigo-800 hover:bg-indigo-100/60'
                    }`}
                  >
                    {formatShortTime(j.createdAt)} · {STATUS_BADGE_MAP[j.status].label} ({j.processedCount}/{j.totalQuestions})
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* 进度条 */}
        {activeJob && (
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 tabular-nums">
              <span className="inline-flex items-center gap-1.5">
                {isActiveRunning && <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-600" />}
                {activeJob.progressMessage || '正在执行 AI 校题...'}
              </span>
              <span className="font-semibold text-indigo-700">
                {processedCount} / {effectiveTotal} 题 ({progressPct}%)
              </span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-slate-100">
              <div
                className={`h-full rounded-full transition-all duration-300 ${
                  activeJob.status === 'failed'
                    ? 'bg-rose-500'
                    : activeJob.status === 'completed'
                      ? 'bg-emerald-500'
                      : 'bg-indigo-600'
                }`}
                style={{ width: `${Math.min(100, Math.max(0, progressPct))}%` }}
              />
            </div>
          </div>
        )}

        {activeJob?.errorMessage && <Alert tone="error">{activeJob.errorMessage}</Alert>}
        {errorMsg && <Alert tone="error">{errorMsg}</Alert>}
        {noticeMsg && <Alert tone="success">{noticeMsg}</Alert>}

        {loadingInit ? (
          <div className="flex items-center justify-center gap-2 py-12 text-xs text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin text-indigo-600" />
            正在读取该题库的校题进度与历史记录...
          </div>
        ) : !activeJob ? (
          <EmptyState
            icon={<Sparkles className="h-8 w-8 text-indigo-600" />}
            title="尚未提交 AI 校题任务"
            description="任务将在服务端后台分批异步执行，切换页面或关闭弹窗不会中断，彻底告别请求超时 502。完成后可对错题手工修改答案并一键合并进当前题库。"
            action={
              <Button
                loading={submitting}
                disabled={totalQuestions <= 0}
                icon={<ShieldCheck className="h-3.5 w-3.5" />}
                onClick={() => void submitAuditJob(autoApplyHighConf)}
              >
                立即提交 AI 校题任务
              </Button>
            }
          />
        ) : items.length === 0 ? (
          <EmptyState
            icon={<Loader2 className="h-7 w-7 animate-spin text-indigo-600" />}
            title="AI 正在后台首批次解题校对中..."
            description="首批校对结果完成落库后将自动显示在此处，您也可以先关闭窗口去处理其他工作。"
          />
        ) : (
          <div className="space-y-3">
            {/* 统计标签 + 过滤 + 批量操作栏 */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <Badge tone="success">一致 {activeJob.correctCount}</Badge>
                <Badge tone="warning">存疑 {activeJob.suspectCount}</Badge>
                <Badge tone="danger">疑似错答 {activeJob.incorrectCount}</Badge>
                {activeJob.appliedCount > 0 && (
                  <Badge tone="brand">已合并 {activeJob.appliedCount}</Badge>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {(['issues', 'unapplied', 'all'] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setFilterMode(mode)}
                    className={`rounded-md border px-2.5 py-1 text-xs font-medium transition ${
                      filterMode === mode
                        ? 'border-indigo-600 bg-indigo-50 text-indigo-700'
                        : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    {mode === 'issues'
                      ? `异常 (${issueItems.length})`
                      : mode === 'unapplied'
                        ? `未合并 (${unappliedIssueItems.length})`
                        : `全部 (${items.length})`}
                  </button>
                ))}
                {unappliedIssueItems.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      const allUnappliedIds = unappliedIssueItems.map((x) => x.questionId);
                      const allSelected = allUnappliedIds.every((id) => selectedIds.has(id));
                      setSelectedIds(allSelected ? new Set() : new Set(allUnappliedIds));
                    }}
                    className="rounded-md border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    全选/反选未合并
                  </button>
                )}
                {selectedValidCount > 0 && (
                  <Button
                    size="sm"
                    loading={applyingBatch}
                    icon={!applyingBatch ? <Check className="h-3.5 w-3.5" /> : undefined}
                    onClick={() => void handleApplyFixes(Array.from(selectedIds))}
                  >
                    合并所选修正进题库 ({selectedValidCount})
                  </Button>
                )}
              </div>
            </div>

            {displayItems.length === 0 ? (
              <EmptyState
                icon={<CheckCircle2 className="h-7 w-7 text-emerald-600" />}
                title="当前筛选下暂无异常题"
                description="可点击上方「全部」查看完整核验明细"
              />
            ) : (
              <div className="max-h-[54vh] space-y-3 overflow-y-auto pr-1">
                {displayItems.map((item) => {
                  const draft = edits[item.questionId] || {
                    answer: item.suggestedAnswer || item.currentAnswer || '',
                    explanation: item.suggestedExplanation || '',
                  };
                  const isChecked = selectedIds.has(item.questionId);
                  const isChoice =
                    item.type === 'single' || item.type === 'multiple' || item.type === 'boolean';
                  const quickOptions =
                    item.type === 'boolean'
                      ? [
                          { key: 'A', content: '正确' },
                          { key: 'B', content: '错误' },
                        ]
                      : item.options;

                  return (
                    <div
                      key={item.questionId}
                      className={`rounded-xl border p-3.5 text-xs ${
                        item.applied
                          ? 'border-emerald-200 bg-emerald-50/40'
                          : item.verdict === 'incorrect'
                            ? 'border-rose-200 bg-rose-50/50'
                            : item.verdict === 'suspect'
                              ? 'border-amber-200 bg-amber-50/50'
                              : 'border-slate-200 bg-white'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          {!item.applied && (
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={() => toggleSelect(item.questionId)}
                              aria-label="勾选合并该题"
                              className="h-3.5 w-3.5 cursor-pointer rounded border-slate-300"
                            />
                          )}
                          <Badge
                            tone={
                              item.applied
                                ? 'success'
                                : item.verdict === 'incorrect'
                                  ? 'danger'
                                  : item.verdict === 'suspect'
                                    ? 'warning'
                                    : 'neutral'
                            }
                          >
                            {item.applied
                              ? '已合并入库'
                              : item.verdict === 'incorrect'
                                ? '疑似错答'
                                : item.verdict === 'suspect'
                                  ? '存疑待核'
                                  : '答案一致'}
                          </Badge>
                          <Badge tone="neutral">
                            {QUESTION_TYPE_LABELS[item.type] || item.type}
                          </Badge>
                          <Badge tone="neutral">置信度 {item.confidence}%</Badge>
                        </div>

                        {!item.applied && (
                          <div className="flex items-center gap-1.5">
                            <Button
                              size="sm"
                              variant="secondary"
                              loading={savingDraftId === item.questionId}
                              icon={
                                savingDraftId !== item.questionId ? (
                                  <Save className="h-3 w-3" />
                                ) : undefined
                              }
                              onClick={() => void handleSaveDraft(item)}
                            >
                              暂存修改
                            </Button>
                            <Button
                              size="sm"
                              loading={applyingId === item.questionId}
                              icon={
                                applyingId !== item.questionId ? (
                                  <Check className="h-3 w-3" />
                                ) : undefined
                              }
                              onClick={() => void handleApplyFixes([item.questionId], item.questionId)}
                            >
                              合并入库
                            </Button>
                          </div>
                        )}
                      </div>

                      <div className="mt-2 font-medium text-slate-900">
                        <RichCodeText text={item.stem} />
                      </div>

                      {item.options.length > 0 && (
                        <div className="mt-1.5 grid gap-1 text-[11px] text-slate-600 sm:grid-cols-2">
                          {item.options.map((opt) => (
                            <div key={opt.key}>
                              {opt.key}. {opt.content}
                            </div>
                          ))}
                        </div>
                      )}

                      <div className="mt-2 flex flex-wrap gap-4 text-[11px]">
                        <span className="text-slate-600">
                          题库原答案：<strong className="text-slate-900">{item.currentAnswer || '空'}</strong>
                        </span>
                        {item.suggestedAnswer && (
                          <span className="text-indigo-700">
                            AI 建议答案：<strong>{item.suggestedAnswer}</strong>
                          </span>
                        )}
                      </div>

                      {item.reason && (
                        <div className="mt-1 text-[11px] text-slate-600">校题依据：{item.reason}</div>
                      )}

                      {/* 人工修改答案与解析表单区 */}
                      {!item.applied && (
                        <div className="mt-3 space-y-2 rounded-lg border border-slate-200/80 bg-white/90 p-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-semibold text-slate-700">
                              修改目标答案（合并后将直接覆盖原答案）
                            </span>
                            {isChoice && quickOptions.length > 0 && (
                              <div className="flex flex-wrap items-center gap-1">
                                {quickOptions.map((opt) => {
                                  const upperDraft = draft.answer.toUpperCase();
                                  const active =
                                    item.type === 'multiple'
                                      ? upperDraft.includes(opt.key.toUpperCase())
                                      : upperDraft.trim() === opt.key.toUpperCase();
                                  return (
                                    <button
                                      key={opt.key}
                                      type="button"
                                      onClick={() => {
                                        if (item.type === 'multiple') {
                                          toggleMultipleLetter(item, opt.key.toUpperCase());
                                        } else {
                                          updateDraftField(
                                            item.questionId,
                                            { answer: opt.key.toUpperCase() },
                                            item
                                          );
                                        }
                                      }}
                                      className={`rounded px-2 py-0.5 text-[11px] font-bold transition ${
                                        active
                                          ? 'bg-indigo-600 text-white'
                                          : 'border border-slate-200 bg-slate-50 text-slate-700 hover:bg-indigo-50'
                                      }`}
                                    >
                                      {item.type === 'boolean' ? `${opt.key} (${opt.content})` : opt.key}
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                          </div>

                          <input
                            type="text"
                            value={draft.answer}
                            onChange={(e) =>
                              updateDraftField(item.questionId, { answer: e.target.value }, item)
                            }
                            placeholder={
                              item.type === 'multiple'
                                ? '多选字母如 ABD'
                                : item.type === 'boolean'
                                  ? '输入 A (正确) 或 B (错误)'
                                  : item.type === 'fill'
                                    ? '多空使用 | 分隔'
                                    : '输入修改后的标准答案'
                            }
                            className={`${INPUT_CLS} h-8 text-xs`}
                          />

                          <div>
                            <div className="mb-1 text-[11px] font-medium text-slate-600">
                              修改/补充解析（可选，留空则保留原解析）
                            </div>
                            <textarea
                              rows={2}
                              value={draft.explanation}
                              onChange={(e) =>
                                updateDraftField(
                                  item.questionId,
                                  { explanation: e.target.value },
                                  item
                                )
                              }
                              placeholder="可手动完善或修改该题解析..."
                              className={`${TEXTAREA_CLS} min-h-[54px] py-1.5 text-xs`}
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
};
