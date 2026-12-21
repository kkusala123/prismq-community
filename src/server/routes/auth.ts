import { Router } from 'express';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import type { DbClient } from '../db/client.js';
import { getAppConfig } from '../config.js';
import { createAuthMiddlewares, signAuthToken } from '../middleware/auth.js';
import {
  createLoginBruteForceGuard,
  createRateLimiter,
  validateAiBaseUrlSync,
} from '../middleware/security.js';
import { recordSecurityEvent } from '../services/uploadSecurity.js';
import { getSystemAIConfig, isDualModelConfigured, maskApiKey } from '../services/deepseek.js';
import type { AiRoleEndpointConfig } from '../../shared/types.js';
import {
  isDeliverableEmail,
  isMailEnabled,
  issueEmailVerificationCode,
  verifyAndConsumeEmailCode,
  type EmailCodePurpose,
} from '../services/mailer.js';
import { countSharedBankUpdates } from '../services/bankShare.js';
import { isPresent, sanitizeDisplayName, type PublicUser, type SystemPolicy, type UserRole, type UserSettings } from '../../shared/types.js';

const HEARTBEAT_DEDUP_TTL_MS = 5 * 60 * 1000;
const recentHeartbeatEvents = new Map<string, number>();

function checkAndMarkHeartbeatEvent(userId: string, clientEventId: string): boolean {
  if (!clientEventId) return false;
  const now = Date.now();
  if (recentHeartbeatEvents.size > 500) {
    for (const [key, exp] of recentHeartbeatEvents.entries()) {
      if (exp <= now) recentHeartbeatEvents.delete(key);
    }
  }
  const cacheKey = `${userId}:${clientEventId}`;
  const exp = recentHeartbeatEvents.get(cacheKey);
  if (exp && exp > now) {
    return true;
  }
  recentHeartbeatEvents.set(cacheKey, now + HEARTBEAT_DEDUP_TTL_MS);
  return false;
}

interface UserDbRow {
  id: string;
  username: string;
  email: string;
  password_hash: string;
  nickname: string;
  role: UserRole;
  is_disabled?: boolean;
  last_active_at?: string | Date | null;
  total_active_seconds?: number | string;
  settings: UserSettings;
  created_at: string;
}

export function getChinaDateString(date: Date = new Date()): string {
  return new Date(date.getTime() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

export async function getSystemPolicy(db: DbClient): Promise<SystemPolicy> {
  try {
    const { rows } = await db.query<{ value: Record<string, unknown> }>(
      `SELECT value FROM system_settings WHERE key = 'system_policy' LIMIT 1`
    );
    const val = rows[0]?.value;
    if (!val || typeof val !== 'object') {
      return {
        allowRegistration: true,
        allowWechatAutoRegister: true,
        requireEmailVerificationOnRegister: false,
        enableExamResultEmailNotifications: false,
      };
    }
    return {
      allowRegistration: val.allowRegistration !== false,
      allowWechatAutoRegister: val.allowWechatAutoRegister !== false,
      requireEmailVerificationOnRegister: Boolean(val.requireEmailVerificationOnRegister),
      enableExamResultEmailNotifications: Boolean(val.enableExamResultEmailNotifications),
    };
  } catch {
    return {
      allowRegistration: true,
      allowWechatAutoRegister: true,
      requireEmailVerificationOnRegister: false,
      enableExamResultEmailNotifications: false,
    };
  }
}

function computeSystemAiVisible(
  role: UserRole,
  sysAi: Awaited<ReturnType<typeof getSystemAIConfig>>
): boolean {
  if (!sysAi.apiKey) return false;
  if (role === 'admin') return true;
  return sysAi.allowMemberUseSystemKey !== false;
}

function clampNumber(val: unknown, min: number, max: number, fallback: number): number {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.round(Math.min(max, Math.max(min, num)));
}

function maskRoleEndpoint(role?: AiRoleEndpointConfig): AiRoleEndpointConfig | undefined {
  if (!role) return undefined;
  const baseUrl = (role.baseUrl || '').trim();
  const model = (role.model || '').trim();
  const apiKey = (role.apiKey || '').trim();
  if (!baseUrl && !model && !apiKey) return undefined;
  return {
    ...(baseUrl ? { baseUrl } : {}),
    ...(model ? { model } : {}),
    ...(apiKey ? { apiKey: maskApiKey(apiKey) } : {}),
  };
}

function sanitizeRoleEndpointConfig(
  incoming: unknown,
  existing: AiRoleEndpointConfig | undefined,
  allowPrivate: boolean
): AiRoleEndpointConfig | undefined {
  if (!incoming || typeof incoming !== 'object') return undefined;
  const obj = incoming as { baseUrl?: unknown; apiKey?: unknown; model?: unknown; clearApiKey?: unknown };
  const rawModel = typeof obj.model === 'string' ? obj.model.trim() : '';
  const rawBaseUrl = typeof obj.baseUrl === 'string' ? obj.baseUrl.trim() : '';
  const rawKey = typeof obj.apiKey === 'string' ? obj.apiKey.trim() : '';

  const effectiveKey = obj.clearApiKey
    ? ''
    : rawKey && !rawKey.includes('****')
      ? rawKey
      : rawKey.includes('****')
        ? existing?.apiKey || ''
        : '';

  const safeBaseUrl = rawBaseUrl ? validateAiBaseUrlSync(rawBaseUrl, { allowPrivate }) : '';
  if (!rawModel && !safeBaseUrl && !effectiveKey) return undefined;
  return {
    ...(safeBaseUrl ? { baseUrl: safeBaseUrl } : {}),
    ...(rawModel ? { model: rawModel } : {}),
    ...(effectiveKey ? { apiKey: effectiveKey } : {}),
  };
}

function computeDualModelAvailable(
  role: UserRole,
  personalAi: UserSettings['aiConfig'] | undefined,
  sysAi: Awaited<ReturnType<typeof getSystemAIConfig>>
): boolean {
  if (personalAi?.apiKey && personalAi.apiKey.trim()) {
    return isDualModelConfigured(personalAi);
  }
  if (!computeSystemAiVisible(role, sysAi)) return false;
  return isDualModelConfigured(sysAi);
}

function toPublicUser(
  row: UserDbRow,
  sysAi: Awaited<ReturnType<typeof getSystemAIConfig>>
): PublicUser {
  const settings = row.settings || { removeAfterCorrectCount: 3, autoNextOnCorrect: true };
  const personalAi = settings.aiConfig;
  const hasPersonalAiKey = Boolean(personalAi?.apiKey && personalAi.apiKey.trim());
  const maskedPlanner = maskRoleEndpoint(personalAi?.importPlanner);
  const maskedExecutor = maskRoleEndpoint(personalAi?.importExecutor);

  const visibleEmail =
    row.email && row.email.endsWith('@noemail.invalid') ? '' : row.email;

  return {
    id: row.id,
    username: row.username,
    email: visibleEmail,
    nickname: sanitizeDisplayName(row.nickname, row.username),
    role: row.role,
    isDisabled: Boolean(row.is_disabled),
    lastActiveAt: row.last_active_at ? new Date(row.last_active_at).toISOString() : null,
    totalActiveSeconds: Number(row.total_active_seconds ?? 0),
    settings: {
      removeAfterCorrectCount: Number(settings.removeAfterCorrectCount ?? 3) || 3,
      autoNextOnCorrect: settings.autoNextOnCorrect !== false,
      autoNextDelayMs: clampNumber(settings.autoNextDelayMs, 150, 2500, 650),
      switchAnimationMs: clampNumber(settings.switchAnimationMs, 0, 600, 260),
      emailNotificationsEnabled: Boolean(settings.emailNotificationsEnabled),
      aiConfig: personalAi
        ? {
            baseUrl: personalAi.baseUrl || 'https://api.deepseek.com/v1',
            model: personalAi.model || 'deepseek-chat',
            apiKey: maskApiKey(personalAi.apiKey || ''),
            ...(maskedPlanner ? { importPlanner: maskedPlanner } : {}),
            ...(maskedExecutor ? { importExecutor: maskedExecutor } : {}),
            ...(typeof personalAi.enableImportPlannerExecutor === 'boolean'
              ? { enableImportPlannerExecutor: personalAi.enableImportPlannerExecutor }
              : {}),
          }
        : undefined,
    },
    hasPersonalAiKey,
    systemAiAvailable: computeSystemAiVisible(row.role, sysAi),
    dualModelImportAvailable: computeDualModelAvailable(row.role, personalAi, sysAi),
    createdAt: new Date(row.created_at).toISOString(),
  };
}

/** 微信接口调用失败：status 会原样作为 HTTP 状态码返回给调用方 */
class WechatApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/**
 * 用 wx.login() 返回的 code 向微信换取 openid。
 * AppSecret 只在这里使用，绝不下发到小程序端。
 */
async function exchangeWechatCode(
  code: string,
  appid: string,
  secret: string
): Promise<{ openid: string }> {
  const url = new URL('https://api.weixin.qq.com/sns/jscode2session');
  url.searchParams.set('appid', appid);
  url.searchParams.set('secret', secret);
  url.searchParams.set('js_code', code);
  url.searchParams.set('grant_type', 'authorization_code');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  let payload: Record<string, unknown>;
  try {
    const response = await fetch(url.toString(), { signal: controller.signal });
    if (!response.ok) {
      throw new WechatApiError(502, '微信接口暂不可用，请稍后重试');
    }
    payload = (await response.json()) as Record<string, unknown>;
  } catch (err) {
    if (err instanceof WechatApiError) throw err;
    throw new WechatApiError(502, '无法连接微信接口，请检查服务器出网与网络');
  } finally {
    clearTimeout(timer);
  }

  if (payload.errcode) {
    // 40029 code 无效 / 40163 code 已被用过：提示小程序重新 wx.login()
    if (payload.errcode === 40029 || payload.errcode === 40163) {
      throw new WechatApiError(401, '微信登录凭证已失效，请重新尝试');
    }
    throw new WechatApiError(502, '微信登录失败（' + String(payload.errcode) + '），请稍后重试');
  }
  const openid = typeof payload.openid === 'string' ? payload.openid : '';
  if (!openid) {
    throw new WechatApiError(502, '微信未返回 openid，请稍后重试');
  }
  return { openid };
}

/** 首次微信登录时给 users 表三个 NOT NULL 字段生成稳定的占位值 */
function buildWechatPlaceholder(openid: string): { username: string; email: string } {
  const suffix = crypto.createHash('sha256').update(openid).digest('hex').slice(0, 16);
  return {
    username: 'wx_' + suffix,
    email: 'wx_' + suffix + '@wechat.invalid',
  };
}

export function createAuthRouter(db: DbClient): Router {
  const router = Router();
  const { requireAuth, requireAdmin } = createAuthMiddlewares(db);
  const loginLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 25,
    keyPrefix: 'auth:login',
    message: '登录尝试过于频繁，请 15 分钟后再试',
  });
  const registerLimiter = createRateLimiter({
    windowMs: 60 * 60 * 1000,
    max: 15,
    keyPrefix: 'auth:register',
    message: '注册请求过于频繁，请稍后再试',
  });
  const wechatLoginLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 30,
    keyPrefix: 'auth:wechat-login',
    message: '微信登录尝试过于频繁，请 15 分钟后再试',
  });
  const emailCodeLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 15,
    keyPrefix: 'auth:email-code',
    message: '请求验证码过于频繁，请 15 分钟后再试',
  });
  const loginLockGuard = createLoginBruteForceGuard({
    maxFailures: 10,
    windowMs: 15 * 60 * 1000,
    lockoutMs: 5 * 60 * 1000,
  });

  router.get('/bootstrap-status', async (_req, res) => {
    try {
      const [{ rows }, policy, emailEnabled] = await Promise.all([
        db.query<{ cnt: string | number }>('SELECT COUNT(*) AS cnt FROM users'),
        getSystemPolicy(db),
        isMailEnabled(db),
      ]);
      const needsSetup = Number(rows[0]?.cnt ?? 0) === 0;
      const cfg = getAppConfig();
      res.json({
        needsSetup,
        allowRegistration: needsSetup ? true : policy.allowRegistration,
        allowWechatAutoRegister: needsSetup ? true : policy.allowWechatAutoRegister,
        // 小程序据此决定是否显示「微信一键登录」按钮，避免展示一个必然失败的入口
        wechatLoginEnabled: Boolean(cfg.wechatAppId && cfg.wechatAppSecret),
        emailEnabled,
        requireEmailVerificationOnRegister: needsSetup
          ? false
          : Boolean(policy.requireEmailVerificationOnRegister && emailEnabled),
        examResultEmailNotificationsEnabled: needsSetup
          ? false
          : Boolean(policy.enableExamResultEmailNotifications && emailEnabled),
      });
    } catch (err) {
      console.error('[bootstrap-status]', err);
      res.status(500).json({ error: '检查初始化状态失败' });
    }
  });

  router.post('/email-code/send', emailCodeLimiter, async (req, res) => {
    try {
      const email = String(req.body?.email ?? '').trim().toLowerCase();
      const rawPurpose = String(req.body?.purpose ?? '').trim();
      const purpose: EmailCodePurpose | null =
        rawPurpose === 'register' || rawPurpose === 'reset_password' || rawPurpose === 'bind_email'
          ? rawPurpose
          : null;

      if (!purpose) {
        res.status(400).json({ error: '无效的验证码用途（需为 register、reset_password 或 bind_email）' });
        return;
      }
      if (!isDeliverableEmail(email)) {
        res.status(400).json({ error: '请输入真实有效的邮箱地址' });
        return;
      }

      if (purpose === 'register' || purpose === 'bind_email') {
        if (purpose === 'register') {
          const [{ rows: countRows }, policy] = await Promise.all([
            db.query<{ cnt: string | number }>('SELECT COUNT(*) AS cnt FROM users'),
            getSystemPolicy(db),
          ]);
          if (Number(countRows[0]?.cnt ?? 0) > 0 && !policy.allowRegistration) {
            res.status(403).json({ error: '系统已关闭自助注册，请联系管理员开通账号' });
            return;
          }
        }
        const { rows: dupRows } = await db.query<{ id: string }>(
          'SELECT id FROM users WHERE email = $1 LIMIT 1',
          [email]
        );
        if (dupRows.length > 0) {
          res.status(409).json({
            error:
              purpose === 'bind_email'
                ? '该邮箱已被其他账号绑定，请更换邮箱'
                : '该邮箱已被注册，可直接登录或使用忘记密码',
          });
          return;
        }
      } else {
        const { rows: userRows } = await db.query<{ id: string; is_disabled?: boolean }>(
          'SELECT id, is_disabled FROM users WHERE email = $1 LIMIT 1',
          [email]
        );
        if (userRows.length === 0) {
          res.status(404).json({ error: '该邮箱未注册账号，请核对邮箱或重新注册' });
          return;
        }
        if (userRows[0].is_disabled) {
          res.status(403).json({ error: '该账号已被禁用，请联系管理员处理' });
          return;
        }
      }

      const issued = await issueEmailVerificationCode(db, {
        email,
        purpose,
        requestIp: req.ip || '',
      });
      res.json({
        ok: true,
        cooldownSeconds: issued.cooldownSeconds,
        expiresInMinutes: issued.expiresInMinutes,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '发送验证码失败';
      const status = msg.includes('频繁') || msg.includes('上限')
        ? 429
        : msg.includes('尚未启用')
          ? 503
          : 400;
      res.status(status).json({ error: msg });
    }
  });

  router.post('/password/reset', loginLimiter, async (req, res) => {
    try {
      const email = String(req.body?.email ?? '').trim().toLowerCase();
      const code = String(req.body?.code ?? req.body?.emailCode ?? '').trim();
      const newPassword = String(req.body?.newPassword ?? req.body?.password ?? '');

      if (
        !email ||
        !email.includes('@') ||
        email.endsWith('@wechat.invalid') ||
        email.endsWith('@noemail.invalid')
      ) {
        res.status(400).json({ error: '请输入有效的邮箱地址' });
        return;
      }
      if (newPassword.length < 6) {
        res.status(400).json({ error: '新密码长度不能少于 6 位' });
        return;
      }

      const { rows } = await db.query<{ id: string; is_disabled?: boolean }>(
        'SELECT id, is_disabled FROM users WHERE email = $1 LIMIT 1',
        [email]
      );
      if (rows.length === 0) {
        res.status(404).json({ error: '该邮箱未注册账号' });
        return;
      }
      if (rows[0].is_disabled) {
        res.status(403).json({ error: '该账号已被禁用，请联系管理员处理' });
        return;
      }

      const verified = await verifyAndConsumeEmailCode(db, {
        email,
        purpose: 'reset_password',
        code,
      });
      if (!verified.ok) {
        res.status(400).json({ error: verified.error });
        return;
      }

      const passwordHash = await bcrypt.hash(newPassword, 10);
      await db.query('UPDATE users SET password_hash = $1 WHERE id = $2', [passwordHash, rows[0].id]);
      res.json({ ok: true });
    } catch (err) {
      console.error('[password reset]', err);
      res.status(500).json({ error: '重置密码失败，请稍后重试' });
    }
  });

  router.post('/register', registerLimiter, async (req, res) => {
    try {
      const { rows: countRows } = await db.query<{ cnt: string | number }>('SELECT COUNT(*) AS cnt FROM users');
      const existingUsers = Number(countRows[0]?.cnt ?? 0);
      let requireEmailCode = false;
      if (existingUsers > 0) {
        const [policy, mailEnabled] = await Promise.all([getSystemPolicy(db), isMailEnabled(db)]);
        if (!policy.allowRegistration) {
          res.status(403).json({ error: '系统已关闭自助注册，请联系管理员开通账号' });
          return;
        }
        requireEmailCode = Boolean(policy.requireEmailVerificationOnRegister && mailEnabled);
      }

      const username = String(req.body?.username ?? '').trim();
      const rawEmail = String(req.body?.email ?? '').trim().toLowerCase();
      const password = String(req.body?.password ?? '');
      const emailCode = String(req.body?.emailCode ?? '').trim();
      const nickname = sanitizeDisplayName(req.body?.nickname, username);

      if (!/^[a-zA-Z0-9_\-]{3,32}$/.test(username)) {
        res.status(400).json({ error: '用户名需为 3~32 位字母、数字、下划线或短横线' });
        return;
      }
      if (
        rawEmail &&
        (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail) ||
          rawEmail.endsWith('@wechat.invalid') ||
          rawEmail.endsWith('@noemail.invalid'))
      ) {
        res.status(400).json({ error: '若填写邮箱，请输入真实有效的邮箱地址' });
        return;
      }
      if (requireEmailCode && !rawEmail) {
        res.status(400).json({ error: '当前系统已开启注册邮箱验证，请先填写邮箱并获取验证码' });
        return;
      }
      if (password.length < 6) {
        res.status(400).json({ error: '密码长度不能少于 6 位' });
        return;
      }

      const emailToStore = rawEmail || `noemail_${crypto.randomBytes(8).toString('hex')}@noemail.invalid`;

      const { rows: dupRows } = await db.query<{ id: string }>(
        rawEmail
          ? 'SELECT id FROM users WHERE username = $1 OR email = $2'
          : 'SELECT id FROM users WHERE username = $1',
        rawEmail ? [username, rawEmail] : [username]
      );
      if (dupRows.length > 0) {
        res.status(409).json({ error: rawEmail ? '用户名或邮箱已被注册' : '用户名已被占用' });
        return;
      }

      if (requireEmailCode) {
        const verified = await verifyAndConsumeEmailCode(db, {
          email: rawEmail,
          purpose: 'register',
          code: emailCode,
        });
        if (!verified.ok) {
          res.status(400).json({ error: verified.error });
          return;
        }
      }

      const role: UserRole = existingUsers === 0 ? 'admin' : 'member';
      const passwordHash = await bcrypt.hash(password, 10);

      const { rows: inserted } = await db.query<UserDbRow>(
        `INSERT INTO users (username, email, password_hash, nickname, role, settings, last_active_at)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, NOW())
         RETURNING *`,
        [
          username,
          emailToStore,
          passwordHash,
          nickname,
          role,
          JSON.stringify({ removeAfterCorrectCount: 3, autoNextOnCorrect: true }),
        ]
      );

      const sysAi = await getSystemAIConfig(db);
      const user = toPublicUser(inserted[0], sysAi);
      const token = signAuthToken({ userId: user.id, username: user.username, role: user.role });

      res.status(201).json({ token, user });
    } catch (err) {
      console.error('[register]', err);
      res.status(500).json({ error: '注册失败，请稍后重试' });
    }
  });

  router.post('/login', loginLimiter, async (req, res) => {
    try {
      const account = String(req.body?.account ?? req.body?.username ?? '').trim();
      const password = String(req.body?.password ?? '');
      if (!account || !password) {
        res.status(400).json({ error: '请输入账号和密码' });
        return;
      }

      const clientIp = req.ip || req.socket.remoteAddress || '';
      const lockState = loginLockGuard.checkLocked(account, clientIp);
      if (lockState.locked) {
        res.setHeader('Retry-After', String(lockState.retryAfterSec));
        res.status(429).json({
          error: `密码连续错误次数过多，账号已被临时保护，请 ${Math.ceil(lockState.retryAfterSec / 60)} 分钟后再试`,
        });
        return;
      }

      const { rows } = await db.query<UserDbRow>(
        'SELECT * FROM users WHERE username = $1 OR email = $2 LIMIT 1',
        [account, account.toLowerCase()]
      );
      if (rows.length === 0) {
        const failRes = loginLockGuard.recordFailure(account, clientIp);
        if (failRes.lockedNow) {
          void recordSecurityEvent(db, {
            eventType: 'login_lockout',
            severity: 'warn',
            clientIp,
            path: '/api/auth/login',
            method: 'POST',
            detail: `账号 "${account}" 连续登录失败 ${failRes.failCount} 次，已临时锁定 5 分钟`,
          });
        }
        res.status(401).json({ error: '账号或密码错误' });
        return;
      }

      const row = rows[0];
      const ok = await bcrypt.compare(password, row.password_hash);
      if (!ok) {
        const failRes = loginLockGuard.recordFailure(account, clientIp);
        if (failRes.lockedNow) {
          void recordSecurityEvent(db, {
            eventType: 'login_lockout',
            severity: 'warn',
            userId: row.id,
            clientIp,
            path: '/api/auth/login',
            method: 'POST',
            detail: `账号 "${account}" 连续密码错误 ${failRes.failCount} 次，已临时锁定 5 分钟`,
          });
        }
        res.status(401).json({ error: '账号或密码错误' });
        return;
      }

      if (row.is_disabled) {
        res.status(403).json({ error: '该账号已被管理员禁用，请联系系统管理员' });
        return;
      }

      loginLockGuard.clearSuccess(account, clientIp);
      await db.query('UPDATE users SET last_active_at = NOW() WHERE id = $1', [row.id]);
      row.last_active_at = new Date().toISOString();

      const sysAi = await getSystemAIConfig(db);
      const user = toPublicUser(row, sysAi);
      const token = signAuthToken({ userId: user.id, username: user.username, role: user.role });

      res.json({ token, user });
    } catch (err) {
      console.error('[login]', err);
      res.status(500).json({ error: '登录失败，请稍后重试' });
    }
  });

  /**
   * 微信小程序一键登录：wx.login() -> code -> jscode2session -> openid。
   * 已绑定的 openid 直接签发 JWT；首次登录按系统注册策略自动创建账号。
   * 响应结构与 /api/auth/login 一致，额外返回 isNewUser。
   */
  router.post('/wechat-login', wechatLoginLimiter, async (req, res) => {
    try {
      const cfg = getAppConfig();
      if (!cfg.wechatAppId || !cfg.wechatAppSecret) {
        res.status(501).json({ error: '服务器尚未配置微信登录（WECHAT_APPID / WECHAT_APPSECRET）' });
        return;
      }

      const code = String(req.body?.code ?? '').trim();
      if (!code) {
        res.status(400).json({ error: '缺少微信登录凭证 code' });
        return;
      }

      const { openid } = await exchangeWechatCode(code, cfg.wechatAppId, cfg.wechatAppSecret);
      const { rows } = await db.query<UserDbRow>(
        'SELECT * FROM users WHERE wechat_openid = $1 LIMIT 1',
        [openid]
      );

      let row = rows[0];
      let isNewUser = false;

      if (!row) {
        const { rows: countRows } = await db.query<{ cnt: string | number }>(
          'SELECT COUNT(*) AS cnt FROM users'
        );
        const existingUsers = Number(countRows[0]?.cnt ?? 0);
        if (existingUsers > 0) {
          const policy = await getSystemPolicy(db);
          if (!policy.allowWechatAutoRegister) {
            res.status(403).json({ error: '系统已关闭微信自动建号，请联系管理员开通账号' });
            return;
          }
        }

        const placeholder = buildWechatPlaceholder(openid);
        const passwordHash = await bcrypt.hash(crypto.randomBytes(24).toString('hex'), 10);
        const role: UserRole = existingUsers === 0 ? 'admin' : 'member';

        const { rows: inserted } = await db.query<UserDbRow>(
          `INSERT INTO users (username, email, password_hash, nickname, role, settings, wechat_openid, last_active_at)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, NOW())
           ON CONFLICT (wechat_openid) WHERE wechat_openid IS NOT NULL DO NOTHING
           RETURNING *`,
          [
            placeholder.username,
            placeholder.email,
            passwordHash,
            '微信用户',
            role,
            JSON.stringify({ removeAfterCorrectCount: 3, autoNextOnCorrect: true }),
            openid,
          ]
        );
        if (inserted[0]) {
          row = inserted[0];
          isNewUser = true;
        } else {
          const { rows: conflicted } = await db.query<UserDbRow>(
            'SELECT * FROM users WHERE wechat_openid = $1 LIMIT 1',
            [openid]
          );
          row = conflicted[0];
          isNewUser = false;
        }
      }

      if (!row) {
        res.status(500).json({ error: '微信登录失败，请稍后重试' });
        return;
      }
      if (row.is_disabled) {
        res.status(403).json({ error: '该账号已被管理员禁用，请联系系统管理员' });
        return;
      }

      await db.query('UPDATE users SET last_active_at = NOW() WHERE id = $1', [row.id]);
      row.last_active_at = new Date().toISOString();

      const sysAi = await getSystemAIConfig(db);
      const user = toPublicUser(row, sysAi);
      const token = signAuthToken({ userId: user.id, username: user.username, role: user.role });
      res.json({ token, user, isNewUser });
    } catch (err) {
      if (err instanceof WechatApiError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('[wechat-login]', err);
      res.status(500).json({ error: '微信登录失败，请稍后重试' });
    }
  });

  router.post('/heartbeat', requireAuth, async (req, res) => {
    try {
      const userId = req.user!.userId;
      const usageDate = getChinaDateString();
      const clientEventId = String(req.body?.clientEventId ?? '').trim().slice(0, 80);
      const isDuplicate = clientEventId ? checkAndMarkHeartbeatEvent(userId, clientEventId) : false;

      let totalDelta = 0;
      let practiceDelta = 0;
      let examDelta = 0;

      if (!isDuplicate) {
        const rawBuckets = req.body?.buckets;
        if (rawBuckets && typeof rawBuckets === 'object' && !Array.isArray(rawBuckets)) {
          const b = rawBuckets as Record<string, unknown>;
          const clampBucket = (v: unknown) => {
            const n = Number(v ?? 0);
            return Number.isFinite(n) && n > 0 ? Math.min(180, Math.round(n)) : 0;
          };
          const generalSec = clampBucket(b.general);
          practiceDelta = clampBucket(b.practice);
          examDelta = clampBucket(b.exam);
          totalDelta = Math.min(180, generalSec + practiceDelta + examDelta);
          if (totalDelta > 0 && practiceDelta + examDelta > totalDelta) {
            const scale = totalDelta / (practiceDelta + examDelta);
            practiceDelta = Math.floor(practiceDelta * scale);
            examDelta = Math.min(totalDelta - practiceDelta, Math.floor(examDelta * scale));
          }
        } else {
          const rawDelta = req.body?.deltaSeconds;
          const numDelta = rawDelta !== undefined ? Number(rawDelta) : NaN;
          totalDelta = Number.isFinite(numDelta)
            ? Math.min(180, Math.max(0, Math.round(numDelta)))
            : 30;
          const rawMode = String(req.body?.mode ?? 'general').trim();
          if (rawMode === 'practice') practiceDelta = totalDelta;
          else if (rawMode === 'exam') examDelta = totalDelta;
        }
      }

      const cleanPath = String(req.body?.path ?? '').trim().slice(0, 120);

      if (totalDelta > 0) {
        await db.query(
          `INSERT INTO user_usage_daily (
             user_id, usage_date, active_seconds, practice_seconds, exam_seconds, heartbeat_count, last_path, updated_at
           )
           VALUES ($1, $2, $3, $4, $5, 1, $6, NOW())
           ON CONFLICT (user_id, usage_date) DO UPDATE SET
             active_seconds = user_usage_daily.active_seconds + EXCLUDED.active_seconds,
             practice_seconds = user_usage_daily.practice_seconds + EXCLUDED.practice_seconds,
             exam_seconds = user_usage_daily.exam_seconds + EXCLUDED.exam_seconds,
             heartbeat_count = user_usage_daily.heartbeat_count + 1,
             last_path = CASE WHEN EXCLUDED.last_path <> '' THEN EXCLUDED.last_path ELSE user_usage_daily.last_path END,
             updated_at = NOW()`,
          [userId, usageDate, totalDelta, practiceDelta, examDelta, cleanPath]
        );

        await db.query(
          `UPDATE users
           SET total_active_seconds = COALESCE(total_active_seconds, 0) + $1,
               last_active_at = NOW()
           WHERE id = $2`,
          [totalDelta, userId]
        );
      }

      const [dailyRes, userRes, sharedBankUpdateCount] = await Promise.all([
        db.query<{
          active_seconds: number | string;
          practice_seconds: number | string;
          exam_seconds: number | string;
        }>(
          `SELECT active_seconds, practice_seconds, exam_seconds
           FROM user_usage_daily
           WHERE user_id = $1 AND usage_date = $2
           LIMIT 1`,
          [userId, usageDate]
        ),
        db.query<{ total_active_seconds: number | string }>(
          'SELECT COALESCE(total_active_seconds, 0) AS total_active_seconds FROM users WHERE id = $1',
          [userId]
        ),
        countSharedBankUpdates(db, userId),
      ]);

      const d = dailyRes.rows[0];
      res.json({
        ok: true,
        usageDate,
        addedSeconds: totalDelta,
        deduplicated: isDuplicate,
        todayActiveSeconds: Number(d?.active_seconds ?? 0),
        todayPracticeSeconds: Number(d?.practice_seconds ?? 0),
        todayExamSeconds: Number(d?.exam_seconds ?? 0),
        totalActiveSeconds: Number(userRes.rows[0]?.total_active_seconds ?? 0),
        sharedBankUpdateCount,
      });
    } catch (err) {
      console.error('[heartbeat]', err);
      res.status(500).json({ error: '记录使用时长失败' });
    }
  });

  router.get('/me', requireAuth, async (req, res) => {
    try {
      const { rows } = await db.query<UserDbRow>('SELECT * FROM users WHERE id = $1', [req.user!.userId]);
      if (rows.length === 0) {
        res.status(404).json({ error: '用户不存在' });
        return;
      }
      const usageDate = getChinaDateString();
      const [sysAi, dailyRes] = await Promise.all([
        getSystemAIConfig(db),
        db.query<{ active_seconds: number | string; practice_seconds: number | string }>(
          `SELECT active_seconds, practice_seconds
           FROM user_usage_daily
           WHERE user_id = $1 AND usage_date = $2
           LIMIT 1`,
          [req.user!.userId, usageDate]
        ),
      ]);
      const publicUser = toPublicUser(rows[0], sysAi);
      publicUser.todayActiveSeconds = Number(dailyRes.rows[0]?.active_seconds ?? 0);
      publicUser.todayPracticeSeconds = Number(dailyRes.rows[0]?.practice_seconds ?? 0);
      res.json({ user: publicUser });
    } catch (err) {
      console.error('[me]', err);
      res.status(500).json({ error: '获取用户信息失败' });
    }
  });

  router.put('/settings', requireAuth, async (req, res) => {
    try {
      const { rows } = await db.query<UserDbRow>('SELECT * FROM users WHERE id = $1', [req.user!.userId]);
      if (rows.length === 0) {
        res.status(404).json({ error: '用户不存在' });
        return;
      }
      const current = rows[0];
      const existingSettings: UserSettings = current.settings || {
        removeAfterCorrectCount: 3,
        autoNextOnCorrect: true,
      };

      const currentNickname = sanitizeDisplayName(current.nickname, current.username);
      const nickname = isPresent(req.body?.nickname)
        ? sanitizeDisplayName(req.body.nickname, currentNickname)
        : currentNickname;
      const removeAfterCorrectCount = isPresent(req.body?.removeAfterCorrectCount)
        ? Math.min(20, Math.max(1, Number(req.body.removeAfterCorrectCount) || 3))
        : existingSettings.removeAfterCorrectCount;
      const autoNextOnCorrect = isPresent(req.body?.autoNextOnCorrect)
        ? Boolean(req.body.autoNextOnCorrect)
        : existingSettings.autoNextOnCorrect;
      const autoNextDelayMs = isPresent(req.body?.autoNextDelayMs)
        ? clampNumber(req.body.autoNextDelayMs, 150, 2500, 650)
        : clampNumber(existingSettings.autoNextDelayMs, 150, 2500, 650);
      const switchAnimationMs = isPresent(req.body?.switchAnimationMs)
        ? clampNumber(req.body.switchAnimationMs, 0, 600, 260)
        : clampNumber(existingSettings.switchAnimationMs, 0, 600, 260);
      const emailNotificationsEnabled = isPresent(req.body?.emailNotificationsEnabled)
        ? Boolean(req.body.emailNotificationsEnabled)
        : Boolean(existingSettings.emailNotificationsEnabled);

      let nextAiConfig = existingSettings.aiConfig;
      if (req.body?.clearPersonalAiKey) {
        nextAiConfig = undefined;
      } else if (req.body?.aiConfig && typeof req.body.aiConfig === 'object') {
        const incoming = req.body.aiConfig as {
          baseUrl?: string;
          apiKey?: string;
          model?: string;
          importPlanner?: unknown;
          importExecutor?: unknown;
          enableImportPlannerExecutor?: unknown;
        };
        const rawKey = typeof incoming.apiKey === 'string' ? incoming.apiKey.trim() : '';
        // 如果传入的是脱敏字符串（包含 ****），保留原有真实 key
        const effectiveKey =
          rawKey && !rawKey.includes('****') ? rawKey : existingSettings.aiConfig?.apiKey || '';
        const rawBaseUrl = (
          incoming.baseUrl ||
          existingSettings.aiConfig?.baseUrl ||
          'https://api.deepseek.com/v1'
        ).trim();
        let safeBaseUrl = rawBaseUrl;
        let nextPlanner: AiRoleEndpointConfig | undefined = existingSettings.aiConfig?.importPlanner;
        let nextExecutor: AiRoleEndpointConfig | undefined = existingSettings.aiConfig?.importExecutor;
        try {
          const allowPrivate = req.user!.role === 'admin';
          safeBaseUrl = validateAiBaseUrlSync(rawBaseUrl, { allowPrivate });
          if (Object.prototype.hasOwnProperty.call(incoming, 'importPlanner')) {
            nextPlanner = sanitizeRoleEndpointConfig(
              incoming.importPlanner,
              existingSettings.aiConfig?.importPlanner,
              allowPrivate
            );
          }
          if (Object.prototype.hasOwnProperty.call(incoming, 'importExecutor')) {
            nextExecutor = sanitizeRoleEndpointConfig(
              incoming.importExecutor,
              existingSettings.aiConfig?.importExecutor,
              allowPrivate
            );
          }
        } catch (err) {
          res.status(400).json({
            error: err instanceof Error ? err.message : '个人 AI Base URL 不合法',
          });
          return;
        }
        const nextEnableDual = isPresent(incoming.enableImportPlannerExecutor)
          ? Boolean(incoming.enableImportPlannerExecutor)
          : existingSettings.aiConfig?.enableImportPlannerExecutor;
        nextAiConfig = {
          baseUrl: safeBaseUrl,
          model: (incoming.model || existingSettings.aiConfig?.model || 'deepseek-chat').trim(),
          apiKey: effectiveKey,
          ...(nextPlanner ? { importPlanner: nextPlanner } : {}),
          ...(nextExecutor ? { importExecutor: nextExecutor } : {}),
          ...(typeof nextEnableDual === 'boolean'
            ? { enableImportPlannerExecutor: nextEnableDual }
            : {}),
        };
      }

      const nextSettings: UserSettings = {
        removeAfterCorrectCount,
        autoNextOnCorrect,
        autoNextDelayMs,
        switchAnimationMs,
        emailNotificationsEnabled,
        ...(nextAiConfig ? { aiConfig: nextAiConfig } : {}),
      };

      const { rows: updated } = await db.query<UserDbRow>(
        `UPDATE users SET nickname = $1, settings = $2::jsonb WHERE id = $3 RETURNING *`,
        [nickname, JSON.stringify(nextSettings), current.id]
      );

      const sysAi = await getSystemAIConfig(db);
      res.json({ user: toPublicUser(updated[0], sysAi) });
    } catch (err) {
      console.error('[update settings]', err);
      res.status(500).json({ error: '保存设置失败' });
    }
  });

  router.put('/password', requireAuth, async (req, res) => {
    try {
      const oldPassword = String(req.body?.oldPassword ?? '');
      const newPassword = String(req.body?.newPassword ?? '');
      if (newPassword.length < 6) {
        res.status(400).json({ error: '新密码长度不能少于 6 位' });
        return;
      }
      const { rows } = await db.query<UserDbRow>('SELECT * FROM users WHERE id = $1', [req.user!.userId]);
      if (rows.length === 0) {
        res.status(404).json({ error: '用户不存在' });
        return;
      }
      const ok = await bcrypt.compare(oldPassword, rows[0].password_hash);
      if (!ok) {
        res.status(400).json({ error: '原密码不正确' });
        return;
      }
      const hash = await bcrypt.hash(newPassword, 10);
      await db.query('UPDATE users SET password_hash = $1 WHERE id = $2', [hash, rows[0].id]);
      res.json({ ok: true });
    } catch (err) {
      console.error('[change password]', err);
      res.status(500).json({ error: '修改密码失败' });
    }
  });

  router.put('/email', requireAuth, async (req, res) => {
    try {
      const email = String(req.body?.email ?? '').trim().toLowerCase();
      const code = String(req.body?.emailCode ?? req.body?.code ?? '').trim();

      if (!isDeliverableEmail(email)) {
        res.status(400).json({ error: '请输入真实有效的邮箱地址' });
        return;
      }

      const { rows: dupRows } = await db.query<{ id: string }>(
        'SELECT id FROM users WHERE email = $1 AND id <> $2 LIMIT 1',
        [email, req.user!.userId]
      );
      if (dupRows.length > 0) {
        res.status(409).json({ error: '该邮箱已被其他账号绑定' });
        return;
      }

      const verified = await verifyAndConsumeEmailCode(db, {
        email,
        purpose: 'bind_email',
        code,
      });
      if (!verified.ok) {
        res.status(400).json({ error: verified.error });
        return;
      }

      const { rows: updated } = await db.query<UserDbRow>(
        'UPDATE users SET email = $1 WHERE id = $2 RETURNING *',
        [email, req.user!.userId]
      );
      if (updated.length === 0) {
        res.status(404).json({ error: '用户不存在' });
        return;
      }
      const sysAi = await getSystemAIConfig(db);
      res.json({ ok: true, user: toPublicUser(updated[0], sysAi) });
    } catch (err) {
      console.error('[bind email]', err);
      res.status(500).json({ error: '绑定邮箱失败，请稍后重试' });
    }
  });

  router.get('/admin/ai-config', requireAuth, requireAdmin, async (_req, res) => {
    try {
      const cfg = await getSystemAIConfig(db);
      res.json({
        aiConfig: {
          baseUrl: cfg.baseUrl,
          model: cfg.model,
          apiKey: maskApiKey(cfg.apiKey),
          hasApiKey: Boolean(cfg.apiKey),
          allowMemberUseSystemKey: cfg.allowMemberUseSystemKey !== false,
          importPlanner: maskRoleEndpoint(cfg.importPlanner),
          importExecutor: maskRoleEndpoint(cfg.importExecutor),
          enableImportPlannerExecutor: Boolean(cfg.enableImportPlannerExecutor),
          dualModelConfigured: isDualModelConfigured(cfg),
        },
      });
    } catch (err) {
      console.error('[admin get ai config]', err);
      res.status(500).json({ error: '获取系统 AI 配置失败' });
    }
  });

  router.put('/admin/ai-config', requireAuth, requireAdmin, async (req, res) => {
    try {
      const current = await getSystemAIConfig(db);
      const rawKey = String(req.body?.apiKey ?? '').trim();
      const nextKey = req.body?.clearApiKey
        ? ''
        : rawKey && !rawKey.includes('****')
          ? rawKey
          : current.apiKey;

      const rawBaseUrl = String(
        req.body?.baseUrl || current.baseUrl || 'https://api.deepseek.com/v1'
      ).trim();
      let safeBaseUrl = rawBaseUrl;
      let nextPlanner: AiRoleEndpointConfig | undefined = current.importPlanner;
      let nextExecutor: AiRoleEndpointConfig | undefined = current.importExecutor;
      try {
        safeBaseUrl = validateAiBaseUrlSync(rawBaseUrl, { allowPrivate: true });
        if (Object.prototype.hasOwnProperty.call(req.body || {}, 'importPlanner')) {
          nextPlanner = sanitizeRoleEndpointConfig(
            req.body?.importPlanner,
            current.importPlanner,
            true
          );
        }
        if (Object.prototype.hasOwnProperty.call(req.body || {}, 'importExecutor')) {
          nextExecutor = sanitizeRoleEndpointConfig(
            req.body?.importExecutor,
            current.importExecutor,
            true
          );
        }
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : '全局 AI Base URL 不合法',
        });
        return;
      }

      const nextEnableDual = isPresent(req.body?.enableImportPlannerExecutor)
        ? Boolean(req.body.enableImportPlannerExecutor)
        : current.enableImportPlannerExecutor;

      const nextCfg = {
        baseUrl: safeBaseUrl,
        model: String(req.body?.model || current.model || 'deepseek-chat').trim(),
        apiKey: nextKey,
        allowMemberUseSystemKey: isPresent(req.body?.allowMemberUseSystemKey)
          ? Boolean(req.body.allowMemberUseSystemKey)
          : current.allowMemberUseSystemKey !== false,
        ...(nextPlanner ? { importPlanner: nextPlanner } : {}),
        ...(nextExecutor ? { importExecutor: nextExecutor } : {}),
        ...(typeof nextEnableDual === 'boolean'
          ? { enableImportPlannerExecutor: nextEnableDual }
          : {}),
      };

      await db.query(
        `INSERT INTO system_settings (key, value, updated_at)
         VALUES ('ai_config', $1::jsonb, NOW())
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
        [JSON.stringify(nextCfg)]
      );

      res.json({
        aiConfig: {
          baseUrl: nextCfg.baseUrl,
          model: nextCfg.model,
          apiKey: maskApiKey(nextCfg.apiKey),
          hasApiKey: Boolean(nextCfg.apiKey),
          allowMemberUseSystemKey: nextCfg.allowMemberUseSystemKey,
          importPlanner: maskRoleEndpoint(nextCfg.importPlanner),
          importExecutor: maskRoleEndpoint(nextCfg.importExecutor),
          enableImportPlannerExecutor: Boolean(nextCfg.enableImportPlannerExecutor),
          dualModelConfigured: isDualModelConfigured(nextCfg),
        },
      });
    } catch (err) {
      console.error('[admin put ai config]', err);
      res.status(500).json({ error: '更新系统 AI 配置失败' });
    }
  });

  return router;
}
