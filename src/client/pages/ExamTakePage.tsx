import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  Clock,
  AlertTriangle,
  CheckCircle2,
  FileText,
  LayoutGrid,
  ListChecks,
  Lock,
  Send,
  ShieldAlert,
  ShieldCheck,
  X,
  Flag,
  Code2,
} from 'lucide-react';
import {
  countStemBlankSlots,
  extractCodeBlankHints,
  getQuestionDisplayTypeLabel,
  resolveQuestionSubtype,
} from '../../shared/questionSubtypes.js';
import { OjWorkbench } from '../components/OjWorkbench';
import {
  QUESTION_TYPE_LABELS,
  type CheatEventItem,
  type ExamDeviceInfo,
  type QuestionOption,
  type QuestionType,
} from '../../shared/types.js';
import { apiFetch } from '../lib/api';
import { useAuth } from '../lib/auth';
import { attachWebAntiCheatMonitor, inspectWebEnvironment } from '../lib/examSecurity';
import { RichCodeText } from '../components/RichCodeText';
import {
  Alert,
  Badge,
  Button,
  Card,
  INPUT_CLS,
  LABEL_CLS,
  Modal,
  TEXTAREA_CLS,
} from '../components/ui';

interface ExamMeta {
  id: string;
  title: string;
  description: string;
  creatorName: string;
  shareCode: string;
  examType?: 'mock' | 'published';
  hasPassword: boolean;
  allowGuest: boolean;
  durationMinutes: number;
  startsAt?: string | null;
  endsAt?: string | null;
  endedAt?: string | null;
  notStarted?: boolean;
  expired?: boolean;
  totalScore: number;
  passScore: number;
  maxTabSwitches: number;
  maxAttempts: number;
  blockEmulator?: boolean;
  strictAntiCheat?: boolean;
  autoSubmitOnCheat?: boolean;
  status: string;
  questionCount: number;
}

interface SanitizedQuestion {
  questionId: string;
  type: QuestionType;
  stem: string;
  options: QuestionOption[];
  score: number;
  chapterTitle?: string;
}

const DISPLAY_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
const TYPE_ORDER: QuestionType[] = ['single', 'multiple', 'boolean', 'fill', 'short'];
const CHINESE_NUMERALS = ['一', '二', '三', '四', '五'];

function sortQuestionsByType(list: SanitizedQuestion[]): SanitizedQuestion[] {
  const rank = new Map<QuestionType, number>(TYPE_ORDER.map((t, i) => [t, i]));
  return list
    .map((q, idx) => ({ q, idx }))
    .sort((a, b) => {
      const ra = rank.get(a.q.type) ?? 99;
      const rb = rank.get(b.q.type) ?? 99;
      return ra !== rb ? ra - rb : a.idx - b.idx;
    })
    .map((item) => item.q);
}

export const ExamTakePage: React.FC = () => {
  const { shareCode = '' } = useParams<{ shareCode: string }>();
  const navigate = useNavigate();
  const { user } = useAuth();

  const [exam, setExam] = useState<ExamMeta | null>(null);
  const [questions, setQuestions] = useState<SanitizedQuestion[]>([]);
  const [requiresPassword, setRequiresPassword] = useState(false);
  const [requiresLogin, setRequiresLogin] = useState(false);
  const [accessPassword, setAccessPassword] = useState('');
  const [loadError, setLoadError] = useState('');
  const [loading, setLoading] = useState(true);

  const [started, setStarted] = useState(false);
  const [starting, setStarting] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [participantName, setParticipantName] = useState('');
  const [participantIdentifier, setParticipantIdentifier] = useState('');
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [totalExamSeconds, setTotalExamSeconds] = useState(3600);
  const [tabSwitchCount, setTabSwitchCount] = useState(0);
  const [cheatEvents, setCheatEvents] = useState<CheatEventItem[]>([]);
  const [deviceInfo, setDeviceInfo] = useState<ExamDeviceInfo>({});
  const [tabWarningMsg, setTabWarningMsg] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [viewMode, setViewMode] = useState<'single' | 'paper'>('single');
  const [currentIndex, setCurrentIndex] = useState(0);
  const [autoNext, setAutoNext] = useState(true);
  const [showMobileProgress, setShowMobileProgress] = useState(false);
  const [flaggedIds, setFlaggedIds] = useState<Record<string, boolean>>({});
  const [showSubmitModal, setShowSubmitModal] = useState(false);
  const [textModeIds, setTextModeIds] = useState<Record<string, boolean>>({});
  const autoNextTimerRef = useRef<number | null>(null);

  const startedAtRef = useRef<string>(new Date().toISOString());
  const answersRef = useRef<Record<string, string>>({});
  answersRef.current = answers;
  const tabSwitchRef = useRef(0);
  tabSwitchRef.current = tabSwitchCount;
  const cheatEventsRef = useRef<CheatEventItem[]>([]);
  cheatEventsRef.current = cheatEvents;
  const submittingRef = useRef(false);
  submittingRef.current = submitting;

  const draftStorageKey = `kaoshibao_exam_draft_${shareCode.toUpperCase()}`;
  const flagStorageKey = `kaoshibao_exam_flags_${shareCode.toUpperCase()}`;

  const toggleFlag = (qid: string) => {
    setFlaggedIds((prev) => {
      const next = { ...prev };
      if (next[qid]) delete next[qid];
      else next[qid] = true;
      try {
        localStorage.setItem(flagStorageKey, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  useEffect(() => {
    setDeviceInfo(inspectWebEnvironment());
  }, []);

  useEffect(() => {
    if (user && !participantName) {
      setParticipantName(user.nickname || user.username);
    }
  }, [user]);

  const fetchPaper = async (pwd = '') => {
    setLoading(true);
    setLoadError('');
    try {
      const qs = pwd ? `?password=${encodeURIComponent(pwd)}` : '';
      const data = await apiFetch<{
        requiresPassword: boolean;
        requiresLogin?: boolean;
        exam: ExamMeta;
        questions: SanitizedQuestion[];
      }>(`/api/exams/join/${shareCode}${qs}`);

      setExam(data.exam);
      setRequiresPassword(data.requiresPassword);
      setRequiresLogin(Boolean(data.requiresLogin));
      setQuestions(sortQuestionsByType(data.questions || []));
      setCurrentIndex(0);
      const defaultSecs = (data.exam.durationMinutes || 60) * 60;
      setSecondsLeft(defaultSecs);
      setTotalExamSeconds(defaultSecs);

      try {
        const cached = localStorage.getItem(draftStorageKey);
        if (cached) {
          const parsed = JSON.parse(cached) as Record<string, string>;
          if (parsed && typeof parsed === 'object') setAnswers(parsed);
        }
        const cachedFlags = localStorage.getItem(flagStorageKey);
        if (cachedFlags) {
          const pf = JSON.parse(cachedFlags) as Record<string, boolean>;
          if (pf && typeof pf === 'object') setFlaggedIds(pf);
        }
      } catch {
        // ignore
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : '加载试卷失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void fetchPaper();
  }, [shareCode]);

  const submitExam = async (autoReason?: string) => {
    if (submittingRef.current || !exam) return;
    submittingRef.current = true;
    setSubmitting(true);
    try {
      const elapsed = Math.max(1, totalExamSeconds - Math.max(0, secondsLeft));
      const latestDevice = inspectWebEnvironment();
      const res = await apiFetch<{ submission: { id: string } }>(
        `/api/exams/join/${shareCode}/submit`,
        {
          method: 'POST',
          json: {
            sessionId,
            participantName: participantName.trim(),
            participantIdentifier: participantIdentifier.trim(),
            answers: answersRef.current,
            durationSeconds: elapsed,
            tabSwitchCount: tabSwitchRef.current,
            cheatEvents: cheatEventsRef.current,
            deviceInfo: latestDevice,
            accessPassword,
            startedAt: startedAtRef.current,
          },
        }
      );
      localStorage.removeItem(draftStorageKey);
      localStorage.removeItem(flagStorageKey);
      navigate(`/exam/report/${res.submission.id}`, {
        state: autoReason ? { notice: autoReason } : undefined,
      });
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : '交卷失败');
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const handleStartExam = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!exam || !participantName.trim() || starting) return;
    setLoadError('');
    const currentDevice = inspectWebEnvironment();
    setDeviceInfo(currentDevice);

    if (exam.blockEmulator && (currentDevice.isEmulator || currentDevice.isVirtualSpace)) {
      setLoadError(
        `检测到当前处于虚拟机、模拟器或自动化测试环境（${currentDevice.reasons?.join('；') || '环境异常'}），本场考试禁止该环境参考。`
      );
      return;
    }

    setStarting(true);
    try {
      const initEvents: CheatEventItem[] = currentDevice.isMultiWindow
        ? [
            {
              type: 'small_window',
              detail: '开考时处于非全屏小窗/分屏状态',
              timestamp: new Date().toISOString(),
            },
          ]
        : [];
      const res = await apiFetch<{
        sessionId: string;
        startedAt: string;
        effectiveDurationSeconds: number;
      }>(`/api/exams/join/${shareCode}/start`, {
        method: 'POST',
        json: {
          participantName: participantName.trim(),
          participantIdentifier: participantIdentifier.trim(),
          accessPassword,
          deviceInfo: currentDevice,
          cheatEvents: initEvents,
        },
      });
      startedAtRef.current = res.startedAt;
      setSessionId(res.sessionId);
      setCheatEvents(initEvents);
      const eff = Math.max(10, res.effectiveDurationSeconds || exam.durationMinutes * 60);
      setTotalExamSeconds(eff);
      setSecondsLeft(eff);
      setStarted(true);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : '开考校验失败');
    } finally {
      setStarting(false);
    }
  };

  // 倒计时器
  useEffect(() => {
    if (!started || submitting) return;
    const timer = window.setInterval(() => {
      setSecondsLeft((prev) => {
        if (prev <= 1) {
          window.clearInterval(timer);
          void submitExam('考试倒计时结束，系统已自动交卷');
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [started, submitting]);

  // 全面防作弊监测（个人自测开启 strictAntiCheat=false 时自动跳过）
  useEffect(() => {
    if (!started || !exam || exam.strictAntiCheat === false) return;
    const detach = attachWebAntiCheatMonitor({
      strictAntiCheat: exam.strictAntiCheat !== false,
      onViolation: (ev) => {
        setCheatEvents((prev) => [...prev.slice(-99), ev]);
        setTabSwitchCount((prev) => {
          const next = prev + 1;
          const limitText =
            exam.maxTabSwitches > 0
              ? `（累计违规 ${next} / ${exam.maxTabSwitches} 次${exam.autoSubmitOnCheat !== false ? '，超限将自动交卷' : ''}）`
              : `（累计违规 ${next} 次）`;
          setTabWarningMsg(`风控警示：${ev.detail} ${limitText}`);
          if (
            exam.autoSubmitOnCheat !== false &&
            exam.maxTabSwitches > 0 &&
            next >= exam.maxTabSwitches
          ) {
            void submitExam('切屏/小窗/失焦违规次数达到上限，系统已自动强制交卷');
          }
          return next;
        });
      },
    });
    return detach;
  }, [started, exam]);

  // 实时心跳同步答案 & 检测组织者主动终结 / 到时自动收卷
  useEffect(() => {
    if (!started || !sessionId || !exam) return;
    const sendHeartbeat = async () => {
      if (submittingRef.current) return;
      try {
        const res = await apiFetch<{
          examStatus: string;
          terminated: boolean;
          forceSubmitted?: boolean;
          submissionId?: string | null;
          remainingServerSeconds?: number;
        }>(`/api/exams/join/${shareCode}/heartbeat`, {
          method: 'POST',
          json: {
            sessionId,
            answers: answersRef.current,
            tabSwitchCount: tabSwitchRef.current,
            cheatEvents: cheatEventsRef.current,
            deviceInfo: inspectWebEnvironment(),
          },
        });

        if (res.terminated) {
          localStorage.removeItem(draftStorageKey);
          if (res.submissionId) {
            navigate(`/exam/report/${res.submissionId}`, {
              state: {
                notice:
                  res.examStatus === 'expired'
                    ? '本场考试已达截止时间，系统已按最新作答自动收卷'
                    : '组织者已主动终结本场考试，系统已按你当前作答自动收卷',
              },
            });
          } else {
            void submitExam('本场考试已由组织者主动终结，系统自动交卷');
          }
          return;
        }

        if (typeof res.remainingServerSeconds === 'number') {
          setSecondsLeft((prev) => Math.min(prev, res.remainingServerSeconds!));
        }
      } catch {
        // 网络抖动时容错跳过本次心跳
      }
    };

    const timer = window.setInterval(() => {
      void sendHeartbeat();
    }, 6000);
    return () => window.clearInterval(timer);
  }, [started, sessionId, exam, shareCode]);

  const clearAutoNextTimer = () => {
    if (autoNextTimerRef.current !== null) {
      window.clearTimeout(autoNextTimerRef.current);
      autoNextTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => clearAutoNextTimer();
  }, []);

  useEffect(() => {
    if (!started || viewMode !== 'single') return;
    const onKeyDown = (ev: KeyboardEvent) => {
      const tag = (document.activeElement as HTMLElement | null)?.tagName || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (ev.key === 'ArrowLeft') {
        clearAutoNextTimer();
        setCurrentIndex((i) => Math.max(0, i - 1));
      } else if (ev.key === 'ArrowRight') {
        clearAutoNextTimer();
        setCurrentIndex((i) => Math.min(Math.max(0, questions.length - 1), i + 1));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [started, viewMode, questions.length]);

  const updateAnswer = (qid: string, val: string, qType?: QuestionType, qIndex?: number) => {
    setAnswers((prev) => {
      const next = { ...prev, [qid]: val };
      try {
        localStorage.setItem(draftStorageKey, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });

    if (
      viewMode === 'single' &&
      autoNext &&
      (qType === 'single' || qType === 'boolean') &&
      val.trim() &&
      typeof qIndex === 'number' &&
      qIndex < questions.length - 1
    ) {
      clearAutoNextTimer();
      autoNextTimerRef.current = window.setTimeout(() => {
        setCurrentIndex((prevIdx) =>
          prevIdx === qIndex ? Math.min(questions.length - 1, qIndex + 1) : prevIdx
        );
      }, 320);
    }
  };

  const toggleMultiOption = (qid: string, optKey: string) => {
    const cur = answers[qid] || '';
    const set = new Set(cur.split('').filter(Boolean));
    if (set.has(optKey)) set.delete(optKey);
    else set.add(optKey);
    updateAnswer(qid, Array.from(set).sort().join(''));
  };

  const groupedByType = useMemo(() => {
    const map = new Map<QuestionType, Array<{ question: SanitizedQuestion; globalIndex: number }>>();
    questions.forEach((q, idx) => {
      const arr = map.get(q.type) || [];
      arr.push({ question: q, globalIndex: idx });
      map.set(q.type, arr);
    });
    return TYPE_ORDER.filter((t) => map.has(t)).map((t, sectionIdx) => ({
      type: t,
      label: QUESTION_TYPE_LABELS[t] || t,
      numeral: CHINESE_NUMERALS[sectionIdx] || `${sectionIdx + 1}`,
      items: map.get(t)!,
    }));
  }, [questions]);

  const formatTimer = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  if (loading) {
    return <div className="py-24 text-center text-sm text-slate-500">正在加载考场信息...</div>;
  }

  if (loadError && !exam) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F6F8FB] px-4">
        <Card className="w-full max-w-md text-center" padding="lg">
          <AlertTriangle className="mx-auto h-10 w-10 text-rose-500" />
          <p className="mt-3 text-sm font-semibold text-rose-700">{loadError}</p>
          <Button className="mt-5" onClick={() => navigate('/')}>
            返回首页
          </Button>
        </Card>
      </div>
    );
  }

  if (!exam) return null;

  if (requiresPassword) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F6F8FB] px-4">
        <Card className="w-full max-w-md" padding="lg">
          <Badge tone="brand">
            <Lock className="h-3 w-3" /> 考场口令验证
          </Badge>
          <h1 className="mt-3 text-lg font-bold text-slate-900">{exam.title}</h1>
          <p className="mt-1 text-xs text-slate-600">本场考试由 {exam.creatorName} 发布，请输入口令进入</p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void fetchPaper(accessPassword);
            }}
            className="mt-4 space-y-3"
          >
            <input
              type="password"
              required
              value={accessPassword}
              onChange={(e) => setAccessPassword(e.target.value)}
              placeholder="请输入考试入场口令"
              className={INPUT_CLS}
            />
            <Button type="submit" size="lg" className="w-full">
              验证口令并进入
            </Button>
          </form>
        </Card>
      </div>
    );
  }

  if (requiresLogin) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F6F8FB] px-4">
        <Card className="w-full max-w-md text-center" padding="lg">
          <Lock className="mx-auto h-10 w-10 text-amber-500" />
          <h1 className="mt-3 text-lg font-bold text-slate-900">{exam.title}</h1>
          <p className="mt-1.5 text-xs text-slate-600">本场考试要求登录后实名参试</p>
          <Button className="mt-5" onClick={() => navigate('/auth')}>
            去登录账号
          </Button>
        </Card>
      </div>
    );
  }

  if (!started) {
    const blockedState =
      exam.status !== 'active'
        ? '本场考试当前已被发起者终结或关闭，无法开始作答。'
        : exam.notStarted
          ? `考试尚未开始，开考时间为 ${new Date(exam.startsAt!).toLocaleString()}`
          : exam.expired
            ? `考试已超过截止时间（${new Date(exam.endsAt!).toLocaleString()}），无法入场。`
            : '';

    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F6F8FB] px-4 py-10">
        <Card className="w-full max-w-lg rounded-2xl shadow-card-hover" padding="lg">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="brand">考场分享码：{exam.shareCode}</Badge>
            {exam.examType === 'mock' && (
              <Badge tone="success">个人自测模式 · 交卷即出分与解析</Badge>
            )}
            {exam.blockEmulator && (
              <Badge tone="danger">
                <ShieldCheck className="h-3 w-3" /> 禁止虚拟机/模拟器
              </Badge>
            )}
          </div>
          <h1 className="mt-3 text-2xl font-bold text-slate-900">{exam.title}</h1>
          {exam.description && <p className="mt-2 text-sm text-slate-600">{exam.description}</p>}

          <div className="mt-5 grid grid-cols-2 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs sm:grid-cols-4">
            <div>
              <div className="text-slate-500">总题量</div>
              <div className="mt-0.5 text-sm font-bold text-slate-900 tabular-nums">
                {exam.questionCount} 题
              </div>
            </div>
            <div>
              <div className="text-slate-500">考试时长</div>
              <div className="mt-0.5 text-sm font-bold text-slate-900 tabular-nums">
                {exam.durationMinutes} 分钟
              </div>
            </div>
            <div>
              <div className="text-slate-500">总分/及格</div>
              <div className="mt-0.5 text-sm font-bold text-slate-900 tabular-nums">
                {exam.totalScore} / {exam.passScore}
              </div>
            </div>
            <div>
              <div className="text-slate-500">防切屏/小窗</div>
              <div className="mt-0.5 text-sm font-bold text-rose-600 tabular-nums">
                {exam.maxTabSwitches > 0 ? `限 ${exam.maxTabSwitches} 次` : '仅记录'}
              </div>
            </div>
          </div>

          {(exam.startsAt || exam.endsAt) && (
            <div className="mt-3 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-600">
              {exam.startsAt && <div>开考时间：{new Date(exam.startsAt).toLocaleString()}</div>}
              {exam.endsAt && <div>截止收卷：{new Date(exam.endsAt).toLocaleString()}</div>}
            </div>
          )}

          {exam.strictAntiCheat !== false && (
            <Alert tone="info" className="mt-3 text-xs">
              已启用严厉监考：离开考场、切换标签页、开启小窗/分屏、窗口失焦或调出开发者工具均会实时记录并同步至组织者。
            </Alert>
          )}

          {exam.strictAntiCheat !== false && deviceInfo.isEmulator && (
            <Alert tone="warning" className="mt-3 text-xs">
              当前浏览器疑似运行在虚拟化/自动化环境：{deviceInfo.reasons?.join('；')}
            </Alert>
          )}

          {loadError && (
            <Alert tone="error" className="mt-3">
              {loadError}
            </Alert>
          )}

          {blockedState ? (
            <Alert tone="error" className="mt-5">
              {blockedState}
            </Alert>
          ) : (
            <form onSubmit={handleStartExam} className="mt-5 space-y-3">
              <div>
                <label className={LABEL_CLS}>考生姓名（必填）</label>
                <input
                  type="text"
                  required
                  value={participantName}
                  onChange={(e) => setParticipantName(e.target.value)}
                  placeholder="请输入您的姓名"
                  className={INPUT_CLS}
                />
              </div>
              <div>
                <label className={LABEL_CLS}>学号 / 工号 / 部门（可选）</label>
                <input
                  type="text"
                  value={participantIdentifier}
                  onChange={(e) => setParticipantIdentifier(e.target.value)}
                  placeholder="便于成绩排行榜区分同名人员"
                  className={INPUT_CLS}
                />
              </div>
              <Button type="submit" size="lg" loading={starting} className="mt-2 w-full">
                {exam.examType === 'mock' && exam.strictAntiCheat === false
                  ? '立即开始自测'
                  : '我已确认考试纪律，立即开始答题计时'}
              </Button>
            </form>
          )}
        </Card>
      </div>
    );
  }

  const answeredCount = questions.filter((q) => Boolean((answers[q.questionId] || '').trim())).length;
  const safeCurrentIndex = Math.min(Math.max(0, currentIndex), Math.max(0, questions.length - 1));
  const currentQuestion = questions[safeCurrentIndex];

  const flaggedCount = questions.filter((q) => flaggedIds[q.questionId]).length;
  const unansweredCount = questions.length - answeredCount;

  const jumpToFirstPending = () => {
    const target =
      questions.findIndex((q) => !(answers[q.questionId] || '').trim()) >= 0
        ? questions.findIndex((q) => !(answers[q.questionId] || '').trim())
        : questions.findIndex((q) => flaggedIds[q.questionId]);
    setShowSubmitModal(false);
    if (target >= 0) handleJumpToQuestion(target, questions[target].questionId);
  };

  const handleJumpToQuestion = (idx: number, qid: string) => {
    clearAutoNextTimer();
    setCurrentIndex(idx);
    setShowMobileProgress(false);
    if (viewMode === 'paper') {
      window.setTimeout(() => {
        document.getElementById(`exam-q-${qid}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 40);
    }
  };

  const renderQuestionCard = (q: SanitizedQuestion, idx: number, showAnchor = false) => {
    const curVal = answers[q.questionId] || '';
    const subtype = resolveQuestionSubtype({ type: q.type, stem: q.stem });
    const isFlagged = Boolean(flaggedIds[q.questionId]);
    const slotCount =
      q.type === 'fill'
        ? Math.max(
            countStemBlankSlots(q.stem),
            ...Array.from(q.stem.matchAll(/第\s*(\d+)\s*空/g)).map((m) => Number(m[1])),
            1
          )
        : 1;
    const multiBlank = q.type === 'fill' && (slotCount > 1 || subtype === 'code_fill');
    const blankHints = multiBlank ? extractCodeBlankHints(q.stem, slotCount) : [];
    const blankVals = multiBlank
      ? Array.from({ length: slotCount }, (_, i) => curVal.split('|')[i] ?? '')
      : [];
    const useWorkbench = q.type === 'short' && subtype === 'program' && !textModeIds[q.questionId];
    return (
      <Card
        key={q.questionId}
        id={showAnchor ? `exam-q-${q.questionId}` : undefined}
        className="scroll-mt-24 rounded-2xl"
      >
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <span className="text-xs font-bold text-slate-600 tabular-nums">第 {idx + 1} 题</span>
          <Badge tone="brand">{getQuestionDisplayTypeLabel({ type: q.type, stem: q.stem })}</Badge>
          <Badge tone="neutral">{q.score} 分</Badge>
          {q.chapterTitle && <Badge tone="neutral">{q.chapterTitle}</Badge>}
          <button
            type="button"
            onClick={() => toggleFlag(q.questionId)}
            className={`ml-auto inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-semibold transition ${
              isFlagged
                ? 'border-amber-400 bg-amber-50 text-amber-700'
                : 'border-slate-200 bg-white text-slate-500 hover:border-amber-300'
            }`}
          >
            <Flag className="h-3 w-3" />
            {isFlagged ? '已存疑' : '标记存疑'}
          </button>
          {curVal.trim() && <CheckCircle2 className="h-4 w-4 text-emerald-600" />}
        </div>

        <RichCodeText
          text={q.stem}
          className="mb-4 text-sm font-medium leading-relaxed text-slate-900 sm:text-base"
        />

        {q.options.length > 0 && (
          <div className="space-y-2">
            {q.options.map((opt, optIdx) => {
              const isSelected =
                q.type === 'multiple' ? curVal.includes(opt.key) : curVal === opt.key;
              const displayKey = q.type === 'boolean' ? opt.key : DISPLAY_LETTERS[optIdx] || opt.key;
              return (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() =>
                    q.type === 'multiple'
                      ? toggleMultiOption(q.questionId, opt.key)
                      : updateAnswer(q.questionId, opt.key, q.type, idx)
                  }
                  className={`flex w-full items-start gap-3 rounded-lg border p-3 text-left text-sm transition ${
                    isSelected
                      ? 'border-brand-600 bg-brand-50 font-medium text-brand-950'
                      : 'border-slate-200 bg-white text-slate-800 hover:bg-slate-50'
                  }`}
                >
                  <span
                    className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md border text-xs font-bold ${
                      isSelected
                        ? 'border-brand-600 bg-brand-600 text-white'
                        : 'border-slate-300 bg-slate-50 text-slate-700'
                    }`}
                  >
                    {displayKey}
                  </span>
                  <RichCodeText text={opt.content} inline className="flex-1" />
                </button>
              );
            })}
          </div>
        )}

        {q.type === 'fill' && !multiBlank && (
          <input
            type="text"
            value={curVal}
            onChange={(e) => updateAnswer(q.questionId, e.target.value, q.type, idx)}
            placeholder="请输入填空答案（若有多空请用 | 分隔）"
            className={INPUT_CLS}
          />
        )}

        {q.type === 'fill' && multiBlank && (
          <div className="space-y-2">
            {blankVals.map((v, bi) => (
              <div key={bi} className="space-y-0.5">
                {blankHints[bi] && (
                  <div className="pl-1 text-[11px] text-slate-500">
                    第 {bi + 1} 空提示：{blankHints[bi]}
                  </div>
                )}
                <div className="flex items-center gap-2">
                  <span className="w-14 shrink-0 text-xs font-semibold text-slate-600">
                    第 {bi + 1} 空
                  </span>
                  <input
                    type="text"
                    value={v}
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck={false}
                    onChange={(e) => {
                      const next = [...blankVals];
                      next[bi] = e.target.value;
                      const joined = next.every((x) => !x.trim()) ? '' : next.join('|');
                      updateAnswer(q.questionId, joined, q.type, idx);
                    }}
                    className={`${INPUT_CLS} flex-1 font-mono text-[13px]`}
                  />
                </div>
              </div>
            ))}
          </div>
        )}

        {q.type === 'short' && useWorkbench && (
          <div className="space-y-2">
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setTextModeIds((p) => ({ ...p, [q.questionId]: true }))}
                className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-brand-600"
              >
                <Code2 className="h-3 w-3" />
                切换为纯文本作答
              </button>
            </div>
            <OjWorkbench
              key={q.questionId}
              problem={{
                id: q.questionId,
                title: q.stem.split('\n')[0] || '程序设计题',
                stem: q.stem,
                answer: '',
                subtypeLabel: '程序设计题',
              }}
              initialCode={curVal || undefined}
              mode="exam"
              onCodeChange={(code) => updateAnswer(q.questionId, code, q.type, idx)}
              onJudged={(_res, code) => updateAnswer(q.questionId, code, q.type, idx)}
            />
          </div>
        )}

        {q.type === 'short' && !useWorkbench && (
          <textarea
            rows={subtype === 'program' ? 10 : 4}
            value={curVal}
            autoCapitalize={subtype === 'program' ? 'off' : undefined}
            spellCheck={subtype === 'program' ? false : undefined}
            onChange={(e) => updateAnswer(q.questionId, e.target.value, q.type, idx)}
            placeholder="请输入简答题作答内容..."
            className={`${TEXTAREA_CLS} ${subtype === 'program' ? 'font-mono text-[13px]' : ''}`}
          />
        )}
      </Card>
    );
  };

  const renderProgressBody = () => {
    const pct = questions.length > 0 ? Math.round((answeredCount / questions.length) * 100) : 0;
    return (
      <div className="space-y-4">
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs tabular-nums">
            <span className="font-bold text-slate-800">答题进度</span>
            <span className="font-semibold text-brand-700">
              {answeredCount} / {questions.length} ({pct}%)
            </span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-slate-200">
            <div
              className="h-full rounded-full bg-brand-600 transition-all"
              style={{ width: `${pct}%` }}
            />
          </div>
          {viewMode === 'single' && (
            <label className="flex cursor-pointer items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 text-[11px] font-medium text-slate-700">
              <span>单选/判断作答后自动下一题</span>
              <input
                type="checkbox"
                checked={autoNext}
                onChange={(e) => setAutoNext(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-brand-600"
              />
            </label>
          )}
        </div>

        <div className="space-y-3">
          {groupedByType.map((grp) => {
            const grpAnswered = grp.items.filter((x) =>
              Boolean((answers[x.question.questionId] || '').trim())
            ).length;
            return (
              <div key={grp.type} className="space-y-1.5">
                <div className="flex items-center justify-between text-[11px] font-bold text-slate-600">
                  <span>
                    {grp.numeral}、{grp.label}
                  </span>
                  <span className="tabular-nums text-slate-500">
                    {grpAnswered}/{grp.items.length}
                  </span>
                </div>
                <div className="grid grid-cols-5 gap-1.5">
                  {grp.items.map(({ question, globalIndex }) => {
                    const isAns = Boolean((answers[question.questionId] || '').trim());
                    const isCur = viewMode === 'single' && globalIndex === safeCurrentIndex;
                    const isFlag = Boolean(flaggedIds[question.questionId]);
                    return (
                      <button
                        key={question.questionId}
                        type="button"
                        onClick={() => handleJumpToQuestion(globalIndex, question.questionId)}
                        className={`relative h-8 rounded-lg border text-xs font-bold tabular-nums transition ${
                          isCur
                            ? 'border-brand-600 bg-brand-600 text-white shadow-xs'
                            : isAns
                              ? 'border-emerald-300 bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                              : 'border-slate-200 bg-white text-slate-600 hover:border-brand-300'
                        }`}
                      >
                        {globalIndex + 1}
                        {isFlag && (
                          <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full border border-white bg-amber-500" />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <div className="min-h-screen bg-[#F6F8FB] pb-20">
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2.5 px-4 py-2.5 sm:py-3">
          <div className="min-w-0">
            <div className="truncate text-sm font-bold text-slate-900">{exam.title}</div>
            <div className="text-xs text-slate-600 tabular-nums">
              考生：{participantName} · 已答 {answeredCount} / {questions.length} 题
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* 单题做题 / 整卷预览 切换 */}
            <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => {
                  clearAutoNextTimer();
                  setViewMode('single');
                }}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-semibold transition ${
                  viewMode === 'single'
                    ? 'bg-white text-brand-700 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <ListChecks className="h-3.5 w-3.5" />
                单题做题
              </button>
              <button
                type="button"
                onClick={() => {
                  clearAutoNextTimer();
                  setViewMode('paper');
                }}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-semibold transition ${
                  viewMode === 'paper'
                    ? 'bg-white text-brand-700 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <FileText className="h-3.5 w-3.5" />
                整卷预览
              </button>
            </div>

            <button
              type="button"
              onClick={() => setShowMobileProgress(true)}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-700 hover:border-brand-300 lg:hidden"
            >
              <LayoutGrid className="h-3.5 w-3.5 text-brand-600" />
              <span>
                答题卡 {answeredCount}/{questions.length}
              </span>
            </button>

            {tabSwitchCount > 0 && (
              <Badge tone="danger">
                <ShieldAlert className="h-3 w-3" /> 异常 {tabSwitchCount}
              </Badge>
            )}
            <div
              className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 font-mono text-xs font-bold tabular-nums sm:h-9 sm:px-3 sm:text-sm ${
                secondsLeft < 300
                  ? 'border-rose-200 bg-rose-50 text-rose-700'
                  : 'border-slate-200 bg-slate-100 text-slate-900'
              }`}
            >
              <Clock className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
              {formatTimer(secondsLeft)}
            </div>
            <Button
              size="sm"
              variant="success"
              loading={submitting}
              icon={!submitting ? <Send className="h-3.5 w-3.5" /> : undefined}
              onClick={() => setShowSubmitModal(true)}
            >
              交卷
            </Button>
          </div>
        </div>

        {tabWarningMsg && (
          <div className="flex items-center justify-center gap-3 bg-rose-600 px-4 py-1.5 text-xs font-semibold text-white">
            <span>{tabWarningMsg}</span>
            <button type="button" onClick={() => setTabWarningMsg('')} className="underline">
              知道了
            </button>
          </div>
        )}
      </header>

      <div className="mx-auto mt-5 grid max-w-6xl grid-cols-1 gap-6 px-4 lg:grid-cols-[1fr_290px]">
        {/* 主答题区 */}
        <div className="min-w-0 space-y-4">
          {loadError && <Alert tone="error">{loadError}</Alert>}

          {viewMode === 'single' ? (
            currentQuestion ? (
              <>
                {renderQuestionCard(currentQuestion, safeCurrentIndex, false)}

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <Button
                    variant="secondary"
                    disabled={safeCurrentIndex === 0}
                    icon={<ArrowLeft className="h-4 w-4" />}
                    onClick={() => {
                      clearAutoNextTimer();
                      setCurrentIndex((i) => Math.max(0, i - 1));
                    }}
                  >
                    上一题
                  </Button>

                  <span className="text-xs font-semibold text-slate-500 tabular-nums">
                    第 {safeCurrentIndex + 1} / {questions.length} 题 ·{' '}
                    {QUESTION_TYPE_LABELS[currentQuestion.type]}
                  </span>

                  {safeCurrentIndex < questions.length - 1 ? (
                    <Button
                      variant="primary"
                      onClick={() => {
                        clearAutoNextTimer();
                        setCurrentIndex((i) => Math.min(questions.length - 1, i + 1));
                      }}
                    >
                      下一题
                      <ArrowRight className="h-4 w-4" />
                    </Button>
                  ) : (
                    <Button
                      variant="success"
                      loading={submitting}
                      icon={!submitting ? <Send className="h-4 w-4" /> : undefined}
                      onClick={() => {
                        if (
                          window.confirm(
                            `当前已答 ${answeredCount}/${questions.length} 题，确认提交试卷？`
                          )
                        ) {
                          void submitExam();
                        }
                      }}
                    >
                      完成并交卷
                    </Button>
                  )}
                </div>
              </>
            ) : null
          ) : (
            <div className="space-y-5">
              {groupedByType.map((grp) => (
                <div key={grp.type} className="space-y-3">
                  <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-white px-4 py-2.5">
                    <span className="text-sm font-bold text-slate-800">
                      {grp.numeral}、{grp.label}
                    </span>
                    <span className="text-xs text-slate-500 tabular-nums">
                      共 {grp.items.length} 题
                    </span>
                  </div>
                  {grp.items.map(({ question, globalIndex }) =>
                    renderQuestionCard(question, globalIndex, true)
                  )}
                </div>
              ))}

              <div className="flex justify-center pt-4">
                <Button
                  size="lg"
                  variant="success"
                  loading={submitting}
                  icon={!submitting ? <Send className="h-4 w-4" /> : undefined}
                  onClick={() => setShowSubmitModal(true)}
                >
                  提交试卷并查看成绩报告
                </Button>
              </div>
            </div>
          )}
        </div>

        {/* 桌面端右侧进度预览答题卡 */}
        <aside className="hidden lg:block lg:sticky lg:top-20 lg:self-start">
          <Card padding="sm" className="rounded-2xl">
            <div className="mb-3 flex items-center justify-between border-b border-slate-100 pb-2.5">
              <div className="flex items-center gap-1.5 text-sm font-bold text-slate-900">
                <LayoutGrid className="h-4 w-4 text-brand-600" />
                <span>考场答题卡（按题型）</span>
              </div>
            </div>
            {renderProgressBody()}
          </Card>
        </aside>
      </div>

      <Modal open={showSubmitModal} onClose={() => setShowSubmitModal(false)} title="确认交卷">
        <div className="space-y-3 text-sm">
          <div className="grid grid-cols-3 gap-2 text-center text-xs">
            <div className="rounded-lg bg-emerald-50 p-2 text-emerald-700">
              <div className="text-lg font-bold tabular-nums">{answeredCount}</div>已答
            </div>
            <div className="rounded-lg bg-rose-50 p-2 text-rose-700">
              <div className="text-lg font-bold tabular-nums">{unansweredCount}</div>未答
            </div>
            <div className="rounded-lg bg-amber-50 p-2 text-amber-700">
              <div className="text-lg font-bold tabular-nums">{flaggedCount}</div>标记存疑
            </div>
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            {(unansweredCount > 0 || flaggedCount > 0) && (
              <Button variant="secondary" onClick={jumpToFirstPending}>
                去检查未答/存疑题
              </Button>
            )}
            <Button
              variant="success"
              loading={submitting}
              onClick={() => {
                setShowSubmitModal(false);
                void submitExam();
              }}
            >
              确认交卷
            </Button>
          </div>
        </div>
      </Modal>

      {/* 移动端弹出分组进度抽屉 */}
      {showMobileProgress && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/50 lg:hidden"
          onClick={() => setShowMobileProgress(false)}
        >
          <div
            className="max-h-[82vh] w-full overflow-y-auto rounded-t-2xl bg-white p-4 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between border-b border-slate-100 pb-2.5">
              <div className="flex items-center gap-1.5 text-sm font-bold text-slate-900">
                <LayoutGrid className="h-4 w-4 text-brand-600" />
                <span>考场答题卡（按题型）</span>
              </div>
              <button
                type="button"
                onClick={() => setShowMobileProgress(false)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {renderProgressBody()}
          </div>
        </div>
      )}
    </div>
  );
};
