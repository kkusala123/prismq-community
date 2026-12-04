import React, { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  Lock,
  Share2,
  BookOpen,
  ShieldCheck,
  ArrowRight,
  KeyRound,
  Clock,
  Users,
  Edit3,
  Layers,
  AlertTriangle,
  LogIn,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { useAuth } from '../lib/auth';
import { extractShareCode } from '../../shared/shareCode.js';
import type { SharedBankPreview } from '../../shared/types.js';
import { PrismQLogo } from '../components/PrismQLogo';
import { Alert, Badge, Button, Card, INPUT_CLS, LABEL_CLS } from '../components/ui';

function formatExpiryLabel(iso: string | null): string {
  if (!iso) return '永久有效';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '永久有效';
  const diffMs = d.getTime() - Date.now();
  if (diffMs <= 0) return `已于 ${d.toLocaleString()} 过期`;
  const hours = Math.floor(diffMs / 3600000);
  if (hours < 24) {
    return `${Math.max(1, hours)} 小时后过期`;
  }
  const days = Math.floor(hours / 24);
  return `${days} 天后过期（${d.toLocaleDateString()}）`;
}

export const BankShareJoinPage: React.FC = () => {
  const { code = '' } = useParams<{ code: string }>();
  const { user, loading: authLoading } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const [preview, setPreview] = useState<SharedBankPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [password, setPassword] = useState('');
  const [joining, setJoining] = useState(false);

  useEffect(() => {
    const normalized = extractShareCode(code);
    if (!normalized) {
      setError('分享码为空或无效');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    apiFetch<{ bank: SharedBankPreview }>(`/api/banks/share/${encodeURIComponent(normalized)}`)
      .then((res) => setPreview(res.bank))
      .catch((err) => {
        setError(err instanceof Error ? err.message : '未找到该私密分享题库或分享已关闭');
      })
      .finally(() => setLoading(false));
  }, [code, user?.id]);

  const redirectToAuth = () => {
    const target = `${location.pathname}${location.search}`;
    navigate(`/auth?redirect=${encodeURIComponent(target)}`);
  };

  const handleJoin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!preview) return;
    if (!user) {
      redirectToAuth();
      return;
    }
    if (preview.alreadyAccessible) {
      navigate(`/banks/${preview.id}`);
      return;
    }
    if (preview.isExpired) {
      setError('该分享链接已过期，请联系创建者重新获取');
      return;
    }
    if (preview.isFull) {
      setError('该分享链接已达到加入人数上限');
      return;
    }

    setJoining(true);
    setError('');
    try {
      const res = await apiFetch<{ bankId: string }>('/api/banks/share/join', {
        method: 'POST',
        json: {
          shareCode: extractShareCode(code),
          password: password.trim(),
        },
      });
      navigate(`/banks/${res.bankId}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加入私密分享失败');
    } finally {
      setJoining(false);
    }
  };

  const blockedReason = preview?.isExpired
    ? '该分享链接已过期，暂无法加入。'
    : preview?.isFull
      ? preview.isOneTime
        ? '该一次性分享链接已被他人领取使用，已自动失效。'
        : '该分享链接已达到最大加入人数上限。'
      : '';

  return (
    <div className="mx-auto max-w-lg px-4 py-8 sm:py-10">
      {!user && !authLoading && (
        <div className="mb-5 flex items-center justify-between">
          <Link to="/auth" className="inline-flex items-center gap-2.5">
            <PrismQLogo className="h-8 w-8 shrink-0" />
            <span className="text-sm font-extrabold tracking-tight text-slate-900">
              棱题 · PrismQ
            </span>
          </Link>
          <Button size="sm" variant="outline" icon={<LogIn className="h-3.5 w-3.5" />} onClick={redirectToAuth}>
            登录 / 注册
          </Button>
        </div>
      )}

      <Card padding="lg" className="space-y-5">
        {loading ? (
          <div className="py-10 text-center text-sm text-slate-500">
            正在核验题库分享信息...
          </div>
        ) : !preview ? (
          <div className="space-y-4 text-center">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-rose-50 text-rose-600">
              <Lock className="h-6 w-6" />
            </div>
            <h1 className="text-lg font-bold text-slate-900">无法访问该分享题库</h1>
            <Alert tone="error">{error || '分享链接已失效或创建者关闭了分享'}</Alert>
            <div className="pt-2">
              <Link
                to={user ? '/banks' : '/auth'}
                className="inline-flex h-9 items-center rounded-md bg-brand-600 px-4 text-xs font-semibold text-white transition hover:bg-brand-700"
              >
                {user ? '返回题库中心' : '前往登录页'}
              </Link>
            </div>
          </div>
        ) : (
          <form onSubmit={handleJoin} className="space-y-5">
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-4">
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge tone="brand">{preview.category || '题库'}</Badge>
                  <Badge tone="neutral">
                    <Lock className="h-3 w-3" />
                    {preview.visibility === 'private' ? '私有题库 · 邀请分享' : '公开共享'}
                  </Badge>
                  <Badge tone={preview.shareRole === 'editor' ? 'ai' : 'neutral'}>
                    {preview.shareRole === 'editor' ? (
                      <>
                        <Edit3 className="h-3 w-3" /> 协作编辑权限
                      </>
                    ) : (
                      '只读学习权限'
                    )}
                  </Badge>
                  {preview.isOneTime && (
                    <Badge tone="warning">一次性链接</Badge>
                  )}
                </div>
                <h1 className="text-xl font-bold text-slate-900">{preview.title}</h1>
                <p className="text-xs text-slate-500">
                  分享自：<strong className="text-slate-700">{preview.ownerName}</strong>
                  {preview.linkLabel ? ` · 通道「${preview.linkLabel}」` : ''} · 共{' '}
                  <strong className="text-slate-700">{preview.questionCount}</strong> 道题
                </p>
              </div>
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-600">
                <Share2 className="h-5 w-5" />
              </div>
            </div>

            {preview.description && (
              <p className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 text-xs leading-relaxed text-slate-600">
                {preview.description}
              </p>
            )}

            {/* 章节范围 / 有效期 / 名额信息条 */}
            <div className="grid grid-cols-1 gap-2 rounded-xl border border-slate-200 bg-slate-50/60 p-3 text-xs text-slate-700 sm:grid-cols-2">
              <div className="flex items-center gap-2">
                <Clock className={`h-4 w-4 shrink-0 ${preview.isExpired ? 'text-rose-500' : 'text-brand-600'}`} />
                <span className={preview.isExpired ? 'font-semibold text-rose-600' : ''}>
                  {formatExpiryLabel(preview.expiresAt)}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <Users className={`h-4 w-4 shrink-0 ${preview.isFull ? 'text-rose-500' : 'text-brand-600'}`} />
                <span className={preview.isFull ? 'font-semibold text-rose-600' : ''}>
                  {preview.maxUses !== null
                    ? `剩余名额：${preview.remainingUses ?? 0} / ${preview.maxUses}`
                    : `加入人数不限（已加入 ${preview.usedCount} 人）`}
                </span>
              </div>
              {preview.chapterNames.length > 0 && (
                <div className="flex items-start gap-2 sm:col-span-2">
                  <Layers className="mt-0.5 h-4 w-4 shrink-0 text-indigo-600" />
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="font-medium text-slate-600">开放章节：</span>
                    {preview.chapterNames.map((name, i) => (
                      <Badge key={`${name}-${i}`} tone="ai">
                        {name}
                      </Badge>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {blockedReason ? (
              <Alert tone="error">
                <span className="inline-flex items-center gap-1.5">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  {blockedReason}
                </span>
              </Alert>
            ) : (
              <div className="flex items-start gap-2 rounded-lg border border-brand-200 bg-brand-50/70 p-3 text-xs text-brand-900">
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-brand-600" />
                <span>
                  {preview.shareRole === 'editor'
                    ? '加入后您将获得该题库的「协作编辑」权限，可协助增删改题并与原题库实时同步；您的个人刷题记录与错题本仍保持独立。'
                    : '加入后将免克隆直接同步原题库至「共享给我」，作者更新题目可实时获取，且您的刷题进度、错题与笔记独立保存。'}
                </span>
              </div>
            )}

            {error && <Alert tone="error">{error}</Alert>}

            {user && !preview.alreadyAccessible && !blockedReason && preview.requiresPassword && (
              <div>
                <label className={LABEL_CLS}>
                  <span className="inline-flex items-center gap-1">
                    <KeyRound className="h-3.5 w-3.5 text-brand-600" />
                    请输入访问口令
                  </span>
                </label>
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="请输入创建者设置的私密访问口令"
                  className={INPUT_CLS}
                />
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              {user ? (
                <Link
                  to="/banks?scope=shared"
                  className="text-xs font-medium text-slate-500 hover:text-brand-600"
                >
                  查看好友分享列表
                </Link>
              ) : (
                <span className="text-xs text-slate-500">
                  登录后自动回跳本页一键加入
                </span>
              )}

              {!user ? (
                <Button
                  type="button"
                  size="lg"
                  disabled={Boolean(blockedReason)}
                  icon={<LogIn className="h-4 w-4" />}
                  onClick={redirectToAuth}
                >
                  {blockedReason ? '链接已不可用' : '登录后一键加入题库'}
                </Button>
              ) : (
                <Button
                  type="submit"
                  size="lg"
                  loading={joining}
                  disabled={!preview.alreadyAccessible && Boolean(blockedReason)}
                  icon={preview.alreadyAccessible ? <BookOpen className="h-4 w-4" /> : <ArrowRight className="h-4 w-4" />}
                >
                  {preview.alreadyAccessible
                    ? '您已有权限，立即进入'
                    : blockedReason
                      ? '无法加入'
                      : '接受分享并加入题库'}
                </Button>
              )}
            </div>
          </form>
        )}
      </Card>
    </div>
  );
};
