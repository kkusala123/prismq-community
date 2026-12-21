import { Router } from 'express';
import crypto from 'node:crypto';
import multer from 'multer';
import type { DbClient } from '../db/client.js';
import { createAuthMiddlewares } from '../middleware/auth.js';
import { createRateLimiter } from '../middleware/security.js';
import { gradeQuestionAnswer, normalizeAnswer } from '../services/grader.js';
import {
  exportQuestionsToDocx,
  exportQuestionsToWorkbook,
  parseUploadedFile,
} from '../services/parser.js';
import { batchInsertQuestionsToBank } from '../services/bankImport.js';
import { fixMulterFilename } from './import.js';
import { inspectUploadedDocument, recordSecurityEvent } from '../services/uploadSecurity.js';
import {
  computeStemFingerprint,
  normalizeAndValidateDraft,
} from '../../shared/questionSchema.js';
import { autoTriageUploadedImport } from '../services/imageQuestionImport.js';
import { isImageFilename } from '../services/questionMedia.js';
import {
  applyBankAnswerAuditFixes,
  runBankAnswerAuditBatch,
} from '../services/bankAnswerAudit.js';
import { getBankAuditJobManager } from '../services/bankAuditJobs.js';
import { sanitizeAiErrorMessage } from '../services/aiJobs.js';
import { getAppConfig } from '../config.js';
import { normalizeCodeInText } from '../../shared/codeFormatter.js';
import {
  generateQrDataUrl,
  generateQrPngBuffer,
  generateQrSvg,
  resolveShareOrigin,
} from '../services/qrcode.js';
import {
  generateWechatUrlLink,
  generateWechatWxaCodeDataUrl,
  isWechatMiniProgramConfigured,
} from '../services/wechat.js';
import {
  generatePrefixedShareCode,
  shareCodeLookupCandidates,
} from '../../shared/shareCode.js';
import {
  alreadyCoversChapters,
  bumpBankContentVersion,
  computeExpiryAndCapacity,
  isUuidString,
  listBankShareLinks,
  listBankShareMembers,
  listSharedBankUpdates,
  mergeAllowedChapterIds,
  normalizeBankShareRole,
  parseUuidArray,
  resolveBankShareCode,
  toSharedBankPreview,
} from '../services/bankShare.js';
import {
  isPresent,
  sanitizeDisplayName,
  type BankCompareAnswerDiffItem,
  type BankCompareBankOnlyItem,
  type BankCompareFileOnlyItem,
  type BankCompareResult,
  type BankReimportChangeField,
  type BankReimportDiffPair,
  type BankReimportSideItem,
  type BankShareSettings,
  type BankStatsSummary,
  type ChapterItem,
  type ParsedQuestionDraft,
  type QuestionBankSummary,
  type QuestionItem,
  type QuestionOption,
  type QuestionType,
} from '../../shared/types.js';

const compareUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 30 * 1024 * 1024 },
});

function isUuid(val: string): boolean {
  return isUuidString(val);
}

async function generateUniqueBankShareCode(db: DbClient): Promise<string> {
  for (let i = 0; i < 8; i += 1) {
    const code = generatePrefixedShareCode('BK', (n) => crypto.randomBytes(n));
    const [bRes, lRes] = await Promise.all([
      db.query('SELECT 1 FROM question_banks WHERE UPPER(share_code) = $1', [code]),
      db.query('SELECT 1 FROM bank_share_links WHERE UPPER(code) = $1', [code]),
    ]);
    if (bRes.rowCount === 0 && lRes.rowCount === 0) return code;
  }
  return `BK-${crypto.randomBytes(4).toString('hex').toUpperCase().slice(0, 6)}`;
}

function parseOptionalExpiresAt(raw: unknown): { ok: true; value: Date | null } | { ok: false; error: string } {
  if (raw === null || raw === undefined || raw === '') {
    return { ok: true, value: null };
  }
  const d = new Date(String(raw));
  if (Number.isNaN(d.getTime())) {
    return { ok: false, error: '有效期时间格式无效' };
  }
  return { ok: true, value: d };
}

function parseOptionalMaxUses(raw: unknown): { ok: true; value: number | null } | { ok: false; error: string } {
  if (raw === null || raw === undefined || raw === '') {
    return { ok: true, value: null };
  }
  const n = Number(raw);
  if (!Number.isFinite(n) || Math.floor(n) < 1) {
    return { ok: false, error: '最大加入人数必须为正整数' };
  }
  return { ok: true, value: Math.floor(n) };
}

function sanitizeOptions(type: QuestionType, rawOptions: unknown): QuestionOption[] {
  if (type === 'boolean') {
    return [
      { key: 'A', content: '正确' },
      { key: 'B', content: '错误' },
    ];
  }
  if (!Array.isArray(rawOptions)) return [];
  return rawOptions
    .map((o, idx) => {
      if (typeof o === 'string') {
        return { key: String.fromCharCode(65 + idx), content: o.trim() };
      }
      if (o && typeof o === 'object') {
        const obj = o as Record<string, unknown>;
        return {
          key: String(obj.key || String.fromCharCode(65 + idx)).trim().toUpperCase(),
          content: String(obj.content || '').trim(),
        };
      }
      return null;
    })
    .filter((o): o is QuestionOption => Boolean(o && o.content));
}

export function createBanksRouter(db: DbClient): Router {
  const router = Router();
  const { requireAuth, optionalAuth } = createAuthMiddlewares(db);
  const shareAccessLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 40,
    keyPrefix: 'banks:share',
    message: '分享码查询或加入过于频繁，请稍后再试',
  });
  const exportLimiter = createRateLimiter({
    windowMs: 5 * 60 * 1000,
    max: 15,
    keyPrefix: 'banks:export',
    message: '题库导出过于频繁，请 5 分钟后再试',
  });

  async function findBankWithAccess(bankId: string, userId: string, role: string) {
    if (!isUuid(bankId)) return null;
    const { rows } = await db.query<{
      id: string;
      owner_id: string;
      owner_name: string;
      owner_username: string;
      title: string;
      description: string;
      category: string;
      visibility: 'private' | 'public';
      clone_count: number;
      share_code: string | null;
      share_password: string;
      share_enabled: boolean;
      share_expires_at: string | Date | null;
      share_max_uses: number | null;
      content_version: number;
      last_change_summary: string;
      last_content_updated_at: string | Date | null;
      is_shared_with_me: boolean;
      my_share_via: string | null;
      my_share_role: string | null;
      my_allowed_chapter_ids: unknown;
      my_last_seen_version: number | null;
      shared_user_count: number | string;
      created_at: string;
      updated_at: string;
    }>(
      `SELECT
         b.*,
         CASE
           WHEN BTRIM(COALESCE(u.nickname, '')) = '' OR LOWER(BTRIM(u.nickname)) IN ('null', 'undefined')
           THEN u.username
           ELSE BTRIM(u.nickname)
         END AS owner_name,
         u.username AS owner_username,
         (bs.user_id IS NOT NULL) AS is_shared_with_me,
         bs.via AS my_share_via,
         bs.role AS my_share_role,
         bs.allowed_chapter_ids AS my_allowed_chapter_ids,
         bs.last_seen_version AS my_last_seen_version,
         (SELECT COUNT(*) FROM bank_shares bs2 WHERE bs2.bank_id = b.id) AS shared_user_count
       FROM question_banks b
       JOIN users u ON u.id = b.owner_id
       LEFT JOIN bank_shares bs ON bs.bank_id = b.id AND bs.user_id = $2
       WHERE b.id = $1`,
      [bankId, userId]
    );
    const bank = rows[0];
    if (!bank) return null;
    bank.owner_name = sanitizeDisplayName(bank.owner_name, sanitizeDisplayName(bank.owner_username, '匿名'));
    const isOwner = bank.owner_id === userId;
    const isAdmin = role === 'admin';
    const isOwnerOrAdmin = isOwner || isAdmin;
    const isSharedWithMeRaw = Boolean(bank.is_shared_with_me) && !isOwner;
    const isValidShare =
      isSharedWithMeRaw &&
      (bank.visibility === 'public' || String(bank.my_share_via || '') !== 'subscribe');
    const isSharedWithMe = isValidShare;
    const memberRole = normalizeBankShareRole(bank.my_share_role);
    const canRead =
      bank.visibility === 'public' ||
      isOwner ||
      isValidShare ||
      isAdmin;
    const canManageShare = isOwnerOrAdmin;
    const canEdit = isOwnerOrAdmin || (isValidShare && memberRole === 'editor');
    const isReadOnlyShare =
      isSharedWithMe &&
      !canEdit &&
      !(bank.visibility === 'public' && String(bank.my_share_via || '') === 'subscribe');
    const canExport = !isReadOnlyShare;
    const canClone = !isReadOnlyShare;
    const shareRole: 'owner' | 'admin' | 'editor' | 'viewer' | null = isOwner
      ? 'owner'
      : isAdmin
        ? 'admin'
        : isValidShare
          ? memberRole
          : null;
    const allowedChapterIds =
      isOwnerOrAdmin || bank.visibility === 'public' || !isValidShare
        ? []
        : parseUuidArray(bank.my_allowed_chapter_ids);
    const contentVersion = Number(bank.content_version ?? 1);
    const lastSeenVersion = Number(bank.my_last_seen_version ?? contentVersion);
    const updateCount = isSharedWithMe ? Math.max(0, contentVersion - lastSeenVersion) : 0;

    return {
      bank,
      canRead,
      canEdit,
      canExport,
      canClone,
      canManageShare,
      isSharedWithMe,
      shareRole,
      allowedChapterIds,
      contentVersion,
      updateCount,
      hasUpdate: updateCount > 0,
    };
  }

  async function buildShareSettingsPayload(bank: {
    id: string;
    share_enabled: boolean;
    share_code: string | null;
    share_password: string;
    share_expires_at: string | Date | null;
    share_max_uses: number | null;
  }): Promise<BankShareSettings> {
    const [members, links, cntRes] = await Promise.all([
      listBankShareMembers(db, bank.id),
      listBankShareLinks(db, bank.id),
      db.query<{ cnt: string | number }>(
        `SELECT COUNT(*) AS cnt FROM bank_shares WHERE bank_id = $1 AND via = 'code' AND link_id IS NULL`,
        [bank.id]
      ),
    ]);
    const mainMeta = computeExpiryAndCapacity({
      expiresAt: bank.share_expires_at,
      maxUses: bank.share_max_uses,
      usedCount: Number(cntRes.rows[0]?.cnt ?? 0),
    });
    return {
      bankId: bank.id,
      shareEnabled: Boolean(bank.share_enabled),
      shareCode: bank.share_code || '',
      hasSharePassword: Boolean(bank.share_password && bank.share_password.trim()),
      shareExpiresAt: mainMeta.expiresAt,
      shareMaxUses: mainMeta.maxUses,
      mainLinkUsedCount: mainMeta.usedCount,
      links,
      members,
    };
  }

  router.get('/', requireAuth, async (req, res) => {
    try {
      const scope = String(req.query.scope || 'mine');
      const category = String(req.query.category || '').trim();
      const keyword = String(req.query.q || '').trim();

      const params: unknown[] = [req.user!.userId];
      const clauses: string[] = [];

      if (scope === 'mine') {
        clauses.push(`b.owner_id = $1`);
      } else if (scope === 'shared') {
        clauses.push(`b.owner_id <> $1 AND bs_me.user_id IS NOT NULL`);
      } else if (scope === 'public') {
        clauses.push(`b.visibility = 'public'`);
      } else if (scope === 'admin' && req.user!.role === 'admin') {
        clauses.push(`1 = 1`);
      } else {
        clauses.push(`(b.owner_id = $1 OR b.visibility = 'public' OR bs_me.user_id IS NOT NULL)`);
      }

      if (category && category !== '全部') {
        params.push(category);
        clauses.push(`b.category = $${params.length}`);
      }
      if (keyword) {
        params.push(`%${keyword}%`);
        clauses.push(`(b.title ILIKE $${params.length} OR b.description ILIKE $${params.length})`);
      }

      const sql = `
        SELECT
          b.*,
          CASE
            WHEN BTRIM(COALESCE(u.nickname, '')) = '' OR LOWER(BTRIM(u.nickname)) IN ('null', 'undefined')
            THEN u.username
            ELSE BTRIM(u.nickname)
          END AS owner_name,
          u.username AS owner_username,
          bs_me.via AS my_share_via,
          bs_me.role AS my_share_role,
          bs_me.allowed_chapter_ids AS my_allowed_chapter_ids,
          bs_me.last_seen_version AS my_last_seen_version,
          (SELECT COUNT(*) FROM questions q WHERE q.bank_id = b.id AND (
            b.owner_id = $1 OR b.visibility = 'public' OR bs_me.user_id IS NULL
            OR jsonb_array_length(COALESCE(bs_me.allowed_chapter_ids, '[]'::jsonb)) = 0
            OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(COALESCE(bs_me.allowed_chapter_ids, '[]'::jsonb)) v WHERE v = q.chapter_id::text)
          )) AS question_count,
          (SELECT COUNT(*) FROM chapters c WHERE c.bank_id = b.id AND (
            b.owner_id = $1 OR b.visibility = 'public' OR bs_me.user_id IS NULL
            OR jsonb_array_length(COALESCE(bs_me.allowed_chapter_ids, '[]'::jsonb)) = 0
            OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(COALESCE(bs_me.allowed_chapter_ids, '[]'::jsonb)) v WHERE v = c.id::text)
          )) AS chapter_count,
          (SELECT COUNT(*) FROM user_question_records r WHERE r.bank_id = b.id AND r.user_id = $1 AND r.answered_count > 0) AS practiced_count,
          (SELECT COUNT(*) FROM user_question_records r WHERE r.bank_id = b.id AND r.user_id = $1 AND r.in_mistake_book = TRUE) AS mistake_count,
          (SELECT COUNT(*) FROM user_question_records r WHERE r.bank_id = b.id AND r.user_id = $1 AND r.is_mastered = TRUE) AS mastered_count,
          COALESCE((SELECT p.last_question_index FROM user_bank_progress p WHERE p.bank_id = b.id AND p.user_id = $1), 0) AS last_progress_index,
          (b.owner_id <> $1 AND bs_me.user_id IS NOT NULL) AS shared_with_me,
          (SELECT COUNT(*) FROM bank_shares bs2 WHERE bs2.bank_id = b.id) AS shared_user_count
        FROM question_banks b
        JOIN users u ON u.id = b.owner_id
        LEFT JOIN bank_shares bs_me
          ON bs_me.bank_id = b.id
         AND bs_me.user_id = $1
         AND (b.visibility = 'public' OR bs_me.via <> 'subscribe')
        WHERE ${clauses.join(' AND ')}
        ORDER BY b.updated_at DESC
      `;

      const { rows } = await db.query<Record<string, unknown>>(sql, params);
      const isAdmin = req.user!.role === 'admin';
      const banks: QuestionBankSummary[] = rows.map((r) => {
        const isOwner = String(r.owner_id) === req.user!.userId;
        const sharedWithMe = Boolean(r.shared_with_me);
        const memberRole = normalizeBankShareRole(r.my_share_role);
        const canEditBank = isOwner || isAdmin || (sharedWithMe && memberRole === 'editor');
        const isReadOnlyShare =
          sharedWithMe &&
          !canEditBank &&
          !(r.visibility === 'public' && String(r.my_share_via || '') === 'subscribe');
        const shareRole: 'owner' | 'admin' | 'editor' | 'viewer' | null = isOwner
          ? 'owner'
          : isAdmin
            ? 'admin'
            : sharedWithMe
              ? memberRole
              : null;
        return {
          id: String(r.id),
          ownerId: String(r.owner_id),
          ownerName: sanitizeDisplayName(r.owner_name, sanitizeDisplayName(r.owner_username, '匿名')),
          title: String(r.title),
          description: String(r.description || ''),
          category: String(r.category || '默认分类'),
          visibility: (r.visibility as 'private' | 'public') || 'private',
          cloneCount: Number(r.clone_count ?? 0),
          questionCount: Number(r.question_count ?? 0),
          chapterCount: Number(r.chapter_count ?? 0),
          practicedCount: Number(r.practiced_count ?? 0),
          mistakeCount: Number(r.mistake_count ?? 0),
          masteredCount: Number(r.mastered_count ?? 0),
          lastProgressIndex: Number(r.last_progress_index ?? 0),
          sharedWithMe,
          shareRole,
          canEdit: canEditBank,
          canExport: !isReadOnlyShare,
          canClone: !isReadOnlyShare,
          canManageShare: isOwner || isAdmin,
          allowedChapterIds:
            isOwner || isAdmin || r.visibility === 'public' || !sharedWithMe
              ? []
              : parseUuidArray(r.my_allowed_chapter_ids),
          sharedUserCount: Number(r.shared_user_count ?? 0),
          shareEnabled: Boolean(r.share_enabled),
          contentVersion: Number(r.content_version ?? 1),
          lastChangeSummary: String(r.last_change_summary || ''),
          lastContentUpdatedAt: r.last_content_updated_at
            ? new Date(String(r.last_content_updated_at)).toISOString()
            : new Date(String(r.updated_at)).toISOString(),
          hasUpdate:
            sharedWithMe &&
            Number(r.content_version ?? 1) > Number(r.my_last_seen_version ?? r.content_version ?? 1),
          updateCount: sharedWithMe
            ? Math.max(
                0,
                Number(r.content_version ?? 1) -
                  Number(r.my_last_seen_version ?? r.content_version ?? 1)
              )
            : 0,
          createdAt: new Date(String(r.created_at)).toISOString(),
          updatedAt: new Date(String(r.updated_at)).toISOString(),
        };
      });

      res.json({ banks });
    } catch (err) {
      console.error('[list banks]', err);
      res.status(500).json({ error: '获取题库列表失败' });
    }
  });

  // 获取当前用户「共享给我」中有原题库新增/改题更新的快捷方式通知列表（必须在 /:id 前声明）
  router.get('/shared-updates', requireAuth, async (req, res) => {
    try {
      const updates = await listSharedBankUpdates(db, req.user!.userId);
      res.json({ updates, count: updates.length });
    } catch (err) {
      console.error('[shared bank updates]', err);
      res.status(500).json({ error: '获取共享题库更新列表失败' });
    }
  });

  // 静态分享码查询与加入接口必须在 /:id 之前声明，防止 Express 将 "share" 当作 :id
  // 支持未登录预览（optionalAuth）及多条独立/一次性/按章节邀请链接
  router.get('/share/:code', optionalAuth, shareAccessLimiter, async (req, res) => {
    try {
      const resolved = await resolveBankShareCode(db, String(req.params.code || ''), req.user || null);
      if (!resolved) {
        res.status(404).json({ error: '分享码无效或题库分享已关闭' });
        return;
      }

      res.json({
        bank: toSharedBankPreview(resolved, Boolean(req.user)),
      });
    } catch (err) {
      console.error('[preview shared bank]', err);
      res.status(500).json({ error: '查询私密分享题库失败' });
    }
  });

  router.post('/share/join', requireAuth, shareAccessLimiter, async (req, res) => {
    try {
      const rawCode = String(req.body?.shareCode ?? req.body?.code ?? '');
      const password = String(req.body?.password ?? '').trim();
      if (shareCodeLookupCandidates(rawCode).length === 0) {
        res.status(400).json({ error: '请输入题库分享码' });
        return;
      }

      const outcome = await db.withTransaction(async (tx) => {
        const resolved = await resolveBankShareCode(tx, rawCode, req.user!);
        if (!resolved) {
          return { status: 404 as const, error: '分享码无效或题库分享已关闭' };
        }

        const userId = req.user!.userId;
        if (resolved.ownerId === userId) {
          return {
            status: 200 as const,
            bankId: resolved.bankId,
            title: resolved.title,
            visibility: resolved.visibility,
            shareRole: resolved.role,
          };
        }

        if (resolved.isExpired) {
          return { status: 410 as const, error: '该分享链接已过期，请联系作者重新获取' };
        }

        if (resolved.password && password !== resolved.password) {
          return { status: 403 as const, error: '私密访问口令不正确，请向分享者确认后重试' };
        }

        const { rows: existingRows } = await tx.query<{
          role: string;
          allowed_chapter_ids: unknown;
          link_id: string | null;
        }>(
          'SELECT role, allowed_chapter_ids, link_id FROM bank_shares WHERE bank_id = $1 AND user_id = $2 FOR UPDATE',
          [resolved.bankId, userId]
        );
        const existing = existingRows[0];

        if (resolved.source === 'link' && resolved.linkId) {
          const alreadyUsedThisLink = existing?.link_id === resolved.linkId;
          if (!alreadyUsedThisLink) {
            const { rowCount } = await tx.query(
              `UPDATE bank_share_links
               SET used_count = used_count + 1
               WHERE id = $1
                 AND is_active = TRUE
                 AND (max_uses IS NULL OR used_count < max_uses)
               RETURNING used_count`,
              [resolved.linkId]
            );
            if (rowCount === 0) {
              return { status: 410 as const, error: '该分享链接加入名额已满（或一次性链接已被使用）' };
            }
          }
        } else if (resolved.maxUses !== null && !existing) {
          const { rows: cntRows } = await tx.query<{ cnt: string | number }>(
            `SELECT COUNT(*) AS cnt FROM bank_shares WHERE bank_id = $1 AND via = 'code' AND link_id IS NULL`,
            [resolved.bankId]
          );
          if (Number(cntRows[0]?.cnt ?? 0) >= resolved.maxUses) {
            return { status: 410 as const, error: '该分享链接已达到最大加入人数上限' };
          }
        }

        if (!existing) {
          await tx.query(
            `INSERT INTO bank_shares (bank_id, user_id, granted_by, via, role, allowed_chapter_ids, link_id, last_seen_version)
             VALUES (
               $1, $2, $3, 'code', $4, $5::jsonb, $6,
               COALESCE((SELECT content_version FROM question_banks WHERE id = $1), 1)
             )`,
            [
              resolved.bankId,
              userId,
              resolved.ownerId,
              resolved.role,
              JSON.stringify(resolved.chapterIds),
              resolved.linkId,
            ]
          );
        } else {
          const mergedRole =
            normalizeBankShareRole(existing.role) === 'editor' || resolved.role === 'editor'
              ? 'editor'
              : 'viewer';
          const mergedChapters = mergeAllowedChapterIds(
            parseUuidArray(existing.allowed_chapter_ids),
            resolved.chapterIds
          );
          const nextLinkId = existing.link_id || resolved.linkId;
          await tx.query(
            `UPDATE bank_shares
             SET role = $1,
                 allowed_chapter_ids = $2::jsonb,
                 link_id = $3,
                 last_seen_version = GREATEST(
                   COALESCE(last_seen_version, 1),
                   COALESCE((SELECT content_version FROM question_banks WHERE id = $4), 1)
                 )
             WHERE bank_id = $4 AND user_id = $5`,
            [mergedRole, JSON.stringify(mergedChapters), nextLinkId, resolved.bankId, userId]
          );
        }

        return {
          status: 200 as const,
          bankId: resolved.bankId,
          title: resolved.title,
          visibility: resolved.visibility,
          shareRole: resolved.role,
        };
      });

      if (outcome.status !== 200) {
        res.status(outcome.status).json({ error: outcome.error });
        return;
      }

      res.json({
        bankId: outcome.bankId,
        title: outcome.title,
        visibility: outcome.visibility,
        shareRole: outcome.shareRole,
      });
    } catch (err) {
      console.error('[join shared bank]', err);
      res.status(500).json({ error: '加入私密分享题库失败' });
    }
  });

  router.post('/', requireAuth, async (req, res) => {
    try {
      const title = String(req.body?.title ?? '').trim();
      const description = String(req.body?.description ?? '').trim();
      const category = String(req.body?.category ?? '默认分类').trim() || '默认分类';
      const visibility = req.body?.visibility === 'public' ? 'public' : 'private';

      if (!title) {
        res.status(400).json({ error: '题库名称不能为空' });
        return;
      }

      const { rows } = await db.query<{ id: string }>(
        `INSERT INTO question_banks (owner_id, title, description, category, visibility)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id`,
        [req.user!.userId, title, description, category, visibility]
      );

      res.status(201).json({ id: rows[0].id, title, category, visibility });
    } catch (err) {
      console.error('[create bank]', err);
      res.status(500).json({ error: '创建题库失败' });
    }
  });

  router.get('/:id', requireAuth, async (req, res) => {
    try {
      const bankId = String(req.params.id);
      const access = await findBankWithAccess(bankId, req.user!.userId, req.user!.role);
      if (!access || !access.canRead) {
        res.status(404).json({ error: '题库不存在或无权访问' });
        return;
      }

      const restrictedChapters = access.allowedChapterIds.length > 0;
      const { rows: chapterRows } = await db.query<Record<string, unknown>>(
        restrictedChapters
          ? `SELECT c.*, (SELECT COUNT(*) FROM questions q WHERE q.chapter_id = c.id) AS question_count
             FROM chapters c
             WHERE c.bank_id = $1 AND c.id = ANY($2::uuid[])
             ORDER BY c.sort_order ASC, c.created_at ASC`
          : `SELECT c.*, (SELECT COUNT(*) FROM questions q WHERE q.chapter_id = c.id) AS question_count
             FROM chapters c
             WHERE c.bank_id = $1
             ORDER BY c.sort_order ASC, c.created_at ASC`,
        restrictedChapters ? [bankId, access.allowedChapterIds] : [bankId]
      );

      const chapters: ChapterItem[] = chapterRows.map((c) => ({
        id: String(c.id),
        bankId: String(c.bank_id),
        title: String(c.title),
        sortOrder: Number(c.sort_order ?? 0),
        questionCount: Number(c.question_count ?? 0),
      }));

      const qParams: unknown[] = [bankId, req.user!.userId];
      const qClauses: string[] = ['q.bank_id = $1'];
      if (restrictedChapters) {
        qParams.push(access.allowedChapterIds);
        qClauses.push(`q.chapter_id = ANY($${qParams.length}::uuid[])`);
      }

      const chapterFilter = String(req.query.chapterId || '').trim();
      const typeFilter = String(req.query.type || '').trim();
      const difficultyTier = String(req.query.difficultyTier || '').trim();
      const minStar = Math.min(5, Math.max(0, Number(req.query.minStar || 0) || 0));
      const keyword = String(req.query.q || '').trim();

      if (chapterFilter) {
        if (chapterFilter === 'none') {
          qClauses.push('q.chapter_id IS NULL');
        } else {
          qParams.push(chapterFilter);
          qClauses.push(`q.chapter_id = $${qParams.length}`);
        }
      }
      if (typeFilter && ['single', 'multiple', 'boolean', 'fill', 'short'].includes(typeFilter)) {
        qParams.push(typeFilter);
        qClauses.push(`q.type = $${qParams.length}`);
      }
      if (difficultyTier === 'easy') {
        qClauses.push('q.difficulty <= 2');
      } else if (difficultyTier === 'medium') {
        qClauses.push('q.difficulty = 3');
      } else if (difficultyTier === 'hard') {
        qClauses.push('q.difficulty >= 4');
      }
      if (minStar > 0) {
        qParams.push(minStar);
        qClauses.push(`q.star_rating >= $${qParams.length}`);
      }
      if (keyword) {
        qParams.push(`%${keyword}%`);
        qClauses.push(
          `(q.stem ILIKE $${qParams.length} OR q.explanation ILIKE $${qParams.length} OR q.options::text ILIKE $${qParams.length})`
        );
      }

      const { rows: statsRows } = await db.query<Record<string, unknown>>(
        `SELECT
           COUNT(*) AS total_count,
           COALESCE(SUM(CASE WHEN type = 'single' THEN 1 ELSE 0 END), 0) AS single_count,
           COALESCE(SUM(CASE WHEN type = 'multiple' THEN 1 ELSE 0 END), 0) AS multiple_count,
           COALESCE(SUM(CASE WHEN type = 'boolean' THEN 1 ELSE 0 END), 0) AS boolean_count,
           COALESCE(SUM(CASE WHEN type = 'fill' THEN 1 ELSE 0 END), 0) AS fill_count,
           COALESCE(SUM(CASE WHEN type = 'short' THEN 1 ELSE 0 END), 0) AS short_count,
           COALESCE(SUM(CASE WHEN difficulty <= 2 THEN 1 ELSE 0 END), 0) AS easy_count,
           COALESCE(SUM(CASE WHEN difficulty = 3 THEN 1 ELSE 0 END), 0) AS medium_count,
           COALESCE(SUM(CASE WHEN difficulty >= 4 THEN 1 ELSE 0 END), 0) AS hard_count,
           COALESCE(SUM(CASE WHEN star_rating > 0 THEN 1 ELSE 0 END), 0) AS rated_count,
           COALESCE(AVG(difficulty), 2) AS avg_difficulty,
           COALESCE(AVG(NULLIF(star_rating, 0)), 0) AS avg_star_rating
         FROM questions
         WHERE bank_id = $1${restrictedChapters ? ' AND chapter_id = ANY($2::uuid[])' : ''}`,
        restrictedChapters ? [bankId, access.allowedChapterIds] : [bankId]
      );
      const st = statsRows[0] || {};
      const bankStats: BankStatsSummary = {
        typeCounts: {
          single: Number(st.single_count ?? 0),
          multiple: Number(st.multiple_count ?? 0),
          boolean: Number(st.boolean_count ?? 0),
          fill: Number(st.fill_count ?? 0),
          short: Number(st.short_count ?? 0),
        },
        difficultyCounts: {
          easy: Number(st.easy_count ?? 0),
          medium: Number(st.medium_count ?? 0),
          hard: Number(st.hard_count ?? 0),
        },
        ratedCount: Number(st.rated_count ?? 0),
        totalCount: Number(st.total_count ?? 0),
        avgDifficulty: Number(Number(st.avg_difficulty ?? 2).toFixed(2)),
        avgStarRating: Number(Number(st.avg_star_rating ?? 0).toFixed(2)),
      };

      const { rows: qRows } = await db.query<Record<string, unknown>>(
        `SELECT
           q.*,
           c.title AS chapter_title,
           r.answered_count, r.correct_count, r.wrong_count, r.consecutive_correct,
           r.in_mistake_book, r.is_mastered, r.is_favorited, r.note, r.last_answer, r.last_is_correct
         FROM questions q
         LEFT JOIN chapters c ON c.id = q.chapter_id
         LEFT JOIN user_question_records r ON r.question_id = q.id AND r.user_id = $2
         WHERE ${qClauses.join(' AND ')}
         ORDER BY q.sort_order ASC, q.created_at ASC`,
        qParams
      );

      const questions: QuestionItem[] = qRows.map((q) => ({
        id: String(q.id),
        bankId: String(q.bank_id),
        chapterId: q.chapter_id ? String(q.chapter_id) : null,
        chapterTitle: q.chapter_title ? String(q.chapter_title) : '',
        type: q.type as QuestionType,
        stem: String(q.stem),
        options: Array.isArray(q.options) ? (q.options as QuestionOption[]) : [],
        answer: String(q.answer),
        explanation: String(q.explanation || ''),
        difficulty: Number(q.difficulty ?? 2),
        starRating: Number(q.star_rating ?? 0),
        ratingReason: String(q.rating_reason || ''),
        ratedAt: q.rated_at ? new Date(String(q.rated_at)).toISOString() : null,
        tags: Array.isArray(q.tags) ? (q.tags as string[]) : [],
        sortOrder: Number(q.sort_order ?? 0),
        createdAt: new Date(String(q.created_at)).toISOString(),
        record: q.answered_count !== null && q.answered_count !== undefined
          ? {
              answeredCount: Number(q.answered_count ?? 0),
              correctCount: Number(q.correct_count ?? 0),
              wrongCount: Number(q.wrong_count ?? 0),
              consecutiveCorrect: Number(q.consecutive_correct ?? 0),
              inMistakeBook: Boolean(q.in_mistake_book),
              isMastered: Boolean(q.is_mastered),
              isFavorited: Boolean(q.is_favorited),
              note: String(q.note || ''),
              lastAnswer: q.last_answer ? String(q.last_answer) : null,
              lastIsCorrect: q.last_is_correct === null ? null : Boolean(q.last_is_correct),
            }
          : undefined,
      }));

      const { rows: progRows } = await db.query<{ last_question_index: number }>(
        'SELECT last_question_index FROM user_bank_progress WHERE user_id = $1 AND bank_id = $2',
        [req.user!.userId, bankId]
      );

      res.json({
        bank: {
          id: access.bank.id,
          ownerId: access.bank.owner_id,
          ownerName: access.bank.owner_name,
          title: access.bank.title,
          description: access.bank.description,
          category: access.bank.category,
          visibility: access.bank.visibility,
          cloneCount: Number(access.bank.clone_count ?? 0),
          canEdit: access.canEdit,
          canExport: access.canExport,
          canClone: access.canClone,
          canManageShare: access.canManageShare,
          shareRole: access.shareRole,
          allowedChapterIds: access.allowedChapterIds,
          isSharedWithMe: access.isSharedWithMe,
          contentVersion: access.contentVersion,
          lastChangeSummary: String(access.bank.last_change_summary || ''),
          lastContentUpdatedAt: access.bank.last_content_updated_at
            ? new Date(access.bank.last_content_updated_at).toISOString()
            : new Date(access.bank.updated_at).toISOString(),
          hasUpdate: access.hasUpdate,
          updateCount: access.updateCount,
          sharedUserCount: access.canManageShare ? Number(access.bank.shared_user_count ?? 0) : 0,
          shareEnabled: access.canManageShare ? Boolean(access.bank.share_enabled) : false,
          ...(access.canManageShare || access.bank.visibility === 'public'
            ? {
                shareCode: access.bank.share_code || '',
                hasSharePassword: access.canManageShare
                  ? Boolean(access.bank.share_password && access.bank.share_password.trim())
                  : false,
              }
            : {}),
          lastProgressIndex: Number(progRows[0]?.last_question_index ?? 0),
          createdAt: new Date(access.bank.created_at).toISOString(),
          updatedAt: new Date(access.bank.updated_at).toISOString(),
        },
        chapters,
        questions,
        stats: bankStats,
      });
    } catch (err) {
      console.error('[get bank detail]', err);
      res.status(500).json({ error: '获取题库详情失败' });
    }
  });

  router.put('/:id', requireAuth, async (req, res) => {
    try {
      const access = await findBankWithAccess(String(req.params.id), req.user!.userId, req.user!.role);
      if (!access || !access.canManageShare) {
        res.status(403).json({ error: '仅题库作者或管理员可修改题库基本设置' });
        return;
      }

      const title = isPresent(req.body?.title) ? String(req.body.title).trim() : access.bank.title;
      const description = isPresent(req.body?.description)
        ? String(req.body.description).trim()
        : access.bank.description;
      const category = isPresent(req.body?.category)
        ? String(req.body.category).trim() || '默认分类'
        : access.bank.category;
      const visibility =
        req.body?.visibility === 'public' || req.body?.visibility === 'private'
          ? req.body.visibility
          : access.bank.visibility;

      if (!title) {
        res.status(400).json({ error: '题库名称不能为空' });
        return;
      }

      await db.query(
        `UPDATE question_banks
         SET title = $1, description = $2, category = $3, visibility = $4, updated_at = NOW()
         WHERE id = $5`,
        [title, description, category, visibility, access.bank.id]
      );
      if (access.bank.visibility === 'public' && visibility === 'private') {
        await db.query(
          `DELETE FROM bank_shares WHERE bank_id = $1 AND via = 'subscribe'`,
          [access.bank.id]
        );
      }

      res.json({ ok: true });
    } catch (err) {
      console.error('[update bank]', err);
      res.status(500).json({ error: '更新题库信息失败' });
    }
  });

  router.delete('/:id', requireAuth, async (req, res) => {
    try {
      const access = await findBankWithAccess(String(req.params.id), req.user!.userId, req.user!.role);
      if (!access || !access.canManageShare) {
        res.status(403).json({ error: '仅题库作者或管理员可删除题库' });
        return;
      }
      await db.query('DELETE FROM question_banks WHERE id = $1', [access.bank.id]);
      res.json({ ok: true });
    } catch (err) {
      console.error('[delete bank]', err);
      res.status(500).json({ error: '删除题库失败' });
    }
  });

  router.post('/:id/subscribe', requireAuth, async (req, res) => {
    try {
      const bankId = String(req.params.id);
      const access = await findBankWithAccess(bankId, req.user!.userId, req.user!.role);
      if (!access || !access.canRead) {
        res.status(404).json({ error: '题库不存在或无权加入' });
        return;
      }

      const alreadyOwner = access.bank.owner_id === req.user!.userId;
      if (!alreadyOwner) {
        await db.query(
          `INSERT INTO bank_shares (bank_id, user_id, granted_by, via, last_seen_version)
           VALUES (
             $1, $2, $3, 'subscribe',
             COALESCE((SELECT content_version FROM question_banks WHERE id = $1), 1)
           )
           ON CONFLICT (bank_id, user_id) DO NOTHING`,
          [bankId, req.user!.userId, access.bank.owner_id]
        );
      }

      res.json({
        bankId: access.bank.id,
        title: access.bank.title,
        subscribed: true,
        alreadyOwner,
      });
    } catch (err) {
      console.error('[subscribe bank]', err);
      res.status(500).json({ error: '加入共享题库失败' });
    }
  });

  // 确认已同步查看共享题库的最新版本，清除未读更新提醒
  router.post('/:id/ack-update', requireAuth, async (req, res) => {
    try {
      const bankId = String(req.params.id);
      if (!isUuid(bankId)) {
        res.status(404).json({ error: '题库不存在' });
        return;
      }
      const { rows } = await db.query<{ content_version: number }>(
        'SELECT COALESCE(content_version, 1) AS content_version FROM question_banks WHERE id = $1',
        [bankId]
      );
      if (rows.length === 0) {
        res.status(404).json({ error: '题库不存在' });
        return;
      }
      const latestVer = Number(rows[0].content_version ?? 1);
      await db.query(
        `UPDATE bank_shares
         SET last_seen_version = $1
         WHERE bank_id = $2 AND user_id = $3`,
        [latestVer, bankId, req.user!.userId]
      );
      res.json({ ok: true, lastSeenVersion: latestVer });
    } catch (err) {
      console.error('[ack shared bank update]', err);
      res.status(500).json({ error: '确认题库更新失败' });
    }
  });

  router.delete('/:id/subscribe', requireAuth, async (req, res) => {
    try {
      const bankId = String(req.params.id);
      await db.query('DELETE FROM bank_shares WHERE bank_id = $1 AND user_id = $2', [
        bankId,
        req.user!.userId,
      ]);
      res.json({ ok: true });
    } catch (err) {
      console.error('[unsubscribe bank]', err);
      res.status(500).json({ error: '移出共享题库失败' });
    }
  });

  router.post('/:id/clone', requireAuth, async (req, res) => {
    try {
      const bankId = String(req.params.id);
      const force = Boolean(req.body?.force);
      const access = await findBankWithAccess(bankId, req.user!.userId, req.user!.role);
      if (!access || !access.canRead) {
        res.status(404).json({ error: '题库不存在或未公开' });
        return;
      }
      if (!access.canClone) {
        await recordSecurityEvent(db, {
          eventType: 'readonly_clone_blocked',
          severity: 'warn',
          userId: req.user?.userId,
          clientIp: req.ip || req.socket.remoteAddress || '',
          path: req.originalUrl || `/api/banks/${access.bank.id}/clone`,
          method: req.method,
          detail: `只读分享用户尝试克隆题库副本：${access.bank.title} (${access.bank.id})`,
          throttleKey: `ro_clone:${req.user?.userId}:${access.bank.id}`,
          throttleMs: 60 * 1000,
        });
        res.status(403).json({ error: '该题库为只读分享模式，禁止克隆副本' });
        return;
      }

      if (!force && access.bank.owner_id === req.user!.userId) {
        res.json({
          id: bankId,
          reused: true,
          message: '该题库已在「我的题库」中，无需重复克隆',
        });
        return;
      }

      if (!force) {
        const { rows: existingClones } = await db.query<{ id: string; title: string }>(
          `SELECT id, title FROM question_banks
           WHERE owner_id = $1 AND source_bank_id = $2
           ORDER BY updated_at DESC
           LIMIT 1`,
          [req.user!.userId, bankId]
        );
        if (existingClones.length > 0) {
          res.json({
            id: existingClones[0].id,
            reused: true,
            message: '您已克隆过该题库，已直接为您打开现有副本',
          });
          return;
        }
      }

      const restrictedChapters = access.allowedChapterIds.length > 0;
      const newBankId = await db.withTransaction(async (tx) => {
        const customTitle = String(req.body?.title ?? '').trim() || `${access.bank.title}（我的副本）`;
        const { rows: newBankRows } = await tx.query<{ id: string }>(
          `INSERT INTO question_banks (owner_id, title, description, category, visibility, source_bank_id)
           VALUES ($1, $2, $3, $4, 'private', $5)
           RETURNING id`,
          [req.user!.userId, customTitle, access.bank.description, access.bank.category, bankId]
        );
        const targetId = newBankRows[0].id;

        const { rows: oldChapters } = await tx.query<{ id: string; title: string; sort_order: number }>(
          restrictedChapters
            ? 'SELECT id, title, sort_order FROM chapters WHERE bank_id = $1 AND id = ANY($2::uuid[]) ORDER BY sort_order ASC'
            : 'SELECT id, title, sort_order FROM chapters WHERE bank_id = $1 ORDER BY sort_order ASC',
          restrictedChapters ? [bankId, access.allowedChapterIds] : [bankId]
        );
        const chapterIdMap = new Map<string, string>();
        for (const ch of oldChapters) {
          const { rows: chRows } = await tx.query<{ id: string }>(
            'INSERT INTO chapters (bank_id, title, sort_order) VALUES ($1, $2, $3) RETURNING id',
            [targetId, ch.title, ch.sort_order]
          );
          chapterIdMap.set(ch.id, chRows[0].id);
        }

        const { rows: oldQuestions } = await tx.query<{
          chapter_id: string | null;
          type: QuestionType;
          stem: string;
          options: QuestionOption[];
          answer: string;
          explanation: string;
          difficulty: number;
          star_rating: number;
          rating_reason: string;
          rated_at: Date | string | null;
          tags: string[];
          sort_order: number;
        }>(
          restrictedChapters
            ? 'SELECT * FROM questions WHERE bank_id = $1 AND chapter_id = ANY($2::uuid[]) ORDER BY sort_order ASC, created_at ASC'
            : 'SELECT * FROM questions WHERE bank_id = $1 ORDER BY sort_order ASC, created_at ASC',
          restrictedChapters ? [bankId, access.allowedChapterIds] : [bankId]
        );

        for (const q of oldQuestions) {
          const mappedCh = q.chapter_id ? chapterIdMap.get(q.chapter_id) ?? null : null;
          await tx.query(
            `INSERT INTO questions (bank_id, chapter_id, type, stem, options, answer, explanation, difficulty, star_rating, rating_reason, rated_at, tags, sort_order)
             VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10, $11, $12::jsonb, $13)`,
            [
              targetId,
              mappedCh,
              q.type,
              q.stem,
              JSON.stringify(q.options || []),
              q.answer,
              q.explanation || '',
              q.difficulty || 2,
              Number(q.star_rating ?? 0),
              q.rating_reason || '',
              q.rated_at ? new Date(q.rated_at) : null,
              JSON.stringify(q.tags || []),
              q.sort_order || 0,
            ]
          );
        }

        await tx.query('UPDATE question_banks SET clone_count = clone_count + 1 WHERE id = $1', [bankId]);
        return targetId;
      });

      res.status(201).json({ id: newBankId, reused: false });
    } catch (err) {
      console.error('[clone bank]', err);
      res.status(500).json({ error: '克隆题库失败' });
    }
  });

  // 题库二维码分享（公开题库所有有读权限成员可生成；私有题库作者可一键开启并生成，也支持 ?code= 指定独立邀请链接）
  router.get('/:id/share-qrcode', requireAuth, async (req, res) => {
    try {
      const access = await findBankWithAccess(String(req.params.id), req.user!.userId, req.user!.role);
      if (!access || !access.canRead) {
        res.status(404).json({ error: '题库不存在或无权访问' });
        return;
      }

      const isPublic = access.bank.visibility === 'public';
      const requestedCode = String(req.query.code || '').trim().toUpperCase();
      let shareCode = '';
      let shareEnabled = Boolean(access.bank.share_enabled);
      let requiresPassword = !isPublic && Boolean(access.bank.share_password && access.bank.share_password.trim());
      let linkChapterIds: string[] = [];

      if (requestedCode) {
        if (!access.canManageShare) {
          res.status(403).json({ error: '无权查看指定邀请链接的二维码' });
          return;
        }
        const { rows: linkRows } = await db.query<{
          code: string;
          password: string;
          chapter_ids: unknown;
          is_active: boolean;
        }>(
          'SELECT code, password, chapter_ids, is_active FROM bank_share_links WHERE bank_id = $1 AND UPPER(code) = $2 LIMIT 1',
          [access.bank.id, requestedCode]
        );
        if (linkRows.length === 0) {
          res.status(404).json({ error: '未找到对应的独立邀请链接' });
          return;
        }
        shareCode = String(linkRows[0].code);
        shareEnabled = Boolean(linkRows[0].is_active);
        requiresPassword = Boolean(String(linkRows[0].password || '').trim());
        linkChapterIds = parseUuidArray(linkRows[0].chapter_ids);
      } else {
        if (!isPublic && !access.canManageShare && !access.bank.share_enabled) {
          res.status(403).json({ error: '该私有题库暂未开启二维码分享，请联系作者开启' });
          return;
        }

        shareCode = String(access.bank.share_code || '').trim();
        if (!shareCode || (!shareEnabled && (isPublic || access.canManageShare))) {
          if (!shareCode) {
            shareCode = await generateUniqueBankShareCode(db);
          }
          shareEnabled = true;
          await db.query(
            `UPDATE question_banks
             SET share_code = $1, share_enabled = TRUE, updated_at = NOW()
             WHERE id = $2`,
            [shareCode, access.bank.id]
          );
        }
      }

      const cfg = getAppConfig();
      const origin = resolveShareOrigin(req, cfg);
      const encodedCode = encodeURIComponent(shareCode);
      const shareUrl = `${origin}/s/${encodedCode}`;
      const wxacodeUrl = `${origin}/api/share/${encodedCode}/wxacode.png`;
      const miniProgramPath = `/pages/share-entry/share-entry?code=${encodedCode}`;
      const format = String(req.query.format || 'json').trim().toLowerCase();

      if (format === 'png') {
        const png = await generateQrPngBuffer(shareUrl, 440);
        res.setHeader('Content-Type', 'image/png');
        res.setHeader('Cache-Control', 'no-store');
        res.send(png);
        return;
      }
      if (format === 'svg') {
        const svg = await generateQrSvg(shareUrl, 340);
        res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.send(svg);
        return;
      }

      const effectiveChapterFilter =
        linkChapterIds.length > 0 ? linkChapterIds : access.allowedChapterIds;

      const [qrDataUrl, wxacodeDataUrl, wxaUrlLink, cntRes] = await Promise.all([
        generateQrDataUrl(shareUrl, 420),
        generateWechatWxaCodeDataUrl({
          scene: shareCode,
          page: 'pages/share-entry/share-entry',
          width: 440,
        }),
        generateWechatUrlLink({
          path: 'pages/bank-share/bank-share',
          query: `code=${shareCode}`,
        }),
        db.query<{ cnt: string | number }>(
          effectiveChapterFilter.length > 0
            ? 'SELECT COUNT(*) AS cnt FROM questions WHERE bank_id = $1 AND chapter_id = ANY($2::uuid[])'
            : 'SELECT COUNT(*) AS cnt FROM questions WHERE bank_id = $1',
          effectiveChapterFilter.length > 0 ? [access.bank.id, effectiveChapterFilter] : [access.bank.id]
        ),
      ]);

      res.json({
        bankId: access.bank.id,
        title: access.bank.title,
        visibility: access.bank.visibility,
        shareCode,
        shareEnabled,
        requiresPassword,
        questionCount: Number(cntRes.rows[0]?.cnt ?? 0),
        shareUrl,
        miniProgramPath,
        wxaUrlLink,
        qrDataUrl,
        wxacodeUrl,
        wxacodeDataUrl,
        wxacodeAvailable: Boolean(wxacodeDataUrl) || isWechatMiniProgramConfigured(cfg),
      });
    } catch (err) {
      console.error('[bank share qrcode]', err);
      res.status(500).json({ error: '生成题库分享二维码失败' });
    }
  });

  // 一键规范化题库中的代码片段排版与围栏格式
  router.post('/:id/format-code', requireAuth, async (req, res) => {
    try {
      const access = await findBankWithAccess(String(req.params.id), req.user!.userId, req.user!.role);
      if (!access || !access.canEdit) {
        res.status(403).json({ error: '仅题库作者或管理员可批量规范代码格式' });
        return;
      }

      const { rows } = await db.query<{
        id: string;
        stem: string;
        options: QuestionOption[];
        explanation: string;
      }>('SELECT id, stem, options, explanation FROM questions WHERE bank_id = $1', [access.bank.id]);

      let formattedCount = 0;
      await db.withTransaction(async (tx) => {
        for (const q of rows) {
          const nextStem = normalizeCodeInText(String(q.stem || ''));
          const nextExplanation = q.explanation ? normalizeCodeInText(String(q.explanation)) : '';
          const origOpts = Array.isArray(q.options) ? q.options : [];
          const nextOpts = origOpts.map((o) => ({
            ...o,
            content:
              o.content && (o.content.includes('```') || o.content.includes('\n'))
                ? normalizeCodeInText(o.content)
                : o.content,
          }));
          const changed =
            nextStem !== String(q.stem || '') ||
            nextExplanation !== String(q.explanation || '') ||
            JSON.stringify(nextOpts) !== JSON.stringify(origOpts);
          if (changed) {
            formattedCount += 1;
            await tx.query(
              `UPDATE questions
               SET stem = $1, options = $2::jsonb, explanation = $3, updated_at = NOW()
               WHERE id = $4`,
              [nextStem, JSON.stringify(nextOpts), nextExplanation, q.id]
            );
          }
        }
        if (formattedCount > 0) {
          await bumpBankContentVersion(
            tx,
            access.bank.id,
            `规范了 ${formattedCount} 道代码题格式`,
            req.user!.userId
          );
        }
      });

      res.json({
        ok: true,
        scannedCount: rows.length,
        formattedCount,
      });
    } catch (err) {
      console.error('[format bank code]', err);
      res.status(500).json({ error: '规范化题库代码格式失败' });
    }
  });

  // 题库作者或管理员：分批一键核验题库答案
  router.post('/:id/ai-audit-answers', requireAuth, async (req, res) => {
    try {
      const access = await findBankWithAccess(String(req.params.id), req.user!.userId, req.user!.role);
      if (!access || !access.canEdit) {
        res.status(403).json({ error: '仅题库作者或管理员可使用一键核验答案功能' });
        return;
      }

      const result = await runBankAnswerAuditBatch(db, {
        bankId: access.bank.id,
        bankTitle: String(access.bank.title),
        userId: req.user!.userId,
        offset: Number(req.body?.offset ?? 0) || 0,
        limit: Number(req.body?.limit ?? 12) || 12,
        autoApplyHighConfidence: Boolean(req.body?.autoApplyHighConfidence),
      });
      res.json(result);
    } catch (err) {
      console.error('[bank ai-audit-answers]', err);
      const msg = err instanceof Error ? err.message : 'AI 一键核验答案失败';
      const status = msg.includes('API Key') ? 400 : 500;
      res.status(status).json({ error: msg });
    }
  });

  // 题库作者或管理员：采纳 AI 核验答案修正并写入题库
  router.post('/:id/ai-audit-answers/apply', requireAuth, async (req, res) => {
    try {
      const access = await findBankWithAccess(String(req.params.id), req.user!.userId, req.user!.role);
      if (!access || !access.canEdit) {
        res.status(403).json({ error: '仅题库作者或管理员可写入答案修正' });
        return;
      }

      const rawFixes = Array.isArray(req.body?.fixes)
        ? (req.body.fixes as Array<Record<string, unknown>>)
        : [];
      if (rawFixes.length === 0) {
        res.status(400).json({ error: '请至少选择 1 道需要修正的题目' });
        return;
      }

      const result = await applyBankAnswerAuditFixes(db, access.bank.id, rawFixes);
      res.json(result);
    } catch (err) {
      console.error('[bank apply ai-audit-answers]', err);
      res.status(500).json({ error: '应用答案修正失败' });
    }
  });

  // 题库作者或管理员：查询该题库的 AI 校题后台任务列表
  router.get('/:id/ai-audit-jobs', requireAuth, async (req, res) => {
    try {
      const access = await findBankWithAccess(String(req.params.id), req.user!.userId, req.user!.role);
      if (!access || !access.canEdit) {
        res.status(403).json({ error: '仅题库作者或管理员可查看 AI 校题任务' });
        return;
      }

      const limit = Math.min(30, Math.max(1, Number(req.query?.limit ?? 10) || 10));
      const jobs = await getBankAuditJobManager(db).listBankJobs(access.bank.id, limit);
      res.json({ jobs });
    } catch (err) {
      console.error('[list bank ai-audit-jobs]', err);
      res.status(500).json({ error: '获取 AI 校题任务列表失败' });
    }
  });

  // 题库作者或管理员：提交异步 AI 校题后台任务（立即返回 202，避免 502 超时）
  router.post('/:id/ai-audit-jobs', requireAuth, async (req, res) => {
    try {
      const access = await findBankWithAccess(String(req.params.id), req.user!.userId, req.user!.role);
      if (!access || !access.canEdit) {
        res.status(403).json({ error: '仅题库作者或管理员可提交 AI 校题任务' });
        return;
      }

      const result = await getBankAuditJobManager(db).createJob({
        bankId: access.bank.id,
        bankTitle: String(access.bank.title),
        userId: req.user!.userId,
        userRole: req.user!.role,
        autoApplyHighConfidence: Boolean(req.body?.autoApplyHighConfidence),
      });
      res.status(202).json(result);
    } catch (err) {
      console.error('[create bank ai-audit-job]', err);
      const msg = sanitizeAiErrorMessage(
        err,
        req.user!.role,
        undefined,
        '提交 AI 校题任务失败'
      );
      const status =
        msg.includes('API Key') || msg.includes('暂无题目') || msg.includes('无需')
          ? 400
          : 500;
      res.status(status).json({ error: msg });
    }
  });

  // 题库作者或管理员：获取指定 AI 校题任务进度与结果明细
  router.get('/:id/ai-audit-jobs/:jobId', requireAuth, async (req, res) => {
    try {
      const access = await findBankWithAccess(String(req.params.id), req.user!.userId, req.user!.role);
      if (!access || !access.canEdit) {
        res.status(403).json({ error: '仅题库作者或管理员可查看 AI 校题进度' });
        return;
      }

      const jobId = String(req.params.jobId || '');
      if (!isUuid(jobId)) {
        res.status(404).json({ error: '校题任务不存在' });
        return;
      }

      const job = await getBankAuditJobManager(db).getJobDetail(access.bank.id, jobId);
      if (!job) {
        res.status(404).json({ error: '校题任务不存在' });
        return;
      }
      res.json({ job });
    } catch (err) {
      console.error('[get bank ai-audit-job]', err);
      res.status(500).json({ error: '获取 AI 校题进度失败' });
    }
  });

  // 题库作者或管理员：取消进行中/排队中的 AI 校题任务
  router.post('/:id/ai-audit-jobs/:jobId/cancel', requireAuth, async (req, res) => {
    try {
      const access = await findBankWithAccess(String(req.params.id), req.user!.userId, req.user!.role);
      if (!access || !access.canEdit) {
        res.status(403).json({ error: '仅题库作者或管理员可取消 AI 校题任务' });
        return;
      }

      const jobId = String(req.params.jobId || '');
      if (!isUuid(jobId)) {
        res.status(404).json({ error: '校题任务不存在' });
        return;
      }

      const job = await getBankAuditJobManager(db).cancelJob(access.bank.id, jobId);
      if (!job) {
        res.status(404).json({ error: '校题任务不存在' });
        return;
      }
      res.json({ job });
    } catch (err) {
      console.error('[cancel bank ai-audit-job]', err);
      res.status(500).json({ error: '取消 AI 校题任务失败' });
    }
  });

  // 题库作者或管理员：暂存手动修改后的错题建议答案与解析
  router.put('/:id/ai-audit-jobs/:jobId/items/:questionId', requireAuth, async (req, res) => {
    try {
      const access = await findBankWithAccess(String(req.params.id), req.user!.userId, req.user!.role);
      if (!access || !access.canEdit) {
        res.status(403).json({ error: '仅题库作者或管理员可编辑校题修正内容' });
        return;
      }

      const jobId = String(req.params.jobId || '');
      const questionId = String(req.params.questionId || '');
      if (!isUuid(jobId) || !isUuid(questionId)) {
        res.status(404).json({ error: '校题任务或题目不存在' });
        return;
      }

      const job = await getBankAuditJobManager(db).updateJobItem(access.bank.id, jobId, questionId, {
        suggestedAnswer:
          req.body?.suggestedAnswer !== undefined
            ? String(req.body.suggestedAnswer)
            : req.body?.answer !== undefined
              ? String(req.body.answer)
              : undefined,
        suggestedExplanation:
          req.body?.suggestedExplanation !== undefined
            ? String(req.body.suggestedExplanation)
            : req.body?.explanation !== undefined
              ? String(req.body.explanation)
              : undefined,
      });
      if (!job) {
        res.status(404).json({ error: '校题任务不存在' });
        return;
      }
      res.json({ job });
    } catch (err) {
      console.error('[update bank ai-audit-job item]', err);
      const msg = err instanceof Error ? err.message : '保存校题修正草稿失败';
      res.status(msg.includes('未在') ? 404 : 500).json({ error: msg });
    }
  });

  // 题库作者或管理员：将已核验/手工修改后的错题答案合并进当前题库
  router.post('/:id/ai-audit-jobs/:jobId/apply', requireAuth, async (req, res) => {
    try {
      const access = await findBankWithAccess(String(req.params.id), req.user!.userId, req.user!.role);
      if (!access || !access.canEdit) {
        res.status(403).json({ error: '仅题库作者或管理员可合并答案修正' });
        return;
      }

      const jobId = String(req.params.jobId || '');
      if (!isUuid(jobId)) {
        res.status(404).json({ error: '校题任务不存在' });
        return;
      }

      const rawFixes = Array.isArray(req.body?.fixes)
        ? (req.body.fixes as Array<Record<string, unknown>>)
        : [];
      if (rawFixes.length === 0) {
        res.status(400).json({ error: '请至少选择 1 道需要合并修正的题目' });
        return;
      }

      const result = await getBankAuditJobManager(db).applyJobFixes(access.bank.id, jobId, rawFixes);
      res.json(result);
    } catch (err) {
      console.error('[apply bank ai-audit-job fixes]', err);
      const msg = err instanceof Error ? err.message : '合并答案修正进题库失败';
      res.status(msg.includes('不存在') ? 404 : 500).json({ error: msg });
    }
  });

  // 私有题库私密分享管理（仅作者或管理员可读写分享设置；被分享者仅允许移除自己）
  router.get('/:id/shares', requireAuth, async (req, res) => {
    try {
      const access = await findBankWithAccess(String(req.params.id), req.user!.userId, req.user!.role);
      if (!access || !access.canManageShare) {
        res.status(403).json({ error: '仅题库创建者或管理员可管理分享与协作设置' });
        return;
      }

      const payload = await buildShareSettingsPayload(access.bank);
      res.json(payload);
    } catch (err) {
      console.error('[get bank shares]', err);
      res.status(500).json({ error: '获取私密分享设置失败' });
    }
  });

  router.put('/:id/share-settings', requireAuth, async (req, res) => {
    try {
      const access = await findBankWithAccess(String(req.params.id), req.user!.userId, req.user!.role);
      if (!access || !access.canManageShare) {
        res.status(403).json({ error: '仅题库创建者或管理员可修改私密分享设置' });
        return;
      }

      const nextEnabled = isPresent(req.body?.shareEnabled)
        ? Boolean(req.body.shareEnabled)
        : Boolean(access.bank.share_enabled);
      const resetCode = Boolean(req.body?.resetCode);
      const clearPassword = Boolean(req.body?.clearPassword);

      let nextCode = access.bank.share_code || '';
      if (resetCode || (nextEnabled && !nextCode)) {
        nextCode = await generateUniqueBankShareCode(db);
      }

      let nextPassword = access.bank.share_password || '';
      if (clearPassword) {
        nextPassword = '';
      } else if (isPresent(req.body?.sharePassword)) {
        nextPassword = String(req.body.sharePassword).trim();
      }

      let nextExpiresAt: Date | null = access.bank.share_expires_at
        ? new Date(access.bank.share_expires_at)
        : null;
      if (req.body?.shareExpiresAt !== undefined) {
        const parsedExp = parseOptionalExpiresAt(req.body.shareExpiresAt);
        if (!parsedExp.ok) {
          res.status(400).json({ error: parsedExp.error });
          return;
        }
        nextExpiresAt = parsedExp.value;
      }

      let nextMaxUses: number | null =
        access.bank.share_max_uses !== null && access.bank.share_max_uses !== undefined
          ? Number(access.bank.share_max_uses)
          : null;
      if (req.body?.shareMaxUses !== undefined) {
        const parsedMax = parseOptionalMaxUses(req.body.shareMaxUses);
        if (!parsedMax.ok) {
          res.status(400).json({ error: parsedMax.error });
          return;
        }
        nextMaxUses = parsedMax.value;
      }

      // 严禁私密分享改变 visibility（保持原题库私有性质）
      await db.query(
        `UPDATE question_banks
         SET share_enabled = $1,
             share_code = NULLIF($2, ''),
             share_password = $3,
             share_expires_at = $4,
             share_max_uses = $5,
             updated_at = NOW()
         WHERE id = $6`,
        [nextEnabled, nextCode, nextPassword, nextExpiresAt, nextMaxUses, access.bank.id]
      );

      const payload = await buildShareSettingsPayload({
        id: access.bank.id,
        share_enabled: nextEnabled,
        share_code: nextCode,
        share_password: nextPassword,
        share_expires_at: nextExpiresAt,
        share_max_uses: nextMaxUses,
      });
      res.json(payload);
    } catch (err) {
      console.error('[update bank share settings]', err);
      res.status(500).json({ error: '更新私密分享设置失败' });
    }
  });

  // 创建独立 / 一次性 / 协作者 / 按章节邀请链接
  router.post('/:id/share-links', requireAuth, async (req, res) => {
    try {
      const access = await findBankWithAccess(String(req.params.id), req.user!.userId, req.user!.role);
      if (!access || !access.canManageShare) {
        res.status(403).json({ error: '仅题库创建者或管理员可创建独立邀请链接' });
        return;
      }

      const label = String(req.body?.label ?? '').trim().slice(0, 60);
      const role = normalizeBankShareRole(req.body?.role);
      const password = String(req.body?.password ?? '').trim();
      const parsedExp = parseOptionalExpiresAt(req.body?.expiresAt);
      if (!parsedExp.ok) {
        res.status(400).json({ error: parsedExp.error });
        return;
      }
      const parsedMax = parseOptionalMaxUses(req.body?.maxUses);
      if (!parsedMax.ok) {
        res.status(400).json({ error: parsedMax.error });
        return;
      }

      const requestedChapterIds = parseUuidArray(req.body?.chapterIds);
      let validChapterIds: string[] = [];
      if (requestedChapterIds.length > 0) {
        const { rows: chRows } = await db.query<{ id: string }>(
          'SELECT id FROM chapters WHERE bank_id = $1 AND id = ANY($2::uuid[])',
          [access.bank.id, requestedChapterIds]
        );
        validChapterIds = chRows.map((c) => String(c.id));
        if (validChapterIds.length === 0) {
          res.status(400).json({ error: '所选章节均不存在于当前题库' });
          return;
        }
      }

      const code = await generateUniqueBankShareCode(db);
      const { rows } = await db.query<{ id: string }>(
        `INSERT INTO bank_share_links (bank_id, code, label, role, password, expires_at, max_uses, chapter_ids, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)
         RETURNING id`,
        [
          access.bank.id,
          code,
          label,
          role,
          password,
          parsedExp.value,
          parsedMax.value,
          JSON.stringify(validChapterIds),
          req.user!.userId,
        ]
      );

      const settings = await buildShareSettingsPayload(access.bank);
      const link = settings.links.find((l) => l.id === String(rows[0].id)) || null;
      res.status(201).json({ link, settings });
    } catch (err) {
      console.error('[create bank share link]', err);
      res.status(500).json({ error: '创建独立邀请链接失败' });
    }
  });

  router.put('/:id/share-links/:linkId', requireAuth, async (req, res) => {
    try {
      const access = await findBankWithAccess(String(req.params.id), req.user!.userId, req.user!.role);
      if (!access || !access.canManageShare) {
        res.status(403).json({ error: '仅题库创建者或管理员可修改邀请链接' });
        return;
      }
      const linkId = String(req.params.linkId || '');
      if (!isUuid(linkId)) {
        res.status(404).json({ error: '邀请链接不存在' });
        return;
      }

      const { rows: existingRows } = await db.query<{
        id: string;
        label: string;
        role: string;
        password: string;
        expires_at: Date | string | null;
        max_uses: number | null;
        chapter_ids: unknown;
        is_active: boolean;
      }>('SELECT * FROM bank_share_links WHERE id = $1 AND bank_id = $2 LIMIT 1', [
        linkId,
        access.bank.id,
      ]);
      if (existingRows.length === 0) {
        res.status(404).json({ error: '邀请链接不存在' });
        return;
      }
      const existing = existingRows[0];

      const nextLabel = isPresent(req.body?.label)
        ? String(req.body.label).trim().slice(0, 60)
        : String(existing.label || '');
      const nextRole = isPresent(req.body?.role)
        ? normalizeBankShareRole(req.body.role)
        : normalizeBankShareRole(existing.role);
      const nextActive = isPresent(req.body?.isActive)
        ? Boolean(req.body.isActive)
        : Boolean(existing.is_active);
      let nextPassword = String(existing.password || '');
      if (Boolean(req.body?.clearPassword)) {
        nextPassword = '';
      } else if (isPresent(req.body?.password)) {
        nextPassword = String(req.body.password).trim();
      }

      let nextExpiresAt: Date | null = existing.expires_at ? new Date(existing.expires_at) : null;
      if (req.body?.expiresAt !== undefined) {
        const parsedExp = parseOptionalExpiresAt(req.body.expiresAt);
        if (!parsedExp.ok) {
          res.status(400).json({ error: parsedExp.error });
          return;
        }
        nextExpiresAt = parsedExp.value;
      }

      let nextMaxUses: number | null =
        existing.max_uses !== null && existing.max_uses !== undefined ? Number(existing.max_uses) : null;
      if (req.body?.maxUses !== undefined) {
        const parsedMax = parseOptionalMaxUses(req.body.maxUses);
        if (!parsedMax.ok) {
          res.status(400).json({ error: parsedMax.error });
          return;
        }
        nextMaxUses = parsedMax.value;
      }

      let nextChapterIds = parseUuidArray(existing.chapter_ids);
      if (req.body?.chapterIds !== undefined) {
        const requestedChapterIds = parseUuidArray(req.body.chapterIds);
        if (requestedChapterIds.length > 0) {
          const { rows: chRows } = await db.query<{ id: string }>(
            'SELECT id FROM chapters WHERE bank_id = $1 AND id = ANY($2::uuid[])',
            [access.bank.id, requestedChapterIds]
          );
          nextChapterIds = chRows.map((c) => String(c.id));
        } else {
          nextChapterIds = [];
        }
      }

      await db.query(
        `UPDATE bank_share_links
         SET label = $1, role = $2, password = $3, expires_at = $4, max_uses = $5, chapter_ids = $6::jsonb, is_active = $7
         WHERE id = $8 AND bank_id = $9`,
        [
          nextLabel,
          nextRole,
          nextPassword,
          nextExpiresAt,
          nextMaxUses,
          JSON.stringify(nextChapterIds),
          nextActive,
          linkId,
          access.bank.id,
        ]
      );

      const settings = await buildShareSettingsPayload(access.bank);
      const link = settings.links.find((l) => l.id === linkId) || null;
      res.json({ link, settings });
    } catch (err) {
      console.error('[update bank share link]', err);
      res.status(500).json({ error: '更新邀请链接失败' });
    }
  });

  router.delete('/:id/share-links/:linkId', requireAuth, async (req, res) => {
    try {
      const access = await findBankWithAccess(String(req.params.id), req.user!.userId, req.user!.role);
      if (!access || !access.canManageShare) {
        res.status(403).json({ error: '仅题库创建者或管理员可删除邀请链接' });
        return;
      }
      const linkId = String(req.params.linkId || '');
      if (!isUuid(linkId)) {
        res.status(404).json({ error: '邀请链接不存在' });
        return;
      }
      await db.query('DELETE FROM bank_share_links WHERE id = $1 AND bank_id = $2', [
        linkId,
        access.bank.id,
      ]);
      const settings = await buildShareSettingsPayload(access.bank);
      res.json({ ok: true, settings });
    } catch (err) {
      console.error('[delete bank share link]', err);
      res.status(500).json({ error: '删除邀请链接失败' });
    }
  });

  router.post('/:id/shares', requireAuth, async (req, res) => {
    try {
      const access = await findBankWithAccess(String(req.params.id), req.user!.userId, req.user!.role);
      if (!access || !access.canManageShare) {
        res.status(403).json({ error: '仅题库创建者或管理员可添加定向分享对象' });
        return;
      }

      const account = String(req.body?.account ?? req.body?.username ?? req.body?.email ?? '').trim();
      if (!account) {
        res.status(400).json({ error: '请输入需要分享的对方用户名或邮箱' });
        return;
      }

      const role = normalizeBankShareRole(req.body?.role);
      const requestedChapterIds = parseUuidArray(req.body?.allowedChapterIds ?? req.body?.chapterIds);
      let validChapterIds: string[] = [];
      if (requestedChapterIds.length > 0) {
        const { rows: chRows } = await db.query<{ id: string }>(
          'SELECT id FROM chapters WHERE bank_id = $1 AND id = ANY($2::uuid[])',
          [access.bank.id, requestedChapterIds]
        );
        validChapterIds = chRows.map((c) => String(c.id));
      }

      const { rows: targetRows } = await db.query<{ id: string }>(
        `SELECT id FROM users
         WHERE LOWER(username) = LOWER($1) OR LOWER(email) = LOWER($1)
         LIMIT 1`,
        [account]
      );
      if (targetRows.length === 0) {
        res.status(404).json({ error: '未找到该用户名或邮箱对应的注册用户' });
        return;
      }

      const targetUserId = targetRows[0].id;
      if (targetUserId === access.bank.owner_id) {
        res.status(400).json({ error: '无需授权给题库创建者本人' });
        return;
      }

      await db.query(
        `INSERT INTO bank_shares (bank_id, user_id, granted_by, via, role, allowed_chapter_ids, last_seen_version)
         VALUES (
           $1, $2, $3, 'direct', $4, $5::jsonb,
           COALESCE((SELECT content_version FROM question_banks WHERE id = $1), 1)
         )
         ON CONFLICT (bank_id, user_id) DO UPDATE
         SET role = EXCLUDED.role, allowed_chapter_ids = EXCLUDED.allowed_chapter_ids`,
        [access.bank.id, targetUserId, req.user!.userId, role, JSON.stringify(validChapterIds)]
      );

      const members = await listBankShareMembers(db, access.bank.id);
      res.status(201).json({ members });
    } catch (err) {
      console.error('[add bank share member]', err);
      res.status(500).json({ error: '添加定向分享成员失败' });
    }
  });

  router.put('/:id/shares/:targetUserId', requireAuth, async (req, res) => {
    try {
      const bankId = String(req.params.id);
      const targetUserId = String(req.params.targetUserId);
      const access = await findBankWithAccess(bankId, req.user!.userId, req.user!.role);
      if (!access || !access.canManageShare) {
        res.status(403).json({ error: '仅题库创建者或管理员可调整成员权限' });
        return;
      }
      if (!isUuid(targetUserId)) {
        res.status(404).json({ error: '成员不存在' });
        return;
      }

      const { rows: existingRows } = await db.query<{
        role: string;
        allowed_chapter_ids: unknown;
      }>('SELECT role, allowed_chapter_ids FROM bank_shares WHERE bank_id = $1 AND user_id = $2 LIMIT 1', [
        access.bank.id,
        targetUserId,
      ]);
      if (existingRows.length === 0) {
        res.status(404).json({ error: '该用户不在已授权成员列表中' });
        return;
      }

      const nextRole = isPresent(req.body?.role)
        ? normalizeBankShareRole(req.body.role)
        : normalizeBankShareRole(existingRows[0].role);
      let nextChapters = parseUuidArray(existingRows[0].allowed_chapter_ids);
      const rawChapters = req.body?.allowedChapterIds ?? req.body?.chapterIds;
      if (rawChapters !== undefined) {
        const reqIds = parseUuidArray(rawChapters);
        if (reqIds.length > 0) {
          const { rows: chRows } = await db.query<{ id: string }>(
            'SELECT id FROM chapters WHERE bank_id = $1 AND id = ANY($2::uuid[])',
            [access.bank.id, reqIds]
          );
          nextChapters = chRows.map((c) => String(c.id));
        } else {
          nextChapters = [];
        }
      }

      await db.query(
        `UPDATE bank_shares
         SET role = $1, allowed_chapter_ids = $2::jsonb
         WHERE bank_id = $3 AND user_id = $4`,
        [nextRole, JSON.stringify(nextChapters), access.bank.id, targetUserId]
      );

      const members = await listBankShareMembers(db, access.bank.id);
      res.json({ ok: true, members });
    } catch (err) {
      console.error('[update bank share member]', err);
      res.status(500).json({ error: '修改成员权限失败' });
    }
  });

  router.delete('/:id/shares/:targetUserId', requireAuth, async (req, res) => {
    try {
      const bankId = String(req.params.id);
      const targetUserId = String(req.params.targetUserId);
      const access = await findBankWithAccess(bankId, req.user!.userId, req.user!.role);
      if (!access) {
        res.status(404).json({ error: '题库不存在' });
        return;
      }

      const isSelfExit = targetUserId === req.user!.userId;
      if (!access.canManageShare && !isSelfExit) {
        res.status(403).json({ error: '无权撤销他人的分享访问权限' });
        return;
      }

      await db.query('DELETE FROM bank_shares WHERE bank_id = $1 AND user_id = $2', [
        access.bank.id,
        targetUserId,
      ]);

      const members = access.canManageShare ? await listBankShareMembers(db, access.bank.id) : [];
      res.json({ ok: true, members });
    } catch (err) {
      console.error('[remove bank share member]', err);
      res.status(500).json({ error: '移除分享成员失败' });
    }
  });

  // 章节管理
  router.post('/:id/chapters', requireAuth, async (req, res) => {
    try {
      const access = await findBankWithAccess(String(req.params.id), req.user!.userId, req.user!.role);
      if (!access || !access.canEdit || access.allowedChapterIds.length > 0) {
        res.status(403).json({ error: '无权管理此题库章节' });
        return;
      }
      const title = String(req.body?.title ?? '').trim();
      if (!title) {
        res.status(400).json({ error: '章节名称不能为空' });
        return;
      }
      const { rows: maxRows } = await db.query<{ max_order: number | null }>(
        'SELECT MAX(sort_order) AS max_order FROM chapters WHERE bank_id = $1',
        [access.bank.id]
      );
      const nextOrder = Number(maxRows[0]?.max_order ?? 0) + 1;
      const { rows } = await db.query<{ id: string }>(
        'INSERT INTO chapters (bank_id, title, sort_order) VALUES ($1, $2, $3) RETURNING id',
        [access.bank.id, title, nextOrder]
      );
      await bumpBankContentVersion(
        db,
        access.bank.id,
        `新增章节「${title.slice(0, 24)}」`,
        req.user!.userId
      );
      res.status(201).json({ id: rows[0].id, bankId: access.bank.id, title, sortOrder: nextOrder, questionCount: 0 });
    } catch (err) {
      console.error('[create chapter]', err);
      res.status(500).json({ error: '创建章节失败' });
    }
  });

  router.put('/:id/chapters/:chapterId', requireAuth, async (req, res) => {
    try {
      const access = await findBankWithAccess(String(req.params.id), req.user!.userId, req.user!.role);
      if (!access || !access.canEdit) {
        res.status(403).json({ error: '无权修改此章节' });
        return;
      }
      const chId = String(req.params.chapterId);
      if (access.allowedChapterIds.length > 0 && !access.allowedChapterIds.includes(chId)) {
        res.status(403).json({ error: '无权修改未授权的章节' });
        return;
      }
      const title = String(req.body?.title ?? '').trim();
      if (!title) {
        res.status(400).json({ error: '章节名称不能为空' });
        return;
      }
      await db.query('UPDATE chapters SET title = $1 WHERE id = $2 AND bank_id = $3', [
        title,
        chId,
        access.bank.id,
      ]);
      await bumpBankContentVersion(
        db,
        access.bank.id,
        `重命名章节为「${title.slice(0, 24)}」`,
        req.user!.userId
      );
      res.json({ ok: true });
    } catch (err) {
      console.error('[update chapter]', err);
      res.status(500).json({ error: '更新章节失败' });
    }
  });

  router.delete('/:id/chapters/:chapterId', requireAuth, async (req, res) => {
    try {
      const access = await findBankWithAccess(String(req.params.id), req.user!.userId, req.user!.role);
      if (!access || !access.canEdit || access.allowedChapterIds.length > 0) {
        res.status(403).json({ error: '无权删除此章节' });
        return;
      }
      await db.query('DELETE FROM chapters WHERE id = $1 AND bank_id = $2', [
        req.params.chapterId,
        access.bank.id,
      ]);
      await bumpBankContentVersion(db, access.bank.id, '删除了 1 个章节', req.user!.userId);
      res.json({ ok: true });
    } catch (err) {
      console.error('[delete chapter]', err);
      res.status(500).json({ error: '删除章节失败' });
    }
  });

  // 单题 CRUD
  router.post('/:id/questions', requireAuth, async (req, res) => {
    try {
      const access = await findBankWithAccess(String(req.params.id), req.user!.userId, req.user!.role);
      if (!access || !access.canEdit) {
        res.status(403).json({ error: '无权向该题库添加题目' });
        return;
      }

      const type = String(req.body?.type ?? 'single') as QuestionType;
      const rawStem = String(req.body?.stem ?? '').trim();
      if (!rawStem) {
        res.status(400).json({ error: '题干不能为空' });
        return;
      }
      const chapterId = req.body?.chapterId ? String(req.body.chapterId) : null;
      if (
        access.allowedChapterIds.length > 0 &&
        (!chapterId || !access.allowedChapterIds.includes(chapterId))
      ) {
        res.status(403).json({ error: '仅限在已授权的章节内添加题目' });
        return;
      }
      const stem = normalizeCodeInText(rawStem);
      const options = sanitizeOptions(type, req.body?.options).map((opt) =>
        opt.content.includes('```') || opt.content.includes('\n')
          ? { ...opt, content: normalizeCodeInText(opt.content) }
          : opt
      );
      const answer = normalizeAnswer(type, String(req.body?.answer ?? ''));
      const rawExplanation = String(req.body?.explanation ?? '').trim();
      const explanation = rawExplanation ? normalizeCodeInText(rawExplanation) : '';
      const difficulty = Math.min(5, Math.max(1, Number(req.body?.difficulty ?? 2) || 2));
      const starRating = Math.min(5, Math.max(0, Math.round(Number(req.body?.starRating ?? 0) || 0)));
      const ratingReason = String(req.body?.ratingReason ?? '').trim().slice(0, 80);
      const tags = Array.isArray(req.body?.tags) ? req.body.tags.map(String) : [];

      const { rows: maxRows } = await db.query<{ max_order: number | null }>(
        'SELECT MAX(sort_order) AS max_order FROM questions WHERE bank_id = $1',
        [access.bank.id]
      );
      const sortOrder = Number(maxRows[0]?.max_order ?? 0) + 1;

      const { rows } = await db.query<{ id: string }>(
        `INSERT INTO questions (bank_id, chapter_id, type, stem, options, answer, explanation, difficulty, star_rating, rating_reason, rated_at, tags, sort_order)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10, $11, $12::jsonb, $13)
         RETURNING id`,
        [
          access.bank.id,
          chapterId,
          type,
          stem,
          JSON.stringify(options),
          answer,
          explanation,
          difficulty,
          starRating,
          ratingReason,
          starRating > 0 ? new Date() : null,
          JSON.stringify(tags),
          sortOrder,
        ]
      );
      await bumpBankContentVersion(db, access.bank.id, '新增了 1 道题目', req.user!.userId);

      res.status(201).json({ id: rows[0].id });
    } catch (err) {
      console.error('[create question]', err);
      res.status(500).json({ error: '添加题目失败' });
    }
  });

  router.post('/:id/questions/batch', requireAuth, async (req, res) => {
    try {
      const access = await findBankWithAccess(String(req.params.id), req.user!.userId, req.user!.role);
      if (!access || !access.canEdit || access.allowedChapterIds.length > 0) {
        res.status(403).json({ error: '无权批量导入题目到该题库' });
        return;
      }

      const items = Array.isArray(req.body?.questions) ? req.body.questions : [];
      const skipInvalid = Boolean(req.body?.skipInvalid);
      const skipDuplicates = Boolean(req.body?.skipDuplicates);
      const result = await batchInsertQuestionsToBank(db, {
        bankId: access.bank.id,
        items,
        skipInvalid,
        skipDuplicates,
      });

      if (!result.ok) {
        res.status(400).json({
          error: result.error,
          ...(result.invalidItems ? { invalidItems: result.invalidItems } : {}),
        });
        return;
      }

      res.status(201).json({
        insertedCount: result.insertedCount,
        skippedCount: result.skippedCount,
        duplicateSkippedCount: result.duplicateSkippedCount ?? 0,
      });
    } catch (err) {
      console.error('[batch insert questions]', err);
      res.status(500).json({ error: '批量导入题目失败' });
    }
  });

  router.put('/:id/questions/:qid', requireAuth, async (req, res) => {
    try {
      const access = await findBankWithAccess(String(req.params.id), req.user!.userId, req.user!.role);
      if (!access || !access.canEdit) {
        res.status(403).json({ error: '无权编辑此题目' });
        return;
      }

      const type = String(req.body?.type ?? 'single') as QuestionType;
      const rawStem = String(req.body?.stem ?? '').trim();
      if (!rawStem) {
        res.status(400).json({ error: '题干不能为空' });
        return;
      }
      const stem = normalizeCodeInText(rawStem);
      const options = sanitizeOptions(type, req.body?.options).map((opt) =>
        opt.content.includes('```') || opt.content.includes('\n')
          ? { ...opt, content: normalizeCodeInText(opt.content) }
          : opt
      );
      const answer = normalizeAnswer(type, String(req.body?.answer ?? ''));
      const rawExplanation = String(req.body?.explanation ?? '').trim();
      const explanation = rawExplanation ? normalizeCodeInText(rawExplanation) : '';
      const difficulty = Math.min(5, Math.max(1, Number(req.body?.difficulty ?? 2) || 2));
      const tags = Array.isArray(req.body?.tags) ? req.body.tags.map(String) : [];
      const chapterId = req.body?.chapterId ? String(req.body.chapterId) : null;

      const { rows: prevRows } = await db.query<{
        chapter_id: string | null;
        star_rating: number;
        rating_reason: string;
        rated_at: Date | string | null;
      }>('SELECT chapter_id, star_rating, rating_reason, rated_at FROM questions WHERE id = $1 AND bank_id = $2', [
        req.params.qid,
        access.bank.id,
      ]);
      const prevRating = prevRows[0];
      if (!prevRating) {
        res.status(404).json({ error: '题目不存在' });
        return;
      }
      if (access.allowedChapterIds.length > 0) {
        const oldCh = prevRating.chapter_id ? String(prevRating.chapter_id) : '';
        if (
          !access.allowedChapterIds.includes(oldCh) ||
          (chapterId && !access.allowedChapterIds.includes(chapterId))
        ) {
          res.status(403).json({ error: '无权编辑未授权章节的题目' });
          return;
        }
      }

      const starRating = isPresent(req.body?.starRating)
        ? Math.min(5, Math.max(0, Math.round(Number(req.body.starRating) || 0)))
        : Number(prevRating?.star_rating ?? 0);
      const ratingReason = isPresent(req.body?.ratingReason)
        ? String(req.body.ratingReason).trim().slice(0, 80)
        : String(prevRating?.rating_reason ?? '');
      const ratedAt =
        starRating > 0
          ? prevRating?.rated_at
            ? new Date(prevRating.rated_at)
            : new Date()
          : null;

      await db.query(
        `UPDATE questions
         SET chapter_id = $1, type = $2, stem = $3, options = $4::jsonb, answer = $5,
             explanation = $6, difficulty = $7, star_rating = $8, rating_reason = $9, rated_at = $10,
             tags = $11::jsonb, updated_at = NOW()
         WHERE id = $12 AND bank_id = $13`,
        [
          chapterId,
          type,
          stem,
          JSON.stringify(options),
          answer,
          explanation,
          difficulty,
          starRating,
          ratingReason,
          ratedAt,
          JSON.stringify(tags),
          req.params.qid,
          access.bank.id,
        ]
      );
      await bumpBankContentVersion(db, access.bank.id, '更新了题目内容或答案', req.user!.userId);

      res.json({ ok: true });
    } catch (err) {
      console.error('[update question]', err);
      res.status(500).json({ error: '更新题目失败' });
    }
  });

  router.delete('/:id/questions/:qid', requireAuth, async (req, res) => {
    try {
      const access = await findBankWithAccess(String(req.params.id), req.user!.userId, req.user!.role);
      if (!access || !access.canEdit) {
        res.status(403).json({ error: '无权删除此题目' });
        return;
      }
      if (access.allowedChapterIds.length > 0) {
        const { rows: qRows } = await db.query<{ chapter_id: string | null }>(
          'SELECT chapter_id FROM questions WHERE id = $1 AND bank_id = $2',
          [req.params.qid, access.bank.id]
        );
        const oldCh = qRows[0]?.chapter_id ? String(qRows[0].chapter_id) : '';
        if (qRows.length > 0 && !access.allowedChapterIds.includes(oldCh)) {
          res.status(403).json({ error: '无权删除未授权章节的题目' });
          return;
        }
      }
      await db.query('DELETE FROM questions WHERE id = $1 AND bank_id = $2', [
        req.params.qid,
        access.bank.id,
      ]);
      await bumpBankContentVersion(db, access.bank.id, '删除了 1 道题目', req.user!.userId);
      res.json({ ok: true });
    } catch (err) {
      console.error('[delete question]', err);
      res.status(500).json({ error: '删除题目失败' });
    }
  });

  router.get('/:id/export', requireAuth, exportLimiter, async (req, res) => {
    try {
      const access = await findBankWithAccess(String(req.params.id), req.user!.userId, req.user!.role);
      if (!access || !access.canRead) {
        res.status(404).json({ error: '题库不存在或无权导出' });
        return;
      }
      if (!access.canExport) {
        await recordSecurityEvent(db, {
          eventType: 'readonly_export_blocked',
          severity: 'warn',
          userId: req.user?.userId,
          clientIp: req.ip || req.socket.remoteAddress || '',
          path: req.originalUrl || `/api/banks/${access.bank.id}/export`,
          method: req.method,
          detail: `只读分享用户尝试导出 Excel 题库：${access.bank.title} (${access.bank.id})`,
          throttleKey: `ro_export:${req.user?.userId}:${access.bank.id}`,
          throttleMs: 60 * 1000,
        });
        res.status(403).json({ error: '该题库为只读分享模式，禁止导出题库文件' });
        return;
      }
      const onlyMistakes = req.query.onlyMistakes === 'true';
      const restrictedChapters = access.allowedChapterIds.length > 0;

      const { rows } = await db.query<Record<string, unknown>>(
        `SELECT q.*, c.title AS chapter_title
         FROM questions q
         LEFT JOIN chapters c ON c.id = q.chapter_id
         LEFT JOIN user_question_records r ON r.question_id = q.id AND r.user_id = $2
         WHERE q.bank_id = $1 ${onlyMistakes ? 'AND r.in_mistake_book = TRUE' : ''}
           ${restrictedChapters ? 'AND q.chapter_id = ANY($3::uuid[])' : ''}
         ORDER BY q.sort_order ASC, q.created_at ASC`,
        restrictedChapters
          ? [access.bank.id, req.user!.userId, access.allowedChapterIds]
          : [access.bank.id, req.user!.userId]
      );

      const items = rows.map((q) => ({
        chapterTitle: q.chapter_title ? String(q.chapter_title) : '',
        type: q.type as QuestionType,
        stem: String(q.stem),
        options: Array.isArray(q.options) ? (q.options as QuestionOption[]) : [],
        answer: String(q.answer),
        explanation: String(q.explanation || ''),
        difficulty: Number(q.difficulty ?? 2),
        tags: Array.isArray(q.tags) ? (q.tags as string[]) : [],
      }));

      const buffer = exportQuestionsToWorkbook(items, access.bank.title);
      const suffix = onlyMistakes ? '_错题本' : '';
      const filename = encodeURIComponent(`${access.bank.title}${suffix}.xlsx`);
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${filename}`);
      res.send(buffer);
    } catch (err) {
      console.error('[export bank]', err);
      res.status(500).json({ error: '导出题库失败' });
    }
  });

  router.get('/:id/export-word', requireAuth, exportLimiter, async (req, res) => {
    try {
      const access = await findBankWithAccess(String(req.params.id), req.user!.userId, req.user!.role);
      if (!access || !access.canRead) {
        res.status(404).json({ error: '题库不存在或无权导出' });
        return;
      }
      if (!access.canExport) {
        await recordSecurityEvent(db, {
          eventType: 'readonly_export_blocked',
          severity: 'warn',
          userId: req.user?.userId,
          clientIp: req.ip || req.socket.remoteAddress || '',
          path: req.originalUrl || `/api/banks/${access.bank.id}/export-word`,
          method: req.method,
          detail: `只读分享用户尝试导出 Word 题库：${access.bank.title} (${access.bank.id})`,
          throttleKey: `ro_export:${req.user?.userId}:${access.bank.id}`,
          throttleMs: 60 * 1000,
        });
        res.status(403).json({ error: '该题库为只读分享模式，禁止导出题库文件' });
        return;
      }
      const onlyMistakes = req.query.onlyMistakes === 'true';
      const restrictedChapters = access.allowedChapterIds.length > 0;

      const { rows } = await db.query<Record<string, unknown>>(
        `SELECT q.*, c.title AS chapter_title
         FROM questions q
         LEFT JOIN chapters c ON c.id = q.chapter_id
         LEFT JOIN user_question_records r ON r.question_id = q.id AND r.user_id = $2
         WHERE q.bank_id = $1 ${onlyMistakes ? 'AND r.in_mistake_book = TRUE' : ''}
           ${restrictedChapters ? 'AND q.chapter_id = ANY($3::uuid[])' : ''}
         ORDER BY q.sort_order ASC, q.created_at ASC`,
        restrictedChapters
          ? [access.bank.id, req.user!.userId, access.allowedChapterIds]
          : [access.bank.id, req.user!.userId]
      );

      const items = rows.map((q) => ({
        chapterTitle: q.chapter_title ? String(q.chapter_title) : '',
        type: q.type as QuestionType,
        stem: String(q.stem),
        options: Array.isArray(q.options) ? (q.options as QuestionOption[]) : [],
        answer: String(q.answer),
        explanation: String(q.explanation || ''),
        difficulty: Number(q.difficulty ?? 2),
        tags: Array.isArray(q.tags) ? (q.tags as string[]) : [],
      }));

      const buffer = exportQuestionsToDocx(items);
      const suffix = onlyMistakes ? '_错题本' : '';
      const filename = encodeURIComponent(`${access.bank.title}${suffix}.docx`);
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      );
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${filename}`);
      res.send(buffer);
    } catch (err) {
      console.error('[export bank word]', err);
      res.status(500).json({ error: '导出 Word 题库失败' });
    }
  });

  function computeStemSkeleton(rawStem: string): string {
    return String(rawStem || '')
      .replace(/!\[[^\]]*\]\([^)]+\)/g, '')
      .replace(/(?:〔|\[)\s*图片\s*\d+\s*(?:〕|\])/g, '')
      .replace(/```[a-zA-Z0-9_+#-]*\n?/g, '')
      .replace(/```/g, '')
      .replace(/_{2,}|＿{2,}/g, '')
      .replace(/[（(]\s*\d*\s*[)）]/g, '')
      .replace(/^\s*(?:【[^】]+】|\[[^\]]+\]|\d{1,4}\s*[.、．)）])\s*/g, '')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '');
  }

  function diceBigramSimilarity(a: string, b: string): number {
    if (!a || !b) return 0;
    if (a === b) return 1;
    if (a.length < 2 || b.length < 2) return 0;
    const bigramsA = new Map<string, number>();
    for (let i = 0; i < a.length - 1; i += 1) {
      const bg = a.slice(i, i + 2);
      bigramsA.set(bg, (bigramsA.get(bg) ?? 0) + 1);
    }
    let overlap = 0;
    for (let i = 0; i < b.length - 1; i += 1) {
      const bg = b.slice(i, i + 2);
      const cnt = bigramsA.get(bg) ?? 0;
      if (cnt > 0) {
        overlap += 1;
        bigramsA.set(bg, cnt - 1);
      }
    }
    return (2 * overlap) / (a.length - 1 + (b.length - 1));
  }

  function optionsEqualNormalized(a: QuestionOption[], b: QuestionOption[]): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (
        String(a[i]?.key ?? '').trim().toUpperCase() !==
          String(b[i]?.key ?? '').trim().toUpperCase() ||
        String(a[i]?.content ?? '').trim() !== String(b[i]?.content ?? '').trim()
      ) {
        return false;
      }
    }
    return true;
  }

  async function buildBankCompareAndReimportPayload(params: {
    bankId: string;
    bankTitle: string;
    filename: string;
    canEdit: boolean;
    allowedChapterIds: string[];
    drafts: ParsedQuestionDraft[];
  }): Promise<BankCompareResult> {
    const restrictedChapters = params.allowedChapterIds.length > 0;
    const { rows: bankRows } = await db.query<{
      id: string;
      type: QuestionType;
      stem: string;
      options: QuestionOption[];
      answer: string;
      explanation: string;
      difficulty: number;
      tags: string[];
      chapter_title: string | null;
    }>(
      `SELECT q.id, q.type, q.stem, q.options, q.answer, q.explanation,
              q.difficulty, q.tags, COALESCE(c.title, '') AS chapter_title
       FROM questions q
       LEFT JOIN chapters c ON c.id = q.chapter_id
       WHERE q.bank_id = $1
         ${restrictedChapters ? 'AND q.chapter_id = ANY($2::uuid[])' : ''}
       ORDER BY q.sort_order ASC, q.created_at ASC`,
      restrictedChapters ? [params.bankId, params.allowedChapterIds] : [params.bankId]
    );

    const bankItems = bankRows.map((q, idx) => ({
      questionId: String(q.id),
      index: idx + 1,
      type: q.type,
      stem: String(q.stem),
      options: Array.isArray(q.options) ? q.options : [],
      answer: String(q.answer ?? ''),
      explanation: String(q.explanation ?? ''),
      chapterTitle: String(q.chapter_title ?? '').trim(),
      difficulty: Number(q.difficulty ?? 2),
      tags: Array.isArray(q.tags) ? q.tags.map(String) : [],
      fp: computeStemFingerprint(q.stem),
      skeleton: computeStemSkeleton(q.stem),
    }));

    const bankByFp = new Map<string, number[]>();
    const bankBySkeleton = new Map<string, number[]>();
    bankItems.forEach((b, bIdx) => {
      if (b.fp) {
        const list = bankByFp.get(b.fp) ?? [];
        list.push(bIdx);
        bankByFp.set(b.fp, list);
      }
      if (b.skeleton && b.skeleton.length >= 4) {
        const list = bankBySkeleton.get(b.skeleton) ?? [];
        list.push(bIdx);
        bankBySkeleton.set(b.skeleton, list);
      }
    });

    const usedBankIdx = new Set<number>();
    const draftMatch = new Array<{ bankIdx: number; matchKind: 'exact' | 'skeleton' | 'similarity' } | null>(
      params.drafts.length
    ).fill(null);

    const draftMeta = params.drafts.map((d, idx) => ({
      idx,
      draft: d,
      fp: computeStemFingerprint(d.stem),
      skeleton: computeStemSkeleton(d.stem),
    }));

    // Stage 1: 精确指纹配对
    for (const dm of draftMeta) {
      if (!dm.fp) continue;
      const candidates = bankByFp.get(dm.fp);
      if (!candidates) continue;
      const hit = candidates.find((bIdx) => !usedBankIdx.has(bIdx));
      if (hit !== undefined) {
        usedBankIdx.add(hit);
        draftMatch[dm.idx] = { bankIdx: hit, matchKind: 'exact' };
      }
    }

    // Stage 2: 剥离图片/代码块/编号后的文本骨架配对（旧库无图 -> 新导有图可精准识别为同一题）
    for (const dm of draftMeta) {
      if (draftMatch[dm.idx] || !dm.skeleton || dm.skeleton.length < 4) continue;
      const candidates = bankBySkeleton.get(dm.skeleton);
      if (!candidates) continue;
      const hit = candidates.find((bIdx) => !usedBankIdx.has(bIdx));
      if (hit !== undefined) {
        usedBankIdx.add(hit);
        draftMatch[dm.idx] = { bankIdx: hit, matchKind: 'skeleton' };
      }
    }

    // Stage 3: 同题型 Dice bigram 相似度配对（>= 0.78，容忍题干排版/代码断行微调）
    for (const dm of draftMeta) {
      if (draftMatch[dm.idx] || dm.skeleton.length < 8) continue;
      let bestIdx = -1;
      let bestSim = 0;
      for (let bIdx = 0; bIdx < bankItems.length; bIdx += 1) {
        if (usedBankIdx.has(bIdx)) continue;
        const b = bankItems[bIdx];
        if (b.type !== dm.draft.type || b.skeleton.length < 8) continue;
        const lenRatio =
          Math.min(dm.skeleton.length, b.skeleton.length) /
          Math.max(dm.skeleton.length, b.skeleton.length);
        if (lenRatio < 0.6) continue;
        const sim = diceBigramSimilarity(dm.skeleton, b.skeleton);
        if (sim >= 0.78 && sim > bestSim) {
          bestSim = sim;
          bestIdx = bIdx;
        }
      }
      if (bestIdx >= 0) {
        usedBankIdx.add(bestIdx);
        draftMatch[dm.idx] = { bankIdx: bestIdx, matchKind: 'similarity' };
      }
    }

    const answerDiffs: BankCompareAnswerDiffItem[] = [];
    const onlyInFile: BankCompareFileOnlyItem[] = [];
    const modifiedPairs: BankReimportDiffPair[] = [];
    const unchangedPairs: BankReimportDiffPair[] = [];
    const addedPairs: BankReimportDiffPair[] = [];
    let sameCount = 0;

    draftMeta.forEach(({ idx, draft }) => {
      const m = draftMatch[idx];
      const newSide: BankReimportSideItem = {
        index: idx + 1,
        type: draft.type,
        stem: draft.stem,
        options: Array.isArray(draft.options) ? draft.options : [],
        answer: draft.answer || '',
        explanation: draft.explanation || '',
        chapterTitle: (draft.chapterTitle || '').trim(),
        difficulty: Number(draft.difficulty ?? 2),
        tags: Array.isArray(draft.tags) ? draft.tags : [],
      };

      if (!m) {
        onlyInFile.push({
          index: idx + 1,
          type: draft.type,
          stem: draft.stem,
          options: newSide.options,
          answer: newSide.answer,
          explanation: newSide.explanation,
          chapterTitle: newSide.chapterTitle,
          difficulty: newSide.difficulty,
          tags: newSide.tags,
        });
        addedPairs.push({
          pairId: `add-${idx + 1}`,
          status: 'added',
          matchKind: 'none',
          changedFields: [],
          oldItem: null,
          newItem: newSide,
        });
        return;
      }

      const old = bankItems[m.bankIdx];
      const oldSide: BankReimportSideItem = {
        questionId: old.questionId,
        index: old.index,
        type: old.type,
        stem: old.stem,
        options: old.options,
        answer: old.answer,
        explanation: old.explanation,
        chapterTitle: old.chapterTitle,
        difficulty: old.difficulty,
        tags: old.tags,
      };

      const ansMediaDiff =
        newSide.answer.includes('![') !== old.answer.includes('![') ||
        newSide.answer.includes('```') !== old.answer.includes('```');
      const sameAns =
        !ansMediaDiff &&
        (normalizeAnswer(old.type, old.answer) === normalizeAnswer(draft.type, newSide.answer) ||
          gradeQuestionAnswer(old.type, old.answer, newSide.answer).isCorrect);

      if (sameAns) {
        sameCount += 1;
      } else {
        answerDiffs.push({
          questionId: old.questionId,
          type: old.type,
          stem: old.stem,
          bankOptions: old.options,
          fileOptions: newSide.options,
          bankAnswer: old.answer,
          fileAnswer: newSide.answer,
          bankExplanation: old.explanation,
          fileExplanation: newSide.explanation,
        });
      }

      const changedFields: BankReimportChangeField[] = [];
      if (old.type !== newSide.type) changedFields.push('type');
      if (old.stem.trim() !== newSide.stem.trim()) changedFields.push('stem');
      if (!optionsEqualNormalized(old.options, newSide.options)) changedFields.push('options');
      if (!sameAns) changedFields.push('answer');
      if (newSide.explanation.trim() && old.explanation.trim() !== newSide.explanation.trim()) {
        changedFields.push('explanation');
      }
      if (newSide.chapterTitle && old.chapterTitle !== newSide.chapterTitle) {
        changedFields.push('chapter');
      }

      if (changedFields.length > 0) {
        modifiedPairs.push({
          pairId: `mod-${old.questionId}`,
          status: 'modified',
          matchKind: m.matchKind,
          changedFields,
          oldItem: oldSide,
          newItem: { ...newSide, questionId: old.questionId },
        });
      } else {
        unchangedPairs.push({
          pairId: `eq-${old.questionId}`,
          status: 'unchanged',
          matchKind: m.matchKind,
          changedFields: [],
          oldItem: oldSide,
          newItem: { ...newSide, questionId: old.questionId },
        });
      }
    });

    const onlyInBank: BankCompareBankOnlyItem[] = [];
    const removedPairs: BankReimportDiffPair[] = [];
    bankItems.forEach((b, bIdx) => {
      if (usedBankIdx.has(bIdx)) return;
      onlyInBank.push({
        questionId: b.questionId,
        type: b.type,
        stem: b.stem,
        answer: b.answer,
      });
      removedPairs.push({
        pairId: `rem-${b.questionId}`,
        status: 'removed',
        matchKind: 'none',
        changedFields: [],
        oldItem: {
          questionId: b.questionId,
          index: b.index,
          type: b.type,
          stem: b.stem,
          options: b.options,
          answer: b.answer,
          explanation: b.explanation,
          chapterTitle: b.chapterTitle,
          difficulty: b.difficulty,
          tags: b.tags,
        },
        newItem: null,
      });
    });

    const pairs: BankReimportDiffPair[] = [
      ...modifiedPairs,
      ...addedPairs,
      ...removedPairs,
      ...unchangedPairs,
    ];

    return {
      filename: params.filename,
      bankId: params.bankId,
      bankTitle: params.bankTitle,
      canEdit: params.canEdit && !restrictedChapters,
      fileQuestionCount: params.drafts.length,
      bankQuestionCount: bankItems.length,
      sameCount,
      answerDiffs,
      onlyInFile,
      onlyInBank,
      pairs,
      modifiedCount: modifiedPairs.length,
      unchangedCount: unchangedPairs.length,
      addedCount: addedPairs.length,
      removedCount: removedPairs.length,
    };
  }

  /**
   * POST /api/banks/:id/compare-file
   * 上传 Word (.docx)、Excel (.xlsx/.xls/.csv) 或文本/PDF 文档与当前题库逐题配对并同屏比对差异
   */
  router.post(
    '/:id/compare-file',
    requireAuth,
    compareUpload.single('file'),
    async (req, res) => {
      try {
        const access = await findBankWithAccess(
          String(req.params.id),
          req.user!.userId,
          req.user!.role
        );
        if (!access || !access.canRead) {
          res.status(404).json({ error: '题库不存在或无权访问' });
          return;
        }
        if (!req.file) {
          res.status(400).json({ error: '请先选择需要比对的 Word 或 Excel 文件' });
          return;
        }

        const originalName = fixMulterFilename(req.file.originalname);
        const inspection = await inspectUploadedDocument(req.file.buffer, originalName);
        if (!inspection.safe) {
          await recordSecurityEvent(db, {
            eventType: inspection.code || 'malware_file_blocked',
            severity:
              inspection.code === 'virus_detected' || inspection.code === 'malware_file_blocked'
                ? 'high'
                : 'warn',
            userId: req.user?.userId,
            clientIp: req.ip || req.socket.remoteAddress || '',
            path: req.originalUrl || `/api/banks/${access.bank.id}/compare-file`,
            method: req.method,
            detail: `比对文件 "${originalName}" (${req.file.buffer.length}B): ${inspection.reason}`,
          });
          res.status(400).json({ error: inspection.reason || '上传文件未通过安全检测' });
          return;
        }

        const lower = originalName.toLowerCase();
        let drafts: ParsedQuestionDraft[] = [];
        if (lower.endsWith('.docx') || lower.endsWith('.pdf') || isImageFilename(originalName)) {
          const triaged = await autoTriageUploadedImport(db, {
            buffer: req.file.buffer,
            filename: originalName,
            userId: req.user?.userId,
          });
          drafts = triaged.drafts;
        }
        if (drafts.length === 0) {
          const parsed = await parseUploadedFile(req.file.buffer, originalName);
          drafts = parsed.drafts;
        }
        if (drafts.length === 0) {
          res.status(400).json({
            error: '未能从该文件中识别出有效题目，请确认使用的是标准导题 Word/Excel 模板或规范题目排版',
          });
          return;
        }

        const payload = await buildBankCompareAndReimportPayload({
          bankId: access.bank.id,
          bankTitle: access.bank.title,
          filename: originalName,
          canEdit: access.canEdit,
          allowedChapterIds: access.allowedChapterIds,
          drafts,
        });
        res.json(payload);
      } catch (err) {
        console.error('[bank compare-file]', err);
        res.status(500).json({
          error: err instanceof Error ? err.message : '题库文件比对失败',
        });
      }
    }
  );

  /**
   * POST /api/banks/:id/reimport-preview
   * 使用导题中心已解析/AI 清洗后的题库草稿，与目标老题库生成全字段同屏对比预览
   */
  router.post('/:id/reimport-preview', requireAuth, async (req, res) => {
    try {
      const access = await findBankWithAccess(
        String(req.params.id),
        req.user!.userId,
        req.user!.role
      );
      if (!access || !access.canRead) {
        res.status(404).json({ error: '题库不存在或无权访问' });
        return;
      }

      const rawDrafts = Array.isArray(req.body?.drafts) ? (req.body.drafts as unknown[]) : [];
      if (rawDrafts.length === 0) {
        res.status(400).json({ error: '对比草稿列表为空' });
        return;
      }
      const filename = String(req.body?.filename ?? '当前导题工作台草稿').trim() || '当前导题工作台草稿';
      const normalizedDrafts = rawDrafts.map((item, idx) =>
        normalizeAndValidateDraft((item && typeof item === 'object' ? item : {}) as Record<string, unknown>, idx)
      );

      const payload = await buildBankCompareAndReimportPayload({
        bankId: access.bank.id,
        bankTitle: access.bank.title,
        filename,
        canEdit: access.canEdit,
        allowedChapterIds: access.allowedChapterIds,
        drafts: normalizedDrafts,
      });
      res.json(payload);
    } catch (err) {
      console.error('[bank reimport-preview]', err);
      res.status(500).json({
        error: err instanceof Error ? err.message : '生成重导比对预览失败',
      });
    }
  });

  /**
   * POST /api/banks/:id/compare-apply
   * 执行题库重导同步：支持全字段原地更新（保留刷题/错题/笔记记录）、仅覆盖答案、补导新增题及清理老库多余题
   */
  router.post('/:id/compare-apply', requireAuth, async (req, res) => {
    try {
      const access = await findBankWithAccess(
        String(req.params.id),
        req.user!.userId,
        req.user!.role
      );
      if (!access || !access.canEdit) {
        res.status(403).json({ error: '仅题库创建者、管理员或协作者（编辑权限）可执行重导与比对同步' });
        return;
      }

      const updateQuestions = Array.isArray(req.body?.updateQuestions)
        ? (req.body.updateQuestions as Array<{
            questionId?: string;
            type?: QuestionType;
            stem?: string;
            options?: QuestionOption[];
            answer?: string;
            explanation?: string;
            chapterTitle?: string;
            difficulty?: number;
            tags?: string[];
            onlyAnswerAndExplanation?: boolean;
          }>)
        : [];
      const overwriteAnswers = Array.isArray(req.body?.overwriteAnswers)
        ? (req.body.overwriteAnswers as Array<{
            questionId?: string;
            answer?: string;
            explanation?: string;
          }>)
        : [];
      const importDrafts = Array.isArray(req.body?.importDrafts)
        ? (req.body.importDrafts as ParsedQuestionDraft[])
        : [];
      const deleteQuestionIds = Array.isArray(req.body?.deleteQuestionIds)
        ? Array.from(
            new Set(
              (req.body.deleteQuestionIds as unknown[])
                .map((x) => String(x || '').trim())
                .filter((id) => isUuid(id))
            )
          )
        : [];

      if (
        updateQuestions.length === 0 &&
        overwriteAnswers.length === 0 &&
        importDrafts.length === 0 &&
        deleteQuestionIds.length === 0
      ) {
        res.status(400).json({ error: '请至少勾选一项要更新、导入或清理的题目' });
        return;
      }

      let updatedCount = 0;
      const updatedQuestionIds = new Set<string>();

      const chapterCache = new Map<string, string>();
      let maxChapterOrder = 0;
      if (updateQuestions.some((x) => x.chapterTitle && x.chapterTitle.trim())) {
        const { rows: chRows } = await db.query<{ id: string; title: string; sort_order: number }>(
          'SELECT id, title, sort_order FROM chapters WHERE bank_id = $1',
          [access.bank.id]
        );
        for (const ch of chRows) {
          chapterCache.set(ch.title.trim(), ch.id);
          if (ch.sort_order > maxChapterOrder) maxChapterOrder = ch.sort_order;
        }
      }

      for (const item of updateQuestions) {
        const qid = String(item.questionId || '').trim();
        if (!isUuid(qid)) continue;
        const { rows: curRows } = await db.query<{
          type: QuestionType;
          stem: string;
          options: QuestionOption[];
          answer: string;
          explanation: string;
          chapter_id: string | null;
          difficulty: number;
          tags: string[];
        }>(
          `SELECT type, stem, options, answer, explanation, chapter_id, difficulty, tags
           FROM questions WHERE id = $1 AND bank_id = $2`,
          [qid, access.bank.id]
        );
        if (curRows.length === 0) continue;
        const cur = curRows[0];
        const nextType = item.type || cur.type;
        const rawAns = item.answer !== undefined ? String(item.answer).trim() : cur.answer;
        const normalizedAns = rawAns ? normalizeAnswer(nextType, rawAns) : cur.answer;
        const nextExp =
          item.explanation !== undefined
            ? String(item.explanation).trim()
              ? normalizeCodeInText(String(item.explanation).trim())
              : cur.explanation
            : cur.explanation;

        if (item.onlyAnswerAndExplanation) {
          await db.query(
            `UPDATE questions SET answer = $1, explanation = $2, updated_at = NOW() WHERE id = $3 AND bank_id = $4`,
            [normalizedAns, nextExp, qid, access.bank.id]
          );
          updatedQuestionIds.add(qid);
          updatedCount += 1;
          continue;
        }

        const nextStem =
          item.stem !== undefined && String(item.stem).trim()
            ? normalizeCodeInText(String(item.stem).trim())
            : cur.stem;
        const rawOpts = Array.isArray(item.options) ? item.options : cur.options;
        const nextOpts = (Array.isArray(rawOpts) ? rawOpts : []).map((opt) =>
          opt.content && (opt.content.includes('```') || opt.content.includes('\n'))
            ? { ...opt, content: normalizeCodeInText(opt.content) }
            : opt
        );
        const nextDifficulty =
          item.difficulty !== undefined ? Number(item.difficulty) || cur.difficulty : cur.difficulty;
        const nextTags = Array.isArray(item.tags) ? item.tags : cur.tags;

        let nextChapterId = cur.chapter_id;
        const chTitle = String(item.chapterTitle ?? '').trim();
        if (chTitle) {
          if (chapterCache.has(chTitle)) {
            nextChapterId = chapterCache.get(chTitle)!;
          } else {
            maxChapterOrder += 1;
            const { rows: newCh } = await db.query<{ id: string }>(
              'INSERT INTO chapters (bank_id, title, sort_order) VALUES ($1, $2, $3) RETURNING id',
              [access.bank.id, chTitle, maxChapterOrder]
            );
            nextChapterId = newCh[0].id;
            chapterCache.set(chTitle, nextChapterId);
          }
        }

        await db.query(
          `UPDATE questions
           SET type = $1, stem = $2, options = $3::jsonb, answer = $4, explanation = $5,
               chapter_id = $6, difficulty = $7, tags = $8::jsonb, updated_at = NOW()
           WHERE id = $9 AND bank_id = $10`,
          [
            nextType,
            nextStem,
            JSON.stringify(nextOpts),
            normalizedAns,
            nextExp,
            nextChapterId,
            nextDifficulty,
            JSON.stringify(nextTags),
            qid,
            access.bank.id,
          ]
        );
        updatedQuestionIds.add(qid);
        updatedCount += 1;
      }

      for (const item of overwriteAnswers) {
        const qid = String(item.questionId || '').trim();
        const ans = String(item.answer ?? '').trim();
        if (!isUuid(qid) || !ans || updatedQuestionIds.has(qid)) continue;
        const { rows: curRows } = await db.query<{ type: QuestionType; explanation: string }>(
          `SELECT type, explanation FROM questions WHERE id = $1 AND bank_id = $2`,
          [qid, access.bank.id]
        );
        if (curRows.length === 0) continue;
        const normalized = normalizeAnswer(curRows[0].type, ans);
        const nextExp =
          item.explanation && item.explanation.trim()
            ? normalizeCodeInText(item.explanation.trim())
            : curRows[0].explanation;
        await db.query(
          `UPDATE questions SET answer = $1, explanation = $2, updated_at = NOW() WHERE id = $3 AND bank_id = $4`,
          [normalized, nextExp, qid, access.bank.id]
        );
        updatedQuestionIds.add(qid);
        updatedCount += 1;
      }

      let deletedCount = 0;
      if (deleteQuestionIds.length > 0) {
        const delRes = await db.query<{ id: string }>(
          `DELETE FROM questions WHERE bank_id = $1 AND id = ANY($2::uuid[]) RETURNING id`,
          [access.bank.id, deleteQuestionIds]
        );
        deletedCount = delRes.rows.length;
      }

      let importedCount = 0;
      let skippedCount = 0;
      if (importDrafts.length > 0) {
        const insertRes = await batchInsertQuestionsToBank(db, {
          bankId: access.bank.id,
          items: importDrafts,
          skipInvalid: true,
        });
        if (insertRes.ok) {
          importedCount = insertRes.insertedCount;
          skippedCount = insertRes.skippedCount;
        }
      }

      if (updatedCount > 0 || importedCount > 0 || deletedCount > 0) {
        await bumpBankContentVersion(
          db,
          access.bank.id,
          `题库重导同步：更新 ${updatedCount} 题，新增 ${importedCount} 题${
            deletedCount > 0 ? `，清理多余旧题 ${deletedCount} 题` : ''
          }`
        );
      }

      res.json({
        updatedCount,
        importedCount,
        skippedCount,
        deletedCount,
      });
    } catch (err) {
      console.error('[bank compare-apply]', err);
      res.status(500).json({ error: '同步重导结果失败' });
    }
  });

  return router;
}
