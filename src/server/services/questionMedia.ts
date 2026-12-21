import crypto from 'node:crypto';
import path from 'node:path';
import type { DbClient } from '../db/client.js';

export const MAX_QUESTION_IMAGE_BYTES = 8 * 1024 * 1024;
export const QUESTION_IMAGE_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.bmp',
]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ImageBufferInfo {
  mimeType: string;
  width: number;
  height: number;
}

export interface StoredQuestionMedia {
  id: string;
  url: string;
  sha256: string;
  mimeType: string;
  width: number;
  height: number;
  byteSize: number;
  altText: string;
  ocrText: string | null;
  triageDecision: string | null;
  dataBase64: string;
}

export function isImageFilename(filename: string): boolean {
  const ext = path.extname(String(filename || '').trim()).toLowerCase();
  return QUESTION_IMAGE_EXTENSIONS.has(ext);
}

/**
 * Validate raster image magic bytes and extract pixel dimensions for PNG/JPEG/GIF/WEBP/BMP.
 */
export function inspectImageBuffer(buffer: Buffer): ImageBufferInfo | null {
  if (!Buffer.isBuffer(buffer) || buffer.length < 10) return null;

  // PNG
  if (
    buffer.length >= 24 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return {
      mimeType: 'image/png',
      width: buffer.readUInt32BE(16),
      height: buffer.readUInt32BE(20),
    };
  }

  // GIF
  const header6 = buffer.subarray(0, 6).toString('ascii');
  if (header6 === 'GIF87a' || header6 === 'GIF89a') {
    return {
      mimeType: 'image/gif',
      width: buffer.readUInt16LE(6),
      height: buffer.readUInt16LE(8),
    };
  }

  // BMP
  if (buffer.length >= 26 && buffer[0] === 0x42 && buffer[1] === 0x4d) {
    return {
      mimeType: 'image/bmp',
      width: Math.abs(buffer.readInt32LE(18)),
      height: Math.abs(buffer.readInt32LE(22)),
    };
  }

  // WEBP (RIFF....WEBP)
  if (
    buffer.length >= 30 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    const chunk = buffer.subarray(12, 16).toString('ascii');
    if (chunk === 'VP8 ' && buffer.length >= 30) {
      return {
        mimeType: 'image/webp',
        width: buffer.readUInt16LE(26) & 0x3fff,
        height: buffer.readUInt16LE(28) & 0x3fff,
      };
    }
    if (chunk === 'VP8L' && buffer.length >= 25) {
      const bits = buffer.readUInt32LE(21);
      return {
        mimeType: 'image/webp',
        width: (bits & 0x3fff) + 1,
        height: ((bits >> 14) & 0x3fff) + 1,
      };
    }
    if (chunk === 'VP8X' && buffer.length >= 30) {
      const width = 1 + (buffer[24] | (buffer[25] << 8) | (buffer[26] << 16));
      const height = 1 + (buffer[27] | (buffer[28] << 8) | (buffer[29] << 16));
      return { mimeType: 'image/webp', width, height };
    }
    return { mimeType: 'image/webp', width: 0, height: 0 };
  }

  // JPEG (FF D8)
  if (buffer[0] === 0xff && buffer[1] === 0xd8) {
    let pos = 2;
    while (pos + 4 <= buffer.length) {
      if (buffer[pos] !== 0xff) {
        pos += 1;
        continue;
      }
      while (pos < buffer.length && buffer[pos] === 0xff) pos += 1;
      if (pos >= buffer.length) break;
      const marker = buffer[pos];
      pos += 1;
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        continue;
      }
      if (pos + 2 > buffer.length) break;
      const segLen = buffer.readUInt16BE(pos);
      if (segLen < 2 || pos + segLen > buffer.length) break;
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof && segLen >= 7 && pos + 7 <= buffer.length) {
        return {
          mimeType: 'image/jpeg',
          height: buffer.readUInt16BE(pos + 3),
          width: buffer.readUInt16BE(pos + 5),
        };
      }
      pos += segLen;
    }
    return { mimeType: 'image/jpeg', width: 0, height: 0 };
  }

  return null;
}

export async function storeQuestionImage(
  db: DbClient,
  input: {
    buffer: Buffer;
    altText?: string;
    uploaderId?: string | null;
  }
): Promise<StoredQuestionMedia> {
  if (!Buffer.isBuffer(input.buffer) || input.buffer.length === 0) {
    throw new Error('图片内容为空');
  }
  if (input.buffer.length > MAX_QUESTION_IMAGE_BYTES) {
    throw new Error(`单张图片不能超过 ${Math.round(MAX_QUESTION_IMAGE_BYTES / (1024 * 1024))}MB`);
  }
  const info = inspectImageBuffer(input.buffer);
  if (!info) {
    throw new Error('不支持的图片格式或图片文件头已损坏（支持 PNG/JPG/WEBP/GIF/BMP）');
  }

  const sha256 = crypto.createHash('sha256').update(input.buffer).digest('hex');
  const dataBase64 = input.buffer.toString('base64');
  const altText = String(input.altText || '').trim().slice(0, 120);

  const { rows } = await db.query<Record<string, unknown>>(
    `INSERT INTO question_media (
       sha256, mime_type, width, height, byte_size, alt_text, uploader_id, data_base64
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (sha256) DO UPDATE SET
       alt_text = COALESCE(NULLIF(EXCLUDED.alt_text, ''), question_media.alt_text)
     RETURNING id, sha256, mime_type, width, height, byte_size, alt_text, ocr_text, triage_decision, data_base64`,
    [
      sha256,
      info.mimeType,
      info.width,
      info.height,
      input.buffer.length,
      altText,
      input.uploaderId || null,
      dataBase64,
    ]
  );

  const row = rows[0];
  const id = String(row.id);
  return {
    id,
    url: `/api/media/${id}`,
    sha256: String(row.sha256),
    mimeType: String(row.mime_type || info.mimeType),
    width: Number(row.width ?? info.width),
    height: Number(row.height ?? info.height),
    byteSize: Number(row.byte_size ?? input.buffer.length),
    altText: String(row.alt_text || altText || '题图'),
    ocrText: row.ocr_text ? String(row.ocr_text) : null,
    triageDecision: row.triage_decision ? String(row.triage_decision) : null,
    dataBase64: String(row.data_base64 || dataBase64),
  };
}

export async function getQuestionImageById(
  db: DbClient,
  id: string
): Promise<{
  id: string;
  mimeType: string;
  width: number;
  height: number;
  buffer: Buffer;
} | null> {
  if (!UUID_RE.test(id)) return null;
  const { rows } = await db.query<Record<string, unknown>>(
    `SELECT id, mime_type, width, height, data_base64
     FROM question_media
     WHERE id = $1
     LIMIT 1`,
    [id]
  );
  if (rows.length === 0) return null;
  const row = rows[0];
  return {
    id: String(row.id),
    mimeType: String(row.mime_type || 'image/png'),
    width: Number(row.width ?? 0),
    height: Number(row.height ?? 0),
    buffer: Buffer.from(String(row.data_base64 || ''), 'base64'),
  };
}

export async function saveQuestionImageTriageCache(
  db: DbClient,
  id: string,
  cache: { ocrText?: string | null; triageDecision?: string | null }
): Promise<void> {
  if (!UUID_RE.test(id)) return;
  try {
    await db.query(
      `UPDATE question_media
       SET ocr_text = COALESCE($2, ocr_text),
           triage_decision = COALESCE($3, triage_decision)
       WHERE id = $1`,
      [id, cache.ocrText ?? null, cache.triageDecision ?? null]
    );
  } catch {
    // 缓存写入失败不阻塞主流程
  }
}
