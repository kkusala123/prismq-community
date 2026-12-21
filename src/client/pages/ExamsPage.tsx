import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Plus,
  ClipboardCheck,
  Copy,
  BarChart3,
  Play,
  Trash2,
  Check,
  Lock,
  Unlock,
  Sparkles,
  QrCode,
  OctagonX,
  Download,
  ShieldCheck,
  Globe,
  Trophy,
  Zap,
} from 'lucide-react';
import {
  QUESTION_TYPE_LABELS,
  type BankStatsSummary,
  type ExamAssemblyMeta,
  type ExamAssemblyStrategy,
  type ExamLeaderboardResponse,
  type ExamQuickPresetConfig,
  type ExamSubmissionItem,
  type ExamSummary,
  type QuestionBankSummary,
  type QuestionType,
} from '../../shared/types.js';
import { extractShareCode } from '../../shared/shareCode.js';

const STRATEGY_OPTIONS: Array<{
  value: ExamAssemblyStrategy;
  label: string;
  desc: string;
}> = [
  { value: 'balanced', label: '难度均衡（3:5:2）', desc: '30% 简单 + 50% 中等 + 20% 偏难' },
  { value: 'easy_first', label: '基础递进（6:3:1）', desc: '60% 简单 + 30% 中等 + 10% 偏难' },
  { value: 'hard_focus', label: '攻坚拔高（1.5:3.5:5）', desc: '15% 简单 + 35% 中等 + 50% 偏难' },
  { value: 'high_star', label: '高星核心题优先', desc: '优先抽取 AI/人工高星级重点题' },
  { value: 'custom_ratio', label: '自定义难易比', desc: '自由设置简单 / 中等 / 偏难配比' },
  { value: 'random', label: '完全随机抽取', desc: '全库等概率随机抽取' },
];

const STRATEGY_BADGE_MAP: Record<ExamAssemblyStrategy, string> = {
  balanced: '难度均衡 3:5:2',
  easy_first: '基础递进 6:3:1',
  hard_focus: '攻坚拔高',
  high_star: '高星核心精选',
  custom_ratio: '自定义配比',
  random: '随机组卷',
};
import { apiFetch } from '../lib/api';
import { useAuth } from '../lib/auth';
import { readViewCache, writeViewCache } from '../lib/viewCache';
import { SelfTestModal } from '../components/SelfTestModal';
import {
  KsbMobileCard,
  KsbMobileFab,
  KsbMobilePill,
  KsbMobilePrimaryButton,
  KsbMobileSecondaryButton,
  KsbMobileSegmented,
  KsbMobileSkeletonCard,
} from '../components/MobileNativeKit';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardHeader,
  EmptyState,
  INPUT_CLS,
  LABEL_CLS,
  Modal,
  PageHeader,
  SELECT_CLS,
} from '../components/ui';

export const ExamsPage: React.FC = () => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const initialBankId = searchParams.get('createFromBank') || '';

  interface ExamsOverviewCache {
    exams: ExamSummary[];
    submissions: ExamSubmissionItem[];
    banks: QuestionBankSummary[];
    presets: ExamQuickPresetConfig[];
  }
  const initialExamsCache = readViewCache<ExamsOverviewCache>(user?.id, 'exams:overview');
  const [exams, setExams] = useState<ExamSummary[]>(() => initialExamsCache?.exams ?? []);
  const [submissions, setSubmissions] = useState<ExamSubmissionItem[]>(
    () => initialExamsCache?.submissions ?? []
  );
  const [banks, setBanks] = useState<QuestionBankSummary[]>(() => initialExamsCache?.banks ?? []);
  const [presets, setPresets] = useState<ExamQuickPresetConfig[]>(
    () => initialExamsCache?.presets ?? []
  );
  const [mobileExamTab, setMobileExamTab] = useState<'active' | 'submissions'>('active');
  const [loading, setLoading] = useState(() => !initialExamsCache);
  const [copiedCode, setCopiedCode] = useState('');

  // 一键配置考试状态（最多按一下）
  const [quickBankId, setQuickBankId] = useState<string>('all');
  const [quickCreatingKey, setQuickCreatingKey] = useState<string>('');
  const [quickError, setQuickError] = useState('');
  const [quickCreatedNotice, setQuickCreatedNotice] = useState<{
    title: string;
    shareCode: string;
    questionCount: number;
    durationMinutes: number;
  } | null>(null);

  // 全服排行榜弹窗
  const [leaderboardModal, setLeaderboardModal] = useState<ExamLeaderboardResponse | null>(null);
  const [leaderboardLoading, setLeaderboardLoading] = useState(false);

  const [showCreate, setShowCreate] = useState(Boolean(initialBankId));
  const [bankId, setBankId] = useState(initialBankId || 'all');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [examType, setExamType] = useState<'mock' | 'published' | 'global'>(
    initialBankId ? 'published' : 'global'
  );
  const [totalQuestions, setTotalQuestions] = useState(20);
  const [useCustomCounts, setUseCustomCounts] = useState(false);
  const [counts, setCounts] = useState({ single: 10, multiple: 4, boolean: 4, fill: 2, short: 0 });
  const [strategy, setStrategy] = useState<ExamAssemblyStrategy>('balanced');
  const [difficultyRatio, setDifficultyRatio] = useState({ easy: 30, medium: 50, hard: 20 });
  const [minStarRating, setMinStarRating] = useState(0);
  const [selectedBankStats, setSelectedBankStats] = useState<BankStatsSummary | null>(null);
  const [assemblyPreview, setAssemblyPreview] = useState<{
    totalPicked: number;
    typeBreakdown: Record<QuestionType, number>;
    meta: ExamAssemblyMeta;
    warnings: string[];
  } | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [durationMinutes, setDurationMinutes] = useState(45);
  const [totalScore, setTotalScore] = useState(100);
  const [passScorePercent, setPassScorePercent] = useState(60);
  const [shuffleQuestions, setShuffleQuestions] = useState(true);
  const [shuffleOptions, setShuffleOptions] = useState(true);
  const [maxTabSwitches, setMaxTabSwitches] = useState(5);
  const [maxAttempts, setMaxAttempts] = useState(3);
  const [allowGuest, setAllowGuest] = useState(true);
  const [accessPassword, setAccessPassword] = useState('');
  const [startsAtInput, setStartsAtInput] = useState('');
  const [endsAtInput, setEndsAtInput] = useState('');
  const [blockEmulator, setBlockEmulator] = useState(false);
  const [strictAntiCheat, setStrictAntiCheat] = useState(true);
  const [autoSubmitOnCheat, setAutoSubmitOnCheat] = useState(true);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');

  const [qrModalExam, setQrModalExam] = useState<{
    examId: string;
    title: string;
    shareCode: string;
    shareUrl: string;
    qrDataUrl: string;
    wxacodeDataUrl?: string | null;
  } | null>(null);
  const [qrLoading, setQrLoading] = useState(false);
  const [qrCopied, setQrCopied] = useState(false);
  const [terminatingId, setTerminatingId] = useState('');

  const [joinInput, setJoinInput] = useState('');
  const initialSelfTestBank = searchParams.get('selfTestFromBank') || '';
  const [showSelfTest, setShowSelfTest] = useState(Boolean(initialSelfTestBank));

  const loadAll = async () => {
    const cached = readViewCache<ExamsOverviewCache>(user?.id, 'exams:overview');
    if (cached) {
      setExams(cached.exams);
      setSubmissions(cached.submissions);
      setBanks(cached.banks);
      if (cached.presets.length > 0) setPresets(cached.presets);
      setLoading(false);
    } else if (exams.length === 0) {
      setLoading(true);
    }
    try {
      const [examRes, bankRes, presetRes] = await Promise.all([
        apiFetch<{ exams: ExamSummary[]; submissions: ExamSubmissionItem[] }>('/api/exams'),
        apiFetch<{ banks: QuestionBankSummary[] }>('/api/banks?scope=all'),
        apiFetch<{ presets: ExamQuickPresetConfig[] }>('/api/exams/presets').catch(() => ({
          presets: [],
        })),
      ]);
      setExams(examRes.exams);
      setSubmissions(examRes.submissions);
      setBanks(bankRes.banks);
      const nextPresets = presetRes.presets.length > 0 ? presetRes.presets : presets;
      if (presetRes.presets.length > 0) {
        setPresets(presetRes.presets);
      }
      writeViewCache<ExamsOverviewCache>(user?.id, 'exams:overview', {
        exams: examRes.exams,
        submissions: examRes.submissions,
        banks: bankRes.banks,
        presets: nextPresets,
      });
      if (!bankId && bankRes.banks.length > 0 && examType !== 'global') {
        setBankId(bankRes.banks[0].id);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  useEffect(() => {
    if (!showCreate || !bankId || bankId === 'all') {
      setSelectedBankStats(null);
      return;
    }
    let cancelled = false;
    setAssemblyPreview(null);
    void apiFetch<{ stats?: BankStatsSummary }>(`/api/banks/${bankId}`)
      .then((res) => {
        if (!cancelled) setSelectedBankStats(res.stats ?? null);
      })
      .catch(() => {
        if (!cancelled) setSelectedBankStats(null);
      });
    return () => {
      cancelled = true;
    };
  }, [showCreate, bankId]);

  const handleQuickCreate = async (presetKey: string) => {
    setQuickError('');
    setQuickCreatedNotice(null);
    setQuickCreatingKey(presetKey);
    try {
      const res = await apiFetch<{
        id: string;
        title: string;
        examType: 'mock' | 'published' | 'global';
        isGlobal: boolean;
        shareCode: string;
        questionCount: number;
        durationMinutes: number;
      }>('/api/exams/quick-create', {
        method: 'POST',
        json: {
          preset: presetKey,
          ...(quickBankId && quickBankId !== 'all' ? { bankId: quickBankId } : {}),
        },
      });
      if (res.examType === 'mock') {
        navigate(`/exam/join/${res.shareCode}`);
        return;
      }
      setQuickCreatedNotice({
        title: res.title,
        shareCode: res.shareCode,
        questionCount: res.questionCount,
        durationMinutes: res.durationMinutes,
      });
      await loadAll();
    } catch (err) {
      setQuickError(err instanceof Error ? err.message : '一键配置考试失败');
    } finally {
      setQuickCreatingKey('');
    }
  };

  const handleOpenLeaderboard = async (examId: string) => {
    setLeaderboardLoading(true);
    try {
      const res = await apiFetch<ExamLeaderboardResponse>(`/api/exams/${examId}/leaderboard`);
      setLeaderboardModal(res);
    } catch (err) {
      window.alert(err instanceof Error ? err.message : '获取全服排行榜失败');
    } finally {
      setLeaderboardLoading(false);
    }
  };

  const applyPresetToForm = (preset: ExamQuickPresetConfig) => {
    setExamType(preset.examType);
    if (preset.examType === 'global') {
      setBankId('all');
    } else if ((!bankId || bankId === 'all') && banks.length > 0) {
      setBankId(banks[0].id);
    }
    const d = new Date();
    const dateLabel = `${d.getMonth() + 1}月${d.getDate()}日`;
    setTitle(
      preset.examType === 'global'
        ? `全服统考 · ${dateLabel} ${preset.label.replace(/^全服/, '')}`
        : `${dateLabel} ${preset.label}`
    );
    setUseCustomCounts(false);
    setTotalQuestions(preset.totalQuestions);
    setDurationMinutes(preset.durationMinutes);
    setStrategy(preset.strategy);
    setPassScorePercent(preset.passScorePercent);
    setMaxTabSwitches(preset.maxTabSwitches);
    setStrictAntiCheat(preset.strictAntiCheat);
    setBlockEmulator(preset.blockEmulator);
    setAssemblyPreview(null);
  };

  const handlePreviewAssembly = async () => {
    if (!bankId) return;
    setCreateError('');
    setPreviewLoading(true);
    try {
      const res = await apiFetch<{
        projected: {
          totalPicked: number;
          typeBreakdown: Record<QuestionType, number>;
          meta: ExamAssemblyMeta;
        };
        warnings: string[];
      }>('/api/exams/preview-assembly', {
        method: 'POST',
        json: {
          bankId,
          examType,
          isGlobal: examType === 'global',
          totalQuestions,
          ...(useCustomCounts ? { counts } : {}),
          strategy,
          ...(strategy === 'custom_ratio' ? { difficultyRatio } : {}),
          minStarRating,
        },
      });
      setAssemblyPreview({
        totalPicked: res.projected.totalPicked,
        typeBreakdown: res.projected.typeBreakdown,
        meta: res.projected.meta,
        warnings: res.warnings || [],
      });
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : '组卷预演失败');
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleCopyShareLink = async (shareCode: string) => {
    const url = `${window.location.origin}/s/${encodeURIComponent(shareCode)}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedCode(shareCode);
      setTimeout(() => setCopiedCode(''), 2000);
    } catch {
      window.prompt('复制考场直达短链分享给考生：', url);
    }
  };

  const handleCreateExam = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError('');
    setCreating(true);
    try {
      const res = await apiFetch<{ id: string; shareCode: string }>('/api/exams', {
        method: 'POST',
        json: {
          bankId,
          title: title.trim() || (examType === 'global' ? '全服在线统考' : '在线综合测评'),
          description: description.trim(),
          examType,
          isGlobal: examType === 'global',
          totalQuestions,
          ...(useCustomCounts ? { counts } : {}),
          strategy,
          ...(strategy === 'custom_ratio' ? { difficultyRatio } : {}),
          minStarRating,
          durationMinutes,
          totalScore,
          passScorePercent,
          shuffleQuestions,
          shuffleOptions,
          maxTabSwitches,
          maxAttempts,
          allowGuest,
          accessPassword: accessPassword.trim(),
          ...(startsAtInput ? { startsAt: new Date(startsAtInput).toISOString() } : {}),
          ...(endsAtInput ? { endsAt: new Date(endsAtInput).toISOString() } : {}),
          blockEmulator,
          strictAntiCheat,
          autoSubmitOnCheat,
        },
      });
      setShowCreate(false);
      setTitle('');
      setStartsAtInput('');
      setEndsAtInput('');
      if (examType === 'mock') {
        navigate(`/exam/join/${res.shareCode}`);
      } else {
        void loadAll();
      }
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : '创建考试失败');
    } finally {
      setCreating(false);
    }
  };

  const handleToggleStatus = async (exam: ExamSummary) => {
    const next = exam.status === 'active' ? 'closed' : 'active';
    await apiFetch(`/api/exams/${exam.id}/status`, { method: 'PUT', json: { status: next } });
    void loadAll();
  };

  const handleTerminateExam = async (exam: ExamSummary) => {
    if (
      !window.confirm(
        `确认立即终结「${exam.title}」吗？\n终结后考场将立即关闭，所有正在作答中的考生将按当前最新草稿自动结算成绩并交卷！`
      )
    ) {
      return;
    }
    setTerminatingId(exam.id);
    try {
      const res = await apiFetch<{ terminatedCount: number }>(
        `/api/exams/${exam.id}/terminate`,
        { method: 'POST' }
      );
      window.alert(
        res.terminatedCount > 0
          ? `考试已终结，已为 ${res.terminatedCount} 名在考考生自动结算交卷。`
          : '考试已终结并关闭入口。'
      );
      void loadAll();
    } finally {
      setTerminatingId('');
    }
  };

  const handleOpenQrModal = async (exam: ExamSummary) => {
    setQrLoading(true);
    setQrCopied(false);
    try {
      const res = await apiFetch<{
        examId: string;
        title: string;
        shareCode: string;
        shareUrl: string;
        qrDataUrl: string;
        wxacodeDataUrl?: string | null;
      }>(`/api/exams/${exam.id}/qrcode`);
      setQrModalExam(res);
    } finally {
      setQrLoading(false);
    }
  };

  const handleDeleteExam = async (exam: ExamSummary) => {
    if (!window.confirm(`确认删除试卷「${exam.title}」及其全部作答记录吗？`)) return;
    await apiFetch(`/api/exams/${exam.id}`, { method: 'DELETE' });
    void loadAll();
  };

  return (
    <div className="space-y-6">
      {/* ==================== 移动端经典原生考试中心 (< 768px) ==================== */}
      <div className="min-w-0 space-y-3 md:hidden">
        <KsbMobileSegmented
          items={[
            { key: 'active', label: `在线考场 (${exams.length})` },
            { key: 'submissions', label: `我的成绩 (${submissions.length})` },
          ]}
          selectedKey={mobileExamTab}
          onSelect={(k) => setMobileExamTab(k)}
        />

        {mobileExamTab === 'active' ? (
          <>
            {/* 全服考试 · 一键开考 */}
            <div className="w-full max-w-full min-w-0 overflow-hidden rounded-[20px] bg-[#EAF3FF]/85 p-[18px] dark:bg-[#0A2540]/85">
              <div className="flex min-w-0 items-center justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="text-[15px] font-bold text-[#1C1C1E] dark:text-white">
                    全服考试 · 一键开考
                  </div>
                  <div className="mt-0.5 text-[11px] text-[#636366] dark:text-[#AEAEB2]">
                    最多按一下，自动配好题量、时长与全服排行榜
                  </div>
                </div>
                <KsbMobilePill tone="brand">一键直发</KsbMobilePill>
              </div>

              <div className="mt-3">
                <select
                  value={quickBankId}
                  onChange={(e) => setQuickBankId(e.target.value)}
                  className="h-10 w-full rounded-[12px] border border-[#CCE3FF] bg-white px-3 text-[13px] text-[#1C1C1E] focus:outline-none dark:border-[#1B3B5F] dark:bg-[#1C1C1E] dark:text-white"
                >
                  <option value="all">抽题范围：自动选全服公共题池</option>
                  {banks.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.title} ({b.questionCount}题)
                    </option>
                  ))}
                </select>
              </div>

              <div className="mt-2.5 grid grid-cols-2 gap-2">
                {(presets.length > 0
                  ? presets
                  : [
                      { key: 'global_standard', label: '全服标准场', examType: 'global' as const },
                      { key: 'global_sprint', label: '全服极速冲刺', examType: 'global' as const },
                      { key: 'global_hard', label: '全服高难挑战', examType: 'global' as const },
                      { key: 'mock_quick', label: '个人模拟考', examType: 'mock' as const },
                    ]
                ).map((preset) => {
                  const isBusy = quickCreatingKey === preset.key;
                  const isGlobal = preset.examType === 'global';
                  return (
                    <button
                      key={preset.key}
                      type="button"
                      disabled={Boolean(quickCreatingKey)}
                      onClick={() => void handleQuickCreate(preset.key)}
                      className={`flex h-11 min-w-0 items-center justify-center truncate rounded-[14px] border px-2 text-[13px] font-semibold transition active:opacity-80 disabled:opacity-50 ${
                        isGlobal
                          ? 'border-[#007AFF] bg-white text-[#007AFF] dark:border-[#0A84FF] dark:bg-[#1C1C1E] dark:text-[#0A84FF]'
                          : 'border-[#FF9500] bg-white text-[#FF9500] dark:border-[#FF9F0A] dark:bg-[#1C1C1E] dark:text-[#FF9F0A]'
                      }`}
                    >
                      {isBusy ? '生成中...' : preset.label}
                    </button>
                  );
                })}
              </div>

              {quickError && (
                <div className="mt-2.5 rounded-[12px] bg-[#FFECEB] px-3 py-2 text-[12px] text-[#FF3B30] dark:bg-[#3A1210] dark:text-[#FF453A]">
                  {quickError}
                </div>
              )}

              {quickCreatedNotice && (
                <KsbMobilePrimaryButton
                  onClick={() => navigate(`/exam/join/${quickCreatedNotice.shareCode}`)}
                  className="mt-2.5 w-full"
                >
                  立即进入刚发布的全服考试 ({quickCreatedNotice.shareCode})
                </KsbMobilePrimaryButton>
              )}
            </div>

            {/* 自由自测组卷 */}
            <KsbMobileCard className="flex items-center justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="text-[14px] font-bold text-[#1C1C1E] dark:text-white">
                  自由自测组卷
                </div>
                <div className="mt-0.5 text-[11px] text-[#8E8E93]">
                  自由指定单选/多选/判断/填空等题数，交卷即出解析
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowSelfTest(true)}
                className="inline-flex h-10 shrink-0 items-center justify-center rounded-[14px] border border-[#FF9500] bg-[#FFF4E5]/60 px-3.5 text-[13px] font-semibold text-[#FF9500] active:opacity-80 dark:border-[#FF9F0A] dark:bg-[#382406]/60 dark:text-[#FF9F0A]"
              >
                自测组卷
              </button>
            </KsbMobileCard>

            {/* 凭考场分享码直接参试 */}
            <KsbMobileCard className="space-y-2.5">
              <div className="text-[14px] font-bold text-[#1C1C1E] dark:text-white">
                凭考场分享码直接参试
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const parsed = extractShareCode(joinInput);
                  if (parsed) navigate(`/exam/join/${encodeURIComponent(parsed)}`);
                }}
                className="flex items-center gap-2"
              >
                <input
                  type="text"
                  value={joinInput}
                  onChange={(e) => setJoinInput(e.target.value)}
                  placeholder="输入或粘贴分享码/链接/文案"
                  className="h-11 min-w-0 flex-1 rounded-[12px] bg-[#F2F2F7] px-3 text-[13px] uppercase text-[#1C1C1E] placeholder:text-[#8E8E93] focus:outline-none dark:bg-[#2C2C2E] dark:text-white"
                />
                <KsbMobilePrimaryButton
                  type="submit"
                  disabled={!extractShareCode(joinInput)}
                  className="h-11 px-4"
                >
                  进入考场
                </KsbMobilePrimaryButton>
              </form>
            </KsbMobileCard>

            {/* 考场列表 */}
            {loading && exams.length === 0 ? (
              <div className="space-y-3">
                <KsbMobileSkeletonCard heightClass="h-[156px]" />
                <KsbMobileSkeletonCard heightClass="h-[156px]" />
              </div>
            ) : exams.length === 0 ? (
              <KsbMobileCard className="py-10 text-center">
                <ClipboardCheck className="mx-auto h-10 w-10 text-[#8E8E93]" />
                <div className="mt-2 text-[15px] font-bold text-[#1C1C1E] dark:text-white">
                  暂无活跃考场
                </div>
                <p className="mt-1 text-[12px] text-[#636366] dark:text-[#AEAEB2]">
                  点击右下角 + 发起组织考试或模拟测验
                </p>
                <KsbMobilePrimaryButton onClick={() => setShowCreate(true)} className="mt-4">
                  发起考试 / 组卷
                </KsbMobilePrimaryButton>
              </KsbMobileCard>
            ) : (
              exams.map((ex) => {
                const isCreator = ex.creatorId === user?.id || user?.role === 'admin';
                const isGlobalExam = Boolean(ex.isGlobal) || ex.examType === 'global';
                return (
                  <KsbMobileCard key={ex.id} className="space-y-2.5">
                    <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                        <KsbMobilePill tone="brand">
                          {isGlobalExam ? '全服考试' : ex.examType === 'published' ? '组织考试' : '模拟测验'}
                        </KsbMobilePill>
                        <KsbMobilePill tone="neutral">码 {ex.shareCode}</KsbMobilePill>
                        {ex.blockEmulator && <KsbMobilePill tone="danger">禁虚拟机</KsbMobilePill>}
                      </div>
                      <KsbMobilePill tone={ex.status === 'active' ? 'success' : 'danger'}>
                        {ex.status === 'active' ? '进行中' : '已终结'}
                      </KsbMobilePill>
                    </div>

                    <div className="break-words text-[16px] font-bold text-[#1C1C1E] [overflow-wrap:anywhere] dark:text-white">
                      {ex.title}
                    </div>
                    <div className="text-[12px] text-[#636366] tabular-nums dark:text-[#AEAEB2]">
                      {ex.questionCount} 题 · {ex.durationMinutes} 分钟 · 及格 {ex.passScore}/{ex.totalScore}
                      {ex.submissionCount !== undefined && ex.submissionCount > 0
                        ? ` · 已交卷 ${ex.submissionCount} 人`
                        : ''}
                    </div>

                    <div className="flex min-w-0 flex-wrap items-center gap-2 pt-0.5">
                      <KsbMobilePrimaryButton
                        onClick={() => navigate(`/exam/join/${ex.shareCode}`)}
                        className="h-10 min-w-0 flex-1 px-2.5 text-[13px]"
                      >
                        开始作答
                      </KsbMobilePrimaryButton>
                      <KsbMobileSecondaryButton
                        onClick={() => void handleOpenQrModal(ex)}
                        className="h-10 shrink-0 px-2.5 text-[13px]"
                      >
                        二维码
                      </KsbMobileSecondaryButton>
                      {isGlobalExam && (
                        <KsbMobileSecondaryButton
                          onClick={() => void handleOpenLeaderboard(ex.id)}
                          className="h-10 shrink-0 px-2.5 text-[13px]"
                        >
                          排行
                        </KsbMobileSecondaryButton>
                      )}
                      {isCreator && (
                        <KsbMobileSecondaryButton
                          onClick={() => navigate(`/exams/${ex.id}/analytics`)}
                          className="h-10 shrink-0 px-2.5 text-[13px]"
                        >
                          考情
                        </KsbMobileSecondaryButton>
                      )}
                    </div>
                  </KsbMobileCard>
                );
              })
            )}
          </>
        ) : submissions.length === 0 ? (
          <KsbMobileCard className="py-10 text-center">
            <ClipboardCheck className="mx-auto h-10 w-10 text-[#8E8E93]" />
            <div className="mt-2 text-[15px] font-bold text-[#1C1C1E] dark:text-white">
              暂无历史交卷记录
            </div>
          </KsbMobileCard>
        ) : (
          submissions.map((sub) => (
            <KsbMobileCard key={sub.id} className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="truncate text-[15px] font-bold text-[#1C1C1E] dark:text-white">
                  {sub.examTitle}
                </div>
                <KsbMobilePill tone={sub.isPassed ? 'success' : 'danger'}>
                  {sub.isPassed ? '及格' : '未及格'}
                </KsbMobilePill>
              </div>
              <div className="text-[12px] text-[#636366] tabular-nums dark:text-[#AEAEB2]">
                得分 <strong className="text-[#007AFF] dark:text-[#0A84FF]">{sub.score}</strong> / {sub.totalScore}
                {' · '}正确 {sub.correctCount}/{sub.totalQuestions}
                {' · '}{new Date(sub.submittedAt).toLocaleString()}
              </div>
              <KsbMobileSecondaryButton
                onClick={() => navigate(`/exam/report/${sub.id}`)}
                className="h-10 w-full"
              >
                查看详情与解析
              </KsbMobileSecondaryButton>
            </KsbMobileCard>
          ))
        )}

        <KsbMobileFab onClick={() => setShowCreate(true)} ariaLabel="发起考试" />
      </div>

      {/* ==================== 桌面端保留原有完整考试大厅 (>= 768px) ==================== */}
      <div className="hidden space-y-6 md:block">
      <PageHeader
        title="在线考试与模拟组卷中心"
        description="一键生成个人全真模拟考卷，或发布支持分享码、口令验证、防切屏监控与排行看板的组织考场"
        actions={
          <>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const parsed = extractShareCode(joinInput);
                if (parsed) navigate(`/exam/join/${encodeURIComponent(parsed)}`);
              }}
              className="flex w-full gap-2 sm:w-auto"
            >
              <input
                type="text"
                value={joinInput}
                onChange={(e) => setJoinInput(e.target.value)}
                placeholder="输入分享码或粘贴分享文案..."
                className={`${INPUT_CLS} min-w-0 flex-1 uppercase sm:w-52 sm:flex-none`}
              />
              <Button type="submit" variant="secondary" className="shrink-0 whitespace-nowrap">
                进入考场
              </Button>
            </form>
            <Button
              variant="secondary"
              icon={<Sparkles className="h-3.5 w-3.5 text-amber-600" />}
              onClick={() => setShowSelfTest(true)}
            >
              自测组卷
            </Button>
            <Button icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setShowCreate(true)}>
              组卷 / 发布考试
            </Button>
          </>
        }
      />

      {/* 全服考试 · 最多按一下一键开考 */}
      <Card className="ksb-quick-exam-card rounded-2xl border-brand-200 bg-gradient-to-br from-brand-50/70 via-white to-indigo-50/50">
        <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-brand-600 text-white">
                <Globe className="h-4 w-4" />
              </span>
              <h2 className="text-sm font-bold text-slate-900 sm:text-base">
                全服考试 · 一键配置开考（最多按一下）
              </h2>
              <Badge tone="brand" className="shrink-0 whitespace-nowrap">
                全站可见 + 实时排行
              </Badge>
            </div>
            <p className="text-xs leading-relaxed text-slate-600">
              所有预设已预配好题量、时长、难度均衡与防作弊参数，直接点击下方任意按钮即可秒级发起全服统考或个人模拟考。
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span className="shrink-0 text-xs font-medium text-slate-600">抽题范围：</span>
            <select
              value={quickBankId}
              onChange={(e) => setQuickBankId(e.target.value)}
              className={`${SELECT_CLS} h-8 min-w-0 flex-1 text-xs sm:flex-none`}
            >
              <option value="all">自动选全服公共题池</option>
              {banks.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.title} ({b.questionCount} 题)
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="mt-3.5 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          {(presets.length > 0
            ? presets
            : [
                {
                  key: 'global_standard',
                  label: '全服标准场',
                  subtitle: '20 题 · 30 分钟 · 难度均衡',
                  examType: 'global' as const,
                },
                {
                  key: 'global_sprint',
                  label: '全服极速冲刺',
                  subtitle: '10 题 · 15 分钟 · 基础递进',
                  examType: 'global' as const,
                },
                {
                  key: 'global_hard',
                  label: '全服高难挑战',
                  subtitle: '25 题 · 45 分钟 · 攻坚拔高',
                  examType: 'global' as const,
                },
                {
                  key: 'mock_quick',
                  label: '个人模拟考',
                  subtitle: '20 题 · 30 分钟 · 即开即练',
                  examType: 'mock' as const,
                },
              ]
          ).map((preset) => {
            const isBusy = quickCreatingKey === preset.key;
            const isGlobalPreset = preset.examType === 'global';
            return (
              <button
                key={preset.key}
                type="button"
                disabled={Boolean(quickCreatingKey)}
                onClick={() => void handleQuickCreate(preset.key)}
                className={`group flex flex-col justify-between rounded-2xl border p-3.5 text-left transition active:scale-[0.99] ${
                  isGlobalPreset
                    ? 'border-brand-200 bg-white hover:border-brand-500 hover:shadow-sm'
                    : 'border-amber-200 bg-amber-50/50 hover:border-amber-500 hover:shadow-sm'
                } disabled:opacity-60`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-900">
                    <Zap
                      className={`h-3.5 w-3.5 shrink-0 ${
                        isGlobalPreset ? 'text-brand-600' : 'text-amber-600'
                      }`}
                    />
                    {preset.label}
                  </span>
                  <Badge tone={isGlobalPreset ? 'brand' : 'warning'} className="shrink-0 whitespace-nowrap">
                    {isBusy ? '生成中...' : isGlobalPreset ? '一键发全服' : '一键开练'}
                  </Badge>
                </div>
                <div className="mt-1.5 text-[11px] text-slate-500">{preset.subtitle}</div>
              </button>
            );
          })}
        </div>

        {quickError && (
          <Alert tone="error" className="mt-3">
            {quickError}
          </Alert>
        )}
        {quickCreatedNotice && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-900">
            <div>
              已发布全服考试「<span className="font-bold">{quickCreatedNotice.title}</span>」
              （{quickCreatedNotice.questionCount} 题 · {quickCreatedNotice.durationMinutes} 分钟 · 分享码{' '}
              <span className="font-mono font-bold">{quickCreatedNotice.shareCode}</span>）
            </div>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                onClick={() => navigate(`/exam/join/${quickCreatedNotice.shareCode}`)}
              >
                立即参试
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => void handleCopyShareLink(quickCreatedNotice.shareCode)}
              >
                复制分享链接
              </Button>
            </div>
          </div>
        )}
      </Card>

      <section className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-slate-800 sm:text-base">
            全服考试大厅与组织考场列表
          </h2>
          {exams.some((e) => e.isGlobal || e.examType === 'global') && (
            <Badge tone="brand">
              全服活跃考场 {exams.filter((e) => e.isGlobal || e.examType === 'global').length} 场
            </Badge>
          )}
        </div>
        {loading ? (
          <div className="py-12 text-center text-sm text-slate-500">加载考场列表...</div>
        ) : exams.length === 0 ? (
          <EmptyState
            icon={<ClipboardCheck className="h-9 w-9" />}
            title="暂无考试记录"
            description="点击上方「全服标准场」一键发起考试，或点击右上角自定义创建"
            action={<Button onClick={() => void handleQuickCreate('global_standard')}>一键发起全服考</Button>}
          />
        ) : (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {exams.map((ex) => {
              const isCreator = ex.creatorId === user?.id || user?.role === 'admin';
              const isGlobalExam = Boolean(ex.isGlobal) || ex.examType === 'global';
              return (
                <Card
                  key={ex.id}
                  className={`flex flex-col justify-between ${
                    isGlobalExam ? 'border-brand-300 ring-1 ring-brand-500/15' : ''
                  }`}
                >
                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge
                          tone={
                            isGlobalExam
                              ? 'brand'
                              : ex.examType === 'published'
                                ? 'ai'
                                : 'neutral'
                          }
                        >
                          {isGlobalExam ? '全服考试' : ex.examType === 'published' ? '组织发布考试' : '个人模拟考'}
                        </Badge>
                        {ex.bankTitle && (
                          <Badge tone="neutral">{ex.bankTitle}</Badge>
                        )}
                        <Badge tone={ex.status === 'active' ? 'success' : 'danger'}>
                          {ex.status === 'active' ? '进行中' : '已关闭'}
                        </Badge>
                        {ex.assemblyMeta?.strategy && (
                          <Badge tone="brand">
                            {STRATEGY_BADGE_MAP[ex.assemblyMeta.strategy] || '智能组卷'}
                          </Badge>
                        )}
                        {ex.hasPassword && (
                          <Badge tone="warning">
                            <Lock className="h-3 w-3" /> 设口令
                          </Badge>
                        )}
                      </div>
                      <span className="font-mono text-xs font-bold text-brand-700">
                        码: {ex.shareCode}
                      </span>
                    </div>

                    <h3 className="mt-2.5 text-base font-bold text-slate-900">{ex.title}</h3>
                    {ex.description && (
                      <p className="mt-1 text-xs text-slate-600">{ex.description}</p>
                    )}

                    <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600 tabular-nums">
                      <span>题量 {ex.questionCount} 题</span>
                      <span>时长 {ex.durationMinutes} 分钟</span>
                      <span>
                        总分 {ex.totalScore} / 及格 {ex.passScore}
                      </span>
                      {ex.blockEmulator && (
                        <Badge tone="danger">
                          <ShieldCheck className="h-3 w-3" /> 禁虚拟机
                        </Badge>
                      )}
                      {(ex.startsAt || ex.endsAt) && (
                        <span className="text-[11px] text-slate-500">
                          {ex.startsAt ? `开考 ${new Date(ex.startsAt).toLocaleString()}` : ''}
                          {ex.startsAt && ex.endsAt ? ' · ' : ''}
                          {ex.endsAt ? `截止 ${new Date(ex.endsAt).toLocaleString()}` : ''}
                        </span>
                      )}
                      {ex.assemblyMeta?.actualDistribution && (
                        <span>
                          难度 易{ex.assemblyMeta.actualDistribution.easy}/中
                          {ex.assemblyMeta.actualDistribution.medium}/难
                          {ex.assemblyMeta.actualDistribution.hard} · 均难{' '}
                          {ex.assemblyMeta.actualDistribution.avgDifficulty}
                          {ex.assemblyMeta.actualDistribution.avgStarRating > 0
                            ? ` · 均${ex.assemblyMeta.actualDistribution.avgStarRating}★`
                            : ''}
                        </span>
                      )}
                      {(ex.inProgressCount ?? 0) > 0 && (
                        <span className="font-semibold text-amber-700">
                          在考 {ex.inProgressCount} 人
                        </span>
                      )}
                      {ex.submissionCount !== undefined && ex.submissionCount > 0 && (
                        <span className="font-semibold text-slate-800">
                          已交卷 {ex.submissionCount} 人 · 均分 {ex.avgScore} · 正确率{' '}
                          {ex.avgAccuracy ?? 0}% · 及格率 {ex.passRate}%
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3.5">
                    <div className="flex flex-wrap gap-1.5">
                      <Button
                        size="sm"
                        icon={<Play className="h-3 w-3" />}
                        onClick={() => navigate(`/exam/join/${ex.shareCode}`)}
                      >
                        开始作答
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        icon={
                          copiedCode === ex.shareCode ? (
                            <Check className="h-3 w-3 text-emerald-600" />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )
                        }
                        onClick={() => void handleCopyShareLink(ex.shareCode)}
                      >
                        {copiedCode === ex.shareCode ? '已复制链接' : '分享链接'}
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        loading={qrLoading}
                        icon={<QrCode className="h-3 w-3 text-brand-600" />}
                        onClick={() => void handleOpenQrModal(ex)}
                      >
                        二维码
                      </Button>
                      {isCreator && (
                        <Button
                          size="sm"
                          variant="secondary"
                          icon={<BarChart3 className="h-3 w-3 text-indigo-600" />}
                          onClick={() => navigate(`/exams/${ex.id}/analytics`)}
                        >
                          成绩与考情
                        </Button>
                      )}
                      {(ex.isGlobal || ex.examType === 'global') && (
                        <Button
                          size="sm"
                          variant="secondary"
                          loading={leaderboardLoading}
                          icon={<Trophy className="h-3 w-3 text-amber-500" />}
                          onClick={() => void handleOpenLeaderboard(ex.id)}
                        >
                          全服排行榜
                        </Button>
                      )}
                      {isCreator && ex.status === 'active' && (
                        <Button
                          size="sm"
                          variant="danger"
                          loading={terminatingId === ex.id}
                          icon={<OctagonX className="h-3 w-3" />}
                          onClick={() => void handleTerminateExam(ex)}
                        >
                          终结考试
                        </Button>
                      )}
                    </div>

                    {isCreator && (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => void handleToggleStatus(ex)}
                          title={ex.status === 'active' ? '关闭考场' : '重新开启考场'}
                          className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                        >
                          {ex.status === 'active' ? (
                            <Lock className="h-4 w-4" />
                          ) : (
                            <Unlock className="h-4 w-4" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteExam(ex)}
                          className="rounded-lg p-1.5 text-slate-500 hover:bg-rose-50 hover:text-rose-600"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    )}
                  </div>
                </Card>
              );
            })}
          </div>
        )}
      </section>

      <Card>
        <CardHeader
          icon={<ClipboardCheck className="h-4 w-4 text-brand-600" />}
          title="我的历史交卷记录"
        />
        {submissions.length === 0 ? (
          <p className="py-6 text-center text-xs text-slate-500">暂无交卷记录</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="py-2.5 pr-4 font-semibold">试卷名称</th>
                  <th className="py-2.5 pr-4 font-semibold">得分</th>
                  <th className="py-2.5 pr-4 font-semibold">结果</th>
                  <th className="py-2.5 pr-4 font-semibold">正确题数</th>
                  <th className="py-2.5 pr-4 font-semibold">切屏次数</th>
                  <th className="py-2.5 pr-4 font-semibold">交卷时间</th>
                  <th className="py-2.5 font-semibold">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 tabular-nums">
                {submissions.map((sub) => (
                  <tr key={sub.id} className="hover:bg-slate-50">
                    <td className="py-3 pr-4 font-semibold text-slate-900">{sub.examTitle}</td>
                    <td className="py-3 pr-4 font-bold text-brand-700">
                      {sub.score} / {sub.totalScore}
                    </td>
                    <td className="py-3 pr-4">
                      <Badge tone={sub.isPassed ? 'success' : 'danger'}>
                        {sub.isPassed ? '及格' : '未及格'}
                      </Badge>
                    </td>
                    <td className="py-3 pr-4 text-slate-700">
                      {sub.correctCount} / {sub.totalQuestions}
                    </td>
                    <td className="py-3 pr-4 text-slate-700">{sub.tabSwitchCount} 次</td>
                    <td className="py-3 pr-4 text-slate-500">
                      {new Date(sub.submittedAt).toLocaleString()}
                    </td>
                    <td className="py-3">
                      <Link
                        to={`/exam/report/${sub.id}`}
                        className="font-semibold text-brand-600 hover:underline"
                      >
                        查看成绩单
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      </div>

      <Modal
        open={showCreate}
        onClose={() => setShowCreate(false)}
        title="快速组卷 / 发布在线考试"
        maxWidthClass="max-w-2xl"
      >
        <form onSubmit={handleCreateExam} className="space-y-4">
          {presets.length > 0 && (
            <div className="rounded-xl border border-brand-200 bg-brand-50/50 p-3">
              <div className="mb-2 flex items-center justify-between text-xs font-bold text-slate-800">
                <span>一键套用预设参数（点一下即填充全套配置）</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {presets.map((p) => (
                  <button
                    key={p.key}
                    type="button"
                    onClick={() => applyPresetToForm(p)}
                    className="inline-flex items-center gap-1 rounded-lg border border-brand-200 bg-white px-2.5 py-1 text-xs font-semibold text-brand-700 hover:border-brand-500 hover:bg-brand-50"
                  >
                    <Zap className="h-3 w-3" />
                    {p.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className={LABEL_CLS}>考试类型</label>
              <select
                value={examType}
                onChange={(e) => {
                  const next = e.target.value as 'mock' | 'published' | 'global';
                  setExamType(next);
                  if (next === 'global' && !bankId) setBankId('all');
                  if (next !== 'global' && bankId === 'all' && banks.length > 0) {
                    setBankId(banks[0].id);
                  }
                }}
                className={`${SELECT_CLS} w-full`}
              >
                <option value="global">全服公开考试（全站可见 + 实时全服榜）</option>
                <option value="published">组织在线考试（凭分享码/链接进入）</option>
                <option value="mock">个人全真模拟考（创建后立刻开考）</option>
              </select>
            </div>
            <div>
              <label className={LABEL_CLS}>抽题来源题库</label>
              <select
                required={examType !== 'global'}
                value={bankId}
                onChange={(e) => setBankId(e.target.value)}
                className={`${SELECT_CLS} w-full`}
              >
                {examType === 'global' && (
                  <option value="all">全服公共题池（聚合所有公开题库）</option>
                )}
                {banks.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.title} ({b.questionCount} 题)
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className={LABEL_CLS}>试卷标题</label>
            <input
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="例如：2026 运维安全岗前考核"
              className={INPUT_CLS}
            />
          </div>

          <div>
            <label className={LABEL_CLS}>考场说明（可选）</label>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="例如：限时 45 分钟，请勿切屏"
              className={INPUT_CLS}
            />
          </div>

          <div className="space-y-3.5 rounded-xl border border-slate-200 bg-slate-50 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-bold text-slate-800">抽题题量与智能组卷策略</span>
              <label className="flex items-center gap-1.5 text-xs text-slate-700">
                <input
                  type="checkbox"
                  checked={useCustomCounts}
                  onChange={(e) => {
                    setUseCustomCounts(e.target.checked);
                    setAssemblyPreview(null);
                  }}
                />
                按各题型分别指定抽题数
              </label>
            </div>

            {selectedBankStats && (
              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-[11px] text-slate-600 tabular-nums">
                <span className="font-semibold text-slate-800">
                  库内 {selectedBankStats.totalCount} 题
                </span>
                <span>· 已评 {selectedBankStats.ratedCount} 题</span>
                <span>
                  · 简 {selectedBankStats.difficultyCounts.easy} / 中{' '}
                  {selectedBankStats.difficultyCounts.medium} / 难{' '}
                  {selectedBankStats.difficultyCounts.hard}
                </span>
                <span>
                  · 单{selectedBankStats.typeCounts.single}/多{selectedBankStats.typeCounts.multiple}/判
                  {selectedBankStats.typeCounts.boolean}/填{selectedBankStats.typeCounts.fill}/简
                  {selectedBankStats.typeCounts.short}
                </span>
              </div>
            )}

            {!useCustomCounts ? (
              <div className="flex items-center gap-3">
                <span className="text-xs text-slate-600">目标抽取总题数：</span>
                <input
                  type="number"
                  min={1}
                  max={200}
                  value={totalQuestions}
                  onChange={(e) => {
                    setTotalQuestions(Number(e.target.value));
                    setAssemblyPreview(null);
                  }}
                  className={`${INPUT_CLS} w-24`}
                />
              </div>
            ) : (
              <div className="grid grid-cols-5 gap-2">
                {(['single', 'multiple', 'boolean', 'fill', 'short'] as const).map((t) => (
                  <div key={t}>
                    <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                      {t === 'single'
                        ? '单选'
                        : t === 'multiple'
                          ? '多选'
                          : t === 'boolean'
                            ? '判断'
                            : t === 'fill'
                              ? '填空'
                              : '简答'}
                      {selectedBankStats ? ` (${selectedBankStats.typeCounts[t]})` : ''}
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      value={counts[t]}
                      onChange={(e) => {
                        setCounts((prev) => ({ ...prev, [t]: Number(e.target.value) }));
                        setAssemblyPreview(null);
                      }}
                      className={`${INPUT_CLS} h-8 px-2 text-xs`}
                    />
                  </div>
                ))}
              </div>
            )}

            {/* 动态与难度均衡组卷策略 */}
            <div className="space-y-2 border-t border-slate-200 pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-slate-800">难度均衡与动态配比策略</span>
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] text-slate-600">最低星级：</span>
                  <select
                    value={minStarRating}
                    onChange={(e) => {
                      setMinStarRating(Number(e.target.value));
                      setAssemblyPreview(null);
                    }}
                    className={`${SELECT_CLS} h-7 px-2 text-xs`}
                  >
                    <option value={0}>不限星级</option>
                    <option value={3}>≥ 3★</option>
                    <option value={4}>≥ 4★</option>
                    <option value={5}>仅 5★ 核心题</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                {STRATEGY_OPTIONS.map((opt) => {
                  const active = strategy === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => {
                        setStrategy(opt.value);
                        setAssemblyPreview(null);
                      }}
                      className={`rounded-lg border p-2 text-left transition ${
                        active
                          ? 'border-brand-600 bg-brand-50 text-brand-800 ring-1 ring-brand-600/20'
                          : 'border-slate-200 bg-white text-slate-700 hover:border-brand-300'
                      }`}
                    >
                      <div className="text-xs font-bold">{opt.label}</div>
                      <div className="mt-0.5 text-[10px] leading-tight text-slate-500">
                        {opt.desc}
                      </div>
                    </button>
                  );
                })}
              </div>

              {strategy === 'custom_ratio' && (
                <div className="grid grid-cols-3 gap-2 rounded-lg border border-slate-200 bg-white p-2.5">
                  <div>
                    <label className="mb-1 block text-[11px] font-semibold text-emerald-700">
                      简单 (1~2) 占比
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      value={difficultyRatio.easy}
                      onChange={(e) => {
                        setDifficultyRatio((prev) => ({
                          ...prev,
                          easy: Math.max(0, Number(e.target.value)),
                        }));
                        setAssemblyPreview(null);
                      }}
                      className={`${INPUT_CLS} h-8 px-2 text-xs`}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-semibold text-brand-700">
                      中等 (3) 占比
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      value={difficultyRatio.medium}
                      onChange={(e) => {
                        setDifficultyRatio((prev) => ({
                          ...prev,
                          medium: Math.max(0, Number(e.target.value)),
                        }));
                        setAssemblyPreview(null);
                      }}
                      className={`${INPUT_CLS} h-8 px-2 text-xs`}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-semibold text-rose-700">
                      偏难 (4~5) 占比
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      value={difficultyRatio.hard}
                      onChange={(e) => {
                        setDifficultyRatio((prev) => ({
                          ...prev,
                          hard: Math.max(0, Number(e.target.value)),
                        }));
                        setAssemblyPreview(null);
                      }}
                      className={`${INPUT_CLS} h-8 px-2 text-xs`}
                    />
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  icon={<Sparkles className="h-3.5 w-3.5 text-indigo-600" />}
                  loading={previewLoading}
                  disabled={!bankId}
                  onClick={() => void handlePreviewAssembly()}
                >
                  预览智能组卷配比
                </Button>
                {assemblyPreview && (
                  <span className="text-[11px] font-semibold text-slate-600 tabular-nums">
                    预计实抽 {assemblyPreview.totalPicked} 题 · 均难度{' '}
                    {assemblyPreview.meta.actualDistribution.avgDifficulty}
                    {assemblyPreview.meta.actualDistribution.avgStarRating > 0
                      ? ` · 均星级 ${assemblyPreview.meta.actualDistribution.avgStarRating}★`
                      : ''}
                  </span>
                )}
              </div>

              {assemblyPreview && (
                <div className="space-y-2 rounded-lg border border-indigo-200 bg-white p-3 text-xs">
                  <div className="flex flex-wrap items-center gap-2 tabular-nums">
                    <Badge tone="success">
                      简单 {assemblyPreview.meta.actualDistribution.easy} 题
                    </Badge>
                    <Badge tone="brand">
                      中等 {assemblyPreview.meta.actualDistribution.medium} 题
                    </Badge>
                    <Badge tone="danger">
                      偏难 {assemblyPreview.meta.actualDistribution.hard} 题
                    </Badge>
                    <span className="text-[11px] text-slate-500">
                      {(Object.keys(QUESTION_TYPE_LABELS) as QuestionType[])
                        .filter((t) => (assemblyPreview.typeBreakdown[t] || 0) > 0)
                        .map((t) => `${QUESTION_TYPE_LABELS[t]}${assemblyPreview.typeBreakdown[t]}`)
                        .join(' / ')}
                    </span>
                  </div>
                  {assemblyPreview.warnings.length > 0 && (
                    <div className="space-y-0.5 text-[11px] text-amber-700">
                      {assemblyPreview.warnings.map((w, i) => (
                        <div key={i}>• {w}</div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div>
              <label className={LABEL_CLS}>时长（分钟）</label>
              <input
                type="number"
                min={5}
                max={300}
                value={durationMinutes}
                onChange={(e) => setDurationMinutes(Number(e.target.value))}
                className={INPUT_CLS}
              />
            </div>
            <div>
              <label className={LABEL_CLS}>试卷总分</label>
              <input
                type="number"
                min={10}
                max={500}
                value={totalScore}
                onChange={(e) => setTotalScore(Number(e.target.value))}
                className={INPUT_CLS}
              />
            </div>
            <div>
              <label className={LABEL_CLS}>及格百分比 (%)</label>
              <input
                type="number"
                min={1}
                max={100}
                value={passScorePercent}
                onChange={(e) => setPassScorePercent(Number(e.target.value))}
                className={INPUT_CLS}
              />
            </div>
            <div>
              <label className={LABEL_CLS}>防切屏上限 (0不限)</label>
              <input
                type="number"
                min={0}
                max={50}
                value={maxTabSwitches}
                onChange={(e) => setMaxTabSwitches(Number(e.target.value))}
                className={INPUT_CLS}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className={LABEL_CLS}>入场口令（留空则免口令）</label>
              <input
                type="text"
                value={accessPassword}
                onChange={(e) => setAccessPassword(e.target.value)}
                placeholder="可选考试密码"
                className={INPUT_CLS}
              />
            </div>
            <div>
              <label className={LABEL_CLS}>每人最多作答次数</label>
              <input
                type="number"
                min={1}
                max={99}
                value={maxAttempts}
                onChange={(e) => setMaxAttempts(Number(e.target.value))}
                className={INPUT_CLS}
              />
            </div>
          </div>

              <div className="flex flex-wrap gap-4 text-xs text-slate-700">
                <label className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={shuffleQuestions}
                    onChange={(e) => setShuffleQuestions(e.target.checked)}
                  />
                  随机打乱试题顺序
                </label>
                <label className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={shuffleOptions}
                    onChange={(e) => setShuffleOptions(e.target.checked)}
                  />
                  随机打乱选项顺序
                </label>
                <label className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={allowGuest}
                    onChange={(e) => setAllowGuest(e.target.checked)}
                  />
                  允许免登录填写姓名/工号参试
                </label>
              </div>

              <div className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5 sm:grid-cols-2">
                <div>
                  <label className={LABEL_CLS}>开考时间（可选，留空立即开考）</label>
                  <input
                    type="datetime-local"
                    value={startsAtInput}
                    onChange={(e) => setStartsAtInput(e.target.value)}
                    className={INPUT_CLS}
                  />
                </div>
                <div>
                  <label className={LABEL_CLS}>统一收卷截止时间（可选）</label>
                  <input
                    type="datetime-local"
                    value={endsAtInput}
                    onChange={(e) => setEndsAtInput(e.target.value)}
                    className={INPUT_CLS}
                  />
                </div>
                <div className="flex flex-wrap gap-4 text-xs text-slate-700 sm:col-span-2">
                  <label className="flex items-center gap-1.5 font-semibold text-rose-700">
                    <input
                      type="checkbox"
                      checked={blockEmulator}
                      onChange={(e) => setBlockEmulator(e.target.checked)}
                    />
                    禁止虚拟机 / 模拟器环境参考
                  </label>
                  <label className="flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={strictAntiCheat}
                      onChange={(e) => setStrictAntiCheat(e.target.checked)}
                    />
                    严格防小窗 / 分屏 / 失焦监测
                  </label>
                  <label className="flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={autoSubmitOnCheat}
                      onChange={(e) => setAutoSubmitOnCheat(e.target.checked)}
                    />
                    违规超限自动交卷
                  </label>
                </div>
              </div>

          {createError && <Alert tone="error">{createError}</Alert>}

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={() => setShowCreate(false)}>
              取消
            </Button>
            <Button type="submit" loading={creating}>
              {examType === 'mock'
                ? '生成并立即开考'
                : examType === 'global'
                  ? '发布全服考试'
                  : '发布考试'}
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        open={Boolean(leaderboardModal)}
        onClose={() => setLeaderboardModal(null)}
        title={`全服排行榜 · ${leaderboardModal?.examTitle || ''}`}
        maxWidthClass="max-w-2xl"
      >
        {leaderboardModal && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
              <span>
                共 <span className="font-bold text-slate-900">{leaderboardModal.totalParticipants}</span> 人完成交卷
                · 满分 {leaderboardModal.totalScore} · 及格线 {leaderboardModal.passScore}
              </span>
              {leaderboardModal.myRank ? (
                <Badge tone="brand">我的排名：第 {leaderboardModal.myRank} 名</Badge>
              ) : (
                <span className="text-slate-500">您尚未参加本场全服考试</span>
              )}
            </div>
            {leaderboardModal.entries.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-500">
                暂无交卷记录，快来抢占全服第一名！
              </div>
            ) : (
              <div className="max-h-96 overflow-y-auto">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 border-b border-slate-200 bg-white text-slate-600">
                    <tr>
                      <th className="py-2 pr-3 font-semibold">排名</th>
                      <th className="py-2 pr-3 font-semibold">考生</th>
                      <th className="py-2 pr-3 font-semibold">得分</th>
                      <th className="py-2 pr-3 font-semibold">正确率</th>
                      <th className="py-2 font-semibold">用时</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 tabular-nums">
                    {leaderboardModal.entries.map((row) => (
                      <tr
                        key={`${row.rank}-${row.participantName}`}
                        className={row.isMe ? 'bg-brand-50/70 font-semibold' : ''}
                      >
                        <td className="py-2 pr-3">
                          {row.rank <= 3 ? (
                            <Badge tone={row.rank === 1 ? 'warning' : 'brand'}>
                              #{row.rank}
                            </Badge>
                          ) : (
                            `#${row.rank}`
                          )}
                        </td>
                        <td className="py-2 pr-3 text-slate-900">
                          {row.participantName}
                          {row.isMe && <span className="ml-1.5 text-[11px] text-brand-600">(我)</span>}
                        </td>
                        <td className="py-2 pr-3 font-bold text-brand-700">
                          {row.score} / {row.totalScore}
                        </td>
                        <td className="py-2 pr-3 text-slate-700">{row.accuracy}%</td>
                        <td className="py-2 text-slate-500">
                          {Math.floor(row.durationSeconds / 60)}m{row.durationSeconds % 60}s
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </Modal>

      <Modal
        open={Boolean(qrModalExam)}
        onClose={() => setQrModalExam(null)}
        title={`扫码参试 · ${qrModalExam?.title || ''}`}
      >
        {qrModalExam && (
          <div className="space-y-4 text-center">
            <div className="mx-auto inline-block rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <img
                src={qrModalExam.wxacodeDataUrl || qrModalExam.qrDataUrl}
                alt="考场微信小程序码"
                className="mx-auto h-56 w-56 rounded-lg object-contain"
              />
              <div className="mt-2 font-mono text-sm font-bold tracking-wider text-brand-700">
                考场分享码：{qrModalExam.shareCode}
              </div>
            </div>
            <p className="text-xs text-slate-500">
              {qrModalExam.wxacodeDataUrl
                ? '微信扫一扫或长按太阳码，直达「棱题」微信小程序考场；点击短链也可直接选择打开方式。'
                : '使用微信扫一扫、手机浏览器或 PrismQ App 扫码即可直达考场。'}
            </p>
            <div className="flex flex-wrap justify-center gap-2">
              <Button
                variant="secondary"
                icon={qrCopied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                onClick={async () => {
                  const text = `【PrismQ 棱题在线考试】${qrModalExam.title}\n分享码：${qrModalExam.shareCode}\n微信点链接或长按小程序码直达：${qrModalExam.shareUrl}`;
                  try {
                    await navigator.clipboard.writeText(text);
                    setQrCopied(true);
                    setTimeout(() => setQrCopied(false), 1800);
                  } catch {
                    window.prompt('复制分享给微信好友：', text);
                  }
                }}
              >
                {qrCopied ? '已复制微信分享文案' : '复制微信分享文案'}
              </Button>
              <a
                href={qrModalExam.wxacodeDataUrl || qrModalExam.qrDataUrl}
                download={`PrismQ_考场_${qrModalExam.shareCode}.png`}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-brand-600 px-4 text-xs font-semibold text-white transition hover:bg-brand-700"
              >
                <Download className="h-3.5 w-3.5" /> 保存分享码图片
              </a>
            </div>
          </div>
        )}
      </Modal>

      <SelfTestModal
        open={showSelfTest}
        onClose={() => setShowSelfTest(false)}
        initialBankId={initialSelfTestBank}
        banks={banks}
      />
    </div>
  );
};
