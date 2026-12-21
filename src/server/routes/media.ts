import { Router } from 'express';
import multer from 'multer';
import type { DbClient } from '../db/client.js';
import { createAuthMiddlewares } from '../middleware/auth.js';
import { createRateLimiter } from '../middleware/security.js';
import { inspectUploadedDocument, recordSecurityEvent } from '../services/uploadSecurity.js';
import {
  getQuestionImageById,
  MAX_QUESTION_IMAGE_BYTES,
  storeQuestionImage,
} from '../services/questionMedia.js';
import { fixMulterFilename } from './import.js';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_QUESTION_IMAGE_BYTES },
});

export function createMediaRouter(db: DbClient): Router {
  const router = Router();
  const { requireAuth } = createAuthMiddlewares(db);
  const uploadLimiter = createRateLimiter({
    windowMs: 5 * 60 * 1000,
    max: 60,
    keyPrefix: 'media:upload',
    message: '图片上传过于频繁，请稍后再试',
  });

  router.get('/:id', async (req, res) => {
    try {
      const id = String(req.params.id || '').trim();
      const media = await getQuestionImageById(db, id);
      if (!media) {
        res.status(404).json({ error: '图片资源不存在' });
        return;
      }
      res.setHeader('Content-Type', media.mimeType);
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(media.buffer);
    } catch (err) {
      console.error('[media get]', err);
      res.status(500).json({ error: '读取图片失败' });
    }
  });

  router.post('/upload', requireAuth, uploadLimiter, upload.single('file'), async (req, res) => {
    try {
      if (!req.file) {
        res.status(400).json({ error: '请先选择需要上传的图片文件' });
        return;
      }
      const originalName = fixMulterFilename(req.file.originalname);
      const inspection = await inspectUploadedDocument(req.file.buffer, originalName);
      if (!inspection.safe) {
        await recordSecurityEvent(db, {
          eventType: inspection.code || 'malware_file_blocked',
          severity: inspection.code === 'virus_detected' ? 'high' : 'warn',
          userId: req.user?.userId,
          clientIp: req.ip || req.socket.remoteAddress || '',
          path: req.originalUrl || '/api/media/upload',
          method: req.method,
          detail: `图片 "${originalName}": ${inspection.reason}`,
        });
        res.status(400).json({ error: inspection.reason || '图片安全检查未通过' });
        return;
      }

      const altText = String(req.body?.altText ?? '').trim() || '题图';
      const stored = await storeQuestionImage(db, {
        buffer: req.file.buffer,
        altText,
        uploaderId: req.user!.userId,
      });

      res.json({
        id: stored.id,
        url: stored.url,
        sha256: stored.sha256,
        mimeType: stored.mimeType,
        width: stored.width,
        height: stored.height,
        byteSize: stored.byteSize,
        markdown: `![${altText}](${stored.url})`,
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : '图片上传失败',
      });
    }
  });

  return router;
}
