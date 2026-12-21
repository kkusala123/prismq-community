import React, { useEffect, useState } from 'react';
import {
  Sparkles,
  Shield,
  Sliders,
  KeyRound,
  Trash2,
  RefreshCw,
  Lock,
  Sun,
  Moon,
  Monitor,
  Mail,
  Smartphone,
  ChevronDown,
  ChevronRight,
} from 'lucide-react';
import { apiFetch, getAuthToken, getPrismQNativeBridge } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useTheme, type ThemeMode, type UiSkin } from '../lib/theme';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardHeader,
  INPUT_CLS,
  LABEL_CLS,
  PageHeader,
} from '../components/ui';

export const SettingsPage: React.FC = () => {
  const { user, refreshUser, logout } = useAuth();
  const { theme, setTheme, isDark, uiSkin, setUiSkin, canUseBetaSkins } = useTheme();
  const isAdmin = user?.role === 'admin';

  // 个人学习与个人 AI 配置
  const [nickname, setNickname] = useState(user?.nickname || '');
  const [removeAfterCorrectCount, setRemoveAfterCorrectCount] = useState(
    user?.settings.removeAfterCorrectCount ?? 3
  );
  const [autoNextOnCorrect, setAutoNextOnCorrect] = useState(
    user?.settings.autoNextOnCorrect ?? true
  );
  const [autoNextDelayMs, setAutoNextDelayMs] = useState(
    user?.settings.autoNextDelayMs ?? 650
  );
  const [switchAnimationMs, setSwitchAnimationMs] = useState(
    user?.settings.switchAnimationMs ?? 260
  );
  const [emailNotificationsEnabled, setEmailNotificationsEnabled] = useState(
    Boolean(user?.settings.emailNotificationsEnabled)
  );
  const [emailEnabledOnServer, setEmailEnabledOnServer] = useState(false);
  const [globalExamNotifyEnabled, setGlobalExamNotifyEnabled] = useState(false);
  const [bindEmailInput, setBindEmailInput] = useState(user?.email || '');
  const [bindEmailCode, setBindEmailCode] = useState('');
  const [bindCooldown, setBindCooldown] = useState(0);
  const [sendingBindCode, setSendingBindCode] = useState(false);
  const [savingBindEmail, setSavingBindEmail] = useState(false);
  const [bindEmailNotice, setBindEmailNotice] = useState<{
    tone: 'success' | 'error';
    text: string;
  } | null>(null);
  const [personalBaseUrl, setPersonalBaseUrl] = useState(
    user?.settings.aiConfig?.baseUrl || 'https://api.deepseek.com/v1'
  );
  const [personalModel, setPersonalModel] = useState(
    user?.settings.aiConfig?.model || 'deepseek-chat'
  );
  const [personalApiKey, setPersonalApiKey] = useState(user?.settings.aiConfig?.apiKey || '');
  const [personalEnableDual, setPersonalEnableDual] = useState(
    Boolean(user?.settings.aiConfig?.enableImportPlannerExecutor)
  );
  const [personalPlannerModel, setPersonalPlannerModel] = useState(
    user?.settings.aiConfig?.importPlanner?.model || ''
  );
  const [personalPlannerBaseUrl, setPersonalPlannerBaseUrl] = useState(
    user?.settings.aiConfig?.importPlanner?.baseUrl || ''
  );
  const [personalPlannerApiKey, setPersonalPlannerApiKey] = useState(
    user?.settings.aiConfig?.importPlanner?.apiKey || ''
  );
  const [personalExecutorModel, setPersonalExecutorModel] = useState(
    user?.settings.aiConfig?.importExecutor?.model || ''
  );
  const [personalExecutorBaseUrl, setPersonalExecutorBaseUrl] = useState(
    user?.settings.aiConfig?.importExecutor?.baseUrl || ''
  );
  const [personalExecutorApiKey, setPersonalExecutorApiKey] = useState(
    user?.settings.aiConfig?.importExecutor?.apiKey || ''
  );
  const [savingPersonal, setSavingPersonal] = useState(false);
  const [personalNotice, setPersonalNotice] = useState<{
    tone: 'success' | 'error';
    text: string;
  } | null>(null);

  // 系统全局 AI 配置（严格仅管理员渲染并请求）
  const [sysBaseUrl, setSysBaseUrl] = useState('https://api.deepseek.com/v1');
  const [sysModel, setSysModel] = useState('deepseek-chat');
  const [sysApiKey, setSysApiKey] = useState('');
  const [allowMemberUseSystemKey, setAllowMemberUseSystemKey] = useState(true);
  const [sysEnableDual, setSysEnableDual] = useState(false);
  const [sysPlannerModel, setSysPlannerModel] = useState('');
  const [sysPlannerBaseUrl, setSysPlannerBaseUrl] = useState('');
  const [sysPlannerApiKey, setSysPlannerApiKey] = useState('');
  const [sysExecutorModel, setSysExecutorModel] = useState('');
  const [sysExecutorBaseUrl, setSysExecutorBaseUrl] = useState('');
  const [sysExecutorApiKey, setSysExecutorApiKey] = useState('');
  const [savingSys, setSavingSys] = useState(false);
  const [sysNotice, setSysNotice] = useState<{
    tone: 'success' | 'error';
    text: string;
  } | null>(null);

  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [savingPwd, setSavingPwd] = useState(false);
  const [pwdNotice, setPwdNotice] = useState<{
    tone: 'success' | 'error';
    text: string;
  } | null>(null);

  // 折叠面板控制（默认收起次要高级配置，精简移动端与首屏视觉高度）
  const [showPersonalAiPanel, setShowPersonalAiPanel] = useState(false);
  const [showAdminAiPanel, setShowAdminAiPanel] = useState(false);
  const [showEmailPanel, setShowEmailPanel] = useState(false);
  const [showPasswordPanel, setShowPasswordPanel] = useState(false);

  // 测试连接与拉取模型
  const [testingScope, setTestingScope] = useState<string | null>(null);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [fetchingModelsKey, setFetchingModelsKey] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [availableModels, setAvailableModels] = useState<string[]>([
    'deepseek-chat',
    'deepseek-reasoner',
  ]);
  const [roleModelsMap, setRoleModelsMap] = useState<Record<string, string[]>>({});
  const [nativePackInfo, setNativePackInfo] = useState<{
    appVersionName?: string;
    appVersionCode?: number;
    packVersionCode?: number;
    packVersionName?: string;
    hasWebBundle?: boolean;
  } | null>(() => {
    const raw = getPrismQNativeBridge()?.getPackInfo?.();
    if (!raw) return null;
    try {
      return JSON.parse(raw) as {
        appVersionName?: string;
        appVersionCode?: number;
        packVersionCode?: number;
        packVersionName?: string;
        hasWebBundle?: boolean;
      };
    } catch {
      return null;
    }
  });
  const [checkingNativePack, setCheckingNativePack] = useState(false);

  useEffect(() => {
    void apiFetch<{ emailEnabled?: boolean; examResultEmailNotificationsEnabled?: boolean }>(
      '/api/auth/bootstrap-status'
    )
      .then((res) => {
        setEmailEnabledOnServer(Boolean(res.emailEnabled));
        setGlobalExamNotifyEnabled(Boolean(res.examResultEmailNotificationsEnabled));
      })
      .catch(() => {
        setEmailEnabledOnServer(false);
        setGlobalExamNotifyEnabled(false);
      });
  }, []);

  useEffect(() => {
    if (bindCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setBindCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [bindCooldown]);

  useEffect(() => {
    if (user?.email) {
      setBindEmailInput(user.email);
    }
    if (user?.settings) {
      setEmailNotificationsEnabled(Boolean(user.settings.emailNotificationsEnabled));
      const pAi = user.settings.aiConfig;
      if (pAi) {
        setPersonalBaseUrl(pAi.baseUrl || 'https://api.deepseek.com/v1');
        setPersonalModel(pAi.model || 'deepseek-chat');
        setPersonalApiKey(pAi.apiKey || '');
        setPersonalEnableDual(Boolean(pAi.enableImportPlannerExecutor));
        setPersonalPlannerModel(pAi.importPlanner?.model || '');
        setPersonalPlannerBaseUrl(pAi.importPlanner?.baseUrl || '');
        setPersonalPlannerApiKey(pAi.importPlanner?.apiKey || '');
        setPersonalExecutorModel(pAi.importExecutor?.model || '');
        setPersonalExecutorBaseUrl(pAi.importExecutor?.baseUrl || '');
        setPersonalExecutorApiKey(pAi.importExecutor?.apiKey || '');
      }
    }
  }, [user?.email, user?.settings]);

  // 管理员展开全局配置面板时自动静默拉取一次上游全部可用模型，方便直接下拉切换决策者/执行者模型
  useEffect(() => {
    if (!isAdmin || !showAdminAiPanel || !sysApiKey) return;
    if (roleModelsMap['system:main'] && roleModelsMap['system:main'].length > 2) return;
    void apiFetch<{ models: Array<{ id: string }> }>('/api/ai/models', {
      method: 'POST',
      json: { scope: 'system', role: 'main', baseUrl: sysBaseUrl, apiKey: sysApiKey },
    })
      .then((res) => {
        const ids = Array.from(new Set((res.models || []).map((m) => m.id).filter(Boolean)));
        if (ids.length > 0) {
          setAvailableModels(ids);
          setRoleModelsMap((prev) => ({ ...prev, 'system:main': ids }));
        }
      })
      .catch(() => {
        // 静默忽略自动拉取失败，保留手动拉取与手填能力
      });
  }, [isAdmin, showAdminAiPanel, sysApiKey]);

  useEffect(() => {
    if (isAdmin) {
      void apiFetch<{
        aiConfig: {
          baseUrl: string;
          model: string;
          apiKey: string;
          allowMemberUseSystemKey: boolean;
          enableImportPlannerExecutor?: boolean;
          importPlanner?: { baseUrl?: string; model?: string; apiKey?: string };
          importExecutor?: { baseUrl?: string; model?: string; apiKey?: string };
        };
      }>('/api/auth/admin/ai-config').then((res) => {
        setSysBaseUrl(res.aiConfig.baseUrl || 'https://api.deepseek.com/v1');
        setSysModel(res.aiConfig.model || 'deepseek-chat');
        setSysApiKey(res.aiConfig.apiKey || '');
        setAllowMemberUseSystemKey(res.aiConfig.allowMemberUseSystemKey);
        setSysEnableDual(Boolean(res.aiConfig.enableImportPlannerExecutor));
        setSysPlannerModel(res.aiConfig.importPlanner?.model || '');
        setSysPlannerBaseUrl(res.aiConfig.importPlanner?.baseUrl || '');
        setSysPlannerApiKey(res.aiConfig.importPlanner?.apiKey || '');
        setSysExecutorModel(res.aiConfig.importExecutor?.model || '');
        setSysExecutorBaseUrl(res.aiConfig.importExecutor?.baseUrl || '');
        setSysExecutorApiKey(res.aiConfig.importExecutor?.apiKey || '');
      });
    }
  }, [isAdmin]);

  const handleSavePersonal = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingPersonal(true);
    setPersonalNotice(null);
    try {
      await apiFetch('/api/auth/settings', {
        method: 'PUT',
        json: {
          nickname,
          removeAfterCorrectCount,
          autoNextOnCorrect,
          autoNextDelayMs,
          switchAnimationMs,
          emailNotificationsEnabled,
          aiConfig: {
            baseUrl: personalBaseUrl,
            model: personalModel,
            apiKey: personalApiKey,
            enableImportPlannerExecutor: personalEnableDual,
            importPlanner: {
              model: personalPlannerModel,
              baseUrl: personalPlannerBaseUrl,
              apiKey: personalPlannerApiKey,
            },
            importExecutor: {
              model: personalExecutorModel,
              baseUrl: personalExecutorBaseUrl,
              apiKey: personalExecutorApiKey,
            },
          },
        },
      });
      try {
        const rawLocal = localStorage.getItem('ksb_practice_prefs');
        const parsedLocal = rawLocal ? (JSON.parse(rawLocal) as Record<string, unknown>) : {};
        localStorage.setItem(
          'ksb_practice_prefs',
          JSON.stringify({
            ...parsedLocal,
            autoNext: autoNextOnCorrect,
            autoNextDelayMs,
            switchAnimationMs,
          })
        );
      } catch {
        // ignore storage errors
      }
      await refreshUser();
      setPersonalNotice({ tone: 'success', text: '个人学习偏好与接口设置已保存。' });
    } catch (err) {
      setPersonalNotice({
        tone: 'error',
        text: err instanceof Error ? err.message : '保存设置失败',
      });
    } finally {
      setSavingPersonal(false);
    }
  };

  const handleClearPersonalKey = async () => {
    await apiFetch('/api/auth/settings', {
      method: 'PUT',
      json: { clearPersonalAiKey: true },
    });
    setPersonalApiKey('');
    await refreshUser();
    setPersonalNotice({ tone: 'success', text: '已清除个人 API Key。' });
  };

  const handleSaveSystemAi = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin) return;
    setSavingSys(true);
    setSysNotice(null);
    try {
      await apiFetch('/api/auth/admin/ai-config', {
        method: 'PUT',
        json: {
          baseUrl: sysBaseUrl,
          model: sysModel,
          apiKey: sysApiKey,
          allowMemberUseSystemKey,
          enableImportPlannerExecutor: sysEnableDual,
          importPlanner: {
            model: sysPlannerModel,
            baseUrl: sysPlannerBaseUrl,
            apiKey: sysPlannerApiKey,
          },
          importExecutor: {
            model: sysExecutorModel,
            baseUrl: sysExecutorBaseUrl,
            apiKey: sysExecutorApiKey,
          },
        },
      });
      await refreshUser();
      setSysNotice({ tone: 'success', text: '系统全局 AI 服务配置已更新并持久化。' });
    } catch (err) {
      setSysNotice({
        tone: 'error',
        text: err instanceof Error ? err.message : '更新系统配置失败',
      });
    } finally {
      setSavingSys(false);
    }
  };

  const handleSendBindCode = async () => {
    const trimmed = bindEmailInput.trim();
    if (!trimmed) {
      setBindEmailNotice({ tone: 'error', text: '请先输入需要绑定的邮箱地址' });
      return;
    }
    setSendingBindCode(true);
    setBindEmailNotice(null);
    try {
      const res = await apiFetch<{ cooldownSeconds?: number }>('/api/auth/email-code/send', {
        method: 'POST',
        json: { email: trimmed, purpose: 'bind_email' },
      });
      setBindCooldown(res.cooldownSeconds || 60);
      setBindEmailNotice({ tone: 'success', text: '验证码已发送至该邮箱，请查收并填写（10 分钟内有效）。' });
    } catch (err) {
      setBindEmailNotice({
        tone: 'error',
        text: err instanceof Error ? err.message : '发送验证码失败',
      });
    } finally {
      setSendingBindCode(false);
    }
  };

  const handleBindEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingBindEmail(true);
    setBindEmailNotice(null);
    try {
      await apiFetch('/api/auth/email', {
        method: 'PUT',
        json: { email: bindEmailInput.trim(), emailCode: bindEmailCode.trim() },
      });
      setBindEmailCode('');
      await refreshUser();
      setBindEmailNotice({ tone: 'success', text: '安全邮箱已绑定并更新成功。' });
    } catch (err) {
      setBindEmailNotice({
        tone: 'error',
        text: err instanceof Error ? err.message : '绑定邮箱失败',
      });
    } finally {
      setSavingBindEmail(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingPwd(true);
    setPwdNotice(null);
    try {
      await apiFetch('/api/auth/password', {
        method: 'PUT',
        json: { oldPassword, newPassword },
      });
      setOldPassword('');
      setNewPassword('');
      setPwdNotice({ tone: 'success', text: '登录密码已修改成功。' });
    } catch (err) {
      setPwdNotice({
        tone: 'error',
        text: err instanceof Error ? err.message : '修改密码失败',
      });
    } finally {
      setSavingPwd(false);
    }
  };

  const handleTestConnection = async (
    scope: 'personal' | 'system',
    role: 'main' | 'planner' | 'executor' = 'main'
  ) => {
    const busyKey = `${scope}:${role}`;
    setTestingScope(busyKey);
    setTestResult(null);
    try {
      let payload: Record<string, string>;
      if (scope === 'personal') {
        if (role === 'planner') {
          payload = {
            scope: 'personal',
            role: 'planner',
            baseUrl: personalPlannerBaseUrl || personalBaseUrl,
            apiKey: personalPlannerApiKey,
            model: personalPlannerModel || personalModel,
          };
        } else if (role === 'executor') {
          payload = {
            scope: 'personal',
            role: 'executor',
            baseUrl: personalExecutorBaseUrl || personalBaseUrl,
            apiKey: personalExecutorApiKey,
            model: personalExecutorModel || personalModel,
          };
        } else {
          payload = {
            scope: 'personal',
            role: 'main',
            baseUrl: personalBaseUrl,
            apiKey: personalApiKey,
            model: personalModel,
          };
        }
      } else if (role === 'planner') {
        payload = {
          scope: 'system',
          role: 'planner',
          baseUrl: sysPlannerBaseUrl || sysBaseUrl,
          apiKey: sysPlannerApiKey,
          model: sysPlannerModel || sysModel,
        };
      } else if (role === 'executor') {
        payload = {
          scope: 'system',
          role: 'executor',
          baseUrl: sysExecutorBaseUrl || sysBaseUrl,
          apiKey: sysExecutorApiKey,
          model: sysExecutorModel || sysModel,
        };
      } else {
        payload = {
          scope: 'system',
          role: 'main',
          baseUrl: sysBaseUrl,
          apiKey: sysApiKey,
          model: sysModel,
        };
      }
      const res = await apiFetch<{
        ok: boolean;
        latencyMs: number;
        reply: string;
        endpoint: string;
      }>('/api/ai/test', {
        method: 'POST',
        json: payload,
      });
      const roleLabel =
        role === 'planner' ? '决策者模型' : role === 'executor' ? '执行者模型' : '主模型';
      setTestResult({
        ok: true,
        text: `${roleLabel}连接成功：${res.endpoint}（耗时 ${res.latencyMs}ms，返回：${res.reply}）`,
      });
    } catch (err) {
      setTestResult({
        ok: false,
        text: err instanceof Error ? err.message : '连接测试失败',
      });
    } finally {
      setTestingScope(null);
    }
  };

  const handleFetchModels = async (
    scope: 'personal' | 'system',
    role: 'main' | 'planner' | 'executor' = 'main',
    silent = false
  ) => {
    const busyKey = `${scope}:${role}`;
    setFetchingModels(true);
    setFetchingModelsKey(busyKey);
    if (!silent) setTestResult(null);
    try {
      let payload: Record<string, string>;
      if (scope === 'personal') {
        payload =
          role === 'planner'
            ? {
                scope: 'personal',
                role: 'planner',
                baseUrl: personalPlannerBaseUrl || personalBaseUrl,
                apiKey: personalPlannerApiKey,
              }
            : role === 'executor'
              ? {
                  scope: 'personal',
                  role: 'executor',
                  baseUrl: personalExecutorBaseUrl || personalBaseUrl,
                  apiKey: personalExecutorApiKey,
                }
              : { scope: 'personal', role: 'main', baseUrl: personalBaseUrl, apiKey: personalApiKey };
      } else {
        payload =
          role === 'planner'
            ? {
                scope: 'system',
                role: 'planner',
                baseUrl: sysPlannerBaseUrl || sysBaseUrl,
                apiKey: sysPlannerApiKey,
              }
            : role === 'executor'
              ? {
                  scope: 'system',
                  role: 'executor',
                  baseUrl: sysExecutorBaseUrl || sysBaseUrl,
                  apiKey: sysExecutorApiKey,
                }
              : { scope: 'system', role: 'main', baseUrl: sysBaseUrl, apiKey: sysApiKey };
      }
      const res = await apiFetch<{ models: Array<{ id: string }> }>('/api/ai/models', {
        method: 'POST',
        json: payload,
      });
      const ids = Array.from(new Set(res.models.map((m) => m.id).filter(Boolean)));
      if (ids.length > 0) {
        setRoleModelsMap((prev) => ({ ...prev, [busyKey]: ids }));
        if (role === 'main') {
          setAvailableModels(ids);
        }
      }
      if (!silent) {
        const roleLabel =
          role === 'planner' ? '决策者' : role === 'executor' ? '执行者' : '主接口';
        setTestResult({
          ok: true,
          text: `已拉取${roleLabel} ${ids.length} 个可用模型（如 ${ids.slice(0, 5).join(', ')}），可直接下拉切换或手填任意模型 ID。`,
        });
      }
    } catch (err) {
      if (!silent) {
        setTestResult({
          ok: false,
          text: err instanceof Error ? err.message : '拉取模型列表失败',
        });
      }
    } finally {
      setFetchingModels(false);
      setFetchingModelsKey(null);
    }
  };

  const getModelsForRole = (scope: 'personal' | 'system', role: 'main' | 'planner' | 'executor') => {
    const specific = roleModelsMap[`${scope}:${role}`];
    if (specific && specific.length > 0) return specific;
    const main = roleModelsMap[`${scope}:main`];
    if (main && main.length > 0) return main;
    return availableModels;
  };

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader
        title="系统设置"
        description="管理外观主题、个人学习偏好、密码安全与自定义 AI 接口配置"
      />

      {/* 外观与黑夜模式设置 */}
      <Card>
        <CardHeader
          icon={
            isDark ? (
              <Moon className="h-4 w-4 text-amber-400" />
            ) : (
              <Sun className="h-4 w-4 text-brand-600" />
            )
          }
          title="外观与黑夜模式"
          subtitle="主题偏好保存在本地浏览器中，刷新或重新打开后自动生效"
        />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {(
            [
              {
                key: 'light' as ThemeMode,
                label: '浅色模式',
                desc: '清晰明亮，适合白天与常规光线',
                icon: Sun,
              },
              {
                key: 'dark' as ThemeMode,
                label: '黑夜模式',
                desc: '深海护眼灰蓝，降低夜间用眼疲劳',
                icon: Moon,
              },
              {
                key: 'system' as ThemeMode,
                label: '跟随系统',
                desc: '随操作系统浅色 / 深色自动切换',
                icon: Monitor,
              },
            ]
          ).map((item) => {
            const Icon = item.icon;
            const active = theme === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setTheme(item.key)}
                className={`flex items-start gap-3 rounded-xl border p-3.5 text-left transition ${
                  active
                    ? 'border-brand-500 bg-brand-50 ring-2 ring-brand-600/15'
                    : 'border-slate-200 bg-slate-50/70 hover:border-brand-300'
                }`}
              >
                <div
                  className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
                    active
                      ? 'bg-brand-600 text-white'
                      : 'border border-slate-200 bg-white text-slate-600'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <div
                    className={`text-xs font-bold ${
                      active ? 'text-brand-700' : 'text-slate-800'
                    }`}
                  >
                    {item.label}
                  </div>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-slate-500">
                    {item.desc}
                  </p>
                </div>
              </button>
            );
          })}
        </div>

        {canUseBetaSkins && (
          <div className="mt-4 border-t border-slate-200 pt-4">
            <div className="mb-2.5 flex flex-wrap items-center gap-2">
              <span className="text-xs font-bold text-slate-800">界面风格主题</span>
              <Badge tone="brand">全员开放切换</Badge>
              <span className="text-[11px] text-slate-500">
                保留当前现代主题为默认，可随时切换 Pintia (PTA) 学术评测风
              </span>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {(
                [
                  {
                    key: 'default' as UiSkin,
                    label: '默认风格 · PrismQ 现代卡片（默认）',
                    desc: '柔和圆角与高通透卡片视觉，适合日常全端刷题与导题',
                    accent: 'bg-brand-600',
                  },
                  {
                    key: 'pta' as UiSkin,
                    label: 'Pintia (PTA) · 学术评测风格',
                    desc: '清爽学术灰蓝底、顶栏 3px 评测蓝条、紧凑直锐角边框与 OJ 式解析块',
                    accent: 'bg-[#1677FF]',
                  },
                ]
              ).map((skinItem) => {
                const active = uiSkin === skinItem.key;
                return (
                  <button
                    key={skinItem.key}
                    type="button"
                    onClick={() => setUiSkin(skinItem.key)}
                    className={`flex items-start gap-3 rounded-xl border p-3.5 text-left transition ${
                      active
                        ? 'border-brand-500 bg-brand-50 ring-2 ring-brand-600/15'
                        : 'border-slate-200 bg-slate-50/70 hover:border-brand-300'
                    }`}
                  >
                    <span
                      className={`mt-0.5 h-3.5 w-3.5 shrink-0 rounded-full ${skinItem.accent} ring-2 ring-white`}
                    />
                    <div className="min-w-0">
                      <div
                        className={`text-xs font-bold ${
                          active ? 'text-brand-700' : 'text-slate-800'
                        }`}
                      >
                        {skinItem.label}
                      </div>
                      <p className="mt-0.5 text-[11px] leading-relaxed text-slate-500">
                        {skinItem.desc}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </Card>

      {/* 个人设置与个人 AI 覆盖 */}
      <Card>
        <CardHeader
          icon={<Sliders className="h-4 w-4 text-brand-600" />}
          title="个人学习偏好与自定义 AI 接口"
          subtitle="自定义错题自动移出规则与个人专属 API Key"
        />

        <form onSubmit={handleSavePersonal} className="space-y-5">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className={LABEL_CLS}>显示昵称</label>
              <input
                type="text"
                value={nickname}
                onChange={(e) => setNickname(e.target.value)}
                className={INPUT_CLS}
              />
            </div>
            <div>
              <label className={LABEL_CLS}>错题连续答对几次后自动移出错题本</label>
              <input
                type="number"
                min={1}
                max={20}
                value={removeAfterCorrectCount}
                onChange={(e) => setRemoveAfterCorrectCount(Number(e.target.value))}
                className={INPUT_CLS}
              />
            </div>
          </div>

          <label className="flex items-center gap-2 text-sm text-slate-700">
            <input
              type="checkbox"
              checked={autoNextOnCorrect}
              onChange={(e) => setAutoNextOnCorrect(e.target.checked)}
            />
            刷题答对后自动延迟跳转到下一题
          </label>

          <div>
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                checked={emailNotificationsEnabled}
                onChange={(e) => setEmailNotificationsEnabled(e.target.checked)}
              />
              交卷后接收正式考试成绩单邮件通知（默认关闭，需绑定真实邮箱）
            </label>
            {!globalExamNotifyEnabled && (
              <p className="mt-1 pl-6 text-xs text-slate-500">
                管理员当前默认关闭全局成绩单邮件通知（找回密码等安全验证码不受影响）；此处勾选后会先行保存偏好。
              </p>
            )}
          </div>

          <div className="grid grid-cols-1 gap-4 rounded-xl border border-slate-200 bg-slate-50/70 p-4 sm:grid-cols-2">
            <div>
              <div className="mb-1.5 flex items-center justify-between text-xs font-semibold text-slate-700">
                <span>切题滑入动画速度</span>
                <span className="font-bold text-brand-600 tabular-nums">
                  {switchAnimationMs === 0 ? '关闭' : `${switchAnimationMs}ms`}
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={600}
                step={20}
                value={switchAnimationMs}
                onChange={(e) => setSwitchAnimationMs(Number(e.target.value))}
                className="w-full accent-brand-600"
              />
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {[
                  { label: '关闭', ms: 0 },
                  { label: '极速', ms: 150 },
                  { label: '丝滑', ms: 260 },
                  { label: '舒缓', ms: 420 },
                ].map((p) => (
                  <button
                    key={p.ms}
                    type="button"
                    onClick={() => setSwitchAnimationMs(p.ms)}
                    className={`rounded border px-2 py-0.5 text-[11px] font-semibold transition ${
                      switchAnimationMs === p.ms
                        ? 'border-brand-600 bg-brand-600 text-white'
                        : 'border-slate-200 bg-white text-slate-600'
                    }`}
                  >
                    {p.label} {p.ms}ms
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between text-xs font-semibold text-slate-700">
                <span>答对自动切题延迟</span>
                <span className="font-bold text-brand-600 tabular-nums">{autoNextDelayMs}ms</span>
              </div>
              <input
                type="range"
                min={150}
                max={2500}
                step={50}
                disabled={!autoNextOnCorrect}
                value={autoNextDelayMs}
                onChange={(e) => setAutoNextDelayMs(Number(e.target.value))}
                className="w-full accent-brand-600 disabled:opacity-45"
              />
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {[
                  { label: '极快', ms: 250 },
                  { label: '较快', ms: 450 },
                  { label: '标准', ms: 650 },
                  { label: '偏慢', ms: 1200 },
                ].map((p) => (
                  <button
                    key={p.ms}
                    type="button"
                    disabled={!autoNextOnCorrect}
                    onClick={() => setAutoNextDelayMs(p.ms)}
                    className={`rounded border px-2 py-0.5 text-[11px] font-semibold transition disabled:opacity-45 ${
                      autoNextDelayMs === p.ms
                        ? 'border-brand-600 bg-brand-600 text-white'
                        : 'border-slate-200 bg-white text-slate-600'
                    }`}
                  >
                    {p.label} {p.ms}ms
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50/80">
            <button
              type="button"
              onClick={() => setShowPersonalAiPanel((v) => !v)}
              className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left"
            >
              <span className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-800">
                <KeyRound className="h-4 w-4 text-indigo-600" />
                个人自定义 AI 接口（可选）
              </span>
              <span className="inline-flex items-center gap-2">
                <Badge tone={user?.hasPersonalAiKey ? 'success' : 'neutral'}>
                  {user?.hasPersonalAiKey ? '已配置个人 Key' : '使用默认/未覆盖'}
                </Badge>
                {showPersonalAiPanel ? (
                  <ChevronDown className="h-4 w-4 text-slate-500" />
                ) : (
                  <ChevronRight className="h-4 w-4 text-slate-500" />
                )}
              </span>
            </button>

            {showPersonalAiPanel && (
              <div className="space-y-3 border-t border-slate-200/80 px-4 pb-4 pt-3">
                {user?.hasPersonalAiKey && (
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={() => void handleClearPersonalKey()}
                      className="inline-flex items-center gap-1 text-xs font-semibold text-rose-600 hover:underline"
                    >
                      <Trash2 className="h-3 w-3" />
                      清除个人 Key
                    </button>
                  </div>
                )}

                {!isAdmin && user?.systemAiAvailable && !user?.hasPersonalAiKey && (
                  <p className="text-xs text-slate-600">
                    当前系统已内置基础 AI 能力可直接使用；如果您需要使用自己的接口额度或指定模型，可在下方填写个人配置进行覆盖。
                  </p>
                )}

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className={LABEL_CLS}>API Base URL</label>
                    <input
                      type="text"
                      value={personalBaseUrl}
                      onChange={(e) => setPersonalBaseUrl(e.target.value)}
                      placeholder="https://api.deepseek.com/v1"
                      className={INPUT_CLS}
                    />
                  </div>
                  <div>
                    <label className={LABEL_CLS}>模型名称</label>
                    <div className="flex gap-1.5">
                      <input
                        type="text"
                        value={personalModel}
                        onChange={(e) => setPersonalModel(e.target.value)}
                        list="personal-ai-models"
                        className={`${INPUT_CLS} min-w-0 flex-1`}
                      />
                      <Button
                        variant="secondary"
                        size="md"
                        loading={fetchingModels}
                        onClick={() => void handleFetchModels('personal')}
                        icon={!fetchingModels ? <RefreshCw className="h-3.5 w-3.5" /> : undefined}
                        className="shrink-0"
                      >
                        拉取模型
                      </Button>
                    </div>
                    <datalist id="personal-ai-models">
                      {availableModels.map((m) => (
                        <option key={m} value={m} />
                      ))}
                    </datalist>
                  </div>
                </div>

                <div>
                  <label className={LABEL_CLS}>个人 API Key（sk-...）</label>
                  <input
                    type="password"
                    value={personalApiKey}
                    onChange={(e) => setPersonalApiKey(e.target.value)}
                    placeholder="请输入您个人的 API Key（不会对其他成员展示）"
                    className={INPUT_CLS}
                  />
                </div>

                <div className="rounded-lg border border-indigo-200/80 bg-indigo-50/40 p-3 space-y-3">
                  <label className="flex items-center gap-2 text-xs font-semibold text-indigo-900 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={personalEnableDual}
                      onChange={(e) => setPersonalEnableDual(e.target.checked)}
                    />
                    启用导题「决策者 + 执行者」双模型架构（强模型规划/终审 + 实惠模型批量抽取）
                  </label>
                  {personalEnableDual && (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="space-y-2 rounded-lg border border-indigo-100 bg-white p-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-bold text-indigo-800">
                            决策者模型（规划与疑难终审）
                          </span>
                          <div className="flex items-center gap-1">
                            <Button
                              variant="ghost"
                              size="sm"
                              loading={fetchingModelsKey === 'personal:planner'}
                              onClick={() => void handleFetchModels('personal', 'planner')}
                            >
                              拉取
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              loading={testingScope === 'personal:planner'}
                              onClick={() => void handleTestConnection('personal', 'planner')}
                            >
                              测试
                            </Button>
                          </div>
                        </div>
                        <select
                          value={
                            getModelsForRole('personal', 'planner').includes(personalPlannerModel)
                              ? personalPlannerModel
                              : ''
                          }
                          onChange={(e) => {
                            if (e.target.value) setPersonalPlannerModel(e.target.value);
                          }}
                          className={`${INPUT_CLS} h-8 text-xs`}
                        >
                          <option value="">下拉快选上游模型（留空继承主模型）</option>
                          {getModelsForRole('personal', 'planner').map((m) => (
                            <option key={m} value={m}>
                              {m}
                            </option>
                          ))}
                        </select>
                        <input
                          type="text"
                          value={personalPlannerModel}
                          onChange={(e) => setPersonalPlannerModel(e.target.value)}
                          placeholder="或手填模型 ID，如 kimi-k3.1-pro / deepseek-reasoner"
                          className={`${INPUT_CLS} h-8 text-xs`}
                        />
                        <input
                          type="text"
                          value={personalPlannerBaseUrl}
                          onChange={(e) => setPersonalPlannerBaseUrl(e.target.value)}
                          placeholder="独立 Base URL（留空继承主配置）"
                          className={`${INPUT_CLS} h-8 text-xs`}
                        />
                        <input
                          type="password"
                          value={personalPlannerApiKey}
                          onChange={(e) => setPersonalPlannerApiKey(e.target.value)}
                          placeholder="独立 API Key（留空继承主配置）"
                          className={`${INPUT_CLS} h-8 text-xs`}
                        />
                      </div>
                      <div className="space-y-2 rounded-lg border border-emerald-100 bg-white p-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-bold text-emerald-800">
                            执行者模型（实惠快模型批量抽取）
                          </span>
                          <div className="flex items-center gap-1">
                            <Button
                              variant="ghost"
                              size="sm"
                              loading={fetchingModelsKey === 'personal:executor'}
                              onClick={() => void handleFetchModels('personal', 'executor')}
                            >
                              拉取
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              loading={testingScope === 'personal:executor'}
                              onClick={() => void handleTestConnection('personal', 'executor')}
                            >
                              测试
                            </Button>
                          </div>
                        </div>
                        <select
                          value={
                            getModelsForRole('personal', 'executor').includes(personalExecutorModel)
                              ? personalExecutorModel
                              : ''
                          }
                          onChange={(e) => {
                            if (e.target.value) setPersonalExecutorModel(e.target.value);
                          }}
                          className={`${INPUT_CLS} h-8 text-xs`}
                        >
                          <option value="">下拉快选上游模型（留空继承主模型）</option>
                          {getModelsForRole('personal', 'executor').map((m) => (
                            <option key={m} value={m}>
                              {m}
                            </option>
                          ))}
                        </select>
                        <input
                          type="text"
                          value={personalExecutorModel}
                          onChange={(e) => setPersonalExecutorModel(e.target.value)}
                          placeholder="或手填模型 ID，如 deepseek-v4.1-flash / qwen-plus"
                          className={`${INPUT_CLS} h-8 text-xs`}
                        />
                        <input
                          type="text"
                          value={personalExecutorBaseUrl}
                          onChange={(e) => setPersonalExecutorBaseUrl(e.target.value)}
                          placeholder="独立 Base URL（留空继承主配置）"
                          className={`${INPUT_CLS} h-8 text-xs`}
                        />
                        <input
                          type="password"
                          value={personalExecutorApiKey}
                          onChange={(e) => setPersonalExecutorApiKey(e.target.value)}
                          placeholder="独立 API Key（留空继承主配置）"
                          className={`${INPUT_CLS} h-8 text-xs`}
                        />
                      </div>
                    </div>
                  )}
                </div>

                <div className="pt-1">
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={testingScope === 'personal:main'}
                    onClick={() => void handleTestConnection('personal', 'main')}
                    icon={testingScope !== 'personal:main' ? <Sparkles className="h-3.5 w-3.5" /> : undefined}
                  >
                    测试个人配置连通性
                  </Button>
                </div>
              </div>
            )}
          </div>

          {personalNotice && (
            <Alert tone={personalNotice.tone}>{personalNotice.text}</Alert>
          )}

          <Button type="submit" loading={savingPersonal}>
            保存个人设置
          </Button>
        </form>
      </Card>

      {testResult && (
        <Alert tone={testResult.ok ? 'success' : 'error'}>{testResult.text}</Alert>
      )}

      {/* 仅管理员可见：全局 AI 服务配置（默认折叠） */}
      {isAdmin && (
        <Card>
          <button
            type="button"
            onClick={() => setShowAdminAiPanel((v) => !v)}
            className="flex w-full items-center justify-between gap-2 text-left"
          >
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-amber-50">
                <Shield className="h-4 w-4 text-amber-600" />
              </span>
              <div className="min-w-0">
                <div className="text-sm font-bold text-slate-900">
                  管理员专享 · 全局 AI 服务配置
                </div>
                <p className="truncate text-xs text-slate-500">
                  配置全站模型与共享权限（仅管理员可读写）
                </p>
              </div>
            </div>
            <span className="inline-flex shrink-0 items-center gap-2">
              <Badge tone={sysApiKey ? 'success' : 'neutral'}>
                {sysApiKey ? '已配置' : '展开配置'}
              </Badge>
              {showAdminAiPanel ? (
                <ChevronDown className="h-4 w-4 text-slate-500" />
              ) : (
                <ChevronRight className="h-4 w-4 text-slate-500" />
              )}
            </span>
          </button>

          {showAdminAiPanel && (
            <form onSubmit={handleSaveSystemAi} className="mt-4 space-y-4 border-t border-slate-100 pt-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className={LABEL_CLS}>全局 Base URL</label>
                  <input
                    type="text"
                    value={sysBaseUrl}
                    onChange={(e) => setSysBaseUrl(e.target.value)}
                    className={INPUT_CLS}
                  />
                </div>
                <div>
                  <label className={LABEL_CLS}>全局默认模型</label>
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={sysModel}
                      onChange={(e) => setSysModel(e.target.value)}
                      list="system-ai-models"
                      className={`${INPUT_CLS} min-w-0 flex-1`}
                    />
                    <Button
                      variant="secondary"
                      size="md"
                      loading={fetchingModels}
                      onClick={() => void handleFetchModels('system')}
                      icon={!fetchingModels ? <RefreshCw className="h-3.5 w-3.5" /> : undefined}
                      className="shrink-0"
                    >
                      拉取模型
                    </Button>
                  </div>
                  <datalist id="system-ai-models">
                    {availableModels.map((m) => (
                      <option key={m} value={m} />
                    ))}
                  </datalist>
                </div>
              </div>

              <div>
                <label className={LABEL_CLS}>全局 API Key</label>
                <input
                  type="password"
                  value={sysApiKey}
                  onChange={(e) => setSysApiKey(e.target.value)}
                  placeholder="输入 sk-... 密钥"
                  className={INPUT_CLS}
                />
              </div>

              <div className="rounded-lg border border-indigo-200/80 bg-indigo-50/40 p-3 space-y-3">
                <label className="flex items-center gap-2 text-xs font-semibold text-indigo-900 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={sysEnableDual}
                    onChange={(e) => setSysEnableDual(e.target.checked)}
                  />
                  启用全站导题「决策者 + 执行者」双模型架构（强模型规划/终审 + 实惠模型批量抽取）
                </label>
                {sysEnableDual && (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="space-y-2 rounded-lg border border-indigo-100 bg-white p-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-bold text-indigo-800">
                          决策者模型（规划与疑难终审）
                        </span>
                        <div className="flex items-center gap-1">
                          <Button
                            variant="ghost"
                            size="sm"
                            loading={fetchingModelsKey === 'system:planner'}
                            onClick={() => void handleFetchModels('system', 'planner')}
                          >
                            拉取
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            loading={testingScope === 'system:planner'}
                            onClick={() => void handleTestConnection('system', 'planner')}
                          >
                            测试
                          </Button>
                        </div>
                      </div>
                      <select
                        value={
                          getModelsForRole('system', 'planner').includes(sysPlannerModel)
                            ? sysPlannerModel
                            : ''
                        }
                        onChange={(e) => {
                          if (e.target.value) setSysPlannerModel(e.target.value);
                        }}
                        className={`${INPUT_CLS} h-8 text-xs`}
                      >
                        <option value="">下拉快选上游模型（留空继承主模型）</option>
                        {getModelsForRole('system', 'planner').map((m) => (
                          <option key={m} value={m}>
                            {m}
                          </option>
                        ))}
                      </select>
                      <input
                        type="text"
                        value={sysPlannerModel}
                        onChange={(e) => setSysPlannerModel(e.target.value)}
                        placeholder="或手填模型 ID，如 kimi-k3.1-pro / deepseek-v4-pro"
                        className={`${INPUT_CLS} h-8 text-xs`}
                      />
                      <input
                        type="text"
                        value={sysPlannerBaseUrl}
                        onChange={(e) => setSysPlannerBaseUrl(e.target.value)}
                        placeholder="独立 Base URL（留空继承全局主配置）"
                        className={`${INPUT_CLS} h-8 text-xs`}
                      />
                      <input
                        type="password"
                        value={sysPlannerApiKey}
                        onChange={(e) => setSysPlannerApiKey(e.target.value)}
                        placeholder="独立 API Key（留空继承全局主配置）"
                        className={`${INPUT_CLS} h-8 text-xs`}
                      />
                    </div>
                    <div className="space-y-2 rounded-lg border border-emerald-100 bg-white p-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-bold text-emerald-800">
                          执行者模型（实惠快模型批量抽取）
                        </span>
                        <div className="flex items-center gap-1">
                          <Button
                            variant="ghost"
                            size="sm"
                            loading={fetchingModelsKey === 'system:executor'}
                            onClick={() => void handleFetchModels('system', 'executor')}
                          >
                            拉取
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            loading={testingScope === 'system:executor'}
                            onClick={() => void handleTestConnection('system', 'executor')}
                          >
                            测试
                          </Button>
                        </div>
                      </div>
                      <select
                        value={
                          getModelsForRole('system', 'executor').includes(sysExecutorModel)
                            ? sysExecutorModel
                            : ''
                        }
                        onChange={(e) => {
                          if (e.target.value) setSysExecutorModel(e.target.value);
                        }}
                        className={`${INPUT_CLS} h-8 text-xs`}
                      >
                        <option value="">下拉快选上游模型（留空继承主模型）</option>
                        {getModelsForRole('system', 'executor').map((m) => (
                          <option key={m} value={m}>
                            {m}
                          </option>
                        ))}
                      </select>
                      <input
                        type="text"
                        value={sysExecutorModel}
                        onChange={(e) => setSysExecutorModel(e.target.value)}
                        placeholder="或手填模型 ID，如 deepseek-v4.1-flash / qwen-turbo"
                        className={`${INPUT_CLS} h-8 text-xs`}
                      />
                      <input
                        type="text"
                        value={sysExecutorBaseUrl}
                        onChange={(e) => setSysExecutorBaseUrl(e.target.value)}
                        placeholder="独立 Base URL（留空继承全局主配置）"
                        className={`${INPUT_CLS} h-8 text-xs`}
                      />
                      <input
                        type="password"
                        value={sysExecutorApiKey}
                        onChange={(e) => setSysExecutorApiKey(e.target.value)}
                        placeholder="独立 API Key（留空继承全局主配置）"
                        className={`${INPUT_CLS} h-8 text-xs`}
                      />
                    </div>
                  </div>
                )}
              </div>

              <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
                <input
                  type="checkbox"
                  checked={allowMemberUseSystemKey}
                  onChange={(e) => setAllowMemberUseSystemKey(e.target.checked)}
                />
                允许普通成员在未填个人 Key 时使用系统内置 AI 能力（不暴露上游地址与真实模型名）
              </label>

              {sysNotice && <Alert tone={sysNotice.tone}>{sysNotice.text}</Alert>}

              <div className="flex flex-wrap gap-2">
                <Button type="submit" loading={savingSys}>
                  保存全局 AI 配置
                </Button>
                <Button
                  variant="secondary"
                  loading={testingScope === 'system:main'}
                  onClick={() => void handleTestConnection('system', 'main')}
                  icon={testingScope !== 'system:main' ? <Sparkles className="h-3.5 w-3.5" /> : undefined}
                >
                  测试全局接口连通性
                </Button>
              </div>
            </form>
          )}
        </Card>
      )}

      {/* 绑定或更换安全邮箱（默认折叠） */}
      <Card>
        <button
          type="button"
          onClick={() => setShowEmailPanel((v) => !v)}
          className="flex w-full items-center justify-between gap-2 text-left"
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand-50">
              <Mail className="h-4 w-4 text-brand-600" />
            </span>
            <div className="min-w-0">
              <div className="text-sm font-bold text-slate-900">安全邮箱绑定</div>
              <p className="truncate text-xs text-slate-500">
                {user?.email
                  ? `已绑定：${user.email}`
                  : '未绑定（用于找回密码与成绩通知）'}
              </p>
            </div>
          </div>
          <span className="inline-flex shrink-0 items-center gap-2">
            <Badge tone={user?.email ? 'success' : 'warning'}>
              {user?.email ? '已绑定' : '未绑定'}
            </Badge>
            {showEmailPanel ? (
              <ChevronDown className="h-4 w-4 text-slate-500" />
            ) : (
              <ChevronRight className="h-4 w-4 text-slate-500" />
            )}
          </span>
        </button>
        {showEmailPanel && (
          <form onSubmit={handleBindEmail} className="mt-4 space-y-4 border-t border-slate-100 pt-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className={LABEL_CLS}>邮箱地址</label>
                <div className="flex gap-2">
                  <input
                    type="email"
                    required
                    value={bindEmailInput}
                    onChange={(e) => setBindEmailInput(e.target.value)}
                    placeholder="name@example.com"
                    className={`${INPUT_CLS} min-w-0 flex-1`}
                  />
                  <Button
                    type="button"
                    variant="secondary"
                    size="md"
                    loading={sendingBindCode}
                    disabled={!emailEnabledOnServer || bindCooldown > 0}
                    onClick={() => void handleSendBindCode()}
                    className="shrink-0"
                  >
                    {bindCooldown > 0 ? `${bindCooldown}s` : '获取验证码'}
                  </Button>
                </div>
              </div>
              <div>
                <label className={LABEL_CLS}>邮箱验证码</label>
                <input
                  type="text"
                  required
                  value={bindEmailCode}
                  onChange={(e) => setBindEmailCode(e.target.value)}
                  placeholder="输入 6 位数字验证码"
                  className={INPUT_CLS}
                />
              </div>
            </div>
            {!emailEnabledOnServer && (
              <Alert tone="error">管理员尚未启用邮件发信服务，暂不支持在线发送绑定验证码。</Alert>
            )}
            {bindEmailNotice && <Alert tone={bindEmailNotice.tone}>{bindEmailNotice.text}</Alert>}
            <Button
              type="submit"
              variant="secondary"
              loading={savingBindEmail}
              disabled={!emailEnabledOnServer}
            >
              {user?.email ? '更换并验证新邮箱' : '验证并绑定邮箱'}
            </Button>
          </form>
        )}
      </Card>

      {/* 账户密码安全（默认折叠） */}
      <Card>
        <button
          type="button"
          onClick={() => setShowPasswordPanel((v) => !v)}
          className="flex w-full items-center justify-between gap-2 text-left"
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-100">
              <Lock className="h-4 w-4 text-slate-600" />
            </span>
            <div className="min-w-0">
              <div className="text-sm font-bold text-slate-900">账户安全 · 修改登录密码</div>
              <p className="truncate text-xs text-slate-500">定期更换高强度密码保障题库与记录安全</p>
            </div>
          </div>
          <span className="inline-flex shrink-0 items-center gap-2">
            <Badge tone="neutral">点击修改</Badge>
            {showPasswordPanel ? (
              <ChevronDown className="h-4 w-4 text-slate-500" />
            ) : (
              <ChevronRight className="h-4 w-4 text-slate-500" />
            )}
          </span>
        </button>
        {showPasswordPanel && (
          <form onSubmit={handleChangePassword} className="mt-4 space-y-4 border-t border-slate-100 pt-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className={LABEL_CLS}>原密码</label>
                <input
                  type="password"
                  required
                  value={oldPassword}
                  onChange={(e) => setOldPassword(e.target.value)}
                  className={INPUT_CLS}
                />
              </div>
              <div>
                <label className={LABEL_CLS}>新密码（至少 6 位）</label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className={INPUT_CLS}
                />
              </div>
            </div>
            {pwdNotice && <Alert tone={pwdNotice.tone}>{pwdNotice.text}</Alert>}
            <Button type="submit" variant="secondary" loading={savingPwd}>
              更新密码
            </Button>
          </form>
        )}
      </Card>

      {nativePackInfo && (
        <Card>
          <CardHeader
            icon={<Smartphone className="h-4 w-4 text-brand-600" />}
            title="Android 离线资源包外壳"
            subtitle="当前正运行在本地离线资源包容器内：页面与交互逻辑支持后台静默热更新，无需重装 APK 避免触发风控"
          />
          <div className="space-y-3 text-xs text-slate-600">
            <div className="grid gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 sm:grid-cols-2">
              <div>
                原生外壳内核：<span className="font-bold text-slate-900">v{nativePackInfo.appVersionName || '2.6.0'} ({nativePackInfo.appVersionCode ?? 26})</span>
              </div>
              <div>
                激活资源包：<span className="font-bold text-brand-700">
                  {nativePackInfo.packVersionCode && nativePackInfo.packVersionCode > 0
                    ? `#${nativePackInfo.packVersionCode} (v${nativePackInfo.packVersionName || ''})`
                    : 'APK 内置初始离线包'}
                </span>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="primary"
                loading={checkingNativePack}
                icon={<RefreshCw className="h-3.5 w-3.5" />}
                onClick={() => {
                  const bridge = getPrismQNativeBridge();
                  if (!bridge?.checkResourcePackNow) return;
                  setCheckingNativePack(true);
                  bridge.checkResourcePackNow();
                  window.setTimeout(() => {
                    try {
                      const updated = bridge.getPackInfo?.();
                      if (updated) setNativePackInfo(JSON.parse(updated));
                    } catch {
                      // ignore
                    } finally {
                      setCheckingNativePack(false);
                    }
                  }, 1500);
                }}
              >
                检查并热更资源包
              </Button>
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  const bridge = getPrismQNativeBridge();
                  const token = getAuthToken();
                  if (token) {
                    bridge?.syncAuthToken?.(token);
                  }
                  bridge?.switchToNativeMode?.();
                }}
              >
                切换至备用原生内核
              </Button>
            </div>
          </div>
        </Card>
      )}

      <div className="md:hidden">
        <button
          type="button"
          onClick={logout}
          className="flex h-12 w-full items-center justify-center rounded-[18px] bg-[#FFECEB] text-sm font-semibold text-[#FF3B30] transition active:opacity-80 dark:bg-[#3A1210] dark:text-[#FF453A]"
        >
          退出当前账号
        </button>
      </div>
    </div>
  );
};
