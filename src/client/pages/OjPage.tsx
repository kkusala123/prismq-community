import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  Code2,
  FileUp,
  History,
  LayoutGrid,
  ListChecks,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Sparkles,
  Sun,
  Terminal,
  XCircle,
} from 'lucide-react';
import type {
  OjEngineStatus,
  OjProblemSummary,
  OjSubmissionItem,
  QuestionBankSummary,
} from '../../shared/types.js';
import { apiFetch } from '../lib/api';
import { useTheme } from '../lib/theme';
import { OJ_VERDICT_META, OjWorkbench, type OjWorkbenchProblem } from '../components/OjWorkbench';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  INPUT_CLS,
  Modal,
  PageHeader,
  SELECT_CLS,
} from '../components/ui';

interface ProblemDetailPayload {
  problem: OjWorkbenchProblem & {
    bankId: string;
    bankTitle: string;
    chapterTitle: string;
  };
  submissions: OjSubmissionItem[];
}

export const OjPage: React.FC = () => {
  const { questionId } = useParams<{ questionId?: string }>();
  const navigate = useNavigate();
  const { isDark, toggleDark } = useTheme();

  const [tab, setTab] = useState<'problems' | 'submissions'>('problems');
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1100 : true
  );
  const [problems, setProblems] = useState<OjProblemSummary[]>([]);
  const [banks, setBanks] = useState<QuestionBankSummary[]>([]);
  const [submissions, setSubmissions] = useState<OjSubmissionItem[]>([]);
  const [engineStatus, setEngineStatus] = useState<OjEngineStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [seeding, setSeeding] = useState(false);

  const [bankFilter, setBankFilter] = useState('');
  const [subtypeFilter, setSubtypeFilter] = useState<'all' | 'program' | 'code_fill'>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'ac' | 'todo'>('all');
  const [keyword, setKeyword] = useState('');

  // HUSTOJ FPS (.xml) 导入弹窗状态
  const [showFpsModal, setShowFpsModal] = useState(false);
  const [fpsBankTitle, setFpsBankTitle] = useState('HUSTOJ FPS 编程题集');
  const [fpsXmlText, setFpsXmlText] = useState('');
  const [importingFps, setImportingFps] = useState(false);
  const [fpsError, setFpsError] = useState('');
  const fpsFileRef = useRef<HTMLInputElement | null>(null);

  const [detail, setDetail] = useState<ProblemDetailPayload | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  const loadList = async () => {
    setLoading(true);
    try {
      const [probRes, bankRes, subRes, statusRes] = await Promise.all([
        apiFetch<{ problems: OjProblemSummary[] }>('/api/oj/problems'),
        apiFetch<{ banks: QuestionBankSummary[] }>('/api/banks'),
        apiFetch<{ submissions: OjSubmissionItem[] }>('/api/oj/submissions?onlyMine=true'),
        apiFetch<OjEngineStatus>('/api/oj/engine-status').catch(() => null),
      ]);
      setProblems(probRes.problems || []);
      setBanks(bankRes.banks || []);
      setSubmissions(subRes.submissions || []);
      if (statusRes) setEngineStatus(statusRes);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadList();
  }, []);

  useEffect(() => {
    if (!questionId) {
      setDetail(null);
      return;
    }
    setLoadingDetail(true);
    void apiFetch<ProblemDetailPayload>(`/api/oj/problems/${encodeURIComponent(questionId)}`)
      .then((res) => setDetail(res))
      .catch(() => setDetail(null))
      .finally(() => setLoadingDetail(false));
  }, [questionId]);

  const handleSeedDemo = async () => {
    setSeeding(true);
    try {
      await apiFetch('/api/oj/seed-demo', { method: 'POST' });
      await loadList();
    } finally {
      setSeeding(false);
    }
  };

  const handleImportFps = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fpsXmlText.trim()) {
      setFpsError('请上传或粘贴 FPS XML 内容');
      return;
    }
    setImportingFps(true);
    setFpsError('');
    try {
      const res = await apiFetch<{ bankId: string; importedCount: number }>('/api/oj/import-fps', {
        method: 'POST',
        json: {
          xmlText: fpsXmlText,
          newBankTitle: fpsBankTitle.trim() || 'HUSTOJ FPS 导入题库',
        },
      });
      setShowFpsModal(false);
      setFpsXmlText('');
      await loadList();
      if (res.bankId) setBankFilter(res.bankId);
    } catch (err) {
      setFpsError(err instanceof Error ? err.message : '导入 FPS XML 失败');
    } finally {
      setImportingFps(false);
    }
  };

  const filteredProblems = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return problems.filter((p) => {
      if (bankFilter && p.bankId !== bankFilter) return false;
      if (subtypeFilter !== 'all' && p.subtype !== subtypeFilter) return false;
      if (statusFilter === 'ac' && p.bestVerdict !== 'AC') return false;
      if (statusFilter === 'todo' && p.bestVerdict === 'AC') return false;
      if (q && !p.title.toLowerCase().includes(q) && !p.stem.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [problems, bankFilter, subtypeFilter, statusFilter, keyword]);

  const contextProblems = useMemo(() => {
    if (!questionId) return problems;
    const targetBankId = detail?.problem.bankId || problems.find((p) => p.questionId === questionId)?.bankId;
    if (!targetBankId) return problems;
    const sameBank = problems.filter((p) => p.bankId === targetBankId);
    return sameBank.length > 0 ? sameBank : problems;
  }, [problems, questionId, detail?.problem.bankId]);

  const contextNumbered = useMemo(() => {
    let progSeq = 0;
    let fillSeq = 0;
    return contextProblems.map((p) => {
      const code = p.subtype === 'code_fill' ? `6-${++fillSeq}` : `7-${++progSeq}`;
      return { problem: p, code };
    });
  }, [contextProblems]);

  const programItems = useMemo(
    () => contextNumbered.filter((x) => x.problem.subtype === 'program'),
    [contextNumbered]
  );
  const codeFillItems = useMemo(
    () => contextNumbered.filter((x) => x.problem.subtype === 'code_fill'),
    [contextNumbered]
  );

  const currentIdx = useMemo(() => {
    if (!questionId) return -1;
    return contextProblems.findIndex((p) => p.questionId === questionId);
  }, [contextProblems, questionId]);

  if (questionId) {
    const prevProblem = currentIdx > 0 ? contextProblems[currentIdx - 1] : null;
    const nextProblem =
      currentIdx >= 0 && currentIdx < contextProblems.length - 1
        ? contextProblems[currentIdx + 1]
        : null;
    const activeCodePrefix =
      contextNumbered[currentIdx]?.code ||
      (detail?.problem.subtypeLabel?.includes('填空') ? '6-1' : '7-1');
    const attemptedCount = contextProblems.filter((p) => p.submissionCount > 0 || p.bestVerdict).length;
    const passedCount = contextProblems.filter((p) => p.bestVerdict === 'AC').length;
    const engineBanner = engineStatus
      ? engineStatus.mode === 'remote'
        ? engineStatus.remoteOnline
          ? `kaoshibao-oj (${engineStatus.latencyMs}ms)`
          : 'kaoshibao-oj 回退模式'
        : '本地沙箱'
      : 'kaoshibao-oj';

    const renderMatrixTile = (item: { problem: OjProblemSummary; code: string }, idx: number) => {
      const isCurrent = item.problem.questionId === questionId;
      const isAc = item.problem.bestVerdict === 'AC';
      const hasTried = item.problem.submissionCount > 0 && !isAc;
      return (
        <button
          key={item.problem.questionId}
          type="button"
          title={`${item.code} ${item.problem.title}`}
          onClick={() => navigate(`/oj/${item.problem.questionId}`)}
          className={`flex h-7 w-7 items-center justify-center rounded text-[11px] font-semibold transition ${
            isCurrent
              ? 'ring-2 ring-[#1677FF] ring-offset-1 dark:ring-sky-400 dark:ring-offset-[#0D1117]'
              : 'hover:ring-1 hover:ring-slate-300 dark:hover:ring-slate-600'
          } ${
            isAc
              ? 'bg-emerald-50 text-emerald-600 dark:bg-emerald-950/50 dark:text-emerald-400'
              : hasTried
                ? 'bg-rose-50 text-rose-500 dark:bg-rose-950/50 dark:text-rose-400'
                : 'bg-slate-50 text-slate-600 dark:bg-slate-800/70 dark:text-slate-300'
          }`}
        >
          {isAc ? <Check className="h-3.5 w-3.5" /> : hasTried ? <XCircle className="h-3.5 w-3.5" /> : idx + 1}
        </button>
      );
    };

    return (
      <div className="flex h-[100dvh] w-full flex-col overflow-hidden bg-white text-slate-800 dark:bg-[#0D1117] dark:text-slate-100">
        {/* 顶部题集极简栏（对齐 PTA 顶部导航） */}
        <header className="flex h-11 shrink-0 items-center justify-between border-b border-slate-200 bg-white px-3 dark:border-slate-800 dark:bg-[#161B22]">
          <div className="flex min-w-0 items-center gap-2.5">
            <Link
              to="/oj"
              className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-semibold text-slate-600 transition hover:bg-slate-100 hover:text-[#1677FF] dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <ArrowLeft className="h-4 w-4" />
              <span className="max-w-[260px] truncate text-sm font-bold text-slate-900 dark:text-white">
                {detail?.problem.bankTitle || '在线编程题集'}
              </span>
            </Link>
            {detail?.problem.chapterTitle && (
              <span className="hidden truncate text-xs text-slate-400 sm:inline">
                / {detail.problem.chapterTitle}
              </span>
            )}
          </div>

          <div className="flex items-center gap-3 text-xs">
            <span className="hidden items-center gap-1.5 font-medium text-emerald-600 sm:inline-flex dark:text-emerald-400">
              <span className="h-1.5 w-1.5 rounded-full bg-current" />
              <span>答题中 · {engineBanner}</span>
            </span>
            <span className="hidden text-slate-500 tabular-nums md:inline dark:text-slate-400">
              AC {passedCount} / {contextProblems.length}
            </span>
            <button
              type="button"
              onClick={toggleDark}
              title={isDark ? '切换亮色主题' : '切换暗色主题'}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-slate-200 text-slate-600 transition hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              {isDark ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            </button>
          </div>
        </header>

        {/* 主体区域：图标导轨 + 可折叠题目总览 + 右侧主答题区 */}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* 最左侧垂直图标导轨 */}
          <aside className="hidden w-12 shrink-0 flex-col items-center gap-3 border-r border-slate-200 bg-[#FAFBFC] py-3 md:flex dark:border-slate-800 dark:bg-[#11161F]">
            <button
              type="button"
              onClick={() => navigate('/oj')}
              title="概况 / 题单总览"
              className="flex flex-col items-center gap-0.5 rounded-md px-1.5 py-1.5 text-[10px] text-slate-500 transition hover:bg-slate-200/60 hover:text-[#1677FF] dark:text-slate-400 dark:hover:bg-slate-800"
            >
              <LayoutGrid className="h-4 w-4" />
              <span>概况</span>
            </button>
            <button
              type="button"
              onClick={() => setSidebarOpen((o) => !o)}
              title="展开/收起题目列表"
              className={`flex flex-col items-center gap-0.5 rounded-md px-1.5 py-1.5 text-[10px] transition ${
                sidebarOpen
                  ? 'bg-blue-50 font-semibold text-[#1677FF] dark:bg-sky-950/50 dark:text-sky-400'
                  : 'text-slate-500 hover:bg-slate-200/60 dark:text-slate-400 dark:hover:bg-slate-800'
              }`}
            >
              <ListChecks className="h-4 w-4" />
              <span>题目</span>
            </button>
            <button
              type="button"
              onClick={() => navigate('/oj')}
              title="全部提交列表"
              className="flex flex-col items-center gap-0.5 rounded-md px-1.5 py-1.5 text-[10px] text-slate-500 transition hover:bg-slate-200/60 hover:text-[#1677FF] dark:text-slate-400 dark:hover:bg-slate-800"
            >
              <History className="h-4 w-4" />
              <span>提交</span>
            </button>
          </aside>

          {/* 可折叠题目总览矩阵侧边栏 */}
          {sidebarOpen && (
            <aside className="flex w-52 shrink-0 flex-col border-r border-slate-200 bg-white dark:border-slate-800 dark:bg-[#0D1117]">
              <div className="flex h-10 shrink-0 items-center justify-between border-b border-slate-200 px-3 text-xs dark:border-slate-800">
                <span className="font-semibold text-slate-700 dark:text-slate-200">题目总览</span>
                <span className="text-[11px] text-slate-400 tabular-nums">
                  {attemptedCount} / {contextProblems.length}
                </span>
              </div>

              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3">
                {programItems.length > 0 && (
                  <div>
                    <div className="mb-2 flex items-center justify-between text-xs">
                      <span className="inline-flex items-center gap-1 font-semibold text-[#1677FF] dark:text-sky-400">
                        <Code2 className="h-3.5 w-3.5" /> 编程题
                      </span>
                      <span className="text-[11px] text-slate-400 tabular-nums">
                        {programItems.filter((x) => x.problem.bestVerdict === 'AC').length} / {programItems.length}
                      </span>
                    </div>
                    <div className="grid grid-cols-5 gap-1.5">
                      {programItems.map((item, idx) => renderMatrixTile(item, idx))}
                    </div>
                  </div>
                )}

                {codeFillItems.length > 0 && (
                  <div>
                    <div className="mb-2 flex items-center justify-between text-xs">
                      <span className="inline-flex items-center gap-1 font-semibold text-indigo-600 dark:text-indigo-400">
                        <Terminal className="h-3.5 w-3.5" /> 程序填空
                      </span>
                      <span className="text-[11px] text-slate-400 tabular-nums">
                        {codeFillItems.filter((x) => x.problem.bestVerdict === 'AC').length} / {codeFillItems.length}
                      </span>
                    </div>
                    <div className="grid grid-cols-5 gap-1.5">
                      {codeFillItems.map((item, idx) => renderMatrixTile(item, idx))}
                    </div>
                  </div>
                )}
              </div>

              <div className="shrink-0 border-t border-slate-200 px-3 py-2 text-[11px] text-slate-400 tabular-nums dark:border-slate-800">
                当前 1-{contextProblems.length} 项，共 {contextProblems.length} 项
              </div>
            </aside>
          )}

          {/* 右侧主答题区 */}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            {/* 二级题号与上/下一题导航条 */}
            <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-slate-200 bg-[#FAFBFC] px-3 dark:border-slate-800 dark:bg-[#161B22]">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSidebarOpen((o) => !o)}
                  title={sidebarOpen ? '收起题目总览' : '展开题目总览'}
                  className="rounded p-1 text-slate-500 transition hover:bg-slate-200/70 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800"
                >
                  {sidebarOpen ? (
                    <PanelLeftClose className="h-4 w-4" />
                  ) : (
                    <PanelLeftOpen className="h-4 w-4" />
                  )}
                </button>
                <Link
                  to="/oj"
                  className="inline-flex items-center gap-0.5 text-xs font-medium text-[#1677FF] hover:underline dark:text-sky-400"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  <span>{detail?.problem.subtypeLabel || '编程题'}</span>
                </Link>
              </div>

              <div className="min-w-0 truncate text-xs font-semibold text-[#1677FF] dark:text-sky-400">
                {detail ? `${activeCodePrefix} ${detail.problem.title}` : '加载题目中...'}
              </div>

              <div className="flex shrink-0 items-center gap-2 text-xs">
                <button
                  type="button"
                  disabled={!prevProblem}
                  onClick={() => prevProblem && navigate(`/oj/${prevProblem.questionId}`)}
                  className="inline-flex items-center gap-0.5 font-medium text-slate-600 transition hover:text-[#1677FF] disabled:cursor-not-allowed disabled:opacity-35 dark:text-slate-300"
                >
                  <ChevronLeft className="h-3.5 w-3.5" /> 上一题
                </button>
                <span className="text-slate-300 dark:text-slate-700">|</span>
                <button
                  type="button"
                  disabled={!nextProblem}
                  onClick={() => nextProblem && navigate(`/oj/${nextProblem.questionId}`)}
                  className="inline-flex items-center gap-0.5 font-medium text-[#1677FF] transition hover:underline disabled:cursor-not-allowed disabled:opacity-35 dark:text-sky-400"
                >
                  下一题 <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {/* 工作台主区 */}
            <div className="flex min-h-0 flex-1 overflow-hidden">
              {loadingDetail ? (
                <div className="flex flex-1 items-center justify-center text-sm text-slate-500">
                  正在加载 PTA / kaoshibao-oj 工作台...
                </div>
              ) : detail ? (
                <OjWorkbench
                  key={detail.problem.id}
                  problem={detail.problem}
                  initialSubmissions={detail.submissions}
                  mode="full"
                  problemCodePrefix={activeCodePrefix}
                  engineLabel={engineBanner}
                  onJudged={() => void loadList()}
                />
              ) : (
                <div className="flex flex-1 items-center justify-center p-6">
                  <EmptyState
                    icon={<Terminal className="h-8 w-8" />}
                    title="未找到该编程题"
                    action={<Button onClick={() => navigate('/oj')}>返回 OJ 题单</Button>}
                  />
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  const acCount = problems.filter((p) => p.bestVerdict === 'AC').length;

  return (
    <div className="space-y-5">
      <PageHeader
        title={
          <span className="inline-flex items-center gap-2">
            <Terminal className="h-5 w-5 text-[#1677FF]" />
            <span>在线编程评测 (Pintia + HUSTOJ)</span>
          </span>
        }
        description="融合 HUSTOJ (.in/.out · compare_zoj · Prepend/Template/Append · FPS 导入 · rlimit) 与 Pintia 左右分栏交互体验"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {engineStatus && (
              <Badge
                tone={
                  engineStatus.mode === 'remote'
                    ? engineStatus.remoteOnline
                      ? 'success'
                      : 'warning'
                    : 'brand'
                }
              >
                {engineStatus.mode === 'remote'
                  ? engineStatus.remoteOnline
                    ? `kaoshibao-oj 独立沙箱在线 · ${
                        Object.values(engineStatus.runtimes).filter((r) => r?.available).length
                      } 种语言 (${engineStatus.latencyMs}ms)`
                    : 'kaoshibao-oj 离线（已启用回退）'
                  : `本地沙箱 · ${
                      Object.values(engineStatus.runtimes).filter((r) => r?.available).length
                    } 种语言`}
              </Badge>
            )}
            <Button
              variant="secondary"
              icon={<FileUp className="h-3.5 w-3.5" />}
              onClick={() => setShowFpsModal(true)}
            >
              导入 HUSTOJ FPS (.xml)
            </Button>
            <Button
              variant="ai"
              loading={seeding}
              icon={!seeding ? <Sparkles className="h-3.5 w-3.5" /> : undefined}
              onClick={() => void handleSeedDemo()}
            >
              加载 Python OJ 实训题集
            </Button>
          </div>
        }
      />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-xl border border-slate-200 bg-slate-100 p-1 dark:border-slate-700 dark:bg-slate-800">
          <button
            type="button"
            onClick={() => setTab('problems')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-bold transition ${
              tab === 'problems'
                ? 'bg-white text-[#1677FF] shadow-sm dark:bg-slate-900 dark:text-sky-400'
                : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            <ListChecks className="h-3.5 w-3.5" /> 题目列表 ({problems.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('submissions')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-bold transition ${
              tab === 'submissions'
                ? 'bg-white text-[#1677FF] shadow-sm dark:bg-slate-900 dark:text-sky-400'
                : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            <History className="h-3.5 w-3.5" /> 提交列表 ({submissions.length})
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600 dark:text-slate-300 tabular-nums">
          <Badge tone="success">已通过 (AC) {acCount}</Badge>
          <Badge tone="neutral">总编程/程序填空 {problems.length} 题</Badge>
        </div>
      </div>

      {tab === 'problems' ? (
        <>
          <Card padding="sm" className="grid grid-cols-1 gap-2.5 sm:grid-cols-4">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
              <input
                type="text"
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                placeholder="搜索函数名、知识点或题干..."
                className={`${INPUT_CLS} pl-9`}
              />
            </div>
            <select
              value={bankFilter}
              onChange={(e) => setBankFilter(e.target.value)}
              className={SELECT_CLS}
            >
              <option value="">全部关联题库</option>
              {banks.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.title}
                </option>
              ))}
            </select>
            <select
              value={subtypeFilter}
              onChange={(e) => setSubtypeFilter(e.target.value as 'all' | 'program' | 'code_fill')}
              className={SELECT_CLS}
            >
              <option value="all">全部代码题型</option>
              <option value="program">程序设计题</option>
              <option value="code_fill">程序填空题</option>
            </select>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'all' | 'ac' | 'todo')}
              className={SELECT_CLS}
            >
              <option value="all">全部完成状态</option>
              <option value="ac">已通过 (AC)</option>
              <option value="todo">未通过 / 待刷</option>
            </select>
          </Card>

          {loading ? (
            <Card className="py-16 text-center text-sm text-slate-500">正在加载编程题库...</Card>
          ) : filteredProblems.length === 0 ? (
            <EmptyState
              icon={<Code2 className="h-9 w-9" />}
              title="当前暂无匹配的程序设计 / 代码填空题"
              description="可点击右上角加载内置 Python OJ 实训题集、导入 HUSTOJ FPS (.xml)，或在上传中心导入包含程序设计题的题库文档"
              action={
                <Button onClick={() => void handleSeedDemo()} loading={seeding}>
                  一键导入内置实训题集
                </Button>
              }
            />
          ) : (
            <Card padding="none" className="overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[#E5E9F0] bg-[#F7F9FC] text-[11px] font-bold text-slate-500 dark:border-slate-700 dark:bg-slate-800/70">
                    <tr>
                      <th className="px-4 py-3">状态</th>
                      <th className="px-4 py-3">编号</th>
                      <th className="px-4 py-3">题目标题与归属</th>
                      <th className="px-4 py-3">题型</th>
                      <th className="px-4 py-3">最佳得分</th>
                      <th className="px-4 py-3 text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {filteredProblems.map((p, idx) => (
                      <tr
                        key={p.questionId}
                        onClick={() => navigate(`/oj/${p.questionId}`)}
                        className="cursor-pointer transition hover:bg-slate-50/90 dark:hover:bg-slate-800/50"
                      >
                        <td className="px-4 py-3">
                          {p.bestVerdict ? (
                            <Badge tone={OJ_VERDICT_META[p.bestVerdict].badgeTone}>
                              {p.bestVerdict}
                            </Badge>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                        <td className="px-4 py-3 font-mono font-bold text-slate-600 tabular-nums dark:text-slate-300">
                          {p.subtype === 'program' ? `7-${idx + 1}` : `6-${idx + 1}`}
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-semibold text-slate-900 dark:text-white">
                            {p.title}
                          </div>
                          <div className="mt-0.5 text-[11px] text-slate-400">
                            {p.bankTitle}
                            {p.chapterTitle ? ` · ${p.chapterTitle}` : ''}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <Badge tone={p.subtype === 'program' ? 'brand' : 'ai'}>
                            {p.subtypeLabel}
                          </Badge>
                        </td>
                        <td className="px-4 py-3 font-mono font-bold tabular-nums">
                          {p.bestScore !== null ? `${p.bestScore} / 10` : '—'}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <Button
                            size="sm"
                            variant="primary"
                            onClick={(e) => {
                              e.stopPropagation();
                              navigate(`/oj/${p.questionId}`);
                            }}
                          >
                            进入答题
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </>
      ) : (
        <Card padding="none" className="overflow-hidden">
          {submissions.length === 0 ? (
            <div className="py-14 text-center text-xs text-slate-400">暂无 OJ 提交评测记录</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#E5E9F0] bg-[#F7F9FC] text-[11px] font-bold text-slate-500 dark:border-slate-700 dark:bg-slate-800/70">
                  <tr>
                    <th className="px-4 py-3">提交时间</th>
                    <th className="px-4 py-3">题目</th>
                    <th className="px-4 py-3">评测结果</th>
                    <th className="px-4 py-3">得分</th>
                    <th className="px-4 py-3">语言</th>
                    <th className="px-4 py-3">资源消耗</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {submissions.map((s) => (
                    <tr
                      key={s.id}
                      onClick={() => navigate(`/oj/${s.questionId}`)}
                      className="cursor-pointer transition hover:bg-slate-50/90 dark:hover:bg-slate-800/50"
                    >
                      <td className="px-4 py-3 text-slate-500 tabular-nums">
                        {new Date(s.createdAt).toLocaleString()}
                      </td>
                      <td className="px-4 py-3 font-semibold text-slate-800 dark:text-slate-100">
                        {s.questionTitle || s.questionId}
                      </td>
                      <td className="px-4 py-3">
                        <Badge tone={OJ_VERDICT_META[s.verdict].badgeTone}>
                          {OJ_VERDICT_META[s.verdict].label} ({s.verdict})
                        </Badge>
                      </td>
                      <td className="px-4 py-3 font-mono font-bold tabular-nums">
                        {s.score} / {s.maxScore}
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-500">{s.language}</td>
                      <td className="px-4 py-3 font-mono text-slate-500 tabular-nums">
                        {s.timeMs}ms / {s.memoryKb}KB
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {/* HUSTOJ FPS XML 导入弹窗 */}
      <Modal
        open={showFpsModal}
        onClose={() => setShowFpsModal(false)}
        title="导入 HUSTOJ Free Problem Set (FPS .xml)"
        size="lg"
      >
        <form onSubmit={handleImportFps} className="space-y-4 text-xs">
          <Alert tone="info">
            支持标准 HUSTOJ FPS XML（自动解析 &lt;title&gt;、&lt;time_limit&gt;、&lt;memory_limit&gt;、&lt;sample_input&gt;/&lt;sample_output&gt;、&lt;test_input&gt;/&lt;test_output&gt; 与 &lt;prepend&gt;/&lt;template&gt;/&lt;append&gt; 代码）。
          </Alert>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block font-semibold">导入后题库名称</label>
              <input
                type="text"
                value={fpsBankTitle}
                onChange={(e) => setFpsBankTitle(e.target.value)}
                className={INPUT_CLS}
              />
            </div>
            <div className="flex items-end">
              <input
                ref={fpsFileRef}
                type="file"
                accept=".xml"
                className="hidden"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  const txt = await file.text();
                  setFpsXmlText(txt);
                }}
              />
              <Button
                type="button"
                variant="secondary"
                icon={<FileUp className="h-3.5 w-3.5" />}
                onClick={() => fpsFileRef.current?.click()}
              >
                选择本地 .xml 文件
              </Button>
            </div>
          </div>
          <div>
            <label className="mb-1 block font-semibold">FPS XML 内容</label>
            <textarea
              rows={8}
              value={fpsXmlText}
              onChange={(e) => setFpsXmlText(e.target.value)}
              placeholder="<fps><item><title>...</title>...</item></fps>"
              className="w-full rounded-lg border border-slate-200 p-2.5 font-mono text-xs"
            />
          </div>
          {fpsError && <Alert tone="error">{fpsError}</Alert>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setShowFpsModal(false)}>
              取消
            </Button>
            <Button type="submit" loading={importingFps}>
              解析并导入 OJ 题库
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
};
