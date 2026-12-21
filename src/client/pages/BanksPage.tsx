import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Plus,
  BookOpen,
  Globe,
  Lock,
  Trash2,
  Play,
  Check,
  Search,
  FileUp,
  Share2,
  KeyRound,
  LogOut,
  ShieldCheck,
} from 'lucide-react';
import type { QuestionBankSummary } from '../../shared/types.js';
import { extractShareCode } from '../../shared/shareCode.js';
import { apiFetch } from '../lib/api';
import { useAuth } from '../lib/auth';
import { readViewCache, writeViewCache } from '../lib/viewCache';
import { BankAnswerAuditModal } from '../components/BankAnswerAuditModal';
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
  EmptyState,
  INPUT_CLS,
  LABEL_CLS,
  Modal,
  PageHeader,
  SELECT_CLS,
  TEXTAREA_CLS,
  Tabs,
} from '../components/ui';

export const BanksPage: React.FC = () => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const rawScope = searchParams.get('scope');
  const scope: 'mine' | 'shared' | 'public' =
    rawScope === 'public' ? 'public' : rawScope === 'shared' ? 'shared' : 'mine';
  const urlQuery = searchParams.get('q') || '';

  const initialCacheKey = `banks:${scope}:${urlQuery.trim()}`;
  const [banks, setBanks] = useState<QuestionBankSummary[]>(
    () => readViewCache<QuestionBankSummary[]>(user?.id, initialCacheKey) ?? []
  );
  const [loading, setLoading] = useState(
    () => !readViewCache<QuestionBankSummary[]>(user?.id, initialCacheKey)
  );
  const [keyword, setKeyword] = useState(urlQuery);
  const [selectedCategory, setSelectedCategory] = useState('全部');
  const [showCreate, setShowCreate] = useState(false);

  const [newTitle, setNewTitle] = useState('');
  const [newCategory, setNewCategory] = useState('计算机与运维');
  const [newDesc, setNewDesc] = useState('');
  const [newVisibility, setNewVisibility] = useState<'private' | 'public'>('private');
  const [creating, setCreating] = useState(false);
  const [cloningId, setCloningId] = useState<string | null>(null);

  // 分享码加入私密题库弹窗
  const [showJoinModal, setShowJoinModal] = useState(false);
  const [joinCode, setJoinCode] = useState('');
  const [auditBankTarget, setAuditBankTarget] = useState<QuestionBankSummary | null>(null);
  const [joinPassword, setJoinPassword] = useState('');
  const [joinError, setJoinError] = useState('');
  const [joiningShare, setJoiningShare] = useState(false);

  const fetchBanks = async (currentScope: string, q: string) => {
    const cacheKey = `banks:${currentScope}:${q.trim()}`;
    const cached = readViewCache<QuestionBankSummary[]>(user?.id, cacheKey);
    if (cached) {
      setBanks(cached);
      setLoading(false);
    } else if (banks.length === 0) {
      setLoading(true);
    }
    try {
      const qs = new URLSearchParams({ scope: currentScope });
      if (q.trim()) qs.set('q', q.trim());
      const res = await apiFetch<{ banks: QuestionBankSummary[] }>(`/api/banks?${qs.toString()}`);
      setBanks(res.banks);
      writeViewCache(user?.id, cacheKey, res.banks);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setKeyword(urlQuery);
    setSelectedCategory('全部');
    void fetchBanks(scope, urlQuery);
  }, [scope, urlQuery]);

  const categories = useMemo(() => {
    const set = new Set<string>();
    for (const b of banks) {
      if (b.category && b.category.trim()) {
        set.add(b.category.trim());
      }
    }
    return ['全部', ...Array.from(set)];
  }, [banks]);

  const filteredBanks = useMemo(() => {
    if (selectedCategory === '全部') return banks;
    return banks.filter((b) => (b.category || '').trim() === selectedCategory);
  }, [banks, selectedCategory]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim()) return;
    setCreating(true);
    try {
      const res = await apiFetch<{ id: string }>('/api/banks', {
        method: 'POST',
        json: {
          title: newTitle.trim(),
          category: newCategory.trim() || '默认分类',
          description: newDesc.trim(),
          visibility: newVisibility,
        },
      });
      setShowCreate(false);
      setNewTitle('');
      setNewDesc('');
      navigate(`/banks/${res.id}`);
    } finally {
      setCreating(false);
    }
  };

  const handleSubscribe = async (id: string, alreadyShared?: boolean) => {
    if (alreadyShared) {
      navigate(`/banks/${id}`);
      return;
    }
    setCloningId(id);
    try {
      await apiFetch(`/api/banks/${id}/subscribe`, { method: 'POST' });
      void fetchBanks(scope, keyword);
    } finally {
      setCloningId(null);
    }
  };

  const handleDelete = async (id: string, title: string) => {
    if (!window.confirm(`确定要删除题库「${title}」吗？题库内所有试题也会一并删除且不可恢复。`)) {
      return;
    }
    await apiFetch(`/api/banks/${id}`, { method: 'DELETE' });
    void fetchBanks(scope, keyword);
  };

  const handleLeaveShared = async (id: string, title: string) => {
    if (!user) return;
    if (!window.confirm(`确定将共享题库「${title}」从您的共享列表移出吗？`)) {
      return;
    }
    await apiFetch(`/api/banks/${id}/subscribe`, { method: 'DELETE' });
    void fetchBanks(scope, keyword);
  };

  const handleJoinByCode = async (e: React.FormEvent) => {
    e.preventDefault();
    const extracted = extractShareCode(joinCode);
    if (!extracted) return;
    setJoiningShare(true);
    setJoinError('');
    try {
      const res = await apiFetch<{ bankId: string }>('/api/banks/share/join', {
        method: 'POST',
        json: {
          shareCode: extracted,
          password: joinPassword.trim(),
        },
      });
      setShowJoinModal(false);
      setJoinCode('');
      setJoinPassword('');
      navigate(`/banks/${res.bankId}`);
    } catch (err) {
      setJoinError(err instanceof Error ? err.message : '加入私密题库失败');
    } finally {
      setJoiningShare(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* ==================== 移动端经典原生题库页 (< 768px) ==================== */}
      <div className="min-w-0 space-y-3 md:hidden">
        <KsbMobileSegmented
          items={[
            { key: 'mine', label: '我的题库' },
            { key: 'shared', label: '好友分享' },
            { key: 'public', label: '公共广场' },
          ]}
          selectedKey={scope}
          onSelect={(k) => {
            const next: Record<string, string> = { scope: k };
            if (keyword.trim()) next.q = keyword.trim();
            setSearchParams(next);
          }}
        />

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void fetchBanks(scope, keyword);
          }}
          className="flex items-center gap-2"
        >
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8E8E93]" />
            <input
              type="text"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder="搜索题库名称..."
              className="h-11 w-full rounded-[14px] bg-white pl-10 pr-3 text-[13px] text-[#1C1C1E] placeholder:text-[#8E8E93] focus:outline-none dark:bg-[#1C1C1E] dark:text-white"
            />
          </div>
          <KsbMobileSecondaryButton type="submit" className="bg-white dark:bg-[#1C1C1E]">
            筛选
          </KsbMobileSecondaryButton>
        </form>

        <div className="grid grid-cols-2 gap-2">
          <KsbMobileSecondaryButton
            onClick={() => navigate('/import?tab=standard-doc')}
            className="w-full bg-white dark:bg-[#1C1C1E]"
          >
            导入题库
          </KsbMobileSecondaryButton>
          <KsbMobileSecondaryButton
            onClick={() => {
              setJoinError('');
              setShowJoinModal(true);
            }}
            className="w-full bg-white text-[#5856D6] dark:bg-[#1C1C1E] dark:text-[#5E5CE6]"
          >
            分享码加入
          </KsbMobileSecondaryButton>
        </div>

        {categories.length > 1 && (
          <div className="no-scrollbar flex flex-nowrap items-center gap-1.5 overflow-x-auto py-0.5">
            {categories.map((cat) => {
              const active = selectedCategory === cat;
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setSelectedCategory(cat)}
                  className={`shrink-0 whitespace-nowrap rounded-full px-3.5 py-1.5 text-[12px] font-semibold transition ${
                    active
                      ? 'bg-[#EAF3FF] text-[#0062CC] dark:bg-[#0A2540] dark:text-[#64B5FF]'
                      : 'bg-white text-[#636366] dark:bg-[#1C1C1E] dark:text-[#AEAEB2]'
                  }`}
                >
                  {cat}
                </button>
              );
            })}
          </div>
        )}

        {loading && banks.length === 0 ? (
          <div className="space-y-3">
            <KsbMobileSkeletonCard heightClass="h-[176px]" />
            <KsbMobileSkeletonCard heightClass="h-[176px]" />
            <KsbMobileSkeletonCard heightClass="h-[176px]" />
          </div>
        ) : filteredBanks.length === 0 ? (
          <KsbMobileCard className="py-10 text-center">
            <BookOpen className="mx-auto h-10 w-10 text-[#8E8E93]" />
            <div className="mt-2.5 text-[15px] font-bold text-[#1C1C1E] dark:text-white">
              {scope === 'mine' ? '暂无自建题库' : '暂无可用题库'}
            </div>
            <p className="mt-1 text-[12px] text-[#636366] dark:text-[#AEAEB2]">
              可点击右下角 + 新建题库，或通过 Excel / Word 一键导题
            </p>
            <div className="mt-4 flex justify-center gap-2">
              <KsbMobilePrimaryButton onClick={() => setShowCreate(true)}>
                新建题库
              </KsbMobilePrimaryButton>
            </div>
          </KsbMobileCard>
        ) : (
          <div className="space-y-3">
            {filteredBanks.map((b) => {
              const isOwner = b.ownerId === user?.id || user?.role === 'admin';
              const pct =
                b.questionCount > 0 ? Math.round((b.practicedCount / b.questionCount) * 100) : 0;
              return (
                <KsbMobileCard key={b.id} className="space-y-3">
                  <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                      <KsbMobilePill tone="brandSolid">{b.category || '题库'}</KsbMobilePill>
                      <KsbMobilePill tone={b.visibility === 'public' ? 'success' : 'neutral'}>
                        {b.visibility === 'public' ? '公开共享' : '个人私有'}
                      </KsbMobilePill>
                      {b.sharedWithMe && <KsbMobilePill tone="ai">快捷方式</KsbMobilePill>}
                      {b.hasUpdate && <KsbMobilePill tone="warning">有更新</KsbMobilePill>}
                    </div>
                    <span className="shrink-0 text-[12px] font-semibold text-[#8E8E93] tabular-nums">
                      {b.questionCount} 题
                    </span>
                  </div>

                  <div onClick={() => navigate(`/banks/${b.id}`)} className="min-w-0 cursor-pointer">
                    <div className="break-words text-[17px] font-bold leading-snug text-[#1C1C1E] [overflow-wrap:anywhere] dark:text-white">
                      {b.title}
                    </div>
                    {b.description && (
                      <div className="mt-1 line-clamp-1 break-words text-[12px] text-[#636366] [overflow-wrap:anywhere] dark:text-[#AEAEB2]">
                        {b.description}
                      </div>
                    )}
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px] text-[#8E8E93] tabular-nums">
                      <span>已练 {pct}% · {b.chapterCount} 章节</span>
                      {b.mistakeCount > 0 && (
                        <span className="font-semibold text-[#FF3B30] dark:text-[#FF453A]">
                          错题 {b.mistakeCount}
                        </span>
                      )}
                    </div>
                    <div className="h-[4px] w-full overflow-hidden rounded-full bg-[#F2F2F7] dark:bg-[#2C2C2E]">
                      <div
                        className="h-full rounded-full bg-[#007AFF] dark:bg-[#0A84FF]"
                        style={{ width: `${Math.min(100, pct)}%` }}
                      />
                    </div>
                  </div>

                  <div className="flex min-w-0 flex-wrap items-center gap-2 pt-0.5">
                    <KsbMobileSecondaryButton
                      onClick={() => navigate(`/banks/${b.id}`)}
                      className="h-10 min-w-0 flex-1 px-2.5 text-[13px]"
                    >
                      查看详情
                    </KsbMobileSecondaryButton>
                    <KsbMobilePrimaryButton
                      onClick={() => navigate(`/practice/${b.id}?mode=sequential`)}
                      className="h-10 min-w-0 flex-1 px-2.5 text-[13px]"
                    >
                      开始刷题
                    </KsbMobilePrimaryButton>
                    {!isOwner && (
                      <KsbMobileSecondaryButton
                        onClick={() => void handleSubscribe(b.id, b.sharedWithMe)}
                        className="h-10 shrink-0 px-3 text-[13px]"
                      >
                        {b.sharedWithMe ? '已加入' : '加入'}
                      </KsbMobileSecondaryButton>
                    )}
                  </div>
                </KsbMobileCard>
              );
            })}
          </div>
        )}

        <KsbMobileFab onClick={() => setShowCreate(true)} ariaLabel="新建题库" />
      </div>

      {/* ==================== 桌面端保留原有列表与过滤视图 (>= 768px) ==================== */}
      <div className="hidden space-y-4 md:block">
      <PageHeader
        title="题库中心"
        description="管理您的专属私有题库、查看共享题库，零副本一键加入学习并保持原题库实时同步"
        actions={
          <>
            <Button
              variant="secondary"
              icon={<KeyRound className="h-3.5 w-3.5 text-indigo-600" />}
              onClick={() => {
                setJoinError('');
                setShowJoinModal(true);
              }}
            >
              分享码加入
            </Button>
            <Button
              variant="outline"
              icon={<FileUp className="h-3.5 w-3.5" />}
              onClick={() => navigate('/import?tab=standard-doc')}
            >
              Excel / Word 导题
            </Button>
            <Button icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setShowCreate(true)}>
              新建题库
            </Button>
          </>
        }
      />

      {/* 棱题 · PrismQ 分类筛选与搜索面板 */}
      <Card padding="md" className="space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Tabs
            activeKey={scope}
            onChange={(k) => {
              const next: Record<string, string> = { scope: k };
              if (keyword.trim()) next.q = keyword.trim();
              setSearchParams(next);
            }}
            items={[
              { key: 'mine', label: '我的题库' },
              { key: 'shared', label: '好友分享给我' },
              { key: 'public', label: '公共题库广场' },
            ]}
          />

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void fetchBanks(scope, keyword);
            }}
            className="flex w-full max-w-xs gap-2"
          >
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#909399]" />
              <input
                type="text"
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                placeholder="搜索题库名称或简介..."
                className={`${INPUT_CLS} pl-8`}
              />
            </div>
            <Button type="submit" variant="secondary">
              筛选
            </Button>
          </form>
        </div>

        {/* 动态分类胶囊条 */}
        {categories.length > 1 && (
          <div className="flex flex-wrap items-center gap-2 border-t border-[#F0F2F5] pt-3 text-xs">
            <span className="font-semibold text-[#606266]">题库分类：</span>
            {categories.map((cat) => {
              const active = selectedCategory === cat;
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setSelectedCategory(cat)}
                  className={`rounded-[4px] px-3 py-1 font-medium transition ${
                    active
                      ? 'bg-brand-50 font-semibold text-brand-600'
                      : 'text-[#606266] hover:bg-[#F5F7FA] hover:text-brand-600'
                  }`}
                >
                  {cat}
                </button>
              );
            })}
          </div>
        )}
      </Card>

      {/* 棱题 · PrismQ 清晰列表行视图 */}
      {loading && banks.length === 0 ? (
        <div className="h-[280px] w-full animate-pulse rounded-xl bg-white dark:bg-[#111622]" />
      ) : filteredBanks.length === 0 ? (
        <EmptyState
          icon={<BookOpen className="h-10 w-10" />}
          title={
            scope === 'mine'
              ? '当前筛选下暂无个人题库'
              : scope === 'shared'
                ? '暂无好友向您私密分享的题库'
                : '暂无匹配的公共题库'
          }
          description={
            scope === 'shared'
              ? '可点击右上角「分享码加入」输入好友发送的分享码与口令，或请对方在题库详情中定向授权您的账号'
              : '点击下方按钮创建新题库、导入 Excel/Word 文档，或浏览公共广场'
          }
          action={
            <div className="flex flex-wrap justify-center gap-2">
              {scope === 'shared' ? (
                <Button onClick={() => setShowJoinModal(true)}>分享码加入</Button>
              ) : (
                <>
                  <Button onClick={() => setShowCreate(true)}>新建题库</Button>
                  <Button
                    variant="outline"
                    onClick={() => navigate('/import?tab=standard-doc')}
                  >
                    Excel / Word 导题
                  </Button>
                </>
              )}
              {scope !== 'public' && (
                <Button
                  variant="secondary"
                  onClick={() => setSearchParams({ scope: 'public' })}
                >
                  逛逛公共广场
                </Button>
              )}
            </div>
          }
        />
      ) : (
        <Card padding="none" className="divide-y divide-[#F0F2F5] overflow-hidden">
          {filteredBanks.map((b) => {
            const isOwner = b.ownerId === user?.id || user?.role === 'admin';
            const pct =
              b.questionCount > 0 ? Math.round((b.practicedCount / b.questionCount) * 100) : 0;

            return (
              <div
                key={b.id}
                className="flex flex-col justify-between gap-4 px-5 py-4 transition hover:bg-[#FAFBFD] md:flex-row md:items-center"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="shrink-0 rounded-[4px] bg-brand-600 px-2 py-0.5 text-[11px] font-bold text-white">
                      {b.category || '题库'}
                    </span>
                    <Link
                      to={`/banks/${b.id}`}
                      className="truncate text-base font-bold text-[#303133] transition hover:text-brand-600"
                    >
                      {b.title}
                    </Link>
                    <Badge tone={b.visibility === 'public' ? 'success' : 'neutral'}>
                      {b.visibility === 'public' ? (
                        <>
                          <Globe className="h-3 w-3" /> 公开共享
                        </>
                      ) : (
                        <>
                          <Lock className="h-3 w-3" /> 个人私有
                        </>
                      )}
                    </Badge>
                    {b.visibility === 'private' && b.sharedWithMe && (
                      <Badge tone="ai">
                        <Share2 className="h-3 w-3" /> 快捷方式 · 实时同步
                      </Badge>
                    )}
                    {b.sharedWithMe && b.visibility === 'public' && (
                      <Badge tone="ai">快捷方式 · 实时同步</Badge>
                    )}
                    {b.hasUpdate && (
                      <Badge tone="warning">
                        原题库有更新{b.updateCount && b.updateCount > 1 ? ` (+${b.updateCount})` : ''}
                      </Badge>
                    )}
                    {b.shareRole === 'editor' && (
                      <Badge tone="ai">协作编辑</Badge>
                    )}
                    {(b.allowedChapterIds?.length ?? 0) > 0 && (
                      <Badge tone="warning">
                        限定 {b.allowedChapterIds!.length} 章
                      </Badge>
                    )}
                    {b.visibility === 'private' &&
                      b.ownerId === user?.id &&
                      (Boolean(b.shareEnabled) || (b.sharedUserCount ?? 0) > 0) && (
                        <Badge tone="ai">
                          <Share2 className="h-3 w-3" /> 已私密分享
                          {(b.sharedUserCount ?? 0) > 0 ? ` (${b.sharedUserCount}人)` : ''}
                        </Badge>
                      )}
                  </div>

                  {b.description && (
                    <p className="mt-1 line-clamp-1 text-xs text-[#606266]">{b.description}</p>
                  )}
                  {b.hasUpdate && b.lastChangeSummary && (
                    <p className="mt-1 line-clamp-1 text-xs font-medium text-amber-700">
                      最新变更：{b.lastChangeSummary}
                    </p>
                  )}

                  <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-[#606266] tabular-nums">
                    <span>
                      共 <strong className="text-[#303133]">{b.questionCount}</strong> 题
                    </span>
                    <span>{b.chapterCount} 章节</span>
                    <span>已练 {pct}%</span>
                    {b.mistakeCount > 0 && (
                      <span className="font-semibold text-rose-600">错题 {b.mistakeCount}</span>
                    )}
                    {b.visibility === 'public' && <span>克隆 {b.cloneCount} 次</span>}
                    <span className="text-[#909399]">创建者：{b.ownerName}</span>
                  </div>

                  <div className="mt-2.5 h-1.5 max-w-md overflow-hidden rounded-full bg-[#EBEEF5]">
                    <div
                      className="h-full rounded-full bg-brand-600 transition-all"
                      style={{ width: `${Math.min(100, pct)}%` }}
                    />
                  </div>
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => navigate(`/banks/${b.id}`)}
                  >
                    查看详情
                  </Button>
                  <Button
                    size="sm"
                    icon={<Play className="h-3 w-3" />}
                    onClick={() => navigate(`/practice/${b.id}?mode=sequential`)}
                  >
                    开始刷题
                  </Button>
                  {isOwner && b.questionCount > 0 && (
                    <Button
                      size="sm"
                      variant="ai"
                      icon={<ShieldCheck className="h-3 w-3" />}
                      onClick={() => setAuditBankTarget(b)}
                    >
                      AI 校题
                    </Button>
                  )}
                  {!isOwner && (
                    <Button
                      size="sm"
                      variant={b.sharedWithMe ? 'secondary' : 'outline'}
                      loading={cloningId === b.id}
                      icon={
                        cloningId !== b.id ? (
                          b.sharedWithMe ? (
                            <Check className="h-3 w-3 text-emerald-600" />
                          ) : (
                            <Plus className="h-3 w-3" />
                          )
                        ) : undefined
                      }
                      onClick={() => void handleSubscribe(b.id, b.sharedWithMe)}
                    >
                      {b.sharedWithMe ? '已加入' : '加入学习'}
                    </Button>
                  )}
                  {b.sharedWithMe && b.ownerId !== user?.id && (
                    <button
                      type="button"
                      onClick={() => void handleLeaveShared(b.id, b.title)}
                      title="退出分享"
                      aria-label="退出分享"
                      className="rounded-md p-1.5 text-[#909399] transition hover:bg-rose-50 hover:text-rose-600"
                    >
                      <LogOut className="h-4 w-4" />
                    </button>
                  )}
                  {isOwner && (
                    <button
                      type="button"
                      onClick={() => void handleDelete(b.id, b.title)}
                      title="删除题库"
                      aria-label="删除题库"
                      className="rounded-md p-1.5 text-[#909399] transition hover:bg-rose-50 hover:text-rose-600"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </Card>
      )}
      </div>

      <Modal open={showJoinModal} onClose={() => setShowJoinModal(false)} title="通过分享码加入私密题库">
        <form onSubmit={handleJoinByCode} className="space-y-4">
          {joinError && <Alert tone="error">{joinError}</Alert>}
          <div>
            <label className={LABEL_CLS}>8 位私密分享码</label>
            <input
              type="text"
              required
              value={joinCode}
              onChange={(e) => setJoinCode(e.target.value)}
              placeholder="例如：AB34XY78"
              className={`${INPUT_CLS} font-mono uppercase`}
            />
          </div>
          <div>
            <label className={LABEL_CLS}>访问口令（若创建者未设置口令可留空）</label>
            <input
              type="password"
              value={joinPassword}
              onChange={(e) => setJoinPassword(e.target.value)}
              placeholder="可选：输入分享访问口令"
              className={INPUT_CLS}
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={() => setShowJoinModal(false)}>
              取消
            </Button>
            <Button type="submit" loading={joiningShare}>
              验证并加入
            </Button>
          </div>
        </form>
      </Modal>

      <Modal open={showCreate} onClose={() => setShowCreate(false)} title="新建题库">
        <form onSubmit={handleCreate} className="space-y-4">
          <div>
            <label className={LABEL_CLS}>题库名称</label>
            <input
              type="text"
              required
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="例如：2026 软考高项核心真题库"
              className={INPUT_CLS}
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={LABEL_CLS}>分类标签</label>
              <input
                type="text"
                value={newCategory}
                onChange={(e) => setNewCategory(e.target.value)}
                placeholder="如：考公/财会/运维"
                className={INPUT_CLS}
              />
            </div>
            <div>
              <label className={LABEL_CLS}>可见性</label>
              <select
                value={newVisibility}
                onChange={(e) => setNewVisibility(e.target.value as 'private' | 'public')}
                className={`${SELECT_CLS} w-full`}
              >
                <option value="private">个人私有</option>
                <option value="public">公开到公共广场</option>
              </select>
            </div>
          </div>
          <div>
            <label className={LABEL_CLS}>简介说明</label>
            <textarea
              rows={3}
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
              placeholder="可选，简要说明适用科目或来源"
              className={TEXTAREA_CLS}
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={() => setShowCreate(false)}>
              取消
            </Button>
            <Button type="submit" loading={creating}>
              创建并进入
            </Button>
          </div>
        </form>
      </Modal>

      <BankAnswerAuditModal
        open={Boolean(auditBankTarget)}
        onClose={() => setAuditBankTarget(null)}
        bankId={auditBankTarget?.id || ''}
        bankTitle={auditBankTarget?.title || ''}
        totalQuestions={auditBankTarget?.questionCount || 0}
        autoStart={false}
        onApplied={() => void fetchBanks(scope, keyword)}
      />
    </div>
  );
};
