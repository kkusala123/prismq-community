import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  Bookmark,
  StickyNote,
  Play,
  Printer,
  Trash2,
  CheckCircle2,
  Sparkles,
} from 'lucide-react';
import {
  QUESTION_TYPE_LABELS,
  type QuestionBankSummary,
  type QuestionItem,
  type WeaknessClusterItem,
} from '../../shared/types.js';
import { apiFetch } from '../lib/api';
import { useAuth } from '../lib/auth';
import { readViewCache, writeViewCache } from '../lib/viewCache';
import { PrintModal } from '../components/PrintModal';
import {
  KsbMobilePill,
  KsbMobilePrimaryButton,
  KsbMobileSegmented,
  KsbMobileSkeletonCard,
} from '../components/MobileNativeKit';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  INPUT_CLS,
  PageHeader,
  SELECT_CLS,
  Tabs,
} from '../components/ui';

type MistakeRow = QuestionItem & { bankTitle?: string };

export const MistakesPage: React.FC = () => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [tab, setTab] = useState<'mistakes' | 'favorites' | 'notes'>('mistakes');
  const initialCache = readViewCache<{ items: MistakeRow[]; removeThreshold: number }>(
    user?.id,
    'mistakes:mistakes:::'
  );
  const [items, setItems] = useState<MistakeRow[]>(() => initialCache?.items ?? []);
  const [threshold, setThreshold] = useState(() => initialCache?.removeThreshold ?? 3);
  const [banks, setBanks] = useState<QuestionBankSummary[]>(
    () => readViewCache<QuestionBankSummary[]>(user?.id, 'banks:all:list') ?? []
  );
  const [bankId, setBankId] = useState('');
  const [type, setType] = useState('');
  const [keyword, setKeyword] = useState('');
  const [loading, setLoading] = useState(() => !initialCache);
  const [showPrint, setShowPrint] = useState(false);
  const [weaknessClusters, setWeaknessClusters] = useState<WeaknessClusterItem[]>([]);
  const [weaknessSemantic, setWeaknessSemantic] = useState(false);
  const [loadingClusters, setLoadingClusters] = useState(false);

  const loadList = async () => {
    const cacheKey = `mistakes:${tab}:${bankId}:${type}:${keyword.trim()}`;
    const cached = readViewCache<{ items: MistakeRow[]; removeThreshold: number }>(
      user?.id,
      cacheKey
    );
    if (cached) {
      setItems(cached.items);
      setThreshold(cached.removeThreshold || 3);
      setLoading(false);
    } else if (items.length === 0) {
      setLoading(true);
    }
    try {
      const qs = new URLSearchParams({ tab });
      if (bankId) qs.set('bankId', bankId);
      if (type) qs.set('type', type);
      if (keyword.trim()) qs.set('q', keyword.trim());
      const res = await apiFetch<{ items: MistakeRow[]; removeThreshold: number }>(
        `/api/practice/mistakes?${qs.toString()}`
      );
      setItems(res.items);
      setThreshold(res.removeThreshold || 3);
      writeViewCache(user?.id, cacheKey, {
        items: res.items,
        removeThreshold: res.removeThreshold || 3,
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void apiFetch<{ banks: QuestionBankSummary[] }>('/api/banks?scope=all').then((r) => {
      setBanks(r.banks);
      writeViewCache(user?.id, 'banks:all:list', r.banks);
    });
  }, [user?.id]);

  useEffect(() => {
    void loadList();
  }, [tab, bankId, type]);

  useEffect(() => {
    if (tab !== 'mistakes') {
      setWeaknessClusters([]);
      return;
    }
    let cancelled = false;
    setLoadingClusters(true);
    const qs = bankId ? `?bankId=${encodeURIComponent(bankId)}` : '';
    void apiFetch<{
      clusters: WeaknessClusterItem[];
      semanticAvailable?: boolean;
    }>(`/api/practice/weakness-clusters${qs}`)
      .then((res) => {
        if (!cancelled) {
          setWeaknessClusters(res.clusters || []);
          setWeaknessSemantic(Boolean(res.semanticAvailable));
        }
      })
      .catch(() => {
        if (!cancelled) setWeaknessClusters([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingClusters(false);
      });
    return () => {
      cancelled = true;
    };
  }, [tab, bankId]);

  const handleRemoveMistake = async (questionId: string) => {
    await apiFetch(`/api/practice/mistakes/${questionId}`, { method: 'DELETE' });
    setItems((prev) => prev.filter((item) => item.id !== questionId));
  };

  const practiceTargetBank = bankId || 'all';
  const practiceMode = tab === 'favorites' ? 'favorites' : 'mistakes';

  return (
    <div className="space-y-5">
      {/* ==================== 移动端经典原生错题/收藏/笔记 (< 768px) ==================== */}
      <div className="min-w-0 space-y-3 md:hidden">
        <KsbMobileSegmented
          items={[
            { key: 'mistakes', label: '错题本' },
            { key: 'favorites', label: '收藏' },
            { key: 'notes', label: '笔记' },
          ]}
          selectedKey={tab}
          onSelect={(k) => setTab(k)}
        />

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void loadList();
          }}
          className="flex items-center gap-2"
        >
          <input
            type="text"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="搜索题干或解析关键词..."
            className="h-11 min-w-0 flex-1 rounded-[14px] bg-white px-3.5 text-[13px] text-[#1C1C1E] placeholder:text-[#8E8E93] focus:outline-none dark:bg-[#1C1C1E] dark:text-white"
          />
          <KsbMobilePrimaryButton type="submit" className="h-11 px-4">
            筛选
          </KsbMobilePrimaryButton>
        </form>

        {tab === 'mistakes' && items.length > 0 && (
          <div className="flex w-full max-w-full min-w-0 items-center justify-between gap-2 overflow-hidden rounded-[20px] border border-[#CCE3FF] bg-[#EAF3FF] p-3.5 dark:border-[#1B3B5F] dark:bg-[#0A2540]">
            <div className="min-w-0 flex-1">
              <div className="text-[13px] font-bold text-[#0062CC] dark:text-[#64B5FF]">
                共 {items.length} 道待消灭错题
              </div>
              <div className="text-[11px] text-[#636366] dark:text-[#AEAEB2]">
                连续答对 {threshold} 次自动移出错题本
              </div>
            </div>
            <KsbMobilePrimaryButton
              onClick={() => navigate(`/practice/${practiceTargetBank}?mode=mistakes`)}
              className="h-10 shrink-0 px-4 text-[13px]"
            >
              重练错题
            </KsbMobilePrimaryButton>
          </div>
        )}
      </div>

      {/* ==================== 桌面端顶部页头与筛选条 (>= 768px) ==================== */}
      <div className="hidden space-y-5 md:block">
      <PageHeader
        title="错题本 · 收藏夹 · 笔记中心"
        description={`自动归集历史错题，连续答对 ${threshold} 次自动移出（可在系统设置中修改阈值）`}
        actions={
          items.length > 0 ? (
            <>
              <Button
                variant="secondary"
                icon={<Printer className="h-3.5 w-3.5" />}
                onClick={() => setShowPrint(true)}
              >
                打印{tab === 'favorites' ? '收藏' : '错题'}讲义
              </Button>
              <Button
                variant="danger"
                icon={<Play className="h-3.5 w-3.5" />}
                onClick={() => navigate(`/practice/${practiceTargetBank}?mode=${practiceMode}`)}
              >
                专项消灭重练 ({items.length})
              </Button>
            </>
          ) : undefined
        }
      />

      <Card padding="sm" className="flex flex-wrap items-center justify-between gap-3">
        <Tabs
          activeKey={tab}
          onChange={setTab}
          items={[
            { key: 'mistakes', label: '错题本', icon: <AlertCircle className="h-3.5 w-3.5" /> },
            { key: 'favorites', label: '收藏夹', icon: <Bookmark className="h-3.5 w-3.5" /> },
            { key: 'notes', label: '个人笔记', icon: <StickyNote className="h-3.5 w-3.5" /> },
          ]}
        />

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={bankId}
            onChange={(e) => setBankId(e.target.value)}
            className={`${SELECT_CLS} h-8 text-xs`}
          >
            <option value="">全部题库</option>
            {banks.map((b) => (
              <option key={b.id} value={b.id}>
                {b.title}
              </option>
            ))}
          </select>

          <select
            value={type}
            onChange={(e) => setType(e.target.value)}
            className={`${SELECT_CLS} h-8 text-xs`}
          >
            <option value="">全部题型</option>
            {Object.entries(QUESTION_TYPE_LABELS).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void loadList();
            }}
            className="flex gap-1.5"
          >
            <input
              type="text"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder="搜关键词..."
              className={`${INPUT_CLS} h-8 w-36 text-xs`}
            />
            <Button type="submit" size="sm" variant="secondary">
              筛选
            </Button>
          </form>
        </div>
      </Card>
      </div>

      {tab === 'mistakes' && weaknessClusters.length > 0 && (
        <Card padding="md" className="ksb-mobile-surface space-y-3 border-indigo-200/80 bg-indigo-50/40 dark:border-indigo-500/30 dark:bg-indigo-950/20">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-bold text-indigo-900 dark:text-indigo-200">
              <Sparkles className="h-4 w-4 text-indigo-600" />
              <span>薄弱知识点聚合分析（{weaknessSemantic ? 'BGE-M3 语义聚类' : '按章节主题归类'}）</span>
            </div>
            <span className="text-[11px] text-slate-500">
              共归纳 {weaknessClusters.length} 个薄弱专题
            </span>
          </div>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {weaknessClusters.slice(0, 6).map((c) => (
              <div
                key={c.clusterId}
                className="flex flex-col justify-between rounded-xl border border-indigo-200/70 bg-white p-3 text-xs shadow-xs dark:border-slate-700 dark:bg-slate-900/70"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <span className="font-bold text-slate-900 dark:text-white line-clamp-1">{c.label}</span>
                    <Badge tone="danger">{c.questionCount} 题 · 错 {c.totalWrongCount} 次</Badge>
                  </div>
                  {c.sampleStems[0] && (
                    <p className="mt-1.5 line-clamp-2 text-[11px] text-slate-500">{c.sampleStems[0]}</p>
                  )}
                </div>
                <div className="mt-2.5 flex justify-end">
                  <Button
                    size="sm"
                    variant="ai"
                    icon={<Play className="h-3 w-3" />}
                    onClick={() =>
                      navigate(
                        `/practice/${bankId || 'all'}?mode=sequential&questionIds=${encodeURIComponent(
                          c.questionIds.join(',')
                        )}`
                      )
                    }
                  >
                    专攻此薄弱簇
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}
      {tab === 'mistakes' && loadingClusters && weaknessClusters.length === 0 && (
        <div className="text-[11px] text-slate-400">正在进行薄弱知识点语义聚类…</div>
      )}

      {loading && items.length === 0 ? (
        <div className="space-y-3">
          <KsbMobileSkeletonCard heightClass="h-[168px]" />
          <KsbMobileSkeletonCard heightClass="h-[168px]" />
          <KsbMobileSkeletonCard heightClass="h-[168px]" />
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          icon={<CheckCircle2 className="h-10 w-10 text-emerald-400" />}
          title={
            tab === 'mistakes'
              ? '当前没有待消灭的错题'
              : tab === 'favorites'
                ? '暂无收藏的题目'
                : '暂无记录个人笔记的题目'
          }
          description="在刷题页面可以随时点击收藏或添加个人备考笔记"
        />
      ) : (
        <div className="min-w-0 space-y-3">
          {items.map((item) => (
            <Card key={item.id} className="ksb-mobile-surface">
              <div className="mb-2.5 flex min-w-0 flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <Badge tone="brand">{QUESTION_TYPE_LABELS[item.type]}</Badge>
                  {item.bankTitle && <Badge tone="neutral">{item.bankTitle}</Badge>}
                  {item.record && item.record.wrongCount > 0 && (
                    <Badge tone="danger">
                      错 {item.record.wrongCount} 次 · 已连对 {item.record.consecutiveCorrect}/{threshold}
                    </Badge>
                  )}
                </div>

                {tab === 'mistakes' && (
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<Trash2 className="h-3.5 w-3.5" />}
                    onClick={() => void handleRemoveMistake(item.id)}
                  >
                    标为已掌握移出
                  </Button>
                )}
              </div>

              <p className="min-w-0 whitespace-pre-wrap break-words text-sm font-medium leading-relaxed text-slate-900 [overflow-wrap:anywhere]">
                {item.stem}
              </p>

              {item.options.length > 0 && (
                <div className="mt-2.5 grid min-w-0 grid-cols-1 gap-1.5 text-xs sm:grid-cols-2">
                  {item.options.map((opt) => (
                    <div
                      key={opt.key}
                      className={`min-w-0 break-words rounded-lg border px-3 py-1.5 [overflow-wrap:anywhere] ${
                        item.answer.includes(opt.key)
                          ? 'border-emerald-200 bg-emerald-50 font-semibold text-emerald-800'
                          : 'border-slate-200 bg-slate-50 text-slate-700'
                      }`}
                    >
                      {opt.key}. {opt.content}
                    </div>
                  ))}
                </div>
              )}

              <div className="mt-3 min-w-0 space-y-1 border-t border-slate-100 pt-2.5 text-xs">
                <div className="break-words font-bold text-emerald-700 [overflow-wrap:anywhere]">
                  标准答案：
                  {item.type === 'boolean'
                    ? item.answer === 'A'
                      ? '正确'
                      : '错误'
                    : item.answer}
                </div>
                {item.explanation && (
                  <div className="break-words text-slate-600 [overflow-wrap:anywhere]">解析：{item.explanation}</div>
                )}
                {item.record?.note && (
                  <div className="mt-1 break-words rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-amber-900 [overflow-wrap:anywhere]">
                    我的笔记：{item.record.note}
                  </div>
                )}
              </div>
            </Card>
          ))}
        </div>
      )}

      <PrintModal
        open={showPrint}
        onClose={() => setShowPrint(false)}
        title={tab === 'favorites' ? '棱题 · PrismQ · 收藏题集讲义' : '棱题 · PrismQ · 错题复盘讲义'}
        questions={items}
      />
    </div>
  );
};
