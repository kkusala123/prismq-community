import type { DbExecutor } from '../db/client.js';
import { shareCodeLookupCandidates } from '../../shared/shareCode.js';
import {
  sanitizeDisplayName,
  type BankShareLinkItem,
  type BankShareMember,
  type BankShareRole,
  type SharedBankPreview,
  type SharedBankUpdateItem,
} from '../../shared/types.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuidString(val: unknown): boolean {
  return UUID_RE.test(String(val || '').trim());
}

export function normalizeBankShareRole(raw: unknown): BankShareRole {
  return raw === 'editor' ? 'editor' : 'viewer';
}

export function parseUuidArray(raw: unknown): string[] {
  let arr: unknown[] = [];
  if (Array.isArray(raw)) {
    arr = raw;
  } else if (typeof raw === 'string' && raw.trim().startsWith('[')) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) arr = parsed;
    } catch {
      arr = [];
    }
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of arr) {
    const s = String(item || '').trim();
    if (UUID_RE.test(s) && !seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  }
  return out;
}

export function mergeAllowedChapterIds(existing: string[], incoming: string[]): string[] {
  if (existing.length === 0 || incoming.length === 0) return [];
  const merged = new Set<string>([...existing, ...incoming]);
  return Array.from(merged);
}

export function alreadyCoversChapters(existing: string[], incoming: string[]): boolean {
  if (existing.length === 0) return true;
  if (incoming.length === 0) return false;
  const set = new Set(existing);
  return incoming.every((id) => set.has(id));
}

export function computeExpiryAndCapacity(opts: {
  expiresAt: string | Date | null | undefined;
  maxUses: number | string | null | undefined;
  usedCount: number;
}): {
  expiresAt: string | null;
  isExpired: boolean;
  maxUses: number | null;
  usedCount: number;
  remainingUses: number | null;
  isFull: boolean;
} {
  let expiresAtIso: string | null = null;
  let isExpired = false;
  if (opts.expiresAt) {
    const d = new Date(opts.expiresAt);
    if (!Number.isNaN(d.getTime())) {
      expiresAtIso = d.toISOString();
      isExpired = d.getTime() <= Date.now();
    }
  }
  const usedCount = Math.max(0, Number(opts.usedCount ?? 0) || 0);
  const rawMax =
    opts.maxUses === null || opts.maxUses === undefined || opts.maxUses === ''
      ? null
      : Number(opts.maxUses);
  const maxUses = rawMax !== null && Number.isFinite(rawMax) && rawMax > 0 ? Math.floor(rawMax) : null;
  const remainingUses = maxUses === null ? null : Math.max(0, maxUses - usedCount);
  const isFull = maxUses !== null && usedCount >= maxUses;
  return {
    expiresAt: expiresAtIso,
    isExpired,
    maxUses,
    usedCount,
    remainingUses,
    isFull,
  };
}

export interface ResolvedBankShareCode {
  source: 'main' | 'link';
  linkId: string | null;
  bankId: string;
  ownerId: string;
  ownerName: string;
  title: string;
  description: string;
  category: string;
  visibility: 'private' | 'public';
  code: string;
  label: string;
  role: BankShareRole;
  password: string;
  requiresPassword: boolean;
  expiresAt: string | null;
  isExpired: boolean;
  maxUses: number | null;
  usedCount: number;
  remainingUses: number | null;
  isFull: boolean;
  isOneTime: boolean;
  chapterIds: string[];
  chapterNames: string[];
  questionCount: number;
  alreadyAccessible: boolean;
  existingShareViaThisLink: boolean;
}

export async function resolveBankShareCode(
  db: DbExecutor,
  rawCode: string,
  user?: { userId: string; role: string } | null
): Promise<ResolvedBankShareCode | null> {
  const cands = shareCodeLookupCandidates(rawCode);
  if (cands.length === 0) return null;
  const c1 = cands[0];
  const c2 = cands[1] || cands[0];

  // 1. 先匹配主分享码
  const { rows: mainRows } = await db.query<{
    id: string;
    owner_id: string;
    owner_name: string;
    owner_username: string;
    title: string;
    description: string;
    category: string;
    visibility: 'private' | 'public';
    share_code: string;
    share_password: string;
    share_expires_at: Date | string | null;
    share_max_uses: number | null;
    question_count: string | number;
    used_count: string | number;
  }>(
    `SELECT
       b.id, b.owner_id,
       CASE
         WHEN BTRIM(COALESCE(u.nickname, '')) = '' OR LOWER(BTRIM(u.nickname)) IN ('null', 'undefined')
         THEN u.username
         ELSE BTRIM(u.nickname)
       END AS owner_name,
       u.username AS owner_username,
       b.title, b.description, b.category, b.visibility,
       b.share_code, b.share_password, b.share_expires_at, b.share_max_uses,
       (SELECT COUNT(*) FROM questions q WHERE q.bank_id = b.id) AS question_count,
       (SELECT COUNT(*) FROM bank_shares bs WHERE bs.bank_id = b.id AND bs.via = 'code' AND bs.link_id IS NULL) AS used_count
     FROM question_banks b
     JOIN users u ON u.id = b.owner_id
     WHERE UPPER(b.share_code) IN ($1, $2)
       AND (b.share_enabled = TRUE OR b.visibility = 'public')
     LIMIT 1`,
    [c1, c2]
  );

  if (mainRows.length > 0) {
    const b = mainRows[0];
    const code = String(b.share_code || c1).trim().toUpperCase();
    const password = String(b.share_password || '').trim();
    const meta = computeExpiryAndCapacity({
      expiresAt: b.share_expires_at,
      maxUses: b.share_max_uses,
      usedCount: Number(b.used_count ?? 0),
    });

    let alreadyAccessible = false;
    if (user) {
      if (b.owner_id === user.userId || b.visibility === 'public' || user.role === 'admin') {
        alreadyAccessible = true;
      } else {
        const { rows: shareRows } = await db.query<{ allowed_chapter_ids: unknown }>(
          'SELECT allowed_chapter_ids FROM bank_shares WHERE bank_id = $1 AND user_id = $2 LIMIT 1',
          [b.id, user.userId]
        );
        if (shareRows.length > 0) {
          // 主分享码为全库只读权限；若已有全库权限则视为已可访问，若此前仅授权部分章节则允许继续加入补齐整库
          alreadyAccessible = alreadyCoversChapters(parseUuidArray(shareRows[0].allowed_chapter_ids), []);
        }
      }
    }

    return {
      source: 'main',
      linkId: null,
      bankId: String(b.id),
      ownerId: String(b.owner_id),
      ownerName: sanitizeDisplayName(b.owner_name, sanitizeDisplayName(b.owner_username, '匿名')),
      title: String(b.title),
      description: String(b.description || ''),
      category: String(b.category || '默认分类'),
      visibility: (b.visibility as 'private' | 'public') || 'private',
      code,
      label: '',
      role: 'viewer',
      password,
      requiresPassword: Boolean(password),
      ...meta,
      isOneTime: meta.maxUses === 1,
      chapterIds: [],
      chapterNames: [],
      questionCount: Number(b.question_count ?? 0),
      alreadyAccessible,
      existingShareViaThisLink: false,
    };
  }

  // 2. 再匹配多条独立邀请链接表 bank_share_links
  const { rows: linkRows } = await db.query<{
    link_id: string;
    bank_id: string;
    owner_id: string;
    owner_name: string;
    owner_username: string;
    title: string;
    description: string;
    category: string;
    visibility: 'private' | 'public';
    code: string;
    label: string;
    role: string;
    password: string;
    expires_at: Date | string | null;
    max_uses: number | null;
    used_count: number;
    chapter_ids: unknown;
  }>(
    `SELECT
       l.id AS link_id, l.bank_id, b.owner_id,
       CASE
         WHEN BTRIM(COALESCE(u.nickname, '')) = '' OR LOWER(BTRIM(u.nickname)) IN ('null', 'undefined')
         THEN u.username
         ELSE BTRIM(u.nickname)
       END AS owner_name,
       u.username AS owner_username,
       b.title, b.description, b.category, b.visibility,
       l.code, l.label, l.role, l.password, l.expires_at, l.max_uses, l.used_count, l.chapter_ids
     FROM bank_share_links l
     JOIN question_banks b ON b.id = l.bank_id
     JOIN users u ON u.id = b.owner_id
     WHERE UPPER(l.code) IN ($1, $2) AND l.is_active = TRUE
     LIMIT 1`,
    [c1, c2]
  );

  if (linkRows.length === 0) return null;
  const l = linkRows[0];
  const code = String(l.code || c1).trim().toUpperCase();
  const role = normalizeBankShareRole(l.role);
  const password = String(l.password || '').trim();
  const chapterIds = parseUuidArray(l.chapter_ids);

  let chapterNames: string[] = [];
  let questionCount = 0;
  if (chapterIds.length > 0) {
    const [chRes, qRes] = await Promise.all([
      db.query<{ id: string; title: string }>(
        `SELECT id, title FROM chapters WHERE bank_id = $1 AND id = ANY($2::uuid[]) ORDER BY sort_order ASC, created_at ASC`,
        [l.bank_id, chapterIds]
      ),
      db.query<{ cnt: string | number }>(
        `SELECT COUNT(*) AS cnt FROM questions WHERE bank_id = $1 AND chapter_id = ANY($2::uuid[])`,
        [l.bank_id, chapterIds]
      ),
    ]);
    chapterNames = chRes.rows.map((r) => String(r.title));
    questionCount = Number(qRes.rows[0]?.cnt ?? 0);
  } else {
    const { rows: qRes } = await db.query<{ cnt: string | number }>(
      'SELECT COUNT(*) AS cnt FROM questions WHERE bank_id = $1',
      [l.bank_id]
    );
    questionCount = Number(qRes[0]?.cnt ?? 0);
  }

  const meta = computeExpiryAndCapacity({
    expiresAt: l.expires_at,
    maxUses: l.max_uses,
    usedCount: Number(l.used_count ?? 0),
  });

  let alreadyAccessible = false;
  let existingShareViaThisLink = false;
  if (user) {
    if (l.owner_id === user.userId || user.role === 'admin') {
      alreadyAccessible = true;
    } else {
      const { rows: shareRows } = await db.query<{
        role: string;
        allowed_chapter_ids: unknown;
        link_id: string | null;
      }>(
        'SELECT role, allowed_chapter_ids, link_id FROM bank_shares WHERE bank_id = $1 AND user_id = $2 LIMIT 1',
        [l.bank_id, user.userId]
      );
      if (shareRows.length > 0) {
        const existingRole = normalizeBankShareRole(shareRows[0].role);
        const existingChapters = parseUuidArray(shareRows[0].allowed_chapter_ids);
        existingShareViaThisLink = shareRows[0].link_id === l.link_id;
        const roleCovered = existingRole === 'editor' || role === 'viewer';
        const chaptersCovered = alreadyCoversChapters(existingChapters, chapterIds);
        alreadyAccessible = roleCovered && chaptersCovered;
      }
    }
  }

  return {
    source: 'link',
    linkId: String(l.link_id),
    bankId: String(l.bank_id),
    ownerId: String(l.owner_id),
    ownerName: sanitizeDisplayName(l.owner_name, sanitizeDisplayName(l.owner_username, '匿名')),
    title: String(l.title),
    description: String(l.description || ''),
    category: String(l.category || '默认分类'),
    visibility: (l.visibility as 'private' | 'public') || 'private',
    code,
    label: String(l.label || ''),
    role,
    password,
    requiresPassword: Boolean(password),
    ...meta,
    isOneTime: meta.maxUses === 1,
    chapterIds,
    chapterNames,
    questionCount,
    alreadyAccessible,
    existingShareViaThisLink,
  };
}

export function toSharedBankPreview(
  resolved: ResolvedBankShareCode,
  isAuthenticated: boolean
): SharedBankPreview {
  return {
    id: resolved.bankId,
    title: resolved.title,
    description: resolved.description,
    category: resolved.category,
    ownerName: resolved.ownerName,
    visibility: resolved.visibility,
    questionCount: resolved.questionCount,
    requiresPassword: resolved.requiresPassword,
    alreadyAccessible: resolved.alreadyAccessible,
    requiresAuth: !isAuthenticated,
    shareRole: resolved.role,
    expiresAt: resolved.expiresAt,
    maxUses: resolved.maxUses,
    usedCount: resolved.usedCount,
    remainingUses: resolved.remainingUses,
    isExpired: resolved.isExpired,
    isFull: resolved.isFull,
    isOneTime: resolved.isOneTime,
    linkLabel: resolved.label,
    chapterIds: resolved.chapterIds,
    chapterNames: resolved.chapterNames,
  };
}

export async function listBankShareLinks(db: DbExecutor, bankId: string): Promise<BankShareLinkItem[]> {
  const [linkRes, chRes] = await Promise.all([
    db.query<{
      id: string;
      bank_id: string;
      code: string;
      label: string;
      role: string;
      password: string;
      expires_at: Date | string | null;
      max_uses: number | null;
      used_count: number;
      chapter_ids: unknown;
      is_active: boolean;
      created_at: Date | string;
    }>(
      `SELECT id, bank_id, code, label, role, password, expires_at, max_uses, used_count, chapter_ids, is_active, created_at
       FROM bank_share_links
       WHERE bank_id = $1
       ORDER BY created_at DESC`,
      [bankId]
    ),
    db.query<{ id: string; title: string }>(
      'SELECT id, title FROM chapters WHERE bank_id = $1 ORDER BY sort_order ASC, created_at ASC',
      [bankId]
    ),
  ]);

  const chapterMap = new Map(chRes.rows.map((c) => [String(c.id), String(c.title)]));

  return linkRes.rows.map((r) => {
    const chIds = parseUuidArray(r.chapter_ids).filter((id) => chapterMap.has(id));
    const meta = computeExpiryAndCapacity({
      expiresAt: r.expires_at,
      maxUses: r.max_uses,
      usedCount: Number(r.used_count ?? 0),
    });
    return {
      id: String(r.id),
      bankId: String(r.bank_id),
      code: String(r.code),
      label: String(r.label || ''),
      role: normalizeBankShareRole(r.role),
      hasPassword: Boolean(String(r.password || '').trim()),
      expiresAt: meta.expiresAt,
      maxUses: meta.maxUses,
      usedCount: meta.usedCount,
      remainingUses: meta.remainingUses,
      isExpired: meta.isExpired,
      isFull: meta.isFull,
      chapterIds: chIds,
      chapterNames: chIds.map((id) => chapterMap.get(id)!),
      isActive: Boolean(r.is_active),
      createdAt: new Date(String(r.created_at)).toISOString(),
    };
  });
}

export async function listBankShareMembers(db: DbExecutor, bankId: string): Promise<BankShareMember[]> {
  const { rows } = await db.query<{
    user_id: string;
    username: string;
    email: string;
    nickname: string;
    via: string;
    role: string;
    allowed_chapter_ids: unknown;
    link_id: string | null;
    link_label: string | null;
    created_at: Date | string;
  }>(
    `SELECT bs.user_id, u.username, u.email, u.nickname, bs.via,
            bs.role, bs.allowed_chapter_ids, bs.link_id,
            bsl.label AS link_label, bs.created_at
     FROM bank_shares bs
     JOIN users u ON u.id = bs.user_id
     LEFT JOIN bank_share_links bsl ON bsl.id = bs.link_id
     WHERE bs.bank_id = $1
     ORDER BY bs.created_at DESC`,
    [bankId]
  );

  return rows.map((r) => ({
    userId: String(r.user_id),
    username: String(r.username),
    email: String(r.email),
    nickname: sanitizeDisplayName(r.nickname, String(r.username)),
    via: r.via === 'code' ? 'code' : r.via === 'subscribe' ? 'subscribe' : 'direct',
    role: normalizeBankShareRole(r.role),
    allowedChapterIds: parseUuidArray(r.allowed_chapter_ids),
    linkId: r.link_id ? String(r.link_id) : null,
    linkLabel: r.link_label ? String(r.link_label) : undefined,
    createdAt: new Date(String(r.created_at)).toISOString(),
  }));
}

export async function bumpBankContentVersion(
  db: DbExecutor,
  bankId: string,
  summary: string,
  actorUserId?: string
): Promise<number> {
  const cleanSummary = String(summary || '').trim().slice(0, 120);
  const { rows } = await db.query<{ content_version: number }>(
    `UPDATE question_banks
     SET content_version = COALESCE(content_version, 1) + 1,
         last_change_summary = $2,
         last_content_updated_at = NOW(),
         updated_at = NOW()
     WHERE id = $1
     RETURNING content_version`,
    [bankId, cleanSummary]
  );
  const nextVersion = Number(rows[0]?.content_version ?? 1);
  if (actorUserId) {
    await db.query(
      `UPDATE bank_shares
       SET last_seen_version = $1
       WHERE bank_id = $2 AND user_id = $3`,
      [nextVersion, bankId, actorUserId]
    );
  }
  return nextVersion;
}

export async function countSharedBankUpdates(db: DbExecutor, userId: string): Promise<number> {
  const { rows } = await db.query<{ cnt: string | number }>(
    `SELECT COUNT(*) AS cnt
     FROM bank_shares bs
     JOIN question_banks b ON b.id = bs.bank_id
     WHERE bs.user_id = $1
       AND b.owner_id <> $1
       AND (b.visibility = 'public' OR bs.via <> 'subscribe')
       AND COALESCE(b.content_version, 1) > COALESCE(bs.last_seen_version, 1)`,
    [userId]
  );
  return Number(rows[0]?.cnt ?? 0);
}

export async function listSharedBankUpdates(
  db: DbExecutor,
  userId: string
): Promise<SharedBankUpdateItem[]> {
  const { rows } = await db.query<{
    bank_id: string;
    title: string;
    owner_name: string;
    owner_username: string;
    category: string;
    content_version: number;
    last_seen_version: number;
    last_change_summary: string;
    last_content_updated_at: Date | string;
  }>(
    `SELECT
       b.id AS bank_id,
       b.title,
       b.category,
       COALESCE(b.content_version, 1) AS content_version,
       COALESCE(bs.last_seen_version, 1) AS last_seen_version,
       COALESCE(b.last_change_summary, '') AS last_change_summary,
       COALESCE(b.last_content_updated_at, b.updated_at) AS last_content_updated_at,
       CASE
         WHEN BTRIM(COALESCE(u.nickname, '')) = '' OR LOWER(BTRIM(u.nickname)) IN ('null', 'undefined')
         THEN u.username
         ELSE BTRIM(u.nickname)
       END AS owner_name,
       u.username AS owner_username
     FROM bank_shares bs
     JOIN question_banks b ON b.id = bs.bank_id
     JOIN users u ON u.id = b.owner_id
     WHERE bs.user_id = $1
       AND b.owner_id <> $1
       AND (b.visibility = 'public' OR bs.via <> 'subscribe')
       AND COALESCE(b.content_version, 1) > COALESCE(bs.last_seen_version, 1)
     ORDER BY COALESCE(b.last_content_updated_at, b.updated_at) DESC`,
    [userId]
  );

  return rows.map((r) => {
    const contentVersion = Number(r.content_version ?? 1);
    const lastSeenVersion = Number(r.last_seen_version ?? 1);
    return {
      bankId: String(r.bank_id),
      title: String(r.title),
      ownerName: sanitizeDisplayName(r.owner_name, sanitizeDisplayName(r.owner_username, '匿名')),
      category: String(r.category || '默认分类'),
      contentVersion,
      lastSeenVersion,
      versionDelta: Math.max(1, contentVersion - lastSeenVersion),
      lastChangeSummary: String(r.last_change_summary || '题库内容已更新'),
      lastContentUpdatedAt: new Date(String(r.last_content_updated_at)).toISOString(),
    };
  });
}
