import { Router, type Request } from 'express';
import { getAppConfig } from '../config.js';
import type { DbClient } from '../db/client.js';
import { createAuthMiddlewares } from '../middleware/auth.js';
import {
  generateQrPngBuffer,
  resolveShareOrigin,
} from '../services/qrcode.js';
import { resolveBankShareCode } from '../services/bankShare.js';
import {
  generateWechatWxaCodePng,
  isWechatMiniProgramConfigured,
} from '../services/wechat.js';
import { shareCodeLookupCandidates } from '../../shared/shareCode.js';
import { sanitizeDisplayName } from '../../shared/types.js';

export interface ResolvedShareTarget {
  kind: 'bank' | 'exam';
  code: string;
  id: string;
  title: string;
  description: string;
  ownerName: string;
  questionCount: number;
  durationMinutes: number | null;
  visibility?: string;
  status?: string;
  requiresPassword: boolean;
  alreadyAccessible: boolean;
  shareRole?: 'viewer' | 'editor';
  expiresAt?: string | null;
  isExpired?: boolean;
  maxUses?: number | null;
  usedCount?: number;
  remainingUses?: number | null;
  isFull?: boolean;
  isOneTime?: boolean;
  linkLabel?: string;
  chapterNames?: string[];
  webPath: string;
  miniProgramPath: string;
}

function escapeHtml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export async function resolveShareTarget(
  db: DbClient,
  rawCode: string,
  user?: { userId: string; role: string } | null
): Promise<ResolvedShareTarget | null> {
  const cands = shareCodeLookupCandidates(rawCode);
  if (cands.length === 0) return null;
  const c1 = cands[0];
  const c2 = cands[1] || cands[0];

  // 先根据 EX- 前缀判断是否优先查考试；无前缀则同时排查题库与考场
  const preferExam = c1.startsWith('EX-');

  const queryBank = async (): Promise<ResolvedShareTarget | null> => {
    const resolved = await resolveBankShareCode(db, rawCode, user);
    if (!resolved) return null;
    const encoded = encodeURIComponent(resolved.code);
    return {
      kind: 'bank',
      code: resolved.code,
      id: resolved.bankId,
      title: resolved.title,
      description: resolved.description,
      ownerName: resolved.ownerName,
      questionCount: resolved.questionCount,
      durationMinutes: null,
      visibility: resolved.visibility,
      requiresPassword: resolved.requiresPassword,
      alreadyAccessible: resolved.alreadyAccessible,
      shareRole: resolved.role,
      expiresAt: resolved.expiresAt,
      isExpired: resolved.isExpired,
      maxUses: resolved.maxUses,
      usedCount: resolved.usedCount,
      remainingUses: resolved.remainingUses,
      isFull: resolved.isFull,
      isOneTime: resolved.isOneTime,
      linkLabel: resolved.label,
      chapterNames: resolved.chapterNames,
      webPath: `/banks/share/${encoded}`,
      miniProgramPath: `/pages/share-entry/share-entry?code=${encoded}`,
    };
  };

  const queryExam = async (): Promise<ResolvedShareTarget | null> => {
    const { rows } = await db.query<Record<string, unknown>>(
      `SELECT e.id, e.title, e.description, e.share_code, e.access_password,
              e.duration_minutes, e.status, e.questions_snapshot,
              u.nickname AS creator_name, u.username AS creator_username
       FROM exams e
       JOIN users u ON u.id = e.creator_id
       WHERE UPPER(e.share_code) IN ($1, $2)
       LIMIT 1`,
      [c1, c2]
    );
    if (rows.length === 0) return null;
    const e = rows[0];
    const code = String(e.share_code || c1).trim().toUpperCase();
    const snapshot = Array.isArray(e.questions_snapshot) ? e.questions_snapshot : [];
    return {
      kind: 'exam',
      code,
      id: String(e.id),
      title: String(e.title),
      description: String(e.description || ''),
      ownerName: sanitizeDisplayName(
        String(e.creator_name || ''),
        sanitizeDisplayName(String(e.creator_username || ''), '匿名')
      ),
      questionCount: snapshot.length,
      durationMinutes: Number(e.duration_minutes ?? 60),
      status: String(e.status || 'active'),
      requiresPassword: Boolean(String(e.access_password || '').trim()),
      alreadyAccessible: false,
      webPath: `/exam/join/${encodeURIComponent(code)}`,
      miniProgramPath: `/pages/share-entry/share-entry?code=${encodeURIComponent(code)}`,
    };
  };

  if (preferExam) {
    return (await queryExam()) || (await queryBank());
  }
  return (await queryBank()) || (await queryExam());
}

function buildShareOrigin(req: Request): string {
  return resolveShareOrigin(req, getAppConfig());
}

export function createShareApiRouter(db: DbClient): Router {
  const router = Router();
  const { optionalAuth } = createAuthMiddlewares(db);

  // 统一分享码解析（同时支持题库码 BK-XXXXXX、考场码 EX-XXXXXX 与旧版 8 位分享码）
  router.get('/:code', optionalAuth, async (req, res) => {
    try {
      const target = await resolveShareTarget(db, String(req.params.code || ''), req.user || null);
      if (!target) {
        res.status(404).json({ error: '分享码无效或已关闭分享' });
        return;
      }

      const cfg = getAppConfig();
      const origin = resolveShareOrigin(req, cfg);
      const encodedCode = encodeURIComponent(target.code);
      res.json({
        ...target,
        shareUrl: `${origin}/s/${encodedCode}`,
        wxacodeUrl: `${origin}/api/share/${encodedCode}/wxacode.png`,
        wxacodeAvailable: isWechatMiniProgramConfigured(cfg),
      });
    } catch (err) {
      console.error('[resolve share code]', err);
      res.status(500).json({ error: '解析分享码失败' });
    }
  });

  // 官方微信小程序太阳码 PNG（未配置 WECHAT_APPID/SECRET 时平滑回退为通用短链二维码）
  router.get('/:code/wxacode.png', async (req, res) => {
    try {
      const target = await resolveShareTarget(db, String(req.params.code || ''), null);
      if (!target) {
        res.status(404).json({ error: '分享码无效或已关闭分享' });
        return;
      }

      const wxacodePng = await generateWechatWxaCodePng({
        scene: target.code,
        page: 'pages/share-entry/share-entry',
        width: 440,
      });

      if (wxacodePng) {
        res.setHeader('Content-Type', 'image/png');
        res.setHeader('Cache-Control', 'public, max-age=1800');
        res.setHeader('X-PrismQ-Code-Type', 'wxacode');
        res.send(wxacodePng);
        return;
      }

      const origin = buildShareOrigin(req);
      const fallbackUrl = `${origin}/s/${encodeURIComponent(target.code)}`;
      const qrPng = await generateQrPngBuffer(fallbackUrl, 440);
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-PrismQ-Code-Type', 'qrcode');
      res.send(qrPng);
    } catch (err) {
      console.error('[share wxacode]', err);
      res.status(500).json({ error: '生成分享码图片失败' });
    }
  });

  return router;
}

export function createShareLandingRouter(db: DbClient): Router {
  const router = Router();

  // 微信智能落地页 / 统一短链入口 /s/:code
  router.get('/:code', async (req, res) => {
    try {
      const rawParam = String(req.params.code || '').trim();
      const target = await resolveShareTarget(db, rawParam, null);
      const ua = String(req.headers['user-agent'] || '');
      const isWechat = /MicroMessenger/i.test(ua);
      const origin = buildShareOrigin(req);

      if (!target) {
        const safeCode = escapeHtml(rawParam.slice(0, 24));
        res.status(404).setHeader('Content-Type', 'text/html; charset=utf-8').send(`<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
  <title>分享无效 · 棱题 PrismQ</title>
  <style>
    body{margin:0;background:#F2F2F7;color:#0F172A;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC",sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:24px;box-sizing:border-box}
    .card{max-width:420px;width:100%;background:#fff;border-radius:24px;padding:32px 24px;text-align:center;box-shadow:0 10px 30px rgba(15,23,42,.08)}
    .btn{display:inline-block;margin-top:20px;padding:12px 24px;border-radius:14px;background:#007AFF;color:#fff;text-decoration:none;font-weight:600;font-size:15px}
  </style>
</head>
<body>
  <div class="card">
    <div style="font-size:13px;font-weight:700;color:#64748B;letter-spacing:.06em;">棱题 · PRISMQ</div>
    <h1 style="font-size:20px;margin:12px 0 8px;">分享链接已失效或不存在</h1>
    <p style="font-size:14px;color:#64748B;line-height:1.6;margin:0;">分享码 ${safeCode || '空'} 未匹配到有效题库或考场，请联系分享者重新获取。</p>
    <a class="btn" href="${escapeHtml(origin)}/">返回棱题首页</a>
  </div>
</body>
</html>`);
        return;
      }

      const encodedCode = encodeURIComponent(target.code);
      const wxacodeImgUrl = `/api/share/${encodedCode}/wxacode.png`;
      const webFullUrl = `${origin}${target.webPath}`;
      const appDeepLink = `prismq://share/${encodedCode}`;
      const isExam = target.kind === 'exam';
      const badgeText = isExam ? '在线考试分享' : '题库分享';
      const badgeColor = isExam ? '#059669' : '#1D4ED8';
      const badgeBg = isExam ? '#ECFDF5' : '#EFF6FF';
      const extraParts: string[] = [];
      if (!isExam) {
        if (target.shareRole === 'editor') extraParts.push('协作编辑权限');
        if (target.chapterNames && target.chapterNames.length > 0) {
          extraParts.push(`限 ${target.chapterNames.slice(0, 2).join('、')}${target.chapterNames.length > 2 ? ' 等章节' : ''}`);
        }
        if (target.isOneTime) extraParts.push('一次性链接');
        if (target.isExpired) extraParts.push('已过期');
        else if (target.isFull) extraParts.push('名额已满');
      }
      const metaText = isExam
        ? `${target.questionCount} 道题 · 时长 ${target.durationMinutes ?? 60} 分钟${target.requiresPassword ? ' · 需入场口令' : ''}`
        : `${target.questionCount} 道题 · 分享人 ${target.ownerName}${target.requiresPassword ? ' · 需访问口令' : ''}${extraParts.length > 0 ? ` · ${extraParts.join(' · ')}` : ''}`;

      const safeTitle = escapeHtml(target.title);
      const safeCode = escapeHtml(target.code);
      const safeMeta = escapeHtml(metaText);
      const safeDesc = escapeHtml(
        target.description ||
          (isExam
            ? '点击或识别小程序码即可在线参试并生成成绩报告'
            : '点击或识别小程序码即可加入题库同步刷题')
      );
      const primaryGuide = isWechat
        ? '长按识别上方小程序码，立即打开「棱题」微信小程序'
        : '微信扫码或长按识别进入小程序，也可在浏览器 / App 直接打开';

      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.send(`<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
  <title>${safeTitle} · 棱题 PrismQ</title>
  <style>
    :root{color-scheme:light}
    *{box-sizing:border-box}
    body{margin:0;background:#F2F2F7;color:#0F172A;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC","Microsoft YaHei",sans-serif;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px}
    .wrap{max-width:440px;width:100%}
    .brand{text-align:center;margin-bottom:14px;font-size:13px;font-weight:700;color:#475569;letter-spacing:.08em}
    .card{background:#FFFFFF;border-radius:26px;padding:26px 22px;box-shadow:0 12px 36px rgba(15,23,42,.08);text-align:center}
    .badge{display:inline-block;padding:5px 12px;border-radius:999px;font-size:12px;font-weight:700;color:${badgeColor};background:${badgeBg}}
    h1{font-size:21px;line-height:1.35;margin:12px 0 6px;word-break:break-word}
    .meta{font-size:13px;color:#64748B;margin:0 0 8px}
    .desc{font-size:13px;color:#475569;line-height:1.55;margin:0 0 18px}
    .qr-box{background:#F8FAFC;border:1px solid #E2E8F0;border-radius:20px;padding:16px;display:inline-block;margin:0 auto}
    .qr-box img{display:block;width:220px;height:220px;border-radius:12px;background:#fff}
    .guide{margin:12px 0 16px;font-size:13px;font-weight:600;color:#1E293B}
    .code-pill{display:flex;align-items:center;justify-content:space-between;gap:10px;background:#EFF6FF;border:1px solid #BFDBFE;border-radius:14px;padding:10px 14px;margin-bottom:14px}
    .code-val{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:16px;font-weight:800;color:#1D4ED8;letter-spacing:.08em}
    .btn{display:block;width:100%;border:none;border-radius:14px;padding:13px 16px;font-size:15px;font-weight:600;cursor:pointer;text-decoration:none;text-align:center;margin-top:10px}
    .btn-primary{background:#007AFF;color:#FFFFFF}
    .btn-outline{background:#F8FAFC;color:#0F172A;border:1px solid #CBD5E1}
    .btn-mini{padding:7px 12px;font-size:12px;border-radius:10px;border:none;background:#1D4ED8;color:#fff;font-weight:600;cursor:pointer}
    .toast{font-size:12px;color:#059669;min-height:18px;margin-top:8px;font-weight:600}
  </style>
</head>
<body>
  <div class="wrap">
    <div class="brand">棱题 · PRISMQ</div>
    <div class="card">
      <span class="badge">${badgeText}</span>
      <h1>${safeTitle}</h1>
      <p class="meta">${safeMeta}</p>
      <p class="desc">${safeDesc}</p>

      <div class="qr-box">
        <img src="${escapeHtml(wxacodeImgUrl)}" alt="棱题微信小程序码" />
      </div>
      <div class="guide">${escapeHtml(primaryGuide)}</div>

      <div class="code-pill">
        <span style="font-size:12px;color:#475569;font-weight:600;">分享码</span>
        <span class="code-val">${safeCode}</span>
        <button class="btn-mini" type="button" id="copyBtn">复制分享码</button>
      </div>

      <a class="btn btn-primary" href="${escapeHtml(webFullUrl)}">${isWechat ? '继续使用网页端打开' : '立即在网页端打开'}</a>
      ${isWechat ? '' : `<a class="btn btn-outline" href="${escapeHtml(appDeepLink)}">在棱题 App 中打开</a>`}
      <div class="toast" id="toast"></div>
    </div>
  </div>
  <script>
    (function () {
      var btn = document.getElementById('copyBtn');
      var toast = document.getElementById('toast');
      var code = ${JSON.stringify(target.code)};
      if (btn) {
        btn.addEventListener('click', function () {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(code).then(function () {
              toast.textContent = '已复制分享码：' + code;
            }).catch(function () {
              toast.textContent = '请手动长按复制：' + code;
            });
          } else {
            var input = document.createElement('input');
            input.value = code;
            document.body.appendChild(input);
            input.select();
            try { document.execCommand('copy'); toast.textContent = '已复制分享码：' + code; }
            catch (e) { toast.textContent = '请手动长按复制：' + code; }
            document.body.removeChild(input);
          }
        });
      }
    })();
  </script>
</body>
</html>`);
    } catch (err) {
      console.error('[share landing]', err);
      res.status(500).setHeader('Content-Type', 'text/plain; charset=utf-8').send('分享页面加载失败');
    }
  });

  return router;
}
