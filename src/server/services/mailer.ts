import crypto from 'node:crypto';
import nodemailer from 'nodemailer';
import type { DbClient } from '../db/client.js';
import { getAppConfig } from '../config.js';
import { maskApiKey } from './deepseek.js';
import type { ExamSubmissionItem, MailConfigView, MailProvider, UserSettings } from '../../shared/types.js';

const MAIL_CONFIG_SETTING_KEY = 'mail_config';
const CODE_EXPIRES_MINUTES = 10;
const SEND_COOLDOWN_SECONDS = 60;
const DAILY_EMAIL_SEND_LIMIT = 20;
const MAX_VERIFY_ATTEMPTS = 5;

export type EmailCodePurpose = 'register' | 'reset_password' | 'bind_email';

export function isDeliverableEmail(email: string): boolean {
  const normalized = String(email || '').trim().toLowerCase();
  if (!normalized || normalized.length > 254 || normalized.includes('..')) {
    return false;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(normalized)) {
    return false;
  }
  const domain = normalized.split('@')[1] || '';
  if (
    domain.endsWith('.invalid') ||
    domain.endsWith('.local') ||
    domain.endsWith('.localhost') ||
    domain === 'localhost'
  ) {
    return false;
  }
  return true;
}

export interface EffectiveMailConfig {
  provider: MailProvider;
  fromName: string;
  fromEmail: string;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser: string;
  smtpPass: string;
  resendApiKey: string;
}

export interface SendMailPayload {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export type MailSenderFn = (
  cfg: EffectiveMailConfig,
  payload: SendMailPayload
) => Promise<{ messageId?: string }>;

let customMailSenderForTest: MailSenderFn | null = null;

export function setMailSenderForTesting(fn: MailSenderFn | null): void {
  customMailSenderForTest = fn;
}

function normalizeProvider(raw: unknown): MailProvider {
  const val = String(raw || '').trim().toLowerCase();
  if (val === 'smtp' || val === 'resend') return val;
  return 'disabled';
}

function getEnvDefaultMailConfig(): EffectiveMailConfig {
  const portRaw = Number(process.env.SMTP_PORT || 465);
  const port = Number.isFinite(portRaw) && portRaw > 0 && portRaw <= 65535 ? Math.round(portRaw) : 465;
  const secureEnv = String(process.env.SMTP_SECURE ?? '').trim().toLowerCase();
  const smtpSecure = secureEnv ? secureEnv === 'true' || secureEnv === '1' : port === 465;
  return {
    provider: normalizeProvider(process.env.MAIL_PROVIDER || 'disabled'),
    fromName: (process.env.MAIL_FROM_NAME || '棱题 · PrismQ').trim(),
    fromEmail: (process.env.MAIL_FROM_EMAIL || '').trim(),
    smtpHost: (process.env.SMTP_HOST || '').trim(),
    smtpPort: port,
    smtpSecure,
    smtpUser: (process.env.SMTP_USER || '').trim(),
    smtpPass: (process.env.SMTP_PASS || '').trim(),
    resendApiKey: (process.env.RESEND_API_KEY || '').trim(),
  };
}

export function isMailConfigReady(cfg: EffectiveMailConfig): boolean {
  if (cfg.provider === 'smtp') {
    const hasSender = Boolean(cfg.fromEmail || cfg.smtpUser);
    const authValid = !cfg.smtpUser || Boolean(cfg.smtpPass);
    return Boolean(cfg.smtpHost && hasSender && authValid);
  }
  if (cfg.provider === 'resend') {
    return Boolean(cfg.resendApiKey && cfg.fromEmail);
  }
  return false;
}

export async function getEffectiveMailConfig(db: DbClient): Promise<EffectiveMailConfig> {
  const envCfg = getEnvDefaultMailConfig();
  try {
    const { rows } = await db.query<{ value: Record<string, unknown> }>(
      `SELECT value FROM system_settings WHERE key = $1 LIMIT 1`,
      [MAIL_CONFIG_SETTING_KEY]
    );
    const stored = rows[0]?.value;
    if (!stored || typeof stored !== 'object') {
      return envCfg;
    }
    const portNum = Number(stored.smtpPort ?? envCfg.smtpPort);
    const smtpPort = Number.isFinite(portNum) && portNum > 0 && portNum <= 65535 ? Math.round(portNum) : envCfg.smtpPort;
    return {
      provider: normalizeProvider(stored.provider ?? envCfg.provider),
      fromName: String(stored.fromName ?? envCfg.fromName).trim() || '棱题 · PrismQ',
      fromEmail: String(stored.fromEmail ?? envCfg.fromEmail).trim(),
      smtpHost: String(stored.smtpHost ?? envCfg.smtpHost).trim(),
      smtpPort,
      smtpSecure: stored.smtpSecure !== undefined ? Boolean(stored.smtpSecure) : envCfg.smtpSecure,
      smtpUser: String(stored.smtpUser ?? envCfg.smtpUser).trim(),
      smtpPass: String(stored.smtpPass ?? envCfg.smtpPass).trim(),
      resendApiKey: String(stored.resendApiKey ?? envCfg.resendApiKey).trim(),
    };
  } catch {
    return envCfg;
  }
}

export async function getMaskedMailConfig(db: DbClient): Promise<MailConfigView> {
  const cfg = await getEffectiveMailConfig(db);
  return {
    provider: cfg.provider,
    fromName: cfg.fromName,
    fromEmail: cfg.fromEmail,
    smtpHost: cfg.smtpHost,
    smtpPort: cfg.smtpPort,
    smtpSecure: cfg.smtpSecure,
    smtpUser: cfg.smtpUser,
    smtpPassMasked: cfg.smtpPass ? maskApiKey(cfg.smtpPass) : '',
    hasSmtpPass: Boolean(cfg.smtpPass),
    resendApiKeyMasked: cfg.resendApiKey ? maskApiKey(cfg.resendApiKey) : '',
    hasResendApiKey: Boolean(cfg.resendApiKey),
    enabled: isMailConfigReady(cfg),
  };
}

export async function saveMailConfig(
  db: DbClient,
  patch: {
    provider?: MailProvider | string;
    fromName?: string;
    fromEmail?: string;
    smtpHost?: string;
    smtpPort?: number;
    smtpSecure?: boolean;
    smtpUser?: string;
    smtpPass?: string;
    clearSmtpPass?: boolean;
    resendApiKey?: string;
    clearResendApiKey?: boolean;
  }
): Promise<MailConfigView> {
  const current = await getEffectiveMailConfig(db);
  const provider = patch.provider !== undefined ? normalizeProvider(patch.provider) : current.provider;
  const fromName = patch.fromName !== undefined ? String(patch.fromName).trim() || '棱题 · PrismQ' : current.fromName;
  const fromEmail = patch.fromEmail !== undefined ? String(patch.fromEmail).trim() : current.fromEmail;
  const smtpHost = patch.smtpHost !== undefined ? String(patch.smtpHost).trim() : current.smtpHost;
  const rawPort = patch.smtpPort !== undefined ? Number(patch.smtpPort) : current.smtpPort;
  const smtpPort = Number.isFinite(rawPort) && rawPort > 0 && rawPort <= 65535 ? Math.round(rawPort) : 465;
  const smtpSecure = patch.smtpSecure !== undefined ? Boolean(patch.smtpSecure) : current.smtpSecure;
  const smtpUser = patch.smtpUser !== undefined ? String(patch.smtpUser).trim() : current.smtpUser;

  let smtpPass = current.smtpPass;
  if (patch.clearSmtpPass) {
    smtpPass = '';
  } else if (patch.smtpPass !== undefined && patch.smtpPass.trim()) {
    smtpPass = patch.smtpPass.trim();
  }

  let resendApiKey = current.resendApiKey;
  if (patch.clearResendApiKey) {
    resendApiKey = '';
  } else if (patch.resendApiKey !== undefined && patch.resendApiKey.trim()) {
    resendApiKey = patch.resendApiKey.trim();
  }

  const next: EffectiveMailConfig = {
    provider,
    fromName,
    fromEmail,
    smtpHost,
    smtpPort,
    smtpSecure,
    smtpUser,
    smtpPass,
    resendApiKey,
  };

  if (next.provider === 'smtp') {
    if (!next.smtpHost) {
      throw new Error('启用 SMTP 发信时，SMTP 主机不能为空');
    }
    if (!next.fromEmail && !next.smtpUser) {
      throw new Error('启用 SMTP 发信时，请填写发件人邮箱或 SMTP 账号');
    }
    if (next.smtpUser && !next.smtpPass) {
      throw new Error('填写了 SMTP 账号时，密码/授权码不能为空');
    }
    if (!next.fromEmail) {
      next.fromEmail = next.smtpUser;
    }
  } else if (next.provider === 'resend') {
    if (!next.resendApiKey || !next.fromEmail) {
      throw new Error('启用 Resend 发信时，API Key 与发件人邮箱不能为空');
    }
  }

  await db.query(
    `INSERT INTO system_settings (key, value, updated_at)
     VALUES ($1, $2::jsonb, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [MAIL_CONFIG_SETTING_KEY, JSON.stringify(next)]
  );

  return getMaskedMailConfig(db);
}

export async function isMailEnabled(db: DbClient): Promise<boolean> {
  const cfg = await getEffectiveMailConfig(db);
  return isMailConfigReady(cfg);
}

function buildFromHeader(cfg: EffectiveMailConfig): {
  email: string;
  domain: string;
  fromHeader: string;
  replyTo: string;
  headers: Record<string, string>;
} {
  const email = (cfg.fromEmail || cfg.smtpUser).trim();
  const domain = email.split('@')[1]?.trim().toLowerCase() || 'prismq.example.com';
  const safeName = cfg.fromName.replace(/["<>]/g, '').trim() || '棱题 PrismQ';
  const replyTo = email.toLowerCase().startsWith('noreply@') ? `admin@${domain}` : email;
  return {
    email,
    domain,
    fromHeader: `"${safeName}" <${email}>`,
    replyTo,
    headers: {
      'Auto-Submitted': 'auto-generated',
      'X-Auto-Response-Suppress': 'All',
    },
  };
}

function escapeHtml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function wrapEmailHtml(title: string, bodyInnerHtml: string): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title>
</head>
<body style="margin:0;padding:24px 16px;background:#F7F8FA;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'PingFang SC','Microsoft YaHei',sans-serif;color:#1E293B;">
  <div style="max-width:520px;margin:0 auto;background:#FFFFFF;border:1px solid #E6E9EF;border-radius:16px;padding:28px 24px;">
    <div style="font-size:15px;font-weight:700;color:#2554A8;margin-bottom:14px;">棱题 · PrismQ</div>
    ${bodyInnerHtml}
  </div>
</body>
</html>`;
}

async function sendViaProvider(
  cfg: EffectiveMailConfig,
  payload: SendMailPayload
): Promise<{ messageId?: string }> {
  if (customMailSenderForTest) {
    return customMailSenderForTest(cfg, payload);
  }
  if (!isMailConfigReady(cfg)) {
    throw new Error('邮件发信服务尚未配置或已停用，请联系管理员在管理台配置');
  }

  const envelope = buildFromHeader(cfg);
  const generatedMessageId = `<${crypto.randomUUID()}@${envelope.domain}>`;

  if (cfg.provider === 'smtp') {
    const transporter = nodemailer.createTransport({
      host: cfg.smtpHost,
      port: cfg.smtpPort,
      secure: cfg.smtpSecure,
      name: envelope.domain,
      ...(cfg.smtpUser && cfg.smtpPass
        ? {
            auth: {
              user: cfg.smtpUser,
              pass: cfg.smtpPass,
            },
          }
        : {}),
      ...(!cfg.smtpSecure
        ? {
            tls: {
              rejectUnauthorized: false,
            },
          }
        : {}),
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 15_000,
    });
    const info = await transporter.sendMail({
      from: envelope.fromHeader,
      replyTo: envelope.replyTo,
      to: payload.to,
      subject: payload.subject,
      text: payload.text,
      html: payload.html,
      messageId: generatedMessageId,
      headers: envelope.headers,
    });
    return { messageId: info?.messageId || generatedMessageId };
  }

  if (cfg.provider === 'resend') {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.resendApiKey}`,
      },
      body: JSON.stringify({
        from: envelope.fromHeader,
        reply_to: envelope.replyTo,
        to: [payload.to],
        subject: payload.subject,
        html: payload.html,
        text: payload.text,
        headers: {
          ...envelope.headers,
          'Message-ID': generatedMessageId,
        },
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const raw = await res.text();
    let parsed: { id?: string; message?: string; name?: string } = {};
    try {
      parsed = JSON.parse(raw) as typeof parsed;
    } catch {
      // ignore non-json body
    }
    if (!res.ok) {
      throw new Error(`Resend 发信失败 (HTTP ${res.status}): ${parsed.message || raw.slice(0, 160)}`);
    }
    return { messageId: parsed.id || generatedMessageId };
  }

  throw new Error('邮件发信服务尚未启用');
}

export async function sendMail(
  db: DbClient,
  payload: SendMailPayload
): Promise<{ messageId?: string; latencyMs: number }> {
  const cfg = await getEffectiveMailConfig(db);
  const start = Date.now();
  const res = await sendViaProvider(cfg, payload);
  return { ...res, latencyMs: Date.now() - start };
}

function hashVerificationCode(email: string, purpose: EmailCodePurpose, code: string): string {
  const secret = getAppConfig().jwtSecret;
  return crypto
    .createHash('sha256')
    .update(`${email.toLowerCase()}|${purpose}|${code}|${secret}`)
    .digest('hex');
}

function buildCodeEmailContent(code: string, purpose: EmailCodePurpose): {
  subject: string;
  text: string;
  html: string;
} {
  const actionLabel =
    purpose === 'register'
      ? '注册账号验证'
      : purpose === 'bind_email'
        ? '绑定安全邮箱'
        : '重置登录密码';
  const subject = `棱题 · PrismQ ${actionLabel}验证码：${code}`;
  const text = `您好，您正在棱题 · PrismQ 进行「${actionLabel}」，验证码为：${code}（${CODE_EXPIRES_MINUTES} 分钟内有效，请勿泄露给他人）。如非本人操作，请忽略此邮件。`;
  const bodyHtml = `
    <div style="font-size:18px;font-weight:700;margin-bottom:10px;">${actionLabel}</div>
    <p style="font-size:14px;line-height:1.7;color:#475569;margin:0 0 18px;">
      您好，您正在申请<strong>${actionLabel}</strong>。请在页面中输入以下 6 位数字验证码：
    </p>
    <div style="background:#F1F5F9;border-radius:12px;padding:16px;text-align:center;font-family:monospace;font-size:30px;font-weight:800;letter-spacing:8px;color:#0F172A;margin-bottom:18px;">
      ${code}
    </div>
    <p style="font-size:12px;line-height:1.6;color:#64748B;margin:0;">
      验证码有效期为 <strong>${CODE_EXPIRES_MINUTES} 分钟</strong>，单次验证有效。如非本人操作，请直接忽略此邮件。
    </p>`;
  return { subject, text, html: wrapEmailHtml(subject, bodyHtml) };
}

export async function issueEmailVerificationCode(
  db: DbClient,
  params: {
    email: string;
    purpose: EmailCodePurpose;
    requestIp?: string;
  }
): Promise<{
  cooldownSeconds: number;
  expiresInMinutes: number;
}> {
  const email = params.email.trim().toLowerCase();
  const { purpose } = params;
  const requestIp = (params.requestIp || '').slice(0, 64);

  const cfg = await getEffectiveMailConfig(db);
  if (!isMailConfigReady(cfg)) {
    throw new Error('管理员尚未启用邮件发信服务，暂不支持邮箱验证码');
  }

  const { rows: latestRows } = await db.query<{ created_at: string | Date }>(
    `SELECT created_at FROM email_verification_codes
     WHERE email = $1 AND purpose = $2
     ORDER BY created_at DESC LIMIT 1`,
    [email, purpose]
  );
  if (latestRows[0]) {
    const elapsedSec = Math.floor((Date.now() - new Date(latestRows[0].created_at).getTime()) / 1000);
    if (elapsedSec < SEND_COOLDOWN_SECONDS) {
      const wait = Math.max(1, SEND_COOLDOWN_SECONDS - elapsedSec);
      throw new Error(`发送过于频繁，请 ${wait} 秒后再试`);
    }
  }

  const dayAgoIso = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const { rows: dayCountRows } = await db.query<{ cnt: string | number }>(
    `SELECT COUNT(*) AS cnt FROM email_verification_codes
     WHERE email = $1 AND created_at >= $2`,
    [email, dayAgoIso]
  );
  if (Number(dayCountRows[0]?.cnt ?? 0) >= DAILY_EMAIL_SEND_LIMIT) {
    throw new Error('该邮箱今日请求验证码次数已达上限，请明天再试');
  }

  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  const codeHash = hashVerificationCode(email, purpose, code);
  const expiresAtIso = new Date(Date.now() + CODE_EXPIRES_MINUTES * 60 * 1000).toISOString();

  const { rows: inserted } = await db.query<{ id: string }>(
    `INSERT INTO email_verification_codes (email, purpose, code_hash, expires_at, request_ip)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id`,
    [email, purpose, codeHash, expiresAtIso, requestIp]
  );
  const recordId = inserted[0]?.id;

  try {
    const mail = buildCodeEmailContent(code, purpose);
    await sendViaProvider(cfg, {
      to: email,
      ...mail,
    });
  } catch (err) {
    if (recordId) {
      await db.query('DELETE FROM email_verification_codes WHERE id = $1', [recordId]).catch(() => {});
    }
    throw new Error(err instanceof Error ? `邮件发送失败：${err.message}` : '邮件发送失败，请稍后重试');
  }

  return {
    cooldownSeconds: SEND_COOLDOWN_SECONDS,
    expiresInMinutes: CODE_EXPIRES_MINUTES,
  };
}

export async function verifyAndConsumeEmailCode(
  db: DbClient,
  params: {
    email: string;
    purpose: EmailCodePurpose;
    code: string;
  }
): Promise<{ ok: true } | { ok: false; error: string }> {
  const email = params.email.trim().toLowerCase();
  const code = params.code.trim();
  const { purpose } = params;

  if (!/^\d{6}$/.test(code)) {
    return { ok: false, error: '请输入 6 位数字邮箱验证码' };
  }

  const { rows } = await db.query<{
    id: string;
    code_hash: string;
    attempts: number;
    expires_at: string | Date;
    used_at: string | Date | null;
  }>(
    `SELECT id, code_hash, attempts, expires_at, used_at
     FROM email_verification_codes
     WHERE email = $1 AND purpose = $2
     ORDER BY created_at DESC LIMIT 1`,
    [email, purpose]
  );

  const rec = rows[0];
  if (!rec || rec.used_at) {
    return { ok: false, error: '请先获取有效的邮箱验证码' };
  }
  if (new Date(rec.expires_at).getTime() < Date.now()) {
    return { ok: false, error: '邮箱验证码已过期，请重新获取' };
  }
  if (Number(rec.attempts) >= MAX_VERIFY_ATTEMPTS) {
    return { ok: false, error: '验证码输错次数过多，请重新获取新验证码' };
  }

  const expectedHash = hashVerificationCode(email, purpose, code);
  if (rec.code_hash !== expectedHash) {
    await db.query(
      `UPDATE email_verification_codes SET attempts = attempts + 1 WHERE id = $1`,
      [rec.id]
    );
    const left = Math.max(0, MAX_VERIFY_ATTEMPTS - (Number(rec.attempts) + 1));
    return {
      ok: false,
      error: left > 0 ? `邮箱验证码不正确（还可尝试 ${left} 次）` : '验证码输错次数过多，请重新获取新验证码',
    };
  }

  await db.query(
    `UPDATE email_verification_codes SET used_at = NOW()
     WHERE email = $1 AND purpose = $2 AND used_at IS NULL`,
    [email, purpose]
  );
  return { ok: true };
}

function formatDurationText(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  if (mins === 0) return `${secs} 秒`;
  return secs > 0 ? `${mins} 分 ${secs} 秒` : `${mins} 分钟`;
}

function formatChinaDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Date(date.getTime() + 8 * 3600 * 1000)
    .toISOString()
    .replace('T', ' ')
    .slice(0, 19);
}

export async function sendExamResultNotification(
  db: DbClient,
  params: {
    userId: string;
    submission: ExamSubmissionItem;
    examTitle: string;
    examType?: string;
    terminatedByCreator?: boolean;
  }
): Promise<boolean> {
  try {
    if (params.examType && params.examType !== 'published') return false;

    const cfg = await getEffectiveMailConfig(db);
    if (!isMailConfigReady(cfg)) return false;

    const { rows: policyRows } = await db.query<{ value: Record<string, unknown> }>(
      `SELECT value FROM system_settings WHERE key = 'system_policy' LIMIT 1`
    );
    const globalExamNotifyEnabled = Boolean(policyRows[0]?.value?.enableExamResultEmailNotifications);
    if (!globalExamNotifyEnabled) return false;

    const { rows } = await db.query<{
      email: string;
      nickname: string;
      username: string;
      settings: UserSettings | null;
    }>('SELECT email, nickname, username, settings FROM users WHERE id = $1 LIMIT 1', [
      params.userId,
    ]);
    const userRow = rows[0];
    if (!userRow || !isDeliverableEmail(userRow.email)) return false;
    if (userRow.settings?.emailNotificationsEnabled !== true) return false;

    const { submission } = params;
    const examTitle = (params.examTitle || submission.examTitle || '在线考试').trim();
    const participantName = (
      submission.participantName ||
      userRow.nickname ||
      userRow.username ||
      '同学'
    ).trim();
    const totalScore = submission.totalScore ?? 100;
    const passScore = submission.passScore ?? 60;
    const statusText = submission.isPassed ? '已通过' : '未及格';
    const durationText = formatDurationText(submission.durationSeconds);
    const submittedText = formatChinaDateTime(submission.submittedAt);
    const publicBase = (getAppConfig().publicUrl || '').replace(/\/+$/, '');
    const reportUrl = publicBase ? `${publicBase}/exams/report/${submission.id}` : '';
    const terminateHint = params.terminatedByCreator ? '（由组织者统一收卷结算）' : '';

    const subject = `棱题 · PrismQ 考试成绩通知：${examTitle}`;
    const textLines = [
      `${participantName}，您好：`,
      `您在「${examTitle}」的考试已完成评分${terminateHint}，成绩单如下：`,
      `- 得分：${submission.score} / ${totalScore} 分（及格线 ${passScore} 分，结果：${statusText}）`,
      `- 正确题数：${submission.correctCount} / ${submission.totalQuestions} 题（正确率 ${submission.accuracy}%）`,
      `- 答题用时：${durationText}`,
      `- 交卷时间：${submittedText} (UTC+8)`,
      ...(reportUrl ? [`- 查看详细解析：${reportUrl}`] : []),
      '',
      '此邮件由棱题 · PrismQ 系统自动发送，如需关闭可在「系统设置 -> 个人学习偏好」中取消勾选“接收考试成绩邮件通知”。',
    ];
    const text = textLines.join('\n');

    const statusBadgeBg = submission.isPassed ? '#ECFDF5' : '#FFF1F2';
    const statusBadgeColor = submission.isPassed ? '#047857' : '#BE123C';
    const safeTitle = escapeHtml(examTitle);
    const safeName = escapeHtml(participantName);
    const bodyHtml = `
    <div style="font-size:18px;font-weight:700;margin-bottom:8px;">考试成绩通知</div>
    <p style="font-size:14px;line-height:1.7;color:#475569;margin:0 0 16px;">
      ${safeName}，您好！您在 <strong>${safeTitle}</strong> 中的答卷已完成评分${escapeHtml(terminateHint)}：
    </p>
    <div style="background:#F8FAFC;border:1px solid #E2E8F0;border-radius:12px;padding:16px 18px;margin-bottom:16px;">
      <div style="display:flex;align-items:baseline;justify-content:space-between;margin-bottom:12px;">
        <span style="font-size:28px;font-weight:800;color:#0F172A;">${submission.score} <span style="font-size:14px;font-weight:500;color:#64748B;">/ ${totalScore} 分</span></span>
        <span style="display:inline-block;padding:3px 10px;border-radius:999px;font-size:12px;font-weight:700;background:${statusBadgeBg};color:${statusBadgeColor};">${statusText}</span>
      </div>
      <table style="width:100%;border-collapse:collapse;font-size:13px;color:#334155;">
        <tr><td style="padding:4px 0;color:#64748B;">及格分数线</td><td style="padding:4px 0;text-align:right;font-weight:600;">${passScore} 分</td></tr>
        <tr><td style="padding:4px 0;color:#64748B;">正确题数与正确率</td><td style="padding:4px 0;text-align:right;font-weight:600;">${submission.correctCount} / ${submission.totalQuestions} 题（${submission.accuracy}%）</td></tr>
        <tr><td style="padding:4px 0;color:#64748B;">答题用时</td><td style="padding:4px 0;text-align:right;font-weight:600;">${escapeHtml(durationText)}</td></tr>
        <tr><td style="padding:4px 0;color:#64748B;">交卷时间</td><td style="padding:4px 0;text-align:right;font-weight:600;">${escapeHtml(submittedText)}</td></tr>
      </table>
    </div>
    ${
      reportUrl
        ? `<div style="margin-bottom:16px;text-align:center;">
      <a href="${escapeHtml(reportUrl)}" style="display:inline-block;background:#2554A8;color:#FFFFFF;text-decoration:none;font-size:14px;font-weight:600;padding:10px 22px;border-radius:10px;">查看在线成绩单与解析</a>
    </div>`
        : ''
    }
    <p style="font-size:12px;line-height:1.6;color:#64748B;margin:0;">
      此邮件由棱题 · PrismQ 系统自动发送。如不希望接收此类通知，可登录网站进入「系统设置」关闭“接收考试成绩邮件通知”。
    </p>`;

    await sendViaProvider(cfg, {
      to: userRow.email,
      subject,
      text,
      html: wrapEmailHtml(subject, bodyHtml),
    });
    return true;
  } catch (err) {
    console.warn('[mail exam notify]', err instanceof Error ? err.message : err);
    return false;
  }
}
