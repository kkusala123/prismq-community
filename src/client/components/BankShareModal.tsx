import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Clock,
  Copy,
  Download,
  Edit3,
  KeyRound,
  Layers,
  Link2,
  PauseCircle,
  PlayCircle,
  Plus,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Trash2,
  UserMinus,
  UserPlus,
  Users,
} from 'lucide-react';
import type {
  BankShareLinkItem,
  BankShareRole,
  BankShareSettings,
  ChapterItem,
} from '../../shared/types.js';
import { apiFetch } from '../lib/api';
import { Alert, Badge, Button, INPUT_CLS, Modal } from './ui';

interface QrPayload {
  bankId: string;
  title: string;
  shareCode: string;
  shareUrl: string;
  qrDataUrl: string;
  wxacodeDataUrl?: string | null;
  wxacodeUrl?: string;
  wxacodeAvailable?: boolean;
  questionCount: number;
  requiresPassword: boolean;
}

interface BankShareModalProps {
  open: boolean;
  onClose: () => void;
  bankId: string;
  bankTitle: string;
  visibility: 'private' | 'public';
  canManageShare: boolean;
  chapters: ChapterItem[];
  onUpdated: () => void;
}

type ExpiryPreset = 'never' | '1d' | '7d' | '30d' | 'custom';

function toLocalDatetimeValue(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function presetToIso(preset: ExpiryPreset, customLocal?: string): string | null {
  if (preset === 'never') return null;
  if (preset === 'custom') {
    if (!customLocal) return null;
    const d = new Date(customLocal);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  const days = preset === '1d' ? 1 : preset === '7d' ? 7 : 30;
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

async function copyTextSafe(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 回退至隐藏文本域
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export const BankShareModal: React.FC<BankShareModalProps> = ({
  open,
  onClose,
  bankId,
  bankTitle,
  visibility,
  canManageShare,
  chapters,
  onUpdated,
}) => {
  const [activeTab, setActiveTab] = useState<'main' | 'links' | 'members'>('main');

  const [settings, setSettings] = useState<BankShareSettings | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Tab 1: 主分享配置与二维码
  const [passwordInput, setPasswordInput] = useState('');
  const [knownMainPassword, setKnownMainPassword] = useState('');
  const [mainExpiresLocal, setMainExpiresLocal] = useState('');
  const [mainMaxUsesInput, setMainMaxUsesInput] = useState('');
  const [qrInfo, setQrInfo] = useState<QrPayload | null>(null);
  const [qrLoading, setQrLoading] = useState(false);
  const [qrTargetLabel, setQrTargetLabel] = useState('');
  const [copiedKey, setCopiedKey] = useState('');

  // Tab 2: 新建独立/一次性/按章节邀请链接
  const [linkLabel, setLinkLabel] = useState('');
  const [linkRole, setLinkRole] = useState<BankShareRole>('viewer');
  const [linkOneTime, setLinkOneTime] = useState(false);
  const [linkMaxUses, setLinkMaxUses] = useState('');
  const [linkExpiryPreset, setLinkExpiryPreset] = useState<ExpiryPreset>('7d');
  const [linkCustomExp, setLinkCustomExp] = useState('');
  const [linkPassword, setLinkPassword] = useState('');
  const [linkChapterIds, setLinkChapterIds] = useState<string[]>([]);
  const [creatingLink, setCreatingLink] = useState(false);
  const [lastLinkPasswordMap, setLastLinkPasswordMap] = useState<Record<string, string>>({});

  // Tab 3: 定向成员授权
  const [inviteAccount, setInviteAccount] = useState('');
  const [inviteRole, setInviteRole] = useState<BankShareRole>('viewer');
  const [inviteChapterIds, setInviteChapterIds] = useState<string[]>([]);
  const [inviting, setInviting] = useState(false);

  const chapterMap = useMemo(
    () => new Map(chapters.map((c) => [c.id, c.title])),
    [chapters]
  );

  const markCopied = (key: string) => {
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey((prev) => (prev === key ? '' : prev)), 1800);
  };

  const loadQrCode = async (specificCode?: string, label = '') => {
    setQrLoading(true);
    setQrTargetLabel(label);
    try {
      const qs = specificCode ? `?code=${encodeURIComponent(specificCode)}` : '';
      const res = await apiFetch<QrPayload>(`/api/banks/${bankId}/share-qrcode${qs}`);
      setQrInfo(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载二维码失败');
    } finally {
      setQrLoading(false);
    }
  };

  const loadShareSettings = async () => {
    setLoading(true);
    setError('');
    setNotice('');
    try {
      const res = await apiFetch<BankShareSettings>(`/api/banks/${bankId}/shares`);
      setSettings(res);
      setMainExpiresLocal(toLocalDatetimeValue(res.shareExpiresAt));
      setMainMaxUsesInput(res.shareMaxUses !== null ? String(res.shareMaxUses) : '');
      if (res.shareEnabled) {
        void loadQrCode();
      } else {
        setQrInfo(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载分享设置失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setError('');
    setNotice('');
    setPasswordInput('');
    if (canManageShare) {
      setActiveTab('main');
      void loadShareSettings();
    } else {
      void loadQrCode();
    }
  }, [open, bankId, canManageShare]);

  const handleUpdateMainSettings = async (
    patch: {
      shareEnabled?: boolean;
      resetCode?: boolean;
      sharePassword?: string;
      clearPassword?: boolean;
      shareExpiresAt?: string | null;
      shareMaxUses?: number | null;
    },
    successMsg: string
  ) => {
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const res = await apiFetch<BankShareSettings>(`/api/banks/${bankId}/share-settings`, {
        method: 'PUT',
        json: patch,
      });
      setSettings(res);
      setMainExpiresLocal(toLocalDatetimeValue(res.shareExpiresAt));
      setMainMaxUsesInput(res.shareMaxUses !== null ? String(res.shareMaxUses) : '');
      if (patch.clearPassword) {
        setKnownMainPassword('');
        setPasswordInput('');
      } else if (patch.sharePassword !== undefined) {
        setKnownMainPassword(patch.sharePassword);
        setPasswordInput('');
      }
      setNotice(successMsg);
      if (res.shareEnabled) {
        void loadQrCode();
      } else {
        setQrInfo(null);
      }
      onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新分享设置失败');
    } finally {
      setSaving(false);
    }
  };

  const buildInviteText = (opts: {
    code: string;
    password?: string;
    role?: BankShareRole;
    expiresAt?: string | null;
    maxUses?: number | null;
    chapterNames?: string[];
  }): string => {
    const url = `${window.location.origin}/s/${opts.code}`;
    const lines = [`【棱题 PrismQ 题库邀请】《${bankTitle}》`];
    if (opts.role === 'editor') lines.push('权限：协作编辑（可增删改题）');
    if (opts.chapterNames && opts.chapterNames.length > 0) {
      lines.push(`章节范围：${opts.chapterNames.join('、')}`);
    }
    lines.push(`分享码：${opts.code}`);
    if (opts.password) lines.push(`访问口令：${opts.password}`);
    if (opts.expiresAt) {
      lines.push(`有效期至：${new Date(opts.expiresAt).toLocaleString()}`);
    }
    if (opts.maxUses === 1) {
      lines.push('提示：此链接为一次性有效链接，仅限 1 人加入');
    } else if (opts.maxUses && opts.maxUses > 1) {
      lines.push(`名额限制：最多 ${opts.maxUses} 人加入`);
    }
    lines.push(`打开链接免登录预览并一键加入：${url}`);
    return lines.join('\n');
  };

  const handleSaveMainPolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedMax = mainMaxUsesInput.trim();
    let maxUsesVal: number | null = null;
    if (trimmedMax) {
      const n = Number(trimmedMax);
      if (!Number.isFinite(n) || Math.floor(n) < 1) {
        setError('最大人数上限必须为正整数（留空表示不限制）');
        return;
      }
      maxUsesVal = Math.floor(n);
    }
    const expIso = mainExpiresLocal ? new Date(mainExpiresLocal).toISOString() : null;
    await handleUpdateMainSettings(
      { shareExpiresAt: expIso, shareMaxUses: maxUsesVal },
      '已保存主分享链接的有效期与人数限制'
    );
  };

  const handleCreateShareLink = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingLink(true);
    setError('');
    setNotice('');
    try {
      const expiresAt = presetToIso(linkExpiryPreset, linkCustomExp);
      let maxUses: number | null = null;
      if (linkOneTime) {
        maxUses = 1;
      } else if (linkMaxUses.trim()) {
        const n = Number(linkMaxUses.trim());
        if (!Number.isFinite(n) || Math.floor(n) < 1) {
          setError('人数上限必须为正整数');
          setCreatingLink(false);
          return;
        }
        maxUses = Math.floor(n);
      }

      const pwd = linkPassword.trim();
      const res = await apiFetch<{ link: BankShareLinkItem; settings: BankShareSettings }>(
        `/api/banks/${bankId}/share-links`,
        {
          method: 'POST',
          json: {
            label: linkLabel.trim(),
            role: linkRole,
            password: pwd,
            expiresAt,
            maxUses,
            chapterIds: linkChapterIds,
          },
        }
      );
      setSettings(res.settings);
      if (res.link && pwd) {
        setLastLinkPasswordMap((prev) => ({ ...prev, [res.link.id]: pwd }));
      }
      setLinkLabel('');
      setLinkPassword('');
      setLinkOneTime(false);
      setLinkMaxUses('');
      setLinkChapterIds([]);
      setNotice(`已生成独立邀请链接 ${res.link.code}`);
      onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建独立链接失败');
    } finally {
      setCreatingLink(false);
    }
  };

  const handleToggleLinkActive = async (link: BankShareLinkItem) => {
    setError('');
    setNotice('');
    try {
      const res = await apiFetch<{ settings: BankShareSettings }>(
        `/api/banks/${bankId}/share-links/${link.id}`,
        {
          method: 'PUT',
          json: { isActive: !link.isActive },
        }
      );
      setSettings(res.settings);
      setNotice(link.isActive ? `已停用链接 ${link.code}` : `已重新启用链接 ${link.code}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作邀请链接失败');
    }
  };

  const handleDeleteLink = async (link: BankShareLinkItem) => {
    setError('');
    setNotice('');
    try {
      const res = await apiFetch<{ settings: BankShareSettings }>(
        `/api/banks/${bankId}/share-links/${link.id}`,
        { method: 'DELETE' }
      );
      setSettings(res.settings);
      setNotice(`已删除邀请链接 ${link.code}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除链接失败');
    }
  };

  const handleAddMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inviteAccount.trim()) return;
    setInviting(true);
    setError('');
    setNotice('');
    try {
      const res = await apiFetch<{ members: BankShareSettings['members'] }>(
        `/api/banks/${bankId}/shares`,
        {
          method: 'POST',
          json: {
            account: inviteAccount.trim(),
            role: inviteRole,
            allowedChapterIds: inviteChapterIds,
          },
        }
      );
      setSettings((prev) => (prev ? { ...prev, members: res.members } : prev));
      setInviteAccount('');
      setInviteChapterIds([]);
      setNotice('已授予成员访问权限');
      onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : '授权成员失败');
    } finally {
      setInviting(false);
    }
  };

  const handleToggleMemberRole = async (userId: string, nextRole: BankShareRole) => {
    setError('');
    setNotice('');
    try {
      const res = await apiFetch<{ members: BankShareSettings['members'] }>(
        `/api/banks/${bankId}/shares/${userId}`,
        {
          method: 'PUT',
          json: { role: nextRole },
        }
      );
      setSettings((prev) => (prev ? { ...prev, members: res.members } : prev));
      setNotice(nextRole === 'editor' ? '已将该成员升级为「协作编辑」' : '已将该成员调整为「只读学习」');
    } catch (err) {
      setError(err instanceof Error ? err.message : '修改成员角色失败');
    }
  };

  const handleRemoveMember = async (userId: string) => {
    setError('');
    setNotice('');
    try {
      const res = await apiFetch<{ members: BankShareSettings['members'] }>(
        `/api/banks/${bankId}/shares/${userId}`,
        { method: 'DELETE' }
      );
      setSettings((prev) => (prev ? { ...prev, members: res.members } : prev));
      setNotice('已撤销该成员的访问权限');
      onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : '移除成员失败');
    }
  };

  const toggleChapterSelection = (list: string[], setList: (next: string[]) => void, chId: string) => {
    if (list.includes(chId)) {
      setList(list.filter((id) => id !== chId));
    } else {
      setList([...list, chId]);
    }
  };

  const renderQrCard = (info: QrPayload | null) => {
    if (qrLoading) {
      return <div className="py-6 text-center text-xs text-slate-500">正在生成分享码与二维码...</div>;
    }
    if (!info) return null;
    const qrImgSrc = info.wxacodeDataUrl || info.qrDataUrl;
    return (
      <div className="flex flex-col items-center gap-3 rounded-xl border border-slate-200 bg-white p-4 text-center sm:flex-row sm:text-left">
        <div className="shrink-0 rounded-xl border border-slate-100 bg-slate-50 p-2">
          <img
            src={qrImgSrc}
            alt="题库分享二维码"
            className="h-36 w-36 rounded-lg object-contain"
          />
        </div>
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex flex-wrap items-center justify-center gap-2 sm:justify-start">
            <span className="font-mono text-sm font-bold tracking-wider text-brand-700">
              {info.shareCode}
            </span>
            {qrTargetLabel && <Badge tone="ai">{qrTargetLabel}</Badge>}
            <Badge tone="neutral">{info.questionCount} 题</Badge>
            {info.requiresPassword && <Badge tone="warning">需口令</Badge>}
          </div>
          <p className="text-[11px] leading-relaxed text-slate-500">
            {info.wxacodeDataUrl
              ? '微信扫码或长按太阳码直达「棱题」小程序；浏览器打开短链可免登录预览题库详情。'
              : '可保存二维码图片或复制短链发送给好友，对方免登录即可预览题库，登录后一键加入。'}
          </p>
          <div className="flex flex-wrap justify-center gap-2 sm:justify-start">
            <Button
              size="sm"
              variant="secondary"
              icon={copiedKey === `qr-${info.shareCode}` ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
              onClick={async () => {
                const text = buildInviteText({
                  code: info.shareCode,
                  password: info.shareCode === settings?.shareCode ? knownMainPassword : undefined,
                  expiresAt: info.shareCode === settings?.shareCode ? settings?.shareExpiresAt : undefined,
                  maxUses: info.shareCode === settings?.shareCode ? settings?.shareMaxUses : undefined,
                });
                if (await copyTextSafe(text)) {
                  markCopied(`qr-${info.shareCode}`);
                }
              }}
            >
              {copiedKey === `qr-${info.shareCode}` ? '已复制邀请文案' : '复制邀请文案'}
            </Button>
            <a
              href={qrImgSrc}
              download={`PrismQ_${info.shareCode}.png`}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-3 text-xs font-semibold text-slate-700 transition hover:border-brand-400 hover:text-brand-600"
            >
              <Download className="h-3.5 w-3.5" /> 保存图片
            </a>
          </div>
        </div>
      </div>
    );
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={canManageShare ? `分享与协作管理 · ${bankTitle}` : `二维码与微信分享 · ${bankTitle}`}
      maxWidthClass="max-w-2xl"
    >
      {!canManageShare ? (
        <div className="space-y-4">
          {error && <Alert tone="error">{error}</Alert>}
          {renderQrCard(qrInfo)}
          {visibility === 'private' && (
            <p className="text-center text-xs text-slate-500">
              当前题库由作者管理分享权限，如需邀请他人协作请向题库创建者申请链接。
            </p>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {/* 顶部导航选项卡 */}
          <div className="flex flex-wrap gap-1.5 rounded-xl border border-slate-200 bg-slate-100/80 p-1">
            {[
              { key: 'main' as const, label: '快捷分享与二维码', icon: QrCode },
              {
                key: 'links' as const,
                label: `独立 / 一次性链接 (${settings?.links.length ?? 0})`,
                icon: Link2,
              },
              {
                key: 'members' as const,
                label: `成员与协作权限 (${settings?.members.length ?? 0})`,
                icon: Users,
              },
            ].map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => setActiveTab(item.key)}
                  className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition ${
                    active
                      ? 'bg-white text-brand-700 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>

          {error && <Alert tone="error">{error}</Alert>}
          {notice && <Alert tone="success">{notice}</Alert>}

          {loading || !settings ? (
            <div className="py-10 text-center text-xs text-slate-500">正在加载分享与协作配置...</div>
          ) : activeTab === 'main' ? (
            <div className="space-y-4">
              <div className="flex items-start gap-2 rounded-lg border border-indigo-200 bg-indigo-50/70 p-3 text-xs leading-relaxed text-indigo-950">
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-indigo-600" />
                <span>
                  {visibility === 'private'
                    ? '私有题库不会出现在公共广场；支持设置有效期、最大人数与访问口令，好友无需登录即可先预览简介与题量，登录后一键加入。'
                    : '当前为公开题库，下方分享码与二维码可直接发送至微信或学习群快速传播。'}
                </span>
              </div>

              <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-sm font-bold text-slate-900">主分享链接与分享码</div>
                    <p className="mt-0.5 text-xs text-slate-500">
                      已通过主分享码加入 {settings.mainLinkUsedCount} 人
                      {settings.shareMaxUses ? ` / 上限 ${settings.shareMaxUses} 人` : ''}
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant={settings.shareEnabled ? 'secondary' : 'primary'}
                    loading={saving}
                    onClick={() =>
                      void handleUpdateMainSettings(
                        { shareEnabled: !settings.shareEnabled },
                        !settings.shareEnabled ? '已开启主分享链接' : '已关闭主分享链接'
                      )
                    }
                  >
                    {settings.shareEnabled ? '关闭主链接' : '开启主链接'}
                  </Button>
                </div>

                {settings.shareEnabled && settings.shareCode && (
                  <div className="space-y-3 border-t border-slate-200 pt-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <code className="flex-1 truncate rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-800">
                        {`${window.location.origin}/s/${settings.shareCode}`}
                      </code>
                      <Button
                        size="sm"
                        variant="outline"
                        icon={copiedKey === 'main-link' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                        onClick={async () => {
                          if (await copyTextSafe(`${window.location.origin}/s/${settings.shareCode}`)) {
                            markCopied('main-link');
                          }
                        }}
                      >
                        {copiedKey === 'main-link' ? '已复制' : '复制短链'}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={saving}
                        icon={<RefreshCw className="h-3.5 w-3.5" />}
                        onClick={() =>
                          void handleUpdateMainSettings(
                            { resetCode: true },
                            '已重置主分享码（旧分享码已失效）'
                          )
                        }
                      >
                        重置码
                      </Button>
                    </div>

                    {/* 访问口令 */}
                    <div className="flex flex-wrap items-center gap-2">
                      <KeyRound className="h-4 w-4 shrink-0 text-slate-500" />
                      <input
                        type="text"
                        value={passwordInput}
                        onChange={(e) => setPasswordInput(e.target.value)}
                        placeholder={
                          settings.hasSharePassword
                            ? '已设口令（输入新口令可替换）'
                            : '可选：设置访问口令（留空表示无需口令）'
                        }
                        className={`${INPUT_CLS} h-8 flex-1 text-xs`}
                      />
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={saving || !passwordInput.trim()}
                        onClick={() =>
                          void handleUpdateMainSettings(
                            { sharePassword: passwordInput.trim() },
                            '访问口令已更新'
                          )
                        }
                      >
                        保存口令
                      </Button>
                      {settings.hasSharePassword && (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={saving}
                          onClick={() =>
                            void handleUpdateMainSettings(
                              { clearPassword: true },
                              '已清除主链接访问口令'
                            )
                          }
                          className="text-rose-600"
                        >
                          清除
                        </Button>
                      )}
                    </div>

                    {/* 有效期与最大人数限制 */}
                    <form
                      onSubmit={handleSaveMainPolicy}
                      className="space-y-2 border-t border-slate-200/80 pt-3"
                    >
                      <div className="flex flex-wrap items-center gap-1.5 text-xs">
                        <span className="inline-flex items-center gap-1 font-medium text-slate-600">
                          <Clock className="h-3.5 w-3.5 text-slate-500" /> 有效期预设：
                        </span>
                        {[
                          { k: 'never' as const, label: '永久' },
                          { k: '1d' as const, label: '1 天' },
                          { k: '7d' as const, label: '7 天' },
                          { k: '30d' as const, label: '30 天' },
                        ].map((p) => (
                          <button
                            key={p.k}
                            type="button"
                            onClick={() => {
                              const iso = presetToIso(p.k);
                              setMainExpiresLocal(toLocalDatetimeValue(iso));
                            }}
                            className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:border-brand-400 hover:text-brand-600"
                          >
                            {p.label}
                          </button>
                        ))}
                      </div>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                        <input
                          type="datetime-local"
                          value={mainExpiresLocal}
                          onChange={(e) => setMainExpiresLocal(e.target.value)}
                          className={`${INPUT_CLS} h-8 text-xs sm:col-span-2`}
                          title="留空表示永久有效"
                        />
                        <input
                          type="number"
                          min={1}
                          value={mainMaxUsesInput}
                          onChange={(e) => setMainMaxUsesInput(e.target.value)}
                          placeholder="人数上限（留空不限）"
                          className={`${INPUT_CLS} h-8 text-xs`}
                        />
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                        <span className="text-[11px] text-slate-500">
                          {mainExpiresLocal ? `截止：${new Date(mainExpiresLocal).toLocaleString()}` : '当前：永久有效'}
                          {' · '}
                          {mainMaxUsesInput ? `上限 ${mainMaxUsesInput} 人` : '人数不限'}
                        </span>
                        <Button type="submit" size="sm" variant="secondary" loading={saving}>
                          保存时效与上限
                        </Button>
                      </div>
                    </form>
                  </div>
                )}
              </div>

              {settings.shareEnabled && renderQrCard(qrInfo)}
            </div>
          ) : activeTab === 'links' ? (
            <div className="space-y-4">
              {/* 新建独立/一次性/按章节邀请链接 */}
              <form
                onSubmit={handleCreateShareLink}
                className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4"
              >
                <div className="text-sm font-bold text-slate-900">创建独立邀请链接</div>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <input
                    type="text"
                    value={linkLabel}
                    onChange={(e) => setLinkLabel(e.target.value)}
                    placeholder="备注名称（如：助教协作、第1章试学）"
                    className={`${INPUT_CLS} h-9 text-xs`}
                  />
                  <select
                    value={linkRole}
                    onChange={(e) => setLinkRole(e.target.value as BankShareRole)}
                    className={`${INPUT_CLS} h-9 text-xs`}
                  >
                    <option value="viewer">只读学习权限（不可改题）</option>
                    <option value="editor">协作编辑权限（可增删改题）</option>
                  </select>
                </div>

                <div className="flex flex-wrap items-center gap-3 text-xs">
                  <label className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-slate-700">
                    <input
                      type="checkbox"
                      checked={linkOneTime}
                      onChange={(e) => setLinkOneTime(e.target.checked)}
                      className="rounded border-slate-300 text-brand-600 focus:ring-brand-500"
                    />
                    一次性链接（仅限 1 人领取即失效）
                  </label>

                  {!linkOneTime && (
                    <input
                      type="number"
                      min={1}
                      value={linkMaxUses}
                      onChange={(e) => setLinkMaxUses(e.target.value)}
                      placeholder="人数上限（留空不限）"
                      className={`${INPUT_CLS} h-8 w-40 text-xs`}
                    />
                  )}

                  <select
                    value={linkExpiryPreset}
                    onChange={(e) => setLinkExpiryPreset(e.target.value as ExpiryPreset)}
                    className={`${INPUT_CLS} h-8 w-36 text-xs`}
                  >
                    <option value="never">永久有效</option>
                    <option value="1d">1 天内有效</option>
                    <option value="7d">7 天内有效</option>
                    <option value="30d">30 天内有效</option>
                    <option value="custom">自定义过期时间</option>
                  </select>

                  {linkExpiryPreset === 'custom' && (
                    <input
                      type="datetime-local"
                      value={linkCustomExp}
                      onChange={(e) => setLinkCustomExp(e.target.value)}
                      className={`${INPUT_CLS} h-8 text-xs`}
                    />
                  )}

                  <input
                    type="text"
                    value={linkPassword}
                    onChange={(e) => setLinkPassword(e.target.value)}
                    placeholder="可选访问口令"
                    className={`${INPUT_CLS} h-8 flex-1 min-w-[140px] text-xs`}
                  />
                </div>

                {chapters.length > 0 && (
                  <div className="space-y-1.5 border-t border-slate-200/80 pt-2.5">
                    <div className="flex items-center justify-between text-xs text-slate-600">
                      <span className="inline-flex items-center gap-1 font-medium">
                        <Layers className="h-3.5 w-3.5 text-indigo-600" />
                        限定开放章节（不选默认开放整库）
                      </span>
                      {linkChapterIds.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setLinkChapterIds([])}
                          className="text-[11px] text-brand-600 hover:underline"
                        >
                          重置为整库
                        </button>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {chapters.map((ch) => {
                        const selected = linkChapterIds.includes(ch.id);
                        return (
                          <button
                            key={ch.id}
                            type="button"
                            onClick={() => toggleChapterSelection(linkChapterIds, setLinkChapterIds, ch.id)}
                            className={`rounded-md border px-2 py-1 text-[11px] font-medium transition ${
                              selected
                                ? 'border-indigo-600 bg-indigo-600 text-white'
                                : 'border-slate-200 bg-white text-slate-600 hover:border-indigo-300'
                            }`}
                          >
                            {ch.title} ({ch.questionCount})
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="flex justify-end">
                  <Button
                    type="submit"
                    size="sm"
                    loading={creatingLink}
                    icon={<Plus className="h-3.5 w-3.5" />}
                  >
                    生成独立链接
                  </Button>
                </div>
              </form>

              {/* 已有独立链接列表 */}
              <div className="space-y-2">
                {settings.links.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-200 py-6 text-center text-xs text-slate-400">
                    尚未创建独立邀请链接，上方可随时生成一次性、协作或按章节分享链接
                  </div>
                ) : (
                  settings.links.map((link) => {
                    const statusBadge = !link.isActive
                      ? { tone: 'neutral' as const, text: '已停用' }
                      : link.isExpired
                        ? { tone: 'danger' as const, text: '已过期' }
                        : link.isFull
                          ? { tone: 'warning' as const, text: '名额已满' }
                          : { tone: 'success' as const, text: '有效' };

                    return (
                      <div
                        key={link.id}
                        className="space-y-2 rounded-xl border border-slate-200 bg-white p-3 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono font-bold text-brand-700">{link.code}</span>
                            {link.label && <span className="font-semibold text-slate-800">{link.label}</span>}
                            <Badge tone={statusBadge.tone}>{statusBadge.text}</Badge>
                            <Badge tone={link.role === 'editor' ? 'ai' : 'neutral'}>
                              {link.role === 'editor' ? '协作编辑' : '只读'}
                            </Badge>
                            {link.maxUses === 1 && <Badge tone="warning">一次性</Badge>}
                            {link.hasPassword && <Badge tone="neutral">需口令</Badge>}
                          </div>
                          <div className="flex items-center gap-1">
                            <Button
                              size="sm"
                              variant="ghost"
                              icon={copiedKey === link.id ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                              onClick={async () => {
                                const text = buildInviteText({
                                  code: link.code,
                                  password: lastLinkPasswordMap[link.id],
                                  role: link.role,
                                  expiresAt: link.expiresAt,
                                  maxUses: link.maxUses,
                                  chapterNames: link.chapterNames,
                                });
                                if (await copyTextSafe(text)) {
                                  markCopied(link.id);
                                }
                              }}
                            >
                              {copiedKey === link.id ? '已复制' : '复制邀请'}
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              icon={<QrCode className="h-3.5 w-3.5" />}
                              onClick={() =>
                                void loadQrCode(link.code, link.label || (link.maxUses === 1 ? '一次性链接' : '独立链接'))
                              }
                            >
                              二维码
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => void handleToggleLinkActive(link)}
                              title={link.isActive ? '停用' : '启用'}
                            >
                              {link.isActive ? (
                                <PauseCircle className="h-3.5 w-3.5 text-amber-600" />
                              ) : (
                                <PlayCircle className="h-3.5 w-3.5 text-emerald-600" />
                              )}
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => void handleDeleteLink(link)}
                              className="text-rose-600"
                              title="删除链接"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500">
                          <span>
                            已用：{link.usedCount}
                            {link.maxUses !== null ? ` / ${link.maxUses}` : '（不限人数）'}
                          </span>
                          <span>
                            有效期：{link.expiresAt ? new Date(link.expiresAt).toLocaleString() : '永久'}
                          </span>
                          <span>
                            范围：{link.chapterNames.length > 0 ? link.chapterNames.join('、') : '整库题目'}
                          </span>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              {qrInfo && qrTargetLabel && renderQrCard(qrInfo)}
            </div>
          ) : (
            <div className="space-y-4">
              {/* 定向授权表单 */}
              <form
                onSubmit={handleAddMember}
                className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4"
              >
                <div className="text-sm font-bold text-slate-900">定向授权给指定账号</div>
                <div className="flex flex-wrap gap-2">
                  <input
                    type="text"
                    value={inviteAccount}
                    onChange={(e) => setInviteAccount(e.target.value)}
                    placeholder="输入对方注册用户名或邮箱..."
                    className={`${INPUT_CLS} h-9 flex-1 min-w-[180px] text-xs`}
                  />
                  <select
                    value={inviteRole}
                    onChange={(e) => setInviteRole(e.target.value as BankShareRole)}
                    className={`${INPUT_CLS} h-9 w-36 text-xs`}
                  >
                    <option value="viewer">只读学习</option>
                    <option value="editor">协作编辑</option>
                  </select>
                  <Button
                    type="submit"
                    size="sm"
                    loading={inviting}
                    icon={!inviting ? <UserPlus className="h-3.5 w-3.5" /> : undefined}
                  >
                    授权访问
                  </Button>
                </div>

                {chapters.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-1 text-[11px]">
                    <span className="text-slate-500">限定章节（可选）：</span>
                    {chapters.map((ch) => {
                      const selected = inviteChapterIds.includes(ch.id);
                      return (
                        <button
                          key={ch.id}
                          type="button"
                          onClick={() => toggleChapterSelection(inviteChapterIds, setInviteChapterIds, ch.id)}
                          className={`rounded border px-2 py-0.5 font-medium transition ${
                            selected
                              ? 'border-indigo-600 bg-indigo-600 text-white'
                              : 'border-slate-200 bg-white text-slate-600 hover:border-indigo-300'
                          }`}
                        >
                          {ch.title}
                        </button>
                      );
                    })}
                  </div>
                )}
              </form>

              {/* 成员列表 */}
              <div className="space-y-2">
                <div className="text-xs font-semibold text-slate-600">
                  已获授权成员 ({settings.members.length})
                </div>
                {settings.members.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-200 py-6 text-center text-xs text-slate-400">
                    暂未向其他成员共享此题库
                  </div>
                ) : (
                  <div className="max-h-64 divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200 bg-white">
                    {settings.members.map((m) => (
                      <div
                        key={m.userId}
                        className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5 font-semibold text-slate-800">
                            <span className="truncate">{m.nickname}</span>
                            <span className="text-slate-400">@{m.username}</span>
                            <Badge tone={m.via === 'direct' ? 'brand' : 'ai'}>
                              {m.linkLabel
                                ? `链接：${m.linkLabel}`
                                : m.via === 'direct'
                                  ? '定向授权'
                                  : m.via === 'subscribe'
                                    ? '广场加入'
                                    : '分享码加入'}
                            </Badge>
                            {m.allowedChapterIds.length > 0 && (
                              <Badge tone="warning">
                                限 {m.allowedChapterIds.map((id) => chapterMap.get(id) || '章节').slice(0, 2).join('、')}
                                {m.allowedChapterIds.length > 2 ? ` 等${m.allowedChapterIds.length}章` : ''}
                              </Badge>
                            )}
                          </div>
                          <div className="truncate text-[11px] text-slate-400">{m.email}</div>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <Button
                            size="sm"
                            variant={m.role === 'editor' ? 'ai' : 'outline'}
                            icon={<Edit3 className="h-3 w-3" />}
                            onClick={() =>
                              void handleToggleMemberRole(
                                m.userId,
                                m.role === 'editor' ? 'viewer' : 'editor'
                              )
                            }
                            title="点击切换 只读 / 协作编辑"
                          >
                            {m.role === 'editor' ? '协作编辑' : '只读'}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            icon={<UserMinus className="h-3.5 w-3.5 text-rose-600" />}
                            onClick={() => void handleRemoveMember(m.userId)}
                            className="text-rose-600"
                          >
                            撤销
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
};
