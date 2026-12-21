import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import type { DbClient } from '../db/client.js';
import { getCacheDir } from './appUpdate.js';
import type {
  ExamQuickPresetConfig,
  ResourcePackCheckResponse,
  ResourcePackConfigPayload,
  ResourcePackInfo,
  ResourcePackNoticeBanner,
} from '../../shared/types.js';

const RESOURCE_PACK_STATE_KEY = 'android_resource_pack_latest';

export const DEFAULT_EXAM_QUICK_PRESETS: ExamQuickPresetConfig[] = [
  {
    key: 'global_standard',
    label: '全服标准场',
    subtitle: '20 题 · 30 分钟 · 难度均衡',
    examType: 'global',
    totalQuestions: 20,
    durationMinutes: 30,
    strategy: 'balanced',
    passScorePercent: 60,
    maxTabSwitches: 5,
    strictAntiCheat: true,
    blockEmulator: false,
  },
  {
    key: 'global_sprint',
    label: '全服极速冲刺',
    subtitle: '10 题 · 15 分钟 · 基础递进',
    examType: 'global',
    totalQuestions: 10,
    durationMinutes: 15,
    strategy: 'easy_first',
    passScorePercent: 60,
    maxTabSwitches: 3,
    strictAntiCheat: true,
    blockEmulator: false,
  },
  {
    key: 'global_hard',
    label: '全服高难挑战',
    subtitle: '25 题 · 45 分钟 · 攻坚拔高',
    examType: 'global',
    totalQuestions: 25,
    durationMinutes: 45,
    strategy: 'hard_focus',
    passScorePercent: 60,
    maxTabSwitches: 3,
    strictAntiCheat: true,
    blockEmulator: false,
  },
  {
    key: 'mock_quick',
    label: '个人模拟考',
    subtitle: '20 题 · 30 分钟 · 即开即练',
    examType: 'mock',
    totalQuestions: 20,
    durationMinutes: 30,
    strategy: 'balanced',
    passScorePercent: 60,
    maxTabSwitches: 99,
    strictAntiCheat: false,
    blockEmulator: false,
  },
];

interface StoredResourcePackState {
  latest: ResourcePackInfo | null;
}

export type ResourcePackEventListener = (pack: ResourcePackInfo) => void;

const packSubscribers = new Set<ResourcePackEventListener>();

export function subscribeResourcePackEvents(listener: ResourcePackEventListener): () => void {
  packSubscribers.add(listener);
  return () => {
    packSubscribers.delete(listener);
  };
}

export function broadcastResourcePackUpdate(pack: ResourcePackInfo): number {
  let delivered = 0;
  for (const listener of Array.from(packSubscribers)) {
    try {
      listener(pack);
      delivered += 1;
    } catch {
      packSubscribers.delete(listener);
    }
  }
  return delivered;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * 构建无第三方依赖的标准 PKZIP 压缩包（DEFLATE），兼容 Android ZipInputStream。
 */
export function buildZipBuffer(entries: Array<{ name: string; content: Buffer }>): Buffer {
  const localChunks: Buffer[] = [];
  const centralChunks: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const cleanName = entry.name.replace(/^\/+/, '').replace(/\\/g, '/');
    const nameBuf = Buffer.from(cleanName, 'utf8');
    const raw = entry.content;
    const compressed = zlib.deflateRawSync(raw);
    const sum = crc32(raw);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(8, 8); // DEFLATE
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(sum, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localChunks.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(sum, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralChunks.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, centralDir, eocd]);
}

function sanitizeSegment(raw: string, fallback: string): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^A-Za-z0-9._-]/g, '_')
    .replace(/^\.+/, '');
  return cleaned || fallback;
}

export function resolveCachedResourcePackPath(
  info: Pick<ResourcePackInfo, 'versionCode' | 'fileName'>,
  overrideCacheDir?: string
): string | null {
  const root = path.resolve(getCacheDir(overrideCacheDir), 'resource-packs');
  const verDir = sanitizeSegment(`v_${info.versionCode}`, 'v_1');
  const fileName = sanitizeSegment(info.fileName, 'resource-pack.zip');
  const resolved = path.resolve(root, verDir, fileName);
  if (!resolved.startsWith(root + path.sep)) return null;
  return resolved;
}

async function readState(db: DbClient): Promise<StoredResourcePackState> {
  const res = await db.query<{ value: unknown }>(
    'SELECT value FROM system_settings WHERE key = $1 LIMIT 1',
    [RESOURCE_PACK_STATE_KEY]
  );
  if (!res.rows[0]) return { latest: null };
  let raw = res.rows[0].value;
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      return { latest: null };
    }
  }
  if (!raw || typeof raw !== 'object') return { latest: null };
  const obj = raw as Partial<StoredResourcePackState>;
  return { latest: obj.latest ?? null };
}

async function writeState(db: DbClient, state: StoredResourcePackState): Promise<void> {
  await db.query(
    `INSERT INTO system_settings (key, value, updated_at)
     VALUES ($1, $2::jsonb, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [RESOURCE_PACK_STATE_KEY, JSON.stringify(state)]
  );
}

export async function getStoredResourcePackState(db: DbClient): Promise<StoredResourcePackState> {
  return readState(db);
}

export function isResourcePackCompatible(
  pack: ResourcePackInfo | null,
  currentPackVersion: number,
  appVersionCode: number
): boolean {
  if (!pack) return false;
  if (pack.versionCode <= currentPackVersion) return false;
  if (appVersionCode > 0 && pack.minAppVersionCode > appVersionCode) return false;
  return true;
}

export async function buildResourcePackCheckResponse(
  db: DbClient,
  currentPackVersion: number,
  appVersionCode: number
): Promise<ResourcePackCheckResponse> {
  const state = await readState(db);
  const latest = state.latest;
  const cachedFile = latest ? resolveCachedResourcePackPath(latest) : null;
  const availableLatest = latest && cachedFile && fs.existsSync(cachedFile) ? latest : null;
  return {
    hasUpdate: isResourcePackCompatible(availableLatest, currentPackVersion, appVersionCode),
    currentPackVersion,
    appVersionCode,
    latest: availableLatest,
  };
}

export async function getActiveResourcePackConfig(
  db: DbClient
): Promise<ResourcePackConfigPayload | null> {
  const state = await readState(db);
  return state.latest?.configPreview ?? null;
}

export async function getEffectiveExamPresets(db: DbClient): Promise<ExamQuickPresetConfig[]> {
  const cfg = await getActiveResourcePackConfig(db);
  if (cfg?.examPresets && Array.isArray(cfg.examPresets) && cfg.examPresets.length > 0) {
    return cfg.examPresets;
  }
  return DEFAULT_EXAM_QUICK_PRESETS;
}

function normalizeBanner(raw: unknown): ResourcePackNoticeBanner | null {
  if (!raw || typeof raw !== 'object') return null;
  const b = raw as Record<string, unknown>;
  const enabled = b.enabled !== false;
  const title = String(b.title ?? '').trim().slice(0, 80);
  const message = String(b.message ?? '').trim().slice(0, 400);
  if (!title && !message) return null;
  const toneRaw = String(b.tone ?? 'brand').trim();
  const tone: 'info' | 'brand' | 'warning' =
    toneRaw === 'info' || toneRaw === 'warning' ? toneRaw : 'brand';
  const id = String(b.id ?? `notice_${Date.now()}`).trim().slice(0, 64) || `notice_${Date.now()}`;
  return {
    id,
    title: title || '系统公告',
    message,
    tone,
    dismissible: b.dismissible !== false,
    enabled,
  };
}

function normalizeConfigPayload(raw: unknown): ResourcePackConfigPayload {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const presetsRaw = Array.isArray(obj.examPresets) ? obj.examPresets : DEFAULT_EXAM_QUICK_PRESETS;
  const examPresets: ExamQuickPresetConfig[] = presetsRaw
    .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object'))
    .slice(0, 12)
    .map((p) => ({
      key: String(p.key || 'global_standard').trim(),
      label: String(p.label || '一键开考').trim().slice(0, 32),
      subtitle: String(p.subtitle || '').trim().slice(0, 64),
      examType: p.examType === 'mock' ? 'mock' : 'global',
      totalQuestions: Math.max(1, Math.min(200, Number(p.totalQuestions ?? 20) || 20)),
      durationMinutes: Math.max(1, Math.min(600, Number(p.durationMinutes ?? 30) || 30)),
      strategy: (String(p.strategy || 'balanced').trim() || 'balanced') as ExamQuickPresetConfig['strategy'],
      passScorePercent: Math.max(1, Math.min(100, Number(p.passScorePercent ?? 60) || 60)),
      maxTabSwitches: Math.max(0, Number(p.maxTabSwitches ?? 5) || 5),
      strictAntiCheat: p.strictAntiCheat !== false,
      blockEmulator: Boolean(p.blockEmulator),
    }));

  const strings: Record<string, string> = {};
  if (obj.strings && typeof obj.strings === 'object') {
    for (const [k, v] of Object.entries(obj.strings as Record<string, unknown>)) {
      if (k && v !== undefined && v !== null) {
        strings[String(k).slice(0, 80)] = String(v).slice(0, 400);
      }
    }
  }

  const featureFlags: Record<string, boolean> = {};
  if (obj.featureFlags && typeof obj.featureFlags === 'object') {
    for (const [k, v] of Object.entries(obj.featureFlags as Record<string, unknown>)) {
      if (k) featureFlags[String(k).slice(0, 80)] = Boolean(v);
    }
  }

  let themeOverrides: ResourcePackConfigPayload['themeOverrides'] | undefined;
  if (obj.themeOverrides && typeof obj.themeOverrides === 'object') {
    const t = obj.themeOverrides as Record<string, unknown>;
    const brandHex = typeof t.brandHex === 'string' && /^#[0-9A-Fa-f]{6}$/.test(t.brandHex.trim())
      ? t.brandHex.trim()
      : undefined;
    const accentHex = typeof t.accentHex === 'string' && /^#[0-9A-Fa-f]{6}$/.test(t.accentHex.trim())
      ? t.accentHex.trim()
      : undefined;
    if (brandHex || accentHex) {
      themeOverrides = { ...(brandHex ? { brandHex } : {}), ...(accentHex ? { accentHex } : {}) };
    }
  }

  return {
    schemaVersion: 1,
    noticeBanner: normalizeBanner(obj.noticeBanner),
    examPresets: examPresets.length > 0 ? examPresets : DEFAULT_EXAM_QUICK_PRESETS,
    strings,
    ...(themeOverrides ? { themeOverrides } : {}),
    featureFlags,
  };
}

export async function publishResourcePackConfig(
  db: DbClient,
  input: {
    versionName?: string;
    releaseNotes?: string;
    minAppVersionCode?: number;
    silentUpdate?: boolean;
    config?: unknown;
  }
): Promise<{ ok: boolean; latest: ResourcePackInfo; pushedClients: number }> {
  const prevState = await readState(db);
  const nextVersionCode = Math.max(1, (prevState.latest?.versionCode ?? 0) + 1);
  const versionName =
    String(input.versionName || '').trim() || `1.0.${nextVersionCode}`;
  const releaseNotes =
    String(input.releaseNotes || '').trim() || '在线更新资源包配置与全服考试预设';
  const minAppVersionCode = Math.max(0, Number(input.minAppVersionCode ?? 24) || 0);
  const silentUpdate = input.silentUpdate !== false;
  const config = normalizeConfigPayload(input.config);
  const publishedAt = new Date().toISOString();

  const manifestJson = JSON.stringify(
    {
      versionCode: nextVersionCode,
      versionName,
      minAppVersionCode,
      publishedAt,
      releaseNotes,
    },
    null,
    2
  );
  const appConfigJson = JSON.stringify(config, null, 2);

  const zipBuffer = buildZipBuffer([
    { name: 'manifest.json', content: Buffer.from(manifestJson, 'utf8') },
    { name: 'config/app_config.json', content: Buffer.from(appConfigJson, 'utf8') },
  ]);

  const sha256 = crypto.createHash('sha256').update(zipBuffer).digest('hex');
  const fileName = `prismq-res-v${nextVersionCode}.zip`;

  const info: ResourcePackInfo = {
    versionCode: nextVersionCode,
    versionName,
    releaseNotes,
    minAppVersionCode,
    silentUpdate,
    hasWebBundle: false,
    webFileCount: 0,
    fileName,
    fileSize: zipBuffer.length,
    sha256,
    downloadUrl: '/api/app-update/resource-pack/download',
    publishedAt,
    configPreview: config,
  };

  const targetPath = resolveCachedResourcePackPath(info);
  if (!targetPath) {
    throw new Error('资源包存储路径非法');
  }
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, zipBuffer);

  await writeState(db, { latest: info });
  const pushedClients = broadcastResourcePackUpdate(info);
  return { ok: true, latest: info, pushedClients };
}

function collectFilesRecursively(
  rootDir: string,
  currentDir = rootDir
): Array<{ relPath: string; fullPath: string }> {
  const out: Array<{ relPath: string; fullPath: string }> = [];
  const entries = fs.readdirSync(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectFilesRecursively(rootDir, full));
    } else if (entry.isFile()) {
      const rel = path.relative(rootDir, full).replace(/\\/g, '/');
      out.push({ relPath: rel, fullPath: full });
    }
  }
  return out;
}

/**
 * 将最新构建的前端 Web 产物（dist/client）连同在线配置一并打成完整离线资源热更新包 (.zip)，
 * 供 Android Hybrid 外壳静默热更全部业务页面与交互逻辑，彻底免重装 APK。
 */
export async function publishWebBundleResourcePack(
  db: DbClient,
  input?: {
    versionName?: string;
    releaseNotes?: string;
    minAppVersionCode?: number;
    silentUpdate?: boolean;
    config?: unknown;
    clientDistDir?: string;
  }
): Promise<{ ok: boolean; latest: ResourcePackInfo; pushedClients: number }> {
  const distDir = path.resolve(input?.clientDistDir || path.resolve(process.cwd(), 'dist/client'));
  const indexHtml = path.join(distDir, 'index.html');
  if (!fs.existsSync(distDir) || !fs.existsSync(indexHtml)) {
    throw new Error('未找到前端构建产物 dist/client/index.html，请先构建前端后再打包热更新包');
  }

  const prevState = await readState(db);
  const nextVersionCode = Math.max(1, (prevState.latest?.versionCode ?? 0) + 1);
  const versionName =
    String(input?.versionName || '').trim() || `2.6.${nextVersionCode}`;
  const releaseNotes =
    String(input?.releaseNotes || '').trim() || '全量前端离线资源热更新（页面与交互免重装同步）';
  const minAppVersionCode = Math.max(0, Number(input?.minAppVersionCode ?? 26) || 0);
  const silentUpdate = input?.silentUpdate !== false;
  const config = normalizeConfigPayload(input?.config ?? prevState.latest?.configPreview);
  const publishedAt = new Date().toISOString();

  const webFiles = collectFilesRecursively(distDir);
  if (webFiles.length === 0) {
    throw new Error('dist/client 目录为空，无法打包离线资源包');
  }

  const manifestJson = JSON.stringify(
    {
      versionCode: nextVersionCode,
      versionName,
      minAppVersionCode,
      hasWebBundle: true,
      webFileCount: webFiles.length,
      publishedAt,
      releaseNotes,
    },
    null,
    2
  );
  const appConfigJson = JSON.stringify(config, null, 2);

  const zipEntries: Array<{ name: string; content: Buffer }> = [
    { name: 'manifest.json', content: Buffer.from(manifestJson, 'utf8') },
    { name: 'config/app_config.json', content: Buffer.from(appConfigJson, 'utf8') },
    ...webFiles.map((f) => ({
      name: `web/${f.relPath}`,
      content: fs.readFileSync(f.fullPath),
    })),
  ];

  const zipBuffer = buildZipBuffer(zipEntries);
  const sha256 = crypto.createHash('sha256').update(zipBuffer).digest('hex');
  const fileName = `prismq-web-res-v${nextVersionCode}.zip`;

  const info: ResourcePackInfo = {
    versionCode: nextVersionCode,
    versionName,
    releaseNotes,
    minAppVersionCode,
    silentUpdate,
    hasWebBundle: true,
    webFileCount: webFiles.length,
    fileName,
    fileSize: zipBuffer.length,
    sha256,
    downloadUrl: '/api/app-update/resource-pack/download',
    publishedAt,
    configPreview: config,
  };

  const targetPath = resolveCachedResourcePackPath(info);
  if (!targetPath) {
    throw new Error('资源包存储路径非法');
  }
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, zipBuffer);

  await writeState(db, { latest: info });
  const pushedClients = broadcastResourcePackUpdate(info);
  return { ok: true, latest: info, pushedClients };
}

export async function publishUploadedResourcePackZip(
  db: DbClient,
  input: {
    buffer: Buffer;
    originalFileName: string;
    versionCode?: number;
    versionName?: string;
    releaseNotes?: string;
    minAppVersionCode?: number;
    silentUpdate?: boolean;
  }
): Promise<{ ok: boolean; latest: ResourcePackInfo; pushedClients: number }> {
  const buf = input.buffer;
  if (
    buf.length < 22 ||
    buf[0] !== 0x50 ||
    buf[1] !== 0x4b ||
    (buf[2] !== 0x03 && buf[2] !== 0x05)
  ) {
    throw new Error('上传文件不是有效的 .zip 资源包');
  }
  if (buf.length > 30 * 1024 * 1024) {
    throw new Error('资源包大小不能超过 30MB');
  }

  const prevState = await readState(db);
  const requestedCode = Number(input.versionCode ?? 0);
  const nextVersionCode =
    Number.isFinite(requestedCode) && requestedCode > (prevState.latest?.versionCode ?? 0)
      ? Math.floor(requestedCode)
      : Math.max(1, (prevState.latest?.versionCode ?? 0) + 1);

  const versionName =
    String(input.versionName || '').trim() || `1.0.${nextVersionCode}`;
  const releaseNotes =
    String(input.releaseNotes || '').trim() || '管理员上传新资源热更新包';
  const minAppVersionCode = Math.max(0, Number(input.minAppVersionCode ?? 24) || 0);
  const silentUpdate = input.silentUpdate !== false;
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  const fileName = sanitizeSegment(
    input.originalFileName || `prismq-res-v${nextVersionCode}.zip`,
    `prismq-res-v${nextVersionCode}.zip`
  );

  const info: ResourcePackInfo = {
    versionCode: nextVersionCode,
    versionName,
    releaseNotes,
    minAppVersionCode,
    silentUpdate,
    fileName,
    fileSize: buf.length,
    sha256,
    downloadUrl: '/api/app-update/resource-pack/download',
    publishedAt: new Date().toISOString(),
    configPreview: prevState.latest?.configPreview,
  };

  const targetPath = resolveCachedResourcePackPath(info);
  if (!targetPath) {
    throw new Error('资源包存储路径非法');
  }
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, buf);

  await writeState(db, { latest: info });
  const pushedClients = broadcastResourcePackUpdate(info);
  return { ok: true, latest: info, pushedClients };
}
