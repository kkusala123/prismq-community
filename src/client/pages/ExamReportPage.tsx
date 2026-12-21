import React, { useEffect, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import {
  Award,
  CheckCircle2,
  XCircle,
  Download,
  BarChart3,
  AlertTriangle,
  OctagonX,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Users,
} from 'lucide-react';
import {
  QUESTION_TYPE_LABELS,
  type ActiveExamSessionItem,
  type ExamQuestionSnapshot,
  type ExamSubmissionItem,
  type QuestionType,
} from '../../shared/types.js';
import {
  QUESTION_SUBTYPE_LABELS,
  formatSlotPrimaryAnswer,
  getQuestionDisplayTypeLabel,
} from '../../shared/questionSubtypes.js';
import { apiFetch } from '../lib/api';
import { RichCodeText } from '../components/RichCodeText';
import { AiMarkdownContent } from '../components/AiMarkdownContent';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardHeader,
  INPUT_CLS,
  PageHeader,
  StatCard,
} from '../components/ui';

interface AnalyticsData {
  exam: {
    id: string;
    title: string;
    shareCode: string;
    totalScore: number;
    passScore: number;
    durationMinutes: number;
    startsAt?: string | null;
    endsAt?: string | null;
    endedAt?: string | null;
    maxTabSwitches?: number;
    blockEmulator?: boolean;
    status: string;
  };
  summary: {
    submissionCount: number;
    inProgressCount?: number;
    avgScore: number;
    avgAccuracy?: number;
    maxScore: number;
    minScore?: number;
    passCount: number;
    passRate: number;
    riskSubmissionCount?: number;
  };
  activeSessions?: ActiveExamSessionItem[];
  submissions: ExamSubmissionItem[];
  questionStats: Array<{
    index: number;
    questionId: string;
    type: string;
    stem: string;
    answer?: string;
    chapterTitle: string;
    tags?: string[];
    score: number;
    correctTimes: number;
    wrongTimes: number;
    correctRate?: number;
    errorRate: number;
  }>;
  chapterMastery: Array<{
    chapter: string;
    masteryRate: number;
  }>;
  knowledgeMastery?: Array<{
    point: string;
    questionCount: number;
    correctTimes: number;
    wrongTimes: number;
    masteryRate: number;
    isWeak: boolean;
  }>;
  typeMastery?: Array<{
    type: QuestionType;
    questionCount: number;
    correctTimes: number;
    wrongTimes: number;
    masteryRate: number;
  }>;
}

const RISK_FLAG_LABELS: Record<string, string> = {
  emulator: '虚拟机/模拟器',
  debugger: '调试工具',
  virtual_space: '应用多开',
  multi_window: '分屏/小窗',
  small_window: '小窗/分屏',
  focus_lost: '窗口失焦',
  tab_switch: '切屏离开',
  devtools: 'DevTools',
  screenshot: '截屏风险',
};

export const ExamReportPage: React.FC = () => {
  const { submissionId, examId } = useParams<{ submissionId?: string; examId?: string }>();
  const location = useLocation();
  const notice = (location.state as { notice?: string } | null)?.notice;

  const [submission, setSubmission] = useState<ExamSubmissionItem | null>(null);
  const [questions, setQuestions] = useState<ExamQuestionSnapshot[]>([]);
  const [analytics, setAnalytics] = useState<AnalyticsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [editingSubId, setEditingSubId] = useState<string | null>(null);
  const [expandedRiskSubId, setExpandedRiskSubId] = useState<string | null>(null);
  const [gradeInputs, setGradeInputs] = useState<Record<string, number>>({});
  const [terminating, setTerminating] = useState(false);
  const [aiLoadingId, setAiLoadingId] = useState<string | null>(null);
  const [aiElapsedMs, setAiElapsedMs] = useState(0);
  const [onlyWrongReport, setOnlyWrongReport] = useState(false);
  const [selectedKpFilter, setSelectedKpFilter] = useState<string>('');
  const [onlyWrongAnalytics, setOnlyWrongAnalytics] = useState(false);
  const [aiExplainMap, setAiExplainMap] = useState<
    Record<
      string,
      {
        keyPoint: string;
        analysis: string;
        mnemonic: string;
        latencyMs?: number;
        totalTokens?: number;
        tokensPerSec?: number;
      }
    >
  >({});

  useEffect(() => {
    if (!aiLoadingId) {
      setAiElapsedMs(0);
      return;
    }
    const start = Date.now();
    const timer = window.setInterval(() => {
      setAiElapsedMs(Date.now() - start);
    }, 200);
    return () => window.clearInterval(timer);
  }, [aiLoadingId]);
  const [aiErrorMap, setAiErrorMap] = useState<Record<string, string>>({});

  const loadData = async (silent = false) => {
    if (!silent) setLoading(true);
    setError('');
    try {
      if (submissionId) {
        const res = await apiFetch<{
          submission: ExamSubmissionItem;
          questions: ExamQuestionSnapshot[];
        }>(`/api/exams/submissions/${submissionId}`);
        setSubmission(res.submission);
        setQuestions(res.questions);
      } else if (examId) {
        const res = await apiFetch<AnalyticsData>(`/api/exams/${examId}/analytics`);
        setAnalytics(res);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载报告失败');
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => {
    void loadData(false);
  }, [submissionId, examId]);

  useEffect(() => {
    if (!examId) return;
    const timer = window.setInterval(() => {
      void loadData(true);
    }, 10000);
    return () => window.clearInterval(timer);
  }, [examId]);

  const handleTerminateExam = async () => {
    if (!analytics) return;
    if (
      !window.confirm(
        `确认主动终结「${analytics.exam.title}」吗？\n考场将立刻关闭，所有在考人员将按当前最新作答自动结算成绩并收卷！`
      )
    ) {
      return;
    }
    setTerminating(true);
    try {
      const res = await apiFetch<{ terminatedCount: number }>(
        `/api/exams/${analytics.exam.id}/terminate`,
        { method: 'POST' }
      );
      window.alert(
        res.terminatedCount > 0
          ? `考试已主动终结，已为 ${res.terminatedCount} 名在考人员自动收卷并生成成绩。`
          : '考试已主动终结并关闭入口。'
      );
      await loadData(false);
    } finally {
      setTerminating(false);
    }
  };

  const exportAnalyticsCsv = () => {
    if (!analytics) return;
    const header = [
      '排名',
      '姓名',
      '学号/工号',
      '得分',
      '正确率',
      '是否及格',
      '答对题数',
      '用时(秒)',
      '异常次数',
      '风控告警',
      '交卷时间',
    ];
    const lines = analytics.submissions.map((s, i) => [
      i + 1,
      s.participantName,
      s.participantIdentifier || '',
      s.score,
      `${s.accuracy ?? (s.totalQuestions > 0 ? Math.round((s.correctCount / s.totalQuestions) * 100) : 0)}%`,
      s.isPassed ? '及格' : '未及格',
      `${s.correctCount}/${s.totalQuestions}`,
      s.durationSeconds,
      s.tabSwitchCount,
      (s.riskFlags || []).map((f) => RISK_FLAG_LABELS[f] || f).join('/'),
      new Date(s.submittedAt).toLocaleString(),
    ]);
    const csv = '\uFEFF' + [header, ...lines].map((row) => row.join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${analytics.exam.title}_成绩排行榜.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleManualGrade = async (subId: string, qid: string) => {
    if (!analytics) return;
    await apiFetch(`/api/exams/${analytics.exam.id}/submissions/${subId}/grade`, {
      method: 'PUT',
      json: { questionId: qid, earnedScore: gradeInputs[qid] ?? 0 },
    });
    setEditingSubId(null);
    void loadData(false);
  };

  const handleAiExplain = async (
    q: ExamQuestionSnapshot,
    userAnswer?: string,
    correctAnswer?: string,
    explanation?: string
  ) => {
    const key = q.questionId;
    setAiLoadingId(key);
    setAiErrorMap((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    try {
      const res = await apiFetch<{
        keyPoint: string;
        analysis: string;
        mnemonic: string;
        latencyMs?: number;
        totalTokens?: number;
        tokensPerSec?: number;
      }>(
        '/api/ai/explain',
        {
          method: 'POST',
          json: {
            questionId: q.questionId || undefined,
            userAnswer: userAnswer || '',
            saveToQuestion: false,
            type: q.type,
            stem: q.stem,
            options: q.options || [],
            answer: correctAnswer || q.answer || '',
            explanation: explanation || q.explanation || '',
          },
        }
      );
      setAiExplainMap((prev) => ({ ...prev, [key]: res }));
    } catch (err) {
      setAiErrorMap((prev) => ({
        ...prev,
        [key]: err instanceof Error ? err.message : 'AI 解析生成失败',
      }));
    } finally {
      setAiLoadingId(null);
    }
  };

  if (loading) {
    return <div className="py-20 text-center text-sm text-slate-500">正在加载报告数据...</div>;
  }

  if (error) {
    return <div className="py-20 text-center text-sm text-rose-600">{error}</div>;
  }

  if (submission) {
    const accPct =
      submission.accuracy ??
      (submission.totalQuestions > 0
        ? Math.round((submission.correctCount / submission.totalQuestions) * 100)
        : 0);

    return (
      <div className="mx-auto max-w-4xl space-y-6 px-4 py-6">
        <PageHeader
          backTo="/exams"
          backLabel="返回考试中心"
          title={submission.examTitle || '考试成绩单'}
          description={`考生：${submission.participantName}${
            submission.participantIdentifier ? `（${submission.participantIdentifier}）` : ''
          } · 交卷时间：${new Date(submission.submittedAt).toLocaleString()}`}
        />

        {notice && <Alert tone="warning">{notice}</Alert>}
        {submission.terminatedByCreator && !notice && (
          <Alert tone="info">本份答卷由考试发起者主动终结考场后自动统一收卷结算。</Alert>
        )}

        <Card padding="lg">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <div className="text-xs font-semibold text-slate-500">最终得分</div>
              <div
                className={`mt-1 text-3xl font-extrabold tabular-nums ${
                  submission.isPassed ? 'text-emerald-600' : 'text-rose-600'
                }`}
              >
                {submission.score}{' '}
                <span className="text-sm font-semibold text-slate-500">
                  / {submission.totalScore}
                </span>
              </div>
            </div>
            <Badge tone={submission.isPassed ? 'success' : 'danger'} className="px-3.5 py-1.5 text-sm">
              <Award className="h-4 w-4" />
              {submission.isPassed ? '成绩合格' : '未达及格线'}
            </Badge>
          </div>

          <div className="mt-5 grid grid-cols-2 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 text-center text-xs tabular-nums sm:grid-cols-4">
            <div>
              <div className="text-slate-500">题目正确率</div>
              <div className="mt-1 text-base font-bold text-brand-700">{accPct}%</div>
            </div>
            <div>
              <div className="text-slate-500">答对题数</div>
              <div className="mt-1 text-base font-bold text-slate-900">
                {submission.correctCount} / {submission.totalQuestions}
              </div>
            </div>
            <div>
              <div className="text-slate-500">答题用时</div>
              <div className="mt-1 text-base font-bold text-slate-900">
                {Math.floor(submission.durationSeconds / 60)} 分 {submission.durationSeconds % 60} 秒
              </div>
            </div>
            <div>
              <div className="text-slate-500">异常行为记录</div>
              <div className="mt-1 text-base font-bold text-slate-900">
                {submission.tabSwitchCount} 次
              </div>
            </div>
          </div>

          {(submission.riskFlags?.length ?? 0) > 0 && (
            <div className="mt-3 flex flex-wrap items-center gap-1.5 text-xs">
              <span className="font-semibold text-rose-700">风控审计标记：</span>
              {submission.riskFlags!.map((flag) => (
                <Badge key={flag} tone="danger">
                  {RISK_FLAG_LABELS[flag] || flag}
                </Badge>
              ))}
            </div>
          )}
        </Card>

        {(() => {
          const kpMap = new Map<string, { total: number; correct: number }>();
          const typeMap = new Map<QuestionType, { total: number; correct: number }>();
          for (const q of questions) {
            const ok = Boolean(submission.gradingDetail[q.questionId]?.isCorrect);
            const kps =
              Array.isArray(q.tags) && q.tags.length > 0
                ? q.tags.map((t) => String(t).trim()).filter(Boolean)
                : [q.chapterTitle?.trim() || '综合知识点'];
            for (const kp of kps) {
              const prev = kpMap.get(kp) || { total: 0, correct: 0 };
              prev.total += 1;
              if (ok) prev.correct += 1;
              kpMap.set(kp, prev);
            }
            const tPrev = typeMap.get(q.type) || { total: 0, correct: 0 };
            tPrev.total += 1;
            if (ok) tPrev.correct += 1;
            typeMap.set(q.type, tPrev);
          }

          const kpList = Array.from(kpMap.entries())
            .map(([point, v]) => ({
              point,
              total: v.total,
              correct: v.correct,
              wrong: v.total - v.correct,
              rate: Math.round((v.correct / Math.max(1, v.total)) * 100),
            }))
            .sort((a, b) => a.rate - b.rate || b.wrong - a.wrong);

          const typeList = (['single', 'multiple', 'boolean', 'fill', 'short'] as QuestionType[])
            .filter((t) => typeMap.has(t))
            .map((t) => {
              const v = typeMap.get(t)!;
              return {
                type: t,
                label: QUESTION_TYPE_LABELS[t] || t,
                total: v.total,
                correct: v.correct,
                rate: Math.round((v.correct / Math.max(1, v.total)) * 100),
              };
            });

          const wrongTotalCount = questions.filter(
            (q) => !submission.gradingDetail[q.questionId]?.isCorrect
          ).length;

          const filteredQuestions = questions
            .map((q, origIdx) => ({ q, origIdx }))
            .filter(({ q }) => {
              if (onlyWrongReport && submission.gradingDetail[q.questionId]?.isCorrect) return false;
              if (selectedKpFilter) {
                const kps =
                  Array.isArray(q.tags) && q.tags.length > 0
                    ? q.tags.map((t) => String(t).trim()).filter(Boolean)
                    : [q.chapterTitle?.trim() || '综合知识点'];
                if (!kps.includes(selectedKpFilter)) return false;
              }
              return true;
            });

          return (
            <>
              {kpList.length > 0 && (
                <Card>
                  <CardHeader
                    title="本次考试知识点与题型薄弱分析"
                    subtitle="点击任意知识点可快速筛选对应考题（薄弱点优先排前）"
                    icon={<BarChart3 className="h-4 w-4 text-brand-600" />}
                    action={
                      selectedKpFilter ? (
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => setSelectedKpFilter('')}
                        >
                          清除筛选：{selectedKpFilter}
                        </Button>
                      ) : null
                    }
                  />
                  <div className="mb-4 flex flex-wrap gap-2">
                    {typeList.map((tl) => (
                      <Badge
                        key={tl.type}
                        tone={tl.rate < 60 ? 'danger' : tl.rate < 85 ? 'warning' : 'success'}
                      >
                        {tl.label}：{tl.correct}/{tl.total} ({tl.rate}%)
                      </Badge>
                    ))}
                  </div>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    {kpList.map((kp) => {
                      const active = selectedKpFilter === kp.point;
                      return (
                        <button
                          key={kp.point}
                          type="button"
                          onClick={() =>
                            setSelectedKpFilter(active ? '' : kp.point)
                          }
                          className={`rounded-xl border p-3 text-left transition ${
                            active
                              ? 'border-brand-600 bg-brand-50 ring-2 ring-brand-600/15'
                              : 'border-slate-200 bg-slate-50/70 hover:border-brand-300'
                          }`}
                        >
                          <div className="mb-1.5 flex items-center justify-between gap-2 text-xs">
                            <span className="truncate font-bold text-slate-800">{kp.point}</span>
                            <div className="flex shrink-0 items-center gap-1.5 tabular-nums">
                              {kp.rate < 60 && <Badge tone="danger">薄弱</Badge>}
                              <span className="font-bold text-slate-700">
                                {kp.correct}/{kp.total} ({kp.rate}%)
                              </span>
                            </div>
                          </div>
                          <div className="h-1.5 overflow-hidden rounded-full bg-slate-200">
                            <div
                              className={`h-full rounded-full ${
                                kp.rate < 60
                                  ? 'bg-rose-500'
                                  : kp.rate < 85
                                    ? 'bg-amber-500'
                                    : 'bg-emerald-500'
                              }`}
                              style={{ width: `${kp.rate}%` }}
                            />
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </Card>
              )}

              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-sm font-bold text-slate-900 sm:text-base">
                    逐题得分与错题复盘（显示 {filteredQuestions.length} / {questions.length} 题）
                  </h2>
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    <button
                      type="button"
                      onClick={() => setOnlyWrongReport(false)}
                      className={`rounded-lg border px-3 py-1 font-semibold transition ${
                        !onlyWrongReport
                          ? 'border-brand-600 bg-brand-600 text-white'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      全部 ({questions.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setOnlyWrongReport(true)}
                      className={`rounded-lg border px-3 py-1 font-semibold transition ${
                        onlyWrongReport
                          ? 'border-rose-600 bg-rose-600 text-white'
                          : 'border-slate-200 bg-white text-rose-600 hover:bg-rose-50'
                      }`}
                    >
                      一键只看错题 ({wrongTotalCount})
                    </button>
                  </div>
                </div>
                {filteredQuestions.map(({ q, origIdx: idx }) => {
                  const detail = submission.gradingDetail[q.questionId];
                  const isOk = detail?.isCorrect;
                  const earned = detail?.earnedScore ?? 0;
                  const isPartial = !isOk && earned > 0;
                  const subtypeLabel =
                    (detail?.subtype && QUESTION_SUBTYPE_LABELS[detail.subtype]) ||
                    getQuestionDisplayTypeLabel(q);
                  const userAnsText = detail?.userAnswer || '';
                  const stdAnsText = detail?.correctAnswer || q.answer || '';
                  const userNeedsRich =
                    userAnsText.includes('\n') ||
                    userAnsText.includes('```') ||
                    userAnsText.includes('![') ||
                    detail?.subtype === 'program';
                  const stdNeedsRich =
                    stdAnsText.includes('\n') ||
                    stdAnsText.includes('```') ||
                    stdAnsText.includes('![') ||
                    detail?.subtype === 'program';
                  return (
                    <Card
                      key={q.questionId}
                      className={
                        isOk
                          ? 'border-emerald-200'
                          : isPartial
                            ? 'border-amber-200'
                            : 'border-rose-200'
                      }
                    >
                <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-bold text-slate-600 tabular-nums">#{idx + 1}</span>
                    <Badge tone="brand">{subtypeLabel}</Badge>
                    <span className="text-xs font-medium text-slate-600 tabular-nums">
                      得分 {earned} / {q.score}
                    </span>
                  </div>
                  {isOk ? (
                    <Badge tone="success">
                      <CheckCircle2 className="h-3.5 w-3.5" /> 正确
                    </Badge>
                  ) : isPartial ? (
                    <Badge tone="warning">
                      <AlertTriangle className="h-3.5 w-3.5" /> 部分正确
                    </Badge>
                  ) : (
                    <Badge tone="danger">
                      <XCircle className="h-3.5 w-3.5" /> 错误
                    </Badge>
                  )}
                </div>

                <RichCodeText
                  text={q.stem}
                  className="text-sm font-medium leading-relaxed text-slate-900"
                />

                {q.options && q.options.length > 0 && (
                  <div className="mt-2.5 grid grid-cols-1 gap-1.5 text-xs sm:grid-cols-2">
                    {q.options.map((opt) => (
                      <div
                        key={opt.key}
                        className={`rounded-lg border px-3 py-1.5 ${
                          (detail?.correctAnswer || q.answer || '').includes(opt.key)
                            ? 'border-emerald-200 bg-emerald-50 font-semibold text-emerald-800'
                            : (detail?.userAnswer || '').includes(opt.key) && !isOk
                              ? 'border-rose-200 bg-rose-50 text-rose-700'
                              : 'border-slate-200 bg-slate-50 text-slate-700'
                        }`}
                      >
                        {opt.key}. <RichCodeText text={opt.content} inline />
                      </div>
                    ))}
                  </div>
                )}

                <div className="mt-3 space-y-2 border-t border-slate-100 pt-2.5 text-xs">
                  {detail?.ojResult && (
                    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 font-mono text-[11px] text-slate-700">
                      <Badge
                        tone={
                          detail.ojResult.verdict === 'AC'
                            ? 'success'
                            : detail.ojResult.verdict === 'PC'
                              ? 'warning'
                              : 'danger'
                        }
                      >
                        OJ 评测：{detail.ojResult.verdict}
                      </Badge>
                      <span>
                        通过 {detail.ojResult.passCount}/{detail.ojResult.totalCount} 测试点
                      </span>
                      <span className="text-slate-400">·</span>
                      <span>{detail.ojResult.timeMs}ms</span>
                    </div>
                  )}

                  {detail?.blankResults && detail.blankResults.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {detail.blankResults.map((b) => (
                        <div
                          key={b.index}
                          className={`inline-flex max-w-full flex-wrap items-center gap-1 rounded-md border px-2 py-1 text-[11px] ${
                            b.isCorrect
                              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                              : 'border-rose-200 bg-rose-50 text-rose-800'
                          }`}
                        >
                          <span className="font-bold">第 {b.index} 空</span>
                          <span className="font-mono break-all">
                            {b.userValue || '未填'}
                          </span>
                          {!b.isCorrect && (
                            <span className="text-slate-500">
                              → 参考：
                              <code className="font-mono font-semibold text-emerald-700">
                                {formatSlotPrimaryAnswer(b.standardValue)}
                              </code>
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  {userNeedsRich || stdNeedsRich ? (
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-2.5">
                        <div className="mb-1 font-semibold text-slate-600">你的答案：</div>
                        {userAnsText ? (
                          <RichCodeText text={userAnsText} />
                        ) : (
                          <span className="text-rose-600 font-semibold">未作答</span>
                        )}
                      </div>
                      <div className="rounded-lg border border-emerald-200 bg-emerald-50/40 p-2.5">
                        <div className="mb-1 font-semibold text-emerald-700">标准答案：</div>
                        <RichCodeText text={stdAnsText || '无'} />
                      </div>
                    </div>
                  ) : (
                    <div>
                      你的答案：
                      <span
                        className={`font-bold ${
                          isOk ? 'text-emerald-700' : isPartial ? 'text-amber-700' : 'text-rose-600'
                        }`}
                      >
                        {userAnsText || '未作答'}
                      </span>
                      <span className="mx-2 text-slate-300">|</span>
                      标准答案：
                      <span className="font-bold text-emerald-700">{stdAnsText}</span>
                    </div>
                  )}

                  {detail?.comment && (
                    <div className="rounded-md bg-amber-50/70 px-2.5 py-1 text-[11px] font-medium text-amber-800">
                      判分说明：{detail.comment}
                    </div>
                  )}
                  {(detail?.explanation || q.explanation) && (
                    <div className="text-slate-600">
                      解析：
                      <RichCodeText text={detail?.explanation || q.explanation || ''} inline />
                    </div>
                  )}

                  <div className="pt-1.5">
                    <Button
                      size="sm"
                      variant="secondary"
                      loading={aiLoadingId === q.questionId}
                      disabled={aiLoadingId === q.questionId}
                      onClick={() =>
                        void handleAiExplain(
                          q,
                          detail?.userAnswer,
                          detail?.correctAnswer,
                          detail?.explanation
                        )
                      }
                    >
                      <Sparkles className="h-3.5 w-3.5 text-amber-500" />
                      {aiLoadingId === q.questionId
                        ? `AI 正在生成解析… (${(aiElapsedMs / 1000).toFixed(1)}s)`
                        : aiExplainMap[q.questionId]
                          ? '重新 AI 一键解析'
                          : 'AI 一键解析'}
                    </Button>
                  </div>

                  {aiErrorMap[q.questionId] && (
                    <div className="mt-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
                      {aiErrorMap[q.questionId]}
                    </div>
                  )}

                  {aiExplainMap[q.questionId] && (
                    <div className="ksb-ai-explain-card mt-2 space-y-2 rounded-xl border border-indigo-200 bg-indigo-50/70 p-3.5 text-xs leading-relaxed text-slate-700 dark:border-indigo-500/30 dark:bg-indigo-950/35 dark:text-slate-200">
                      <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-indigo-200/70 pb-2 font-bold text-indigo-700 dark:border-indigo-500/20 dark:text-indigo-300">
                        <span className="inline-flex items-center gap-1.5">
                          <Sparkles className="h-3.5 w-3.5" />
                          <span>AI 深度解析</span>
                        </span>
                        {(aiExplainMap[q.questionId].totalTokens ||
                          aiExplainMap[q.questionId].latencyMs) && (
                          <span className="rounded-full bg-white/90 px-2 py-0.5 text-[10px] font-semibold text-indigo-700 dark:bg-slate-800 dark:text-indigo-300 tabular-nums">
                            {aiExplainMap[q.questionId].latencyMs
                              ? `${(aiExplainMap[q.questionId].latencyMs! / 1000).toFixed(1)}s`
                              : ''}
                            {aiExplainMap[q.questionId].totalTokens
                              ? ` · ${aiExplainMap[q.questionId].totalTokens} tok`
                              : ''}
                          </span>
                        )}
                      </div>
                      {aiExplainMap[q.questionId].keyPoint && (
                        <div className="rounded-md bg-white/75 px-2.5 py-1.5 dark:bg-slate-900/50">
                          <span className="font-semibold text-slate-900 dark:text-slate-100">核心考点：</span>
                          <span>{aiExplainMap[q.questionId].keyPoint}</span>
                        </div>
                      )}
                      {aiExplainMap[q.questionId].analysis && (
                        <AiMarkdownContent content={aiExplainMap[q.questionId].analysis} compact />
                      )}
                      {aiExplainMap[q.questionId].mnemonic && (
                        <div className="rounded-lg bg-white/85 px-2.5 py-1.5 text-indigo-800 dark:bg-slate-900/70 dark:text-indigo-200">
                          <span className="font-semibold">记忆口诀：</span>
                          <span>{aiExplainMap[q.questionId].mnemonic}</span>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </Card>
            );
          })}
              </div>
            </>
          );
        })()}
      </div>
    );
  }

  if (analytics) {
    const activeList = analytics.activeSessions || [];

    return (
      <div className="space-y-6">
        <PageHeader
          backTo="/exams"
          backLabel="返回考试中心"
          title={
            <span className="flex flex-wrap items-center gap-2">
              <BarChart3 className="h-5 w-5 text-brand-600" />
              <span>{analytics.exam.title} · 考情统计与实时监考</span>
              <Badge tone={analytics.exam.status === 'active' ? 'success' : 'danger'}>
                {analytics.exam.status === 'active' ? '进行中' : '已终结/关闭'}
              </Badge>
            </span>
          }
          description={`分享码：${analytics.exam.shareCode}${
            analytics.exam.endedAt
              ? ` · 终结时间：${new Date(analytics.exam.endedAt).toLocaleString()}`
              : ''
          }`}
          actions={
            <div className="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                icon={<RefreshCw className="h-3.5 w-3.5" />}
                onClick={() => void loadData(false)}
              >
                刷新
              </Button>
              {analytics.exam.status === 'active' && (
                <Button
                  variant="danger"
                  loading={terminating}
                  icon={<OctagonX className="h-3.5 w-3.5" />}
                  onClick={() => void handleTerminateExam()}
                >
                  主动终结考试并收卷
                </Button>
              )}
              <Button
                variant="secondary"
                icon={<Download className="h-3.5 w-3.5 text-emerald-600" />}
                onClick={exportAnalyticsCsv}
              >
                导出成绩 CSV
              </Button>
            </div>
          }
        />

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <StatCard label="已交卷人数" value={analytics.summary.submissionCount} />
          <StatCard
            label="当前在考"
            value={analytics.summary.inProgressCount ?? activeList.length}
            valueClassName="text-amber-600"
          />
          <StatCard
            label="平均分"
            value={analytics.summary.avgScore}
            valueClassName="text-brand-600"
          />
          <StatCard
            label="平均正确率"
            value={`${analytics.summary.avgAccuracy ?? 0}%`}
            valueClassName="text-emerald-600"
          />
          <StatCard
            label="及格率"
            value={`${analytics.summary.passRate}%`}
            valueClassName="text-indigo-600"
          />
          <StatCard
            label="最高分"
            value={analytics.summary.maxScore}
            valueClassName="text-slate-800"
          />
        </div>

        {activeList.length > 0 && (
          <Card>
            <CardHeader
              icon={<Users className="h-4 w-4 text-amber-600" />}
              title={`正在考试中 (${activeList.length} 人)`}
            />
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="py-2 pr-3 font-semibold">考生</th>
                    <th className="py-2 pr-3 font-semibold">答题进度</th>
                    <th className="py-2 pr-3 font-semibold">环境与风险标记</th>
                    <th className="py-2 pr-3 font-semibold">异常次数</th>
                    <th className="py-2 font-semibold">最近心跳</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 tabular-nums">
                  {activeList.map((sess) => (
                    <tr key={sess.id}>
                      <td className="py-2.5 pr-3 font-semibold text-slate-900">
                        {sess.participantName}
                        {sess.participantIdentifier ? (
                          <span className="ml-1 text-slate-400">({sess.participantIdentifier})</span>
                        ) : null}
                      </td>
                      <td className="py-2.5 pr-3 text-slate-700">已答 {sess.answeredCount} 题</td>
                      <td className="py-2.5 pr-3">
                        {sess.riskFlags.length === 0 ? (
                          <Badge tone="success">环境正常</Badge>
                        ) : (
                          <div className="flex flex-wrap gap-1">
                            {sess.riskFlags.map((f) => (
                              <Badge key={f} tone="danger">
                                {RISK_FLAG_LABELS[f] || f}
                              </Badge>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 pr-3 font-semibold text-rose-600">
                        {sess.tabSwitchCount} 次
                      </td>
                      <td className="py-2.5 text-slate-500">
                        {new Date(sess.lastHeartbeatAt).toLocaleTimeString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        )}

        <Card>
          <CardHeader title="成绩排行榜、正确率与防作弊审计" />
          {analytics.submissions.length === 0 ? (
            <p className="py-8 text-center text-xs text-slate-500">暂无考生交卷</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="py-2.5 pr-3 font-semibold">名次</th>
                    <th className="py-2.5 pr-3 font-semibold">姓名</th>
                    <th className="py-2.5 pr-3 font-semibold">工号/学号</th>
                    <th className="py-2.5 pr-3 font-semibold">总分</th>
                    <th className="py-2.5 pr-3 font-semibold">正确率</th>
                    <th className="py-2.5 pr-3 font-semibold">状态</th>
                    <th className="py-2.5 pr-3 font-semibold">用时</th>
                    <th className="py-2.5 pr-3 font-semibold">风控异常</th>
                    <th className="py-2.5 font-semibold">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 tabular-nums">
                  {analytics.submissions.map((s, idx) => {
                    const acc =
                      s.accuracy ??
                      (s.totalQuestions > 0
                        ? Math.round((s.correctCount / s.totalQuestions) * 100)
                        : 0);
                    const hasRisk = (s.riskFlags?.length ?? 0) > 0 || s.tabSwitchCount > 0;
                    return (
                      <React.Fragment key={s.id}>
                        <tr className="hover:bg-slate-50">
                          <td className="py-3 pr-3 font-bold text-slate-700">#{idx + 1}</td>
                          <td className="py-3 pr-3 font-semibold text-slate-900">
                            {s.participantName}
                            {s.terminatedByCreator && (
                              <Badge tone="neutral" className="ml-1.5 text-[10px]">
                                统一收卷
                              </Badge>
                            )}
                          </td>
                          <td className="py-3 pr-3 text-slate-600">
                            {s.participantIdentifier || '-'}
                          </td>
                          <td className="py-3 pr-3 font-bold text-brand-700">{s.score}</td>
                          <td className="py-3 pr-3 font-semibold text-emerald-700">{acc}%</td>
                          <td className="py-3 pr-3">
                            <Badge tone={s.isPassed ? 'success' : 'danger'}>
                              {s.isPassed ? '及格' : '未及格'}
                            </Badge>
                          </td>
                          <td className="py-3 pr-3 text-slate-700">{s.durationSeconds}s</td>
                          <td className="py-3 pr-3">
                            {hasRisk ? (
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedRiskSubId(expandedRiskSubId === s.id ? null : s.id)
                                }
                                className="inline-flex items-center gap-1 font-semibold text-rose-600 hover:underline"
                              >
                                <AlertTriangle className="h-3 w-3" /> {s.tabSwitchCount} 次
                                {(s.riskFlags?.length ?? 0) > 0 &&
                                  ` (${s.riskFlags!.map((f) => RISK_FLAG_LABELS[f] || f).slice(0, 2).join('·')})`}
                              </button>
                            ) : (
                              <span className="text-emerald-700">正常</span>
                            )}
                          </td>
                          <td className="space-x-3 py-3">
                            <Link
                              to={`/exam/report/${s.id}`}
                              className="font-semibold text-brand-600 hover:underline"
                            >
                              看卷
                            </Link>
                            <button
                              type="button"
                              onClick={() => {
                                if (editingSubId === s.id) {
                                  setEditingSubId(null);
                                } else {
                                  const init: Record<string, number> = {};
                                  Object.entries(s.gradingDetail).forEach(([k, v]) => {
                                    init[k] = v.earnedScore;
                                  });
                                  setGradeInputs(init);
                                  setEditingSubId(s.id);
                                }
                              }}
                              className="font-semibold text-indigo-600 hover:underline"
                            >
                              调分
                            </button>
                          </td>
                        </tr>

                        {expandedRiskSubId === s.id && (
                          <tr>
                            <td colSpan={9} className="bg-rose-50/60 p-3">
                              <div className="space-y-1.5 text-xs">
                                <div className="flex items-center gap-1.5 font-bold text-rose-800">
                                  <ShieldAlert className="h-3.5 w-3.5" />
                                  设备环境与违规事件时间轴
                                </div>
                                {s.deviceInfo?.deviceLabel && (
                                  <div className="text-slate-600">
                                    设备：{s.deviceInfo.platform || ''} · {s.deviceInfo.deviceLabel}
                                  </div>
                                )}
                                {(s.cheatEvents || []).length === 0 ? (
                                  <div className="text-slate-500">仅记录到 {s.tabSwitchCount} 次切屏/失焦</div>
                                ) : (
                                  <div className="max-h-36 space-y-1 overflow-y-auto">
                                    {(s.cheatEvents || []).map((ev, eIdx) => (
                                      <div key={eIdx} className="text-rose-700">
                                        [{new Date(ev.timestamp).toLocaleTimeString()}] {ev.detail}
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </div>
                            </td>
                          </tr>
                        )}

                        {editingSubId === s.id && (
                          <tr>
                            <td colSpan={9} className="bg-slate-50 p-3">
                              <div className="space-y-2">
                                <div className="text-xs font-bold text-slate-800">
                                  人工调分（修改指定题目得分）：
                                </div>
                                {Object.entries(s.gradingDetail).map(([qid, det], qIdx) => (
                                  <div key={qid} className="flex flex-wrap items-center gap-2 text-xs">
                                    <span className="w-16 font-semibold text-slate-700">题 {qIdx + 1}</span>
                                    <span className="max-w-md truncate text-slate-600">
                                      答：{det.userAnswer || '空'}
                                    </span>
                                    <input
                                      type="number"
                                      min={0}
                                      max={det.maxScore}
                                      step={0.5}
                                      value={gradeInputs[qid] ?? det.earnedScore}
                                      onChange={(e) =>
                                        setGradeInputs((p) => ({
                                          ...p,
                                          [qid]: Number(e.target.value),
                                        }))
                                      }
                                      className={`${INPUT_CLS} h-8 w-20 text-xs`}
                                    />
                                    <span className="text-slate-500">/ {det.maxScore}</span>
                                    <Button
                                      size="sm"
                                      variant="ai"
                                      onClick={() => void handleManualGrade(s.id, qid)}
                                    >
                                      更新分数
                                    </Button>
                                  </div>
                                ))}
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader
              title="考试知识点薄弱与题型分析"
              subtitle="按考点标签与章节汇总全场掌握度（＜60% 标记为薄弱考点）"
              icon={<BarChart3 className="h-4 w-4 text-brand-600" />}
            />
            {(analytics.typeMastery?.length ?? 0) > 0 && (
              <div className="mb-4 flex flex-wrap gap-2">
                {analytics.typeMastery!.map((tm) => (
                  <Badge
                    key={tm.type}
                    tone={tm.masteryRate < 60 ? 'danger' : tm.masteryRate < 85 ? 'warning' : 'success'}
                  >
                    {QUESTION_TYPE_LABELS[tm.type] || tm.type} ({tm.questionCount}题) · {tm.masteryRate}%
                  </Badge>
                ))}
              </div>
            )}
            <div className="space-y-3">
              {(analytics.knowledgeMastery && analytics.knowledgeMastery.length > 0
                ? analytics.knowledgeMastery
                : analytics.chapterMastery.map((c) => ({
                    point: c.chapter,
                    questionCount: 0,
                    correctTimes: 0,
                    wrongTimes: 0,
                    masteryRate: c.masteryRate,
                    isWeak: c.masteryRate < 60,
                  }))
              ).map((kp) => (
                <div key={kp.point}>
                  <div className="mb-1 flex items-center justify-between gap-2 text-xs tabular-nums">
                    <span className="truncate font-semibold text-slate-700">{kp.point}</span>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {kp.isWeak && <Badge tone="danger">薄弱</Badge>}
                      {kp.wrongTimes > 0 && (
                        <span className="text-[11px] text-rose-600">错 {kp.wrongTimes} 人次</span>
                      )}
                      <span className="font-bold text-brand-700">{kp.masteryRate}%</span>
                    </div>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-slate-200">
                    <div
                      className={`h-full rounded-full ${
                        kp.masteryRate < 60
                          ? 'bg-rose-500'
                          : kp.masteryRate < 85
                            ? 'bg-amber-500'
                            : 'bg-brand-600'
                      }`}
                      style={{ width: `${kp.masteryRate}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </Card>

          <Card>
            <CardHeader
              title="单题正确率与高频错题"
              action={
                <div className="flex flex-wrap gap-1.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setOnlyWrongAnalytics(false)}
                    className={`rounded-lg border px-2.5 py-1 font-semibold transition ${
                      !onlyWrongAnalytics
                        ? 'border-brand-600 bg-brand-600 text-white'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    全部 ({analytics.questionStats.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setOnlyWrongAnalytics(true)}
                    className={`rounded-lg border px-2.5 py-1 font-semibold transition ${
                      onlyWrongAnalytics
                        ? 'border-rose-600 bg-rose-600 text-white'
                        : 'border-slate-200 bg-white text-rose-600 hover:bg-rose-50'
                    }`}
                  >
                    一键只看错题 ({analytics.questionStats.filter((q) => q.wrongTimes > 0).length})
                  </button>
                </div>
              }
            />
            <div className="max-h-[420px] space-y-2.5 overflow-y-auto pr-1">
              {(onlyWrongAnalytics
                ? analytics.questionStats.filter((q) => q.wrongTimes > 0)
                : analytics.questionStats
              ).map((qs) => (
                <div
                  key={qs.questionId}
                  className={`rounded-xl border p-3 text-xs ${
                    qs.wrongTimes > 0
                      ? 'border-rose-200 bg-rose-50/40'
                      : 'border-slate-200 bg-slate-50'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-bold text-slate-800">第 {qs.index} 题</span>
                      <Badge tone="neutral">
                        {QUESTION_TYPE_LABELS[qs.type as QuestionType] || qs.type}
                      </Badge>
                      {(qs.tags || []).slice(0, 2).map((tg) => (
                        <Badge key={tg} tone="ai">
                          {tg}
                        </Badge>
                      ))}
                    </div>
                    <div className="flex items-center gap-1.5 tabular-nums">
                      <Badge tone="success">
                        正确率 {qs.correctRate ?? 100 - qs.errorRate}%
                      </Badge>
                      <Badge tone="danger">
                        错 {qs.wrongTimes} 人次 ({qs.errorRate}%)
                      </Badge>
                    </div>
                  </div>
                  <p className="mt-1 line-clamp-2 text-slate-600">{qs.stem}</p>
                </div>
              ))}
              {onlyWrongAnalytics &&
                analytics.questionStats.filter((q) => q.wrongTimes > 0).length === 0 && (
                  <div className="py-8 text-center text-xs text-emerald-700">
                    本场考试暂无错题，全员正确率 100%！
                  </div>
                )}
            </div>
          </Card>
        </div>
      </div>
    );
  }

  return null;
};
