import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ShieldAlert,
  ShieldCheck,
  Users,
  Clock,
  BookOpen,
  ClipboardCheck,
  History,
  UserPlus,
  KeyRound,
  Trash2,
  ArrowRightLeft,
  Globe,
  Lock,
  ExternalLink,
  RefreshCw,
  BarChart3,
  Power,
  Ban,
  CheckCircle2,
  Cpu,
  Upload,
  Smartphone,
  Sparkles,
  Check,
  Mail,
  Send,
  Activity,
  Eye,
  Gauge,
  Zap,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { useAuth } from '../lib/auth';
import { BankAnswerAuditModal } from '../components/BankAnswerAuditModal';
import {
  AI_CALL_FEATURE_LABELS,
  QUESTION_TYPE_LABELS,
  type AdminAiCallLogItem,
  type AdminAiCallLogsSummary,
  type AdminAiJobCategory,
  type AdminAiJobDetail,
  type AdminAiJobItem,
  type AdminAiJobsSummary,
  type AdminAiOpsResponse,
  type AdminAiOpsSnapshot,
  type AdminAuditLogItem,
  type AdminBankItem,
  type AdminExamGenerationLogItem,
  type AdminExamGenerationLogsResponse,
  type AdminExamItem,
  type AdminOverview,
  type AdminSecurityEventsResponse,
  type AdminUsageResponse,
  type AdminUserItem,
  type AiCallFeature,
  type AppUpdateReleaseInfo,
  type AppUpdateSyncResult,
  type EmbeddingConfigPublic,
  type EmbeddingIndexStatus,
  type ExamQuickPresetConfig,
  type MailConfigView,
  type MailProvider,
  type ResourcePackInfo,
  type SystemPolicy,
} from '../../shared/types.js';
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
  StatCard,
  Tabs,
  type TabItem,
} from '../components/ui';

type AdminTab = 'overview' | 'users' | 'usage' | 'banks' | 'exams' | 'audit' | 'ai_ops';

function formatDuration(totalSeconds: number): string {
  const sec = Math.max(0, Math.round(totalSeconds || 0));
  if (sec === 0) return '0 分钟';
  if (sec < 60) return `${sec} 秒`;
  const totalMinutes = Math.floor(sec / 60);
  if (totalMinutes < 60) return `${totalMinutes} 分钟`;
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return mins > 0 ? `${hours} 小时 ${mins} 分` : `${hours} 小时`;
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '从未活跃';
  try {
    return new Date(iso).toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

function formatFullDateTime(iso: string | null | undefined): string {
  if (!iso) return '未知';
  try {
    return new Date(iso).toLocaleString('zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

function renderFriendlyEmail(email: string | null | undefined): React.ReactNode {
  const val = String(email || '').trim();
  if (!val || val.endsWith('@noemail.invalid')) {
    return <span className="text-slate-400">未绑定邮箱（无邮箱注册）</span>;
  }
  if (val.endsWith('@wechat.invalid')) {
    return <span className="text-slate-400">微信登录（未绑定邮箱）</span>;
  }
  return val;
}

const AUDIT_ACTION_LABELS: Record<string, string> = {
  create_user: '新建账号',
  update_user: '修改用户',
  reset_password: '重置密码',
  delete_user: '删除用户',
  update_bank: '修改题库',
  delete_bank: '删除题库',
  audit_bank_answers: 'AI校答案',
  apply_ai_answer_audit: '采纳AI纠错',
  update_exam: '管理考场',
  delete_exam: '删除考场',
  delete_ai_job: '清理AI任务',
  update_policy: '变更注册策略',
};

const USAGE_RANGE_OPTIONS: Array<{ key: '1' | '7' | '30' | '90' | 'all'; label: string }> = [
  { key: '1', label: '今日' },
  { key: '7', label: '近 7 天' },
  { key: '30', label: '近 30 天' },
  { key: '90', label: '近 90 天' },
  { key: 'all', label: '历史全部' },
];

export const AdminPage: React.FC = () => {
  const { user: currentUser } = useAuth();
  const navigate = useNavigate();

  const [activeTab, setActiveTab] = useState<AdminTab>('overview');
  const [banner, setBannerState] = useState<{
    id: number;
    tone: 'success' | 'error' | 'info';
    message: string;
  } | null>(null);
  const setBanner = (next: { tone: 'success' | 'error' | 'info'; message: string } | null) => {
    setBannerState(next ? { ...next, id: Date.now() + Math.random() } : null);
  };

  // 总览数据
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(false);

  // Android 安装包自托管分发
  const [appUpdateInfo, setAppUpdateInfo] = useState<{
    latest: AppUpdateReleaseInfo | null;
    connectedClients: number;
    lastCheckedAt: string | null;
  } | null>(null);
  const [apkFile, setApkFile] = useState<File | null>(null);
  const [apkVersion, setApkVersion] = useState('');
  const [apkVersionCode, setApkVersionCode] = useState('');
  const [apkNotes, setApkNotes] = useState('');
  const [apkForceUpdate, setApkForceUpdate] = useState(false);
  const [uploadingApk, setUploadingApk] = useState(false);
  const [scanningApk, setScanningApk] = useState(false);

  // Android 资源包热更新（免重装防风控）
  const [resPackLatest, setResPackLatest] = useState<ResourcePackInfo | null>(null);
  const [resPackPresets, setResPackPresets] = useState<ExamQuickPresetConfig[]>([]);
  const [resBannerEnabled, setResBannerEnabled] = useState(true);
  const [resBannerTitle, setResBannerTitle] = useState('全服在线考试大厅已开放');
  const [resBannerMsg, setResBannerMsg] = useState('前往「考试」页面点击预设按钮即可一键开启全服考试！');
  const [resBannerTone, setResBannerTone] = useState<'brand' | 'info' | 'warning'>('brand');
  const [resReleaseNotes, setResReleaseNotes] = useState('同步最新全服考试预设与公告横幅');
  const [resSilentUpdate, setResSilentUpdate] = useState(true);
  const [resZipFile, setResZipFile] = useState<File | null>(null);
  const [publishingResPack, setPublishingResPack] = useState(false);
  const [publishingWebPack, setPublishingWebPack] = useState(false);
  const [uploadingResZip, setUploadingResZip] = useState(false);

  // 邮件发信配置状态
  const [mailConfig, setMailConfig] = useState<MailConfigView | null>(null);
  const [mailProvider, setMailProvider] = useState<MailProvider>('disabled');
  const [mailFromName, setMailFromName] = useState('棱题 · PrismQ');
  const [mailFromEmail, setMailFromEmail] = useState('');
  const [mailSmtpHost, setMailSmtpHost] = useState('');
  const [mailSmtpPort, setMailSmtpPort] = useState('465');
  const [mailSmtpSecure, setMailSmtpSecure] = useState(true);
  const [mailSmtpUser, setMailSmtpUser] = useState('');
  const [mailSmtpPass, setMailSmtpPass] = useState('');
  const [mailResendKey, setMailResendKey] = useState('');
  const [mailTestTo, setMailTestTo] = useState('');
  const [savingMail, setSavingMail] = useState(false);
  const [testingMail, setTestingMail] = useState(false);
  const [mailNotice, setMailNotice] = useState('');
  const [mailError, setMailError] = useState('');

  // 管理端全局 AI 校题弹窗目标题库
  const [auditBankTarget, setAuditBankTarget] = useState<AdminBankItem | null>(null);

  // 用户管理数据
  const [users, setUsers] = useState<AdminUserItem[]>([]);
  const [loadingUsers, setLoadingUsers] = useState(false);
  const [userSearch, setUserSearch] = useState('');
  const [userRoleFilter, setUserRoleFilter] = useState<'' | 'admin' | 'member'>('');
  const [userStatusFilter, setUserStatusFilter] = useState<'' | 'active' | 'disabled'>('');
  const [userSort, setUserSort] = useState<'usage_desc' | 'last_active' | 'created_desc' | 'questions_desc'>(
    'usage_desc'
  );

  // 新建用户 & 重置密码弹窗
  const [showCreateUser, setShowCreateUser] = useState(false);
  const [newUserForm, setNewUserForm] = useState({
    username: '',
    email: '',
    nickname: '',
    password: '',
    role: 'member' as 'admin' | 'member',
  });
  const [creatingUser, setCreatingUser] = useState(false);
  const [resetPwdTarget, setResetPwdTarget] = useState<AdminUserItem | null>(null);
  const [newPasswordInput, setNewPasswordInput] = useState('');
  const [resettingPwd, setResettingPwd] = useState(false);

  // 使用时长查询数据
  const [usageDays, setUsageDays] = useState<'1' | '7' | '30' | '90' | 'all'>('7');
  const [usageSearch, setUsageSearch] = useState('');
  const [usageData, setUsageData] = useState<AdminUsageResponse | null>(null);
  const [loadingUsage, setLoadingUsage] = useState(false);
  const [detailUserTarget, setDetailUserTarget] = useState<{
    userId: string;
    label: string;
  } | null>(null);
  const [detailUserUsage, setDetailUserUsage] = useState<AdminUsageResponse | null>(null);
  const [loadingUserDetail, setLoadingUserDetail] = useState(false);

  // 全站题库数据
  const [banks, setBanks] = useState<AdminBankItem[]>([]);
  const [loadingBanks, setLoadingBanks] = useState(false);
  const [bankSearch, setBankSearch] = useState('');
  const [bankVisFilter, setBankVisFilter] = useState<'' | 'public' | 'private'>('');
  const [transferBankTarget, setTransferBankTarget] = useState<AdminBankItem | null>(null);
  const [transferOwnerId, setTransferOwnerId] = useState('');
  const [transferringBank, setTransferringBank] = useState(false);

  // 全站考场与 AI 任务
  const [exams, setExams] = useState<AdminExamItem[]>([]);
  const [examGenLogs, setExamGenLogs] = useState<AdminExamGenerationLogItem[]>([]);
  const [examGenLogDetail, setExamGenLogDetail] = useState<AdminExamGenerationLogItem | null>(null);
  const [pruningLogs, setPruningLogs] = useState(false);
  const [aiJobs, setAiJobs] = useState<AdminAiJobItem[]>([]);
  const [aiJobsSummary, setAiJobsSummary] = useState<AdminAiJobsSummary | null>(null);
  const [aiJobCategoryFilter, setAiJobCategoryFilter] = useState<'all' | AdminAiJobCategory>('all');
  const [aiJobStatusFilter, setAiJobStatusFilter] = useState<string>('all');
  const [aiJobDetailTarget, setAiJobDetailTarget] = useState<{
    category: AdminAiJobCategory;
    id: string;
  } | null>(null);
  const [aiJobDetail, setAiJobDetail] = useState<AdminAiJobDetail | null>(null);
  const [loadingAiJobDetail, setLoadingAiJobDetail] = useState(false);
  const [aiJobDetailTab, setAiJobDetailTab] = useState<'changes' | 'telemetry' | 'meta'>('changes');
  const [aiAuditFilter, setAiAuditFilter] = useState<
    'all' | 'applied' | 'incorrect' | 'suspect' | 'correct'
  >('all');
  const [aiCallLogs, setAiCallLogs] = useState<AdminAiCallLogItem[]>([]);
  const [aiCallLogsSummary, setAiCallLogsSummary] = useState<AdminAiCallLogsSummary | null>(null);
  const [loadingAiCallLogs, setLoadingAiCallLogs] = useState(false);
  const [aiCallFeatureFilter, setAiCallFeatureFilter] = useState<'all' | AiCallFeature>('all');
  const [aiCallStatusFilter, setAiCallStatusFilter] = useState<'all' | 'ok' | 'error'>('all');
  const [aiCallDaysFilter, setAiCallDaysFilter] = useState<'1' | '7' | '30' | 'all'>('30');
  const [aiCallUserFilter, setAiCallUserFilter] = useState<string>('');
  const [aiCallSearch, setAiCallSearch] = useState('');
  const [loadingOps, setLoadingOps] = useState(false);

  // 审计日志 & 安全防护事件
  const [auditLogs, setAuditLogs] = useState<AdminAuditLogItem[]>([]);
  const [loadingAudit, setLoadingAudit] = useState(false);
  const [securityEventsData, setSecurityEventsData] = useState<AdminSecurityEventsResponse | null>(
    null
  );
  const [loadingSecurityEvents, setLoadingSecurityEvents] = useState(false);

  // AI 运维（使用系统公共 AI API）
  const [aiOpsSnapshot, setAiOpsSnapshot] = useState<AdminAiOpsSnapshot | null>(null);
  const [loadingAiOpsSnapshot, setLoadingAiOpsSnapshot] = useState(false);
  const [aiOpsPrompt, setAiOpsPrompt] = useState('');
  const [runningAiOps, setRunningAiOps] = useState(false);
  const [aiOpsHistory, setAiOpsHistory] = useState<AdminAiOpsResponse[]>([]);

  // BGE-M3 语义向量模型与索引管理
  const [embConfig, setEmbConfig] = useState<EmbeddingConfigPublic | null>(null);
  const [embStatus, setEmbStatus] = useState<EmbeddingIndexStatus | null>(null);
  const [embEnabled, setEmbEnabled] = useState(false);
  const [embBaseUrl, setEmbBaseUrl] = useState('http://127.0.0.1:8788/v1');
  const [embModel, setEmbModel] = useState('bge-m3');
  const [embApiKey, setEmbApiKey] = useState('');
  const [savingEmb, setSavingEmb] = useState(false);
  const [testingEmb, setTestingEmb] = useState(false);
  const [rebuildingEmb, setRebuildingEmb] = useState(false);

  const loadAppUpdateInfo = async () => {
    try {
      const [res, packRes] = await Promise.all([
        apiFetch<{
          latest: AppUpdateReleaseInfo | null;
          connectedClients: number;
          lastCheckedAt: string | null;
        }>('/api/app-update/admin/config'),
        apiFetch<{
          latest: ResourcePackInfo | null;
          defaultPresets: ExamQuickPresetConfig[];
        }>('/api/app-update/admin/resource-pack').catch(() => null),
      ]);
      setAppUpdateInfo({
        latest: res.latest,
        connectedClients: res.connectedClients,
        lastCheckedAt: res.lastCheckedAt,
      });
      if (packRes) {
        setResPackLatest(packRes.latest);
        const activePresets = packRes.latest?.configPreview?.examPresets;
        setResPackPresets(
          activePresets && activePresets.length > 0 ? activePresets : packRes.defaultPresets
        );
        const nb = packRes.latest?.configPreview?.noticeBanner;
        if (nb) {
          setResBannerEnabled(nb.enabled);
          setResBannerTitle(nb.title);
          setResBannerMsg(nb.message);
          setResBannerTone(nb.tone);
        }
        if (packRes.latest?.releaseNotes) {
          setResReleaseNotes(packRes.latest.releaseNotes);
        }
        if (packRes.latest) {
          setResSilentUpdate(packRes.latest.silentUpdate);
        }
      }
    } catch {
      // ignore optional widget errors
    }
  };

  const loadMailConfig = async () => {
    try {
      const res = await apiFetch<{ config: MailConfigView }>('/api/admin/mail-config');
      const c = res.config;
      setMailConfig(c);
      setMailProvider(c.provider);
      setMailFromName(c.fromName || '棱题 · PrismQ');
      setMailFromEmail(c.fromEmail || '');
      setMailSmtpHost(c.smtpHost || '');
      setMailSmtpPort(String(c.smtpPort || 465));
      setMailSmtpSecure(c.smtpSecure);
      setMailSmtpUser(c.smtpUser || '');
      setMailSmtpPass('');
      setMailResendKey('');
    } catch {
      // ignore optional widget errors
    }
  };

  const loadEmbeddingInfo = async () => {
    try {
      const [cfgRes, idxRes] = await Promise.all([
        apiFetch<{ config: EmbeddingConfigPublic }>('/api/admin/embedding-config'),
        apiFetch<{ status: EmbeddingIndexStatus }>('/api/admin/embedding-index/status'),
      ]);
      setEmbConfig(cfgRes.config);
      setEmbEnabled(cfgRes.config.enabled);
      setEmbBaseUrl(cfgRes.config.baseUrl || 'http://127.0.0.1:8788/v1');
      setEmbModel(cfgRes.config.model || 'bge-m3');
      setEmbApiKey('');
      setEmbStatus(idxRes.status);
    } catch {
      // ignore optional widget errors
    }
  };

  const handleSaveEmbeddingConfig = async () => {
    setSavingEmb(true);
    try {
      const res = await apiFetch<{ config: EmbeddingConfigPublic }>('/api/admin/embedding-config', {
        method: 'PUT',
        json: {
          enabled: embEnabled,
          baseUrl: embBaseUrl.trim(),
          model: embModel.trim() || 'bge-m3',
          ...(embApiKey.trim() ? { apiKey: embApiKey.trim() } : {}),
        },
      });
      setEmbConfig(res.config);
      setEmbApiKey('');
      setBanner({
        tone: 'success',
        message: `已保存语义向量模型配置（${res.config.model} · ${res.config.enabled ? '已启用' : '已停用'}）`,
      });
      await loadEmbeddingInfo();
    } catch (err) {
      setBanner({
        tone: 'error',
        message: err instanceof Error ? err.message : '保存语义向量配置失败',
      });
    } finally {
      setSavingEmb(false);
    }
  };

  const handleTestEmbedding = async () => {
    setTestingEmb(true);
    try {
      const res = await apiFetch<{ ok: boolean; model: string; dim: number; latencyMs: number }>(
        '/api/admin/embedding-config/test',
        {
          method: 'POST',
          json: {
            baseUrl: embBaseUrl.trim(),
            model: embModel.trim() || 'bge-m3',
            ...(embApiKey.trim() ? { apiKey: embApiKey.trim() } : {}),
          },
        }
      );
      setBanner({
        tone: 'success',
        message: `BGE-M3 连通性测试成功：模型 ${res.model} · 向量维度 ${res.dim} · 耗时 ${res.latencyMs}ms`,
      });
    } catch (err) {
      setBanner({
        tone: 'error',
        message: err instanceof Error ? err.message : 'Embedding 接口连通性测试失败',
      });
    } finally {
      setTestingEmb(false);
    }
  };

  const handleRebuildEmbeddings = async (force = false) => {
    setRebuildingEmb(true);
    try {
      const res = await apiFetch<{ started: boolean; alreadyRunning: boolean; status: EmbeddingIndexStatus }>(
        '/api/admin/embedding-index/rebuild',
        {
          method: 'POST',
          json: { force },
        }
      );
      setEmbStatus(res.status);
      setBanner({
        tone: 'success',
        message: res.alreadyRunning
          ? '后台向量索引任务正在运行中，请稍候刷新查看进度'
          : '已启动全站题目语义向量索引后台构建任务，完成后将自动激活语义搜题、相似题推荐、薄弱聚类与 AI RAG 增强。',
      });
    } catch (err) {
      setBanner({
        tone: 'error',
        message: err instanceof Error ? err.message : '启动全站向量索引构建失败',
      });
    } finally {
      setRebuildingEmb(false);
    }
  };

  const loadOverview = async () => {
    setLoadingOverview(true);
    try {
      const [res] = await Promise.all([
        apiFetch<AdminOverview>('/api/admin/overview'),
        loadAppUpdateInfo(),
        loadMailConfig(),
        loadEmbeddingInfo(),
      ]);
      setOverview(res);
    } catch (err) {
      setBanner({
        tone: 'error',
        message: err instanceof Error ? err.message : '加载系统概览失败',
      });
    } finally {
      setLoadingOverview(false);
    }
  };

  const handleUploadApk = async () => {
    if (!apkFile) {
      setBanner({ tone: 'error', message: '请先选择要上传的 .apk 安装包文件' });
      return;
    }
    setUploadingApk(true);
    try {
      const form = new FormData();
      form.append('file', apkFile);
      if (apkVersion.trim()) form.append('versionName', apkVersion.trim());
      if (apkVersionCode.trim()) form.append('versionCode', apkVersionCode.trim());
      if (apkNotes.trim()) form.append('releaseNotes', apkNotes.trim());
      form.append('forceUpdate', apkForceUpdate ? 'true' : 'false');

      const res = await apiFetch<AppUpdateSyncResult>('/api/app-update/admin/upload', {
        method: 'POST',
        body: form,
      });
      await loadAppUpdateInfo();
      setApkFile(null);
      setBanner({
        tone: 'success',
        message: `已上传并发布 v${res.latest?.versionName || ''}（${
          res.latest?.forceUpdate ? '强制更新' : '客户端可选更新'
        }），已向 ${res.pushedClients} 个在线 Android 端推送更新提示。`,
      });
    } catch (err) {
      setBanner({
        tone: 'error',
        message: err instanceof Error ? err.message : '上传 APK 安装包失败',
      });
    } finally {
      setUploadingApk(false);
    }
  };

  const handleScanLocalApk = async () => {
    setScanningApk(true);
    try {
      const res = await apiFetch<AppUpdateSyncResult>('/api/app-update/admin/sync', {
        method: 'POST',
      });
      await loadAppUpdateInfo();
      if (!res.latest) {
        setBanner({
          tone: 'info',
          message: '服务器 updates 目录暂未检测到 .apk 安装包，可先在下方上传或放到服务器目录中。',
        });
      } else {
        setBanner({
          tone: 'success',
          message: `已扫描服务器目录并发布 v${res.latest.versionName}，已向 ${res.pushedClients} 个在线 Android 端推送更新。`,
        });
      }
    } catch (err) {
      setBanner({
        tone: 'error',
        message: err instanceof Error ? err.message : '扫描服务器安装包失败',
      });
    } finally {
      setScanningApk(false);
    }
  };

  const handlePublishResourcePack = async () => {
    setPublishingResPack(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        latest: ResourcePackInfo;
        pushedClients: number;
      }>('/api/app-update/admin/resource-pack/publish-config', {
        method: 'POST',
        json: {
          releaseNotes: resReleaseNotes.trim() || '在线更新资源包配置与考试预设',
          silentUpdate: resSilentUpdate,
          minAppVersionCode: 24,
          config: {
            noticeBanner: {
              id: `notice_${Date.now()}`,
              enabled: resBannerEnabled,
              title: resBannerTitle.trim() || '系统公告',
              message: resBannerMsg.trim(),
              tone: resBannerTone,
              dismissible: true,
            },
            examPresets: resPackPresets.length > 0 ? resPackPresets : undefined,
          },
        },
      });
      await loadAppUpdateInfo();
      setBanner({
        tone: 'success',
        message: `资源包 #${res.latest.versionCode} (v${res.latest.versionName}) 已打包并热推送到 ${res.pushedClients} 个在线 Android 客户端（免重装 APK）。`,
      });
    } catch (err) {
      setBanner({
        tone: 'error',
        message: err instanceof Error ? err.message : '打包推送资源包失败',
      });
    } finally {
      setPublishingResPack(false);
    }
  };

  const handlePublishWebBundlePack = async () => {
    setPublishingWebPack(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        latest: ResourcePackInfo;
        pushedClients: number;
      }>('/api/app-update/admin/resource-pack/publish-web-bundle', {
        method: 'POST',
        json: {
          releaseNotes:
            resReleaseNotes.trim() || '同步最新前端页面、刷题与考试逻辑（免重装热更新）',
          silentUpdate: resSilentUpdate,
          minAppVersionCode: 26,
          config: {
            noticeBanner: {
              id: `notice_${Date.now()}`,
              enabled: resBannerEnabled,
              title: resBannerTitle.trim() || '系统公告',
              message: resBannerMsg.trim(),
              tone: resBannerTone,
              dismissible: true,
            },
            examPresets: resPackPresets.length > 0 ? resPackPresets : undefined,
          },
        },
      });
      await loadAppUpdateInfo();
      setBanner({
        tone: 'success',
        message: `全量页面离线包 #${res.latest.versionCode}（含 ${res.latest.webFileCount ?? 0} 个页面资源，${(res.latest.fileSize / 1024).toFixed(1)} KB）已打包并热推至 ${res.pushedClients} 个客户端！`,
      });
    } catch (err) {
      setBanner({
        tone: 'error',
        message: err instanceof Error ? err.message : '打包前端离线资源包失败',
      });
    } finally {
      setPublishingWebPack(false);
    }
  };

  const handleUploadResourceZip = async () => {
    if (!resZipFile) {
      setBanner({ tone: 'error', message: '请先选择要上传的 .zip 资源热更新包' });
      return;
    }
    setUploadingResZip(true);
    try {
      const form = new FormData();
      form.append('file', resZipFile);
      if (resReleaseNotes.trim()) form.append('releaseNotes', resReleaseNotes.trim());
      form.append('silentUpdate', resSilentUpdate ? 'true' : 'false');
      form.append('minAppVersionCode', '24');

      const res = await apiFetch<{
        ok: boolean;
        latest: ResourcePackInfo;
        pushedClients: number;
      }>('/api/app-update/admin/resource-pack/upload', {
        method: 'POST',
        body: form,
      });
      await loadAppUpdateInfo();
      setResZipFile(null);
      setBanner({
        tone: 'success',
        message: `已上传资源包 #${res.latest.versionCode}（${res.latest.fileName}），并热推送给 ${res.pushedClients} 个在线客户端。`,
      });
    } catch (err) {
      setBanner({
        tone: 'error',
        message: err instanceof Error ? err.message : '上传资源热更新包失败',
      });
    } finally {
      setUploadingResZip(false);
    }
  };

  const openBankAnswerAuditModal = (bank: AdminBankItem) => {
    setAuditBankTarget(bank);
  };

  const loadUsers = async () => {
    setLoadingUsers(true);
    try {
      const qs = new URLSearchParams({ sort: userSort });
      if (userSearch.trim()) qs.set('q', userSearch.trim());
      if (userRoleFilter) qs.set('role', userRoleFilter);
      if (userStatusFilter) qs.set('status', userStatusFilter);
      const res = await apiFetch<{ users: AdminUserItem[] }>(`/api/admin/users?${qs.toString()}`);
      setUsers(res.users);
    } catch (err) {
      setBanner({
        tone: 'error',
        message: err instanceof Error ? err.message : '加载用户列表失败',
      });
    } finally {
      setLoadingUsers(false);
    }
  };

  const loadUsage = async () => {
    setLoadingUsage(true);
    try {
      const qs = new URLSearchParams({ days: usageDays });
      if (usageSearch.trim()) qs.set('q', usageSearch.trim());
      const res = await apiFetch<AdminUsageResponse>(`/api/admin/usage?${qs.toString()}`);
      setUsageData(res);
    } catch (err) {
      setBanner({
        tone: 'error',
        message: err instanceof Error ? err.message : '加载使用时长统计失败',
      });
    } finally {
      setLoadingUsage(false);
    }
  };

  const loadBanks = async () => {
    setLoadingBanks(true);
    try {
      const qs = new URLSearchParams();
      if (bankSearch.trim()) qs.set('q', bankSearch.trim());
      if (bankVisFilter) qs.set('visibility', bankVisFilter);
      const res = await apiFetch<{ banks: AdminBankItem[] }>(`/api/admin/banks?${qs.toString()}`);
      setBanks(res.banks);
    } catch (err) {
      setBanner({
        tone: 'error',
        message: err instanceof Error ? err.message : '加载全站题库失败',
      });
    } finally {
      setLoadingBanks(false);
    }
  };

  const loadAiJobsOnly = async (
    silent = false,
    categoryOverride?: 'all' | AdminAiJobCategory,
    statusOverride?: string
  ) => {
    const cat = categoryOverride ?? aiJobCategoryFilter;
    const st = statusOverride ?? aiJobStatusFilter;
    try {
      const qs = new URLSearchParams();
      qs.set('category', cat);
      qs.set('status', st);
      const jobRes = await apiFetch<{ jobs: AdminAiJobItem[]; summary: AdminAiJobsSummary }>(
        `/api/admin/ai-jobs?${qs.toString()}`
      );
      setAiJobs(jobRes.jobs);
      setAiJobsSummary(jobRes.summary ?? null);
    } catch (err) {
      if (!silent) {
        setBanner({
          tone: 'error',
          message: err instanceof Error ? err.message : '加载 AI 任务列表失败',
        });
      }
    }
  };

  const loadAiJobDetail = async (
    category: AdminAiJobCategory,
    id: string,
    silent = false
  ) => {
    if (!silent) setLoadingAiJobDetail(true);
    try {
      const res = await apiFetch<{ job: AdminAiJobDetail }>(
        `/api/admin/ai-jobs/${category}/${id}`
      );
      setAiJobDetail(res.job);
    } catch (err) {
      if (!silent) {
        setBanner({
          tone: 'error',
          message: err instanceof Error ? err.message : '加载 AI 任务详情失败',
        });
      }
    } finally {
      if (!silent) setLoadingAiJobDetail(false);
    }
  };

  const openAiJobDetailModal = (job: AdminAiJobItem) => {
    setAiJobDetailTarget({ category: job.category, id: job.id });
    setAiJobDetail(null);
    setAiJobDetailTab('changes');
    setAiAuditFilter('all');
    void loadAiJobDetail(job.category, job.id, false);
  };

  const loadAiCallLogs = async (
    silent = false,
    overrides?: {
      feature?: 'all' | AiCallFeature;
      status?: 'all' | 'ok' | 'error';
      days?: '1' | '7' | '30' | 'all';
      userId?: string;
      q?: string;
    }
  ) => {
    if (!silent) setLoadingAiCallLogs(true);
    try {
      const feat = overrides?.feature ?? aiCallFeatureFilter;
      const st = overrides?.status ?? aiCallStatusFilter;
      const days = overrides?.days ?? aiCallDaysFilter;
      const uid = overrides?.userId ?? aiCallUserFilter;
      const kw = overrides?.q ?? aiCallSearch;

      const qs = new URLSearchParams();
      qs.set('feature', feat);
      qs.set('status', st);
      qs.set('days', days);
      qs.set('limit', '100');
      if (uid) qs.set('userId', uid);
      if (kw.trim()) qs.set('q', kw.trim());

      const res = await apiFetch<{
        logs: AdminAiCallLogItem[];
        summary: AdminAiCallLogsSummary;
      }>(`/api/admin/ai-call-logs?${qs.toString()}`);
      setAiCallLogs(res.logs);
      setAiCallLogsSummary(res.summary);
    } catch (err) {
      if (!silent) {
        setBanner({
          tone: 'error',
          message: err instanceof Error ? err.message : '加载全站 AI API 调用日志失败',
        });
      }
    } finally {
      if (!silent) setLoadingAiCallLogs(false);
    }
  };

  const loadOps = async () => {
    setLoadingOps(true);
    try {
      const qs = new URLSearchParams();
      qs.set('category', aiJobCategoryFilter);
      qs.set('status', aiJobStatusFilter);
      const callQs = new URLSearchParams();
      callQs.set('feature', aiCallFeatureFilter);
      callQs.set('status', aiCallStatusFilter);
      callQs.set('days', aiCallDaysFilter);
      callQs.set('limit', '100');
      if (aiCallUserFilter) callQs.set('userId', aiCallUserFilter);
      if (aiCallSearch.trim()) callQs.set('q', aiCallSearch.trim());

      const [examRes, jobRes, callRes, genLogRes] = await Promise.all([
        apiFetch<{ exams: AdminExamItem[] }>('/api/admin/exams'),
        apiFetch<{ jobs: AdminAiJobItem[]; summary: AdminAiJobsSummary }>(
          `/api/admin/ai-jobs?${qs.toString()}`
        ),
        apiFetch<{ logs: AdminAiCallLogItem[]; summary: AdminAiCallLogsSummary }>(
          `/api/admin/ai-call-logs?${callQs.toString()}`
        ).catch(() => null),
        apiFetch<AdminExamGenerationLogsResponse>('/api/admin/exam-generation-logs?limit=30').catch(
          () => null
        ),
      ]);
      setExams(examRes.exams);
      setAiJobs(jobRes.jobs);
      setAiJobsSummary(jobRes.summary ?? null);
      if (callRes) {
        setAiCallLogs(callRes.logs);
        setAiCallLogsSummary(callRes.summary);
      }
      if (genLogRes) {
        setExamGenLogs(genLogRes.logs);
      }
    } catch (err) {
      setBanner({
        tone: 'error',
        message: err instanceof Error ? err.message : '加载考场与 AI 任务失败',
      });
    } finally {
      setLoadingOps(false);
    }
  };

  const loadSecurityEvents = async () => {
    setLoadingSecurityEvents(true);
    try {
      const res = await apiFetch<AdminSecurityEventsResponse>(
        '/api/admin/security-events?limit=80'
      );
      setSecurityEventsData(res);
    } catch (err) {
      setBanner({
        tone: 'error',
        message: err instanceof Error ? err.message : '加载安全拦截日志失败',
      });
    } finally {
      setLoadingSecurityEvents(false);
    }
  };

  const loadAiOpsSnapshot = async () => {
    setLoadingAiOpsSnapshot(true);
    try {
      const res = await apiFetch<{ snapshot: AdminAiOpsSnapshot }>('/api/admin/ai-ops/snapshot');
      setAiOpsSnapshot(res.snapshot);
    } catch (err) {
      setBanner({
        tone: 'error',
        message: err instanceof Error ? err.message : '加载 AI 运维快照失败',
      });
    } finally {
      setLoadingAiOpsSnapshot(false);
    }
  };

  const runAiOps = async (mode: 'inspect' | 'chat', customPrompt?: string) => {
    const promptToSend = (customPrompt ?? aiOpsPrompt).trim();
    if (mode === 'chat' && !promptToSend) {
      setBanner({ tone: 'info', message: '请输入需要咨询的运维问题' });
      return;
    }
    setRunningAiOps(true);
    try {
      const res = await apiFetch<AdminAiOpsResponse>('/api/admin/ai-ops', {
        method: 'POST',
        json: {
          mode,
          prompt: mode === 'chat' ? promptToSend : undefined,
        },
      });
      setAiOpsSnapshot(res.snapshot);
      setAiOpsHistory((prev) => [res, ...prev]);
      if (mode === 'chat' && !customPrompt) {
        setAiOpsPrompt('');
      }
    } catch (err) {
      setBanner({
        tone: 'error',
        message: err instanceof Error ? err.message : 'AI 运维分析调用失败',
      });
    } finally {
      setRunningAiOps(false);
    }
  };

  const loadAuditLogs = async () => {
    setLoadingAudit(true);
    try {
      const res = await apiFetch<{ logs: AdminAuditLogItem[] }>('/api/admin/audit-logs?limit=80');
      setAuditLogs(res.logs);
    } catch (err) {
      setBanner({
        tone: 'error',
        message: err instanceof Error ? err.message : '加载审计日志失败',
      });
    } finally {
      setLoadingAudit(false);
    }
  };

  const handlePruneExpiredLogs = async () => {
    setPruningLogs(true);
    try {
      const res = await apiFetch<{
        retentionDays: number;
        deleted: { total: number };
      }>('/api/admin/logs/prune', { method: 'POST' });
      setBanner({
        tone: 'success',
        message: `已完成过期日志清理（仅清理超过 ${res.retentionDays} 天的调用/安全/组卷等运行日志，系统审计日志永久保留）：共清理 ${res.deleted.total} 条。`,
      });
      void loadSecurityEvents();
      void loadAuditLogs();
    } catch (err) {
      setBanner({
        tone: 'error',
        message: err instanceof Error ? err.message : '清理过期日志失败',
      });
    } finally {
      setPruningLogs(false);
    }
  };

  useEffect(() => {
    void loadOverview();
  }, []);

  useEffect(() => {
    if (activeTab === 'users') void loadUsers();
    else if (activeTab === 'usage') void loadUsage();
    else if (activeTab === 'banks') void loadBanks();
    else if (activeTab === 'exams') void loadOps();
    else if (activeTab === 'audit') {
      void loadAuditLogs();
      void loadSecurityEvents();
    } else if (activeTab === 'ai_ops') {
      void loadAiOpsSnapshot();
    }
  }, [activeTab]);

  useEffect(() => {
    if (activeTab === 'users') void loadUsers();
  }, [userRoleFilter, userStatusFilter, userSort]);

  useEffect(() => {
    if (activeTab === 'usage') void loadUsage();
  }, [usageDays]);

  useEffect(() => {
    if (activeTab === 'banks') void loadBanks();
  }, [bankVisFilter]);

  useEffect(() => {
    if (activeTab === 'exams') {
      void loadAiJobsOnly(false, aiJobCategoryFilter, aiJobStatusFilter);
    }
  }, [aiJobCategoryFilter, aiJobStatusFilter]);

  useEffect(() => {
    if (activeTab === 'exams') {
      void loadAiCallLogs(false);
    }
  }, [aiCallFeatureFilter, aiCallStatusFilter, aiCallDaysFilter, aiCallUserFilter]);

  useEffect(() => {
    const hasActiveListJob = aiJobs.some((j) => j.status === 'running' || j.status === 'queued');
    const hasActiveDetail =
      Boolean(aiJobDetailTarget) &&
      (!aiJobDetail || aiJobDetail.status === 'running' || aiJobDetail.status === 'queued');
    if (activeTab !== 'exams' && !aiJobDetailTarget) return;
    if (!hasActiveListJob && !hasActiveDetail) return;

    const timer = window.setInterval(() => {
      if (activeTab === 'exams') {
        void loadAiJobsOnly(true);
      }
      if (aiJobDetailTarget && (!aiJobDetail || aiJobDetail.status === 'running' || aiJobDetail.status === 'queued')) {
        void loadAiJobDetail(aiJobDetailTarget.category, aiJobDetailTarget.id, true);
      }
    }, 2500);
    return () => window.clearInterval(timer);
  }, [activeTab, aiJobs, aiJobDetailTarget, aiJobDetail, aiJobCategoryFilter, aiJobStatusFilter]);

  const handleToggleRegistration = async () => {
    if (!overview) return;
    const nextVal = !overview.policy.allowRegistration;
    try {
      const res = await apiFetch<{ policy: SystemPolicy }>('/api/admin/policy', {
        method: 'PUT',
        json: { allowRegistration: nextVal },
      });
      setOverview((prev) => (prev ? { ...prev, policy: res.policy } : prev));
      setBanner({
        tone: 'success',
        message: res.policy.allowRegistration
          ? '已开启账号密码公开自助注册，新用户可自行注册普通成员账号（与微信一键登录独立控制）。'
          : '已关闭账号密码自助注册，仅管理员可在后台开户（不影响微信一键登录）。',
      });
    } catch (err) {
      setBanner({
        tone: 'error',
        message: err instanceof Error ? err.message : '变更注册策略失败',
      });
    }
  };

  const handleToggleWechatAutoRegister = async () => {
    if (!overview) return;
    const nextVal = !overview.policy.allowWechatAutoRegister;
    try {
      const res = await apiFetch<{ policy: SystemPolicy }>('/api/admin/policy', {
        method: 'PUT',
        json: { allowWechatAutoRegister: nextVal },
      });
      setOverview((prev) => (prev ? { ...prev, policy: res.policy } : prev));
      setBanner({
        tone: 'success',
        message: res.policy.allowWechatAutoRegister
          ? '已开启微信一键登录自动建号，新微信用户首次点击可自动生成账号。'
          : '已关闭微信自动建号，仅已绑定微信的老用户可一键登录。',
      });
    } catch (err) {
      setBanner({
        tone: 'error',
        message: err instanceof Error ? err.message : '变更微信注册策略失败',
      });
    }
  };

  const handleToggleRequireEmailVerification = async () => {
    if (!overview) return;
    const nextVal = !Boolean(overview.policy.requireEmailVerificationOnRegister);
    try {
      const res = await apiFetch<{ policy: SystemPolicy }>('/api/admin/policy', {
        method: 'PUT',
        json: { requireEmailVerificationOnRegister: nextVal },
      });
      setOverview((prev) => (prev ? { ...prev, policy: res.policy } : prev));
      setBanner({
        tone: 'success',
        message: res.policy.requireEmailVerificationOnRegister
          ? '已开启「注册强制验证邮箱」：新用户需先收取 6 位邮箱验证码才能完成注册（需确保下方发信服务已启用）。'
          : '已关闭注册强制验证邮箱，新用户可直接填写邮箱完成注册。',
      });
    } catch (err) {
      setBanner({
        tone: 'error',
        message: err instanceof Error ? err.message : '变更邮箱验证策略失败',
      });
    }
  };

  const handleToggleExamResultEmailNotifications = async () => {
    if (!overview) return;
    const nextVal = !Boolean(overview.policy.enableExamResultEmailNotifications);
    try {
      const res = await apiFetch<{ policy: SystemPolicy }>('/api/admin/policy', {
        method: 'PUT',
        json: { enableExamResultEmailNotifications: nextVal },
      });
      setOverview((prev) => (prev ? { ...prev, policy: res.policy } : prev));
      setBanner({
        tone: 'success',
        message: res.policy.enableExamResultEmailNotifications
          ? '已允许发送「考试成绩通知邮件」（仍需用户在个人设置中主动勾选才会发送）。'
          : '已关闭考试成绩邮件通知（默认推荐；找回密码/绑定邮箱等必要验证码不受影响）。',
      });
    } catch (err) {
      setBanner({
        tone: 'error',
        message: err instanceof Error ? err.message : '变更成绩通知策略失败',
      });
    }
  };

  const handleSaveMailConfig = async () => {
    setSavingMail(true);
    setMailError('');
    setMailNotice('');
    try {
      const res = await apiFetch<{ config: MailConfigView }>('/api/admin/mail-config', {
        method: 'PUT',
        json: {
          provider: mailProvider,
          fromName: mailFromName.trim(),
          fromEmail: mailFromEmail.trim(),
          smtpHost: mailSmtpHost.trim(),
          smtpPort: Number(mailSmtpPort) || 465,
          smtpSecure: mailSmtpSecure,
          smtpUser: mailSmtpUser.trim(),
          ...(mailSmtpPass.trim() ? { smtpPass: mailSmtpPass.trim() } : {}),
          ...(mailResendKey.trim() ? { resendApiKey: mailResendKey.trim() } : {}),
        },
      });
      setMailConfig(res.config);
      setMailSmtpPass('');
      setMailResendKey('');
      setMailNotice(
        res.config.enabled
          ? `已保存并启用 ${res.config.provider === 'resend' ? 'Resend API' : 'SMTP'} 发信服务，建议在右侧发送测试邮件验证连通性。`
          : '已保存邮件配置（当前发信服务处于未启用/停用状态）。'
      );
    } catch (err) {
      setMailError(err instanceof Error ? err.message : '保存邮件配置失败');
    } finally {
      setSavingMail(false);
    }
  };

  const handleTestMail = async () => {
    const to = mailTestTo.trim();
    if (!to || !to.includes('@')) {
      setMailError('请先填写测试收件邮箱地址');
      return;
    }
    setTestingMail(true);
    setMailError('');
    setMailNotice('');
    try {
      const res = await apiFetch<{ ok: boolean; latencyMs: number }>('/api/admin/mail-config/test', {
        method: 'POST',
        json: { to },
      });
      setMailNotice(`测试邮件已成功发出至 ${to}（耗时 ${res.latencyMs}ms），请检查收件箱/垃圾箱。`);
    } catch (err) {
      setMailError(err instanceof Error ? err.message : '发送测试邮件失败');
    } finally {
      setTestingMail(false);
    }
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingUser(true);
    setBanner(null);
    try {
      await apiFetch('/api/admin/users', {
        method: 'POST',
        json: newUserForm,
      });
      setShowCreateUser(false);
      setNewUserForm({ username: '', email: '', nickname: '', password: '', role: 'member' });
      setBanner({ tone: 'success', message: `已成功创建账号「${newUserForm.username}」。` });
      void loadUsers();
      void loadOverview();
    } catch (err) {
      setBanner({
        tone: 'error',
        message: err instanceof Error ? err.message : '新建账号失败',
      });
    } finally {
      setCreatingUser(false);
    }
  };

  const handleUpdateUser = async (
    target: AdminUserItem,
    patch: { role?: 'admin' | 'member'; isDisabled?: boolean }
  ) => {
    setBanner(null);
    try {
      await apiFetch(`/api/admin/users/${target.id}`, {
        method: 'PUT',
        json: patch,
      });
      setBanner({
        tone: 'success',
        message: `已更新账号「${target.username}」权限或状态。`,
      });
      void loadUsers();
      void loadOverview();
    } catch (err) {
      setBanner({
        tone: 'error',
        message: err instanceof Error ? err.message : '更新账号状态失败',
      });
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetPwdTarget) return;
    setResettingPwd(true);
    try {
      await apiFetch(`/api/admin/users/${resetPwdTarget.id}/reset-password`, {
        method: 'POST',
        json: { newPassword: newPasswordInput },
      });
      setBanner({
        tone: 'success',
        message: `已重置账号「${resetPwdTarget.username}」的登录密码。`,
      });
      setResetPwdTarget(null);
      setNewPasswordInput('');
    } catch (err) {
      setBanner({
        tone: 'error',
        message: err instanceof Error ? err.message : '重置密码失败',
      });
    } finally {
      setResettingPwd(false);
    }
  };

  const handleDeleteUser = async (target: AdminUserItem) => {
    if (
      !window.confirm(
        `确定永久删除账号「${target.username}」吗？其名下私有题库、刷题记录、使用时长及考试记录将被级联移除。`
      )
    ) {
      return;
    }
    try {
      await apiFetch(`/api/admin/users/${target.id}`, { method: 'DELETE' });
      setBanner({ tone: 'success', message: `已删除账号「${target.username}」。` });
      void loadUsers();
      void loadOverview();
    } catch (err) {
      setBanner({
        tone: 'error',
        message: err instanceof Error ? err.message : '删除账号失败',
      });
    }
  };

  const openUserUsageDetail = async (userId: string, label: string) => {
    setDetailUserTarget({ userId, label });
    setLoadingUserDetail(true);
    setDetailUserUsage(null);
    try {
      const res = await apiFetch<AdminUsageResponse>(
        `/api/admin/usage?days=30&userId=${encodeURIComponent(userId)}`
      );
      setDetailUserUsage(res);
    } catch (err) {
      setBanner({
        tone: 'error',
        message: err instanceof Error ? err.message : '加载用户逐日时长明细失败',
      });
      setDetailUserTarget(null);
    } finally {
      setLoadingUserDetail(false);
    }
  };

  const handleUpdateBank = async (
    bank: AdminBankItem,
    patch: { visibility?: 'public' | 'private'; disableShare?: boolean; ownerId?: string }
  ) => {
    try {
      await apiFetch(`/api/admin/banks/${bank.id}`, {
        method: 'PUT',
        json: patch,
      });
      setBanner({ tone: 'success', message: `已更新题库「${bank.title}」。` });
      void loadBanks();
      void loadOverview();
    } catch (err) {
      setBanner({
        tone: 'error',
        message: err instanceof Error ? err.message : '更新题库失败',
      });
    }
  };

  const handleDeleteBank = async (bank: AdminBankItem) => {
    if (!window.confirm(`确定删除题库「${bank.title}」（归属：${bank.ownerUsername}）吗？此操作不可恢复。`)) {
      return;
    }
    try {
      await apiFetch(`/api/admin/banks/${bank.id}`, { method: 'DELETE' });
      setBanner({ tone: 'success', message: `已删除题库「${bank.title}」。` });
      void loadBanks();
      void loadOverview();
    } catch (err) {
      setBanner({
        tone: 'error',
        message: err instanceof Error ? err.message : '删除题库失败',
      });
    }
  };

  const openTransferBankModal = async (bank: AdminBankItem) => {
    setTransferBankTarget(bank);
    setTransferOwnerId(bank.ownerId);
    if (users.length === 0) {
      await loadUsers();
    }
  };

  const handleConfirmTransferBank = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!transferBankTarget || !transferOwnerId) return;
    setTransferringBank(true);
    try {
      await apiFetch(`/api/admin/banks/${transferBankTarget.id}`, {
        method: 'PUT',
        json: { ownerId: transferOwnerId },
      });
      setBanner({
        tone: 'success',
        message: `已转移题库「${transferBankTarget.title}」的归属权。`,
      });
      setTransferBankTarget(null);
      void loadBanks();
    } catch (err) {
      setBanner({
        tone: 'error',
        message: err instanceof Error ? err.message : '转移归属失败',
      });
    } finally {
      setTransferringBank(false);
    }
  };

  const handleToggleExamStatus = async (ex: AdminExamItem) => {
    const nextStatus = ex.status === 'active' ? 'closed' : 'active';
    try {
      await apiFetch(`/api/admin/exams/${ex.id}`, {
        method: 'PUT',
        json: { status: nextStatus },
      });
      setBanner({
        tone: 'success',
        message: `已将考场「${ex.title}」状态切换为${nextStatus === 'active' ? '进行中' : '已关闭'}。`,
      });
      void loadOps();
      void loadOverview();
    } catch (err) {
      setBanner({
        tone: 'error',
        message: err instanceof Error ? err.message : '修改考场状态失败',
      });
    }
  };

  const handleDeleteExam = async (ex: AdminExamItem) => {
    if (!window.confirm(`确定删除考场「${ex.title}」及全部交卷成绩吗？`)) return;
    try {
      await apiFetch(`/api/admin/exams/${ex.id}`, { method: 'DELETE' });
      setBanner({ tone: 'success', message: `已删除考场「${ex.title}」。` });
      void loadOps();
      void loadOverview();
    } catch (err) {
      setBanner({
        tone: 'error',
        message: err instanceof Error ? err.message : '删除考场失败',
      });
    }
  };

  const handleCancelAiJob = async (job: AdminAiJobItem) => {
    if (!window.confirm(`确定立即终止 AI 任务「${job.title || job.sourceFilename || job.id}」吗？`)) {
      return;
    }
    try {
      await apiFetch(`/api/admin/ai-jobs/${job.category}/${job.id}/cancel`, { method: 'POST' });
      setBanner({ tone: 'success', message: '已终止该 AI 任务。' });
      void loadAiJobsOnly(true);
      void loadOverview();
      if (aiJobDetailTarget?.id === job.id) {
        void loadAiJobDetail(job.category, job.id, false);
      }
    } catch (err) {
      setBanner({
        tone: 'error',
        message: err instanceof Error ? err.message : '终止 AI 任务失败',
      });
    }
  };

  const handleDeleteAiJob = async (job: AdminAiJobItem) => {
    try {
      await apiFetch(`/api/admin/ai-jobs/${job.category}/${job.id}`, { method: 'DELETE' });
      setBanner({ tone: 'success', message: '已清理该 AI 任务记录。' });
      if (aiJobDetailTarget?.id === job.id) {
        setAiJobDetailTarget(null);
        setAiJobDetail(null);
      }
      void loadAiJobsOnly(true);
      void loadOverview();
    } catch (err) {
      setBanner({
        tone: 'error',
        message: err instanceof Error ? err.message : '清理 AI 任务失败',
      });
    }
  };

  const tabItems: TabItem<AdminTab>[] = [
    { key: 'overview', label: '总览看板', icon: <ShieldCheck className="h-3.5 w-3.5" /> },
    {
      key: 'users',
      label: '用户管理',
      icon: <Users className="h-3.5 w-3.5" />,
      badge: overview?.users.total,
    },
    { key: 'usage', label: '使用时长查询', icon: <Clock className="h-3.5 w-3.5" /> },
    {
      key: 'banks',
      label: '全站题库管理',
      icon: <BookOpen className="h-3.5 w-3.5" />,
      badge: overview?.content.totalBanks,
    },
    {
      key: 'exams',
      label: '考场与 AI 任务',
      icon: <ClipboardCheck className="h-3.5 w-3.5" />,
      badge: overview?.exams.totalExams,
    },
    { key: 'audit', label: '审计日志', icon: <History className="h-3.5 w-3.5" /> },
    { key: 'ai_ops', label: 'AI 运维', icon: <Sparkles className="h-3.5 w-3.5" /> },
  ];

  const maxOverviewSec = Math.max(
    1,
    ...(overview?.dailyTrend.map((d) => d.activeSeconds) || [1])
  );
  const maxUsageSec = Math.max(
    1,
    ...(usageData?.dailyTrend.map((d) => d.activeSeconds) || [1])
  );

  return (
    <div className="space-y-5">
      <PageHeader
        title="系统管理控制台"
        description="全站最高权限视图：账号与角色治理、全站公私有题库维护、用户使用时长统计与注册策略控制"
        actions={
          <Button
            variant="secondary"
            size="sm"
            icon={<RefreshCw className="h-3.5 w-3.5" />}
            onClick={() => {
              void loadOverview();
              if (activeTab === 'users') void loadUsers();
              if (activeTab === 'usage') void loadUsage();
              if (activeTab === 'banks') void loadBanks();
              if (activeTab === 'exams') void loadOps();
              if (activeTab === 'audit') {
                void loadAuditLogs();
                void loadSecurityEvents();
              }
              if (activeTab === 'ai_ops') void loadAiOpsSnapshot();
            }}
          >
            刷新数据
          </Button>
        }
      />

      {banner && (
        <Alert
          key={banner.id}
          tone={banner.tone}
          floating
          autoDismissMs={banner.tone === 'error' ? 5000 : 3500}
          onDismiss={() => setBannerState((curr) => (curr?.id === banner.id ? null : curr))}
        >
          {banner.message}
        </Alert>
      )}

      <Tabs items={tabItems} activeKey={activeTab} onChange={setActiveTab} className="w-full sm:w-auto" />

      {/* -------------------- TAB 1: 总览看板 -------------------- */}
      {activeTab === 'overview' && (
        <div className="space-y-5">
          {loadingOverview && !overview ? (
            <div className="py-12 text-center text-sm text-slate-500">正在汇总全站运行指标...</div>
          ) : overview ? (
            <>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <StatCard
                  label="注册账号总数"
                  value={overview.users.total}
                  hint={`管理员 ${overview.users.admins} · 禁用 ${overview.users.disabled}`}
                  icon={<Users className="h-4 w-4 text-brand-600" />}
                />
                <StatCard
                  label="活跃用户数"
                  value={`${overview.users.todayActive} / ${overview.users.last7dActive}`}
                  hint="今日活跃 / 近 7 天活跃"
                  icon={<CheckCircle2 className="h-4 w-4 text-emerald-600" />}
                />
                <StatCard
                  label="累计使用时长"
                  value={formatDuration(overview.usage.totalSeconds)}
                  hint={`今日 ${formatDuration(overview.usage.todaySeconds)}`}
                  icon={<Clock className="h-4 w-4 text-brand-600" />}
                />
                <StatCard
                  label="全站题库 / 题目"
                  value={`${overview.content.totalBanks} / ${overview.content.totalQuestions}`}
                  hint={`公开 ${overview.content.publicBanks} · 私有 ${overview.content.privateBanks} · 已AI评 ${overview.content.ratedQuestions}`}
                  icon={<BookOpen className="h-4 w-4 text-indigo-600" />}
                />
              </div>

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
                <Card className="lg:col-span-2">
                  <CardHeader
                    title="近 14 天全站使用时长趋势"
                    subtitle="仅统计用户在前台停留的真实活跃秒数（已过滤切后台与休眠时段）"
                    icon={<BarChart3 className="h-4 w-4" />}
                  />
                  <div className="mt-2 flex h-44 items-end gap-1.5 sm:gap-2">
                    {overview.dailyTrend.map((pt) => {
                      const pct = pt.activeSeconds > 0 ? Math.max(8, Math.round((pt.activeSeconds / maxOverviewSec) * 100)) : 4;
                      return (
                        <div
                          key={pt.date}
                          className="group flex flex-1 flex-col items-center justify-end gap-1.5"
                          title={`${pt.date} · 活跃 ${pt.activeUsers} 人 · 总时长 ${formatDuration(pt.activeSeconds)}（刷题 ${formatDuration(pt.practiceSeconds)} / 考试 ${formatDuration(pt.examSeconds)}）`}
                        >
                          <div className="text-[10px] font-medium text-slate-500 tabular-nums opacity-0 transition group-hover:opacity-100">
                            {pt.activeUsers}人
                          </div>
                          <div className="flex h-28 w-full items-end rounded-md bg-slate-100/80 p-0.5">
                            <div
                              style={{ height: `${pct}%` }}
                              className={`w-full rounded-sm transition-all ${
                                pt.activeSeconds > 0 ? 'bg-brand-600 group-hover:bg-brand-500' : 'bg-slate-200'
                              }`}
                            />
                          </div>
                          <span className="text-[10px] text-slate-500 tabular-nums">
                            {pt.date.slice(5)}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </Card>

                <Card>
                  <CardHeader
                    title="系统控制与运行状态"
                    subtitle="全站级开关与关键服务状态"
                    icon={<ShieldCheck className="h-4 w-4" />}
                  />
                  <div className="space-y-3 text-xs">
                    <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5">
                      <div>
                        <div className="font-bold text-slate-900">允许账号密码自助注册</div>
                        <div className="mt-0.5 text-[11px] text-slate-500">
                          {overview.policy.allowRegistration
                            ? '当前任何人可在登录页自行注册账号（不影响微信一键登录）'
                            : '已关闭账号密码自助注册（不影响微信一键登录）'}
                        </div>
                      </div>
                      <Button
                        size="sm"
                        variant={overview.policy.allowRegistration ? 'success' : 'secondary'}
                        onClick={() => void handleToggleRegistration()}
                      >
                        {overview.policy.allowRegistration ? '已开启' : '已关闭'}
                      </Button>
                    </div>

                    <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5">
                      <div>
                        <div className="font-bold text-slate-900">允许微信一键登录自动建号</div>
                        <div className="mt-0.5 text-[11px] text-slate-500">
                          {overview.policy.allowWechatAutoRegister
                            ? '新微信用户首次一键登录自动创建账号（与密码自助注册独立控制）'
                            : '已关闭微信自动建号，仅已绑定微信的老用户可一键登录'}
                        </div>
                      </div>
                      <Button
                        size="sm"
                        variant={overview.policy.allowWechatAutoRegister ? 'success' : 'secondary'}
                        onClick={() => void handleToggleWechatAutoRegister()}
                      >
                        {overview.policy.allowWechatAutoRegister ? '已开启' : '已关闭'}
                      </Button>
                    </div>

                    <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5">
                      <div>
                        <div className="font-bold text-slate-900">注册时强制验证邮箱验证码</div>
                        <div className="mt-0.5 text-[11px] text-slate-500">
                          {overview.policy.requireEmailVerificationOnRegister
                            ? mailConfig?.enabled
                              ? '新用户注册需先验证 6 位邮箱验证码（发信服务已就绪）'
                              : '策略已开启，但下方邮件发信尚未启用（当前暂不生效）'
                            : '当前关闭，新用户注册无需邮箱验证码（已启用发信后仍可使用忘记密码）'}
                        </div>
                      </div>
                      <Button
                        size="sm"
                        variant={overview.policy.requireEmailVerificationOnRegister ? 'success' : 'secondary'}
                        onClick={() => void handleToggleRequireEmailVerification()}
                      >
                        {overview.policy.requireEmailVerificationOnRegister ? '已开启' : '已关闭'}
                      </Button>
                    </div>

                    <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5">
                      <div>
                        <div className="font-bold text-slate-900">考试成绩单邮件通知（默认关闭）</div>
                        <div className="mt-0.5 text-[11px] text-slate-500">
                          {overview.policy.enableExamResultEmailNotifications
                            ? mailConfig?.enabled
                              ? '已全局放行，仅向个人设置中主动勾选该通知且已绑定邮箱的正式考场考生发送（找回密码等安全验证码不受影响）'
                              : '策略已开启，但下方邮件发信尚未启用（当前暂不生效）'
                            : '默认关闭非必要成绩通知，仅保留找回密码 / 绑定邮箱等必要安全验证码发信'}
                        </div>
                      </div>
                      <Button
                        size="sm"
                        variant={overview.policy.enableExamResultEmailNotifications ? 'success' : 'secondary'}
                        onClick={() => void handleToggleExamResultEmailNotifications()}
                      >
                        {overview.policy.enableExamResultEmailNotifications ? '已开启' : '已关闭'}
                      </Button>
                    </div>

                    <div className="grid grid-cols-2 gap-2 tabular-nums">
                      <div className="rounded-lg border border-slate-200 p-2.5">
                        <div className="text-[11px] text-slate-500">累计作答 / 正确率</div>
                        <div className="mt-1 text-sm font-bold text-slate-900">
                          {overview.learning.totalAnswered} 题 · {overview.learning.accuracyPercent}%
                        </div>
                      </div>
                      <div className="rounded-lg border border-slate-200 p-2.5">
                        <div className="text-[11px] text-slate-500">考场 / 总交卷</div>
                        <div className="mt-1 text-sm font-bold text-slate-900">
                          {overview.exams.totalExams} 场 · {overview.exams.totalSubmissions} 份
                        </div>
                      </div>
                      <div className="rounded-lg border border-slate-200 p-2.5">
                        <div className="text-[11px] text-slate-500">AI 后台转换任务</div>
                        <div className="mt-1 text-sm font-bold text-slate-900">
                          {overview.aiJobs.total} 次 (运行 {overview.aiJobs.running})
                        </div>
                      </div>
                      <div className="rounded-lg border border-slate-200 p-2.5">
                        <div className="text-[11px] text-slate-500">数据库引擎</div>
                        <div className="mt-1 text-sm font-bold uppercase text-brand-700">
                          {overview.dbEngine}
                        </div>
                      </div>
                    </div>

                    <Button
                      variant="secondary"
                      size="sm"
                      className="w-full"
                      icon={<Cpu className="h-3.5 w-3.5" />}
                      onClick={() => navigate('/settings')}
                    >
                      前往配置全站共享 DeepSeek AI 服务
                    </Button>
                  </div>
                </Card>
              </div>

              <Card>
                <CardHeader
                  title="Android 安装包自托管分发与推送"
                  description="安装包直接存放在本服务器并推送更新通知（不依赖 GitHub），客户端弹窗提供「立即更新」与「稍后再说」可选更新。"
                  action={
                    <Button
                      size="sm"
                      variant="secondary"
                      loading={scanningApk}
                      icon={<RefreshCw className="h-3.5 w-3.5" />}
                      onClick={() => void handleScanLocalApk()}
                    >
                      扫描服务器目录并推送
                    </Button>
                  }
                />
                <div className="grid gap-4 lg:grid-cols-2">
                  <div className="space-y-2.5 rounded-lg border border-slate-200 bg-slate-50/70 p-3.5 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="inline-flex items-center gap-1.5 font-semibold text-slate-800">
                        <Smartphone className="h-3.5 w-3.5 text-brand-600" />
                        当前服务器在线分发版本
                      </span>
                      <Badge tone="brand">
                        在线连接 {appUpdateInfo?.connectedClients ?? 0} 台
                      </Badge>
                    </div>
                    {appUpdateInfo?.latest ? (
                      <div className="space-y-1 text-slate-600">
                        <div>
                          版本号：<span className="font-bold text-slate-900">v{appUpdateInfo.latest.versionName}</span>
                          <span className="ml-2 text-slate-500">(versionCode: {appUpdateInfo.latest.versionCode})</span>
                          <Badge tone={appUpdateInfo.latest.forceUpdate ? 'danger' : 'success'} className="ml-2">
                            {appUpdateInfo.latest.forceUpdate ? '强制更新' : '客户端可选'}
                          </Badge>
                        </div>
                        <div>文件名：{appUpdateInfo.latest.fileName}（{(appUpdateInfo.latest.fileSize / 1024 / 1024).toFixed(2)} MB）</div>
                        <div className="truncate font-mono text-[11px] text-slate-500">
                          SHA-256: {appUpdateInfo.latest.sha256}
                        </div>
                        {appUpdateInfo.latest.releaseNotes && (
                          <div className="rounded border border-slate-200 bg-white px-2.5 py-1.5 text-slate-700">
                            {appUpdateInfo.latest.releaseNotes}
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="text-slate-500">
                        服务器尚未发布任何 APK，可在右侧直接上传 `.apk` 或将安装包放入服务器 `./data/updates/` 目录。
                      </div>
                    )}
                  </div>

                  <div className="space-y-2.5 rounded-lg border border-slate-200 p-3.5 text-xs">
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className={LABEL_CLS}>版本号（留空按文件名识别）</label>
                        <input
                          type="text"
                          value={apkVersion}
                          onChange={(e) => setApkVersion(e.target.value)}
                          placeholder="如 2.4.4"
                          className={INPUT_CLS}
                        />
                      </div>
                      <div>
                        <label className={LABEL_CLS}>版本码 versionCode（可选）</label>
                        <input
                          type="number"
                          value={apkVersionCode}
                          onChange={(e) => setApkVersionCode(e.target.value)}
                          placeholder="如 12"
                          className={INPUT_CLS}
                        />
                      </div>
                    </div>

                    <div>
                      <label className={LABEL_CLS}>更新说明（展示在客户端更新弹窗）</label>
                      <input
                        type="text"
                        value={apkNotes}
                        onChange={(e) => setApkNotes(e.target.value)}
                        placeholder="如：支持服务器直接推送更新、一键重置刷题进度、优化性能"
                        className={INPUT_CLS}
                      />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                      <label className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-slate-700">
                        <input
                          type="checkbox"
                          checked={apkForceUpdate}
                          onChange={(e) => setApkForceUpdate(e.target.checked)}
                        />
                        强制更新（不勾选则用户可点「稍后再说」）
                      </label>
                      <input
                        type="file"
                        accept=".apk,application/vnd.android.package-archive"
                        onChange={(e) => setApkFile(e.target.files?.[0] ?? null)}
                        className="max-w-full text-[11px] text-slate-600"
                      />
                    </div>

                    <Button
                      size="sm"
                      variant="primary"
                      className="w-full"
                      loading={uploadingApk}
                      icon={<Upload className="h-3.5 w-3.5" />}
                      onClick={() => void handleUploadApk()}
                    >
                      {apkFile ? `上传「${apkFile.name}」并推送给客户端` : '上传 APK 安装包并推送给客户端'}
                    </Button>
                  </div>
                </div>
              </Card>

              <Card>
                <CardHeader
                  title="Android 资源包热更新（免重装防风控）"
                  subtitle="直接向 Android 客户端下发 .zip 配置与静态资源包，不触发系统安装器（PackageInstaller），彻底避免高频更新 APK 引起的系统/应用商店风控拦截。"
                  icon={<Sparkles className="h-4 w-4 text-brand-600" />}
                  action={
                    <Badge tone={resPackLatest ? 'success' : 'neutral'}>
                      {resPackLatest ? `当前热更包 #${resPackLatest.versionCode}` : '使用内置默认资源'}
                    </Badge>
                  }
                />
                <div className="grid gap-4 lg:grid-cols-2">
                  <div className="space-y-2.5 rounded-lg border border-slate-200 bg-slate-50/70 p-3.5 text-xs">
                    <div className="font-semibold text-slate-800">当前激活资源包快照</div>
                    {resPackLatest ? (
                      <div className="space-y-1 text-slate-600">
                        <div>
                          资源包版本：<span className="font-bold text-slate-900">#{resPackLatest.versionCode} (v{resPackLatest.versionName})</span>
                          <Badge tone={resPackLatest.silentUpdate ? 'brand' : 'warning'} className="ml-2">
                            {resPackLatest.silentUpdate ? '静默无感热更' : '弹窗确认'}
                          </Badge>
                          {resPackLatest.hasWebBundle && (
                            <Badge tone="success" className="ml-1.5">
                              含全量页面资源 · {resPackLatest.webFileCount ?? 0} 文件
                            </Badge>
                          )}
                        </div>
                        <div>
                          压缩包：{resPackLatest.fileName}（{(resPackLatest.fileSize / 1024).toFixed(1)} KB） · 最低 APK versionCode：{resPackLatest.minAppVersionCode}
                        </div>
                        <div className="truncate font-mono text-[11px] text-slate-500">
                          SHA-256: {resPackLatest.sha256}
                        </div>
                        <div className="rounded border border-slate-200 bg-white px-2.5 py-1.5 text-slate-700">
                          {resPackLatest.releaseNotes}
                        </div>
                      </div>
                    ) : (
                      <div className="text-slate-500">
                        尚未发布在线资源包。编辑右侧公告与一键考试预设，即可自动生成标准 .zip 并通过 SSE 实时热推送到客户端。
                      </div>
                    )}

                    <div className="border-t border-slate-200 pt-2.5">
                      <label className={LABEL_CLS}>或上传自定义 .zip 资源压缩包</label>
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          type="file"
                          accept=".zip,application/zip"
                          onChange={(e) => setResZipFile(e.target.files?.[0] ?? null)}
                          className="max-w-full flex-1 text-[11px] text-slate-600"
                        />
                        <Button
                          size="sm"
                          variant="secondary"
                          loading={uploadingResZip}
                          icon={<Upload className="h-3.5 w-3.5" />}
                          onClick={() => void handleUploadResourceZip()}
                        >
                          上传并热推送
                        </Button>
                      </div>
                    </div>
                  </div>

                  <div className="space-y-2.5 rounded-lg border border-slate-200 p-3.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-800">在线打包配置与首页公告热推</span>
                      <label className="inline-flex cursor-pointer items-center gap-1.5 text-slate-700">
                        <input
                          type="checkbox"
                          checked={resBannerEnabled}
                          onChange={(e) => setResBannerEnabled(e.target.checked)}
                        />
                        显示客户端首页公告
                      </label>
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      <div className="col-span-2">
                        <label className={LABEL_CLS}>公告标题</label>
                        <input
                          type="text"
                          value={resBannerTitle}
                          onChange={(e) => setResBannerTitle(e.target.value)}
                          className={INPUT_CLS}
                        />
                      </div>
                      <div>
                        <label className={LABEL_CLS}>样式级别</label>
                        <select
                          value={resBannerTone}
                          onChange={(e) => setResBannerTone(e.target.value as 'brand' | 'info' | 'warning')}
                          className={SELECT_CLS}
                        >
                          <option value="brand">品牌高亮</option>
                          <option value="info">普通通知</option>
                          <option value="warning">重要提醒</option>
                        </select>
                      </div>
                    </div>
                    <div>
                      <label className={LABEL_CLS}>公告内容</label>
                      <input
                        type="text"
                        value={resBannerMsg}
                        onChange={(e) => setResBannerMsg(e.target.value)}
                        className={INPUT_CLS}
                      />
                    </div>
                    <div>
                      <label className={LABEL_CLS}>热更新日志说明</label>
                      <input
                        type="text"
                        value={resReleaseNotes}
                        onChange={(e) => setResReleaseNotes(e.target.value)}
                        className={INPUT_CLS}
                      />
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-slate-700">
                        <input
                          type="checkbox"
                          checked={resSilentUpdate}
                          onChange={(e) => setResSilentUpdate(e.target.checked)}
                        />
                        静默无感热更新（后台自动下载校验切换，无需重装）
                      </label>
                    </div>
                    <div className="grid gap-2 sm:grid-cols-2">
                      <Button
                        size="sm"
                        variant="secondary"
                        className="w-full"
                        loading={publishingResPack}
                        icon={<Sparkles className="h-3.5 w-3.5" />}
                        onClick={() => void handlePublishResourcePack()}
                      >
                        仅推送配置/公告预设
                      </Button>
                      <Button
                        size="sm"
                        variant="primary"
                        className="w-full"
                        loading={publishingWebPack}
                        icon={<Globe className="h-3.5 w-3.5" />}
                        onClick={() => void handlePublishWebBundlePack()}
                      >
                        打包全量页面热更包
                      </Button>
                    </div>
                  </div>
                </div>
              </Card>

              <Card>
                <CardHeader
                  title="系统邮件发信配置（注册验证码 / 忘记密码）"
                  description="支持通用 SMTP（465/587，兼容 QQ/163/阿里云/腾讯云 SES）与 Resend HTTPS API（443 出网，免 25 端口）。"
                  icon={<Mail className="h-4 w-4" />}
                  action={
                    <Badge tone={mailConfig?.enabled ? 'success' : 'neutral'}>
                      {mailConfig?.enabled
                        ? `已启用 (${mailConfig.provider.toUpperCase()})`
                        : '未启用'}
                    </Badge>
                  }
                />
                <div className="space-y-4 text-xs">
                  {mailError && <Alert tone="error">{mailError}</Alert>}
                  {mailNotice && <Alert tone="success">{mailNotice}</Alert>}

                  <div className="grid gap-3 sm:grid-cols-3">
                    <div>
                      <label className={LABEL_CLS}>发信通道</label>
                      <select
                        value={mailProvider}
                        onChange={(e) => setMailProvider(e.target.value as MailProvider)}
                        className={SELECT_CLS}
                      >
                        <option value="disabled">停用发信</option>
                        <option value="smtp">通用 SMTP（推荐）</option>
                        <option value="resend">Resend HTTPS API</option>
                      </select>
                    </div>
                    <div>
                      <label className={LABEL_CLS}>发件人显示名称</label>
                      <input
                        type="text"
                        value={mailFromName}
                        onChange={(e) => setMailFromName(e.target.value)}
                        placeholder="棱题 · PrismQ"
                        className={INPUT_CLS}
                      />
                    </div>
                    <div>
                      <label className={LABEL_CLS}>发件人邮箱</label>
                      <input
                        type="email"
                        value={mailFromEmail}
                        onChange={(e) => setMailFromEmail(e.target.value)}
                        placeholder="noreply@example.com"
                        className={INPUT_CLS}
                      />
                    </div>
                  </div>

                  {mailProvider === 'smtp' && (
                    <div className="grid gap-3 rounded-lg border border-slate-200 bg-slate-50/70 p-3.5 sm:grid-cols-2 lg:grid-cols-4">
                      <div>
                        <label className={LABEL_CLS}>SMTP 主机</label>
                        <input
                          type="text"
                          value={mailSmtpHost}
                          onChange={(e) => setMailSmtpHost(e.target.value)}
                          placeholder="如 kaoshibao-mail / smtp.qq.com"
                          className={INPUT_CLS}
                        />
                      </div>
                      <div>
                        <label className={LABEL_CLS}>端口与加密</label>
                        <div className="flex items-center gap-2">
                          <input
                            type="number"
                            value={mailSmtpPort}
                            onChange={(e) => setMailSmtpPort(e.target.value)}
                            placeholder="465"
                            className={INPUT_CLS}
                          />
                          <label className="inline-flex shrink-0 cursor-pointer items-center gap-1 text-[11px] font-medium text-slate-700">
                            <input
                              type="checkbox"
                              checked={mailSmtpSecure}
                              onChange={(e) => setMailSmtpSecure(e.target.checked)}
                            />
                            SSL
                          </label>
                        </div>
                      </div>
                      <div>
                        <label className={LABEL_CLS}>SMTP 账号（内网免认证可留空）</label>
                        <input
                          type="text"
                          value={mailSmtpUser}
                          onChange={(e) => setMailSmtpUser(e.target.value)}
                          placeholder="外网 SMTP 填发信账号"
                          className={INPUT_CLS}
                        />
                      </div>
                      <div>
                        <label className={LABEL_CLS}>
                          SMTP 密码 / 授权码{mailConfig?.hasSmtpPass ? '（已配置，留空不改）' : ''}
                        </label>
                        <input
                          type="password"
                          value={mailSmtpPass}
                          onChange={(e) => setMailSmtpPass(e.target.value)}
                          placeholder={mailConfig?.smtpPassMasked || '输入 SMTP 授权码'}
                          className={INPUT_CLS}
                        />
                      </div>
                    </div>
                  )}

                  {mailProvider === 'resend' && (
                    <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3.5">
                      <label className={LABEL_CLS}>
                        Resend API Key{mailConfig?.hasResendApiKey ? '（已配置，留空保持原密钥）' : ''}
                      </label>
                      <input
                        type="password"
                        value={mailResendKey}
                        onChange={(e) => setMailResendKey(e.target.value)}
                        placeholder={mailConfig?.resendApiKeyMasked || 're_xxxxxxxxx'}
                        className={INPUT_CLS}
                      />
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <Button
                      size="sm"
                      variant="primary"
                      loading={savingMail}
                      icon={<Check className="h-3.5 w-3.5" />}
                      onClick={() => void handleSaveMailConfig()}
                    >
                      保存邮件配置
                    </Button>

                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="email"
                        value={mailTestTo}
                        onChange={(e) => setMailTestTo(e.target.value)}
                        placeholder="输入测试收件邮箱"
                        className="h-8 w-52 rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-900 outline-none focus:border-brand-500"
                      />
                      <Button
                        size="sm"
                        variant="secondary"
                        loading={testingMail}
                        icon={<Send className="h-3.5 w-3.5" />}
                        onClick={() => void handleTestMail()}
                      >
                        发送测试邮件
                      </Button>
                    </div>
                  </div>
                </div>
              </Card>

              {/* BGE-M3 语义向量与检索配置卡片 */}
              <Card padding="lg">
                <CardHeader
                  title="BGE-M3 语义向量模型与全站索引"
                  subtitle="用于全局语义搜题、相似题「举一反三」、错题薄弱知识点聚类与 AI 讲题 RAG 增强"
                  icon={<Sparkles className="h-4 w-4 text-indigo-600" />}
                  action={
                    <div className="flex items-center gap-2">
                      {embStatus && (
                        <Badge tone={embStatus.running ? 'warning' : embStatus.indexedQuestions > 0 ? 'success' : 'neutral'}>
                          {embStatus.running
                            ? `索引中 ${embStatus.processedInCurrentRun}/${embStatus.totalInCurrentRun || embStatus.totalQuestions}`
                            : `已索引 ${embStatus.indexedQuestions} / ${embStatus.totalQuestions} 题`}
                        </Badge>
                      )}
                      <Button
                        size="sm"
                        variant="ghost"
                        icon={<RefreshCw className="h-3.5 w-3.5" />}
                        onClick={() => void loadEmbeddingInfo()}
                      >
                        刷新
                      </Button>
                    </div>
                  }
                />

                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-xs">
                    <label className="inline-flex cursor-pointer items-center gap-2 font-semibold text-slate-800">
                      <input
                        type="checkbox"
                        checked={embEnabled}
                        onChange={(e) => setEmbEnabled(e.target.checked)}
                      />
                      启用语义向量检索与 AI RAG 增强
                    </label>
                    <span className="text-slate-500">
                      状态：{embConfig?.enabled ? '已启用' : '未启用'}
                      {embStatus?.lastIndexedAt
                        ? ` · 最近索引 ${new Date(embStatus.lastIndexedAt).toLocaleString()}`
                        : ''}
                    </span>
                  </div>

                  {embStatus?.lastError && (
                    <Alert tone="error">最近索引构建异常：{embStatus.lastError}</Alert>
                  )}

                  <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                    <div>
                      <label className={LABEL_CLS}>Embedding Base URL</label>
                      <input
                        type="text"
                        value={embBaseUrl}
                        onChange={(e) => setEmbBaseUrl(e.target.value)}
                        placeholder="http://127.0.0.1:8788/v1"
                        className={INPUT_CLS}
                      />
                    </div>
                    <div>
                      <label className={LABEL_CLS}>模型名称</label>
                      <input
                        type="text"
                        value={embModel}
                        onChange={(e) => setEmbModel(e.target.value)}
                        placeholder="bge-m3"
                        className={INPUT_CLS}
                      />
                    </div>
                    <div>
                      <label className={LABEL_CLS}>
                        API Key{embConfig?.hasApiKey ? `（已配：${embConfig.apiKeyMasked}，留空保持）` : ''}
                      </label>
                      <input
                        type="password"
                        value={embApiKey}
                        onChange={(e) => setEmbApiKey(e.target.value)}
                        placeholder={embConfig?.apiKeyMasked || '输入接口 API Key'}
                        className={INPUT_CLS}
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        size="sm"
                        variant="primary"
                        loading={savingEmb}
                        icon={<Check className="h-3.5 w-3.5" />}
                        onClick={() => void handleSaveEmbeddingConfig()}
                      >
                        保存向量配置
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        loading={testingEmb}
                        icon={<Zap className="h-3.5 w-3.5" />}
                        onClick={() => void handleTestEmbedding()}
                      >
                        测试 BGE-M3 连通性
                      </Button>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        size="sm"
                        variant="ai"
                        loading={rebuildingEmb || Boolean(embStatus?.running)}
                        icon={<Sparkles className="h-3.5 w-3.5" />}
                        onClick={() => void handleRebuildEmbeddings(false)}
                      >
                        增量构建全站向量索引
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        loading={rebuildingEmb || Boolean(embStatus?.running)}
                        onClick={() => void handleRebuildEmbeddings(true)}
                      >
                        全量强制重建
                      </Button>
                    </div>
                  </div>
                </div>
              </Card>
            </>
          ) : null}
        </div>
      )}

      {/* -------------------- TAB 2: 用户管理 -------------------- */}
      {activeTab === 'users' && (
        <div className="space-y-4">
          <Card padding="sm" className="flex flex-wrap items-center justify-between gap-2.5">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void loadUsers();
              }}
              className="flex flex-wrap items-center gap-2"
            >
              <input
                type="text"
                value={userSearch}
                onChange={(e) => setUserSearch(e.target.value)}
                placeholder="搜用户名 / 昵称 / 邮箱..."
                className={`${INPUT_CLS} h-8 w-48 text-xs`}
              />
              <select
                value={userRoleFilter}
                onChange={(e) => setUserRoleFilter(e.target.value as '' | 'admin' | 'member')}
                className={`${SELECT_CLS} h-8 text-xs`}
              >
                <option value="">全部角色</option>
                <option value="admin">系统管理员</option>
                <option value="member">普通成员</option>
              </select>
              <select
                value={userStatusFilter}
                onChange={(e) => setUserStatusFilter(e.target.value as '' | 'active' | 'disabled')}
                className={`${SELECT_CLS} h-8 text-xs`}
              >
                <option value="">全部状态</option>
                <option value="active">正常启用</option>
                <option value="disabled">已禁用</option>
              </select>
              <select
                value={userSort}
                onChange={(e) =>
                  setUserSort(
                    e.target.value as 'usage_desc' | 'last_active' | 'created_desc' | 'questions_desc'
                  )
                }
                className={`${SELECT_CLS} h-8 text-xs`}
              >
                <option value="usage_desc">按使用总时长</option>
                <option value="last_active">按最近活跃时间</option>
                <option value="questions_desc">按累计作答量</option>
                <option value="created_desc">按注册时间</option>
              </select>
              <Button type="submit" size="sm" variant="secondary">
                查询
              </Button>
            </form>

            <Button
              size="sm"
              icon={<UserPlus className="h-3.5 w-3.5" />}
              onClick={() => setShowCreateUser(true)}
            >
              新建用户
            </Button>
          </Card>

          {loadingUsers ? (
            <div className="py-12 text-center text-sm text-slate-500">加载用户列表...</div>
          ) : users.length === 0 ? (
            <EmptyState icon={<Users className="h-8 w-8" />} title="暂无匹配用户" />
          ) : (
            <div className="space-y-2.5">
              {users.map((u) => {
                const isSelf = u.id === currentUser?.id;
                return (
                  <Card key={u.id} padding="sm" className="sm:p-4">
                    <div className="flex flex-col justify-between gap-3 lg:flex-row lg:items-center">
                      <div className="space-y-1.5 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-bold text-slate-900">
                            {u.nickname || u.username}
                          </span>
                          <span className="font-mono text-xs text-slate-500">@{u.username}</span>
                          <Badge tone={u.role === 'admin' ? 'brand' : 'neutral'}>
                            {u.role === 'admin' ? '管理员' : '成员'}
                          </Badge>
                          {u.isDisabled ? (
                            <Badge tone="danger">已禁用</Badge>
                          ) : (
                            <Badge tone="success">正常</Badge>
                          )}
                          {isSelf && <Badge tone="ai">当前登录</Badge>}
                        </div>
                        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600 tabular-nums">
                          <span>邮箱：{renderFriendlyEmail(u.email)}</span>
                          <span>注册时间：{formatFullDateTime(u.createdAt)}</span>
                          <span>
                            题库/题目：{u.bankCount} 库 / {u.questionCount} 题
                          </span>
                          <span>
                            刷题/交卷：{u.answeredCount} 题 / {u.submissionCount} 份
                          </span>
                          <span className="font-semibold text-brand-700">
                            总时长 {formatDuration(u.totalActiveSeconds)}（今日{' '}
                            {formatDuration(u.todayActiveSeconds)} · 近7天{' '}
                            {formatDuration(u.last7dActiveSeconds)}）
                          </span>
                          <span>最近活跃：{formatDateTime(u.lastActiveAt)}</span>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        <Button
                          size="sm"
                          variant="secondary"
                          icon={<Clock className="h-3.5 w-3.5" />}
                          onClick={() =>
                            void openUserUsageDetail(u.id, `${u.nickname || u.username} (@${u.username})`)
                          }
                        >
                          时长明细
                        </Button>
                        {!isSelf && (
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() =>
                              void handleUpdateUser(u, {
                                role: u.role === 'admin' ? 'member' : 'admin',
                              })
                            }
                          >
                            {u.role === 'admin' ? '降为成员' : '设为管理员'}
                          </Button>
                        )}
                        {!isSelf && (
                          <Button
                            size="sm"
                            variant={u.isDisabled ? 'success' : 'secondary'}
                            icon={
                              u.isDisabled ? (
                                <Power className="h-3.5 w-3.5" />
                              ) : (
                                <Ban className="h-3.5 w-3.5" />
                              )
                            }
                            onClick={() =>
                              void handleUpdateUser(u, { isDisabled: !u.isDisabled })
                            }
                          >
                            {u.isDisabled ? '启用' : '禁用'}
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="secondary"
                          icon={<KeyRound className="h-3.5 w-3.5" />}
                          onClick={() => {
                            setResetPwdTarget(u);
                            setNewPasswordInput('');
                          }}
                        >
                          改密
                        </Button>
                        {!isSelf && (
                          <Button
                            size="sm"
                            variant="danger"
                            icon={<Trash2 className="h-3.5 w-3.5" />}
                            onClick={() => void handleDeleteUser(u)}
                          >
                            删除
                          </Button>
                        )}
                      </div>
                    </div>
                  </Card>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* -------------------- TAB 3: 使用时长查询 -------------------- */}
      {activeTab === 'usage' && (
        <div className="space-y-4">
          <Card padding="sm" className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {USAGE_RANGE_OPTIONS.map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => setUsageDays(opt.key)}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                    usageDays === opt.key
                      ? 'border-brand-600 bg-brand-600 text-white shadow-sm'
                      : 'border-[#E6E9EF] bg-white text-slate-700 hover:border-brand-300'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void loadUsage();
              }}
              className="flex items-center gap-2"
            >
              <input
                type="text"
                value={usageSearch}
                onChange={(e) => setUsageSearch(e.target.value)}
                placeholder="筛选用户..."
                className={`${INPUT_CLS} h-8 w-44 text-xs`}
              />
              <Button type="submit" size="sm" variant="secondary">
                查询
              </Button>
            </form>
          </Card>

          {loadingUsage && !usageData ? (
            <div className="py-12 text-center text-sm text-slate-500">正在统计使用时长...</div>
          ) : usageData ? (
            <>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <StatCard
                  label="周期总使用时长"
                  value={formatDuration(usageData.summary.totalSeconds)}
                  hint={usageData.startDate ? `${usageData.startDate} 至今` : '全历史统计'}
                  icon={<Clock className="h-4 w-4 text-brand-600" />}
                />
                <StatCard
                  label="专项刷题时长"
                  value={formatDuration(usageData.summary.practiceSeconds)}
                  hint="沉浸刷题与背题页面停留"
                  icon={<BookOpen className="h-4 w-4 text-emerald-600" />}
                />
                <StatCard
                  label="在线考试时长"
                  value={formatDuration(usageData.summary.examSeconds)}
                  hint="考场作答活跃时长"
                  icon={<ClipboardCheck className="h-4 w-4 text-indigo-600" />}
                />
                <StatCard
                  label="活跃人数 / 人均时长"
                  value={`${usageData.summary.activeUsers} 人`}
                  hint={`人均 ${formatDuration(usageData.summary.avgSecondsPerActiveUser)}`}
                  icon={<Users className="h-4 w-4 text-brand-600" />}
                />
              </div>

              {usageData.dailyTrend.length > 0 && (
                <Card>
                  <CardHeader
                    title="每日使用时长分布"
                    subtitle="悬停柱条可查看当日总时长、刷题与考试时长分解"
                    icon={<BarChart3 className="h-4 w-4" />}
                  />
                  <div className="flex h-36 items-end gap-1.5 overflow-x-auto pb-1">
                    {usageData.dailyTrend.map((pt) => {
                      const pct =
                        pt.activeSeconds > 0
                          ? Math.max(8, Math.round((pt.activeSeconds / maxUsageSec) * 100))
                          : 4;
                      return (
                        <div
                          key={pt.date}
                          className="group flex min-w-[20px] flex-1 flex-col items-center justify-end gap-1"
                          title={`${pt.date}：总计 ${formatDuration(pt.activeSeconds)}（刷题 ${formatDuration(pt.practiceSeconds)} / 考试 ${formatDuration(pt.examSeconds)}），活跃 ${pt.activeUsers} 人`}
                        >
                          <div className="flex h-24 w-full items-end rounded bg-slate-100/80 p-0.5">
                            <div
                              style={{ height: `${pct}%` }}
                              className={`w-full rounded-sm transition ${
                                pt.activeSeconds > 0 ? 'bg-brand-600' : 'bg-slate-200'
                              }`}
                            />
                          </div>
                          <span className="text-[10px] text-slate-500 tabular-nums">
                            {pt.date.slice(5)}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </Card>
              )}

              <Card>
                <CardHeader
                  title="用户使用时长排行榜"
                  subtitle={`共 ${usageData.userRanking.length} 位用户，按周期内真实前台停留时长排序`}
                  icon={<Clock className="h-4 w-4" />}
                />
                {usageData.userRanking.length === 0 ? (
                  <EmptyState icon={<Users className="h-8 w-8" />} title="暂无用户数据" />
                ) : (
                  <div className="divide-y divide-slate-100">
                    {usageData.userRanking.map((row, idx) => {
                      const maxRankSec = Math.max(1, usageData.userRanking[0]?.activeSeconds || 1);
                      const barPct =
                        row.activeSeconds > 0
                          ? Math.max(4, Math.round((row.activeSeconds / maxRankSec) * 100))
                          : 0;
                      return (
                        <div
                          key={row.userId}
                          className="flex flex-col justify-between gap-2.5 py-3 sm:flex-row sm:items-center"
                        >
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="inline-flex h-5 w-5 items-center justify-center rounded bg-slate-100 text-[11px] font-bold text-slate-600 tabular-nums">
                                {idx + 1}
                              </span>
                              <span className="text-sm font-bold text-slate-900">
                                {row.nickname || row.username}
                              </span>
                              <span className="font-mono text-xs text-slate-500">
                                @{row.username}
                              </span>
                              {row.role === 'admin' && <Badge tone="brand">管理员</Badge>}
                              {row.isDisabled && <Badge tone="danger">已禁用</Badge>}
                            </div>
                            <div className="h-1.5 w-full max-w-md overflow-hidden rounded-full bg-slate-100">
                              <div
                                style={{ width: `${barPct}%` }}
                                className="h-full rounded-full bg-brand-600"
                              />
                            </div>
                            <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-[11px] text-slate-500 tabular-nums">
                              <span>活跃 {row.activeDays} 天</span>
                              <span>刷题 {formatDuration(row.practiceSeconds)}</span>
                              <span>考试 {formatDuration(row.examSeconds)}</span>
                              <span>最近活跃：{formatDateTime(row.lastActiveAt)}</span>
                              {row.lastPath && <span>末次页面：{row.lastPath}</span>}
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <span className="text-sm font-bold text-brand-700 tabular-nums">
                              {formatDuration(row.activeSeconds)}
                            </span>
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() =>
                                void openUserUsageDetail(
                                  row.userId,
                                  `${row.nickname || row.username} (@${row.username})`
                                )
                              }
                            >
                              每日明细
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </Card>
            </>
          ) : null}
        </div>
      )}

      {/* -------------------- TAB 4: 全站题库管理 -------------------- */}
      {activeTab === 'banks' && (
        <div className="space-y-4">
          <Card padding="sm" className="flex flex-wrap items-center justify-between gap-2.5">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void loadBanks();
              }}
              className="flex flex-wrap items-center gap-2"
            >
              <input
                type="text"
                value={bankSearch}
                onChange={(e) => setBankSearch(e.target.value)}
                placeholder="搜题库名 / 分类 / 归属人..."
                className={`${INPUT_CLS} h-8 w-52 text-xs`}
              />
              <select
                value={bankVisFilter}
                onChange={(e) => setBankVisFilter(e.target.value as '' | 'public' | 'private')}
                className={`${SELECT_CLS} h-8 text-xs`}
              >
                <option value="">全部可见性（含他人私有）</option>
                <option value="public">公开共享</option>
                <option value="private">个人私有</option>
              </select>
              <Button type="submit" size="sm" variant="secondary">
                查询
              </Button>
            </form>
            <span className="text-xs text-slate-500 tabular-nums">共 {banks.length} 个题库</span>
          </Card>

          {loadingBanks ? (
            <div className="py-12 text-center text-sm text-slate-500">加载全站题库...</div>
          ) : banks.length === 0 ? (
            <EmptyState icon={<BookOpen className="h-8 w-8" />} title="暂无匹配题库" />
          ) : (
            <div className="space-y-2.5">
              {banks.map((b) => (
                <Card key={b.id} padding="sm" className="sm:p-4">
                  <div className="flex flex-col justify-between gap-3 lg:flex-row lg:items-center">
                    <div className="min-w-0 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link
                          to={`/banks/${b.id}`}
                          className="text-sm font-bold text-slate-900 hover:text-brand-600"
                        >
                          {b.title}
                        </Link>
                        <Badge tone="brand">{b.category}</Badge>
                        <Badge tone={b.visibility === 'public' ? 'success' : 'neutral'}>
                          {b.visibility === 'public' ? (
                            <>
                              <Globe className="h-3 w-3" /> 公开
                            </>
                          ) : (
                            <>
                              <Lock className="h-3 w-3" /> 私有
                            </>
                          )}
                        </Badge>
                        {(b.shareEnabled || b.sharedUserCount > 0) && (
                          <Badge tone="ai">
                            私密分享{b.sharedUserCount > 0 ? ` (${b.sharedUserCount}人)` : ''}
                          </Badge>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600 tabular-nums">
                        <span>
                          归属：{b.ownerNickname || b.ownerUsername} (@{b.ownerUsername})
                        </span>
                        <span>
                          {b.questionCount} 题（已评 {b.ratedCount} 题 · {b.chapterCount} 章）
                        </span>
                        <span>克隆 {b.cloneCount} 次</span>
                        <span>更新：{formatDateTime(b.updatedAt)}</span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <Button
                        size="sm"
                        variant="secondary"
                        icon={<Sparkles className="h-3.5 w-3.5 text-indigo-600" />}
                        onClick={() => openBankAnswerAuditModal(b)}
                      >
                        AI 答案校验
                      </Button>
                      <Link to={`/banks/${b.id}`}>
                        <Button size="sm" variant="secondary" icon={<ExternalLink className="h-3.5 w-3.5" />}>
                          管理内容
                        </Button>
                      </Link>
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() =>
                          void handleUpdateBank(b, {
                            visibility: b.visibility === 'public' ? 'private' : 'public',
                          })
                        }
                      >
                        {b.visibility === 'public' ? '转为私有' : '设为公开'}
                      </Button>
                      {b.shareEnabled && (
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => void handleUpdateBank(b, { disableShare: true })}
                        >
                          停用分享码
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="secondary"
                        icon={<ArrowRightLeft className="h-3.5 w-3.5" />}
                        onClick={() => void openTransferBankModal(b)}
                      >
                        转移归属
                      </Button>
                      <Button
                        size="sm"
                        variant="danger"
                        icon={<Trash2 className="h-3.5 w-3.5" />}
                        onClick={() => void handleDeleteBank(b)}
                      >
                        删除
                      </Button>
                    </div>
                  </div>
                </Card>
              ))}
            </div>
          )}
        </div>
      )}

      {/* -------------------- TAB 5: 考场与 AI 任务 -------------------- */}
      {activeTab === 'exams' && (
        <div className="space-y-5">
          <Card>
            <CardHeader
              title="全站考场统筹"
              subtitle={`共 ${exams.length} 场考试，管理员可跨账号启停考场、进入考情分析或清理`}
              icon={<ClipboardCheck className="h-4 w-4" />}
            />
            {loadingOps ? (
              <div className="py-8 text-center text-sm text-slate-500">加载考场中...</div>
            ) : exams.length === 0 ? (
              <EmptyState icon={<ClipboardCheck className="h-8 w-8" />} title="暂无考场" />
            ) : (
              <div className="divide-y divide-slate-100">
                {exams.map((ex) => (
                  <div
                    key={ex.id}
                    className="flex flex-col justify-between gap-2.5 py-3 sm:flex-row sm:items-center"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-bold text-slate-900">{ex.title}</span>
                        <Badge tone={ex.status === 'active' ? 'success' : 'danger'}>
                          {ex.status === 'active' ? '进行中' : '已关闭'}
                        </Badge>
                        <Badge tone={ex.examType === 'published' ? 'ai' : 'neutral'}>
                          {ex.examType === 'published' ? '组织发布' : '个人模拟'}
                        </Badge>
                        <span className="font-mono text-xs text-brand-700">码:{ex.shareCode}</span>
                      </div>
                      <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-slate-600 tabular-nums">
                        <span>
                          创建者：{ex.creatorNickname || ex.creatorUsername} (@{ex.creatorUsername})
                        </span>
                        <span>
                          {ex.questionCount} 题 · {ex.durationMinutes} 分钟
                        </span>
                        <span>
                          交卷 {ex.submissionCount} 人
                          {ex.avgScore !== null ? ` · 均分 ${ex.avgScore}` : ''}
                          {ex.passRate !== null ? ` · 及格率 ${ex.passRate}%` : ''}
                        </span>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => navigate(`/exams/${ex.id}/analytics`)}
                      >
                        考情统计
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => void handleToggleExamStatus(ex)}
                      >
                        {ex.status === 'active' ? '关闭考场' : '重新开启'}
                      </Button>
                      <Button
                        size="sm"
                        variant="danger"
                        icon={<Trash2 className="h-3.5 w-3.5" />}
                        onClick={() => void handleDeleteExam(ex)}
                      >
                        删除
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>

          <Card>
            <CardHeader
              title="试卷生成日志与答案一致性复查（保留 3 天）"
              subtitle="记录每次组卷抽题的快照答案与选项乱序状态，并与当前题库实时答案比对，快速排查“考卷答案与刷题不一致”"
              icon={<Eye className="h-4 w-4" />}
            />
            {examGenLogs.length === 0 ? (
              <EmptyState icon={<Eye className="h-8 w-8" />} title="近 3 天暂无组卷日志" />
            ) : (
              <div className="divide-y divide-slate-100">
                {examGenLogs.map((log) => (
                  <div
                    key={log.id}
                    className="flex flex-col justify-between gap-2.5 py-3 sm:flex-row sm:items-center"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-bold text-slate-900">
                          {log.examTitle || '未命名考卷'}
                        </span>
                        {log.mismatchCount > 0 ? (
                          <Badge tone="danger">
                            答案有变动 {log.mismatchCount} 题
                          </Badge>
                        ) : (
                          <Badge tone="success">与题库一致</Badge>
                        )}
                        {log.deletedQuestionCount > 0 && (
                          <Badge tone="warning">原题已删 {log.deletedQuestionCount} 题</Badge>
                        )}
                        <Badge tone="neutral">
                          {log.shuffleOptions ? '选项乱序' : '原选项顺序'}
                        </Badge>
                      </div>
                      <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-slate-600 tabular-nums">
                        <span>创建人：{log.creatorName}</span>
                        <span>抽题：{log.questionCount} 题</span>
                        <span>生成时间：{formatFullDateTime(log.createdAt)}</span>
                      </div>
                    </div>
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={<Eye className="h-3.5 w-3.5" />}
                      onClick={() => setExamGenLogDetail(log)}
                    >
                      逐题复查
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </Card>

          <Card>
            <CardHeader
              title="全站 AI 任务精细化监控（导题 + 校题）"
              subtitle="实时追踪 Token 消耗、当前生成速度、模型调用时间线与逐题更改明细（不泄露 API Key）"
              icon={<Cpu className="h-4 w-4" />}
              action={
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={aiJobCategoryFilter}
                    onChange={(e) =>
                      setAiJobCategoryFilter(e.target.value as 'all' | AdminAiJobCategory)
                    }
                    className={`${SELECT_CLS} h-8 text-xs`}
                  >
                    <option value="all">全部任务类型</option>
                    <option value="extract">AI 导题清洗</option>
                    <option value="audit">AI 题库校题</option>
                  </select>
                  <select
                    value={aiJobStatusFilter}
                    onChange={(e) => setAiJobStatusFilter(e.target.value)}
                    className={`${SELECT_CLS} h-8 text-xs`}
                  >
                    <option value="all">全部状态</option>
                    <option value="active">仅运行/排队中</option>
                    <option value="completed">已完成</option>
                    <option value="failed">失败</option>
                    <option value="cancelled">已取消</option>
                  </select>
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<RefreshCw className="h-3.5 w-3.5" />}
                    onClick={() => void loadAiJobsOnly(false)}
                  >
                    刷新
                  </Button>
                </div>
              }
            />

            {aiJobsSummary && (
              <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
                <div className="rounded-xl border border-indigo-200/80 bg-indigo-50/50 p-3 dark:border-indigo-500/30 dark:bg-indigo-950/30">
                  <div className="flex items-center justify-between text-[11px] font-semibold text-indigo-700 dark:text-indigo-300">
                    <span>活跃任务 & 实时速率</span>
                    <Activity className="h-3.5 w-3.5" />
                  </div>
                  <div className="mt-1 text-lg font-extrabold text-slate-900 tabular-nums dark:text-white">
                    {aiJobsSummary.activeTokensPerSec > 0
                      ? `${aiJobsSummary.activeTokensPerSec} tok/s`
                      : aiJobsSummary.running > 0
                        ? '等待输出…'
                        : '0 tok/s'}
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-600 tabular-nums dark:text-slate-400">
                    运行 {aiJobsSummary.running} · 排队 {aiJobsSummary.queued} · 失败{' '}
                    {aiJobsSummary.failed}
                  </div>
                </div>

                <div className="rounded-xl border border-brand-200/80 bg-brand-50/50 p-3 dark:border-brand-500/30 dark:bg-brand-950/30">
                  <div className="flex items-center justify-between text-[11px] font-semibold text-brand-700 dark:text-brand-300">
                    <span>累计 Token 用量</span>
                    <Zap className="h-3.5 w-3.5" />
                  </div>
                  <div className="mt-1 text-lg font-extrabold text-slate-900 tabular-nums dark:text-white">
                    {aiJobsSummary.totalTokens.toLocaleString()}
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-600 tabular-nums dark:text-slate-400">
                    入 {aiJobsSummary.totalPromptTokens.toLocaleString()} / 出{' '}
                    {aiJobsSummary.totalCompletionTokens.toLocaleString()}
                  </div>
                </div>

                <div className="rounded-xl border border-emerald-200/80 bg-emerald-50/50 p-3 dark:border-emerald-500/30 dark:bg-emerald-950/30">
                  <div className="flex items-center justify-between text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                    <span>全站平均生成速度</span>
                    <Gauge className="h-3.5 w-3.5" />
                  </div>
                  <div className="mt-1 text-lg font-extrabold text-slate-900 tabular-nums dark:text-white">
                    {aiJobsSummary.avgTokensPerSec > 0
                      ? `${aiJobsSummary.avgTokensPerSec} tok/s`
                      : '—'}
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-600 tabular-nums dark:text-slate-400">
                    导题 {aiJobsSummary.extractCount} 次 · 校题 {aiJobsSummary.auditCount} 次
                  </div>
                </div>

                <div className="rounded-xl border border-amber-200/80 bg-amber-50/50 p-3 dark:border-amber-500/30 dark:bg-amber-950/30">
                  <div className="flex items-center justify-between text-[11px] font-semibold text-amber-800 dark:text-amber-300">
                    <span>已落库更改统计</span>
                    <CheckCircle2 className="h-3.5 w-3.5" />
                  </div>
                  <div className="mt-1 text-lg font-extrabold text-slate-900 tabular-nums dark:text-white">
                    {aiJobsSummary.totalImportedCount + aiJobsSummary.totalAppliedCount} 项
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-600 tabular-nums dark:text-slate-400">
                    导入 {aiJobsSummary.totalImportedCount} 题 · 校题修正{' '}
                    {aiJobsSummary.totalAppliedCount} 题
                  </div>
                </div>
              </div>
            )}

            {aiJobs.length === 0 ? (
              <EmptyState icon={<Cpu className="h-8 w-8" />} title="当前筛选下暂无后台 AI 任务" />
            ) : (
              <div className="divide-y divide-slate-100">
                {aiJobs.map((job) => {
                  const tel = job.telemetry;
                  const isActive = job.status === 'running' || job.status === 'queued';
                  const speedText =
                    tel.currentTokensPerSec > 0
                      ? `${tel.currentTokensPerSec} tok/s`
                      : tel.avgTokensPerSec > 0
                        ? `${tel.avgTokensPerSec} tok/s`
                        : tel.inFlight
                          ? `生成中 ${(tel.inFlightElapsedMs / 1000).toFixed(1)}s`
                          : '—';
                  const sourceLabel =
                    tel.configSource === 'personal'
                      ? '个人 Key'
                      : tel.configSource === 'system'
                        ? '系统配置'
                        : tel.configSource === 'env'
                          ? '环境变量'
                          : '';
                  return (
                    <div
                      key={`${job.category}-${job.id}`}
                      className="flex flex-col justify-between gap-3 py-3 lg:flex-row lg:items-center"
                    >
                      <div className="min-w-0 flex-1 space-y-1.5 text-xs">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge tone={job.category === 'audit' ? 'warning' : 'brand'}>
                            {job.category === 'audit' ? 'AI 校题' : 'AI 导题'}
                          </Badge>
                          <span className="font-bold text-slate-900">
                            {job.title || job.sourceFilename || '后台 AI 任务'}
                          </span>
                          <Badge
                            tone={
                              job.status === 'completed'
                                ? 'success'
                                : job.status === 'failed'
                                  ? 'danger'
                                  : isActive
                                    ? 'ai'
                                    : 'neutral'
                            }
                          >
                            {job.status} ({job.progressPct}%)
                          </Badge>
                          {job.modelUsed && (
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-700">
                              {job.modelUsed}
                            </span>
                          )}
                          {sourceLabel && (
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600">
                              {sourceLabel}
                            </span>
                          )}
                          {tel.inFlight && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold text-indigo-700">
                              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-indigo-600" />
                              请求中 {(tel.inFlightElapsedMs / 1000).toFixed(1)}s
                            </span>
                          )}
                        </div>

                        {isActive && (
                          <div className="flex items-center gap-2">
                            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-100">
                              <div
                                className="h-full rounded-full bg-brand-600 transition-all"
                                style={{ width: `${Math.min(100, Math.max(4, job.progressPct))}%` }}
                              />
                            </div>
                            <span className="shrink-0 text-[11px] text-slate-500 tabular-nums">
                              {job.currentStep}/{job.totalSteps || '?'}
                            </span>
                          </div>
                        )}

                        <div className="flex flex-wrap gap-x-4 gap-y-1 text-slate-600 tabular-nums">
                          <span>
                            发起人：{job.nickname || job.username} (@{job.username})
                          </span>
                          {job.category === 'extract' ? (
                            <span>
                              {job.sourceCharCount.toLocaleString()} 字符 · 识别{' '}
                              {job.extractedCount} 题 · 已入库 {job.importedCount} 题
                              {job.skippedCount > 0 ? `（跳过 ${job.skippedCount}）` : ''}
                            </span>
                          ) : (
                            <span>
                              核验 {job.processedCount}/{job.totalQuestions} 题 · 错答{' '}
                              <strong className="text-rose-600">{job.incorrectCount}</strong> · 存疑{' '}
                              <strong className="text-amber-600">{job.suspectCount}</strong> · 已修正{' '}
                              <strong className="text-emerald-600">{job.appliedCount}</strong> 题
                            </span>
                          )}
                          <span>
                            Token:{' '}
                            <strong className="text-slate-900">
                              {tel.totalTokens.toLocaleString()}
                            </strong>
                            {tel.totalTokens > 0
                              ? ` (入 ${tel.promptTokens.toLocaleString()} / 出 ${tel.completionTokens.toLocaleString()}${tel.estimated ? ' · 估算' : ''})`
                              : ''}
                          </span>
                          <span>
                            速度: <strong className="text-indigo-700">{speedText}</strong>
                            {tel.avgTokensPerSec > 0 && tel.currentTokensPerSec > 0
                              ? ` (均 ${tel.avgTokensPerSec})`
                              : ''}
                            {tel.callCount > 0 ? ` · ${tel.callCount} 次调用` : ''}
                          </span>
                          <span>创建：{formatDateTime(job.createdAt)}</span>
                        </div>

                        {job.progressMessage && (
                          <div className="text-[11px] text-slate-500">{job.progressMessage}</div>
                        )}
                        {job.errorMessage && (
                          <div className="text-[11px] text-rose-600">{job.errorMessage}</div>
                        )}
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        <Button
                          size="sm"
                          variant="secondary"
                          icon={<Eye className="h-3.5 w-3.5" />}
                          onClick={() => openAiJobDetailModal(job)}
                        >
                          精细详情
                        </Button>
                        {isActive ? (
                          <Button
                            size="sm"
                            variant="danger"
                            icon={<Power className="h-3.5 w-3.5" />}
                            onClick={() => void handleCancelAiJob(job)}
                          >
                            终止
                          </Button>
                        ) : (
                          <Button
                            size="sm"
                            variant="ghost"
                            icon={<Trash2 className="h-3.5 w-3.5" />}
                            onClick={() => void handleDeleteAiJob(job)}
                          >
                            清理
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>

          <Card>
            <CardHeader
              title="全站 AI API 调用日志与 Token 用量统计"
              subtitle="精准追踪全站用户「AI 一键解析」、一键补全解析/答案、导题、校题、评级等全部模型调用与 Token 消耗"
              icon={<Activity className="h-4 w-4" />}
              action={
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={aiCallDaysFilter}
                    onChange={(e) =>
                      setAiCallDaysFilter(e.target.value as '1' | '7' | '30' | 'all')
                    }
                    className={`${SELECT_CLS} h-8 text-xs`}
                  >
                    <option value="1">今天</option>
                    <option value="7">近 7 天</option>
                    <option value="30">近 30 天</option>
                    <option value="all">全部历史</option>
                  </select>
                  <select
                    value={aiCallFeatureFilter}
                    onChange={(e) =>
                      setAiCallFeatureFilter(e.target.value as 'all' | AiCallFeature)
                    }
                    className={`${SELECT_CLS} h-8 text-xs`}
                  >
                    <option value="all">全部 AI 功能</option>
                    {(Object.keys(AI_CALL_FEATURE_LABELS) as AiCallFeature[]).map((k) => (
                      <option key={k} value={k}>
                        {AI_CALL_FEATURE_LABELS[k]}
                      </option>
                    ))}
                  </select>
                  <select
                    value={aiCallStatusFilter}
                    onChange={(e) =>
                      setAiCallStatusFilter(e.target.value as 'all' | 'ok' | 'error')
                    }
                    className={`${SELECT_CLS} h-8 text-xs`}
                  >
                    <option value="all">全部状态</option>
                    <option value="ok">仅成功</option>
                    <option value="error">仅失败</option>
                  </select>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void loadAiCallLogs(false);
                    }}
                    className="flex items-center gap-1.5"
                  >
                    <input
                      type="text"
                      value={aiCallSearch}
                      onChange={(e) => setAiCallSearch(e.target.value)}
                      placeholder="搜用户/题目/模型..."
                      className={`${INPUT_CLS} h-8 w-36 text-xs`}
                    />
                    <Button type="submit" size="sm" variant="secondary">
                      筛选
                    </Button>
                  </form>
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<RefreshCw className="h-3.5 w-3.5" />}
                    onClick={() => void loadAiCallLogs(false)}
                  >
                    刷新
                  </Button>
                </div>
              }
            />

            {aiCallLogsSummary && (
              <div className="mb-4 space-y-3">
                <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                  <div className="rounded-xl border border-brand-200/80 bg-brand-50/40 p-3">
                    <div className="text-[11px] font-semibold text-brand-700">
                      区间调用总次数 / 今日
                    </div>
                    <div className="mt-1 text-lg font-extrabold text-slate-900 tabular-nums">
                      {aiCallLogsSummary.totalCalls.toLocaleString()} 次
                    </div>
                    <div className="mt-0.5 text-[11px] text-slate-600 tabular-nums">
                      今日 {aiCallLogsSummary.todayCalls} 次 · 成功 {aiCallLogsSummary.okCalls} ·
                      失败 {aiCallLogsSummary.errorCalls}
                    </div>
                  </div>

                  <div className="rounded-xl border border-indigo-200/80 bg-indigo-50/40 p-3">
                    <div className="text-[11px] font-semibold text-indigo-700">
                      区间 Token 总消耗 / 今日
                    </div>
                    <div className="mt-1 text-lg font-extrabold text-slate-900 tabular-nums">
                      {aiCallLogsSummary.totalTokens.toLocaleString()} tok
                    </div>
                    <div className="mt-0.5 text-[11px] text-slate-600 tabular-nums">
                      今日 {aiCallLogsSummary.todayTokens.toLocaleString()} · 入{' '}
                      {aiCallLogsSummary.totalPromptTokens.toLocaleString()} / 出{' '}
                      {aiCallLogsSummary.totalCompletionTokens.toLocaleString()}
                    </div>
                  </div>

                  <div className="rounded-xl border border-emerald-200/80 bg-emerald-50/40 p-3">
                    <div className="text-[11px] font-semibold text-emerald-700">
                      全站平均生成速率 & 延时
                    </div>
                    <div className="mt-1 text-lg font-extrabold text-slate-900 tabular-nums">
                      {aiCallLogsSummary.avgTokensPerSec > 0
                        ? `${aiCallLogsSummary.avgTokensPerSec} tok/s`
                        : '—'}
                    </div>
                    <div className="mt-0.5 text-[11px] text-slate-600 tabular-nums">
                      平均单次延时{' '}
                      {aiCallLogsSummary.avgLatencyMs >= 1000
                        ? `${(aiCallLogsSummary.avgLatencyMs / 1000).toFixed(2)}s`
                        : `${aiCallLogsSummary.avgLatencyMs}ms`}
                    </div>
                  </div>

                  <div className="rounded-xl border border-amber-200/80 bg-amber-50/40 p-3">
                    <div className="text-[11px] font-semibold text-amber-800">
                      AI 一键解析专题统计
                    </div>
                    {(() => {
                      const explainStat = aiCallLogsSummary.byFeature.find(
                        (f) => f.feature === 'explain'
                      );
                      return (
                        <>
                          <div className="mt-1 text-lg font-extrabold text-slate-900 tabular-nums">
                            {explainStat ? `${explainStat.callCount} 次` : '0 次'}
                          </div>
                          <div className="mt-0.5 text-[11px] text-slate-600 tabular-nums">
                            消耗 {(explainStat?.totalTokens ?? 0).toLocaleString()} tok
                          </div>
                        </>
                      );
                    })()}
                  </div>
                </div>

                {aiCallLogsSummary.byFeature.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    <span className="text-[11px] font-semibold text-slate-500">按功能分布：</span>
                    <button
                      type="button"
                      onClick={() => setAiCallFeatureFilter('all')}
                      className={`rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${
                        aiCallFeatureFilter === 'all'
                          ? 'bg-slate-800 text-white'
                          : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                      }`}
                    >
                      全部
                    </button>
                    {aiCallLogsSummary.byFeature.map((fs) => (
                      <button
                        key={fs.feature}
                        type="button"
                        onClick={() =>
                          setAiCallFeatureFilter(
                            aiCallFeatureFilter === fs.feature ? 'all' : fs.feature
                          )
                        }
                        className={`rounded-full px-2.5 py-1 text-[11px] font-semibold transition tabular-nums ${
                          aiCallFeatureFilter === fs.feature
                            ? 'bg-brand-600 text-white'
                            : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                        }`}
                      >
                        {fs.label} · {fs.callCount}次 ({fs.totalTokens.toLocaleString()} tok)
                      </button>
                    ))}
                  </div>
                )}

                {aiCallLogsSummary.byUser.length > 0 && (
                  <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                    <div className="mb-2 flex items-center justify-between text-xs">
                      <span className="font-bold text-slate-700">
                        用户 Token 消耗排行（点击用户可筛选该用户的调用日志）
                      </span>
                      {aiCallUserFilter && (
                        <button
                          type="button"
                          onClick={() => setAiCallUserFilter('')}
                          className="text-[11px] font-semibold text-brand-600 hover:underline"
                        >
                          清除用户筛选
                        </button>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {aiCallLogsSummary.byUser.map((u) => {
                        const selected = aiCallUserFilter === u.userId;
                        return (
                          <button
                            key={u.userId}
                            type="button"
                            onClick={() =>
                              setAiCallUserFilter(selected ? '' : u.userId)
                            }
                            className={`rounded-lg border px-2.5 py-1.5 text-left text-[11px] transition tabular-nums ${
                              selected
                                ? 'border-brand-600 bg-brand-600 text-white'
                                : 'border-slate-200 bg-white text-slate-700 hover:border-brand-300'
                            }`}
                          >
                            <div className="font-bold">
                              {u.nickname} (@{u.username})
                            </div>
                            <div className={selected ? 'text-white/90' : 'text-slate-500'}>
                              {u.totalTokens.toLocaleString()} tok · {u.callCount}次（一键解析{' '}
                              {u.explainCount}）
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}

            {loadingAiCallLogs && aiCallLogs.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-500">
                正在加载全站 AI API 调用日志...
              </div>
            ) : aiCallLogs.length === 0 ? (
              <EmptyState
                icon={<Activity className="h-8 w-8" />}
                title="当前筛选下暂无 AI API 调用记录"
                description="当用户使用 AI 一键解析、一键补解析、导题、校题或评级后，这里会精确记录每次调用与 Token 消耗。"
              />
            ) : (
              <div className="max-h-[480px] divide-y divide-slate-100 overflow-y-auto pr-1">
                {aiCallLogs.map((log) => (
                  <div
                    key={log.id}
                    className="flex flex-col justify-between gap-2 py-2.5 text-xs lg:flex-row lg:items-center"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge
                          tone={
                            log.feature === 'explain'
                              ? 'ai'
                              : log.feature === 'repair'
                                ? 'warning'
                                : 'brand'
                          }
                        >
                          {log.featureLabel}
                        </Badge>
                        <Badge tone={log.status === 'ok' ? 'success' : 'danger'}>
                          {log.status === 'ok' ? '成功' : '异常'}
                        </Badge>
                        <span className="font-semibold text-slate-900">
                          {log.nickname}
                          {log.username ? ` (@${log.username})` : ''}
                        </span>
                        {log.model && (
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-700">
                            {log.model}
                          </span>
                        )}
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500">
                          {log.configSource === 'personal'
                            ? '个人 Key'
                            : log.configSource === 'system'
                              ? '系统配置'
                              : log.configSource === 'env'
                                ? '环境变量'
                                : '未知通道'}
                          {log.endpointHost ? ` · ${log.endpointHost}` : ''}
                        </span>
                      </div>
                      {log.targetLabel && (
                        <div className="truncate text-[11px] text-slate-600">
                          目标：{log.targetLabel}
                        </div>
                      )}
                      {log.errorMessage && (
                        <div className="text-[11px] text-rose-600">错误：{log.errorMessage}</div>
                      )}
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-3 text-[11px] text-slate-600 tabular-nums">
                      <span>
                        Token:{' '}
                        <strong className="text-slate-900">
                          {log.totalTokens.toLocaleString()}
                        </strong>{' '}
                        (入 {log.promptTokens.toLocaleString()} / 出{' '}
                        {log.completionTokens.toLocaleString()}
                        {log.estimated ? ' · 估算' : ''})
                      </span>
                      <span className="font-semibold text-indigo-700">
                        {log.tokensPerSec > 0 ? `${log.tokensPerSec} tok/s` : '—'}
                      </span>
                      <span>{log.latencyMs}ms</span>
                      <span className="text-slate-400">{formatDateTime(log.createdAt)}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      )}

      {/* -------------------- TAB 6: 审计日志 & 安全防护 -------------------- */}
      {activeTab === 'audit' && (
        <div className="space-y-5">
          <Card>
            <CardHeader
              title="全站安全防护与上传查毒监控"
              subtitle="实时监控 ClamAV 杀毒引擎、Office 宏/木马/Zip 炸弹拦截、扫描器探测与防爆破记录"
              icon={<ShieldAlert className="h-4 w-4" />}
              action={
                <div className="flex flex-wrap items-center gap-2">
                  {securityEventsData ? (
                    <>
                      <Badge
                        tone={
                          securityEventsData.clamav.online
                            ? 'success'
                            : securityEventsData.clamav.enabled
                              ? 'warning'
                              : 'neutral'
                        }
                      >
                        {securityEventsData.clamav.online
                          ? `ClamAV 在线 (${securityEventsData.clamav.host}:${securityEventsData.clamav.port})`
                          : securityEventsData.clamav.enabled
                            ? 'ClamAV 离线（已安全降级放行）'
                            : 'ClamAV 未启用（本地结构+宏查杀生效中）'}
                      </Badge>
                      {securityEventsData.oj ? (
                        <Badge
                          tone={
                            securityEventsData.oj.online
                              ? securityEventsData.oj.mode === 'remote'
                                ? 'success'
                                : 'brand'
                              : 'warning'
                          }
                        >
                          {securityEventsData.oj.mode === 'remote'
                            ? securityEventsData.oj.online
                              ? `kaoshibao-oj 沙箱在线 (${securityEventsData.oj.languages.length} 语言)`
                              : 'kaoshibao-oj 沙箱离线'
                            : `本地 OJ 沙箱 (${securityEventsData.oj.languages.length} 语言)`}
                        </Badge>
                      ) : null}
                    </>
                  ) : null}
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => void loadSecurityEvents()}
                    disabled={loadingSecurityEvents}
                    icon={
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${loadingSecurityEvents ? 'animate-spin' : ''}`}
                      />
                    }
                  >
                    刷新监控
                  </Button>
                </div>
              }
            />

            {securityEventsData ? (
              <div className="mb-4 space-y-3">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5">
                    <div className="text-[11px] text-slate-500">近 30 天累计拦截</div>
                    <div className="mt-0.5 text-lg font-bold text-slate-900 tabular-nums">
                      {securityEventsData.summary.totalCount} 次
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5">
                    <div className="text-[11px] text-slate-500">今日新增拦截</div>
                    <div className="mt-0.5 text-lg font-bold text-slate-900 tabular-nums">
                      {securityEventsData.summary.todayCount} 次
                    </div>
                  </div>
                  <div className="rounded-lg border border-rose-200 bg-rose-50/70 px-3.5 py-2.5">
                    <div className="text-[11px] text-rose-700">高危拦截（病毒/宏/炸弹）</div>
                    <div className="mt-0.5 text-lg font-bold text-rose-700 tabular-nums">
                      {securityEventsData.summary.highSeverityCount} 次
                    </div>
                  </div>
                </div>

                {securityEventsData.summary.byType.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2">
                    {securityEventsData.summary.byType.map((item) => (
                      <Badge key={item.eventType} tone="neutral">
                        {item.label}：{item.count}
                      </Badge>
                    ))}
                  </div>
                )}
              </div>
            ) : null}

            {loadingSecurityEvents && !securityEventsData ? (
              <div className="py-6 text-center text-xs text-slate-500">加载安全监控日志...</div>
            ) : !securityEventsData || securityEventsData.events.length === 0 ? (
              <EmptyState
                icon={<ShieldCheck className="h-8 w-8" />}
                title="暂无安全拦截记录"
                description="上传查毒（宏/木马/Zip炸弹）、路径扫描拦截与防爆破保护均已正常运行"
              />
            ) : (
              <div className="divide-y divide-slate-100 text-xs">
                {securityEventsData.events.map((ev) => (
                  <div
                    key={ev.id}
                    className="flex flex-col justify-between gap-1.5 py-2.5 sm:flex-row sm:items-center"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge
                          tone={
                            ev.severity === 'high'
                              ? 'danger'
                              : ev.severity === 'warn'
                                ? 'warning'
                                : 'neutral'
                          }
                        >
                          {ev.eventLabel}
                        </Badge>
                        <span className="font-semibold text-slate-800">{ev.username}</span>
                        <span className="font-mono text-[11px] text-slate-500">
                          {ev.clientIp || 'unknown'}
                        </span>
                        <span className="font-mono text-[11px] text-slate-500">
                          {ev.method} {ev.path}
                        </span>
                      </div>
                      {ev.detail && (
                        <div className="truncate text-[11px] text-slate-600" title={ev.detail}>
                          {ev.detail}
                        </div>
                      )}
                    </div>
                    <span className="shrink-0 text-[11px] text-slate-500 tabular-nums">
                      {formatDateTime(ev.createdAt)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </Card>

          <Card>
            <CardHeader
              title="管理员操作审计日志"
              subtitle="永久保留系统管理敏感变更（其他运行/组卷/安全/AI调用日志默认自动保留 3 天）"
              icon={<History className="h-4 w-4" />}
              action={
                <Button
                  size="sm"
                  variant="secondary"
                  loading={pruningLogs}
                  icon={<Trash2 className="h-3.5 w-3.5" />}
                  onClick={() => void handlePruneExpiredLogs()}
                >
                  立即清理 3 天前过期日志
                </Button>
              }
            />
            {loadingAudit ? (
              <div className="py-10 text-center text-sm text-slate-500">加载审计日志...</div>
            ) : auditLogs.length === 0 ? (
              <EmptyState icon={<History className="h-8 w-8" />} title="暂无管理员操作记录" />
            ) : (
              <div className="divide-y divide-slate-100">
                {auditLogs.map((log) => (
                  <div
                    key={log.id}
                    className="flex flex-col justify-between gap-1.5 py-2.5 text-xs sm:flex-row sm:items-center"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone="neutral">{AUDIT_ACTION_LABELS[log.action] || log.action}</Badge>
                      <span className="font-semibold text-slate-800">{log.actorName || '系统'}</span>
                      <span className="text-slate-600">→ {log.targetLabel || log.targetId}</span>
                    </div>
                    <span className="text-[11px] text-slate-500 tabular-nums">
                      {formatDateTime(log.createdAt)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      )}

      {/* -------------------- TAB 7: AI 运维（系统公共 AI API） -------------------- */}
      {activeTab === 'ai_ops' && (
        <div className="space-y-5">
          <Card>
            <CardHeader
              title="AI 智能运维中心（系统公共 AI API）"
              subtitle="直接读取服务器实时只读健康快照（用户增长、AI 调用与 Token、ClamAV 与安全拦截）并调用系统全局 AI 接口进行分析"
              icon={<Sparkles className="h-4 w-4" />}
              action={
                <div className="flex flex-wrap items-center gap-2">
                  {aiOpsSnapshot ? (
                    <Badge tone={aiOpsSnapshot.systemAiConfigured ? 'ai' : 'warning'}>
                      {aiOpsSnapshot.systemAiConfigured
                        ? `系统公共 API · ${aiOpsSnapshot.systemAiModel}`
                        : '系统公共 AI API 未配置'}
                    </Badge>
                  ) : null}
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => void loadAiOpsSnapshot()}
                    disabled={loadingAiOpsSnapshot}
                    icon={
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${loadingAiOpsSnapshot ? 'animate-spin' : ''}`}
                      />
                    }
                  >
                    刷新快照
                  </Button>
                </div>
              }
            />

            {loadingAiOpsSnapshot && !aiOpsSnapshot ? (
              <div className="py-6 text-center text-xs text-slate-500">正在采集全站运行快照...</div>
            ) : aiOpsSnapshot ? (
              <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5">
                  <div className="text-[11px] text-slate-500">用户规模 / 近7天新增</div>
                  <div className="mt-0.5 text-base font-bold text-slate-900 tabular-nums">
                    {aiOpsSnapshot.totalUsers} 人 · +{aiOpsSnapshot.recent7dNewUsers}
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-500 tabular-nums">
                    7日活跃 {aiOpsSnapshot.activeUsers7d} · 禁用 {aiOpsSnapshot.disabledUsers}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5">
                  <div className="text-[11px] text-slate-500">近7天 AI 调用 / 异常</div>
                  <div className="mt-0.5 text-base font-bold text-slate-900 tabular-nums">
                    {aiOpsSnapshot.aiCalls7d} 次 · 失败 {aiOpsSnapshot.aiFailedCalls7d}
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-500 tabular-nums">
                    Token {aiOpsSnapshot.aiTokens7d.toLocaleString()}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5">
                  <div className="text-[11px] text-slate-500">安全拦截 / 杀毒引擎</div>
                  <div className="mt-0.5 text-base font-bold text-slate-900 tabular-nums">
                    7日 {aiOpsSnapshot.securityEvents7d} 次（高危 {aiOpsSnapshot.highSecurityEvents7d}）
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-500">
                    ClamAV：{aiOpsSnapshot.clamavOnline ? '在线' : aiOpsSnapshot.clamavEnabled ? '离线降级' : '未启用'}
                    {' · '}
                    OJ 沙箱：{aiOpsSnapshot.ojOnline ? (aiOpsSnapshot.ojMode === 'remote' ? 'kaoshibao-oj 在线' : '本地在线') : '离线'}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5">
                  <div className="text-[11px] text-slate-500">内容资产与引擎</div>
                  <div className="mt-0.5 text-base font-bold text-slate-900 tabular-nums">
                    {aiOpsSnapshot.totalBanks} 库 / {aiOpsSnapshot.totalQuestions} 题
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-500 tabular-nums">
                    考场 {aiOpsSnapshot.totalExams} 场 · DB {aiOpsSnapshot.dbEngine}
                  </div>
                </div>
              </div>
            ) : null}

            <div className="space-y-3 rounded-xl border border-indigo-100 bg-indigo-50/40 p-3.5 sm:p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-semibold text-indigo-950">
                  快捷运维指令（统一走「总览看板」配置的系统公共 AI API，不消耗个人额度）
                </div>
                <Button
                  variant="ai"
                  size="sm"
                  loading={runningAiOps}
                  disabled={!aiOpsSnapshot?.systemAiConfigured}
                  icon={<Activity className="h-3.5 w-3.5" />}
                  onClick={() => void runAiOps('inspect')}
                >
                  一键全站智能巡检
                </Button>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {[
                  '分析近期用户注册趋势、活跃留存与异常账号',
                  '排查近7天 AI 调用失败原因与 Token 消耗分布',
                  '复盘近期安全拦截事件与 ClamAV 杀毒状态',
                  '评估当前题库与考试数据规模及潜在运维风险',
                ].map((q) => (
                  <button
                    key={q}
                    type="button"
                    disabled={runningAiOps || !aiOpsSnapshot?.systemAiConfigured}
                    onClick={() => {
                      setAiOpsPrompt(q);
                      void runAiOps('chat', q);
                    }}
                    className="rounded-lg border border-indigo-200 bg-white px-2.5 py-1 text-[11px] font-medium text-indigo-700 transition hover:border-indigo-400 hover:bg-indigo-50 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {q}
                  </button>
                ))}
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void runAiOps('chat');
                }}
                className="flex flex-col gap-2 sm:flex-row"
              >
                <input
                  type="text"
                  value={aiOpsPrompt}
                  onChange={(e) => setAiOpsPrompt(e.target.value)}
                  placeholder="例如：对比最近新注册用户的活跃情况，或分析安全拦截 IP 来源..."
                  className={`${INPUT_CLS} flex-1 bg-white`}
                  disabled={runningAiOps}
                />
                <Button
                  type="submit"
                  variant="primary"
                  size="md"
                  loading={runningAiOps}
                  disabled={!aiOpsSnapshot?.systemAiConfigured || !aiOpsPrompt.trim()}
                  icon={<Send className="h-3.5 w-3.5" />}
                >
                  发送给 AI 运维
                </Button>
              </form>

              {aiOpsSnapshot && !aiOpsSnapshot.systemAiConfigured && (
                <div className="text-[11px] text-amber-700">
                  提示：当前尚未配置系统公共 AI API Key，请先切换到「总览看板」底部的「全站公共 AI 服务」完成配置后再使用 AI 运维功能。
                </div>
              )}
            </div>
          </Card>

          <Card>
            <CardHeader
              title="AI 运维分析与巡检报告记录"
              subtitle="本次会话中产生的运维问答与巡检报告（均同步计入 AI API 调用审计日志）"
              icon={<Cpu className="h-4 w-4" />}
            />
            {aiOpsHistory.length === 0 ? (
              <EmptyState
                icon={<Sparkles className="h-8 w-8" />}
                title="尚未发起 AI 运维分析"
                description="点击上方「一键全站智能巡检」或任意快捷问题即可生成实时分析报告"
              />
            ) : (
              <div className="space-y-4">
                {aiOpsHistory.map((item, idx) => (
                  <div
                    key={`${item.generatedAt}-${idx}`}
                    className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs"
                  >
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2 text-xs">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge tone={item.mode === 'inspect' ? 'ai' : 'brand'}>
                          {item.mode === 'inspect' ? '全站智能巡检' : '运维问答'}
                        </Badge>
                        <span className="font-semibold text-slate-800">{item.prompt}</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500 tabular-nums">
                        <span>{item.model}</span>
                        <span>·</span>
                        <span>{item.usage.totalTokens} tokens</span>
                        <span>·</span>
                        <span>{(item.usage.latencyMs / 1000).toFixed(1)}s</span>
                        <span>·</span>
                        <span>{formatDateTime(item.generatedAt)}</span>
                      </div>
                    </div>
                    <div className="whitespace-pre-wrap text-xs leading-relaxed text-slate-700 sm:text-sm">
                      {item.answer}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      )}

      {/* ==================== 弹窗区 ==================== */}
      <Modal open={showCreateUser} onClose={() => setShowCreateUser(false)} title="管理员新建用户">
        <form onSubmit={handleCreateUser} className="space-y-3.5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className={LABEL_CLS}>用户名 (3~32位英文/数字/_/-)</label>
              <input
                type="text"
                required
                value={newUserForm.username}
                onChange={(e) => setNewUserForm({ ...newUserForm, username: e.target.value })}
                className={INPUT_CLS}
              />
            </div>
            <div>
              <label className={LABEL_CLS}>显示昵称</label>
              <input
                type="text"
                value={newUserForm.nickname}
                onChange={(e) => setNewUserForm({ ...newUserForm, nickname: e.target.value })}
                placeholder="默认同用户名"
                className={INPUT_CLS}
              />
            </div>
          </div>
          <div>
            <label className={LABEL_CLS}>邮箱</label>
            <input
              type="email"
              required
              value={newUserForm.email}
              onChange={(e) => setNewUserForm({ ...newUserForm, email: e.target.value })}
              className={INPUT_CLS}
            />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className={LABEL_CLS}>初始密码 (至少 6 位)</label>
              <input
                type="password"
                required
                minLength={6}
                value={newUserForm.password}
                onChange={(e) => setNewUserForm({ ...newUserForm, password: e.target.value })}
                className={INPUT_CLS}
              />
            </div>
            <div>
              <label className={LABEL_CLS}>系统角色</label>
              <select
                value={newUserForm.role}
                onChange={(e) =>
                  setNewUserForm({
                    ...newUserForm,
                    role: e.target.value === 'admin' ? 'admin' : 'member',
                  })
                }
                className={`${SELECT_CLS} w-full`}
              >
                <option value="member">普通成员 (member)</option>
                <option value="admin">系统管理员 (admin)</option>
              </select>
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={() => setShowCreateUser(false)}>
              取消
            </Button>
            <Button type="submit" loading={creatingUser}>
              确认创建
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        open={Boolean(resetPwdTarget)}
        onClose={() => setResetPwdTarget(null)}
        title={`重置密码 · ${resetPwdTarget?.username || ''}`}
      >
        <form onSubmit={handleResetPassword} className="space-y-4">
          <div>
            <label className={LABEL_CLS}>新密码（至少 6 位）</label>
            <input
              type="password"
              required
              minLength={6}
              value={newPasswordInput}
              onChange={(e) => setNewPasswordInput(e.target.value)}
              placeholder="输入新密码"
              className={INPUT_CLS}
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setResetPwdTarget(null)}>
              取消
            </Button>
            <Button type="submit" loading={resettingPwd}>
              确认重置
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        open={Boolean(detailUserTarget)}
        onClose={() => setDetailUserTarget(null)}
        title={`近 30 天使用时长明细 · ${detailUserTarget?.label || ''}`}
        maxWidthClass="max-w-xl"
      >
        {loadingUserDetail ? (
          <div className="py-10 text-center text-sm text-slate-500">正在加载逐日明细...</div>
        ) : detailUserUsage ? (
          <div className="space-y-4">
            <div className="grid grid-cols-3 gap-2 text-center text-xs tabular-nums">
              <div className="rounded-lg border border-slate-200 p-2.5">
                <div className="text-slate-500">近30天总时长</div>
                <div className="mt-1 text-sm font-bold text-brand-700">
                  {formatDuration(detailUserUsage.summary.totalSeconds)}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 p-2.5">
                <div className="text-slate-500">专项刷题</div>
                <div className="mt-1 text-sm font-bold text-emerald-700">
                  {formatDuration(detailUserUsage.summary.practiceSeconds)}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 p-2.5">
                <div className="text-slate-500">在线考试</div>
                <div className="mt-1 text-sm font-bold text-indigo-700">
                  {formatDuration(detailUserUsage.summary.examSeconds)}
                </div>
              </div>
            </div>

            {!detailUserUsage.userDaily || detailUserUsage.userDaily.length === 0 ? (
              <EmptyState icon={<Clock className="h-7 w-7" />} title="近 30 天暂无前台时长记录" />
            ) : (
              <div className="max-h-72 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200 px-3">
                {detailUserUsage.userDaily.map((d) => (
                  <div
                    key={d.date}
                    className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs tabular-nums"
                  >
                    <div>
                      <span className="font-bold text-slate-900">{d.date}</span>
                      {d.lastPath && (
                        <span className="ml-2 text-[11px] text-slate-500">{d.lastPath}</span>
                      )}
                    </div>
                    <div className="flex items-center gap-3 text-slate-600">
                      <span>刷题 {formatDuration(d.practiceSeconds)}</span>
                      <span>考试 {formatDuration(d.examSeconds)}</span>
                      <span className="font-bold text-brand-700">
                        总 {formatDuration(d.activeSeconds)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : null}
      </Modal>

      <Modal
        open={Boolean(transferBankTarget)}
        onClose={() => setTransferBankTarget(null)}
        title={`转移题库归属 · ${transferBankTarget?.title || ''}`}
      >
        <form onSubmit={handleConfirmTransferBank} className="space-y-4">
          <div>
            <label className={LABEL_CLS}>选择新的归属用户</label>
            <select
              value={transferOwnerId}
              onChange={(e) => setTransferOwnerId(e.target.value)}
              className={`${SELECT_CLS} w-full`}
            >
              {users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.nickname || u.username} (@{u.username})
                </option>
              ))}
            </select>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setTransferBankTarget(null)}>
              取消
            </Button>
            <Button type="submit" loading={transferringBank}>
              确认转移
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
        onApplied={() => void loadBanks()}
      />

      <Modal
        open={Boolean(aiJobDetailTarget)}
        onClose={() => {
          setAiJobDetailTarget(null);
          setAiJobDetail(null);
        }}
        size="2xl"
        title={
          aiJobDetail
            ? `AI 任务精细化诊断 · ${aiJobDetail.title}`
            : '正在加载 AI 任务精细化详情...'
        }
      >
        {loadingAiJobDetail && !aiJobDetail ? (
          <div className="py-12 text-center text-sm text-slate-500">
            正在读取任务遥测、Token 明细与变更记录...
          </div>
        ) : aiJobDetail ? (
          <div className="space-y-4">
            {/* 1. 顶部操作与状态条 */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={aiJobDetail.category === 'audit' ? 'warning' : 'brand'}>
                  {aiJobDetail.category === 'audit' ? 'AI 题库校题' : 'AI 导题清洗'}
                </Badge>
                <Badge
                  tone={
                    aiJobDetail.status === 'completed'
                      ? 'success'
                      : aiJobDetail.status === 'failed'
                        ? 'danger'
                        : aiJobDetail.status === 'running' || aiJobDetail.status === 'queued'
                          ? 'ai'
                          : 'neutral'
                  }
                >
                  {aiJobDetail.status} ({aiJobDetail.progressPct}%)
                </Badge>
                <span className="text-slate-600">
                  发起人：{aiJobDetail.nickname || aiJobDetail.username} (@{aiJobDetail.username})
                </span>
                {aiJobDetail.telemetry.inFlight && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-indigo-100 px-2 py-0.5 text-[11px] font-semibold text-indigo-800">
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-indigo-600" />
                    当前请求进行中 · 已耗时{' '}
                    {(aiJobDetail.telemetry.inFlightElapsedMs / 1000).toFixed(1)}s
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<RefreshCw className="h-3.5 w-3.5" />}
                  onClick={() =>
                    void loadAiJobDetail(aiJobDetail.category, aiJobDetail.id, false)
                  }
                >
                  刷新
                </Button>
                {(aiJobDetail.status === 'running' || aiJobDetail.status === 'queued') && (
                  <Button
                    size="sm"
                    variant="danger"
                    icon={<Power className="h-3.5 w-3.5" />}
                    onClick={() => void handleCancelAiJob(aiJobDetail)}
                  >
                    终止任务
                  </Button>
                )}
              </div>
            </div>

            {/* 2. 核心遥测 3 卡看板 */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="rounded-xl border border-brand-200/80 bg-brand-50/40 p-3.5">
                <div className="text-[11px] font-semibold text-brand-700">Token 消耗明细</div>
                <div className="mt-1 text-xl font-extrabold text-slate-900 tabular-nums">
                  {aiJobDetail.telemetry.totalTokens.toLocaleString()} tok
                </div>
                <div className="mt-1 flex flex-wrap gap-x-3 text-[11px] text-slate-600 tabular-nums">
                  <span>输入：{aiJobDetail.telemetry.promptTokens.toLocaleString()}</span>
                  <span>输出：{aiJobDetail.telemetry.completionTokens.toLocaleString()}</span>
                  <span>
                    来源：{aiJobDetail.telemetry.estimated ? '字符估算' : '上游 usage 精确统计'}
                  </span>
                </div>
              </div>

              <div className="rounded-xl border border-emerald-200/80 bg-emerald-50/40 p-3.5">
                <div className="text-[11px] font-semibold text-emerald-700">当前 & 平均 Token 速度</div>
                <div className="mt-1 flex items-baseline gap-2 text-xl font-extrabold text-slate-900 tabular-nums">
                  <span>
                    {aiJobDetail.telemetry.currentTokensPerSec > 0
                      ? `${aiJobDetail.telemetry.currentTokensPerSec} tok/s`
                      : aiJobDetail.telemetry.inFlight
                        ? '流等待中…'
                        : '0 tok/s'}
                  </span>
                  <span className="text-xs font-semibold text-slate-500">
                    均值 {aiJobDetail.telemetry.avgTokensPerSec} · 峰值{' '}
                    {aiJobDetail.telemetry.peakTokensPerSec}
                  </span>
                </div>
                <div className="mt-1 flex flex-wrap gap-x-3 text-[11px] text-slate-600 tabular-nums">
                  <span>
                    调用 {aiJobDetail.telemetry.callCount} 次（错{' '}
                    {aiJobDetail.telemetry.errorCount}）
                  </span>
                  <span>
                    总延时{' '}
                    {aiJobDetail.telemetry.totalLatencyMs >= 1000
                      ? `${(aiJobDetail.telemetry.totalLatencyMs / 1000).toFixed(2)}s`
                      : `${aiJobDetail.telemetry.totalLatencyMs}ms`}
                  </span>
                  {aiJobDetail.telemetry.lastLatencyMs > 0 && (
                    <span>最近一次 {aiJobDetail.telemetry.lastLatencyMs}ms</span>
                  )}
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3.5">
                <div className="text-[11px] font-semibold text-slate-600">模型与执行阶段</div>
                <div className="mt-1 truncate font-mono text-sm font-bold text-slate-900">
                  {aiJobDetail.telemetry.modelActual || aiJobDetail.modelUsed || '未指定'}
                </div>
                <div className="mt-1 space-y-0.5 text-[11px] text-slate-600">
                  <div>
                    API 通道：
                    {aiJobDetail.telemetry.configSource === 'personal'
                      ? '用户个人 Key'
                      : aiJobDetail.telemetry.configSource === 'system'
                        ? '系统默认配置'
                        : aiJobDetail.telemetry.configSource === 'env'
                          ? '环境变量配置'
                          : '未知'}
                    {aiJobDetail.telemetry.endpointHost
                      ? ` (${aiJobDetail.telemetry.endpointHost})`
                      : ''}
                  </div>
                  <div className="truncate">
                    当前阶段：{aiJobDetail.telemetry.currentPhase || aiJobDetail.progressMessage || '—'}
                  </div>
                </div>
              </div>
            </div>

            {/* 3. 子视图切换 */}
            <Tabs
              activeKey={aiJobDetailTab}
              onChange={setAiJobDetailTab}
              items={[
                {
                  key: 'changes',
                  label:
                    aiJobDetail.category === 'audit'
                      ? `已做出的更改 (${aiJobDetail.auditItems.length})`
                      : `导题与入库产出 (${aiJobDetail.draftTotalCount})`,
                },
                {
                  key: 'telemetry',
                  label: `Token 与调用时间线 (${aiJobDetail.telemetry.events.length})`,
                },
                { key: 'meta', label: '任务参数与诊断日志' },
              ]}
            />

            {/* Tab A: 已做出的更改 */}
            {aiJobDetailTab === 'changes' &&
              (aiJobDetail.category === 'audit' ? (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5 text-xs">
                      {(
                        [
                          { key: 'all', label: `全部 (${aiJobDetail.auditItems.length})` },
                          {
                            key: 'applied',
                            label: `已落库修正 (${aiJobDetail.auditItems.filter((i) => i.applied).length})`,
                          },
                          {
                            key: 'incorrect',
                            label: `疑似错答 (${aiJobDetail.incorrectCount})`,
                          },
                          {
                            key: 'suspect',
                            label: `存疑 (${aiJobDetail.suspectCount})`,
                          },
                          {
                            key: 'correct',
                            label: `正确 (${aiJobDetail.correctCount})`,
                          },
                        ] as const
                      ).map((f) => (
                        <button
                          key={f.key}
                          type="button"
                          onClick={() => setAiAuditFilter(f.key)}
                          className={`rounded-full px-3 py-1 text-xs font-semibold transition ${
                            aiAuditFilter === f.key
                              ? 'bg-brand-600 text-white'
                              : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                          }`}
                        >
                          {f.label}
                        </button>
                      ))}
                    </div>
                    {aiJobDetail.bankId && (
                      <Link
                        to={`/banks/${aiJobDetail.bankId}`}
                        className="inline-flex items-center gap-1 text-xs font-semibold text-brand-600 hover:underline"
                      >
                        前往题库：{aiJobDetail.bankTitle || aiJobDetail.bankId}
                        <ExternalLink className="h-3 w-3" />
                      </Link>
                    )}
                  </div>

                  {(() => {
                    const filteredAudit = aiJobDetail.auditItems.filter((item) => {
                      if (aiAuditFilter === 'applied') return item.applied;
                      if (aiAuditFilter === 'incorrect') return item.verdict === 'incorrect';
                      if (aiAuditFilter === 'suspect') return item.verdict === 'suspect';
                      if (aiAuditFilter === 'correct') return item.verdict === 'correct';
                      return true;
                    });
                    if (filteredAudit.length === 0) {
                      return (
                        <EmptyState
                          icon={<CheckCircle2 className="h-7 w-7" />}
                          title="当前筛选条件下无校题记录"
                        />
                      );
                    }
                    return (
                      <div className="max-h-[420px] space-y-2.5 overflow-y-auto pr-1">
                        {filteredAudit.map((item, idx) => {
                          const origAns = item.originalAnswer ?? item.currentAnswer;
                          const changedAnswer =
                            Boolean(item.suggestedAnswer) && origAns !== item.suggestedAnswer;
                          return (
                            <div
                              key={`${item.questionId}-${idx}`}
                              className={`rounded-xl border p-3 text-xs ${
                                item.applied
                                  ? 'border-emerald-200 bg-emerald-50/40'
                                  : item.verdict === 'incorrect'
                                    ? 'border-rose-200 bg-rose-50/40'
                                    : item.verdict === 'suspect'
                                      ? 'border-amber-200 bg-amber-50/40'
                                      : 'border-slate-200 bg-white'
                              }`}
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <Badge tone="neutral">
                                    {QUESTION_TYPE_LABELS[item.type] || item.type}
                                  </Badge>
                                  {item.applied && (
                                    <Badge tone="success">已自动/手动写入题库</Badge>
                                  )}
                                  {!item.applied && item.verdict === 'incorrect' && (
                                    <Badge tone="danger">AI 判定错答（未覆盖）</Badge>
                                  )}
                                  {!item.applied && item.verdict === 'suspect' && (
                                    <Badge tone="warning">存疑待复核</Badge>
                                  )}
                                  {!item.applied && item.verdict === 'correct' && (
                                    <Badge tone="success">原答案正确</Badge>
                                  )}
                                  <span className="text-[11px] text-slate-500 tabular-nums">
                                    置信度 {item.confidence}%
                                  </span>
                                </div>
                              </div>

                              <div className="mt-1.5 font-medium text-slate-900">
                                {idx + 1}. {item.stem}
                              </div>

                              {(changedAnswer || item.applied) && (
                                <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg bg-white/90 px-2.5 py-1.5">
                                  <span className="font-semibold text-slate-500">答案变更：</span>
                                  <span className="rounded bg-rose-100 px-1.5 py-0.5 font-mono text-rose-700 line-through">
                                    原：{origAns || '空'}
                                  </span>
                                  <span className="text-slate-400">→</span>
                                  <span className="rounded bg-emerald-100 px-1.5 py-0.5 font-mono font-bold text-emerald-800">
                                    新：{item.suggestedAnswer || item.currentAnswer}
                                  </span>
                                </div>
                              )}

                              {item.reason && (
                                <div className="mt-1.5 text-[11px] text-slate-700">
                                  <span className="font-semibold">AI 依据：</span>
                                  {item.reason}
                                </div>
                              )}
                              {item.suggestedExplanation && (
                                <div className="mt-1 rounded-lg bg-slate-100/80 px-2.5 py-1.5 text-[11px] text-slate-700">
                                  <span className="font-semibold">建议/写入解析：</span>
                                  {item.suggestedExplanation}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    );
                  })()}
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/60 p-3 text-xs">
                    <div className="flex flex-wrap items-center gap-3 tabular-nums">
                      <span>
                        识别总计：<strong>{aiJobDetail.draftTotalCount}</strong> 题
                      </span>
                      {aiJobDetail.resultSummary && (
                        <>
                          <span className="text-emerald-700">
                            合格 {aiJobDetail.resultSummary.validCount}
                          </span>
                          <span className="text-rose-700">
                            异常 {aiJobDetail.resultSummary.errorCount}
                          </span>
                          <span className="text-amber-700">
                            重复 {aiJobDetail.resultSummary.duplicateCount}
                          </span>
                        </>
                      )}
                      <span>
                        已写入题库：<strong>{aiJobDetail.importedCount}</strong> 题
                        {aiJobDetail.skippedCount > 0
                          ? `（跳过 ${aiJobDetail.skippedCount}）`
                          : ''}
                      </span>
                    </div>
                    {(aiJobDetail.importedBankId || aiJobDetail.bankId) && (
                      <Link
                        to={`/banks/${aiJobDetail.importedBankId || aiJobDetail.bankId}`}
                        className="inline-flex items-center gap-1 font-semibold text-brand-600 hover:underline"
                      >
                        查看目标题库：
                        {aiJobDetail.importedBankTitle || aiJobDetail.bankTitle || '进入题库'}
                        <ExternalLink className="h-3 w-3" />
                      </Link>
                    )}
                  </div>

                  {aiJobDetail.typeBreakdown.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {aiJobDetail.typeBreakdown.map((tb) => (
                        <Badge key={tb.type} tone="brand">
                          {tb.label} {tb.count}
                        </Badge>
                      ))}
                    </div>
                  )}

                  {aiJobDetail.draftPreviews.length === 0 ? (
                    <EmptyState
                      icon={<Cpu className="h-7 w-7" />}
                      title="暂无提取出的试题变更记录"
                    />
                  ) : (
                    <div className="max-h-[400px] space-y-2 overflow-y-auto pr-1">
                      {aiJobDetail.draftPreviews.map((draft) => (
                        <div
                          key={draft.index}
                          className={`rounded-xl border p-3 text-xs ${
                            !draft.valid
                              ? 'border-rose-200 bg-rose-50/40'
                              : draft.duplicate
                                ? 'border-amber-200 bg-amber-50/40'
                                : 'border-slate-200 bg-white'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Badge tone="brand">
                                {QUESTION_TYPE_LABELS[draft.type] || draft.type}
                              </Badge>
                              {draft.chapterTitle && (
                                <Badge tone="neutral">{draft.chapterTitle}</Badge>
                              )}
                              {draft.duplicate && <Badge tone="warning">重复已去重</Badge>}
                              {!draft.valid && <Badge tone="danger">校验异常</Badge>}
                            </div>
                            <span className="font-mono text-[11px] font-bold text-emerald-700">
                              答案：{draft.answer || '空'}
                            </span>
                          </div>
                          <div className="mt-1.5 font-medium text-slate-900">
                            {draft.index}. {draft.stem}
                          </div>
                          {draft.explanation && (
                            <div className="mt-1 line-clamp-2 text-[11px] text-slate-600">
                              解析：{draft.explanation}
                            </div>
                          )}
                        </div>
                      ))}
                      {aiJobDetail.draftTotalCount > aiJobDetail.draftPreviews.length && (
                        <div className="py-2 text-center text-[11px] text-slate-500">
                          仅预览前 {aiJobDetail.draftPreviews.length} 题（共{' '}
                          {aiJobDetail.draftTotalCount} 题）
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ))}

            {/* Tab B: Token 与调用时间线 */}
            {aiJobDetailTab === 'telemetry' && (
              <div className="space-y-2.5">
                {aiJobDetail.telemetry.events.length === 0 ? (
                  <EmptyState
                    icon={<Gauge className="h-7 w-7" />}
                    title="暂无分步 LLM 调用时间线"
                    description="该任务可能正在排队等待首段请求、尚在执行，或是旧版本产出的历史任务。"
                  />
                ) : (
                  <div className="max-h-[420px] divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200 bg-white">
                    {aiJobDetail.telemetry.events.map((ev) => (
                      <div
                        key={ev.seq}
                        className="flex flex-col justify-between gap-2 px-3.5 py-2.5 text-xs sm:flex-row sm:items-center"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono font-bold text-slate-700">#{ev.seq}</span>
                            <Badge tone={ev.status === 'ok' ? 'success' : 'danger'}>
                              {ev.status === 'ok' ? '成功' : '异常'}
                            </Badge>
                            <span className="font-semibold text-slate-900">{ev.label}</span>
                            {ev.model && (
                              <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-600">
                                {ev.model}
                              </span>
                            )}
                            {ev.finishReason && (
                              <span className="text-[10px] text-slate-500">
                                finish: {ev.finishReason}
                              </span>
                            )}
                          </div>
                          {ev.errorMessage && (
                            <div className="text-[11px] text-rose-600">{ev.errorMessage}</div>
                          )}
                        </div>
                        <div className="flex shrink-0 flex-wrap items-center gap-3 text-[11px] text-slate-600 tabular-nums">
                          <span>
                            总 <strong>{ev.totalTokens.toLocaleString()}</strong> tok (入{' '}
                            {ev.promptTokens.toLocaleString()} / 出{' '}
                            {ev.completionTokens.toLocaleString()})
                          </span>
                          <span className="font-semibold text-indigo-700">
                            {ev.tokensPerSec} tok/s
                          </span>
                          <span>{ev.latencyMs}ms</span>
                          <span className="text-slate-400">{formatDateTime(ev.timestamp)}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Tab C: 诊断与运行参数 */}
            {aiJobDetailTab === 'meta' && (
              <div className="space-y-3 text-xs">
                <div className="grid grid-cols-1 gap-2.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 sm:grid-cols-2 tabular-nums">
                  <div>
                    <span className="text-slate-500">任务 ID：</span>
                    <span className="font-mono text-slate-900">{aiJobDetail.id}</span>
                  </div>
                  <div>
                    <span className="text-slate-500">创建时间：</span>
                    <span className="text-slate-900">{formatDateTime(aiJobDetail.createdAt)}</span>
                  </div>
                  <div>
                    <span className="text-slate-500">开始执行：</span>
                    <span className="text-slate-900">
                      {aiJobDetail.startedAt ? formatDateTime(aiJobDetail.startedAt) : '尚未开始'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500">结束时间：</span>
                    <span className="text-slate-900">
                      {aiJobDetail.finishedAt ? formatDateTime(aiJobDetail.finishedAt) : '进行中'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500">总耗时：</span>
                    <span className="font-semibold text-slate-900">
                      {aiJobDetail.durationMs !== null
                        ? aiJobDetail.durationMs >= 1000
                          ? `${(aiJobDetail.durationMs / 1000).toFixed(2)}s`
                          : `${aiJobDetail.durationMs}ms`
                        : '—'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500">最近状态：</span>
                    <span className="text-slate-900">{aiJobDetail.progressMessage || '—'}</span>
                  </div>
                </div>

                {aiJobDetail.category === 'extract' && (
                  <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                    <div className="mb-2 font-bold text-slate-800">导题运行参数</div>
                    <div className="flex flex-wrap gap-2">
                      <Badge tone={aiJobDetail.autoImport ? 'success' : 'neutral'}>
                        自动入库：{aiJobDetail.autoImport ? '是' : '否'}
                      </Badge>
                      <Badge tone={aiJobDetail.detectedAnswerKey ? 'brand' : 'neutral'}>
                        检测到附带答案区：{aiJobDetail.detectedAnswerKey ? '是' : '否'}
                      </Badge>
                      <Badge tone="neutral">
                        保留原题干措辞：
                        {aiJobDetail.options?.preserveOriginalWording === false ? '否' : '是'}
                      </Badge>
                      <Badge tone="neutral">
                        自动补全解析：
                        {aiJobDetail.options?.autoGenerateExplanation === false ? '否' : '是'}
                      </Badge>
                      <Badge tone="neutral">
                        缺答案 AI 推理：
                        {aiJobDetail.options?.autoInferMissingAnswer ? '是' : '否'}
                      </Badge>
                    </div>
                  </div>
                )}

                {aiJobDetail.category === 'audit' && (
                  <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                    <div className="mb-2 font-bold text-slate-800">校题策略参数</div>
                    <Badge tone={aiJobDetail.autoApplyHighConfidence ? 'warning' : 'neutral'}>
                      高置信度错题自动覆盖写入：
                      {aiJobDetail.autoApplyHighConfidence ? '已开启 (≥90%)' : '仅人工确认'}
                    </Badge>
                  </div>
                )}

                {aiJobDetail.errorMessage && (
                  <Alert tone="error">错误信息：{aiJobDetail.errorMessage}</Alert>
                )}
              </div>
            )}
          </div>
        ) : null}
      </Modal>

      <Modal
        open={Boolean(examGenLogDetail)}
        onClose={() => setExamGenLogDetail(null)}
        size="2xl"
        title={
          examGenLogDetail
            ? `组卷日志逐题复查 · ${examGenLogDetail.examTitle}`
            : '组卷日志逐题复查'
        }
      >
        {examGenLogDetail ? (
          <div className="space-y-3 text-xs">
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-slate-600 tabular-nums">
              <span>创建人：{examGenLogDetail.creatorName}</span>
              <span>·</span>
              <span>抽题 {examGenLogDetail.questionCount} 题</span>
              <span>·</span>
              <span>{examGenLogDetail.shuffleOptions ? '开启了选项乱序' : '未开启选项乱序'}</span>
              <span>·</span>
              <span>生成于 {formatFullDateTime(examGenLogDetail.createdAt)}</span>
            </div>

            {examGenLogDetail.mismatchCount > 0 && (
              <Alert tone="error">
                检测到 {examGenLogDetail.mismatchCount} 道题的「组卷快照答案」与「当前题库最新答案」不一致（通常是因为组卷后题库答案被修改过，或当时使用了旧题库快照）。
              </Alert>
            )}

            <div className="max-h-[60vh] divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200 px-3">
              {examGenLogDetail.questions.map((q) => (
                <div key={`${q.questionId}-${q.index}`} className="space-y-1.5 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono font-bold text-slate-700">#{q.index}</span>
                      <Badge tone="neutral">{QUESTION_TYPE_LABELS[q.type] || q.type}</Badge>
                      {q.answerMismatch ? (
                        <Badge tone="danger">答案不一致</Badge>
                      ) : q.liveAnswer === null ? (
                        <Badge tone="warning">原题已被删除</Badge>
                      ) : (
                        <Badge tone="success">一致</Badge>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums">
                      <span className="rounded bg-indigo-50 px-2 py-0.5 font-semibold text-indigo-800">
                        考卷快照答案：{q.answer || '空'}
                      </span>
                      <span
                        className={`rounded px-2 py-0.5 font-semibold ${
                          q.answerMismatch
                            ? 'bg-rose-50 text-rose-700'
                            : 'bg-emerald-50 text-emerald-700'
                        }`}
                      >
                        当前题库答案：{q.liveAnswer === null ? '已删除' : q.liveAnswer || '空'}
                      </span>
                    </div>
                  </div>
                  <div className="text-xs font-medium text-slate-800">{q.stem}</div>
                  {q.options.length > 0 && (
                    <div className="grid grid-cols-1 gap-1 pt-0.5 text-[11px] text-slate-600 sm:grid-cols-2">
                      {q.options.map((opt) => (
                        <div key={opt.key} className="truncate">
                          <span className="font-mono font-semibold text-slate-700">{opt.key}.</span>{' '}
                          {opt.content}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </Modal>
    </div>
  );
};
