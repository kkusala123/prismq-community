import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Edit3,
  FileDiff,
  FileUp,
  Layers,
  ListFilter,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  QUESTION_TYPE_LABELS,
  type BankCompareResult,
  type BankReimportChangeField,
  type BankReimportDiffPair,
  type BankReimportSideItem,
  type ParsedQuestionDraft,
} from '../../shared/types.js';
import { apiFetch } from '../lib/api';
import { RichCodeText } from './RichCodeText';
import { Alert, Badge, Button, EmptyState, INPUT_CLS, Modal, TEXTAREA_CLS } from './ui';

interface BankCompareModalProps {
  open: boolean;
  onClose: () => void;
  bankId: string;
  bankTitle: string;
  onApplied: () => void;
  initialDrafts?: ParsedQuestionDraft[];
  initialFilename?: string;
}

type CategoryTab = 'modified' | 'added' | 'removed' | 'unchanged' | 'all';
type FieldFilter = 'all' | 'answer' | 'stem' | 'options' | 'explanation';
type StrategyPreset = 'merge' | 'mirror' | 'answerOnly';

const FIELD_LABELS: Record<BankReimportChangeField, string> = {
  type: '题型变更',
  stem: '题干/图文/代码变更',
  options: '选项变更',
  answer: '答案差异',
  explanation: '解析变更',
  chapter: '章节变更',
};

const MATCH_KIND_LABELS: Record<BankReimportDiffPair['matchKind'], string> = {
  exact: '精确题干匹配',
  skeleton: '图文/代码骨架匹配',
  similarity: '高相似度匹配',
  none: '未配对',
};

const PAGE_SIZE = 25;

function synthesizeFallbackPairs(data: BankCompareResult): BankReimportDiffPair[] {
  const mod: BankReimportDiffPair[] = data.answerDiffs.map((d) => ({
    pairId: `mod-${d.questionId}`,
    status: 'modified',
    matchKind: 'exact',
    changedFields: ['answer'],
    oldItem: {
      questionId: d.questionId,
      index: 0,
      type: d.type,
      stem: d.stem,
      options: d.bankOptions,
      answer: d.bankAnswer,
      explanation: d.bankExplanation,
      chapterTitle: '',
      difficulty: 2,
      tags: [],
    },
    newItem: {
      questionId: d.questionId,
      index: 0,
      type: d.type,
      stem: d.stem,
      options: d.fileOptions,
      answer: d.fileAnswer,
      explanation: d.fileExplanation,
      chapterTitle: '',
      difficulty: 2,
      tags: [],
    },
  }));
  const added: BankReimportDiffPair[] = data.onlyInFile.map((f) => ({
    pairId: `add-${f.index}`,
    status: 'added',
    matchKind: 'none',
    changedFields: [],
    oldItem: null,
    newItem: {
      index: f.index,
      type: f.type,
      stem: f.stem,
      options: f.options,
      answer: f.answer,
      explanation: f.explanation,
      chapterTitle: f.chapterTitle || '',
      difficulty: f.difficulty,
      tags: f.tags,
    },
  }));
  const removed: BankReimportDiffPair[] = data.onlyInBank.map((q) => ({
    pairId: `rem-${q.questionId}`,
    status: 'removed',
    matchKind: 'none',
    changedFields: [],
    oldItem: {
      questionId: q.questionId,
      index: 0,
      type: q.type,
      stem: q.stem,
      options: [],
      answer: q.answer,
      explanation: '',
      chapterTitle: '',
      difficulty: 2,
      tags: [],
    },
    newItem: null,
  }));
  return [...mod, ...added, ...removed];
}

export const BankCompareModal: React.FC<BankCompareModalProps> = ({
  open,
  onClose,
  bankId,
  bankTitle,
  onApplied,
  initialDrafts,
  initialFilename,
}) => {
  const [uploading, setUploading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [result, setResult] = useState<BankCompareResult | null>(null);
  const [pairs, setPairs] = useState<BankReimportDiffPair[]>([]);

  const [tab, setTab] = useState<CategoryTab>('modified');
  const [fieldFilter, setFieldFilter] = useState<FieldFilter>('all');
  const [viewMode, setViewMode] = useState<'list' | 'focus'>('list');
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(1);
  const [focusPairId, setFocusPairId] = useState<string>('');
  const [editingPairId, setEditingPairId] = useState<string | null>(null);

  const [strategy, setStrategy] = useState<StrategyPreset>('merge');
  const [selectedUpdateIds, setSelectedUpdateIds] = useState<Set<string>>(new Set());
  const [selectedAddPairIds, setSelectedAddPairIds] = useState<Set<string>>(new Set());
  const [selectedDeleteIds, setSelectedDeleteIds] = useState<Set<string>>(new Set());

  const applyServerPreviewData = (data: BankCompareResult) => {
    const resolvedPairs = data.pairs && data.pairs.length > 0 ? data.pairs : synthesizeFallbackPairs(data);
    setResult(data);
    setPairs(resolvedPairs);
    setStrategy('merge');
    setSelectedUpdateIds(
      new Set(
        resolvedPairs
          .filter((p) => p.status === 'modified' && p.oldItem?.questionId)
          .map((p) => p.oldItem!.questionId!)
      )
    );
    setSelectedAddPairIds(
      new Set(resolvedPairs.filter((p) => p.status === 'added').map((p) => p.pairId))
    );
    setSelectedDeleteIds(new Set());
    setFieldFilter('all');
    setKeyword('');
    setPage(1);
    setEditingPairId(null);

    const modCount = resolvedPairs.filter((p) => p.status === 'modified').length;
    const addCount = resolvedPairs.filter((p) => p.status === 'added').length;
    const remCount = resolvedPairs.filter((p) => p.status === 'removed').length;
    if (modCount > 0) setTab('modified');
    else if (addCount > 0) setTab('added');
    else if (remCount > 0) setTab('removed');
    else setTab('unchanged');

    const firstMod = resolvedPairs.find((p) => p.status === 'modified') || resolvedPairs[0];
    setFocusPairId(firstMod?.pairId || '');
  };

  useEffect(() => {
    if (!open || !bankId) return;
    if (!initialDrafts || initialDrafts.length === 0) return;
    let cancelled = false;
    setUploading(true);
    setError('');
    setNotice('');
    void apiFetch<BankCompareResult>(`/api/banks/${bankId}/reimport-preview`, {
      method: 'POST',
      json: {
        drafts: initialDrafts,
        filename: initialFilename || '当前导题工作台草稿',
      },
    })
      .then((data) => {
        if (!cancelled) applyServerPreviewData(data);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : '生成新老题库对比预览失败');
      })
      .finally(() => {
        if (!cancelled) setUploading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, bankId, initialDrafts, initialFilename]);

  const handleFileSelected = async (file: File | null) => {
    if (!file) return;
    setUploading(true);
    setError('');
    setNotice('');
    try {
      const form = new FormData();
      form.append('file', file);
      const data = await apiFetch<BankCompareResult>(`/api/banks/${bankId}/compare-file`, {
        method: 'POST',
        body: form,
      });
      applyServerPreviewData(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : '题库比对失败');
    } finally {
      setUploading(false);
    }
  };

  const applyStrategyPreset = (preset: StrategyPreset) => {
    setStrategy(preset);
    if (preset === 'merge') {
      setSelectedUpdateIds(
        new Set(
          pairs
            .filter((p) => p.status === 'modified' && p.oldItem?.questionId)
            .map((p) => p.oldItem!.questionId!)
        )
      );
      setSelectedAddPairIds(
        new Set(pairs.filter((p) => p.status === 'added').map((p) => p.pairId))
      );
      setSelectedDeleteIds(new Set());
    } else if (preset === 'mirror') {
      setSelectedUpdateIds(
        new Set(
          pairs
            .filter((p) => p.status === 'modified' && p.oldItem?.questionId)
            .map((p) => p.oldItem!.questionId!)
        )
      );
      setSelectedAddPairIds(
        new Set(pairs.filter((p) => p.status === 'added').map((p) => p.pairId))
      );
      setSelectedDeleteIds(
        new Set(
          pairs
            .filter((p) => p.status === 'removed' && p.oldItem?.questionId)
            .map((p) => p.oldItem!.questionId!)
        )
      );
    } else {
      setSelectedUpdateIds(
        new Set(
          pairs
            .filter(
              (p) =>
                p.status === 'modified' &&
                p.oldItem?.questionId &&
                (p.changedFields.includes('answer') || p.changedFields.includes('explanation'))
            )
            .map((p) => p.oldItem!.questionId!)
        )
      );
      setSelectedAddPairIds(new Set());
      setSelectedDeleteIds(new Set());
    }
  };

  const updateNewSideField = (pairId: string, patch: Partial<BankReimportSideItem>) => {
    setPairs((prev) =>
      prev.map((p) =>
        p.pairId === pairId && p.newItem
          ? {
              ...p,
              newItem: { ...p.newItem, ...patch },
            }
          : p
      )
    );
  };

  const handleApplyReimport = async () => {
    if (!result || !result.canEdit) return;
    const onlyAnsExp = strategy === 'answerOnly';

    const updateQuestions = pairs
      .filter(
        (p) =>
          p.status === 'modified' &&
          p.oldItem?.questionId &&
          p.newItem &&
          selectedUpdateIds.has(p.oldItem.questionId)
      )
      .map((p) => ({
        questionId: p.oldItem!.questionId!,
        type: p.newItem!.type,
        stem: p.newItem!.stem,
        options: p.newItem!.options,
        answer: p.newItem!.answer,
        explanation: p.newItem!.explanation,
        chapterTitle: p.newItem!.chapterTitle,
        difficulty: p.newItem!.difficulty,
        tags: p.newItem!.tags,
        onlyAnswerAndExplanation: onlyAnsExp,
      }));

    const importDrafts = pairs
      .filter((p) => p.status === 'added' && p.newItem && selectedAddPairIds.has(p.pairId))
      .map((p) => ({
        type: p.newItem!.type,
        stem: p.newItem!.stem,
        options: p.newItem!.options,
        answer: p.newItem!.answer,
        explanation: p.newItem!.explanation,
        chapterTitle: p.newItem!.chapterTitle,
        difficulty: p.newItem!.difficulty,
        tags: p.newItem!.tags,
      }));

    const deleteQuestionIds = pairs
      .filter(
        (p) =>
          p.status === 'removed' &&
          p.oldItem?.questionId &&
          selectedDeleteIds.has(p.oldItem.questionId)
      )
      .map((p) => p.oldItem!.questionId!);

    if (updateQuestions.length === 0 && importDrafts.length === 0 && deleteQuestionIds.length === 0) {
      setError('请至少勾选一条需要更新、新增或清理的题目');
      return;
    }

    setApplying(true);
    setError('');
    setNotice('');
    try {
      const applied = await apiFetch<{
        updatedCount: number;
        importedCount: number;
        skippedCount: number;
        deletedCount?: number;
      }>(`/api/banks/${bankId}/compare-apply`, {
        method: 'POST',
        json: { updateQuestions, importDrafts, deleteQuestionIds },
      });
      const delCount = Number(applied.deletedCount ?? 0);
      setNotice(
        `重导同步完成：原地更新 ${applied.updatedCount} 题（保留原做题/错题记录），新增 ${applied.importedCount} 题` +
          (delCount > 0 ? `，清理老库多余题 ${delCount} 题` : '') +
          (applied.skippedCount > 0 ? `（跳过无效 ${applied.skippedCount} 题）` : '')
      );

      const updatedSet = new Set(updateQuestions.map((x) => x.questionId));
      const addedSet = new Set(
        pairs
          .filter((p) => p.status === 'added' && selectedAddPairIds.has(p.pairId))
          .map((p) => p.pairId)
      );
      const deletedSet = new Set(deleteQuestionIds);

      setPairs((prev) =>
        prev
          .filter((p) => !(p.status === 'removed' && p.oldItem?.questionId && deletedSet.has(p.oldItem.questionId)))
          .map((p) => {
            if (p.status === 'modified' && p.oldItem?.questionId && updatedSet.has(p.oldItem.questionId) && p.newItem) {
              const syncedItem: BankReimportSideItem = onlyAnsExp
                ? { ...p.oldItem, answer: p.newItem.answer, explanation: p.newItem.explanation }
                : { ...p.newItem, questionId: p.oldItem.questionId };
              return {
                ...p,
                status: 'unchanged',
                changedFields: [],
                oldItem: syncedItem,
                newItem: syncedItem,
              };
            }
            if (p.status === 'added' && addedSet.has(p.pairId) && p.newItem) {
              return {
                ...p,
                status: 'unchanged',
                matchKind: 'exact',
                changedFields: [],
                oldItem: { ...p.newItem },
              };
            }
            return p;
          })
      );

      setSelectedUpdateIds(new Set());
      setSelectedAddPairIds(new Set());
      setSelectedDeleteIds(new Set());
      onApplied();
    } catch (err) {
      setError(err instanceof Error ? err.message : '写入重导结果失败');
    } finally {
      setApplying(false);
    }
  };

  const counts = useMemo(() => {
    let modified = 0;
    let added = 0;
    let removed = 0;
    let unchanged = 0;
    for (const p of pairs) {
      if (p.status === 'modified') modified += 1;
      else if (p.status === 'added') added += 1;
      else if (p.status === 'removed') removed += 1;
      else unchanged += 1;
    }
    return { modified, added, removed, unchanged, all: pairs.length };
  }, [pairs]);

  const filteredPairs = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return pairs.filter((p) => {
      if (tab !== 'all' && p.status !== tab) return false;
      if (
        (tab === 'modified' || tab === 'all') &&
        fieldFilter !== 'all' &&
        !p.changedFields.includes(fieldFilter)
      ) {
        return false;
      }
      if (q) {
        const hay = `${p.oldItem?.stem || ''} ${p.oldItem?.answer || ''} ${p.newItem?.stem || ''} ${p.newItem?.answer || ''} ${p.oldItem?.chapterTitle || ''} ${p.newItem?.chapterTitle || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [pairs, tab, fieldFilter, keyword]);

  const totalPages = Math.max(1, Math.ceil(filteredPairs.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pagedPairs = useMemo(() => {
    const start = (safePage - 1) * PAGE_SIZE;
    return filteredPairs.slice(start, start + PAGE_SIZE);
  }, [filteredPairs, safePage]);

  const activeFocusPair = useMemo(() => {
    if (filteredPairs.length === 0) return null;
    return filteredPairs.find((p) => p.pairId === focusPairId) || filteredPairs[0];
  }, [filteredPairs, focusPairId]);

  const activeFocusIndex = useMemo(() => {
    if (!activeFocusPair) return -1;
    return filteredPairs.findIndex((p) => p.pairId === activeFocusPair.pairId);
  }, [filteredPairs, activeFocusPair]);

  const isPairSelected = (p: BankReimportDiffPair): boolean => {
    if (p.status === 'modified' && p.oldItem?.questionId) {
      return selectedUpdateIds.has(p.oldItem.questionId);
    }
    if (p.status === 'added') return selectedAddPairIds.has(p.pairId);
    if (p.status === 'removed' && p.oldItem?.questionId) {
      return selectedDeleteIds.has(p.oldItem.questionId);
    }
    return false;
  };

  const togglePairSelected = (p: BankReimportDiffPair, checked: boolean) => {
    if (p.status === 'modified' && p.oldItem?.questionId) {
      const id = p.oldItem.questionId;
      setSelectedUpdateIds((prev) => {
        const next = new Set(prev);
        if (checked) next.add(id);
        else next.delete(id);
        return next;
      });
    } else if (p.status === 'added') {
      setSelectedAddPairIds((prev) => {
        const next = new Set(prev);
        if (checked) next.add(p.pairId);
        else next.delete(p.pairId);
        return next;
      });
    } else if (p.status === 'removed' && p.oldItem?.questionId) {
      const id = p.oldItem.questionId;
      setSelectedDeleteIds((prev) => {
        const next = new Set(prev);
        if (checked) next.add(id);
        else next.delete(id);
        return next;
      });
    }
  };

  const toggleSelectAllVisible = () => {
    const selectable = filteredPairs.filter((p) => p.status !== 'unchanged');
    const allChecked = selectable.length > 0 && selectable.every((p) => isPairSelected(p));
    for (const p of selectable) {
      togglePairSelected(p, !allChecked);
    }
  };

  const renderSideCard = (
    side: 'old' | 'new',
    item: BankReimportSideItem | null,
    pair: BankReimportDiffPair
  ) => {
    const other = side === 'old' ? pair.newItem : pair.oldItem;
    const isOld = side === 'old';
    const isEditingThis = !isOld && editingPairId === pair.pairId && Boolean(item);

    if (!item) {
      return (
        <div
          className={`flex h-full min-h-[120px] flex-col items-center justify-center rounded-xl border border-dashed p-4 text-center text-xs ${
            isOld
              ? 'border-amber-200 bg-amber-50/30 text-amber-700'
              : 'border-rose-200 bg-rose-50/30 text-rose-700'
          }`}
        >
          {isOld ? (
            <>
              <Plus className="mb-1 h-5 w-5 text-amber-500" />
              <div className="font-semibold">老题库中暂无对应题目</div>
              <div className="mt-0.5 text-[11px] opacity-80">属于本次重导将新增入库的题目</div>
            </>
          ) : (
            <>
              <Trash2 className="mb-1 h-5 w-5 text-rose-500" />
              <div className="font-semibold">新文件 / 草稿中未包含此题</div>
              <div className="mt-0.5 text-[11px] opacity-80">
                可保留在老库中，或切换「全量镜像重导」后勾选清理
              </div>
            </>
          )}
        </div>
      );
    }

    const optChangedMap = new Map<string, boolean>();
    if (other) {
      for (const opt of item.options) {
        const peer = other.options.find(
          (o) => o.key.trim().toUpperCase() === opt.key.trim().toUpperCase()
        );
        optChangedMap.set(opt.key, !peer || peer.content.trim() !== opt.content.trim());
      }
    }

    return (
      <div
        className={`flex h-full flex-col justify-between space-y-2.5 rounded-xl border p-3.5 ${
          isOld
            ? 'border-slate-200 bg-slate-50/60'
            : pair.status === 'added'
              ? 'border-amber-200 bg-amber-50/30'
              : pair.status === 'modified'
                ? 'border-brand-200 bg-brand-50/25'
                : 'border-emerald-200 bg-emerald-50/20'
        }`}
      >
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span
                className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                  isOld ? 'bg-slate-200 text-slate-700' : 'bg-brand-600 text-white'
                }`}
              >
                {isOld ? '老题库' : '新重导'}
                {item.index > 0 ? ` #${item.index}` : ''}
              </span>
              <Badge tone={pair.changedFields.includes('type') ? 'warning' : 'neutral'}>
                {QUESTION_TYPE_LABELS[item.type] || item.type}
              </Badge>
              {item.chapterTitle && (
                <Badge tone={pair.changedFields.includes('chapter') ? 'warning' : 'neutral'}>
                  {item.chapterTitle}
                </Badge>
              )}
            </div>

            {!isOld && result?.canEdit && (
              <button
                type="button"
                onClick={() => setEditingPairId(isEditingThis ? null : pair.pairId)}
                className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-600 hover:border-brand-400 hover:text-brand-600"
              >
                <Edit3 className="h-3 w-3" />
                {isEditingThis ? '完成微调' : '微调新题'}
              </button>
            )}
          </div>

          {isEditingThis ? (
            <div className="space-y-2 rounded-lg border border-brand-200 bg-white p-2.5">
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-slate-600">新题干</label>
                <textarea
                  rows={3}
                  value={item.stem}
                  onChange={(e) => updateNewSideField(pair.pairId, { stem: e.target.value })}
                  className={`${TEXTAREA_CLS} p-2 text-xs`}
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-slate-600">新标准答案</label>
                <input
                  type="text"
                  value={item.answer}
                  onChange={(e) => updateNewSideField(pair.pairId, { answer: e.target.value })}
                  className={`${INPUT_CLS} h-8 text-xs`}
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-slate-600">新解析</label>
                <textarea
                  rows={2}
                  value={item.explanation}
                  onChange={(e) => updateNewSideField(pair.pairId, { explanation: e.target.value })}
                  className={`${TEXTAREA_CLS} p-2 text-xs`}
                />
              </div>
            </div>
          ) : (
            <>
              <div
                className={`rounded-lg p-2 ${
                  pair.changedFields.includes('stem')
                    ? isOld
                      ? 'bg-rose-50/70 ring-1 ring-rose-200/80'
                      : 'bg-emerald-50/70 ring-1 ring-emerald-200/80'
                    : 'bg-white/70'
                }`}
              >
                <RichCodeText text={item.stem} className="text-xs leading-relaxed text-slate-800" />
              </div>

              {item.options.length > 0 && (
                <div className="space-y-1">
                  {item.options.map((opt) => {
                    const diffOpt = pair.status === 'modified' && optChangedMap.get(opt.key);
                    return (
                      <div
                        key={opt.key}
                        className={`flex items-start gap-1.5 rounded-md border px-2 py-1 text-[11px] ${
                          diffOpt
                            ? isOld
                              ? 'border-rose-200 bg-rose-50/70 text-rose-900'
                              : 'border-emerald-200 bg-emerald-50/70 text-emerald-900'
                            : 'border-slate-200/80 bg-white text-slate-700'
                        }`}
                      >
                        <span className="font-mono font-bold shrink-0">{opt.key}.</span>
                        <div className="min-w-0 flex-1">
                          {opt.content.includes('![') ||
                          opt.content.includes('```') ||
                          opt.content.includes('\n') ? (
                            <RichCodeText text={opt.content} className="text-[11px]" />
                          ) : (
                            <span>{opt.content}</span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>

        <div className="space-y-1.5 border-t border-slate-200/70 pt-2">
          <div
            className={`rounded-md px-2.5 py-1.5 text-[11px] ${
              pair.changedFields.includes('answer')
                ? isOld
                  ? 'bg-rose-100/70 text-rose-900'
                  : 'bg-emerald-100/70 text-emerald-900'
                : 'bg-white text-slate-700'
            }`}
          >
            <div className="mb-0.5 font-semibold">标准答案：</div>
            {item.answer.includes('![') || item.answer.includes('```') || item.answer.includes('\n') ? (
              <RichCodeText text={item.answer} className="text-[11px]" />
            ) : (
              <span className="font-mono font-bold break-all">{item.answer || '(空)'}</span>
            )}
          </div>

          {(item.explanation || pair.changedFields.includes('explanation')) && (
            <div
              className={`rounded-md px-2.5 py-1.5 text-[11px] ${
                pair.changedFields.includes('explanation')
                  ? isOld
                    ? 'bg-amber-50 text-amber-900'
                    : 'bg-sky-50 text-sky-900'
                  : 'bg-white/70 text-slate-600'
              }`}
            >
              <span className="font-semibold">解析：</span>
              {item.explanation ? (
                item.explanation.includes('![') || item.explanation.includes('```') ? (
                  <RichCodeText text={item.explanation} className="mt-1 text-[11px]" />
                ) : (
                  <span>{item.explanation}</span>
                )
              ) : (
                <span className="italic opacity-70">(无解析)</span>
              )}
            </div>
          )}
        </div>
      </div>
    );
  };

  const renderPairHeader = (p: BankReimportDiffPair) => {
    const checked = isPairSelected(p);
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50/90 px-3.5 py-2">
        <div className="flex flex-wrap items-center gap-2">
          {result?.canEdit && p.status !== 'unchanged' && (
            <label className="inline-flex cursor-pointer items-center gap-1.5 font-semibold text-slate-800">
              <input
                type="checkbox"
                checked={checked}
                onChange={(e) => togglePairSelected(p, e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-brand-600"
              />
              <span>
                {p.status === 'modified'
                  ? '同步更新本题'
                  : p.status === 'added'
                    ? '新增导入'
                    : '清理此旧题'}
              </span>
            </label>
          )}
          <Badge
            tone={
              p.status === 'modified'
                ? 'brand'
                : p.status === 'added'
                  ? 'warning'
                  : p.status === 'removed'
                    ? 'danger'
                    : 'success'
            }
          >
            {p.status === 'modified'
              ? '有变更 · 原地覆盖'
              : p.status === 'added'
                ? '新文件新增题'
                : p.status === 'removed'
                  ? '仅老库存在'
                  : '新老完全一致'}
          </Badge>
          {p.matchKind !== 'none' && (
            <span className="text-[11px] text-slate-500">{MATCH_KIND_LABELS[p.matchKind]}</span>
          )}
          {p.changedFields.map((f) => (
            <span
              key={f}
              className="rounded bg-rose-50 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700 ring-1 ring-rose-200/70"
            >
              {FIELD_LABELS[f]}
            </span>
          ))}
        </div>
      </div>
    );
  };

  const actionTotalCount =
    selectedUpdateIds.size + selectedAddPairIds.size + selectedDeleteIds.size;

  return (
    <Modal
      open={open}
      onClose={onClose}
      maxWidthClass="max-w-[96vw] xl:max-w-[1440px]"
      title={`题库重导与新老同屏比较 · ${bankTitle}`}
    >
      <div className="space-y-4 text-xs">
        {/* 顶部文件重传/切换区 */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-brand-300 bg-brand-50/50 p-3.5">
          <div className="space-y-0.5">
            <div className="flex flex-wrap items-center gap-2 font-bold text-slate-900">
              <ArrowLeftRight className="h-4 w-4 text-brand-600" />
              <span>上传新版 Word / Excel / PDF / 图片文件，或直接用导题草稿与当前老题库同屏逐题对照</span>
            </div>
            <div className="text-[11px] text-slate-600">
              自动提取 Word 内嵌题图并剥离图片/代码块做骨架配对；原地更新将<strong>完整保留旧题 ID 及用户的刷题进度、错题本、收藏和笔记</strong>。
            </div>
          </div>
          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-brand-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-brand-700">
            <FileUp className="h-3.5 w-3.5" />
            <span>{uploading ? '正在解析与配对...' : result ? '上传新版本文件比对' : '选择新文件开始重导'}</span>
            <input
              type="file"
              accept=".docx,.xlsx,.xls,.csv,.pdf,.md,.txt,.json,.gift,.png,.jpg,.jpeg,.webp"
              className="hidden"
              disabled={uploading}
              onChange={(e) => {
                const file = e.target.files?.[0] ?? null;
                e.target.value = '';
                void handleFileSelected(file);
              }}
            />
          </label>
        </div>

        {error && <Alert tone="error">{error}</Alert>}
        {notice && <Alert tone="success">{notice}</Alert>}

        {uploading && !result ? (
          <div className="py-12 text-center text-sm text-slate-500">
            正在解析新版本题库并与老题库进行图文/代码骨架同屏配对...
          </div>
        ) : result ? (
          <div className="space-y-3">
            {/* 统计总览 + 三种重导策略预设 */}
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 tabular-nums">
              <button
                type="button"
                onClick={() => {
                  setTab('modified');
                  setPage(1);
                }}
                className="rounded-xl border border-brand-200 bg-brand-50/70 px-3.5 py-2.5 text-left transition hover:border-brand-400"
              >
                <div className="text-[11px] text-brand-700">有变更（原地覆盖更新）</div>
                <div className="mt-0.5 text-lg font-bold text-brand-900">{counts.modified} 题</div>
              </button>
              <button
                type="button"
                onClick={() => {
                  setTab('added');
                  setPage(1);
                }}
                className="rounded-xl border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 text-left transition hover:border-amber-400"
              >
                <div className="text-[11px] text-amber-800">新版新增题目</div>
                <div className="mt-0.5 text-lg font-bold text-amber-900">{counts.added} 题</div>
              </button>
              <button
                type="button"
                onClick={() => {
                  setTab('removed');
                  setPage(1);
                }}
                className="rounded-xl border border-rose-200 bg-rose-50/70 px-3.5 py-2.5 text-left transition hover:border-rose-400"
              >
                <div className="text-[11px] text-rose-700">老库多余旧题</div>
                <div className="mt-0.5 text-lg font-bold text-rose-800">{counts.removed} 题</div>
              </button>
              <button
                type="button"
                onClick={() => {
                  setTab('unchanged');
                  setPage(1);
                }}
                className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-3.5 py-2.5 text-left transition hover:border-emerald-400"
              >
                <div className="text-[11px] text-emerald-700">完全一致</div>
                <div className="mt-0.5 text-lg font-bold text-emerald-800">{counts.unchanged} 题</div>
              </button>
            </div>

            {result.canEdit && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-bold text-slate-700">重导策略预设：</span>
                  <button
                    type="button"
                    onClick={() => applyStrategyPreset('merge')}
                    className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold transition ${
                      strategy === 'merge'
                        ? 'bg-brand-600 text-white shadow-xs'
                        : 'border border-slate-200 bg-white text-slate-700 hover:border-brand-400'
                    }`}
                  >
                    <Sparkles className="h-3 w-3" /> 智能合并重导（更新变更 + 补导新增，保留老余题）
                  </button>
                  <button
                    type="button"
                    onClick={() => applyStrategyPreset('mirror')}
                    className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold transition ${
                      strategy === 'mirror'
                        ? 'bg-rose-600 text-white shadow-xs'
                        : 'border border-slate-200 bg-white text-slate-700 hover:border-rose-400'
                    }`}
                  >
                    <RefreshCw className="h-3 w-3" /> 全量镜像重导（含清理 {counts.removed} 道老库多余题）
                  </button>
                  <button
                    type="button"
                    onClick={() => applyStrategyPreset('answerOnly')}
                    className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold transition ${
                      strategy === 'answerOnly'
                        ? 'bg-indigo-600 text-white shadow-xs'
                        : 'border border-slate-200 bg-white text-slate-700 hover:border-indigo-400'
                    }`}
                  >
                    <Layers className="h-3 w-3" /> 仅同步答案与解析
                  </button>
                </div>
                <div className="text-[11px] text-slate-500 tabular-nums">
                  对比源：{result.filename}（新 {result.fileQuestionCount} 题 vs 老 {result.bankQuestionCount} 题）
                </div>
              </div>
            )}

            {/* 分类、字段过滤与双栏/单题沉浸切换栏 */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2.5">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { k: 'modified', label: `有变更 (${counts.modified})`, activeCls: 'bg-brand-600 text-white' },
                    { k: 'added', label: `新增 (${counts.added})`, activeCls: 'bg-amber-600 text-white' },
                    { k: 'removed', label: `老库多余 (${counts.removed})`, activeCls: 'bg-rose-600 text-white' },
                    { k: 'unchanged', label: `一致 (${counts.unchanged})`, activeCls: 'bg-emerald-600 text-white' },
                    { k: 'all', label: `全部 (${counts.all})`, activeCls: 'bg-slate-900 text-white' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.k}
                    type="button"
                    onClick={() => {
                      setTab(item.k);
                      setPage(1);
                    }}
                    className={`rounded-lg px-2.5 py-1 font-semibold transition ${
                      tab === item.k ? item.activeCls : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {(tab === 'modified' || tab === 'all') && (
                  <div className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1">
                    <ListFilter className="h-3.5 w-3.5 text-slate-400" />
                    <select
                      value={fieldFilter}
                      onChange={(e) => {
                        setFieldFilter(e.target.value as FieldFilter);
                        setPage(1);
                      }}
                      className="bg-transparent text-xs font-medium text-slate-700 focus:outline-none"
                    >
                      <option value="all">全部变更字段</option>
                      <option value="answer">仅看答案差异</option>
                      <option value="stem">仅看题干/图片/代码差异</option>
                      <option value="options">仅看选项差异</option>
                      <option value="explanation">仅看解析差异</option>
                    </select>
                  </div>
                )}

                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
                  <input
                    type="text"
                    value={keyword}
                    onChange={(e) => {
                      setKeyword(e.target.value);
                      setPage(1);
                    }}
                    placeholder="搜索题干/答案..."
                    className="h-7 w-40 rounded-lg border border-slate-200 bg-white pl-7 pr-2 text-xs focus:border-brand-500 focus:outline-none sm:w-48"
                  />
                </div>

                <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5">
                  <button
                    type="button"
                    onClick={() => setViewMode('list')}
                    className={`rounded-md px-2 py-1 text-[11px] font-semibold transition ${
                      viewMode === 'list' ? 'bg-white text-brand-700 shadow-xs' : 'text-slate-600'
                    }`}
                  >
                    双栏列表对照
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setViewMode('focus');
                      if (filteredPairs[0] && !filteredPairs.some((p) => p.pairId === focusPairId)) {
                        setFocusPairId(filteredPairs[0].pairId);
                      }
                    }}
                    className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold transition ${
                      viewMode === 'focus' ? 'bg-white text-brand-700 shadow-xs' : 'text-slate-600'
                    }`}
                  >
                    <Columns2 className="h-3 w-3" /> 单题左右精校
                  </button>
                </div>
              </div>
            </div>

            {filteredPairs.length === 0 ? (
              <EmptyState
                icon={<CheckCircle2 className="h-7 w-7 text-emerald-500" />}
                title="当前筛选条件下无匹配题目"
                description="可切换上方分类标签或清空搜索关键词查看其他题目对照结果"
              />
            ) : viewMode === 'list' ? (
              <div className="space-y-3">
                {result.canEdit && filteredPairs.some((p) => p.status !== 'unchanged') && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-1.5 text-[11px] text-slate-600">
                    <span>
                      当前视图共 {filteredPairs.length} 组对比，第 {safePage}/{totalPages} 页
                    </span>
                    <button
                      type="button"
                      onClick={toggleSelectAllVisible}
                      className="font-semibold text-brand-600 hover:underline"
                    >
                      全选 / 反选当前筛选内待同步题目
                    </button>
                  </div>
                )}

                <div className="max-h-[52vh] space-y-3 overflow-y-auto pr-1">
                  {pagedPairs.map((pair) => (
                    <div
                      key={pair.pairId}
                      className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs"
                    >
                      {renderPairHeader(pair)}
                      <div className="grid grid-cols-1 gap-3 p-3 md:grid-cols-2">
                        {renderSideCard('old', pair.oldItem, pair)}
                        {renderSideCard('new', pair.newItem, pair)}
                      </div>
                    </div>
                  ))}
                </div>

                {totalPages > 1 && (
                  <div className="flex items-center justify-center gap-2 pt-1 text-xs">
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={safePage <= 1}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                    >
                      上一页
                    </Button>
                    <span className="text-slate-500 tabular-nums">
                      第 {safePage} / {totalPages} 页
                    </span>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={safePage >= totalPages}
                      onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    >
                      下一页
                    </Button>
                  </div>
                )}
              </div>
            ) : (
              /* 单题左右沉浸精校模式 */
              <div className="grid grid-cols-1 gap-3 lg:grid-cols-[240px_1fr]">
                <div className="max-h-[54vh] space-y-1 overflow-y-auto rounded-xl border border-slate-200 bg-slate-50/70 p-2">
                  {filteredPairs.map((p, idx) => {
                    const active = activeFocusPair?.pairId === p.pairId;
                    const label =
                      p.newItem?.stem || p.oldItem?.stem || '(无题干)';
                    return (
                      <button
                        key={p.pairId}
                        type="button"
                        onClick={() => setFocusPairId(p.pairId)}
                        className={`flex w-full items-start gap-2 rounded-lg border px-2.5 py-2 text-left text-[11px] transition ${
                          active
                            ? 'border-brand-500 bg-brand-50/70 text-brand-900'
                            : 'border-transparent bg-white text-slate-700 hover:border-slate-200'
                        }`}
                      >
                        <span
                          className={`mt-1 h-2 w-2 shrink-0 rounded-full ${
                            p.status === 'modified'
                              ? 'bg-brand-500'
                              : p.status === 'added'
                                ? 'bg-amber-500'
                                : p.status === 'removed'
                                  ? 'bg-rose-500'
                                  : 'bg-emerald-500'
                          }`}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="font-semibold truncate">
                            #{idx + 1} · {label.replace(/!\[[^\]]*\]\([^)]+\)/g, '[图]').slice(0, 42)}
                          </div>
                          {p.changedFields.length > 0 && (
                            <div className="mt-0.5 truncate text-[10px] text-rose-600">
                              {p.changedFields.map((f) => FIELD_LABELS[f]).join(' · ')}
                            </div>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>

                {activeFocusPair && (
                  <div className="flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-white">
                    {renderPairHeader(activeFocusPair)}
                    <div className="grid max-h-[46vh] grid-cols-1 gap-3 overflow-y-auto p-3.5 md:grid-cols-2">
                      {renderSideCard('old', activeFocusPair.oldItem, activeFocusPair)}
                      {renderSideCard('new', activeFocusPair.newItem, activeFocusPair)}
                    </div>
                    <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-3.5 py-2">
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={activeFocusIndex <= 0}
                        icon={<ChevronLeft className="h-3.5 w-3.5" />}
                        onClick={() => {
                          if (activeFocusIndex > 0) {
                            setFocusPairId(filteredPairs[activeFocusIndex - 1].pairId);
                          }
                        }}
                      >
                        上一题
                      </Button>
                      <span className="text-[11px] text-slate-500 tabular-nums">
                        {activeFocusIndex + 1} / {filteredPairs.length}
                      </span>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={activeFocusIndex < 0 || activeFocusIndex >= filteredPairs.length - 1}
                        onClick={() => {
                          if (activeFocusIndex >= 0 && activeFocusIndex < filteredPairs.length - 1) {
                            setFocusPairId(filteredPairs[activeFocusIndex + 1].pairId);
                          }
                        }}
                      >
                        下一题 <ChevronRight className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* 底部同步执行栏 */}
            {result.canEdit && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/90 px-4 py-3">
                <div className="text-xs text-slate-700 tabular-nums">
                  {strategy === 'answerOnly' ? '将仅更新答案/解析：' : '将原地更新（保留原题ID与做题记录）：'}
                  <strong className="text-brand-700">{selectedUpdateIds.size}</strong> 题
                  {' · '}新增入库：<strong className="text-amber-700">{selectedAddPairIds.size}</strong> 题
                  {' · '}清理老库旧题：<strong className="text-rose-700">{selectedDeleteIds.size}</strong> 题
                </div>
                <div className="flex items-center gap-2">
                  <Button variant="secondary" size="sm" onClick={onClose}>
                    关闭
                  </Button>
                  <Button
                    variant="primary"
                    loading={applying}
                    disabled={actionTotalCount === 0}
                    icon={!applying ? <RefreshCw className="h-3.5 w-3.5" /> : undefined}
                    onClick={() => void handleApplyReimport()}
                  >
                    执行题库重导同步 ({actionTotalCount} 项)
                  </Button>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="py-8 text-center text-slate-500">
            <FileDiff className="mx-auto mb-2 h-9 w-9 text-slate-300" />
            <div>请选择新版 Word / Excel / PDF / 图片文件，与当前题库进行新老同屏逐题对照与重导</div>
          </div>
        )}
      </div>
    </Modal>
  );
};
