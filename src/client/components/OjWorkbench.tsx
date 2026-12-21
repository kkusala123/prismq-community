import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Code2,
  Copy,
  FileCode2,
  History,
  Moon,
  Play,
  Plus,
  RotateCcw,
  Send,
  Settings2,
  Sun,
  Terminal,
  Trash2,
  XCircle,
} from 'lucide-react';
import type {
  OjJudgeResponse,
  OjLanguage,
  OjProblemConfig,
  OjSubmissionItem,
  OjTestPair,
  OjVerdict,
} from '../../shared/types.js';
import { apiFetch } from '../lib/api';
import { useTheme } from '../lib/theme';
import { RichCodeText } from './RichCodeText';
import { Alert, Badge, Button, INPUT_CLS, Modal } from './ui';

export const OJ_VERDICT_META: Record<
  OjVerdict,
  { label: string; en: string; colorCls: string; badgeTone: 'success' | 'warning' | 'danger' | 'neutral' }
> = {
  AC: {
    label: '答案正确',
    en: 'Accepted',
    colorCls:
      'border-[#B7EB8F] bg-[#F6FFED] text-[#389E0D] dark:border-emerald-700/60 dark:bg-emerald-950/40 dark:text-emerald-300',
    badgeTone: 'success',
  },
  PE: {
    label: '格式错误',
    en: 'Presentation Error',
    colorCls:
      'border-[#D3ADF7] bg-[#F9F0FF] text-[#531DAB] dark:border-purple-700/60 dark:bg-purple-950/40 dark:text-purple-300',
    badgeTone: 'warning',
  },
  PC: {
    label: '部分正确',
    en: 'Partial Correct',
    colorCls:
      'border-[#FFE58F] bg-[#FFFBE6] text-[#D48806] dark:border-amber-700/60 dark:bg-amber-950/40 dark:text-amber-300',
    badgeTone: 'warning',
  },
  WA: {
    label: '答案错误',
    en: 'Wrong Answer',
    colorCls:
      'border-[#FFCCC7] bg-[#FFF2F0] text-[#CF1322] dark:border-rose-700/60 dark:bg-rose-950/40 dark:text-rose-300',
    badgeTone: 'danger',
  },
  CE: {
    label: '编译/语法错误',
    en: 'Compile Error',
    colorCls:
      'border-[#FFD591] bg-[#FFF7E6] text-[#D46B08] dark:border-orange-700/60 dark:bg-orange-950/40 dark:text-orange-300',
    badgeTone: 'warning',
  },
  RE: {
    label: '运行时错误',
    en: 'Runtime Error',
    colorCls:
      'border-[#FFCCC7] bg-[#FFF1F0] text-[#A8071A] dark:border-rose-700/60 dark:bg-rose-950/40 dark:text-rose-300',
    badgeTone: 'danger',
  },
  TLE: {
    label: '运行超时',
    en: 'Time Limit Exceeded',
    colorCls:
      'border-[#D9D9D9] bg-[#FAFAFA] text-[#595959] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300',
    badgeTone: 'neutral',
  },
  MLE: {
    label: '内存超限',
    en: 'Memory Limit Exceeded',
    colorCls:
      'border-[#FFBB96] bg-[#FFF2E8] text-[#AD2102] dark:border-red-800/60 dark:bg-red-950/40 dark:text-red-300',
    badgeTone: 'danger',
  },
  OLE: {
    label: '输出超限',
    en: 'Output Limit Exceeded',
    colorCls:
      'border-[#FFE58F] bg-[#FFFBE6] text-[#AD6800] dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-300',
    badgeTone: 'warning',
  },
};

const VALID_OJ_LANGUAGES: OjLanguage[] = ['python3', 'cpp', 'c', 'java', 'typescript', 'javascript'];
const LANG_PREF_KEY = 'ksb_oj_preferred_lang';

function readPreferredLanguage(): OjLanguage {
  try {
    const raw = localStorage.getItem(LANG_PREF_KEY) as OjLanguage | null;
    if (raw && VALID_OJ_LANGUAGES.includes(raw)) return raw;
  } catch {
    // ignore
  }
  return 'python3';
}

function compareSampleOutputClient(expectedRaw: string, actualRaw: string): 'AC' | 'PE' | 'WA' {
  const norm = (s: string) => {
    const lines = s.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n').map((l) => l.replace(/[ \t]+$/g, ''));
    while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
    return lines.join('\n');
  };
  const exp = norm(expectedRaw);
  const act = norm(actualRaw);
  if (exp === act) return 'AC';
  if (exp.replace(/\s+/g, '') === act.replace(/\s+/g, '') && exp.replace(/\s+/g, '').length > 0) {
    return 'PE';
  }
  return 'WA';
}

export interface OjWorkbenchProblem {
  id: string;
  title: string;
  stem: string;
  answer: string;
  explanation?: string;
  canEdit?: boolean;
  subtypeLabel?: string;
  difficulty?: number;
  tags?: string[];
  config?: OjProblemConfig | null;
  hasPrependAppend?: boolean;
  testCaseCount?: number;
  templates?: Partial<Record<OjLanguage, string>>;
}

interface OjWorkbenchProps {
  problem: OjWorkbenchProblem;
  initialCode?: string;
  initialSubmissions?: OjSubmissionItem[];
  mode?: 'full' | 'embedded' | 'exam';
  problemCodePrefix?: string;
  engineLabel?: string;
  onCodeChange?: (code: string) => void;
  onJudged?: (result: OjJudgeResponse, code: string) => void;
}

export const OjWorkbench: React.FC<OjWorkbenchProps> = ({
  problem,
  initialCode,
  initialSubmissions = [],
  mode = 'full',
  problemCodePrefix,
  engineLabel,
  onCodeChange,
  onJudged,
}) => {
  const { isDark } = useTheme();
  const [language, setLanguage] = useState<OjLanguage>(readPreferredLanguage);

  const getRequiredFunctionTemplate = (lang: OjLanguage): string => {
    if (!problem.hasPrependAppend) return '';
    const explicit = problem.config?.templateCode?.[lang]?.trim();
    return explicit ? `${explicit}\n` : '';
  };

  const resolveInitialCode = (lang: OjLanguage): string => {
    if (initialCode !== undefined && initialCode !== '') return initialCode;
    if (mode !== 'exam') {
      try {
        const saved = localStorage.getItem(`ksb_oj_draft_${problem.id}_${lang}`);
        if (saved !== null && saved.trim() !== '') return saved;
      } catch {
        // ignore
      }
    }
    return getRequiredFunctionTemplate(lang);
  };

  const [code, setCode] = useState<string>(() => resolveInitialCode(readPreferredLanguage()));

  const [leftTab, setLeftTab] = useState<'desc' | 'submissions' | 'reference'>('desc');
  const [mobilePane, setMobilePane] = useState<'desc' | 'editor'>('editor');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<'test' | 'judge'>('test');
  const [customStdin, setCustomStdin] = useState('');
  const [lastTestedStdin, setLastTestedStdin] = useState<string | null>(null);
  const [runningTest, setRunningTest] = useState(false);
  const [testOutput, setTestOutput] = useState<{
    ok: boolean;
    verdict: OjVerdict;
    stdout: string;
    stderr: string;
    timeMs: number;
  } | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [judgeResult, setJudgeResult] = useState<OjJudgeResponse | null>(null);
  const [judgeError, setJudgeError] = useState('');
  const [submissions, setSubmissions] = useState<OjSubmissionItem[]>(initialSubmissions);
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedSample, setCopiedSample] = useState(false);

  // PTA 编辑器外观与分栏尺寸状态
  const [editorDarkOverride, setEditorDarkOverride] = useState<boolean | null>(null);
  const editorDark = editorDarkOverride ?? isDark;
  const [editorFontSize, setEditorFontSize] = useState<13 | 14 | 15>(14);
  const [leftWidthPct, setLeftWidthPct] = useState<number>(45);
  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const draggingSplitRef = useRef(false);

  // HUSTOJ 测试点 / Prepend-Append 配置弹窗状态
  const [showConfigModal, setShowConfigModal] = useState(false);
  const [cfgTimeMs, setCfgTimeMs] = useState(problem.config?.timeLimitMs ?? 2000);
  const [cfgMemMb, setCfgMemMb] = useState(problem.config?.memoryLimitMb ?? 128);
  const [cfgJudgeMode, setCfgJudgeMode] = useState<'oi' | 'acm'>(problem.config?.judgeMode ?? 'oi');
  const [cfgSampleIn, setCfgSampleIn] = useState(problem.config?.sampleInput ?? '');
  const [cfgSampleOut, setCfgSampleOut] = useState(problem.config?.sampleOutput ?? '');
  const [cfgDriverLang, setCfgDriverLang] = useState<OjLanguage>('python3');
  const [cfgPrependMap, setCfgPrependMap] = useState<Partial<Record<OjLanguage, string>>>(
    problem.config?.prependCode ?? {}
  );
  const [cfgAppendMap, setCfgAppendMap] = useState<Partial<Record<OjLanguage, string>>>(
    problem.config?.appendCode ?? {}
  );
  const [cfgCases, setCfgCases] = useState<OjTestPair[]>(problem.config?.testCases ?? []);
  const [savingCfg, setSavingCfg] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const gutterRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setSubmissions(initialSubmissions);
  }, [initialSubmissions]);

  useEffect(() => {
    setCustomStdin('');
    setLastTestedStdin(null);
    setTestOutput(null);
    setJudgeResult(null);
    setJudgeError('');
    setDrawerOpen(false);
    setLeftTab('desc');
    if (problem.config) {
      setCfgTimeMs(problem.config.timeLimitMs);
      setCfgMemMb(problem.config.memoryLimitMb);
      setCfgJudgeMode(problem.config.judgeMode);
      setCfgSampleIn(problem.config.sampleInput);
      setCfgSampleOut(problem.config.sampleOutput);
      setCfgPrependMap(problem.config.prependCode ?? {});
      setCfgAppendMap(problem.config.appendCode ?? {});
      setCfgCases(problem.config.testCases ?? []);
    } else {
      setCfgTimeMs(2000);
      setCfgMemMb(128);
      setCfgJudgeMode('oi');
      setCfgSampleIn('');
      setCfgSampleOut('');
      setCfgPrependMap({});
      setCfgAppendMap({});
      setCfgCases([]);
    }
    setCode(resolveInitialCode(language));
  }, [problem.id]);

  useEffect(() => {
    if (initialCode !== undefined && initialCode !== code && mode === 'exam') {
      setCode(initialCode);
    }
  }, [problem.id]);

  useEffect(() => {
    if (mode !== 'exam') {
      try {
        const key = `ksb_oj_draft_${problem.id}_${language}`;
        if (code.trim()) {
          localStorage.setItem(key, code);
        } else {
          localStorage.removeItem(key);
        }
      } catch {
        // ignore
      }
    }
    onCodeChange?.(code);
  }, [code, problem.id, language]);

  useEffect(() => {
    const onMove = (ev: MouseEvent) => {
      if (!draggingSplitRef.current || !splitContainerRef.current) return;
      const rect = splitContainerRef.current.getBoundingClientRect();
      if (rect.width <= 0) return;
      const pct = ((ev.clientX - rect.left) / rect.width) * 100;
      setLeftWidthPct(Math.min(68, Math.max(28, Number(pct.toFixed(1)))));
    };
    const onUp = () => {
      draggingSplitRef.current = false;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  const handleLanguageChange = (nextLang: OjLanguage) => {
    setLanguage(nextLang);
    try {
      localStorage.setItem(LANG_PREF_KEY, nextLang);
    } catch {
      // ignore
    }
    setCode(resolveInitialCode(nextLang));
  };

  const handleInsertTemplate = () => {
    const tpl = problem.templates?.[language];
    if (!tpl) return;
    setCode(tpl);
    requestAnimationFrame(() => textareaRef.current?.focus());
  };

  const handleResetOrClear = () => {
    const required = getRequiredFunctionTemplate(language);
    setCode(required);
    if (mode !== 'exam') {
      try {
        localStorage.removeItem(`ksb_oj_draft_${problem.id}_${language}`);
      } catch {
        // ignore
      }
    }
    requestAnimationFrame(() => textareaRef.current?.focus());
  };

  const handleCopyCode = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 1500);
    } catch {
      // ignore
    }
  };

  const handleRunTest = async (overrideStdin?: string) => {
    const stdinToRun = overrideStdin !== undefined ? overrideStdin : customStdin;
    if (overrideStdin !== undefined) {
      setCustomStdin(overrideStdin);
    }
    setDrawerOpen(true);
    setDrawerTab('test');
    setRunningTest(true);
    setJudgeError('');
    setLastTestedStdin(stdinToRun);
    try {
      const res = await apiFetch<{
        ok: boolean;
        verdict: OjVerdict;
        stdout: string;
        stderr: string;
        timeMs: number;
      }>('/api/oj/run', {
        method: 'POST',
        json: {
          questionId: problem.id,
          useAppend: true,
          language,
          code,
          stdin: stdinToRun,
        },
      });
      setTestOutput(res);
    } catch (err) {
      setJudgeError(err instanceof Error ? err.message : '自测运行失败');
    } finally {
      setRunningTest(false);
    }
  };

  const handleSubmitJudge = async () => {
    setDrawerOpen(true);
    setDrawerTab('judge');
    setSubmitting(true);
    setJudgeError('');
    try {
      const res = await apiFetch<OjJudgeResponse>('/api/oj/submit', {
        method: 'POST',
        json: {
          questionId: problem.id,
          language,
          code,
        },
      });
      setJudgeResult(res);
      if (res.submissionId) {
        const newItem: OjSubmissionItem = {
          id: res.submissionId,
          userId: null,
          questionId: problem.id,
          bankId: null,
          language,
          code,
          verdict: res.verdict,
          resultCode: res.resultCode,
          passRate: res.passRate,
          score: res.score,
          maxScore: res.maxScore,
          passCount: res.passCount,
          totalCount: res.totalCount,
          timeMs: res.timeMs,
          memoryKb: res.memoryKb,
          testResults: res.testResults,
          feedback: res.feedback,
          createdAt: res.createdAt || new Date().toISOString(),
        };
        setSubmissions((prev) => [newItem, ...prev]);
      }
      onJudged?.(res, code);
    } catch (err) {
      setJudgeError(err instanceof Error ? err.message : '提交评测失败');
    } finally {
      setSubmitting(false);
    }
  };

  const handleOpenLastSubmission = () => {
    setDrawerOpen(true);
    setDrawerTab('judge');
    if (!judgeResult && submissions.length > 0) {
      const last = submissions[0];
      setJudgeResult({
        submissionId: last.id,
        verdict: last.verdict,
        resultCode: last.resultCode,
        passRate: last.passRate,
        score: last.score,
        maxScore: last.maxScore,
        passCount: last.passCount,
        totalCount: last.totalCount,
        timeMs: last.timeMs,
        memoryKb: last.memoryKb,
        testResults: last.testResults,
        feedback: last.feedback,
        createdAt: last.createdAt,
      });
    }
  };

  const handleEditorKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      void handleRunTest();
      return;
    }

    const el = e.currentTarget;
    const start = el.selectionStart;
    const end = el.selectionEnd;

    if (e.key === 'Tab') {
      e.preventDefault();
      if (e.shiftKey) {
        const lineStart = code.lastIndexOf('\n', start - 1) + 1;
        const line = code.slice(lineStart, end);
        if (line.startsWith('    ')) {
          const next = code.slice(0, lineStart) + code.slice(lineStart + 4);
          setCode(next);
          requestAnimationFrame(() => {
            el.selectionStart = el.selectionEnd = Math.max(lineStart, start - 4);
          });
        }
      } else {
        const next = code.slice(0, start) + '    ' + code.slice(end);
        setCode(next);
        requestAnimationFrame(() => {
          el.selectionStart = el.selectionEnd = start + 4;
        });
      }
      return;
    }

    if (e.key === 'Enter') {
      const lineStart = code.lastIndexOf('\n', start - 1) + 1;
      const currentLine = code.slice(lineStart, start);
      const indentMatch = currentLine.match(/^(\s*)/);
      const baseIndent = indentMatch ? indentMatch[1] : '';
      const extraIndent =
        language === 'python3' && /:\s*(?:#.*)?$/.test(currentLine)
          ? '    '
          : ['cpp', 'c', 'java', 'javascript', 'typescript'].includes(language) &&
              /\{\s*$/.test(currentLine)
            ? '    '
            : '';
      e.preventDefault();
      const insertText = `\n${baseIndent}${extraIndent}`;
      const next = code.slice(0, start) + insertText + code.slice(end);
      setCode(next);
      requestAnimationFrame(() => {
        const cursor = start + insertText.length;
        el.selectionStart = el.selectionEnd = cursor;
      });
    }
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingCfg(true);
    try {
      const cleanMap = (m: Partial<Record<OjLanguage, string>>) => {
        const out: Partial<Record<OjLanguage, string>> = {};
        for (const [k, v] of Object.entries(m)) {
          if (typeof v === 'string' && v.trim()) out[k as OjLanguage] = v;
        }
        return out;
      };
      await apiFetch(`/api/oj/problems/${problem.id}/config`, {
        method: 'PUT',
        json: {
          timeLimitMs: cfgTimeMs,
          memoryLimitMb: cfgMemMb,
          judgeMode: cfgJudgeMode,
          sampleInput: cfgSampleIn,
          sampleOutput: cfgSampleOut,
          prependCode: cleanMap(cfgPrependMap),
          appendCode: cleanMap(cfgAppendMap),
          testCases: cfgCases,
        },
      });
      setShowConfigModal(false);
    } finally {
      setSavingCfg(false);
    }
  };

  const codeLines = useMemo(() => Math.max(20, code.split('\n').length), [code]);
  const codeSizeKb = useMemo(() => (new Blob([code]).size / 1024).toFixed(2), [code]);
  const timeLimitMs = problem.config?.timeLimitMs ?? 2000;
  const memoryLimitMb = problem.config?.memoryLimitMb ?? 128;
  const judgeMode = problem.config?.judgeMode ?? 'oi';
  const hasRequiredTpl = Boolean(getRequiredFunctionTemplate(language));
  const stemAlreadyHasSample = /样例输入|输入样例/.test(problem.stem);

  const sampleComparison = useMemo(() => {
    if (
      !testOutput ||
      !testOutput.ok ||
      !problem.config?.sampleOutput ||
      lastTestedStdin === null
    ) {
      return null;
    }
    const sampleInNorm = (problem.config.sampleInput || '').trim();
    if (lastTestedStdin.trim() !== sampleInNorm) return null;
    return compareSampleOutputClient(problem.config.sampleOutput, testOutput.stdout || '');
  }, [testOutput, problem.config?.sampleInput, problem.config?.sampleOutput, lastTestedStdin]);

  const drawerPanel = drawerOpen ? (
    <div className="flex shrink-0 flex-col border-t border-slate-200 bg-white dark:border-slate-800 dark:bg-[#0D1117]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-[#FAFBFC] px-3 py-1.5 dark:border-slate-800 dark:bg-[#161B22]">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setDrawerTab('test')}
            className={`rounded-md px-2.5 py-1 text-xs font-semibold transition ${
              drawerTab === 'test'
                ? 'bg-white text-[#1677FF] shadow-xs ring-1 ring-slate-200 dark:bg-slate-800 dark:text-sky-400 dark:ring-slate-700'
                : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'
            }`}
          >
            调试 / 自测 (stdin)
          </button>
          {mode !== 'exam' && (
            <button
              type="button"
              onClick={() => setDrawerTab('judge')}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-semibold transition ${
                drawerTab === 'judge'
                  ? 'bg-white text-[#1677FF] shadow-xs ring-1 ring-slate-200 dark:bg-slate-800 dark:text-sky-400 dark:ring-slate-700'
                  : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'
              }`}
            >
              <span>评测结果 (.in/.out)</span>
              {judgeResult && (
                <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold dark:bg-slate-700">
                  {judgeResult.verdict}
                </span>
              )}
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {drawerTab === 'test' && (
            <>
              {problem.config?.sampleInput && (
                <>
                  <button
                    type="button"
                    onClick={() => setCustomStdin(problem.config?.sampleInput || '')}
                    className="rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 transition hover:border-[#1677FF] hover:text-[#1677FF] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                  >
                    填入样例
                  </button>
                  <button
                    type="button"
                    disabled={runningTest}
                    onClick={() => void handleRunTest(problem.config?.sampleInput || '')}
                    className="rounded border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-semibold text-emerald-700 transition hover:bg-emerald-100 disabled:opacity-50 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
                  >
                    用样例调试
                  </button>
                </>
              )}
              <Button
                type="button"
                size="sm"
                variant="primary"
                loading={runningTest}
                icon={!runningTest ? <Play className="h-3 w-3" /> : undefined}
                onClick={() => void handleRunTest()}
              >
                运行自测
              </Button>
            </>
          )}
          <button
            type="button"
            onClick={() => setDrawerOpen(false)}
            className="inline-flex items-center gap-0.5 rounded px-2 py-1 text-[11px] font-medium text-slate-500 hover:bg-slate-200/60 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800"
          >
            收起 <ChevronDown className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {judgeError && (
        <div className="px-3 pt-2.5">
          <Alert tone="error">{judgeError}</Alert>
        </div>
      )}

      {drawerTab === 'test' ? (
        <div className="grid max-h-[250px] grid-cols-1 gap-3 overflow-y-auto p-3 sm:grid-cols-2">
          <div className="flex flex-col">
            <div className="mb-1 flex items-center justify-between text-[11px] font-semibold text-slate-500 dark:text-slate-400">
              <span>标准输入 (stdin，默认留空)</span>
              {customStdin && (
                <button
                  type="button"
                  onClick={() => setCustomStdin('')}
                  className="text-slate-400 hover:text-rose-500"
                >
                  清空输入
                </button>
              )}
            </div>
            <textarea
              rows={5}
              value={customStdin}
              onChange={(e) => setCustomStdin(e.target.value)}
              placeholder="输入自定义测试数据（留空即无标准输入；需要测样例可点右上角「填入样例」）..."
              className="w-full flex-1 resize-none rounded-lg border border-slate-200 bg-slate-50 p-2.5 font-mono text-xs text-slate-800 focus:border-[#1677FF] focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-[#161B22] dark:text-slate-100"
            />
          </div>

          <div className="flex flex-col">
            <div className="mb-1 flex flex-wrap items-center justify-between gap-2 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
              <div className="flex items-center gap-2">
                <span>运行输出 (stdout / stderr)</span>
                {sampleComparison === 'AC' && (
                  <Badge tone="success">与输出样例完全一致 ✓</Badge>
                )}
                {sampleComparison === 'PE' && (
                  <Badge tone="warning">仅空白/换行差异 (PE)</Badge>
                )}
                {sampleComparison === 'WA' && (
                  <Badge tone="danger">与输出样例不一致</Badge>
                )}
              </div>
              {testOutput && (
                <span className="tabular-nums text-slate-400">
                  {testOutput.verdict} · {testOutput.timeMs} ms
                </span>
              )}
            </div>
            <pre className="min-h-[112px] flex-1 overflow-auto rounded-lg border border-slate-200 bg-slate-50 p-2.5 font-mono text-xs text-slate-800 dark:border-slate-800 dark:bg-[#161B22] dark:text-slate-100">
              {testOutput ? (
                <>
                  {testOutput.stdout || ''}
                  {testOutput.stderr ? (
                    <span className="text-rose-600 dark:text-rose-400">
                      {testOutput.stdout ? '\n' : ''}
                      {testOutput.stderr}
                    </span>
                  ) : !testOutput.stdout ? (
                    <span className="text-slate-400">(无标准输出，退出码正常)</span>
                  ) : null}
                </>
              ) : (
                <span className="text-slate-400">点击「运行自测」或快捷键 Ctrl+Enter 即可在线调试...</span>
              )}
            </pre>
            {sampleComparison === 'WA' && problem.config?.sampleOutput && (
              <div className="mt-1.5 rounded border border-rose-200 bg-rose-50/60 px-2.5 py-1.5 font-mono text-[11px] text-rose-700 dark:border-rose-800/50 dark:bg-rose-950/30 dark:text-rose-300">
                期望输出样例：{problem.config.sampleOutput}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="max-h-[260px] overflow-y-auto p-3">
          {!judgeResult ? (
            <div className="py-8 text-center text-xs text-slate-400">
              点击底部「提交本题作答」后，此处将显示 HUSTOJ 多测试点判分与运行指标
            </div>
          ) : (
            <div className="space-y-3">
              <div
                className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3.5 py-2.5 ${
                  OJ_VERDICT_META[judgeResult.verdict].colorCls
                }`}
              >
                <div className="flex flex-wrap items-center gap-2 text-sm font-bold">
                  {judgeResult.verdict === 'AC' ? (
                    <CheckCircle2 className="h-4.5 w-4.5" />
                  ) : judgeResult.verdict === 'PC' ||
                    judgeResult.verdict === 'PE' ||
                    judgeResult.verdict === 'CE' ? (
                    <AlertTriangle className="h-4.5 w-4.5" />
                  ) : (
                    <XCircle className="h-4.5 w-4.5" />
                  )}
                  <span>
                    {OJ_VERDICT_META[judgeResult.verdict].label} ({judgeResult.verdict})
                  </span>
                  <span className="text-xs font-normal opacity-90">· {judgeResult.feedback}</span>
                </div>
                <div className="flex items-center gap-3 text-xs font-bold tabular-nums">
                  {judgeResult.passRate !== undefined && (
                    <span>通过率 {Math.round(judgeResult.passRate * 100)}%</span>
                  )}
                  <span>
                    得分 {judgeResult.score} / {judgeResult.maxScore}
                  </span>
                  <span className="inline-flex items-center gap-1 font-normal">
                    <Clock className="h-3.5 w-3.5" /> {judgeResult.timeMs}ms / {judgeResult.memoryKb}KB
                  </span>
                </div>
              </div>

              <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-[11px] font-semibold text-slate-500 dark:bg-slate-900 dark:text-slate-400">
                    <tr>
                      <th className="px-3 py-1.5">测试点</th>
                      <th className="px-3 py-1.5">结果</th>
                      <th className="px-3 py-1.5">得分</th>
                      <th className="px-3 py-1.5">耗时</th>
                      <th className="px-3 py-1.5">compare_zoj 详情</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {judgeResult.testResults.map((tc) => (
                      <tr key={tc.index} className="hover:bg-slate-50/70 dark:hover:bg-slate-900/50">
                        <td className="px-3 py-1.5 font-mono font-semibold text-slate-700 dark:text-slate-300">
                          #{tc.index} · {tc.name}
                        </td>
                        <td className="px-3 py-1.5">
                          <Badge tone={OJ_VERDICT_META[tc.status].badgeTone}>{tc.status}</Badge>
                        </td>
                        <td className="px-3 py-1.5 font-mono tabular-nums">
                          {tc.score} / {tc.maxScore}
                        </td>
                        <td className="px-3 py-1.5 font-mono text-slate-500 tabular-nums">
                          {tc.timeMs}ms
                        </td>
                        <td className="px-3 py-1.5 text-slate-600 dark:text-slate-300">
                          {tc.message}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  ) : null;

  const editorToolbar = (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 py-1.5 dark:border-slate-800 dark:bg-[#161B22]">
      <div className="flex flex-wrap items-center gap-2">
        <Code2 className="h-4 w-4 text-[#1677FF] dark:text-sky-400" />
        <select
          value={language}
          onChange={(e) => handleLanguageChange(e.target.value as OjLanguage)}
          className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-semibold text-slate-800 focus:border-[#1677FF] focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
        >
          <option value="python3">Python 3 (python3)</option>
          <option value="cpp">C++ 17 (g++)</option>
          <option value="c">C (gcc)</option>
          <option value="java">Java 21 (javac)</option>
          <option value="typescript">TypeScript (Node 22)</option>
          <option value="javascript">JavaScript (Node 22)</option>
        </select>
        {problem.hasPrependAppend && <Badge tone="brand">函数接口题 (Prepend/Append)</Badge>}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {problem.canEdit && mode === 'full' && (
          <button
            type="button"
            onClick={() => setShowConfigModal(true)}
            className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-2 py-1 text-[11px] font-semibold text-indigo-700 transition hover:bg-indigo-100 dark:border-indigo-700/60 dark:bg-indigo-950/50 dark:text-indigo-300"
          >
            <Settings2 className="h-3 w-3" /> 测试点 ({cfgCases.length})
          </button>
        )}
        <select
          aria-label="字号"
          value={editorFontSize}
          onChange={(e) => setEditorFontSize(Number(e.target.value) as 13 | 14 | 15)}
          className="rounded-md border border-slate-200 bg-white px-1.5 py-1 text-[11px] font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
        >
          <option value={13}>13px</option>
          <option value={14}>14px</option>
          <option value={15}>15px</option>
        </select>
        {problem.templates?.[language] && (
          <button
            type="button"
            onClick={handleInsertTemplate}
            title="按需插入该语言标准入口骨架"
            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 transition hover:border-[#1677FF] hover:text-[#1677FF] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
          >
            <FileCode2 className="h-3 w-3" /> 插入模板
          </button>
        )}
        <button
          type="button"
          onClick={handleResetOrClear}
          className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 transition hover:border-slate-400 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
        >
          <RotateCcw className="h-3 w-3" /> {hasRequiredTpl ? '重置接口' : '清空'}
        </button>
        <button
          type="button"
          onClick={() => void handleCopyCode()}
          className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 transition hover:border-slate-400 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
        >
          {copiedCode ? (
            <>
              <Check className="h-3 w-3 text-emerald-600" /> 已复制
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" /> 复制
            </>
          )}
        </button>
        <button
          type="button"
          onClick={() => setEditorDarkOverride(!editorDark)}
          title={editorDark ? '切换亮色代码区' : '切换暗色代码区'}
          className="inline-flex items-center justify-center rounded-md border border-slate-200 bg-white p-1 text-slate-600 transition hover:border-slate-400 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
        >
          {editorDark ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
        </button>
      </div>
    </div>
  );

  const codeEditorBody = (
    <div
      className={`relative flex min-h-0 flex-1 ${
        editorDark ? 'bg-[#0F172A] text-[#F1F5F9]' : 'bg-white text-slate-900'
      }`}
    >
      <div
        ref={gutterRef}
        aria-hidden="true"
        style={
          mode === 'full'
            ? { fontSize: `${editorFontSize}px`, lineHeight: 1.65 }
            : { height: 260, fontSize: `${editorFontSize}px`, lineHeight: 1.65 }
        }
        className={`w-11 shrink-0 select-none overflow-hidden border-r py-3 pr-2.5 text-right font-mono tabular-nums ${
          editorDark
            ? 'border-slate-800 bg-[#0B1220] text-slate-500'
            : 'border-slate-200/80 bg-[#FAFBFC] text-slate-400'
        }`}
      >
        {Array.from({ length: codeLines }, (_, i) => (
          <div key={i}>{i + 1}</div>
        ))}
      </div>
      <textarea
        ref={textareaRef}
        value={code}
        onChange={(e) => setCode(e.target.value)}
        onKeyDown={handleEditorKeyDown}
        onScroll={(e) => {
          if (gutterRef.current) {
            gutterRef.current.scrollTop = e.currentTarget.scrollTop;
          }
        }}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        autoComplete="off"
        placeholder={
          hasRequiredTpl
            ? '请按函数接口签名编写代码...'
            : '在此直接编写代码（默认空白不预填；如需框架骨架可点击右上角「插入模板」，Ctrl+Enter 快捷自测）...'
        }
        style={
          mode === 'full'
            ? { fontSize: `${editorFontSize}px`, lineHeight: 1.65 }
            : { height: 260, fontSize: `${editorFontSize}px`, lineHeight: 1.65 }
        }
        className={`h-full w-full flex-1 resize-none px-4 py-3 font-mono focus:outline-none ${
          editorDark
            ? 'bg-[#0F172A] text-[#F1F5F9] placeholder:text-slate-500'
            : 'bg-white text-slate-900 placeholder:text-slate-400'
        }`}
      />
    </div>
  );

  const configModal = (
    <Modal
      open={showConfigModal}
      onClose={() => setShowConfigModal(false)}
      title="配置 HUSTOJ 测试点 (.in/.out) 与 Prepend/Append"
      size="xl"
    >
      <form onSubmit={handleSaveConfig} className="space-y-4 text-xs">
        <div className="grid grid-cols-3 gap-3">
          <div>
            <label className="mb-1 block font-semibold">时间限制 (ms)</label>
            <input
              type="number"
              min={500}
              max={5000}
              value={cfgTimeMs}
              onChange={(e) => setCfgTimeMs(Number(e.target.value) || 2000)}
              className={INPUT_CLS}
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold">内存限制 (MB)</label>
            <input
              type="number"
              min={32}
              max={512}
              value={cfgMemMb}
              onChange={(e) => setCfgMemMb(Number(e.target.value) || 128)}
              className={INPUT_CLS}
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold">判题模式</label>
            <select
              value={cfgJudgeMode}
              onChange={(e) => setCfgJudgeMode(e.target.value === 'acm' ? 'acm' : 'oi')}
              className={INPUT_CLS}
            >
              <option value="oi">OI 模式（按通过测试点得分）</option>
              <option value="acm">ACM 模式（全对得分）</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block font-semibold">样例输入 (sample_input)</label>
            <textarea
              rows={3}
              value={cfgSampleIn}
              onChange={(e) => setCfgSampleIn(e.target.value)}
              className="w-full rounded-lg border border-slate-200 p-2 font-mono text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold">样例输出 (sample_output)</label>
            <textarea
              rows={3}
              value={cfgSampleOut}
              onChange={(e) => setCfgSampleOut(e.target.value)}
              className="w-full rounded-lg border border-slate-200 p-2 font-mono text-xs"
            />
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold">Prepend / Append 驱动代码语言</span>
            <select
              value={cfgDriverLang}
              onChange={(e) => setCfgDriverLang(e.target.value as OjLanguage)}
              className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700"
            >
              <option value="python3">Python 3</option>
              <option value="cpp">C++ 17</option>
              <option value="c">C</option>
              <option value="java">Java 21</option>
              <option value="typescript">TypeScript</option>
              <option value="javascript">JavaScript</option>
            </select>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block font-semibold">前置代码 Prepend ({cfgDriverLang})</label>
              <textarea
                rows={3}
                value={cfgPrependMap[cfgDriverLang] ?? ''}
                onChange={(e) =>
                  setCfgPrependMap((prev) => ({ ...prev, [cfgDriverLang]: e.target.value }))
                }
                placeholder="如 import json, sys 或前置头文件"
                className="w-full rounded-lg border border-slate-200 p-2 font-mono text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block font-semibold">后置评测驱动 Append ({cfgDriverLang})</label>
              <textarea
                rows={3}
                value={cfgAppendMap[cfgDriverLang] ?? ''}
                onChange={(e) =>
                  setCfgAppendMap((prev) => ({ ...prev, [cfgDriverLang]: e.target.value }))
                }
                placeholder="读取 stdin 并调用实现函数后输出结果"
                className="w-full rounded-lg border border-slate-200 p-2 font-mono text-xs"
              />
            </div>
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="font-bold">测试数据点 (.in / .out)</span>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              icon={<Plus className="h-3 w-3" />}
              onClick={() =>
                setCfgCases((prev) => [
                  ...prev,
                  { name: `${prev.length + 1}.in`, input: '', output: '' },
                ])
              }
            >
              新增测试点
            </Button>
          </div>
          {cfgCases.map((tc, i) => (
            <div
              key={i}
              className="grid grid-cols-1 gap-2 rounded-lg border border-slate-200 p-2.5 sm:grid-cols-[120px_1fr_1fr_auto]"
            >
              <input
                type="text"
                value={tc.name}
                onChange={(e) => {
                  const next = [...cfgCases];
                  next[i] = { ...next[i], name: e.target.value };
                  setCfgCases(next);
                }}
                className={INPUT_CLS}
                placeholder="1.in"
              />
              <textarea
                rows={2}
                value={tc.input}
                onChange={(e) => {
                  const next = [...cfgCases];
                  next[i] = { ...next[i], input: e.target.value };
                  setCfgCases(next);
                }}
                placeholder=".in 输入"
                className="w-full rounded border border-slate-200 p-1.5 font-mono text-xs"
              />
              <textarea
                rows={2}
                value={tc.output}
                onChange={(e) => {
                  const next = [...cfgCases];
                  next[i] = { ...next[i], output: e.target.value };
                  setCfgCases(next);
                }}
                placeholder=".out 期望输出"
                className="w-full rounded border border-slate-200 p-1.5 font-mono text-xs"
              />
              <button
                type="button"
                onClick={() => setCfgCases((prev) => prev.filter((_, idx) => idx !== i))}
                className="p-1 text-rose-500 hover:text-rose-700"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          ))}
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="secondary" onClick={() => setShowConfigModal(false)}>
            取消
          </Button>
          <Button type="submit" loading={savingCfg}>
            保存 HUSTOJ 配置
          </Button>
        </div>
      </form>
    </Modal>
  );

  // Embedded / Exam compact mode (used inside PracticePage QuestionCard & ExamTakePage)
  if (mode !== 'full') {
    return (
      <div
        data-no-swipe="1"
        className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-[#0D1117]"
      >
        {editorToolbar}
        {codeEditorBody}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-[#FAFBFC] px-3 py-2 dark:border-slate-800 dark:bg-[#161B22]">
          <span className="text-[11px] text-slate-500 tabular-nums">
            {codeSizeKb} / 60 KB · {judgeMode.toUpperCase()} · {timeLimitMs}ms
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              icon={drawerOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <Terminal className="h-3.5 w-3.5" />}
              onClick={() => {
                setDrawerTab('test');
                setDrawerOpen((o) => !o);
              }}
            >
              {drawerOpen ? '收起调试' : '调试 / 自测'}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              loading={runningTest}
              icon={!runningTest ? <Play className="h-3.5 w-3.5 text-emerald-600" /> : undefined}
              onClick={() => void handleRunTest()}
            >
              运行自测
            </Button>
            {mode !== 'exam' && (
              <Button
                type="button"
                size="sm"
                variant="primary"
                loading={submitting}
                icon={!submitting ? <Send className="h-3.5 w-3.5" /> : undefined}
                onClick={() => void handleSubmitJudge()}
              >
                提交评测
              </Button>
            )}
          </div>
        </div>
        {drawerPanel}
        {configModal}
      </div>
    );
  }

  // Full-Viewport PTA (Pintia) Split Workspace
  return (
    <div
      data-no-swipe="1"
      className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-white dark:bg-[#0D1117]"
    >
      {/* 移动端切换栏（<lg） */}
      <div className="flex border-b border-slate-200 bg-[#FAFBFC] px-3 lg:hidden dark:border-slate-800 dark:bg-[#161B22]">
        <button
          type="button"
          onClick={() => setMobilePane('desc')}
          className={`border-b-2 px-3 py-2 text-xs font-semibold ${
            mobilePane === 'desc' ? 'border-[#1677FF] text-[#1677FF]' : 'border-transparent text-slate-500'
          }`}
        >
          题目描述
        </button>
        <button
          type="button"
          onClick={() => setMobilePane('editor')}
          className={`border-b-2 px-3 py-2 text-xs font-semibold ${
            mobilePane === 'editor' ? 'border-[#1677FF] text-[#1677FF]' : 'border-transparent text-slate-500'
          }`}
        >
          代码作答与调试
        </button>
      </div>

      {/* 左右可拖拽分栏主工作区 */}
      <div ref={splitContainerRef} className="flex min-h-0 flex-1 overflow-hidden">
        {/* 左侧：PTA 题目描述 / 提交记录 / 参考实现 */}
        <div
          style={{ ['--left-pane-w' as string]: `${leftWidthPct}%` }}
          className={`${
            mobilePane === 'desc' ? 'flex w-full' : 'hidden'
          } min-h-0 min-w-0 flex-col border-r border-slate-200 bg-white lg:flex lg:w-[var(--left-pane-w)] lg:shrink-0 dark:border-slate-800 dark:bg-[#0D1117]`}
        >
          <div className="flex shrink-0 items-center justify-between border-b border-slate-200 bg-white px-5 dark:border-slate-800 dark:bg-[#0D1117]">
            <div className="flex gap-1">
              <button
                type="button"
                onClick={() => setLeftTab('desc')}
                className={`inline-flex items-center gap-1.5 border-b-2 px-3 py-2.5 text-xs font-semibold transition ${
                  leftTab === 'desc'
                    ? 'border-[#1677FF] text-[#1677FF]'
                    : 'border-transparent text-slate-500 hover:text-slate-800 dark:text-slate-400'
                }`}
              >
                <BookOpen className="h-3.5 w-3.5" /> 题目描述
              </button>
              <button
                type="button"
                onClick={() => setLeftTab('submissions')}
                className={`inline-flex items-center gap-1.5 border-b-2 px-3 py-2.5 text-xs font-semibold transition ${
                  leftTab === 'submissions'
                    ? 'border-[#1677FF] text-[#1677FF]'
                    : 'border-transparent text-slate-500 hover:text-slate-800 dark:text-slate-400'
                }`}
              >
                <History className="h-3.5 w-3.5" /> 提交记录 ({submissions.length})
              </button>
              <button
                type="button"
                onClick={() => setLeftTab('reference')}
                className={`inline-flex items-center gap-1.5 border-b-2 px-3 py-2.5 text-xs font-semibold transition ${
                  leftTab === 'reference'
                    ? 'border-[#1677FF] text-[#1677FF]'
                    : 'border-transparent text-slate-500 hover:text-slate-800 dark:text-slate-400'
                }`}
              >
                参考实现
              </button>
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
            {leftTab === 'desc' && (
              <div className="space-y-5">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h1 className="text-lg font-bold tracking-tight text-slate-900 dark:text-white sm:text-xl">
                    {problemCodePrefix ? `${problemCodePrefix} ` : ''}
                    {problem.title}
                  </h1>
                  <span className="shrink-0 text-xs font-medium text-slate-400">分数 10</span>
                </div>

                <RichCodeText
                  text={problem.stem}
                  className="text-[14px] leading-7 text-slate-800 dark:text-slate-200"
                />

                {(problem.config?.sampleInput || problem.config?.sampleOutput) &&
                  (stemAlreadyHasSample ? (
                    <div className="flex flex-wrap items-center gap-3 rounded-lg border border-slate-200 bg-slate-50/70 px-3.5 py-2 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-900/50 dark:text-slate-300">
                      <span className="font-semibold">调试样例快捷操作：</span>
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await navigator.clipboard.writeText(problem.config?.sampleInput || '');
                            setCopiedSample(true);
                            setTimeout(() => setCopiedSample(false), 1500);
                          } catch {
                            // ignore
                          }
                        }}
                        className="font-medium text-[#1677FF] hover:underline"
                      >
                        {copiedSample ? '已复制输入样例 ✓' : '复制输入样例'}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleRunTest(problem.config?.sampleInput || '')}
                        className="font-medium text-emerald-600 hover:underline dark:text-emerald-400"
                      >
                        立即用样例调试并比对
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-4">
                      {problem.config?.sampleInput !== undefined && (
                        <div>
                          <div className="mb-1.5 flex items-center justify-between">
                            <h3 className="text-sm font-bold text-slate-800 dark:text-slate-100">
                              输入样例：
                            </h3>
                            <div className="flex items-center gap-3 text-xs">
                              <button
                                type="button"
                                onClick={async () => {
                                  try {
                                    await navigator.clipboard.writeText(problem.config?.sampleInput || '');
                                    setCopiedSample(true);
                                    setTimeout(() => setCopiedSample(false), 1500);
                                  } catch {
                                    // ignore
                                  }
                                }}
                                className="text-slate-500 hover:text-[#1677FF]"
                              >
                                {copiedSample ? '已复制 ✓' : '复制'}
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleRunTest(problem.config?.sampleInput || '')}
                                className="font-medium text-[#1677FF] hover:underline"
                              >
                                载入并调试
                              </button>
                            </div>
                          </div>
                          <pre className="overflow-x-auto rounded-lg border border-slate-200/80 bg-[#FAFBFC] p-3 font-mono text-[13px] leading-relaxed text-slate-800 dark:border-slate-800 dark:bg-[#161B22] dark:text-slate-200">
                            {problem.config.sampleInput || '(空)'}
                          </pre>
                        </div>
                      )}
                      {problem.config?.sampleOutput !== undefined && (
                        <div>
                          <h3 className="mb-1.5 text-sm font-bold text-slate-800 dark:text-slate-100">
                            输出样例：
                          </h3>
                          <pre className="overflow-x-auto rounded-lg border border-slate-200/80 bg-[#FAFBFC] p-3 font-mono text-[13px] leading-relaxed text-slate-800 dark:border-slate-800 dark:bg-[#161B22] dark:text-slate-200">
                            {problem.config.sampleOutput || '(空)'}
                          </pre>
                        </div>
                      )}
                    </div>
                  ))}

                {/* PTA 底部 4 行规格参数区 */}
                <div className="mt-6 border-t border-slate-200 pt-3 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
                  <div className="flex items-center justify-between py-1.5">
                    <span>代码长度限制</span>
                    <span className="font-mono text-slate-700 tabular-nums dark:text-slate-300">60 KB</span>
                  </div>
                  <div className="flex items-center justify-between py-1.5">
                    <span>时间限制</span>
                    <span className="font-mono text-slate-700 tabular-nums dark:text-slate-300">
                      {timeLimitMs} ms
                    </span>
                  </div>
                  <div className="flex items-center justify-between py-1.5">
                    <span>内存限制</span>
                    <span className="font-mono text-slate-700 tabular-nums dark:text-slate-300">
                      {memoryLimitMb} MB
                    </span>
                  </div>
                  <div className="flex items-center justify-between py-1.5">
                    <span>栈限制 / 测试集</span>
                    <span className="font-mono text-slate-700 tabular-nums dark:text-slate-300">
                      8192 KB · {cfgCases.length > 0 ? `${cfgCases.length} 组 .in/.out` : 'AST 工程评测'}
                    </span>
                  </div>
                </div>
              </div>
            )}

            {leftTab === 'submissions' && (
              <div className="space-y-2.5">
                {submissions.length === 0 ? (
                  <div className="py-16 text-center text-xs text-slate-400">
                    暂无本题提交记录，编写代码后点击底部「提交本题作答」
                  </div>
                ) : (
                  submissions.map((sub) => (
                    <div
                      key={sub.id}
                      className="rounded-lg border border-slate-200 p-3 text-xs transition hover:border-slate-300 dark:border-slate-800"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Badge tone={OJ_VERDICT_META[sub.verdict].badgeTone}>
                            {OJ_VERDICT_META[sub.verdict].label} ({sub.verdict})
                          </Badge>
                          <span className="font-bold tabular-nums">
                            {sub.score} / {sub.maxScore} 分
                          </span>
                          <span className="text-slate-400">
                            {sub.passCount}/{sub.totalCount} 测试点 · {sub.language}
                          </span>
                        </div>
                        <div className="flex items-center gap-2.5 text-[11px] text-slate-400 tabular-nums">
                          <span>
                            {sub.timeMs}ms · {sub.memoryKb}KB
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              setLanguage(sub.language);
                              setCode(sub.code);
                              setJudgeResult({
                                submissionId: sub.id,
                                verdict: sub.verdict,
                                resultCode: sub.resultCode,
                                passRate: sub.passRate,
                                score: sub.score,
                                maxScore: sub.maxScore,
                                passCount: sub.passCount,
                                totalCount: sub.totalCount,
                                timeMs: sub.timeMs,
                                memoryKb: sub.memoryKb,
                                testResults: sub.testResults,
                                feedback: sub.feedback,
                                createdAt: sub.createdAt,
                              });
                              setDrawerOpen(true);
                              setDrawerTab('judge');
                            }}
                            className="font-semibold text-[#1677FF] hover:underline"
                          >
                            载入代码
                          </button>
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}

            {leftTab === 'reference' && (
              <div className="space-y-4">
                <Alert tone="info">
                  参考实现用于核对编程思路与工程规范（建议先自行编码通过测试点后再对照参考）。
                </Alert>
                <RichCodeText
                  text={
                    problem.answer.includes('```')
                      ? problem.answer
                      : `\`\`\`python\n${problem.answer}\n\`\`\``
                  }
                />
                {problem.explanation && (
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-800/50">
                    <div className="mb-1 text-xs font-bold text-slate-600 dark:text-slate-300">
                      设计要点解析
                    </div>
                    <RichCodeText
                      text={problem.explanation}
                      className="text-xs text-slate-700 dark:text-slate-200"
                    />
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* 可拖拽垂直分割条（桌面端） */}
        <div
          role="separator"
          aria-orientation="vertical"
          title="左右拖拽调整题目与代码区比例"
          onMouseDown={() => {
            draggingSplitRef.current = true;
            document.body.style.cursor = 'col-resize';
            document.body.style.userSelect = 'none';
          }}
          className="hidden w-1.5 shrink-0 cursor-col-resize items-center justify-center bg-transparent transition hover:bg-[#1677FF]/20 lg:flex"
        >
          <div className="h-10 w-0.5 rounded-full bg-slate-300 dark:bg-slate-700" />
        </div>

        {/* 右侧：全高代码编辑区 + 底部可折叠调试/评测抽屉 */}
        <div
          className={`${
            mobilePane === 'editor' ? 'flex' : 'hidden'
          } min-h-0 min-w-0 flex-1 flex-col overflow-hidden lg:flex`}
        >
          {editorToolbar}
          {codeEditorBody}
          {drawerPanel}
        </div>
      </div>

      {/* PTA 底部固定作答与调试控制栏 */}
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-t border-slate-200 bg-white px-4 dark:border-slate-800 dark:bg-[#0D1117]">
        <div className="hidden items-center gap-3 text-[11px] text-slate-400 tabular-nums sm:flex">
          <span>{codeSizeKb} / 60 KB</span>
          <span>·</span>
          <span>Ctrl+Enter 快捷自测</span>
          {engineLabel && (
            <>
              <span>·</span>
              <span>{engineLabel}</span>
            </>
          )}
        </div>

        <div className="flex items-center gap-2.5">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={submissions.length === 0 && !judgeResult}
            onClick={handleOpenLastSubmission}
          >
            查看上次提交
          </Button>
          <Button
            type="button"
            size="sm"
            variant="primary"
            loading={submitting}
            onClick={() => void handleSubmitJudge()}
          >
            提交本题作答
          </Button>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              if (drawerOpen && drawerTab === 'test') {
                setDrawerOpen(false);
              } else {
                setDrawerTab('test');
                setDrawerOpen(true);
              }
            }}
            className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-semibold transition ${
              drawerOpen && drawerTab === 'test'
                ? 'border-[#1677FF] bg-blue-50 text-[#1677FF] dark:border-sky-500 dark:bg-sky-950/50 dark:text-sky-300'
                : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-[#1677FF] hover:text-[#1677FF] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'
            }`}
          >
            <Terminal className="h-3.5 w-3.5" />
            <span>调试 / 自测</span>
            {testOutput && (
              <span
                className={`h-2 w-2 rounded-full ${
                  testOutput.ok ? 'bg-emerald-500' : 'bg-rose-500'
                }`}
              />
            )}
            {drawerOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>

      {configModal}
    </div>
  );
};
