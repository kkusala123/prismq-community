import net from 'node:net';
import path from 'node:path';
import type { DbClient } from '../db/client.js';
import type { SecurityEventType } from '../../shared/types.js';
import { inspectImageBuffer, QUESTION_IMAGE_EXTENSIONS } from './questionMedia.js';

const BLOCKED_MACRO_EXTS = new Set(['.docm', '.xlsm', '.pptm', '.dotm', '.xltm', '.potm']);
const BLOCKED_EXEC_EXTS = new Set([
  '.exe',
  '.dll',
  '.bat',
  '.cmd',
  '.msi',
  '.scr',
  '.vbs',
  '.vbe',
  '.ps1',
  '.sh',
  '.com',
  '.hta',
  '.jar',
  '.pif',
]);

const MACRO_OR_SCRIPT_ENTRY_RE =
  /(?:^|\/)(?:vbaproject\.bin|vbadata\.xml|vbaprojectsignature\.bin)$|\.(?:exe|dll|bat|cmd|vbs|vbe|js|jse|ps1|scr|hta|msi|com|pif)$/i;

const MAX_ZIP_ENTRIES = 5000;
const MAX_ZIP_UNCOMPRESSED_BYTES = 150 * 1024 * 1024; // 150MB
const ZIP_BOMB_RATIO_THRESHOLD_BYTES = 50 * 1024 * 1024; // 50MB
const MAX_ZIP_RATIO = 100;

export interface ClamAvScanResult {
  status: 'clean' | 'infected' | 'unavailable';
  virusName?: string;
}

export type ClamAvScannerFn = (buffer: Buffer) => Promise<ClamAvScanResult>;

let clamAvScannerForTesting: ClamAvScannerFn | null = null;

export function setClamAvScannerForTesting(fn: ClamAvScannerFn | null): void {
  clamAvScannerForTesting = fn;
}

export function getClamAvConfig(): { enabled: boolean; host: string; port: number } {
  const host = (process.env.CLAMAV_HOST || 'clamav').trim() || 'clamav';
  const port = Math.max(1, Number(process.env.CLAMAV_PORT || 3310) || 3310);
  const flag = String(process.env.CLAMAV_ENABLED ?? '').trim().toLowerCase();
  const enabled =
    flag === 'true'
      ? true
      : flag === 'false'
        ? false
        : process.env.NODE_ENV === 'production';
  return { enabled, host, port };
}

export async function pingClamAv(timeoutMs = 1500): Promise<boolean> {
  const cfg = getClamAvConfig();
  if (!cfg.enabled && !clamAvScannerForTesting) return false;
  if (clamAvScannerForTesting) return true;

  return new Promise<boolean>((resolve) => {
    const socket = net.connect({ host: cfg.host, port: cfg.port });
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };

    socket.setTimeout(timeoutMs, () => finish(false));
    socket.on('error', () => finish(false));
    socket.on('connect', () => {
      socket.write('zPING\0');
    });
    socket.on('data', (chunk) => {
      const reply = chunk.toString('utf8');
      finish(reply.includes('PONG'));
    });
  });
}

export async function scanBufferWithClamAv(
  buffer: Buffer,
  timeoutMs = 4000
): Promise<ClamAvScanResult> {
  if (clamAvScannerForTesting) {
    return clamAvScannerForTesting(buffer);
  }

  const cfg = getClamAvConfig();
  if (!cfg.enabled) {
    return { status: 'unavailable' };
  }

  return new Promise<ClamAvScanResult>((resolve) => {
    const socket = net.connect({ host: cfg.host, port: cfg.port });
    let settled = false;
    let rawReply = '';

    const finish = (res: ClamAvScanResult) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(res);
    };

    socket.setTimeout(timeoutMs, () => finish({ status: 'unavailable' }));
    socket.on('error', () => finish({ status: 'unavailable' }));

    socket.on('connect', () => {
      try {
        socket.write('zINSTREAM\0');
        const chunkSize = 64 * 1024;
        for (let offset = 0; offset < buffer.length; offset += chunkSize) {
          const end = Math.min(buffer.length, offset + chunkSize);
          const slice = buffer.subarray(offset, end);
          const lenBuf = Buffer.allocUnsafe(4);
          lenBuf.writeUInt32BE(slice.length, 0);
          socket.write(lenBuf);
          socket.write(slice);
        }
        socket.write(Buffer.from([0, 0, 0, 0]));
      } catch {
        finish({ status: 'unavailable' });
      }
    });

    socket.on('data', (chunk) => {
      rawReply += chunk.toString('utf8');
      if (rawReply.includes('\0') || rawReply.includes('\n')) {
        const cleaned = rawReply.replace(/\0/g, '').trim();
        const foundMatch = /stream:\s*(.+?)\s+FOUND$/i.exec(cleaned);
        if (foundMatch) {
          finish({ status: 'infected', virusName: foundMatch[1].trim() });
          return;
        }
        if (/stream:\s*OK/i.test(cleaned)) {
          finish({ status: 'clean' });
          return;
        }
        finish({ status: 'unavailable' });
      }
    });

    socket.on('end', () => {
      const cleaned = rawReply.replace(/\0/g, '').trim();
      const foundMatch = /stream:\s*(.+?)\s+FOUND$/i.exec(cleaned);
      if (foundMatch) {
        finish({ status: 'infected', virusName: foundMatch[1].trim() });
      } else if (/stream:\s*OK/i.test(cleaned)) {
        finish({ status: 'clean' });
      } else {
        finish({ status: 'unavailable' });
      }
    });
  });
}

interface ZipCdSummary {
  validDirectory: boolean;
  entryNames: string[];
  entryCount: number;
  totalUncompressed: number;
}

function inspectZipCentralDirectory(buffer: Buffer): ZipCdSummary {
  const empty: ZipCdSummary = {
    validDirectory: false,
    entryNames: [],
    entryCount: 0,
    totalUncompressed: 0,
  };
  if (buffer.length < 22) return empty;

  const minEocdOffset = Math.max(0, buffer.length - 65557);
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= minEocdOffset; i -= 1) {
    if (
      buffer[i] === 0x50 &&
      buffer[i + 1] === 0x4b &&
      buffer[i + 2] === 0x05 &&
      buffer[i + 3] === 0x06
    ) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) return empty;

  const totalEntriesHint = buffer.readUInt16LE(eocdOffset + 10);
  const cdSize = buffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);

  if (cdOffset >= buffer.length || cdOffset + cdSize > buffer.length) {
    return {
      validDirectory: false,
      entryNames: [],
      entryCount: totalEntriesHint,
      totalUncompressed: 0,
    };
  }

  const entryNames: string[] = [];
  let totalUncompressed = 0;
  let entryCount = 0;
  let cursor = cdOffset;
  const cdEnd = cdOffset + cdSize;

  while (cursor + 46 <= cdEnd) {
    if (
      buffer[cursor] !== 0x50 ||
      buffer[cursor + 1] !== 0x4b ||
      buffer[cursor + 2] !== 0x01 ||
      buffer[cursor + 3] !== 0x02
    ) {
      break;
    }
    const uncompSize = buffer.readUInt32LE(cursor + 24);
    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);

    if (cursor + 46 + nameLen > cdEnd) break;
    const entryName = buffer.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    entryNames.push(entryName);
    entryCount += 1;
    if (uncompSize !== 0xffffffff) {
      totalUncompressed += uncompSize;
    }

    cursor += 46 + nameLen + extraLen + commentLen;
    if (entryCount > MAX_ZIP_ENTRIES + 10) {
      break;
    }
  }

  return {
    validDirectory: entryCount > 0,
    entryNames,
    entryCount: Math.max(entryCount, totalEntriesHint === 0xffff ? entryCount : totalEntriesHint),
    totalUncompressed,
  };
}

function hasExecutableMagicHeader(buffer: Buffer): boolean {
  if (buffer.length >= 2 && buffer[0] === 0x4d && buffer[1] === 0x5a) {
    return true; // MZ (Windows PE/EXE/DLL)
  }
  if (
    buffer.length >= 4 &&
    buffer[0] === 0x7f &&
    buffer[1] === 0x45 &&
    buffer[2] === 0x4c &&
    buffer[3] === 0x46
  ) {
    return true; // ELF (Linux binary)
  }
  if (
    buffer.length >= 4 &&
    buffer[0] === 0xca &&
    buffer[1] === 0xfe &&
    buffer[2] === 0xba &&
    buffer[3] === 0xbe
  ) {
    return true; // Mach-O / Java Class
  }
  return false;
}

export interface UploadInspectionResult {
  safe: boolean;
  code?: 'macro_blocked' | 'zip_bomb_blocked' | 'malware_file_blocked' | 'virus_detected';
  reason?: string;
  virusName?: string;
  clamStatus: ClamAvScanResult['status'];
}

/**
 * 统一文档安检：在不误杀正常题库（含教务 HTML 伪 .xls）的前提下，
 * 拦截带宏 Office 文件、伪装可执行二进制、Zip 炸弹及 ClamAV 病毒载荷。
 */
export async function inspectUploadedDocument(
  buffer: Buffer,
  filename: string
): Promise<UploadInspectionResult> {
  const ext = path.extname(String(filename || '').trim()).toLowerCase();

  if (BLOCKED_MACRO_EXTS.has(ext)) {
    return {
      safe: false,
      code: 'macro_blocked',
      reason: `不支持带宏的 Office 文档（${ext}），请先另存为无宏标准 .docx / .xlsx 后再上传`,
      clamStatus: 'unavailable',
    };
  }

  if (BLOCKED_EXEC_EXTS.has(ext)) {
    return {
      safe: false,
      code: 'malware_file_blocked',
      reason: `禁止上传可执行或脚本类文件（${ext}）`,
      clamStatus: 'unavailable',
    };
  }

  if (hasExecutableMagicHeader(buffer)) {
    return {
      safe: false,
      code: 'malware_file_blocked',
      reason: '检测到文件实际内容为可执行二进制载荷，已安全拦截',
      clamStatus: 'unavailable',
    };
  }

  const isZipOffice = ext === '.docx' || ext === '.xlsx';
  const startsWithPk =
    buffer.length >= 2 && buffer[0] === 0x50 && buffer[1] === 0x4b;

  if (isZipOffice && !startsWithPk) {
    return {
      safe: false,
      code: 'malware_file_blocked',
      reason: `文件扩展名为 ${ext}，但文件头不是有效的 Office OpenXML 压缩包格式`,
      clamStatus: 'unavailable',
    };
  }

  if (ext === '.pdf' && !buffer.subarray(0, 1024).includes('%PDF-')) {
    return {
      safe: false,
      code: 'malware_file_blocked',
      reason: '文件扩展名为 .pdf，但文件头不是有效的 PDF 文档格式',
      clamStatus: 'unavailable',
    };
  }

  if (QUESTION_IMAGE_EXTENSIONS.has(ext) && !inspectImageBuffer(buffer)) {
    return {
      safe: false,
      code: 'malware_file_blocked',
      reason: `文件扩展名为 ${ext}，但文件头不是有效的位图图片（PNG/JPG/WEBP/GIF/BMP）`,
      clamStatus: 'unavailable',
    };
  }

  if (startsWithPk || isZipOffice) {
    const cd = inspectZipCentralDirectory(buffer);
    if (cd.entryCount > MAX_ZIP_ENTRIES || cd.totalUncompressed > MAX_ZIP_UNCOMPRESSED_BYTES) {
      return {
        safe: false,
        code: 'zip_bomb_blocked',
        reason: '检测到压缩包解压体积或文件数量异常膨胀（疑似 Zip 炸弹），已安全拦截',
        clamStatus: 'unavailable',
      };
    }
    if (
      cd.totalUncompressed > ZIP_BOMB_RATIO_THRESHOLD_BYTES &&
      buffer.length > 0 &&
      cd.totalUncompressed / buffer.length > MAX_ZIP_RATIO
    ) {
      return {
        safe: false,
        code: 'zip_bomb_blocked',
        reason: '检测到压缩包压缩率异常过高（疑似 Zip 炸弹），已安全拦截',
        clamStatus: 'unavailable',
      };
    }

    const suspiciousEntry = cd.entryNames.find((name) => MACRO_OR_SCRIPT_ENTRY_RE.test(name));
    if (suspiciousEntry) {
      return {
        safe: false,
        code: 'macro_blocked',
        reason: `检测到文档内部包含宏工程或可执行组件（${suspiciousEntry}），已安全拦截`,
        clamStatus: 'unavailable',
      };
    }

    if (!cd.validDirectory && buffer.includes('vbaProject.bin')) {
      return {
        safe: false,
        code: 'macro_blocked',
        reason: '检测到文档内部包含 vbaProject 宏载荷，已安全拦截',
        clamStatus: 'unavailable',
      };
    }
  }

  const clamRes = await scanBufferWithClamAv(buffer);
  if (clamRes.status === 'infected') {
    return {
      safe: false,
      code: 'virus_detected',
      virusName: clamRes.virusName || 'Malware',
      reason: `安全杀毒引擎检测到潜在恶意载荷（${clamRes.virusName || 'Virus'}），已拦截上传`,
      clamStatus: clamRes.status,
    };
  }

  return {
    safe: true,
    clamStatus: clamRes.status,
  };
}

/**
 * 防止 Excel / CSV 公式注入：对危险前缀字符串前置单引号（保留纯负数如 -5 或 -3.14）。
 */
export function sanitizeSpreadsheetCell(raw: unknown): string {
  const s = String(raw ?? '');
  if (!s) return '';
  const trimmed = s.trimStart();
  if (!trimmed) return s;
  if (/^-\d+(?:\.\d+)?$/.test(trimmed)) {
    return s;
  }
  const first = trimmed[0];
  if (first === '=' || first === '+' || first === '-' || first === '@' || s[0] === '\t' || s[0] === '\r') {
    return `'${s}`;
  }
  return s;
}

const eventThrottleMap = new Map<string, number>();

export async function recordSecurityEvent(
  db: DbClient,
  input: {
    eventType: SecurityEventType;
    severity?: 'info' | 'warn' | 'high';
    userId?: string | null;
    clientIp?: string;
    path?: string;
    method?: string;
    detail?: string;
    throttleKey?: string;
    throttleMs?: number;
  }
): Promise<void> {
  try {
    if (input.throttleKey) {
      const now = Date.now();
      const ttl = input.throttleMs ?? 60_000;
      const last = eventThrottleMap.get(input.throttleKey) ?? 0;
      if (now - last < ttl) {
        return;
      }
      eventThrottleMap.set(input.throttleKey, now);
      if (eventThrottleMap.size > 2000) {
        for (const [k, ts] of eventThrottleMap.entries()) {
          if (now - ts > 300_000) eventThrottleMap.delete(k);
        }
      }
    }

    await db.query(
      `INSERT INTO security_events (
         event_type, severity, user_id, client_ip, path, method, detail
       ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        input.eventType,
        input.severity || 'warn',
        input.userId || null,
        String(input.clientIp || '').slice(0, 128),
        String(input.path || '').slice(0, 240),
        String(input.method || '').slice(0, 16),
        String(input.detail || '').slice(0, 500),
      ]
    );
  } catch {
    // 安全日志写入失败不阻塞主请求
  }
}
