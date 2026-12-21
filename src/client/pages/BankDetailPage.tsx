import React, { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  Play,
  Shuffle,
  BookOpen,
  Scissors,
  AlertCircle,
  Download,
  Printer,
  FileUp,
  Plus,
  Edit3,
  Trash2,
  Globe,
  Lock,
  ClipboardCheck,
  Copy,
  Share2,
  Check,
  ShieldCheck,
  LogOut,
  Sparkles,
  Star,
  QrCode,
  Code2,
  FileDiff,
  LayoutGrid,
  List,
  Terminal,
} from 'lucide-react';
import { RichCodeText } from '../components/RichCodeText';
import {
  DIFFICULTY_LABELS,
  DIFFICULTY_TIER_LABELS,
  QUESTION_TYPE_LABELS,
  sanitizeDisplayName,
  type BankStatsSummary,
  type ChapterItem,
  type DifficultyTier,
  type QuestionItem,
  type QuestionOption,
  type QuestionType,
} from '../../shared/types.js';
import {
  getQuestionDisplayTypeLabel,
  resolveQuestionSubtype,
} from '../../shared/questionSubtypes.js';
import { apiFetch, downloadWithAuth } from '../lib/api';
import { useAuth } from '../lib/auth';
import { readViewCache, writeViewCache } from '../lib/viewCache';
import { PrintModal } from '../components/PrintModal';
import { KsbMobileSkeletonCard } from '../components/MobileNativeKit';
import { SelfTestModal } from '../components/SelfTestModal';
import { BankAnswerAuditModal } from '../components/BankAnswerAuditModal';
import { BankCompareModal } from '../components/BankCompareModal';
import { BankShareModal } from '../components/BankShareModal';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  INPUT_CLS,
  LABEL_CLS,
  Modal,
  PageHeader,
  SELECT_CLS,
  TEXTAREA_CLS,
} from '../components/ui';

interface BankDetailResponse {
  bank: {
    id: string;
    ownerId: string;
    ownerName: string;
    title: string;
    description: string;
    category: string;
    visibility: 'private' | 'public';
    cloneCount: number;
    canEdit: boolean;
    canExport?: boolean;
    canClone?: boolean;
    canManageShare?: boolean;
    shareRole?: 'owner' | 'admin' | 'editor' | 'viewer' | null;
    allowedChapterIds?: string[];
    isSharedWithMe?: boolean;
    contentVersion?: number;
    lastChangeSummary?: string;
    lastContentUpdatedAt?: string;
    hasUpdate?: boolean;
    updateCount?: number;
    sharedUserCount?: number;
    shareEnabled?: boolean;
    shareCode?: string;
    hasSharePassword?: boolean;
    lastProgressIndex: number;
  };
  chapters: ChapterItem[];
  questions: QuestionItem[];
  stats?: BankStatsSummary;
}

export const BankDetailPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();
  const navigate = useNavigate();

  const [detail, setDetail] = useState<BankDetailResponse | null>(() =>
    id ? readViewCache<BankDetailResponse>(user?.id, `bankDetail:${id}::::0:`) : null
  );
  const [loading, setLoading] = useState(
    () => !(id && readViewCache<BankDetailResponse>(user?.id, `bankDetail:${id}::::0:`))
  );
  const [selectedChapter, setSelectedChapter] = useState('');
  const [selectedType, setSelectedType] = useState('');
  const [selectedDifficultyTier, setSelectedDifficultyTier] = useState<DifficultyTier | ''>('');
  const [selectedMinStar, setSelectedMinStar] = useState<number>(0);
  const [questionViewMode, setQuestionViewMode] = useState<'card' | 'pta-list'>('card');
  const [keyword, setKeyword] = useState('');

  const [ratingLoading, setRatingLoading] = useState<string | null>(null);
  const [ratingProgress, setRatingProgress] = useState<{
    mode: 'unrated' | 'all';
    done: number;
    total: number;
  } | null>(null);
  const rateStopRef = useRef(false);
  const [ratingBanner, setRatingBanner] = useState<{
    tone: 'success' | 'error' | 'info';
    message: string;
  } | null>(null);

  const [newChapterName, setNewChapterName] = useState('');
  const [showPrint, setShowPrint] = useState(false);
  const [showSelfTest, setShowSelfTest] = useState(false);

  const [editingQ, setEditingQ] = useState<Partial<QuestionItem> | null>(null);
  const [savingQ, setSavingQ] = useState(false);

  // 统一分享与协作弹窗状态
  const [showShareModal, setShowShareModal] = useState(false);
  const [formattingCode, setFormattingCode] = useState(false);
  const [formatCodeMsg, setFormatCodeMsg] = useState('');
  const [subscribingBank, setSubscribingBank] = useState(false);
  const [showAnswerAuditModal, setShowAnswerAuditModal] = useState(false);
  const [showCompareModal, setShowCompareModal] = useState(false);
  const [syncedBannerText, setSyncedBannerText] = useState('');

  const loadDetail = async () => {
    if (!id) return;
    const cacheKey = `bankDetail:${id}:${selectedChapter}:${selectedType}:${selectedDifficultyTier}:${selectedMinStar}:${keyword.trim()}`;
    const cached = readViewCache<BankDetailResponse>(user?.id, cacheKey);
    if (cached) {
      setDetail(cached);
      setLoading(false);
    } else if (!detail) {
      setLoading(true);
    }
    try {
      const qs = new URLSearchParams();
      if (selectedChapter) qs.set('chapterId', selectedChapter);
      if (selectedType) qs.set('type', selectedType);
      if (selectedDifficultyTier) qs.set('difficultyTier', selectedDifficultyTier);
      if (selectedMinStar > 0) qs.set('minStar', String(selectedMinStar));
      if (keyword.trim()) qs.set('q', keyword.trim());
      const res = await apiFetch<BankDetailResponse>(`/api/banks/${id}?${qs.toString()}`);
      setDetail(res);
      writeViewCache(user?.id, cacheKey, res);
      if (res.bank.isSharedWithMe && res.bank.hasUpdate) {
        setSyncedBannerText(
          `原题库已实时同步最新内容（v${res.bank.contentVersion ?? 1}）：${res.bank.lastChangeSummary || '题库内容已更新'}`
        );
        void apiFetch(`/api/banks/${id}/ack-update`, { method: 'POST' })
          .then(() => {
            window.dispatchEvent(new CustomEvent('ksb:shared-bank-updates'));
          })
          .catch(() => undefined);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadDetail();
  }, [id, selectedChapter, selectedType, selectedDifficultyTier, selectedMinStar]);

  const handleAiRateBank = async (opts: { onlyUnrated?: boolean; questionIds?: string[] }) => {
    if (!detail) return;
    const isSingle = Boolean(opts.questionIds?.length);
    const modeTag: 'unrated' | 'all' = opts.onlyUnrated === false ? 'all' : 'unrated';
    const tag = isSingle ? opts.questionIds![0] : modeTag;

    rateStopRef.current = false;
    setRatingLoading(tag);
    setRatingBanner(null);

    if (isSingle) {
      try {
        const res = await apiFetch<{
          ratedCount: number;
          remainingUnrated: number;
          modelUsed: string;
        }>('/api/ai/rate-bank', {
          method: 'POST',
          json: {
            bankId: detail.bank.id,
            onlyUnrated: false,
            questionIds: opts.questionIds,
          },
        });
        setRatingBanner({
          tone: 'success',
          message: `DeepSeek (${res.modelUsed}) 已完成单题智能评级。`,
        });
        void loadDetail();
      } catch (err) {
        setRatingBanner({
          tone: 'error',
          message: err instanceof Error ? err.message : 'DeepSeek 单题评级失败',
        });
      } finally {
        setRatingLoading(null);
      }
      return;
    }

    const totalTarget =
      modeTag === 'unrated'
        ? Math.max(unratedCount, 0)
        : detail.stats?.totalCount || detail.questions.length;
    const batchLimit = 20;
    let totalRated = 0;
    let offset = 0;
    let lastModel = '';
    let lastRemaining = 0;

    setRatingProgress({ mode: modeTag, done: 0, total: totalTarget });

    try {
      for (let round = 0; round < 50; round += 1) {
        if (rateStopRef.current) break;

        const res = await apiFetch<{
          ratedCount: number;
          processedCount?: number;
          remainingUnrated: number;
          modelUsed: string;
        }>('/api/ai/rate-bank', {
          method: 'POST',
          json: {
            bankId: detail.bank.id,
            onlyUnrated: modeTag === 'unrated',
            limit: batchLimit,
            ...(modeTag === 'all' ? { offset } : {}),
          },
        });

        totalRated += res.ratedCount;
        lastModel = res.modelUsed || lastModel;
        lastRemaining = res.remainingUnrated;

        setRatingProgress({
          mode: modeTag,
          done: modeTag === 'unrated' ? totalRated : Math.min(totalTarget, offset + (res.processedCount ?? res.ratedCount)),
          total: totalTarget,
        });

        void loadDetail();

        const scanned = res.processedCount ?? res.ratedCount;
        if (rateStopRef.current) break;
        if (res.ratedCount === 0 && scanned === 0) break;
        if (modeTag === 'unrated') {
          if (res.remainingUnrated === 0 || res.ratedCount === 0) break;
        } else {
          offset += scanned;
          if (scanned < batchLimit || offset >= totalTarget) break;
        }
      }

      if (rateStopRef.current) {
        setRatingBanner({
          tone: 'info',
          message: `已暂停评级（已成功保存 ${totalRated} 题，下次点击可从断点继续补评）。`,
        });
      } else if (totalRated === 0 && modeTag === 'unrated') {
        setRatingBanner({
          tone: 'info',
          message: '当前题库全部题目均已完成星级与难度评级。',
        });
      } else {
        setRatingBanner({
          tone: 'success',
          message: `DeepSeek${lastModel ? ` (${lastModel})` : ''} 已完成 ${totalRated} 题评级并全部保存${
            lastRemaining > 0 ? `，当前还剩 ${lastRemaining} 题未评` : '，题库已全部完成评级'
          }。`,
        });
      }
    } catch (err) {
      void loadDetail();
      const errMsg = err instanceof Error ? err.message : 'DeepSeek 智能评级失败';
      setRatingBanner({
        tone: 'error',
        message:
          totalRated > 0
            ? `已完成并保存 ${totalRated} 题，本轮中断：${errMsg}`
            : errMsg,
      });
    } finally {
      setRatingLoading(null);
      setRatingProgress(null);
    }
  };

  const handleToggleVisibility = async () => {
    if (!detail) return;
    const nextVis = detail.bank.visibility === 'public' ? 'private' : 'public';
    await apiFetch(`/api/banks/${detail.bank.id}`, {
      method: 'PUT',
      json: { visibility: nextVis },
    });
    void loadDetail();
  };

  const handleClone = async () => {
    if (!detail) return;
    const res = await apiFetch<{ id: string; reused?: boolean; message?: string }>(
      `/api/banks/${detail.bank.id}/clone`,
      { method: 'POST' }
    );
    if (res.reused && res.message) {
      window.alert(res.message);
    }
    navigate(`/banks/${res.id}`);
  };

  const handleSubscribeBank = async () => {
    if (!detail) return;
    setSubscribingBank(true);
    try {
      await apiFetch(`/api/banks/${detail.bank.id}/subscribe`, { method: 'POST' });
      setFormatCodeMsg('已零副本加入您的「共享给我」列表，原题库更新将自动同步。');
      void loadDetail();
    } finally {
      setSubscribingBank(false);
    }
  };

  const handleFormatBankCode = async () => {
    if (!detail || formattingCode) return;
    setFormattingCode(true);
    setFormatCodeMsg('');
    try {
      const res = await apiFetch<{ scannedCount: number; formattedCount: number }>(
        `/api/banks/${detail.bank.id}/format-code`,
        { method: 'POST' }
      );
      setFormatCodeMsg(
        res.formattedCount > 0
          ? `已扫描 ${res.scannedCount} 题，成功规范其中 ${res.formattedCount} 道含代码题目的排版与围栏格式。`
          : `已扫描 ${res.scannedCount} 题，所有题目格式均已规范。`
      );
      void loadDetail();
    } catch (err) {
      setFormatCodeMsg(err instanceof Error ? err.message : '代码格式化失败');
    } finally {
      setFormattingCode(false);
    }
  };

  const handleLeaveSharedBank = async () => {
    if (!detail || !user) return;
    if (!window.confirm(`确定将共享题库「${detail.bank.title}」移出您的共享列表吗？`)) {
      return;
    }
    await apiFetch(`/api/banks/${detail.bank.id}/subscribe`, { method: 'DELETE' });
    navigate('/banks?scope=shared');
  };

  const handleAddChapter = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail || !newChapterName.trim()) return;
    await apiFetch(`/api/banks/${detail.bank.id}/chapters`, {
      method: 'POST',
      json: { title: newChapterName.trim() },
    });
    setNewChapterName('');
    void loadDetail();
  };

  const handleDeleteChapter = async (chapterId: string) => {
    if (!detail) return;
    if (!window.confirm('删除章节不会删除题目（题目会归为未分章），确认删除？')) return;
    await apiFetch(`/api/banks/${detail.bank.id}/chapters/${chapterId}`, { method: 'DELETE' });
    if (selectedChapter === chapterId) setSelectedChapter('');
    void loadDetail();
  };

  const openNewQuestionModal = () => {
    setEditingQ({
      type: 'single',
      stem: '',
      chapterId: selectedChapter && selectedChapter !== 'none' ? selectedChapter : null,
      options: [
        { key: 'A', content: '' },
        { key: 'B', content: '' },
        { key: 'C', content: '' },
        { key: 'D', content: '' },
      ],
      answer: 'A',
      explanation: '',
      difficulty: 2,
      starRating: 0,
      tags: [],
    });
  };

  const handleSaveQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail || !editingQ?.stem?.trim()) return;
    setSavingQ(true);
    try {
      const payload = {
        type: editingQ.type || 'single',
        stem: editingQ.stem,
        chapterId: editingQ.chapterId || null,
        options: editingQ.options || [],
        answer: editingQ.answer || '',
        explanation: editingQ.explanation || '',
        difficulty: editingQ.difficulty || 2,
        starRating: editingQ.starRating ?? 0,
        tags: editingQ.tags || [],
      };
      if (editingQ.id) {
        await apiFetch(`/api/banks/${detail.bank.id}/questions/${editingQ.id}`, {
          method: 'PUT',
          json: payload,
        });
      } else {
        await apiFetch(`/api/banks/${detail.bank.id}/questions`, {
          method: 'POST',
          json: payload,
        });
      }
      setEditingQ(null);
      void loadDetail();
    } finally {
      setSavingQ(false);
    }
  };

  const handleDeleteQuestion = async (qid: string) => {
    if (!detail) return;
    if (!window.confirm('确定删除这道题目吗？')) return;
    await apiFetch(`/api/banks/${detail.bank.id}/questions/${qid}`, { method: 'DELETE' });
    void loadDetail();
  };

  if (loading && !detail) {
    return (
      <div className="space-y-4">
        <KsbMobileSkeletonCard heightClass="h-[180px]" className="md:hidden" />
        <KsbMobileSkeletonCard heightClass="h-[220px]" className="md:hidden" />
        <div className="hidden h-[320px] w-full animate-pulse rounded-xl bg-white dark:bg-[#111622] md:block" />
      </div>
    );
  }

  if (!detail) {
    return <div className="py-16 text-center text-sm text-rose-600">未找到该题库或无权查看</div>;
  }

  const { bank, chapters, questions, stats } = detail;
  const unratedCount = stats ? Math.max(0, stats.totalCount - stats.ratedCount) : 0;
  const canManageShare = bank.canManageShare ?? (bank.canEdit && !bank.isSharedWithMe);
  const canExport = bank.canExport ?? !(bank.isSharedWithMe && !bank.canEdit);
  const canClone = bank.canClone ?? !(bank.isSharedWithMe && !bank.canEdit);
  const allowedChapterIds = bank.allowedChapterIds ?? [];
  const isChapterScoped = allowedChapterIds.length > 0;
  const canManageChapters = bank.canEdit && !isChapterScoped;

  const buildFilteredPracticeUrl = () => {
    const qs = new URLSearchParams();
    qs.set('mode', selectedType ? 'type' : 'sequential');
    if (selectedChapter) qs.set('chapterId', selectedChapter);
    if (selectedType) qs.set('type', selectedType);
    if (selectedDifficultyTier) qs.set('difficultyTier', selectedDifficultyTier);
    if (selectedMinStar > 0) qs.set('minStar', String(selectedMinStar));
    return `/practice/${bank.id}?${qs.toString()}`;
  };

  return (
    <div className="space-y-6">
      <PageHeader
        backTo="/banks"
        backLabel="返回题库中心"
        title={
          <span className="flex flex-wrap items-center gap-2">
            <span>{bank.title}</span>
            <Badge tone="brand">{bank.category}</Badge>
            <Badge tone={bank.visibility === 'public' ? 'success' : 'neutral'}>
              {bank.visibility === 'public' ? (
                <>
                  <Globe className="h-3 w-3" /> 公开共享
                </>
              ) : (
                <>
                  <Lock className="h-3 w-3" /> 个人私有
                </>
              )}
            </Badge>
            {bank.isSharedWithMe && (
              <Badge tone="ai">
                <Share2 className="h-3 w-3" /> 快捷方式 · 实时同步
              </Badge>
            )}
            {bank.shareRole === 'editor' && (
              <Badge tone="ai">
                <Edit3 className="h-3 w-3" /> 协作编辑
              </Badge>
            )}
            {isChapterScoped && (
              <Badge tone="warning">
                限定 {allowedChapterIds.length} 个章节
              </Badge>
            )}
            {bank.visibility === 'private' &&
              canManageShare &&
              (Boolean(bank.shareEnabled) || (bank.sharedUserCount ?? 0) > 0) && (
                <Badge tone="ai">
                  <Share2 className="h-3 w-3" /> 已私密分享
                  {(bank.sharedUserCount ?? 0) > 0 ? ` (${bank.sharedUserCount}人)` : ''}
                </Badge>
              )}
          </span>
        }
        description={`${bank.description || '暂无题库描述'} · 创建者：${sanitizeDisplayName(bank.ownerName, '匿名')}`}
        actions={
          <>
            {canManageShare ? (
              <>
                <Button
                  variant="secondary"
                  icon={<Share2 className="h-3.5 w-3.5 text-indigo-600" />}
                  onClick={() => setShowShareModal(true)}
                >
                  分享与协作
                  {(bank.sharedUserCount ?? 0) > 0 ? ` (${bank.sharedUserCount})` : ''}
                </Button>
                <Button variant="secondary" onClick={() => void handleToggleVisibility()}>
                  {bank.visibility === 'public' ? '转为私有' : '公开到广场'}
                </Button>
              </>
            ) : (
              <>
                <Button
                  variant={bank.isSharedWithMe ? 'secondary' : 'primary'}
                  loading={subscribingBank}
                  disabled={Boolean(bank.isSharedWithMe)}
                  icon={bank.isSharedWithMe ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Plus className="h-3.5 w-3.5" />}
                  onClick={() => void handleSubscribeBank()}
                >
                  {bank.isSharedWithMe ? '已在共享列表' : '加入共享学习'}
                </Button>
                {canClone && (
                  <Button
                    variant="outline"
                    icon={<Copy className="h-3.5 w-3.5" />}
                    onClick={() => void handleClone()}
                  >
                    克隆私有副本
                  </Button>
                )}
                {bank.isSharedWithMe && (
                  <Button
                    variant="ghost"
                    icon={<LogOut className="h-3.5 w-3.5 text-rose-600" />}
                    onClick={() => void handleLeaveSharedBank()}
                    className="text-rose-600"
                  >
                    移出共享
                  </Button>
                )}
              </>
            )}
            {bank.canEdit && !isChapterScoped && (
              <>
                <Button
                  icon={<FileUp className="h-3.5 w-3.5" />}
                  onClick={() => navigate(`/import?bankId=${bank.id}&tab=standard-doc`)}
                >
                  Excel / Word 导题
                </Button>
                <Button
                  variant="ai"
                  icon={<ShieldCheck className="h-3.5 w-3.5" />}
                  onClick={() => setShowAnswerAuditModal(true)}
                >
                  AI 校题
                </Button>
              </>
            )}
            {(canManageShare || bank.visibility === 'public') && (
              <Button
                variant="secondary"
                icon={<QrCode className="h-3.5 w-3.5 text-brand-600" />}
                onClick={() => setShowShareModal(true)}
              >
                二维码 / 微信分享
              </Button>
            )}
            {bank.canEdit && !isChapterScoped && (
              <Button
                variant="secondary"
                icon={<Code2 className="h-3.5 w-3.5 text-indigo-600" />}
                loading={formattingCode}
                onClick={() => void handleFormatBankCode()}
              >
                规范代码格式
              </Button>
            )}
            <Button
              variant="secondary"
              icon={<FileDiff className="h-3.5 w-3.5 text-brand-600" />}
              onClick={() => setShowCompareModal(true)}
            >
              题库重导 / 同屏比对
            </Button>
            {canExport ? (
              <>
                <Button
                  variant="secondary"
                  icon={<Download className="h-3.5 w-3.5" />}
                  onClick={() =>
                    void downloadWithAuth(`/api/banks/${bank.id}/export`, `${bank.title}.xlsx`)
                  }
                >
                  导出 Excel
                </Button>
                <Button
                  variant="secondary"
                  icon={<Download className="h-3.5 w-3.5" />}
                  onClick={() =>
                    void downloadWithAuth(`/api/banks/${bank.id}/export-word`, `${bank.title}.docx`)
                  }
                >
                  导出 Word
                </Button>
                <Button
                  variant="secondary"
                  icon={<Printer className="h-3.5 w-3.5" />}
                  onClick={() => setShowPrint(true)}
                >
                  打印讲义
                </Button>
              </>
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-800 dark:border-amber-500/30 dark:bg-amber-950/40 dark:text-amber-200">
                <Lock className="h-3.5 w-3.5" />
                只读分享 · 不可导出/克隆
              </span>
            )}
          </>
        }
      />

      {/* 刷题/背题/模考模式启动区（棱题 · PrismQ 六大核心模式卡片） */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <button
          type="button"
          onClick={() => navigate(`/practice/${bank.id}?mode=sequential`)}
          className="group flex flex-col items-start justify-between rounded-xl border border-brand-600 bg-brand-600 p-4 text-left text-white shadow-card transition hover:-translate-y-0.5 hover:bg-brand-700 hover:shadow-card-hover"
        >
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-white/15">
            <Play className="h-5 w-5" />
          </div>
          <div className="mt-3">
            <div className="text-sm font-bold">顺序刷题</div>
            <div className="mt-0.5 text-[11px] text-white/85 tabular-nums">
              {bank.lastProgressIndex > 0 ? `续第 ${bank.lastProgressIndex + 1} 题` : '按序逐题攻克'}
            </div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => navigate(`/practice/${bank.id}?mode=sequential&shuffle=1`)}
          className="group flex flex-col items-start justify-between rounded-lg border border-[#EBEEF5] bg-white p-4 text-left shadow-card transition hover:-translate-y-0.5 hover:border-brand-300 hover:shadow-card-hover"
        >
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
            <Shuffle className="h-4.5 w-4.5" />
          </div>
          <div className="mt-3">
            <div className="text-sm font-bold text-[#303133] group-hover:text-brand-600">乱序出题</div>
            <div className="mt-0.5 text-[11px] text-[#909399]">每次进入重新洗牌</div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => navigate(`/practice/${bank.id}?mode=sequential&recite=1`)}
          className="group flex flex-col items-start justify-between rounded-lg border border-[#EBEEF5] bg-white p-4 text-left shadow-card transition hover:-translate-y-0.5 hover:border-brand-300 hover:shadow-card-hover"
        >
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-50 text-emerald-600">
            <BookOpen className="h-4.5 w-4.5" />
          </div>
          <div className="mt-3">
            <div className="text-sm font-bold text-[#303133] group-hover:text-brand-600">背题模式</div>
            <div className="mt-0.5 text-[11px] text-[#909399]">答案解析直接展开</div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => navigate(`/practice/${bank.id}?mode=unmastered`)}
          className="group flex flex-col items-start justify-between rounded-lg border border-[#EBEEF5] bg-white p-4 text-left shadow-card transition hover:-translate-y-0.5 hover:border-brand-300 hover:shadow-card-hover"
        >
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-teal-50 text-teal-600">
            <Scissors className="h-4.5 w-4.5" />
          </div>
          <div className="mt-3">
            <div className="text-sm font-bold text-[#303133] group-hover:text-brand-600">仅刷未斩</div>
            <div className="mt-0.5 text-[11px] text-[#909399]">自动跳过已掌握题</div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => navigate(`/practice/${bank.id}?mode=mistakes`)}
          className="group flex flex-col items-start justify-between rounded-lg border border-[#EBEEF5] bg-white p-4 text-left shadow-card transition hover:-translate-y-0.5 hover:border-brand-300 hover:shadow-card-hover"
        >
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-rose-50 text-rose-600">
            <AlertCircle className="h-4.5 w-4.5" />
          </div>
          <div className="mt-3">
            <div className="text-sm font-bold text-[#303133] group-hover:text-brand-600">本库错题</div>
            <div className="mt-0.5 text-[11px] text-[#909399]">本库错题专项突破</div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => setShowSelfTest(true)}
          className="group flex flex-col items-start justify-between rounded-lg border border-[#EBEEF5] bg-white p-4 text-left shadow-card transition hover:-translate-y-0.5 hover:border-amber-400 hover:shadow-card-hover"
        >
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-amber-50 text-amber-600">
            <ClipboardCheck className="h-4.5 w-4.5" />
          </div>
          <div className="mt-3">
            <div className="text-sm font-bold text-[#303133] group-hover:text-amber-700">自测组卷</div>
            <div className="mt-0.5 text-[11px] text-[#909399]">单选/判断等自选题量</div>
          </div>
        </button>
      </div>

      {syncedBannerText && <Alert tone="success">{syncedBannerText}</Alert>}
      {formatCodeMsg && <Alert tone="info">{formatCodeMsg}</Alert>}

      {/* 题型分类标签条 + DeepSeek 难度/星级评估面板 */}
      {stats && (
        <Card padding="sm" className="space-y-3 sm:p-4">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
              <span className="inline-flex items-center gap-1.5 font-bold text-slate-900">
                <Sparkles className="h-4 w-4 text-indigo-600" />
                DeepSeek 智能评级与题型分布
              </span>
              <Badge tone="neutral" className="tabular-nums">
                已评 {stats.ratedCount} / {stats.totalCount} 题
              </Badge>
              <Badge tone="brand" className="tabular-nums">
                均难度 {stats.avgDifficulty}
              </Badge>
              <Badge tone="warning" className="gap-0.5 tabular-nums">
                <Star className="h-3 w-3 fill-current" />
                均星级 {stats.avgStarRating > 0 ? stats.avgStarRating : '待评'}
              </Badge>
              <span className="hidden text-[11px] text-slate-500 tabular-nums sm:inline">
                简 {stats.difficultyCounts.easy} · 中 {stats.difficultyCounts.medium} · 难{' '}
                {stats.difficultyCounts.hard}
              </span>
            </div>

            {bank.canEdit && !isChapterScoped && stats.totalCount > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                {ratingProgress && (
                  <>
                    <span className="text-xs font-semibold text-indigo-700 tabular-nums">
                      分批处理中：{ratingProgress.done} / {ratingProgress.total} 题
                    </span>
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={() => {
                        rateStopRef.current = true;
                      }}
                    >
                      停止
                    </Button>
                  </>
                )}
                <Button
                  size="sm"
                  variant="ai"
                  icon={<Sparkles className="h-3.5 w-3.5" />}
                  loading={ratingLoading === 'unrated'}
                  disabled={ratingLoading !== null || unratedCount === 0}
                  onClick={() => void handleAiRateBank({ onlyUnrated: true })}
                >
                  {unratedCount > 0 ? `DS 评未评题 (${unratedCount})` : '已全部评级'}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  loading={ratingLoading === 'all'}
                  disabled={ratingLoading !== null}
                  onClick={() => void handleAiRateBank({ onlyUnrated: false })}
                >
                  全库重评
                </Button>
                <Button
                  size="sm"
                  variant="ai"
                  icon={<ShieldCheck className="h-3.5 w-3.5" />}
                  onClick={() => setShowAnswerAuditModal(true)}
                >
                  一键核验答案
                </Button>
              </div>
            )}
          </div>

          {ratingProgress && ratingProgress.total > 0 && (
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-indigo-100">
              <div
                style={{
                  width: `${Math.min(100, Math.round((ratingProgress.done / ratingProgress.total) * 100))}%`,
                }}
                className="h-full rounded-full bg-indigo-600 transition-all duration-300"
              />
            </div>
          )}

          {ratingBanner && <Alert tone={ratingBanner.tone}>{ratingBanner.message}</Alert>}

          {/* 题型分类快捷标签栏 */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
            <button
              type="button"
              onClick={() => setSelectedType('')}
              className={`shrink-0 rounded-lg border px-3 py-1.5 text-xs font-semibold transition tabular-nums ${
                selectedType === ''
                  ? 'border-brand-600 bg-brand-600 text-white shadow-sm'
                  : 'border-[#E6E9EF] bg-slate-50 text-slate-700 hover:border-brand-300 hover:bg-brand-50/50'
              }`}
            >
              全部 ({stats.totalCount})
            </button>
            {(Object.keys(QUESTION_TYPE_LABELS) as QuestionType[]).map((qt) => {
              const count = stats.typeCounts[qt] || 0;
              const active = selectedType === qt;
              return (
                <button
                  key={qt}
                  type="button"
                  onClick={() => setSelectedType(active ? '' : qt)}
                  className={`shrink-0 rounded-lg border px-3 py-1.5 text-xs font-semibold transition tabular-nums ${
                    active
                      ? 'border-brand-600 bg-brand-600 text-white shadow-sm'
                      : count > 0
                        ? 'border-[#E6E9EF] bg-white text-slate-700 hover:border-brand-300 hover:text-brand-600'
                        : 'border-[#E6E9EF] bg-slate-50/60 text-slate-400 hover:border-slate-300'
                  }`}
                >
                  {QUESTION_TYPE_LABELS[qt]} ({count})
                </button>
              );
            })}
          </div>
        </Card>
      )}

      {/* 章节导航 + 题目列表 */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-4">
        <Card padding="sm" className="lg:col-span-1 lg:self-start">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-bold text-slate-900">章节目录</h2>
            <span className="text-xs font-medium text-slate-500 tabular-nums">
              {chapters.length} 章
            </span>
          </div>

          <div className="space-y-1">
            <button
              type="button"
              onClick={() => setSelectedChapter('')}
              className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-xs font-semibold transition ${
                selectedChapter === ''
                  ? 'bg-brand-50 text-brand-700'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <span>全部题目</span>
              <span className="tabular-nums">{questions.length}</span>
            </button>

            {chapters.map((ch) => (
              <div
                key={ch.id}
                className={`group flex items-center justify-between rounded-lg px-3 py-2 text-xs transition ${
                  selectedChapter === ch.id
                    ? 'bg-brand-50 font-semibold text-brand-700'
                    : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                <button
                  type="button"
                  onClick={() => setSelectedChapter(ch.id)}
                  className="min-w-0 flex-1 truncate text-left"
                >
                  {ch.title}
                </button>
                <div className="flex items-center gap-1.5">
                  <span className="text-slate-500 tabular-nums">{ch.questionCount}</span>
                  <Link
                    to={`/practice/${bank.id}?mode=chapter&chapterId=${ch.id}`}
                    title="专刷本章"
                    className="rounded p-0.5 text-brand-600 hover:bg-brand-100"
                  >
                    <Play className="h-3 w-3" />
                  </Link>
                  {canManageChapters && (
                    <button
                      type="button"
                      onClick={() => void handleDeleteChapter(ch.id)}
                      className="hidden rounded p-0.5 text-slate-400 hover:text-rose-600 group-hover:inline-block"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>

          {canManageChapters && (
            <form onSubmit={handleAddChapter} className="mt-4 flex gap-1.5 border-t border-slate-100 pt-3">
              <input
                type="text"
                value={newChapterName}
                onChange={(e) => setNewChapterName(e.target.value)}
                placeholder="新章节名称..."
                className={`${INPUT_CLS} h-8 min-w-0 flex-1 text-xs`}
              />
              <Button type="submit" size="sm" variant="secondary">
                添加
              </Button>
            </form>
          )}
        </Card>

        <div className="space-y-3.5 lg:col-span-3">
          <Card padding="sm" className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={selectedDifficultyTier}
                onChange={(e) => setSelectedDifficultyTier(e.target.value as DifficultyTier | '')}
                aria-label="按难度分档筛选"
                className={`${SELECT_CLS} h-8 text-xs`}
              >
                <option value="">全部难度</option>
                {(Object.keys(DIFFICULTY_TIER_LABELS) as DifficultyTier[]).map((tier) => (
                  <option key={tier} value={tier}>
                    {DIFFICULTY_TIER_LABELS[tier]}
                  </option>
                ))}
              </select>

              <select
                value={selectedMinStar}
                onChange={(e) => setSelectedMinStar(Number(e.target.value))}
                aria-label="按最低星级筛选"
                className={`${SELECT_CLS} h-8 text-xs`}
              >
                <option value={0}>全部星级</option>
                <option value={3}>3★ 及以上</option>
                <option value={4}>4★ 及以上</option>
                <option value={5}>5★ 核心精选</option>
              </select>

              {(selectedType || selectedDifficultyTier || selectedMinStar > 0 || selectedChapter) && (
                <>
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<Play className="h-3 w-3" />}
                    onClick={() => navigate(buildFilteredPracticeUrl())}
                  >
                    按当前筛选刷题
                  </Button>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedType('');
                      setSelectedDifficultyTier('');
                      setSelectedMinStar(0);
                      setSelectedChapter('');
                    }}
                    className="text-xs font-medium text-slate-500 hover:text-brand-600"
                  >
                    清空筛选
                  </button>
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="hidden items-center rounded-lg border border-slate-200 bg-slate-100/80 p-0.5 md:inline-flex">
                <button
                  type="button"
                  onClick={() => setQuestionViewMode('card')}
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition ${
                    questionViewMode === 'card'
                      ? 'bg-white text-brand-700 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <LayoutGrid className="h-3.5 w-3.5" />
                  卡片视图
                </button>
                <button
                  type="button"
                  onClick={() => setQuestionViewMode('pta-list')}
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition ${
                    questionViewMode === 'pta-list'
                      ? 'bg-white text-brand-700 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <List className="h-3.5 w-3.5" />
                  Pintia 列表
                </button>
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void loadDetail();
                }}
                className="flex gap-1.5"
              >
                <input
                  type="text"
                  value={keyword}
                  onChange={(e) => setKeyword(e.target.value)}
                  placeholder="库内搜题..."
                  className={`${INPUT_CLS} h-8 w-40 text-xs sm:w-48`}
                />
                <Button type="submit" size="sm" variant="secondary">
                  查询
                </Button>
              </form>
              {bank.canEdit && (
                <Button
                  size="sm"
                  icon={<Plus className="h-3.5 w-3.5" />}
                  onClick={openNewQuestionModal}
                >
                  新增一题
                </Button>
              )}
            </div>
          </Card>

          {questions.length === 0 ? (
            <EmptyState
              icon={<BookOpen className="h-8 w-8" />}
              title="当前筛选范围暂无题目"
              description="可点击右上角「批量导题」快速导入整套试卷，或点击「新增一题」录入"
            />
          ) : questionViewMode === 'pta-list' ? (
            <Card padding="none" className="overflow-hidden">
              <div className="overflow-x-auto">
                <table className="ksb-pta-table w-full min-w-[700px] border-collapse text-left text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50/90 text-[11px] font-semibold uppercase tracking-wide text-slate-600">
                    <tr>
                      <th className="w-14 px-4 py-3">题号</th>
                      <th className="w-20 px-3 py-3">状态</th>
                      <th className="w-28 px-3 py-3">题型</th>
                      <th className="px-3 py-3">题干摘要 &amp; 章节</th>
                      <th className="w-24 px-3 py-3">难度</th>
                      <th className="w-36 px-4 py-3 text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {questions.map((q, idx) => {
                      const subtype = resolveQuestionSubtype(q);
                      const subtypeLabel = getQuestionDisplayTypeLabel(q);
                      const cleanStemLine =
                        q.stem
                          .replace(/```[\s\S]*?```/g, ' [代码片段] ')
                          .replace(/!\[[^\]]*\]\([^)]+\)/g, ' [题图] ')
                          .replace(/\s+/g, ' ')
                          .trim() || '（无文本题干）';
                      return (
                        <tr key={q.id}>
                          <td className="px-4 py-3 font-mono font-bold text-slate-500 tabular-nums">
                            P{String(idx + 1).padStart(3, '0')}
                          </td>
                          <td className="px-3 py-3">
                            {q.record?.lastIsCorrect === true ? (
                              <span className="inline-flex rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 font-mono text-[11px] font-bold text-emerald-700">
                                AC
                              </span>
                            ) : q.record?.lastIsCorrect === false ? (
                              <span className="inline-flex rounded border border-rose-200 bg-rose-50 px-1.5 py-0.5 font-mono text-[11px] font-bold text-rose-700">
                                WA
                              </span>
                            ) : (
                              <span className="font-mono text-[11px] text-slate-400">--</span>
                            )}
                          </td>
                          <td className="px-3 py-3">
                            <Badge tone="brand">{subtypeLabel}</Badge>
                          </td>
                          <td className="max-w-md px-3 py-3">
                            <div className="truncate font-medium text-slate-900">
                              {cleanStemLine}
                            </div>
                            {q.chapterTitle && (
                              <div className="mt-0.5 truncate text-[11px] text-slate-500">
                                {q.chapterTitle}
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-3">
                            <Badge
                              tone={
                                q.difficulty >= 4
                                  ? 'danger'
                                  : q.difficulty <= 2
                                    ? 'success'
                                    : 'neutral'
                              }
                            >
                              {DIFFICULTY_LABELS[q.difficulty] || `难度${q.difficulty}`}
                            </Badge>
                          </td>
                          <td className="px-4 py-3 text-right">
                            <div className="inline-flex items-center justify-end gap-1.5">
                              {subtype === 'program' ? (
                                <Link
                                  to={`/oj/${q.id}`}
                                  className="inline-flex items-center gap-1 rounded border border-brand-200 bg-brand-50 px-2 py-1 text-[11px] font-semibold text-brand-700 hover:bg-brand-100"
                                >
                                  <Terminal className="h-3 w-3" />
                                  进入 OJ
                                </Link>
                              ) : (
                                <Link
                                  to={`/practice/${bank.id}?mode=order&startIndex=${idx}`}
                                  className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:border-brand-300 hover:text-brand-600"
                                >
                                  做题
                                </Link>
                              )}
                              {bank.canEdit && (
                                <button
                                  type="button"
                                  onClick={() => setEditingQ(q)}
                                  className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-brand-600"
                                  title="编辑"
                                >
                                  <Edit3 className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </Card>
          ) : (
            <div className="space-y-3">
              {questions.map((q, idx) => {
                const subtype = resolveQuestionSubtype(q);
                const subtypeLabel = getQuestionDisplayTypeLabel(q);
                return (
                <Card key={q.id} padding="sm" className="sm:p-5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-bold text-slate-500 tabular-nums">#{idx + 1}</span>
                      <Badge tone="brand">{subtypeLabel}</Badge>
                      {subtype === 'program' && (
                        <Link
                          to={`/oj/${q.id}`}
                          className="inline-flex items-center gap-1 rounded border border-brand-200 bg-brand-50 px-2 py-0.5 text-[11px] font-semibold text-brand-700 hover:bg-brand-100"
                        >
                          <Terminal className="h-3 w-3" />
                          进入 OJ
                        </Link>
                      )}
                      <Badge
                        tone={q.difficulty >= 4 ? 'danger' : q.difficulty <= 2 ? 'success' : 'neutral'}
                      >
                        {DIFFICULTY_LABELS[q.difficulty] || `难度${q.difficulty}`}
                      </Badge>
                      {(q.starRating ?? 0) > 0 && (
                        <Badge tone="warning" className="gap-0.5 tabular-nums">
                          <Star className="h-3 w-3 fill-current" />
                          {q.starRating}星
                        </Badge>
                      )}
                      {q.chapterTitle && <Badge tone="neutral">{q.chapterTitle}</Badge>}
                      {q.record?.inMistakeBook && <Badge tone="danger">错题本</Badge>}
                      {q.record && q.record.answeredCount > 0 && q.record.lastIsCorrect === true && (
                        <Badge tone="success">已答对</Badge>
                      )}
                      {q.record &&
                        q.record.answeredCount > 0 &&
                        q.record.lastIsCorrect === false &&
                        !q.record.inMistakeBook && <Badge tone="danger">已答错</Badge>}
                    </div>
                    {bank.canEdit && (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => void handleAiRateBank({ questionIds: [q.id] })}
                          disabled={ratingLoading !== null}
                          className="rounded-lg p-1.5 text-indigo-600 hover:bg-indigo-50 disabled:opacity-40"
                          title="DeepSeek 智能评级此题"
                        >
                          <Sparkles className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingQ(q)}
                          className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-brand-600"
                          title="编辑题目"
                        >
                          <Edit3 className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteQuestion(q.id)}
                          className="rounded-lg p-1.5 text-slate-500 hover:bg-rose-50 hover:text-rose-600"
                          title="删除题目"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    )}
                  </div>

                  <RichCodeText
                    text={q.stem}
                    className="mt-2.5 text-sm font-medium leading-relaxed text-slate-900"
                  />

                  {q.options.length > 0 && (
                    <div className="mt-2.5 grid grid-cols-1 gap-1.5 text-xs sm:grid-cols-2">
                      {q.options.map((opt) => (
                        <div
                          key={opt.key}
                          className={`rounded-lg px-3 py-1.5 ${
                            q.answer.includes(opt.key)
                              ? 'border border-emerald-200 bg-emerald-50 font-semibold text-emerald-800'
                              : 'border border-slate-200 bg-slate-50 text-slate-700'
                          }`}
                        >
                          {opt.key}. <RichCodeText text={opt.content} inline />
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="mt-3 flex flex-wrap items-baseline gap-3 border-t border-slate-100 pt-2.5 text-xs">
                    <div className="flex flex-wrap items-baseline gap-1 font-bold text-emerald-700">
                      <span className="shrink-0">答案：</span>
                      {q.type === 'boolean' ? (
                        <span>{q.answer === 'A' ? '正确' : '错误'}</span>
                      ) : /```|\n|!\[[^\]]*\]\([^)]+\)/.test(q.answer) ? (
                        <RichCodeText text={q.answer} inline />
                      ) : (
                        <span>{q.answer}</span>
                      )}
                    </div>
                    {q.explanation && (
                      <span className="text-slate-600">
                        解析：
                        <RichCodeText text={q.explanation} inline />
                      </span>
                    )}
                    {q.ratingReason && (
                      <span className="text-indigo-700">AI 评级理由：{q.ratingReason}</span>
                    )}
                  </div>
                </Card>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <PrintModal
        open={showPrint}
        onClose={() => setShowPrint(false)}
        title={bank.title}
        subtitle={`${bank.category} · 创建者：${bank.ownerName}`}
        questions={questions}
      />

      <Modal
        open={Boolean(editingQ)}
        onClose={() => setEditingQ(null)}
        title={editingQ?.id ? '编辑试题' : '新增试题'}
        maxWidthClass="max-w-2xl"
      >
        {editingQ && (
          <form onSubmit={handleSaveQuestion} className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={LABEL_CLS}>题型</label>
                <select
                  value={editingQ.type || 'single'}
                  onChange={(e) => {
                    const nextType = e.target.value as QuestionType;
                    const nextOpts: QuestionOption[] =
                      nextType === 'boolean'
                        ? [
                            { key: 'A', content: '正确' },
                            { key: 'B', content: '错误' },
                          ]
                        : nextType === 'fill' || nextType === 'short'
                          ? []
                          : editingQ.options && editingQ.options.length >= 2
                            ? editingQ.options
                            : [
                                { key: 'A', content: '' },
                                { key: 'B', content: '' },
                                { key: 'C', content: '' },
                                { key: 'D', content: '' },
                              ];
                    setEditingQ({ ...editingQ, type: nextType, options: nextOpts });
                  }}
                  className={`${SELECT_CLS} w-full`}
                >
                  {Object.entries(QUESTION_TYPE_LABELS).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={LABEL_CLS}>所属章节</label>
                <select
                  value={editingQ.chapterId || ''}
                  onChange={(e) =>
                    setEditingQ({ ...editingQ, chapterId: e.target.value || null })
                  }
                  className={`${SELECT_CLS} w-full`}
                >
                  <option value="">不划分章节</option>
                  {chapters.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className={LABEL_CLS}>题干内容</label>
              <textarea
                required
                rows={3}
                value={editingQ.stem || ''}
                onChange={(e) => setEditingQ({ ...editingQ, stem: e.target.value })}
                className={TEXTAREA_CLS}
              />
            </div>

            {(editingQ.type === 'single' || editingQ.type === 'multiple') && (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className={LABEL_CLS}>选项列表</label>
                  <button
                    type="button"
                    onClick={() => {
                      const opts = editingQ.options || [];
                      if (opts.length >= 8) return;
                      setEditingQ({
                        ...editingQ,
                        options: [
                          ...opts,
                          { key: String.fromCharCode(65 + opts.length), content: '' },
                        ],
                      });
                    }}
                    className="text-xs font-semibold text-brand-600 hover:underline"
                  >
                    + 增加选项
                  </button>
                </div>
                {(editingQ.options || []).map((opt, idx) => (
                  <div key={opt.key} className="flex items-center gap-2">
                    <span className="w-6 text-center text-xs font-bold text-slate-600">
                      {opt.key}
                    </span>
                    <input
                      type="text"
                      value={opt.content}
                      onChange={(e) => {
                        const next = [...(editingQ.options || [])];
                        next[idx] = { ...opt, content: e.target.value };
                        setEditingQ({ ...editingQ, options: next });
                      }}
                      className={INPUT_CLS}
                    />
                  </div>
                ))}
              </div>
            )}

            <div>
              <label className={LABEL_CLS}>
                标准答案（单选填 A，多选填 ABD，判断填 A=正确 / B=错误，多空用 | 隔开）
              </label>
              <input
                type="text"
                required
                value={editingQ.answer || ''}
                onChange={(e) => setEditingQ({ ...editingQ, answer: e.target.value })}
                className={INPUT_CLS}
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className={LABEL_CLS}>难度评级 (1~5)</label>
                <select
                  value={editingQ.difficulty ?? 2}
                  onChange={(e) =>
                    setEditingQ({ ...editingQ, difficulty: Number(e.target.value) })
                  }
                  className={`${SELECT_CLS} w-full`}
                >
                  {[1, 2, 3, 4, 5].map((lv) => (
                    <option key={lv} value={lv}>
                      {lv} 级 · {DIFFICULTY_LABELS[lv]}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={LABEL_CLS}>星级评分 (0~5)</label>
                <select
                  value={editingQ.starRating ?? 0}
                  onChange={(e) =>
                    setEditingQ({ ...editingQ, starRating: Number(e.target.value) })
                  }
                  className={`${SELECT_CLS} w-full`}
                >
                  <option value={0}>0 · 未评级</option>
                  <option value={1}>1★ · 边缘了解</option>
                  <option value={2}>2★ · 基础常识</option>
                  <option value={3}>3★ · 常规考点</option>
                  <option value={4}>4★ · 高频重点</option>
                  <option value={5}>5★ · 核心压轴</option>
                </select>
              </div>
            </div>

            <div>
              <label className={LABEL_CLS}>试题解析</label>
              <textarea
                rows={3}
                value={editingQ.explanation || ''}
                onChange={(e) => setEditingQ({ ...editingQ, explanation: e.target.value })}
                className={TEXTAREA_CLS}
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button variant="secondary" onClick={() => setEditingQ(null)}>
                取消
              </Button>
              <Button type="submit" loading={savingQ}>
                保存题目
              </Button>
            </div>
          </form>
        )}
      </Modal>

      {/* 统一分享与协作管理弹窗 */}
      <BankShareModal
        open={showShareModal}
        onClose={() => setShowShareModal(false)}
        bankId={bank.id}
        bankTitle={bank.title}
        visibility={bank.visibility}
        canManageShare={canManageShare}
        chapters={chapters}
        onUpdated={() => void loadDetail()}
      />

      {/* 自由自测组卷弹窗 */}
      <SelfTestModal
        open={showSelfTest}
        onClose={() => setShowSelfTest(false)}
        lockedBank={{
          id: bank.id,
          title: bank.title,
          chapters,
          stats,
          questions,
        }}
      />

      <BankAnswerAuditModal
        open={showAnswerAuditModal}
        onClose={() => setShowAnswerAuditModal(false)}
        bankId={bank.id}
        bankTitle={bank.title}
        totalQuestions={stats?.totalCount ?? questions.length}
        autoStart={false}
        onApplied={() => void loadDetail()}
      />

      <BankCompareModal
        open={showCompareModal}
        onClose={() => setShowCompareModal(false)}
        bankId={bank.id}
        bankTitle={bank.title}
        onApplied={() => void loadDetail()}
      />
    </div>
  );
};
