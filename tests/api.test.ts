import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import express from 'express';
import { createDbClient, type DbClient } from '../src/server/db/client.js';
import { createApp } from '../src/server/app.js';
import { createRateLimiter } from '../src/server/middleware/security.js';
import {
  buildDocxFromParagraphs,
  decodeBufferToText,
  detectOptionScreenshotFromRgba,
  encodeRgbaToPng,
  exportQuestionsToWorkbook,
  extractAnswerKeySection,
  htmlToStructuredTextWithImages,
  neutralizeOptionScreenshotRgba,
  parsePdfDocumentBuffer,
  parseSpreadsheetBuffer,
  parseStructuredText,
  parseWordTablesFromHtml,
} from '../src/server/services/parser.js';
import { setClamAvScannerForTesting } from '../src/server/services/uploadSecurity.js';
import { setAdminAiOpsChatRunnerForTesting } from '../src/server/routes/admin.js';
import { getChinaDateString } from '../src/server/routes/auth.js';
import { pruneExpiredLogs } from '../src/server/services/logRetention.js';
import * as XLSX from 'xlsx';
import {
  CANONICAL_FORMAT_SAMPLE,
  STANDARD_SCHEMA_VERSION,
  countFillBlankSlots,
  formatDraftsToCanonicalText,
  normalizeCanonicalAnswer,
  validateDraftBatch,
} from '../src/shared/questionSchema.js';
import {
  aiExtractQuestionsFromText,
  aiRepairQuestions,
  AiTelemetryCollector,
  callDeepSeekChat,
  extractJsonObject,
  normalizeAiDraftItems,
  normalizeAiExplainOutput,
  normalizeChatUrl,
  parseRatingItemsFromRawText,
  runWithAiTelemetry,
  setAiAnswerAuditBatchRunnerForTesting,
  setAiRatingBatchRunnerForTesting,
  setChatCompletionRunnerForTesting,
} from '../src/server/services/deepseek.js';
import { getAiJobManager } from '../src/server/services/aiJobs.js';
import { getBankAuditJobManager } from '../src/server/services/bankAuditJobs.js';
import {
  compareSemver,
  extractApkVersionCode,
  isReleaseNewer,
  syncLatestApkFromGitHub,
} from '../src/server/services/appUpdate.js';
import { publishWebBundleResourcePack } from '../src/server/services/resourcePack.js';
import { formatCodeSnippet, normalizeCodeInText, parseRichSegments } from '../src/shared/codeFormatter.js';
import { resolveQuestionSubtype, splitFillAnswerSlots } from '../src/shared/questionSubtypes.js';
import {
  compareZoj,
  detectSubmissionLanguage,
  extractStarterTemplate,
  setOjRemoteForTesting,
} from '../src/server/services/ojJudge.js';
import { createOjJudgeHttpServer } from '../src/oj-server/server.js';
import { gradeQuestionDetailed } from '../src/server/services/grader.js';
import {
  getNativeCoreStatus,
  nativeBatchCosineTopK,
  nativeClusterVectorsGreedy,
  nativeCosineSimilarityNormalized,
  nativeDetectOptionScreenshotFromRgba,
  nativeEncodeRgbaToPng,
  nativeNeutralizeOptionScreenshotRgba,
  nativeNormalizeVectorL2,
} from '../src/server/services/nativeAccel.js';
import {
  assessDraftNeedsAiVision,
  autoTriageUploadedImport,
  enforceStrictQuestionFormat,
  sanitizeImageTriageForRole,
  setAiOptionBatchRunnerForTesting,
  setAiVisionRunnerForTesting,
} from '../src/server/services/imageQuestionImport.js';
import {
  clearWechatCachesForTest,
  generateWechatUrlLink,
} from '../src/server/services/wechat.js';
import { setMailSenderForTesting } from '../src/server/services/mailer.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

describe('棱题 · PrismQ 全链路后端与解析器集成测试', () => {
  let db: DbClient;
  let app: express.Express;

  let adminToken = '';
  let memberToken = '';
  let publicBankId = '';
  let questionIds: string[] = [];
  let examId = '';
  let shareCode = '';
  let guestSubmissionId = '';

  beforeAll(async () => {
    db = await createDbClient({ pgliteDataDir: ':memory:', runMigrations: true });
    app = createApp(db);
  });

  afterAll(async () => {
    const manager = getAiJobManager(db);
    manager.setExtractorForTesting(null);
    await manager.waitForIdle();
    await db.close();
  });

  it('健康检查应返回 ok 且引擎为 pglite', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.dbEngine).toBe('pglite');
  });

  it('首个注册账号自动成为管理员 admin，第二个成为普通成员 member，且权限隔离生效', async () => {
    const beforeSetup = await request(app).get('/api/auth/bootstrap-status');
    expect(beforeSetup.status).toBe(200);
    expect(beforeSetup.body.needsSetup).toBe(true);

    const regAdmin = await request(app).post('/api/auth/register').send({
      username: 'boss',
      email: 'boss@example.com',
      password: 'Password123',
      nickname: '总管理员',
    });
    expect(regAdmin.status).toBe(201);
    expect(regAdmin.body.user.role).toBe('admin');
    adminToken = regAdmin.body.token;

    const afterSetup = await request(app).get('/api/auth/bootstrap-status');
    expect(afterSetup.status).toBe(200);
    expect(afterSetup.body.needsSetup).toBe(false);

    const regMember = await request(app).post('/api/auth/register').send({
      username: 'learner',
      email: 'learner@example.com',
      password: 'Password123',
      nickname: '备考同学',
    });
    expect(regMember.status).toBe(201);
    expect(regMember.body.user.role).toBe('member');
    memberToken = regMember.body.token;

    // 普通成员访问管理员接口被拒绝
    const forbidden = await request(app)
      .get('/api/auth/admin/ai-config')
      .set('Authorization', `Bearer ${memberToken}`);
    expect(forbidden.status).toBe(403);

    // 管理员更新全局配置（脱敏返回）
    const putSys = await request(app)
      .put('/api/auth/admin/ai-config')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        baseUrl: 'https://api.deepseek.com/v1',
        model: 'deepseek-chat',
        apiKey: '',
        allowMemberUseSystemKey: true,
      });
    expect(putSys.status).toBe(200);
    expect(putSys.body.aiConfig.model).toBe('deepseek-chat');
  });

  it('导题解析器应支持同行多选项、括号内嵌答案、判断题归一化及 GBK 中文解码', () => {
    const raw = `
一、单选题
1. 以下哪个命令可以查看 Docker 容器运行状态（ B ）。
A. docker build   B. docker ps   C. docker rmi   D. docker login
解析：docker ps 用于列出运行中的容器。

2. 【多选题】下列属于关系型数据库的是？
A. PostgreSQL
B. MySQL
C. Redis
答案：AB

3. 【判断题】HTTPS 默认端口是 443。
答案：正确
`;
    const drafts = parseStructuredText(raw, '默认章节');
    expect(drafts).toHaveLength(3);
    expect(drafts[0].type).toBe('single');
    expect(drafts[0].answer).toBe('B');
    expect(drafts[0].options).toHaveLength(4);
    expect(drafts[0].stem).not.toContain('( B )');

    expect(drafts[1].type).toBe('multiple');
    expect(drafts[1].answer).toBe('AB');

    expect(drafts[2].type).toBe('boolean');
    expect(drafts[2].answer).toBe('A');
    expect(drafts[2].options).toEqual([
      { key: 'A', content: '正确' },
      { key: 'B', content: '错误' },
    ]);

    // 测试 GB18030 中文字节流不乱码（“测试”在 GBK 中为 B2 E2 CA D4）
    const gbkBuf = Buffer.from([0xb2, 0xe2, 0xca, 0xd4]);
    expect(decodeBufferToText(gbkBuf)).toBe('测试');
  });

  it('下载标准 Excel 导题模板并上传解析应完整识别 5 种题型', async () => {
    const tplRes = await request(app)
      .get('/api/import/template')
      .buffer(true)
      .parse((res, callback) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => callback(null, Buffer.concat(chunks)));
      });
    expect(tplRes.status).toBe(200);
    const tplBuffer = tplRes.body as Buffer;
    expect(tplBuffer.length).toBeGreaterThan(1000);

    const parseRes = await request(app)
      .post('/api/import/parse-file')
      .set('Authorization', `Bearer ${adminToken}`)
      .attach('file', tplBuffer, 'template.xlsx');
    expect(parseRes.status).toBe(200);
    expect(parseRes.body.count).toBe(5);
    expect(parseRes.body.drafts.map((d: { type: string }) => d.type)).toEqual([
      'single',
      'multiple',
      'boolean',
      'fill',
      'short',
    ]);
  });

  it('创建公开题库、批量导入、Excel 导出往返、克隆题库全链路正常', async () => {
    const createBank = await request(app)
      .post('/api/banks')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        title: 'Docker 与网络运维精选库',
        category: '运维测试',
        visibility: 'public',
      });
    expect(createBank.status).toBe(201);
    publicBankId = createBank.body.id;

    const parsed = parseStructuredText(`
1. Linux 查看当前工作路径的命令是？
A. pwd   B. cd   C. ls   D. rm
答案：A
章节：Linux 基础

2. 【多选】以下哪些属于 HTTP 成功或重定向状态码？
A. 200
B. 301
C. 404
答案：AB
章节：网络基础

3. 【填空】SSH 默认端口号为（   ）。
答案：22
章节：网络基础
`);

    const batchRes = await request(app)
      .post(`/api/banks/${publicBankId}/questions/batch`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ questions: parsed });
    expect(batchRes.status).toBe(201);
    expect(batchRes.body.insertedCount).toBe(3);

    const detailRes = await request(app)
      .get(`/api/banks/${publicBankId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.chapters).toHaveLength(2);
    expect(detailRes.body.questions).toHaveLength(3);
    questionIds = detailRes.body.questions.map((q: { id: string }) => q.id);

    // 导出 Excel 并反向解析校验往返一致性
    const expRes = await request(app)
      .get(`/api/banks/${publicBankId}/export`)
      .set('Authorization', `Bearer ${adminToken}`)
      .buffer(true)
      .parse((res, callback) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => callback(null, Buffer.concat(chunks)));
      });
    expect(expRes.status).toBe(200);
    const reParsed = parseSpreadsheetBuffer(expRes.body as Buffer, '.xlsx');
    expect(reParsed).toHaveLength(3);
    expect(reParsed[0].answer).toBe('A');

    // 成员从公共题库广场克隆题库
    const cloneRes = await request(app)
      .post(`/api/banks/${publicBankId}/clone`)
      .set('Authorization', `Bearer ${memberToken}`)
      .send({});
    expect(cloneRes.status).toBe(201);
    expect(cloneRes.body.id).not.toBe(publicBankId);
  });

  it('刷题判分、错题自动入库与连续答对自动移出、斩题收藏笔记、全局搜题正常', async () => {
    // 设置连对 2 次自动移出错题本，并测试切题动画速度与自动下一题延迟的保存与安全钳制
    const setRes = await request(app)
      .put('/api/auth/settings')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({
        removeAfterCorrectCount: 2,
        autoNextDelayMs: 350,
        switchAnimationMs: 180,
      });
    expect(setRes.status).toBe(200);
    expect(setRes.body.user.settings.removeAfterCorrectCount).toBe(2);
    expect(setRes.body.user.settings.autoNextDelayMs).toBe(350);
    expect(setRes.body.user.settings.switchAnimationMs).toBe(180);

    // 越界值钳制在安全范围内（150~2500 / 0~600）
    const clampRes = await request(app)
      .put('/api/auth/settings')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({ autoNextDelayMs: 50, switchAnimationMs: 9999 });
    expect(clampRes.status).toBe(200);
    expect(clampRes.body.user.settings.autoNextDelayMs).toBe(150);
    expect(clampRes.body.user.settings.switchAnimationMs).toBe(600);

    await request(app)
      .put('/api/auth/settings')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({ autoNextDelayMs: 350, switchAnimationMs: 180 });

    const meRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${memberToken}`);
    expect(meRes.status).toBe(200);
    expect(meRes.body.user.settings.autoNextDelayMs).toBe(350);
    expect(meRes.body.user.settings.switchAnimationMs).toBe(180);

    const q1 = questionIds[0]; // 答案 A

    // 1. 答错 -> 自动进入错题本
    const wrongRes = await request(app)
      .post('/api/practice/answer')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({ questionId: q1, answer: 'C', currentIndex: 0 });
    expect(wrongRes.status).toBe(200);
    expect(wrongRes.body.isCorrect).toBe(false);
    expect(wrongRes.body.record.inMistakeBook).toBe(true);

    // 2. 连续答对第 1 次 -> 仍在错题本
    const hit1 = await request(app)
      .post('/api/practice/answer')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({ questionId: q1, answer: 'A' });
    expect(hit1.body.isCorrect).toBe(true);
    expect(hit1.body.record.consecutiveCorrect).toBe(1);
    expect(hit1.body.record.inMistakeBook).toBe(true);
    expect(hit1.body.removedFromMistakeBook).toBe(false);

    // 3. 连续答对第 2 次 -> 达到阈值自动移出错题本
    const hit2 = await request(app)
      .post('/api/practice/answer')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({ questionId: q1, answer: 'A' });
    expect(hit2.body.isCorrect).toBe(true);
    expect(hit2.body.record.consecutiveCorrect).toBe(2);
    expect(hit2.body.record.inMistakeBook).toBe(false);
    expect(hit2.body.removedFromMistakeBook).toBe(true);

    // 斩题、收藏与笔记
    const masterRes = await request(app)
      .post('/api/practice/toggle')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({ questionId: q1, action: 'master' });
    expect(masterRes.body.isMastered).toBe(true);

    const favRes = await request(app)
      .post('/api/practice/toggle')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({ questionId: q1, action: 'favorite' });
    expect(favRes.body.isFavorited).toBe(true);

    const noteRes = await request(app)
      .put('/api/practice/note')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({ questionId: q1, note: 'pwd = print working directory' });
    expect(noteRes.status).toBe(200);

    // 全局搜题（同时命中公共库原题与克隆副本）与按题库精确过滤
    const searchAllRes = await request(app)
      .get('/api/practice/search?q=工作路径')
      .set('Authorization', `Bearer ${memberToken}`);
    expect(searchAllRes.status).toBe(200);
    expect(searchAllRes.body.items.length).toBeGreaterThanOrEqual(1);
    expect(searchAllRes.body.items.some((item: { id: string }) => item.id === q1)).toBe(true);

    const searchBankRes = await request(app)
      .get(`/api/practice/search?q=工作路径&bankId=${publicBankId}`)
      .set('Authorization', `Bearer ${memberToken}`);
    expect(searchBankRes.status).toBe(200);
    expect(searchBankRes.body.items).toHaveLength(1);
    expect(searchBankRes.body.items[0].id).toBe(q1);
  });

  it('在线考试发布、口令校验、防漏题脱敏、访客交卷切屏计数、排行榜与调分正常', async () => {
    const createExam = await request(app)
      .post('/api/exams')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        bankId: publicBankId,
        title: '运维能力测试卷',
        examType: 'published',
        totalQuestions: 3,
        totalScore: 90,
        passScorePercent: 60,
        accessPassword: 'exam666',
        allowGuest: true,
        maxTabSwitches: 5,
      });
    expect(createExam.status).toBe(201);
    examId = createExam.body.id;
    shareCode = createExam.body.shareCode;
    expect(createExam.body.questionCount).toBe(3);

    // 无口令访问不返回题目
    const noPwdRes = await request(app).get(`/api/exams/join/${shareCode}`);
    expect(noPwdRes.status).toBe(200);
    expect(noPwdRes.body.requiresPassword).toBe(true);
    expect(noPwdRes.body.questions).toEqual([]);

    // 正确口令拉取题目，且严禁暴露 answer / explanation
    const joinRes = await request(app).get(`/api/exams/join/${shareCode}?password=exam666`);
    expect(joinRes.status).toBe(200);
    expect(joinRes.body.requiresPassword).toBe(false);
    expect(joinRes.body.questions).toHaveLength(3);
    for (const q of joinRes.body.questions) {
      expect(q.answer).toBeUndefined();
      expect(q.explanation).toBeUndefined();
    }

    // 访客答对第 1 题与第 3 题，第 2 题答错
    const ansPayload: Record<string, string> = {};
    ansPayload[questionIds[0]] = 'A';
    ansPayload[questionIds[1]] = 'C'; // 错
    ansPayload[questionIds[2]] = '22';

    const submitGuest = await request(app)
      .post(`/api/exams/join/${shareCode}/submit`)
      .send({
        participantName: '王访客',
        participantIdentifier: 'EMP009',
        answers: ansPayload,
        durationSeconds: 120,
        tabSwitchCount: 2,
        accessPassword: 'exam666',
      });
    expect(submitGuest.status).toBe(201);
    expect(submitGuest.body.submission.score).toBe(60);
    expect(submitGuest.body.submission.isPassed).toBe(true);
    expect(submitGuest.body.submission.tabSwitchCount).toBe(2);
    guestSubmissionId = submitGuest.body.submission.id;

    // 组织者查看分析看板并人工调分
    const analyticsRes = await request(app)
      .get(`/api/exams/${examId}/analytics`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(analyticsRes.status).toBe(200);
    expect(analyticsRes.body.summary.submissionCount).toBe(1);
    expect(analyticsRes.body.summary.avgScore).toBe(60);
    expect(analyticsRes.body.submissions[0].participantName).toBe('王访客');

    const gradeRes = await request(app)
      .put(`/api/exams/${examId}/submissions/${guestSubmissionId}/grade`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ questionId: questionIds[1], earnedScore: 30 });
    expect(gradeRes.status).toBe(200);
    expect(gradeRes.body.score).toBe(90);
  });

  it('DeepSeek URL 归一化、JSON 提取与未配 Key 友好提示正常', async () => {
    expect(normalizeChatUrl('https://api.deepseek.com')).toBe(
      'https://api.deepseek.com/v1/chat/completions'
    );
    expect(normalizeChatUrl('https://api.deepseek.com/v1/')).toBe(
      'https://api.deepseek.com/v1/chat/completions'
    );
    expect(normalizeChatUrl('https://proxy.example.com/v1/chat/completions')).toBe(
      'https://proxy.example.com/v1/chat/completions'
    );

    const extracted = extractJsonObject<{ questions: Array<{ stem: string }> }>(`
      <think>让我先思考题目格式...</think>
      \`\`\`json
      {"questions":[{"stem":"测试AI解析"}]}
      \`\`\`
    `);
    expect(extracted.questions[0].stem).toBe('测试AI解析');

    const noKeyRes = await request(app)
      .post('/api/ai/explain')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({ questionId: questionIds[0] });
    expect(noKeyRes.status).toBe(400);
    expect(noKeyRes.body.error).toContain('DeepSeek API Key');
  });

  it('标准 Schema 校验、双向格式化往返、Aiken/GIFT 解析、答案区识别与脏题拦截正常', async () => {
    // 1. 双向无损往返：标准示例 -> 解析 -> 再序列化 -> 再解析
    const firstPass = parseStructuredText(CANONICAL_FORMAT_SAMPLE);
    expect(firstPass).toHaveLength(5);
    expect(firstPass.every((d) => d.errors.length === 0)).toBe(true);
    expect(firstPass[0].sourceLine).toBeGreaterThan(1);

    const canonicalAgain = formatDraftsToCanonicalText(firstPass);
    const secondPass = parseStructuredText(canonicalAgain);
    expect(secondPass).toHaveLength(5);
    expect(secondPass.map((d) => [d.type, d.answer])).toEqual(
      firstPass.map((d) => [d.type, d.answer])
    );

    // 2. 阻塞性错误、警告与批内去重校验
    const badBatch = validateDraftBatch([
      {
        type: 'single',
        stem: '无效单选题示例',
        options: [
          { key: 'A', content: '甲' },
          { key: 'B', content: '乙' },
        ],
        answer: 'D', // 不在选项中 -> 阻塞错误
      },
      {
        type: 'fill',
        stem: '有两空的填空：（____）和（____）。',
        answer: '只有一空', // 空位与答案数不一致 + 缺解析 -> 警告
      },
      {
        type: 'boolean',
        stem: '有两空的填空：（____）和（____）。',
        answer: 'A', // 与上面同题干指纹 -> 重复警告
      },
    ]);
    expect(badBatch.summary.errorCount).toBe(1);
    expect(badBatch.summary.warningCount).toBe(3);
    expect(badBatch.summary.duplicateCount).toBe(1);
    expect(badBatch.drafts[0].errors[0]).toContain('不在选项范围内');
    expect(badBatch.drafts[2].isDuplicate).toBe(true);

    // 3. Aiken 与 Moodle GIFT 国际标准格式解析
    const aikenText = `What is the default HTTP port?
A. 21
B. 80
C. 443
ANSWER: B`;
    const aikenDrafts = parseStructuredText(aikenText);
    expect(aikenDrafts).toHaveLength(1);
    expect(aikenDrafts[0].type).toBe('single');
    expect(aikenDrafts[0].answer).toBe('B');

    const giftText = `地球是平的吗？ {F}

下列哪两个是关系型数据库？ {=PostgreSQL =MySQL ~Redis ~MongoDB}

HTTP 默认端口是{=80}。`;
    const giftDrafts = parseStructuredText(giftText);
    expect(giftDrafts).toHaveLength(3);
    expect(giftDrafts[0].type).toBe('boolean');
    expect(giftDrafts[0].answer).toBe('B');
    expect(giftDrafts[1].type).toBe('multiple');
    expect(giftDrafts[1].answer).toBe('AB');
    expect(giftDrafts[2].type).toBe('fill');
    expect(giftDrafts[2].answer).toBe('80');

    // 4. 文末集中参考答案区剥离检测
    const longPaper = `1. 题干一\nA. 1\nB. 2\n\n2. 题干二\nA. 1\nB. 2\n\n3. 题干三\nA. 1\nB. 2\n\n参考答案\n1. A 2. B 3. A`;
    const split = extractAnswerKeySection(longPaper);
    expect(split.bodyText).toContain('题干三');
    expect(split.bodyText).not.toContain('参考答案');
    expect(split.answerKeyText).toContain('1. A 2. B 3. A');

    // 5. GET /api/import/schema.json 与 POST /api/import/validate
    const schemaRes = await request(app).get('/api/import/schema.json');
    expect(schemaRes.status).toBe(200);
    expect(schemaRes.body.version).toBe(STANDARD_SCHEMA_VERSION);

    const valRes = await request(app)
      .post('/api/import/validate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        bankId: publicBankId,
        drafts: [
          {
            type: 'single',
            stem: 'Linux 查看当前工作路径的命令是？',
            options: [
              { key: 'A', content: 'pwd' },
              { key: 'B', content: 'cd' },
            ],
            answer: 'A',
          },
        ],
      });
    expect(valRes.status).toBe(200);
    expect(valRes.body.drafts[0].isDuplicate).toBe(true);

    // 6. 批量入库严格拦截含阻塞错误的题目，带 skipInvalid=true 时仅入库合格题
    const rejectBad = await request(app)
      .post(`/api/banks/${publicBankId}/questions/batch`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ questions: badBatch.drafts });
    expect(rejectBad.status).toBe(400);
    expect(rejectBad.body.error).toContain('未通过格式校验');

    const skipBad = await request(app)
      .post(`/api/banks/${publicBankId}/questions/batch`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ questions: badBatch.drafts, skipInvalid: true });
    expect(skipBad.status).toBe(201);
    expect(skipBad.body.insertedCount).toBe(2);
    expect(skipBad.body.skippedCount).toBe(1);
  });

  it('非管理员严格无法读取、探测或测试全局 AI API 配置', async () => {
    // 管理员设置带 Key 的全局 AI 服务（开启允许普通成员使用）
    const putGlobal = await request(app)
      .put('/api/auth/admin/ai-config')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        baseUrl: 'http://192.168.2.1:8788/v1',
        model: 'secret-global-model',
        apiKey: 'sk-secret-global-123456',
        allowMemberUseSystemKey: true,
      });
    expect(putGlobal.status).toBe(200);

    // 管理员查询自己全局配置可看到脱敏状态，但普通成员直接 403
    const adminRead = await request(app)
      .get('/api/auth/admin/ai-config')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminRead.status).toBe(200);
    expect(adminRead.body.aiConfig.hasApiKey).toBe(true);

    const memberRead = await request(app)
      .get('/api/auth/admin/ai-config')
      .set('Authorization', `Bearer ${memberToken}`);
    expect(memberRead.status).toBe(403);

    // 普通成员请求测试 scope=system 被 403 拒绝
    const memberTestSys = await request(app)
      .post('/api/ai/test')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({ scope: 'system' });
    expect(memberTestSys.status).toBe(403);

    // 普通成员未传个人 Key 时，调用 /api/ai/test 或 /api/ai/models 禁止 fallback 到全局 Key
    const memberTestNoKey = await request(app)
      .post('/api/ai/test')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({ baseUrl: 'http://192.168.2.1:8788/v1' });
    expect(memberTestNoKey.status).toBe(400);
    expect(memberTestNoKey.body.error).toContain('个人');

    const memberModelsNoKey = await request(app)
      .post('/api/ai/models')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({ scope: 'personal' });
    expect(memberModelsNoKey.status).toBe(400);

    // /api/auth/me 不泄露全局 baseUrl / apiKey / model
    const meWhenAllowed = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${memberToken}`);
    expect(meWhenAllowed.status).toBe(200);
    expect(meWhenAllowed.body.user.systemAiAvailable).toBe(true);
    expect(JSON.stringify(meWhenAllowed.body.user)).not.toContain('192.168.2.1');
    expect(JSON.stringify(meWhenAllowed.body.user)).not.toContain('secret-global');

    // 管理员关闭 allowMemberUseSystemKey 后，member 的 systemAiAvailable 变为 false
    const disableMember = await request(app)
      .put('/api/auth/admin/ai-config')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        baseUrl: 'http://192.168.2.1:8788/v1',
        model: 'secret-global-model',
        allowMemberUseSystemKey: false,
      });
    expect(disableMember.status).toBe(200);

    const meWhenDisallowed = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${memberToken}`);
    expect(meWhenDisallowed.status).toBe(200);
    expect(meWhenDisallowed.body.user.systemAiAvailable).toBe(false);
  });

  it('标准 Word (.docx) 模板下载、段落/表格双模式直导、文末答案自动回填与题库 Word 导出往返正常', async () => {
    // 1. 下载标准 Word (.docx) 导题模板并直接上传至 /api/import/extract-raw
    const wordTplRes = await request(app)
      .get('/api/import/template-word')
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(wordTplRes.status).toBe(200);
    const wordBuffer = wordTplRes.body as Buffer;
    expect(wordBuffer.length).toBeGreaterThan(500);

    const extractWordRes = await request(app)
      .post('/api/import/extract-raw')
      .set('Authorization', `Bearer ${adminToken}`)
      .attach('file', wordBuffer, '棱题PrismQ_标准导题模板.docx');
    expect(extractWordRes.status).toBe(200);
    expect(extractWordRes.body.mode).toBe('structured');
    expect(extractWordRes.body.sourceFormat).toBe('word-paragraph');
    expect(extractWordRes.body.count).toBe(5);
    expect(extractWordRes.body.summary.validCount).toBe(5);
    expect(extractWordRes.body.summary.errorCount).toBe(0);

    // 2. Word 表格模式 HTML 解析
    const tableHtml = `
      <table>
        <tr><th>章节</th><th>题型</th><th>题干</th><th>选项A</th><th>选项B</th><th>选项C</th><th>正确答案</th><th>解析</th></tr>
        <tr><td>第一章 网络</td><td>单选题</td><td>DNS 默认使用的端口是？</td><td>53</td><td>80</td><td>443</td><td>A</td><td>DNS 使用 53 端口</td></tr>
        <tr><td>第一章 网络</td><td>判断题</td><td>TCP 是面向无连接的传输层协议。</td><td>正确</td><td>错误</td><td></td><td>错误</td><td>UDP 才是无连接协议</td></tr>
      </table>
    `;
    const tableDrafts = parseWordTablesFromHtml(tableHtml);
    expect(tableDrafts).toHaveLength(2);
    expect(tableDrafts[0].type).toBe('single');
    expect(tableDrafts[0].answer).toBe('A');
    expect(tableDrafts[1].type).toBe('boolean');
    expect(tableDrafts[1].answer).toBe('B');

    // 3. 文末集中参考答案区免 AI 自动配对回填
    const paperWithEndKey = [
      '第一章 综合测试',
      '1. 题干一：HTTP 默认端口？',
      'A. 80',
      'B. 443',
      '',
      '2. 题干二：HTTPS 默认端口？',
      'A. 80',
      'B. 443',
      '',
      '3. 题干三：SSH 默认端口？',
      'A. 22',
      'B. 21',
      '',
      '参考答案',
      '1. A 2. B 3. A',
    ].join('\n');
    const backfilled = parseStructuredText(paperWithEndKey);
    expect(backfilled).toHaveLength(3);
    expect(backfilled.map((d) => d.answer)).toEqual(['A', 'B', 'A']);
    expect(backfilled.every((d) => d.errors.length === 0)).toBe(true);

    // 4. 题库导出为标准 Word (.docx) 并重新导入校验
    const exportWordRes = await request(app)
      .get(`/api/banks/${publicBankId}/export-word`)
      .set('Authorization', `Bearer ${adminToken}`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(exportWordRes.status).toBe(200);
    const exportedDocx = exportWordRes.body as Buffer;

    const reimportWordRes = await request(app)
      .post('/api/import/parse-file')
      .set('Authorization', `Bearer ${adminToken}`)
      .attach('file', exportedDocx, 'exported.docx');
    expect(reimportWordRes.status).toBe(200);
    expect(reimportWordRes.body.count).toBeGreaterThanOrEqual(3);
    expect(reimportWordRes.body.summary.errorCount).toBe(0);
  });

  it('教材多章节 Word/文本混合题型、代码块在选项后、缺序号/缺前缀及文末分层参考答案回填正常', async () => {
    const textbookSample = [
      '教材习题及参考答案',
      '',
      '习题1',
      '1.判断题(叙述正确的，在括号内打√,否则打×)',
      '(1)Java语言的主要贡献者是James Gosling。',
      '(2)下列源文件可保存成dog.java。',
      'public class Dog {',
      'public void cry(){',
      'System.out.println("wangwang");',
      '}',
      '}',
      '2.单选题',
      '(1)对于下列源文件，(    )叙述是正确的。',
      'A.源文件名字必须是A.java',
      'B.源文件有错误',
      'C.源文件必须命名为E.java',
      'D.源文件中的E类不是主类',
      'public class E{',
      'public static void main(String []args){',
      'System.out.println("ok");',
      '}',
      '}',
      'class A{',
      'public static void main(String []args){}',
      '}',
      '',
      '习题5',
      '判断题(叙述正确的,在括号内打√,否则打 X)',
      '子类继承父类的构造方法。',
      '子类中想使用被子类隐藏的实例成员变量，就需要使用关键字super。',
      '(3)可以用final修饰构造方法。(    )',
      '2.单选题',
      '(1)为了给按钮注册事件，下列说法正确的是(    )。',
      'A.b.addActionListener(listen);',
      'B.b.addItemListener(listen);',
      'C.b.addKeyListener(listen);',
      'D.b.addWindowListener(listen);',
      '用下列代码替换【代码】会使程序输出hello的是(    )。',
      'public class Test{ int m = 0; }',
      'm---<=0      B.++m>0     C.m++>0    D.--m<0',
      '(3)下列叙述错误的是(    )。',
      '(3)下列叙述错误的是(    )。',
      'A.选项一',
      'B.选项二',
      'C.选项三',
      'D.选项四',
      '(4).下列叙述中，正确的是(    )。',
      'A.当无模式的对话框处于激活状态时，程序仍能激活其他窗口',
      'B.当有模式的对话框处于激活状态时，程序仍能激活其他窗口',
      'C.无模式的对话框中不可以添加按钮',
      'D.有模式的对话框中不可以添加按钮',
      '',
      '参考答案',
      '习题1',
      '1、判断题',
      '(1)（√）,(2)（×）',
      '2、单选题',
      '(1). C',
      '',
      '习题5',
      '1、判断题',
      '(1)（×）,(2)（√）,(3)（×）,(4)( √）',
      '2、单选题',
      '(1). A (2). C (3). D',
    ].join('\n');

    const sampleWithBool4 = textbookSample
      .replace(
        "(3)可以用final修饰构造方法。(    )",
        "(3)可以用final修饰构造方法。(    )\n(4)static内部类不能操作外嵌类中的实例成员变量。(     )"
      )
      .replace('(1)（×）,(2)（√）,(3)（×）,(4)( √）', '(1)（×）,(2)（√）,(3)( ×））,(4)( √）');

    const parsed = parseStructuredText(sampleWithBool4);
    expect(parsed).toHaveLength(11);

    // 确认无任何判断题被误判为 short 或 fill，也无标题行混入题目
    expect(parsed.filter((d) => d.type === 'short')).toHaveLength(0);
    expect(parsed.filter((d) => d.type === 'fill')).toHaveLength(0);
    expect(parsed.map((d) => [d.chapterTitle, d.type, d.answer])).toEqual([
      ['习题1', 'boolean', 'A'],
      ['习题1', 'boolean', 'B'],
      ['习题1', 'single', 'C'],
      ['习题5', 'boolean', 'B'],
      ['习题5', 'boolean', 'A'],
      ['习题5', 'boolean', 'B'],
      ['习题5', 'boolean', 'A'],
      ['习题5', 'single', 'A'],
      ['习题5', 'single', 'C'],
      ['习题5', 'single', 'D'],
      ['习题5', 'single', ''], // 原答案区仅列到 (3)，第 (4) 题不得跨章借用答案
    ]);

    // 验证 cry() 未被误替换为空白括号，且代码留在题干中
    expect(parsed[1].stem).toContain('public void cry()');
    expect(parsed[1].stem).not.toContain('（____）');

    // 验证选项后的独立类代码归入题干而非污染选项 D
    expect(parsed[2].stem).toContain('public class E{');
    expect(parsed[2].stem).toContain('class A{');
    expect(parsed[2].options[3].content).toBe('源文件中的E类不是主类');

    // 验证 lowercase b.addActionListener(...) 不会被误 strip 掉 "b."
    expect(parsed[7].options[0].content).toBe('b.addActionListener(listen);');

    // 验证缺 A. 前缀的同行选项自动恢复为 4 项
    expect(parsed[8].options).toEqual([
      { key: 'A', content: 'm---<=0' },
      { key: 'B', content: '++m>0' },
      { key: 'C', content: 'm++>0' },
      { key: 'D', content: '--m<0' },
    ]);

    // 验证连续重复粘贴题干去重与 "(4)." 括号后点号剥离
    expect(parsed[9].options).toHaveLength(4);
    expect(parsed[10].stem.startsWith('.')).toBe(false);
    expect(parsed[10].errors.length).toBeGreaterThan(0);

    // 验证打包为真实 .docx 后经 /api/import/extract-raw 接口端到端直导结果一致
    const docxBuffer = buildDocxFromParagraphs(
      sampleWithBool4.split('\n').map((text) => ({ text }))
    );
    const extractRes = await request(app)
      .post('/api/import/extract-raw')
      .set('Authorization', `Bearer ${adminToken}`)
      .attach('file', docxBuffer, 'java教材习题测试.docx');
    expect(extractRes.status).toBe(200);
    expect(extractRes.body.mode).toBe('structured');
    expect(extractRes.body.count).toBe(11);
    expect(extractRes.body.summary.validCount).toBe(10);
    expect(extractRes.body.summary.errorCount).toBe(1);
    expect(extractRes.body.drafts.every((d: { type: string }) => d.type !== 'short')).toBe(true);

    // 验证双向标准化往返一致性
    const roundTrip = parseStructuredText(extractRes.body.canonicalText);
    expect(roundTrip).toHaveLength(11);
    expect(roundTrip.map((d) => [d.type, d.answer])).toEqual(
      parsed.map((d) => [d.type, d.answer])
    );
  });

  it('后台异步 AI 转换任务：文件直传转换、自动建库入库、权限脱敏、取消重试、删除与重启恢复正常', async () => {
    const manager = getAiJobManager(db);

    try {
      // 1. 启用管理员全局 AI 服务并允许成员使用，以验证后台任务的权限脱敏与自动入库
      await request(app)
        .put('/api/auth/admin/ai-config')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          baseUrl: 'http://192.168.2.1:8788/v1',
          model: 'secret-bg-model',
          apiKey: 'sk-bg-secret-999',
          allowMemberUseSystemKey: true,
        });

      manager.setExtractorForTesting(async (_config, rawText, opts) => {
        await opts?.onProgress?.({ phase: 'starting', chunkIndex: 0, totalChunks: 2 });
        const validated = validateDraftBatch([
          {
            type: 'boolean',
            stem: `后台识别(${rawText.slice(0, 10)})：Java 接口可以多继承。`,
            options: [
              { key: 'A', content: '正确' },
              { key: 'B', content: '错误' },
            ],
            answer: 'A',
            explanation: 'Java 中接口支持 extends 多个父接口。',
            chapterTitle: '面向对象',
          },
          {
            type: 'single',
            stem: '后台异常示例题（缺少答案）',
            options: [
              { key: 'A', content: '甲' },
              { key: 'B', content: '乙' },
            ],
            answer: '', // 阻塞错误，启用 autoImport 时应被跳过
            chapterTitle: '面向对象',
          },
        ]);
        await opts?.onProgress?.({
          phase: 'extracting',
          chunkIndex: 2,
          totalChunks: 2,
          chunkDrafts: validated.drafts,
        });
        await opts?.onProgress?.({ phase: 'validating', chunkIndex: 2, totalChunks: 2 });
        return {
          drafts: validated.drafts,
          summary: validated.summary,
          canonicalText: formatDraftsToCanonicalText(validated.drafts),
          chunksProcessed: 2,
          detectedAnswerKey: true,
        };
      });

      // 2. 直接上传 Word (.docx) 至后台队列并开启转换完自动新建题库入库
      const docxBuf = buildDocxFromParagraphs([
        { text: 'Java 期末复习题库' },
        { text: '接口之间支持多继承特性。' },
      ]);

      const createRes = await request(app)
        .post('/api/ai/jobs')
        .set('Authorization', `Bearer ${adminToken}`)
        .field('autoImport', 'true')
        .field('newBankTitle', '后台直转Java库')
        .field('defaultChapter', '默认章节')
        .attach('file', docxBuf, '中文试题直传文档.docx');

      expect(createRes.status).toBe(202);
      const jobId = createRes.body.job.id as string;
      expect(createRes.body.job.sourceFilename).toBe('中文试题直传文档.docx');
      expect(['queued', 'running', 'completed']).toContain(createRes.body.job.status);

      await manager.waitForIdle();

      // 列表接口应轻量且不返回大文本字段
      const listRes = await request(app)
        .get('/api/ai/jobs')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(listRes.status).toBe(200);
      expect(listRes.body.activeCount).toBe(0);
      const listedJob = listRes.body.jobs.find((j: { id: string }) => j.id === jobId);
      expect(listedJob).toBeTruthy();
      expect(listedJob.status).toBe('completed');
      expect(listedJob.progressPct).toBe(100);
      expect(listedJob.resultDrafts).toBeUndefined();
      expect(listedJob.importedCount).toBe(1);
      expect(listedJob.skippedCount).toBe(1);
      expect(listedJob.importedBankId).toBeTruthy();

      // 详情接口返回完整 drafts 与 canonicalText
      const detailRes = await request(app)
        .get(`/api/ai/jobs/${jobId}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(detailRes.status).toBe(200);
      expect(detailRes.body.job.resultDrafts).toHaveLength(2);
      expect(detailRes.body.job.resultCanonicalText).toContain('Java 接口可以多继承');

      // 校验自动新建题库中已落库 1 道合格题
      const importedBankRes = await request(app)
        .get(`/api/banks/${listedJob.importedBankId}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(importedBankRes.status).toBe(200);
      expect(importedBankRes.body.bank.title).toBe('后台直转Java库');
      expect(importedBankRes.body.questions).toHaveLength(1);

      // 3. 权限隔离：普通成员不能查看、取消或删除管理员的后台任务
      const forbiddenDetail = await request(app)
        .get(`/api/ai/jobs/${jobId}`)
        .set('Authorization', `Bearer ${memberToken}`);
      expect(forbiddenDetail.status).toBe(404);

      const forbiddenDelete = await request(app)
        .delete(`/api/ai/jobs/${jobId}`)
        .set('Authorization', `Bearer ${memberToken}`);
      expect(forbiddenDelete.status).toBe(404);

      // 4. 普通成员使用系统 AI 失败时，错误信息与模型名均需严格脱敏，且取消 -> 重试流程正常
      let failOnce = true;
      manager.setExtractorForTesting(async (_cfg, _txt, opts) => {
        if (failOnce) {
          await new Promise((resolve, reject) => {
            const timer = setTimeout(() => resolve(undefined), 1500);
            opts?.signal?.addEventListener(
              'abort',
              () => {
                clearTimeout(timer);
                const err = new Error('aborted');
                err.name = 'AbortError';
                reject(err);
              },
              { once: true }
            );
          });
          throw new Error('http://192.168.2.1:8788/v1 secret-bg-model connection error');
        }
        const okBatch = validateDraftBatch([
          {
            type: 'boolean',
            stem: '重试后成功提取的判断题。',
            answer: 'A',
          },
        ]);
        return {
          drafts: okBatch.drafts,
          summary: okBatch.summary,
          canonicalText: formatDraftsToCanonicalText(okBatch.drafts),
          chunksProcessed: 1,
          detectedAnswerKey: false,
        };
      });

      const memberCreateRes = await request(app)
        .post('/api/ai/jobs')
        .set('Authorization', `Bearer ${memberToken}`)
        .send({ rawText: '等待取消与重试的试题文本' });
      expect(memberCreateRes.status).toBe(202);
      const memberJobId = memberCreateRes.body.job.id as string;
      expect(memberCreateRes.body.job.modelUsed).toBe('系统内置 AI');
      expect(memberCreateRes.body.job.modelUsed).not.toContain('secret-bg-model');

      // 立即取消
      const cancelRes = await request(app)
        .post(`/api/ai/jobs/${memberJobId}/cancel`)
        .set('Authorization', `Bearer ${memberToken}`);
      expect(cancelRes.status).toBe(200);
      expect(cancelRes.body.job.status).toBe('cancelled');
      await manager.waitForIdle();

      // 重试并完成
      failOnce = false;
      const retryRes = await request(app)
        .post(`/api/ai/jobs/${memberJobId}/retry`)
        .set('Authorization', `Bearer ${memberToken}`);
      expect(retryRes.status).toBe(202);
      expect(retryRes.body.job.status).toBe('queued');
      await manager.waitForIdle();

      const afterRetry = await request(app)
        .get(`/api/ai/jobs/${memberJobId}`)
        .set('Authorization', `Bearer ${memberToken}`);
      expect(afterRetry.status).toBe(200);
      expect(afterRetry.body.job.status).toBe('completed');
      expect(afterRetry.body.job.resultSummary.validCount).toBe(1);

      // 测试成员使用系统 AI 报错时的错误信息脱敏
      manager.setExtractorForTesting(async () => {
        throw new Error('upstream http://192.168.2.1:8788 failed with sk-bg-secret-999');
      });
      const failJobRes = await request(app)
        .post('/api/ai/jobs')
        .set('Authorization', `Bearer ${memberToken}`)
        .send({ rawText: '触发错误脱敏测试文本' });
      expect(failJobRes.status).toBe(202);
      const failJobId = failJobRes.body.job.id as string;
      await manager.waitForIdle();

      const failedDetail = await request(app)
        .get(`/api/ai/jobs/${failJobId}`)
        .set('Authorization', `Bearer ${memberToken}`);
      expect(failedDetail.status).toBe(200);
      expect(failedDetail.body.job.status).toBe('failed');
      expect(failedDetail.body.job.errorMessage).not.toContain('192.168.2.1');
      expect(failedDetail.body.job.errorMessage).not.toContain('sk-bg-secret-999');
      expect(failedDetail.body.job.errorMessage).toContain('系统 AI 服务暂时不可用');

      // 5. 测试重启恢复机制：模拟数据库中存在遗留 running 任务
      const fakeRunning = await db.query<{ id: string }>(
        `INSERT INTO ai_conversion_jobs (user_id, status, source_filename, source_text, source_char_count)
         SELECT id, 'running', 'crashed.docx', 'some text', 9 FROM users WHERE username = 'boss'
         RETURNING id`
      );
      const rec = await manager.recoverInterruptedJobs();
      expect(rec.recoveredFailed).toBeGreaterThanOrEqual(1);
      const crashedDetail = await request(app)
        .get(`/api/ai/jobs/${fakeRunning.rows[0].id}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(crashedDetail.status).toBe(200);
      expect(crashedDetail.body.job.status).toBe('failed');
      expect(crashedDetail.body.job.errorMessage).toContain('中断');

      // 6. 删除任务
      const delRes = await request(app)
        .delete(`/api/ai/jobs/${jobId}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(delRes.status).toBe(200);
      expect(delRes.body.ok).toBe(true);

      const deletedCheck = await request(app)
        .get(`/api/ai/jobs/${jobId}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(deletedCheck.status).toBe(404);
    } finally {
      manager.setExtractorForTesting(null);
      await manager.waitForIdle();
    }
  });

  it('AI 网关空正文思考截断自动扩容、400 上限降级、数组内容解析与分块自动二分容错正常', async () => {
    const originalFetch = globalThis.fetch;
    const dummyCfg = {
      baseUrl: 'http://mock-ai.local/v1',
      apiKey: 'sk-test-123456',
      model: 'deepseek-v4.1-flash',
      source: 'personal' as const,
    };

    try {
      // 场景 A：思考模型首包返回 HTTP 200 + finish_reason=length + content="" -> 自动扩容 max_tokens 并去掉 response_format 重试成功
      const callsA: Array<Record<string, unknown>> = [];
      globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
        const parsedBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        callsA.push(parsedBody);
        if (callsA.length === 1) {
          return new Response(
            JSON.stringify({
              choices: [
                {
                  finish_reason: 'length',
                  message: { role: 'assistant', content: '', reasoning_content: '思考过程耗尽...' },
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: 'stop',
                message: { role: 'assistant', content: '{"ok":true}' },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as typeof fetch;

      const resA = await callDeepSeekChat(
        dummyCfg,
        [{ role: 'user', content: 'test' }],
        { maxTokens: 4096, jsonMode: true }
      );
      expect(resA.content).toBe('{"ok":true}');
      expect(callsA).toHaveLength(2);
      expect(callsA[0].max_tokens).toBe(4096);
      expect(callsA[0].response_format).toEqual({ type: 'json_object' });
      expect(Number(callsA[1].max_tokens)).toBeGreaterThanOrEqual(16384);
      expect(callsA[1].response_format).toBeUndefined();

      // 场景 B：传 16384 上游返回 400 提示 max_tokens <= 8192 -> 自动降级到 8192 重试成功
      const callsB: Array<Record<string, unknown>> = [];
      globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
        const parsedBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        callsB.push(parsedBody);
        if (callsB.length === 1) {
          return new Response(
            JSON.stringify({ error: { message: 'Invalid max_tokens: must be <= 8192' } }),
            { status: 400, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({
            choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'OK' } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as typeof fetch;

      const resB = await callDeepSeekChat(
        dummyCfg,
        [{ role: 'user', content: 'ping' }],
        { maxTokens: 16384 }
      );
      expect(resB.content).toBe('OK');
      expect(callsB.map((c) => c.max_tokens)).toEqual([16384, 8192]);

      // 场景 C：上游返回多段 content 数组 -> 自动拼接提取
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: 'stop',
                message: {
                  role: 'assistant',
                  content: [
                    { type: 'text', text: '{"questions":' },
                    { type: 'text', text: '[]}' },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )) as typeof fetch;

      const resC = await callDeepSeekChat(dummyCfg, [{ role: 'user', content: 'arr' }]);
      expect(resC.content).toBe('{"questions":[]}');

      // 场景 D：单个分块触发空正文 length 错误 -> aiExtractQuestionsFromText 自动二分拆解后提取成功
      const longChunkBody = [
        '1. 判断题\n',
        Array.from({ length: 18 }, (_, i) => `(${i + 1}) Java 第 ${i + 1} 题陈述正确与否。`).join(
          '\n'
        ),
        '\n',
        Array.from({ length: 18 }, (_, i) => `(${i + 19}) Java 第 ${i + 19} 题陈述正确与否。`).join(
          '\n'
        ),
      ].join('\n');

      let reqCounter = 0;
      globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
        reqCounter += 1;
        const parsedBody = JSON.parse(String(init?.body || '{}')) as {
          messages?: Array<{ content?: string }>;
        };
        const promptText = parsedBody.messages?.[1]?.content || '';
        // 含全部 36 题（即第 1 题和第 36 题同时出现）时模拟思考截断，拆半后分别成功返回
        if (promptText.includes('(1) Java') && promptText.includes('(36) Java')) {
          return new Response(
            JSON.stringify({
              choices: [
                {
                  finish_reason: 'length',
                  message: { role: 'assistant', content: '', reasoning_content: '太长了' },
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        const tag = promptText.includes('(1) Java') ? '上半部分题目' : '下半部分题目';
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: 'stop',
                message: {
                  role: 'assistant',
                  content: JSON.stringify({
                    questions: [
                      {
                        type: 'boolean',
                        stem: `${tag}示例`,
                        options: [
                          { key: 'A', content: '正确' },
                          { key: 'B', content: '错误' },
                        ],
                        answer: 'A',
                        explanation: '解析',
                      },
                    ],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as typeof fetch;

      const resD = await aiExtractQuestionsFromText(dummyCfg, longChunkBody);
      expect(reqCounter).toBeGreaterThanOrEqual(3);
      expect(resD.drafts.map((d) => d.stem)).toEqual(['上半部分题目示例', '下半部分题目示例']);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('私有题库支持定向授权与分享码私密分享，且分享后严格保持私有性质', async () => {
    // 注册第 3 位普通用户 stranger，用于验证未获授权成员对私密分享题库完全不可见
    const regStranger = await request(app).post('/api/auth/register').send({
      username: 'stranger',
      email: 'stranger@example.com',
      password: 'Password123',
      nickname: '旁观同学',
    });
    expect(regStranger.status).toBe(201);
    const strangerToken = regStranger.body.token as string;
    const strangerUserId = regStranger.body.user.id as string;

    const learnerMe = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${memberToken}`);
    const learnerUserId = learnerMe.body.user.id as string;

    // 1. 管理员创建一个个人私有题库并导入一道专有题目
    const createPriv = await request(app)
      .post('/api/banks')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        title: '高密私有内部冲刺题库',
        category: '内部资料',
        visibility: 'private',
      });
    expect(createPriv.status).toBe(201);
    const privBankId = createPriv.body.id as string;

    const insertPrivQ = await request(app)
      .post(`/api/banks/${privBankId}/questions/batch`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        questions: [
          {
            type: 'single',
            stem: '私密题库唯一特征关键词：PRIV_SHARE_SECRET_Q1',
            options: [
              { key: 'A', content: '选项甲' },
              { key: 'B', content: '选项乙' },
            ],
            answer: 'A',
          },
        ],
      });
    expect(insertPrivQ.status).toBe(201);

    // 未分享前，普通成员完全不可访问也搜不到
    const beforeLearner = await request(app)
      .get(`/api/banks/${privBankId}`)
      .set('Authorization', `Bearer ${memberToken}`);
    expect(beforeLearner.status).toBe(404);

    const searchBefore = await request(app)
      .get('/api/practice/search?q=PRIV_SHARE_SECRET_Q1')
      .set('Authorization', `Bearer ${memberToken}`);
    expect(searchBefore.body.items).toHaveLength(0);

    // 2. 定向授权给 learner
    const grantRes = await request(app)
      .post(`/api/banks/${privBankId}/shares`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ account: 'learner' });
    expect(grantRes.status).toBe(201);
    expect(grantRes.body.members).toHaveLength(1);
    expect(grantRes.body.members[0].username).toBe('learner');

    // 验证原题库仍然保持私有，不会出现在公共题库广场或工作台推荐广场
    const pubList = await request(app)
      .get('/api/banks?scope=public')
      .set('Authorization', `Bearer ${strangerToken}`);
    expect(pubList.body.banks.some((b: { id: string }) => b.id === privBankId)).toBe(false);

    const dashStranger = await request(app)
      .get('/api/practice/dashboard')
      .set('Authorization', `Bearer ${strangerToken}`);
    expect(
      dashStranger.body.publicBanks.some((b: { id: string }) => b.id === privBankId)
    ).toBe(false);

    // 未获授权的 stranger 仍然 404 且搜不到
    const strangerGet = await request(app)
      .get(`/api/banks/${privBankId}`)
      .set('Authorization', `Bearer ${strangerToken}`);
    expect(strangerGet.status).toBe(404);

    // learner 在「好友分享给我 (scope=shared)」可见，详情中仍为 private 且不可编辑
    const sharedList = await request(app)
      .get('/api/banks?scope=shared')
      .set('Authorization', `Bearer ${memberToken}`);
    const sharedEntry = sharedList.body.banks.find((b: { id: string }) => b.id === privBankId);
    expect(sharedEntry).toBeTruthy();
    expect(sharedEntry.visibility).toBe('private');
    expect(sharedEntry.sharedWithMe).toBe(true);

    const learnerDetail = await request(app)
      .get(`/api/banks/${privBankId}`)
      .set('Authorization', `Bearer ${memberToken}`);
    expect(learnerDetail.status).toBe(200);
    expect(learnerDetail.body.bank.visibility).toBe('private');
    expect(learnerDetail.body.bank.canEdit).toBe(false);
    expect(learnerDetail.body.bank.isSharedWithMe).toBe(true);
    expect(learnerDetail.body.bank.shareCode).toBeUndefined(); // 不向被分享者暴露分享码

    // learner 可刷题、可搜题、可用作克隆私人副本，但不可修改/删除/管理分享
    const learnerSearch = await request(app)
      .get('/api/practice/search?q=PRIV_SHARE_SECRET_Q1')
      .set('Authorization', `Bearer ${memberToken}`);
    expect(learnerSearch.body.items).toHaveLength(1);

    const learnerEditFail = await request(app)
      .put(`/api/banks/${privBankId}`)
      .set('Authorization', `Bearer ${memberToken}`)
      .send({ visibility: 'public' });
    expect(learnerEditFail.status).toBe(403);

    const learnerShareFail = await request(app)
      .put(`/api/banks/${privBankId}/share-settings`)
      .set('Authorization', `Bearer ${memberToken}`)
      .send({ shareEnabled: true });
    expect(learnerShareFail.status).toBe(403);

    const cloneSharedFail = await request(app)
      .post(`/api/banks/${privBankId}/clone`)
      .set('Authorization', `Bearer ${memberToken}`)
      .send({});
    expect(cloneSharedFail.status).toBe(403);
    expect(cloneSharedFail.body.error).toContain('只读分享');

    // 作者撤销 learner 授权后立即失去访问权
    const revokeRes = await request(app)
      .delete(`/api/banks/${privBankId}/shares/${learnerUserId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(revokeRes.status).toBe(200);

    const afterRevoke = await request(app)
      .get(`/api/banks/${privBankId}`)
      .set('Authorization', `Bearer ${memberToken}`);
    expect(afterRevoke.status).toBe(404);

    // 3. 开启私密分享码 + 口令
    const enableRes = await request(app)
      .put(`/api/banks/${privBankId}/share-settings`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ shareEnabled: true, sharePassword: 'vip888' });
    expect(enableRes.status).toBe(200);
    expect(enableRes.body.shareEnabled).toBe(true);
    expect(enableRes.body.hasSharePassword).toBe(true);
    const shareCode = enableRes.body.shareCode as string;
    expect(shareCode).toMatch(/^BK-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$/);

    // 预览安全元数据：不暴露题干，仅告知需口令及保持 private
    const previewRes = await request(app)
      .get(`/api/banks/share/${shareCode}`)
      .set('Authorization', `Bearer ${strangerToken}`);
    expect(previewRes.status).toBe(200);
    expect(previewRes.body.bank.visibility).toBe('private');
    expect(previewRes.body.bank.requiresPassword).toBe(true);
    expect(previewRes.body.bank.questions).toBeUndefined();

    // 口令错误被拒绝
    const wrongPwdJoin = await request(app)
      .post('/api/banks/share/join')
      .set('Authorization', `Bearer ${strangerToken}`)
      .send({ shareCode, password: 'wrong' });
    expect(wrongPwdJoin.status).toBe(403);

    // 正确口令成功加入，且原题库依然不在公共广场
    const okJoin = await request(app)
      .post('/api/banks/share/join')
      .set('Authorization', `Bearer ${strangerToken}`)
      .send({ shareCode, password: 'vip888' });
    expect(okJoin.status).toBe(200);
    expect(okJoin.body.bankId).toBe(privBankId);
    expect(okJoin.body.visibility).toBe('private');

    const strangerCanRead = await request(app)
      .get(`/api/banks/${privBankId}`)
      .set('Authorization', `Bearer ${strangerToken}`);
    expect(strangerCanRead.status).toBe(200);

    // 被分享者可主动退出分享
    const selfExit = await request(app)
      .delete(`/api/banks/${privBankId}/shares/${strangerUserId}`)
      .set('Authorization', `Bearer ${strangerToken}`);
    expect(selfExit.status).toBe(200);

    const afterExit = await request(app)
      .get(`/api/banks/${privBankId}`)
      .set('Authorization', `Bearer ${strangerToken}`);
    expect(afterExit.status).toBe(404);

    // 作者关闭分享链接后，分享码立即失效 (404)
    const disableRes = await request(app)
      .put(`/api/banks/${privBankId}/share-settings`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ shareEnabled: false });
    expect(disableRes.status).toBe(200);

    const closedPreview = await request(app)
      .get(`/api/banks/share/${shareCode}`)
      .set('Authorization', `Bearer ${strangerToken}`);
    expect(closedPreview.status).toBe(404);
  });

  it('公网部署安全响应头、生产 CORS 白名单、SSRF 防护、异常 JSON 处理与限流策略正常', async () => {
    // 1. 安全响应头 & 反代 HTTPS HSTS & robots.txt
    const healthRes = await request(app)
      .get('/api/health')
      .set('X-Forwarded-Proto', 'https');
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers['x-powered-by']).toBeUndefined();
    expect(healthRes.headers['x-content-type-options']).toBe('nosniff');
    expect(healthRes.headers['x-frame-options']).toBe('DENY');
    expect(healthRes.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
    expect(healthRes.headers['strict-transport-security']).toContain('max-age=31536000');

    const robotsRes = await request(app).get('/robots.txt');
    expect(robotsRes.status).toBe(200);
    expect(robotsRes.headers['content-type']).toContain('text/plain');
    expect(robotsRes.text).toContain('Disallow: /api/');
    expect(robotsRes.text).toContain('Disallow: /banks/share/');

    // 2. 非法 JSON 请求体返回结构化 400 JSON 而非堆栈 HTML
    const badJsonRes = await request(app)
      .post('/api/auth/login')
      .set('Content-Type', 'application/json')
      .send('{"account": "broken-json"');
    expect(badJsonRes.status).toBe(400);
    expect(badJsonRes.body.error).toContain('JSON');

    // 3. SSRF 防护：普通成员配置内网/本机/元数据/Docker 单标签地址均被拒绝，管理员配置内网中转不受阻
    const blockedUrls = [
      'http://127.0.0.1:3000/v1',
      'http://192.168.1.1/v1',
      'http://169.254.169.254/latest/meta-data',
      'http://postgres:5432/v1',
    ];
    for (const ssrfUrl of blockedUrls) {
      const saveBadRes = await request(app)
        .put('/api/auth/settings')
        .set('Authorization', `Bearer ${memberToken}`)
        .send({
          aiConfig: {
            baseUrl: ssrfUrl,
            model: 'deepseek-chat',
            apiKey: 'sk-member-ssrf-check',
          },
        });
      expect(saveBadRes.status).toBe(400);
      expect(saveBadRes.body.error).toContain('内网地址');

      const testBadRes = await request(app)
        .post('/api/ai/test')
        .set('Authorization', `Bearer ${memberToken}`)
        .send({
          scope: 'personal',
          baseUrl: ssrfUrl,
          model: 'deepseek-chat',
          apiKey: 'sk-member-ssrf-check',
        });
      expect(testBadRes.status).toBe(400);
      expect(testBadRes.body.error).toContain('内网地址');
    }

    const adminRelaySave = await request(app)
      .put('/api/auth/admin/ai-config')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        baseUrl: 'http://192.168.2.1:8788/v1',
        model: 'secret-global-model',
      });
    expect(adminRelaySave.status).toBe(200);

    // 4. 生产模式 CORS 白名单校验（放行白名单、放行无 Origin 客户端、拒绝未授权跨域）
    const prevNodeEnv = process.env.NODE_ENV;
    const prevCors = process.env.CORS_ORIGINS;
    const prevPublicUrl = process.env.PUBLIC_URL;
    try {
      process.env.NODE_ENV = 'production';
      process.env.PUBLIC_URL = 'https://prismq.example.com';
      process.env.CORS_ORIGINS = 'https://prismq.example.com';
      const prodApp = createApp(db);

      const allowedCors = await request(prodApp)
        .get('/api/health')
        .set('Host', 'prismq.example.com')
        .set('X-Forwarded-Proto', 'https')
        .set('Origin', 'https://prismq.example.com');
      expect(allowedCors.status).toBe(200);
      expect(allowedCors.headers['access-control-allow-origin']).toBe('https://prismq.example.com');

      const evilCors = await request(prodApp)
        .get('/api/health')
        .set('Host', 'prismq.example.com')
        .set('X-Forwarded-Proto', 'https')
        .set('Origin', 'https://evil.example.com');
      expect(evilCors.status).toBe(200);
      expect(evilCors.headers['access-control-allow-origin']).toBeUndefined();

      const nativeNoOrigin = await request(prodApp)
        .get('/api/health')
        .set('Host', 'prismq.example.com')
        .set('X-Forwarded-Proto', 'https');
      expect(nativeNoOrigin.status).toBe(200);
      expect(nativeNoOrigin.headers['access-control-allow-origin']).toBeUndefined();
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevCors === undefined) delete process.env.CORS_ORIGINS;
      else process.env.CORS_ORIGINS = prevCors;
      if (prevPublicUrl === undefined) delete process.env.PUBLIC_URL;
      else process.env.PUBLIC_URL = prevPublicUrl;
    }

    // 5. 限流中间件超限触发 429 与 Retry-After
    const miniApp = express();
    miniApp.get(
      '/limited',
      createRateLimiter({
        windowMs: 60000,
        max: 2,
        keyPrefix: 'test:limit',
        message: '触发测试限流',
      }),
      (_req, res) => {
        res.json({ ok: true });
      }
    );
    expect((await request(miniApp).get('/limited')).status).toBe(200);
    expect((await request(miniApp).get('/limited')).status).toBe(200);
    const blockedRes = await request(miniApp).get('/limited');
    expect(blockedRes.status).toBe(429);
    expect(blockedRes.headers['retry-after']).toBeDefined();
    expect(blockedRes.body.error).toBe('触发测试限流');
  });

  it('题型分类统计、DeepSeek 星级与难度评级及动态均衡组卷全链路', async () => {
    const createBankRes = await request(app)
      .post('/api/banks')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        title: 'DS 智能评级与均衡组卷测试库',
        description: '涵盖多种题型、难度与星级分布',
        category: '计算机',
        visibility: 'public',
      });
    expect(createBankRes.status).toBe(201);
    const smartBankId = createBankRes.body.id as string;

    const drafts = [
      { type: 'single', stem: '基础单选1：HTTP 默认端口是？', options: [{ key: 'A', content: '80' }, { key: 'B', content: '443' }], answer: 'A', difficulty: 2 },
      { type: 'single', stem: '基础单选2：TCP 属于哪一层？', options: [{ key: 'A', content: '传输层' }, { key: 'B', content: '网络层' }], answer: 'A', difficulty: 2 },
      { type: 'single', stem: '中等单选3：TLS 握手核心目的是？', options: [{ key: 'A', content: '协商会话密钥' }, { key: 'B', content: '分配MAC' }], answer: 'A', difficulty: 3 },
      { type: 'single', stem: '中等单选4：B+树索引的优势是？', options: [{ key: 'A', content: '适合范围查询' }, { key: 'B', content: '仅支持Hash' }], answer: 'A', difficulty: 3 },
      { type: 'multiple', stem: '偏难多选5：属于 MVCC 机制要素的有哪些？', options: [{ key: 'A', content: '版本链' }, { key: 'B', content: 'ReadView' }, { key: 'C', content: 'ARP表' }], answer: 'AB', difficulty: 4 },
      { type: 'multiple', stem: '偏难多选6：Raft 共识协议包含哪些角色？', options: [{ key: 'A', content: 'Leader' }, { key: 'B', content: 'Follower' }, { key: 'C', content: 'Candidate' }], answer: 'ABC', difficulty: 5 },
      { type: 'boolean', stem: '简单判断7：HTTPS 默认端口为 443', options: [{ key: 'A', content: '正确' }, { key: 'B', content: '错误' }], answer: 'A', difficulty: 1 },
      { type: 'boolean', stem: '中等判断8：UDP 提供可靠有序传输', options: [{ key: 'A', content: '正确' }, { key: 'B', content: '错误' }], answer: 'B', difficulty: 3 },
      { type: 'fill', stem: '填空9：PostgreSQL 使用 ____ 存储结构化JSON', options: [], answer: 'JSONB', difficulty: 3 },
      { type: 'short', stem: '困难简答10：简述分布式事务两阶段提交的缺点', options: [], answer: '同步阻塞与单点协调者故障风险', difficulty: 5 },
    ];

    const bulkRes = await request(app)
      .post(`/api/banks/${smartBankId}/questions/batch`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ questions: drafts });
    expect(bulkRes.status).toBe(201);
    expect(bulkRes.body.insertedCount).toBe(10);

    // 1. 非题主成员发起 AI 评级应返回 403
    const forbiddenRate = await request(app)
      .post('/api/ai/rate-bank')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({ bankId: smartBankId, onlyUnrated: true });
    expect(forbiddenRate.status).toBe(403);

    // 2. 使用测试桩注入 DeepSeek 批量打分，完成星级/难度/理由持久化
    setAiRatingBatchRunnerForTesting(async (_config, batch) =>
      batch.map((item) => {
        if (item.stem.includes('单选1')) return { id: item.id, difficulty: 1, starRating: 5, reason: '基础高频必考端口题' };
        if (item.stem.includes('单选2')) return { id: item.id, difficulty: 2, starRating: 3, reason: 'OSI模型基础概念' };
        if (item.stem.includes('单选3')) return { id: item.id, difficulty: 3, starRating: 4, reason: 'TLS安全高频考点' };
        if (item.stem.includes('单选4')) return { id: item.id, difficulty: 3, starRating: 5, reason: '数据库索引核心机制' };
        if (item.stem.includes('多选5')) return { id: item.id, difficulty: 4, starRating: 5, reason: '事务隔离与MVCC压轴' };
        if (item.stem.includes('多选6')) return { id: item.id, difficulty: 5, starRating: 5, reason: '分布式共识高频难点' };
        if (item.stem.includes('判断7')) return { id: item.id, difficulty: 1, starRating: 2, reason: '常识送分题' };
        if (item.stem.includes('判断8')) return { id: item.id, difficulty: 3, starRating: 4, reason: '易混淆协议对比' };
        if (item.stem.includes('填空9')) return { id: item.id, difficulty: 3, starRating: 4, reason: 'PostgreSQL高频特性' };
        return { id: item.id, difficulty: 5, starRating: 5, reason: '2PC经典架构简答压轴' };
      })
    );

    try {
      const rateRes = await request(app)
        .post('/api/ai/rate-bank')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ bankId: smartBankId, onlyUnrated: true });
      expect(rateRes.status).toBe(200);
      expect(rateRes.body.ratedCount).toBe(10);
      expect(rateRes.body.remainingUnrated).toBe(0);
    } finally {
      setAiRatingBatchRunnerForTesting(null);
    }

    // 3. 题库详情应返回完整 stats（题型计数、难易计数、均星级）及筛选结果
    const detailAll = await request(app)
      .get(`/api/banks/${smartBankId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(detailAll.status).toBe(200);
    expect(detailAll.body.stats).toBeDefined();
    expect(detailAll.body.stats.totalCount).toBe(10);
    expect(detailAll.body.stats.ratedCount).toBe(10);
    expect(detailAll.body.stats.typeCounts).toEqual({
      single: 4,
      multiple: 2,
      boolean: 2,
      fill: 1,
      short: 1,
    });
    expect(detailAll.body.stats.difficultyCounts).toEqual({
      easy: 3,
      medium: 4,
      hard: 3,
    });
    expect(detailAll.body.stats.avgStarRating).toBeGreaterThan(3.5);

    const filteredEasyHighStar = await request(app)
      .get(`/api/banks/${smartBankId}?type=single&difficultyTier=easy&minStar=4`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(filteredEasyHighStar.status).toBe(200);
    expect(filteredEasyHighStar.body.questions).toHaveLength(1);
    expect(filteredEasyHighStar.body.questions[0].starRating).toBe(5);

    // 4. 按题型 + 难度分档刷题队列
    const practiceFiltered = await request(app)
      .get(`/api/practice/session?bankId=${smartBankId}&mode=type&type=single&difficultyTier=medium`)
      .set('Authorization', `Bearer ${memberToken}`);
    expect(practiceFiltered.status).toBe(200);
    expect(practiceFiltered.body.questions).toHaveLength(2);
    expect(practiceFiltered.body.questions.every((q: { difficulty: number }) => q.difficulty === 3)).toBe(true);

    // 5. 动态与难度均衡组卷预演（30:50:20 抽 10 题应严格命中 3 / 5 / 2 或受限于库存 3 / 4 / 3 合理回补）
    const previewRes = await request(app)
      .post('/api/exams/preview-assembly')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        bankId: smartBankId,
        totalQuestions: 7,
        strategy: 'balanced',
        minStarRating: 3,
      });
    expect(previewRes.status).toBe(200);
    expect(previewRes.body.projected.totalPicked).toBe(7);
    expect(previewRes.body.projected.meta.strategy).toBe('balanced');
    const dist = previewRes.body.projected.meta.actualDistribution;
    expect(dist.easy + dist.medium + dist.hard).toBe(7);

    // 6. 正式创建难度均衡试卷并校验 assemblyMeta 持久化与高难度聚焦对比
    const balancedExamRes = await request(app)
      .post('/api/exams')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        bankId: smartBankId,
        title: '均衡动态组卷测试',
        examType: 'published',
        totalQuestions: 7,
        strategy: 'balanced',
        minStarRating: 3,
      });
    expect(balancedExamRes.status).toBe(201);
    expect(balancedExamRes.body.questionCount).toBe(7);
    expect(balancedExamRes.body.assemblyMeta.strategy).toBe('balanced');
    expect(balancedExamRes.body.assemblyMeta.minStarRating).toBe(3);

    const hardExamRes = await request(app)
      .post('/api/exams')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        bankId: smartBankId,
        title: '高难攻坚冲刺测试',
        examType: 'published',
        totalQuestions: 5,
        strategy: 'hard_focus',
        minStarRating: 4,
      });
    expect(hardExamRes.status).toBe(201);
    expect(hardExamRes.body.assemblyMeta.strategy).toBe('hard_focus');
    expect(hardExamRes.body.assemblyMeta.actualDistribution.easy).toBe(1);
    expect(hardExamRes.body.assemblyMeta.actualDistribution.medium).toBe(2);
    expect(hardExamRes.body.assemblyMeta.actualDistribution.hard).toBe(2);
    expect(hardExamRes.body.assemblyMeta.actualDistribution.avgDifficulty).toBeGreaterThanOrEqual(3.2);

    const easyExamRes = await request(app)
      .post('/api/exams')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        bankId: smartBankId,
        title: '基础巩固递进测试',
        examType: 'published',
        totalQuestions: 5,
        strategy: 'easy_first',
      });
    expect(easyExamRes.status).toBe(201);
    expect(easyExamRes.body.assemblyMeta.strategy).toBe('easy_first');
    expect(easyExamRes.body.assemblyMeta.actualDistribution.easy).toBe(3);
    expect(easyExamRes.body.assemblyMeta.actualDistribution.medium).toBe(2);
    expect(easyExamRes.body.assemblyMeta.actualDistribution.hard).toBe(0);
    expect(hardExamRes.body.assemblyMeta.actualDistribution.avgDifficulty).toBeGreaterThan(
      easyExamRes.body.assemblyMeta.actualDistribution.avgDifficulty
    );

    const examsListRes = await request(app)
      .get('/api/exams')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(examsListRes.status).toBe(200);
    const createdBalanced = examsListRes.body.exams.find(
      (ex: { id: string }) => ex.id === balancedExamRes.body.id
    );
    expect(createdBalanced).toBeDefined();
    expect(createdBalanced.assemblyMeta.strategy).toBe('balanced');
    expect(createdBalanced.assemblyMeta.actualDistribution.easy + createdBalanced.assemblyMeta.actualDistribution.medium + createdBalanced.assemblyMeta.actualDistribution.hard).toBe(7);
  });

  it('系统管理员全局权限：用户治理、全站私有题库管控、使用时长心跳与注册策略审计', async () => {
    // 1. 普通成员访问任意 /api/admin/* 必须返回 403
    for (const adminPath of ['/api/admin/overview', '/api/admin/users', '/api/admin/usage', '/api/admin/banks', '/api/admin/exams', '/api/admin/audit-logs']) {
      const denyRes = await request(app)
        .get(adminPath)
        .set('Authorization', `Bearer ${memberToken}`);
      expect(denyRes.status).toBe(403);
    }

    // 2. 管理员直接创建一名测试成员（并校验不能禁用/降级/删除当前管理员自己）
    const meRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(meRes.status).toBe(200);
    const adminId = meRes.body.user.id as string;

    const selfDisableRes = await request(app)
      .put(`/api/admin/users/${adminId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isDisabled: true });
    expect(selfDisableRes.status).toBe(400);

    const selfDemoteRes = await request(app)
      .put(`/api/admin/users/${adminId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ role: 'member' });
    expect(selfDemoteRes.status).toBe(400);

    const selfDeleteRes = await request(app)
      .delete(`/api/admin/users/${adminId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(selfDeleteRes.status).toBe(400);

    const createTempUser = await request(app)
      .post('/api/admin/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        username: 'managed_stu_1',
        email: 'managed_stu_1@example.com',
        nickname: '受控学员一号',
        password: 'InitPass123',
        role: 'member',
      });
    expect(createTempUser.status).toBe(201);
    const tempUserId = createTempUser.body.user.id as string;

    // 受控学员登录获取 Token
    const stuLogin1 = await request(app).post('/api/auth/login').send({
      account: 'managed_stu_1',
      password: 'InitPass123',
    });
    expect(stuLogin1.status).toBe(200);
    const stuToken1 = stuLogin1.body.token as string;

    // 3. 受控学员上报使用时长心跳（general + practice + exam）
    const hb1 = await request(app)
      .post('/api/auth/heartbeat')
      .set('Authorization', `Bearer ${stuToken1}`)
      .send({ deltaSeconds: 45, mode: 'practice', path: '/practice/bank-1' });
    expect(hb1.status).toBe(200);
    expect(hb1.body.addedSeconds).toBe(45);

    const hb2 = await request(app)
      .post('/api/auth/heartbeat')
      .set('Authorization', `Bearer ${stuToken1}`)
      .send({ deltaSeconds: 30, mode: 'exam', path: '/exam/join/TEST88' });
    expect(hb2.status).toBe(200);

    const hb3 = await request(app)
      .post('/api/auth/heartbeat')
      .set('Authorization', `Bearer ${stuToken1}`)
      .send({ deltaSeconds: 20, mode: 'general', path: '/banks' });
    expect(hb3.status).toBe(200);

    // 验证管理员使用时长查询接口（summary + userRanking + 单用户 userDaily）
    const usageRes = await request(app)
      .get(`/api/admin/usage?days=7&userId=${tempUserId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(usageRes.status).toBe(200);
    const stuRank = usageRes.body.userRanking.find(
      (r: { userId: string }) => r.userId === tempUserId
    );
    expect(stuRank).toBeDefined();
    expect(stuRank.activeSeconds).toBe(95);
    expect(stuRank.practiceSeconds).toBe(45);
    expect(stuRank.examSeconds).toBe(30);
    expect(usageRes.body.userDaily).toBeDefined();
    expect(usageRes.body.userDaily.length).toBeGreaterThanOrEqual(1);
    expect(usageRes.body.userDaily[0].activeSeconds).toBe(95);

    // 验证总览看板聚合用户与时长统计
    const overviewRes = await request(app)
      .get('/api/admin/overview')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(overviewRes.status).toBe(200);
    expect(overviewRes.body.users.total).toBeGreaterThanOrEqual(3);
    expect(overviewRes.body.usage.todaySeconds).toBeGreaterThanOrEqual(95);
    expect(overviewRes.body.dailyTrend).toHaveLength(14);

    // 4. 学员新建一个未公开分享的私有题库，验证管理员具备全站题库治理与转移归属权限
    const privBankRes = await request(app)
      .post('/api/banks')
      .set('Authorization', `Bearer ${stuToken1}`)
      .send({
        title: '学员未分享私有绝密库',
        description: '仅学员自建，用于校验管理员全站可见性与转移能力',
        category: '内部资料',
        visibility: 'private',
      });
    expect(privBankRes.status).toBe(201);
    const stuPrivBankId = privBankRes.body.id as string;

    const adminBanksRes = await request(app)
      .get(`/api/admin/banks?visibility=private&ownerId=${tempUserId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminBanksRes.status).toBe(200);
    const foundPriv = adminBanksRes.body.banks.find((b: { id: string }) => b.id === stuPrivBankId);
    expect(foundPriv).toBeDefined();
    expect(foundPriv.visibility).toBe('private');

    // 管理员修改该私有题库为公开并转移归属权至管理员自己，随后清理
    const transferRes = await request(app)
      .put(`/api/admin/banks/${stuPrivBankId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ visibility: 'public', ownerId: adminId });
    expect(transferRes.status).toBe(200);

    const delBankRes = await request(app)
      .delete(`/api/admin/banks/${stuPrivBankId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(delBankRes.status).toBe(200);

    // 5. 禁用受控学员 -> 既有 Token 与重新登录均必须被 403 拦截 -> 启用后恢复
    const disableRes = await request(app)
      .put(`/api/admin/users/${tempUserId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isDisabled: true });
    expect(disableRes.status).toBe(200);

    const blockedMeRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${stuToken1}`);
    expect(blockedMeRes.status).toBe(403);

    const blockedLoginRes = await request(app).post('/api/auth/login').send({
      account: 'managed_stu_1',
      password: 'InitPass123',
    });
    expect(blockedLoginRes.status).toBe(403);

    // 启用并重置密码
    const enableRes = await request(app)
      .put(`/api/admin/users/${tempUserId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isDisabled: false, role: 'admin' });
    expect(enableRes.status).toBe(200);

    const resetPwdRes = await request(app)
      .post(`/api/admin/users/${tempUserId}/reset-password`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ newPassword: 'NewResetPass456' });
    expect(resetPwdRes.status).toBe(200);

    const loginNewPwdRes = await request(app).post('/api/auth/login').send({
      account: 'managed_stu_1',
      password: 'NewResetPass456',
    });
    expect(loginNewPwdRes.status).toBe(200);
    expect(loginNewPwdRes.body.user.role).toBe('admin');

    // 删除临时受控用户
    const delUserRes = await request(app)
      .delete(`/api/admin/users/${tempUserId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(delUserRes.status).toBe(200);

    // 6. 管理员关闭自助注册开关 -> 拦截外部注册 -> 重新恢复开启
    const closeRegRes = await request(app)
      .put('/api/admin/policy')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ allowRegistration: false });
    expect(closeRegRes.status).toBe(200);
    expect(closeRegRes.body.policy.allowRegistration).toBe(false);

    const bootClosed = await request(app).get('/api/auth/bootstrap-status');
    expect(bootClosed.status).toBe(200);
    expect(bootClosed.body.allowRegistration).toBe(false);

    const regBlocked = await request(app).post('/api/auth/register').send({
      username: 'blocked_new_user',
      email: 'blocked_new@example.com',
      password: 'Password123',
    });
    expect(regBlocked.status).toBe(403);

    const reopenRegRes = await request(app)
      .put('/api/admin/policy')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ allowRegistration: true });
    expect(reopenRegRes.status).toBe(200);
    expect(reopenRegRes.body.policy.allowRegistration).toBe(true);

    // 7. 审计日志校验
    const auditRes = await request(app)
      .get('/api/admin/audit-logs?limit=20')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(auditRes.status).toBe(200);
    expect(Array.isArray(auditRes.body.logs)).toBe(true);
    const actions = auditRes.body.logs.map((l: { action: string }) => l.action);
    expect(actions).toContain('create_user');
    expect(actions).toContain('update_bank');
    expect(actions).toContain('reset_password');
    expect(actions).toContain('delete_user');
    expect(actions).toContain('update_policy');
  });

  it('AI 评级 JSON 缺逗号/未转义双引号/截断容错恢复及分批分页入库正常', async () => {
    // 1. extractJsonObject 修复缺逗号与尾随逗号
    const repaired = extractJsonObject<{ ratings: Array<{ idx: number; difficulty: number }> }>(
      '{"ratings":[{"idx":1,"difficulty":2}{"idx":2,"difficulty":4},]}'
    );
    expect(repaired.ratings).toHaveLength(2);
    expect(repaired.ratings[1].difficulty).toBe(4);

    // 2. parseRatingItemsFromRawText 对未转义双引号 + 缺逗号 + 截断的恢复及 idx->UUID 映射
    const mockChunk = [
      { id: '11111111-1111-4111-8111-111111111111', type: 'single' as const, stem: 'Q1', options: [], answer: 'A' },
      { id: '22222222-2222-4222-8222-222222222222', type: 'single' as const, stem: 'Q2', options: [], answer: 'B' },
      { id: '33333333-3333-4333-8333-333333333333', type: 'single' as const, stem: 'Q3', options: [], answer: 'C' },
    ];
    const malformedPayload = `{"ratings":[
      {"idx":1,"difficulty":1,"starRating":5,"reason":"考察Java中"final"关键字作用"}
      {"idx":2,"difficulty":4,"starRating":4,"reason":"比较"=="与equals区别"}
      {"idx":3,"difficulty":2,"starRating":3,"reason":"未闭合截断`;

    const recovered = parseRatingItemsFromRawText(malformedPayload, mockChunk);
    expect(recovered).toHaveLength(2);
    expect(recovered[0].id).toBe('11111111-1111-4111-8111-111111111111');
    expect(recovered[0].difficulty).toBe(1);
    expect(recovered[0].starRating).toBe(5);
    expect(recovered[0].reason).toContain('final');
    expect(recovered[1].id).toBe('22222222-2222-4222-8222-222222222222');
    expect(recovered[1].difficulty).toBe(4);
    expect(recovered[1].reason).toContain('equals');

    // 3. POST /api/ai/rate-bank 支持小批次 limit + offset 分页持续评定并即时落库
    const bankRes = await request(app)
      .post('/api/banks')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        title: 'AI 分批断点续评测试库',
        category: 'Java',
        visibility: 'private',
      });
    expect(bankRes.status).toBe(201);
    const pagedBankId = bankRes.body.id as string;

    const batchAdd = await request(app)
      .post(`/api/banks/${pagedBankId}/questions/batch`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        questions: [1, 2, 3, 4, 5].map((n) => ({
          type: 'single',
          stem: `Java题${n}`,
          options: [{ key: 'A', content: '正确' }, { key: 'B', content: '错误' }],
          answer: 'A',
          difficulty: 2,
        })),
      });
    expect(batchAdd.status).toBe(201);

    setAiRatingBatchRunnerForTesting(async (_cfg, batch) =>
      batch.map((q) => ({
        id: q.id,
        difficulty: 3,
        starRating: 4,
        reason: '分批已保存',
      }))
    );

    try {
      const round1 = await request(app)
        .post('/api/ai/rate-bank')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ bankId: pagedBankId, onlyUnrated: true, limit: 2 });
      expect(round1.status).toBe(200);
      expect(round1.body.ratedCount).toBe(2);
      expect(round1.body.processedCount).toBe(2);
      expect(round1.body.remainingUnrated).toBe(3);

      const round2 = await request(app)
        .post('/api/ai/rate-bank')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ bankId: pagedBankId, onlyUnrated: true, limit: 3 });
      expect(round2.status).toBe(200);
      expect(round2.body.ratedCount).toBe(3);
      expect(round2.body.remainingUnrated).toBe(0);

      // 全库重评 offset=3 时应处理最后 2 题
      const rerunPage = await request(app)
        .post('/api/ai/rate-bank')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ bankId: pagedBankId, onlyUnrated: false, limit: 3, offset: 3 });
      expect(rerunPage.status).toBe(200);
      expect(rerunPage.body.processedCount).toBe(2);
      expect(rerunPage.body.ratedCount).toBe(2);
    } finally {
      setAiRatingBatchRunnerForTesting(null);
    }
  });

  it('部分更新 settings 传入 null 不应覆盖昵称，且支持刷题进度同步与未做筛选', async () => {
    const patchRes = await request(app)
      .put('/api/auth/settings')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({
        nickname: null,
        removeAfterCorrectCount: null,
        autoNextOnCorrect: null,
        autoNextDelayMs: 450,
        switchAnimationMs: 180,
      });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.user.nickname).toBe('备考同学');
    expect(patchRes.body.user.settings.removeAfterCorrectCount).toBe(2);
    expect(patchRes.body.user.settings.autoNextOnCorrect).toBe(true);
    expect(patchRes.body.user.settings.autoNextDelayMs).toBe(450);
    expect(patchRes.body.user.settings.switchAnimationMs).toBe(180);

    // 即使数据库中存留异常 "null" 昵称，/me 与题库 ownerName 也应回退到 username
    const newBank = await request(app)
      .post('/api/banks')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({ title: '进度测试题库', visibility: 'public', category: '测试' });
    expect(newBank.status).toBe(201);
    const bankId = newBank.body.id as string;

    const addQ = await request(app)
      .post(`/api/banks/${bankId}/questions/batch`)
      .set('Authorization', `Bearer ${memberToken}`)
      .send({
        questions: [1, 2, 3].map((n) => ({
          type: 'single',
          stem: `进度题${n}`,
          options: [
            { key: 'A', content: '对' },
            { key: 'B', content: '错' },
          ],
          answer: 'A',
          difficulty: 2,
        })),
      });
    expect(addQ.status).toBe(201);

    await db.query(`UPDATE users SET nickname = 'null' WHERE username = 'learner'`);
    const meRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${memberToken}`);
    expect(meRes.status).toBe(200);
    expect(meRes.body.user.nickname).toBe('learner');

    const banksList = await request(app)
      .get('/api/banks?scope=mine')
      .set('Authorization', `Bearer ${memberToken}`);
    expect(banksList.status).toBe(200);
    const testedBank = banksList.body.banks.find((b: { id: string }) => b.id === bankId);
    expect(testedBank?.ownerName).toBe('learner');

    // 先保存翻页断点到第 3 题 (index = 2)
    const progRes = await request(app)
      .put('/api/practice/progress')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({ bankId, currentIndex: 2, mode: 'sequential' });
    expect(progRes.status).toBe(200);
    expect(progRes.body.lastQuestionIndex).toBe(2);

    // 读取会话验证 lastProgressIndex = 2 且 nextUnansweredIndex = 0
    const sessionBefore = await request(app)
      .get(`/api/practice/session?bankId=${bankId}&mode=sequential`)
      .set('Authorization', `Bearer ${memberToken}`);
    expect(sessionBefore.status).toBe(200);
    expect(sessionBefore.body.lastProgressIndex).toBe(2);
    expect(sessionBefore.body.nextUnansweredIndex).toBe(0);
    const firstQId = sessionBefore.body.questions[0].id as string;

    // 作答第 1 题后验证 record.lastAnswer 与 onlyUnanswered=true
    const ansRes = await request(app)
      .post('/api/practice/answer')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({ questionId: firstQId, answer: 'A', currentIndex: 0, mode: 'sequential' });
    expect(ansRes.status).toBe(200);
    expect(ansRes.body.record.lastAnswer).toBe('A');

    const sessionAfter = await request(app)
      .get(`/api/practice/session?bankId=${bankId}&mode=sequential`)
      .set('Authorization', `Bearer ${memberToken}`);
    expect(sessionAfter.status).toBe(200);
    expect(sessionAfter.body.nextUnansweredIndex).toBe(1);
    expect(sessionAfter.body.questions[0].record.lastAnswer).toBe('A');

    const onlyUnanswered = await request(app)
      .get(`/api/practice/session?bankId=${bankId}&mode=sequential&onlyUnanswered=true`)
      .set('Authorization', `Bearer ${memberToken}`);
    expect(onlyUnanswered.status).toBe(200);
    expect(onlyUnanswered.body.questions.length).toBe(2);
  });

  it('从 GitHub 拉取最新 APK 缓存、下载流校验、SSE 实时推送更新提醒及管理员权限校验正常', async () => {
    const prevCacheDir = process.env.APP_UPDATE_CACHE_DIR;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prismq-updates-'));
    process.env.APP_UPDATE_CACHE_DIR = tmpDir;

    try {
      const memberCfgRes = await request(app)
        .get('/api/app-update/admin/config')
        .set('Authorization', `Bearer ${memberToken}`);
      expect(memberCfgRes.status).toBe(403);

      const memberSyncRes = await request(app)
        .post('/api/app-update/admin/sync')
        .set('Authorization', `Bearer ${memberToken}`);
      expect(memberSyncRes.status).toBe(403);

      const updateConfigRes = await request(app)
        .put('/api/app-update/admin/config')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          githubRepo: 'prismq-community/prismq-test',
          githubToken: 'ghp_test_token_123456',
          enabled: true,
          pollIntervalMinutes: 10,
        });
      expect(updateConfigRes.status).toBe(200);
      expect(updateConfigRes.body.config.hasGithubToken).toBe(true);

      const fakeApkBytes = Buffer.from('PK\x03\x04prismq-test-apk-binary-payload-v2.3.0');
      let seenAuthOnRedirectedDownload = false;

      const mockFetch: typeof fetch = (async (input, init) => {
        const url = typeof input === 'string' ? input : input.toString();
        const hdrs = (init?.headers || {}) as Record<string, string>;
        if (url === 'https://api.github.com/repos/prismq-community/prismq-test/releases/latest') {
          expect(hdrs.Authorization).toBe('Bearer ghp_test_token_123456');
          return new Response(
            JSON.stringify({
              tag_name: 'v2.3.0',
              name: 'PrismQ v2.3.0',
              body: 'versionCode: 6\n新增智能更新推送',
              published_at: '2026-11-25T08:00:00Z',
              assets: [
                {
                  id: 99,
                  name: 'prismq-v2.3.0.apk',
                  url: 'https://api.github.com/repos/prismq-community/prismq-test/releases/assets/99',
                  size: fakeApkBytes.length,
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url === 'https://api.github.com/repos/prismq-community/prismq-test/releases/assets/99') {
          expect(hdrs.Authorization).toBe('Bearer ghp_test_token_123456');
          return new Response(null, {
            status: 302,
            headers: { Location: 'https://objects.githubusercontent.com/signed/prismq.apk' },
          });
        }
        if (url === 'https://objects.githubusercontent.com/signed/prismq.apk') {
          if (hdrs.Authorization) seenAuthOnRedirectedDownload = true;
          return new Response(fakeApkBytes, { status: 200 });
        }
        return new Response('Not found', { status: 404 });
      }) as typeof fetch;

      const syncRes = await syncLatestApkFromGitHub(db, {
        forcePush: true,
        fetchImpl: mockFetch,
        cacheDir: tmpDir,
      });
      expect(syncRes.ok).toBe(true);
      expect(syncRes.updated).toBe(true);
      expect(seenAuthOnRedirectedDownload).toBe(false);
      expect(syncRes.latest?.versionName).toBe('2.3.0');
      expect(syncRes.latest?.versionCode).toBe(6);

      const checkOlder = await request(app).get(
        '/api/app-update/latest?currentVersion=2.2.0&currentVersionCode=5'
      );
      expect(checkOlder.status).toBe(200);
      expect(checkOlder.body.hasUpdate).toBe(true);
      expect(checkOlder.body.latest.versionName).toBe('2.3.0');
      expect(checkOlder.body.latest.downloadUrl).toBe('/api/app-update/download');

      const checkSame = await request(app).get(
        '/api/app-update/latest?currentVersion=2.3.0&currentVersionCode=6'
      );
      expect(checkSame.status).toBe(200);
      expect(checkSame.body.hasUpdate).toBe(false);
      expect(isReleaseNewer(checkOlder.body.latest, '2.3.0', 6)).toBe(false);
      expect(compareSemver('2.3.0', '2.2.0')).toBe(1);

      const downloadRes = await request(app)
        .get('/api/app-update/download')
        .buffer(true)
        .parse((res, cb) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => cb(null, Buffer.concat(chunks)));
        });
      expect(downloadRes.status).toBe(200);
      expect(downloadRes.headers['content-type']).toContain('application/vnd.android.package-archive');
      expect((downloadRes.body as Buffer).equals(fakeApkBytes)).toBe(true);

      // Verify SSE stream immediately pushes `event: update` to outdated client
      const server = app.listen(0);
      try {
        const addr = server.address();
        const port = typeof addr === 'object' && addr ? addr.port : 0;
        const sseController = new AbortController();
        const sseRes = await fetch(
          `http://127.0.0.1:${port}/api/app-update/stream?currentVersion=2.2.0&currentVersionCode=5`,
          { signal: sseController.signal }
        );
        expect(sseRes.status).toBe(200);
        const reader = sseRes.body!.getReader();
        let collected = '';
        for (let i = 0; i < 6; i += 1) {
          const { value, done } = await reader.read();
          if (value) collected += Buffer.from(value).toString('utf8');
          if (done || collected.includes('event: update')) break;
        }
        sseController.abort();
        expect(collected).toContain('event: connected');
        expect(collected).toContain('event: update');
        expect(collected).toContain('"versionName":"2.3.0"');
      } finally {
        server.close();
      }
    } finally {
      if (prevCacheDir === undefined) {
        delete process.env.APP_UPDATE_CACHE_DIR;
      } else {
        process.env.APP_UPDATE_CACHE_DIR = prevCacheDir;
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  describe('微信一键登录', () => {
    const APPID = 'wx-test-appid';
    const SECRET = 'test-appsecret';
    const OPENID = 'OPENID_TEST_WECHAT_LOGIN_1';
    let prevAppId: string | undefined;
    let prevSecret: string | undefined;

    beforeAll(() => {
      prevAppId = process.env.WECHAT_APPID;
      prevSecret = process.env.WECHAT_APPSECRET;
    });

    afterAll(() => {
      if (prevAppId === undefined) delete process.env.WECHAT_APPID;
      else process.env.WECHAT_APPID = prevAppId;
      if (prevSecret === undefined) delete process.env.WECHAT_APPSECRET;
      else process.env.WECHAT_APPSECRET = prevSecret;
      vi.unstubAllGlobals();
    });

    it('未配置 AppID/AppSecret 时返回 501，且不向客户端暴露入口', async () => {
      delete process.env.WECHAT_APPID;
      delete process.env.WECHAT_APPSECRET;
      const res = await request(app).post('/api/auth/wechat-login').send({ code: 'any-code' });
      expect(res.status).toBe(501);
      const boot = await request(app).get('/api/auth/bootstrap-status');
      expect(boot.status).toBe(200);
      expect(boot.body.wechatLoginEnabled).toBe(false);
    });

    it('首次登录自动建号并签发 JWT，再次登录复用同一账号', async () => {
      process.env.WECHAT_APPID = APPID;
      process.env.WECHAT_APPSECRET = SECRET;
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => ({ ok: true, json: async () => ({ openid: OPENID }) }))
      );

      const boot = await request(app).get('/api/auth/bootstrap-status');
      expect(boot.body.wechatLoginEnabled).toBe(true);

      const first = await request(app).post('/api/auth/wechat-login').send({ code: 'code-1' });
      expect(first.status).toBe(200);
      expect(typeof first.body.token).toBe('string');
      expect(first.body.isNewUser).toBe(true);
      expect(first.body.user.username).toMatch(/^wx_[0-9a-f]{16}$/);
      expect(first.body.user.email).toContain('@wechat.invalid');

      const me = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${first.body.token}`);
      expect(me.status).toBe(200);
      expect(me.body.user.id).toBe(first.body.user.id);

      const second = await request(app).post('/api/auth/wechat-login').send({ code: 'code-2' });
      expect(second.status).toBe(200);
      expect(second.body.isNewUser).toBe(false);
      expect(second.body.user.id).toBe(first.body.user.id);
    });

    it('微信返回无效 code 时透出 401，不创建账号', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => ({ ok: true, json: async () => ({ errcode: 40029, errmsg: 'invalid code' }) }))
      );
      const res = await request(app).post('/api/auth/wechat-login').send({ code: 'stale-code' });
      expect(res.status).toBe(401);
    });

    it('缺少 code 时返回 400', async () => {
      const res = await request(app).post('/api/auth/wechat-login').send({});
      expect(res.status).toBe(400);
    });

    it('并发首次微信登录同一 openid 不会触发唯一键冲突并复用同一账号', async () => {
      process.env.WECHAT_APPID = APPID;
      process.env.WECHAT_APPSECRET = SECRET;
      const concurrentOpenId = 'OPENID_TEST_WECHAT_CONCURRENT_1';
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => ({ ok: true, json: async () => ({ openid: concurrentOpenId }) }))
      );

      const r1Promise = request(app).post('/api/auth/wechat-login').send({ code: 'c-1' });
      const r2Promise = request(app).post('/api/auth/wechat-login').send({ code: 'c-2' });
      const [r1, r2] = await Promise.all([r1Promise, r2Promise]);
      expect(r1.status).toBe(200);
      expect(r2.status).toBe(200);
      expect(r1.body.user.id).toBe(r2.body.user.id);
    });

    it('关闭账号密码自助注册不影响微信一键登录自动建号，且两者独立控制', async () => {
      process.env.WECHAT_APPID = APPID;
      process.env.WECHAT_APPSECRET = SECRET;
      try {
        // 1. 仅关闭账号密码自助注册，保持微信自动建号开启
        const closeReg = await request(app)
          .put('/api/admin/policy')
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ allowRegistration: false });
        expect(closeReg.status).toBe(200);
        expect(closeReg.body.policy.allowRegistration).toBe(false);
        expect(closeReg.body.policy.allowWechatAutoRegister).toBe(true);

        // 密码自助注册应被拒绝 (403)
        const pwdRegRes = await request(app).post('/api/auth/register').send({
          username: 'blocked_user_reg',
          email: 'blocked@example.com',
          password: 'password123',
          nickname: '被拦注册',
        });
        expect(pwdRegRes.status).toBe(403);

        // 但全新微信用户仍可一键登录并自动建号 (200)
        const isolatedOpenId = 'OPENID_DECOUPLED_WECHAT_1';
        vi.stubGlobal(
          'fetch',
          vi.fn(async () => ({ ok: true, json: async () => ({ openid: isolatedOpenId }) }))
        );
        const wxNewRes = await request(app).post('/api/auth/wechat-login').send({ code: 'decoupled-1' });
        expect(wxNewRes.status).toBe(200);
        expect(wxNewRes.body.isNewUser).toBe(true);

        // 2. 单独关闭微信自动建号
        const closeWx = await request(app)
          .put('/api/admin/policy')
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ allowWechatAutoRegister: false });
        expect(closeWx.status).toBe(200);
        expect(closeWx.body.policy.allowWechatAutoRegister).toBe(false);

        // 未注册过的新微信用户应被拒绝 (403)
        vi.stubGlobal(
          'fetch',
          vi.fn(async () => ({ ok: true, json: async () => ({ openid: 'OPENID_DECOUPLED_WECHAT_2' }) }))
        );
        const wxBlockedRes = await request(app).post('/api/auth/wechat-login').send({ code: 'decoupled-2' });
        expect(wxBlockedRes.status).toBe(403);

        // 但已绑定过的微信老用户仍可正常一键登录 (200)
        vi.stubGlobal(
          'fetch',
          vi.fn(async () => ({ ok: true, json: async () => ({ openid: isolatedOpenId }) }))
        );
        const wxExistingRes = await request(app).post('/api/auth/wechat-login').send({ code: 'decoupled-3' });
        expect(wxExistingRes.status).toBe(200);
        expect(wxExistingRes.body.isNewUser).toBe(false);
      } finally {
        await request(app)
          .put('/api/admin/policy')
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ allowRegistration: true, allowWechatAutoRegister: true });
      }
    });
  });

  it('按难度排序（由易到难 / 由难到易）并支持对应排序断点续刷恢复', async () => {
    const bankRes = await request(app)
      .post('/api/banks')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ title: '难度排序专测题库', category: '专项', visibility: 'private' });
    expect(bankRes.status).toBe(201);
    const sortBankId = bankRes.body.id as string;

    const addQ = await request(app)
      .post(`/api/banks/${sortBankId}/questions/batch`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        questions: [
          {
            type: 'single',
            stem: '难题 Q3',
            options: [{ key: 'A', content: 'A' }, { key: 'B', content: 'B' }],
            answer: 'A',
            difficulty: 5,
          },
          {
            type: 'single',
            stem: '基础题 Q1',
            options: [{ key: 'A', content: 'A' }, { key: 'B', content: 'B' }],
            answer: 'A',
            difficulty: 1,
          },
          {
            type: 'single',
            stem: '中等题 Q2',
            options: [{ key: 'A', content: 'A' }, { key: 'B', content: 'B' }],
            answer: 'A',
            difficulty: 3,
          },
        ],
      });
    expect(addQ.status).toBe(201);

    const ascRes = await request(app)
      .get(`/api/practice/session?bankId=${sortBankId}&mode=sequential&sortBy=difficulty_asc`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(ascRes.status).toBe(200);
    expect(ascRes.body.questions.map((q: { stem: string }) => q.stem)).toEqual([
      '基础题 Q1',
      '中等题 Q2',
      '难题 Q3',
    ]);

    const descRes = await request(app)
      .get(`/api/practice/session?bankId=${sortBankId}&mode=sequential&sortBy=difficulty_desc`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(descRes.status).toBe(200);
    expect(descRes.body.questions.map((q: { stem: string }) => q.stem)).toEqual([
      '难题 Q3',
      '中等题 Q2',
      '基础题 Q1',
    ]);

    const saveProg = await request(app)
      .put('/api/practice/progress')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ bankId: sortBankId, currentIndex: 2, mode: 'difficulty_asc' });
    expect(saveProg.status).toBe(200);

    const resumedAsc = await request(app)
      .get(`/api/practice/session?bankId=${sortBankId}&mode=sequential&sortBy=difficulty_asc`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(resumedAsc.status).toBe(200);
    expect(resumedAsc.body.lastProgressIndex).toBe(2);
  });

  it('代码规范化格式化、单次乱序练习与题库二维码/公开口令分享均正常工作', async () => {
    const formattedSnippet = formatCodeSnippet(
      'public class Demo{public static void main(String[] args){int a=1;if(a>0){System.out.println(a);}}}',
      'java'
    );
    expect(formattedSnippet).toContain('\n');
    expect(formattedSnippet).toContain('  public static void main');

    const normalized = normalizeCodeInText(
      '以下程序输出为：```cpp\n#include<stdio.h> int main(){int x=1;return 0;}\n```'
    );
    expect(normalized).toContain('```cpp');
    expect(normalized).toContain('#include <stdio.h>\nint main() {');
    expect(normalized).toContain('  int x = 1;');

    const flatJavaFormatted = formatCodeSnippet(
      [
        'public class Test {',
        'public static void main(String args[]){',
        'boolean boo =false;',
        'if(boo =true){',
        'System.out.print("hello");',
        'System.out.print("你好");',
        '}else {',
        'System.out.print("ok");',
        'System.out.print("yes");',
        '}',
        '}',
        '}',
      ].join('\n'),
      'java'
    );
    expect(flatJavaFormatted).toBe(
      [
        'public class Test {',
        '  public static void main(String args[]) {',
        '    boolean boo = false;',
        '    if (boo = true) {',
        '      System.out.print("hello");',
        '      System.out.print("你好");',
        '    } else {',
        '      System.out.print("ok");',
        '      System.out.print("yes");',
        '    }',
        '  }',
        '}',
      ].join('\n')
    );

    const commentProtected = formatCodeSnippet(
      'if (a == 1) { /* keep x=1 inside */ int y=2; } // keep a=b\nwhile (b > 0) { b -= 1; }',
      'java'
    );
    expect(commentProtected).toContain('/* keep x=1 inside */ int y = 2;');
    expect(commentProtected).toContain('// keep a=b\nwhile (b > 0) {');

    const standaloneWhile = formatCodeSnippet('if (ok) { x=1; }\nwhile (n>0) { n-=1; }', 'java');
    expect(standaloneWhile).toContain('}\nwhile (n>0)');

    const codeBankRes = await request(app)
      .post('/api/banks')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ title: 'C语言代码与分享专测库', category: '编程', visibility: 'public' });
    expect(codeBankRes.status).toBe(201);
    const codeBankId = codeBankRes.body.id as string;

    const addBatch = await request(app)
      .post(`/api/banks/${codeBankId}/questions/batch`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        questions: [
          {
            type: 'single',
            stem: '阅读程序：#include <stdio.h> int main(){int s=0;for(int i=1;i<=3;i++){s+=i;}return 0;}',
            options: [{ key: 'A', content: '6' }, { key: 'B', content: '3' }],
            answer: 'A',
          },
          {
            type: 'single',
            stem: '第二题：指针基础 int *p = NULL;',
            options: [{ key: 'A', content: '正确' }, { key: 'B', content: '错误' }],
            answer: 'A',
          },
          {
            type: 'single',
            stem: '第三题：数组声明',
            options: [{ key: 'A', content: '正确' }, { key: 'B', content: '错误' }],
            answer: 'A',
          },
          {
            type: 'single',
            stem: '第四题：条件分支',
            options: [{ key: 'A', content: '正确' }, { key: 'B', content: '错误' }],
            answer: 'A',
          },
        ],
      });
    expect(addBatch.status).toBe(201);

    // 显式执行题库代码标准化梳理接口
    const formatRes = await request(app)
      .post(`/api/banks/${codeBankId}/format-code`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});
    expect(formatRes.status).toBe(200);
    expect(formatRes.body.ok).toBe(true);
    expect(formatRes.body.scannedCount).toBe(4);

    // 二维码分享：公开题库与私有题库均应支持
    const qrRes = await request(app)
      .get(`/api/banks/${codeBankId}/share-qrcode`)
      .set('Authorization', `Bearer ${memberToken}`);
    expect(qrRes.status).toBe(200);
    expect(qrRes.body.shareCode).toBeTruthy();
    expect(qrRes.body.qrDataUrl).toMatch(/^data:image\/png;base64,/);

    // 先保存顺序断点为 index=2，再执行 shuffleQuestions=true 乱序练习，确认不会破坏顺序断点
    await request(app)
      .put('/api/practice/progress')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({ bankId: codeBankId, currentIndex: 2, mode: 'sequential' });

    const shuffleRes = await request(app)
      .get(`/api/practice/session?bankId=${codeBankId}&mode=sequential&shuffleQuestions=true`)
      .set('Authorization', `Bearer ${memberToken}`);
    expect(shuffleRes.status).toBe(200);
    expect(shuffleRes.body.shuffled).toBe(true);
    expect(shuffleRes.body.shuffleSeed).toBeTruthy();
    expect(shuffleRes.body.questions).toHaveLength(4);

    const checkSeq = await request(app)
      .get(`/api/practice/session?bankId=${codeBankId}&mode=sequential`)
      .set('Authorization', `Bearer ${memberToken}`);
    expect(checkSeq.status).toBe(200);
    expect(checkSeq.body.lastProgressIndex).toBe(2);
  });

  it('全流程严谨考试：任意用户发起、时间窗/模拟器拦截、小窗/切屏监控、发起者主动终结并核算正确率', async () => {
    // 1. 普通成员基于公开题库发起考试，设置时间窗 + 拦截虚拟机/模拟器 + 严格防作弊
    const now = Date.now();
    const createRes = await request(app)
      .post('/api/exams')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({
        bankId: publicBankId,
        title: '成员发起严谨结课考',
        examType: 'published',
        totalQuestions: 2,
        durationMinutes: 30,
        startsAt: new Date(now - 60_000).toISOString(),
        endsAt: new Date(now + 3600_000).toISOString(),
        maxTabSwitches: 3,
        blockEmulator: true,
        strictAntiCheat: true,
        autoSubmitOnCheat: true,
      });
    expect(createRes.status).toBe(201);
    const customExamId = createRes.body.id as string;
    const customCode = createRes.body.shareCode as string;
    expect(customCode).toBeTruthy();
    expect(createRes.body.blockEmulator).toBe(true);

    // 获取考试分享二维码
    const examQrRes = await request(app)
      .get(`/api/exams/${customExamId}/qrcode`)
      .set('Authorization', `Bearer ${memberToken}`);
    expect(examQrRes.status).toBe(200);
    expect(examQrRes.body.qrDataUrl).toMatch(/^data:image\/png;base64,/);

    // 2. 模拟器环境尝试入场应被拦截返回 403
    const emuStart = await request(app)
      .post(`/api/exams/join/${customCode}/start`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        participantName: '模拟器测试号',
        deviceInfo: {
          platform: 'android',
          deviceLabel: 'sdk_gphone64_x86_64',
          isEmulator: true,
          reasons: ['emulator_build_fingerprint'],
        },
      });
    expect(emuStart.status).toBe(403);
    expect(String(emuStart.body.error || '')).toContain('虚拟机');

    // 3. 正常真机入场，拉取考卷并上报答题草稿与小窗/切屏事件
    const paperRes = await request(app)
      .get(`/api/exams/join/${customCode}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(paperRes.status).toBe(200);
    const examQuestions = paperRes.body.questions as Array<{ questionId: string; answer?: string }>;
    expect(examQuestions.length).toBeGreaterThan(0);

    const startRes = await request(app)
      .post(`/api/exams/join/${customCode}/start`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        participantName: '在考同学甲',
        deviceInfo: {
          platform: 'android',
          deviceLabel: 'Xiaomi 14',
          isEmulator: false,
          isMultiWindow: false,
        },
      });
    expect([200, 201]).toContain(startRes.status);
    const sessionId = startRes.body.sessionId as string;
    expect(sessionId).toBeTruthy();

    const firstQid = examQuestions[0].questionId;
    const hbRes = await request(app)
      .post(`/api/exams/join/${customCode}/heartbeat`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        sessionId,
        answers: { [firstQid]: 'A' },
        tabSwitchCount: 1,
        cheatEvents: [
          { type: 'small_window', detail: '检测到分屏/小窗运行 (320x500)', timestamp: new Date().toISOString() },
        ],
        deviceInfo: { platform: 'android', isMultiWindow: true, reasons: ['small_window'] },
      });
    expect(hbRes.status).toBe(200);
    expect(hbRes.body.examStatus).toBe('active');
    expect(hbRes.body.terminated).toBe(false);

    // 4. 发起者在考试进行中查看考情，应看到在考人数=1 与风险标记
    const liveAnalytics = await request(app)
      .get(`/api/exams/${customExamId}/analytics`)
      .set('Authorization', `Bearer ${memberToken}`);
    expect(liveAnalytics.status).toBe(200);
    expect(liveAnalytics.body.summary.inProgressCount).toBe(1);
    expect(liveAnalytics.body.activeSessions).toHaveLength(1);
    expect(liveAnalytics.body.activeSessions[0].riskFlags).toContain('small_window');

    // 5. 发起者主动终结考试，自动结算在考考生草稿
    const termRes = await request(app)
      .post(`/api/exams/${customExamId}/terminate`)
      .set('Authorization', `Bearer ${memberToken}`)
      .send({});
    expect(termRes.status).toBe(200);
    expect(termRes.body.status).toBe('closed');
    expect(termRes.body.terminatedCount).toBe(1);

    // 6. 考生下一次心跳立即收到终结通知与提交记录 ID
    const hbAfterTerm = await request(app)
      .post(`/api/exams/join/${customCode}/heartbeat`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ sessionId });
    expect(hbAfterTerm.status).toBe(200);
    expect(hbAfterTerm.body.terminated).toBe(true);
    expect(hbAfterTerm.body.submissionId).toBeTruthy();

    // 7. 发起者再次查看考情，应包含正确率、avgAccuracy、逐题 correctRate 与被终结标记
    const finalAnalytics = await request(app)
      .get(`/api/exams/${customExamId}/analytics`)
      .set('Authorization', `Bearer ${memberToken}`);
    expect(finalAnalytics.status).toBe(200);
    expect(finalAnalytics.body.summary.submissionCount).toBe(1);
    expect(finalAnalytics.body.summary.inProgressCount).toBe(0);
    expect(typeof finalAnalytics.body.summary.avgAccuracy).toBe('number');
    expect(finalAnalytics.body.submissions[0].terminatedByCreator).toBe(true);
    expect(finalAnalytics.body.submissions[0].riskFlags).toContain('multi_window');
    expect(finalAnalytics.body.submissions[0].riskFlags).toContain('small_window');
    expect(typeof finalAnalytics.body.questionStats[0].correctRate).toBe('number');
  });

  it('自由自测按题型自选出题数与分值（单选/判断等）、个人自测免严格防作弊及交卷判分正常', async () => {
    const bankRes = await request(app)
      .post('/api/banks')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({ title: '自测组卷专测题库', category: '自测', visibility: 'private' });
    expect(bankRes.status).toBe(201);
    const selfBankId = bankRes.body.id as string;

    await request(app)
      .post(`/api/banks/${selfBankId}/questions/batch`)
      .set('Authorization', `Bearer ${memberToken}`)
      .send({
        questions: [
          {
            type: 'single',
            stem: '自测单选 1',
            options: [{ key: 'A', content: 'A' }, { key: 'B', content: 'B' }],
            answer: 'A',
          },
          {
            type: 'single',
            stem: '自测单选 2',
            options: [{ key: 'A', content: 'A' }, { key: 'B', content: 'B' }],
            answer: 'B',
          },
          {
            type: 'single',
            stem: '自测单选 3',
            options: [{ key: 'A', content: 'A' }, { key: 'B', content: 'B' }],
            answer: 'A',
          },
          {
            type: 'boolean',
            stem: '自测判断 1',
            options: [{ key: 'A', content: '正确' }, { key: 'B', content: '错误' }],
            answer: 'A',
          },
          {
            type: 'boolean',
            stem: '自测判断 2',
            options: [{ key: 'A', content: '正确' }, { key: 'B', content: '错误' }],
            answer: 'B',
          },
        ],
      });

    const createSelfRes = await request(app)
      .post('/api/exams')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({
        bankId: selfBankId,
        title: '高数基础自由自测卷',
        examType: 'mock',
        counts: { single: 2, boolean: 1 },
        questionScores: { single: 3, boolean: 2 },
        durationMinutes: 25,
        shuffleQuestions: true,
        shuffleOptions: true,
      });

    expect(createSelfRes.status).toBe(201);
    expect(createSelfRes.body.examType).toBe('mock');
    expect(createSelfRes.body.questionCount).toBe(3);
    expect(createSelfRes.body.totalScore).toBe(8);
    expect(createSelfRes.body.typeBreakdown).toEqual({
      single: 2,
      multiple: 0,
      boolean: 1,
      fill: 0,
      short: 0,
    });
    expect(createSelfRes.body.strictAntiCheat).toBe(false);
    expect(createSelfRes.body.autoSubmitOnCheat).toBe(false);

    const selfCode = createSelfRes.body.shareCode as string;
    const paperRes = await request(app)
      .get(`/api/exams/join/${selfCode}`)
      .set('Authorization', `Bearer ${memberToken}`);
    expect(paperRes.status).toBe(200);
    expect(paperRes.body.exam.examType).toBe('mock');
    expect(paperRes.body.exam.strictAntiCheat).toBe(false);
    expect(paperRes.body.questions).toHaveLength(3);

    const subRes = await request(app)
      .post(`/api/exams/join/${selfCode}/submit`)
      .set('Authorization', `Bearer ${memberToken}`)
      .send({
        participantName: '自测同学',
        answers: {
          [paperRes.body.questions[0].questionId]: 'A',
        },
        durationSeconds: 30,
        tabSwitchCount: 0,
      });
    expect(subRes.status).toBe(201);
    expect(subRes.body.submission.totalQuestions).toBe(3);
    expect(typeof subRes.body.submission.accuracy).toBe('number');
  });

  it('AI 一键解析支持题目ID失效或无权访问时回退到试卷快照字段，无快照时返回 404', async () => {
    const origFetch = globalThis.fetch;
    await request(app)
      .put('/api/auth/settings')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({
        aiConfig: {
          baseUrl: 'https://api.deepseek.com',
          apiKey: 'sk-test-explain-fallback',
          model: 'deepseek-chat',
        },
      });

    try {
      const emptyRes = await request(app)
        .post('/api/ai/explain')
        .set('Authorization', `Bearer ${memberToken}`)
        .send({});
      expect(emptyRes.status).toBe(400);

      const missingNoStemRes = await request(app)
        .post('/api/ai/explain')
        .set('Authorization', `Bearer ${memberToken}`)
        .send({ questionId: '00000000-0000-4000-8000-000000000999' });
      expect(missingNoStemRes.status).toBe(404);

      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: 'stop',
                message: {
                  role: 'assistant',
                  content: JSON.stringify({
                    keyPoint: 'Java 数组 length 属性',
                    analysis: '数组对象通过只读字段 `length` 获取容量，而不是 `length()` 方法。',
                    mnemonic: '数组长度没括号，字符串才有括号',
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )) as typeof fetch;

      const fallbackRes = await request(app)
        .post('/api/ai/explain')
        .set('Authorization', `Bearer ${memberToken}`)
        .send({
          questionId: '00000000-0000-4000-8000-000000000999',
          userAnswer: 'B',
          saveToQuestion: false,
          type: 'single',
          stem: 'Java 中数组长度属性是？',
          options: [
            { key: 'A', content: 'length' },
            { key: 'B', content: 'length()' },
          ],
          answer: 'A',
          explanation: '数组通过 length 获取元素个数',
        });

      expect(fallbackRes.status).toBe(200);
      expect(fallbackRes.body.keyPoint).toBe('Java 数组 length 属性');
      expect(fallbackRes.body.analysis).toContain('length');
      expect(fallbackRes.body.mnemonic).toBe('数组长度没括号，字符串才有括号');
    } finally {
      globalThis.fetch = origFetch;
      await request(app)
        .put('/api/auth/settings')
        .set('Authorization', `Bearer ${memberToken}`)
        .send({ aiConfig: { baseUrl: '', apiKey: '', model: '' } });
    }
  });

  it('一键清空刷题进度接口支持清空题库作答与断点进度同时保留收藏和笔记', async () => {
    const bankRes = await request(app)
      .post('/api/banks')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({
        title: '清空进度测试题库',
        category: '计算机',
        visibility: 'private',
      });
    expect(bankRes.status).toBe(201);
    const resetBankId = bankRes.body.id as string;

    const batchRes = await request(app)
      .post(`/api/banks/${resetBankId}/questions/batch`)
      .set('Authorization', `Bearer ${memberToken}`)
      .send({
        questions: [
          {
            type: 'single',
            stem: '重刷测试第1题',
            options: [{ key: 'A', content: '甲' }, { key: 'B', content: '乙' }],
            answer: 'A',
          },
          {
            type: 'single',
            stem: '重刷测试第2题',
            options: [{ key: 'A', content: '丙' }, { key: 'B', content: '丁' }],
            answer: 'B',
          },
        ],
      });
    expect(batchRes.status).toBe(201);

    const sessionBefore = await request(app)
      .get(`/api/practice/session?bankId=${resetBankId}&mode=sequential`)
      .set('Authorization', `Bearer ${memberToken}`);
    expect(sessionBefore.status).toBe(200);
    const qIds = (sessionBefore.body.questions as Array<{ id: string }>).map((q) => q.id);
    expect(qIds).toHaveLength(2);

    await request(app)
      .post('/api/practice/answer')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({ questionId: qIds[0], answer: 'A', currentIndex: 1, mode: 'sequential' });

    await request(app)
      .post('/api/practice/toggle')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({ questionId: qIds[0], action: 'favorite', value: true });

    await request(app)
      .put('/api/practice/note')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({ questionId: qIds[0], note: '保留笔记内容' });

    await request(app)
      .put('/api/practice/progress')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({ bankId: resetBankId, currentIndex: 1, mode: 'sequential' });

    const resetRes = await request(app)
      .post('/api/practice/reset')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({ bankId: resetBankId, mode: 'sequential' });
    expect(resetRes.status).toBe(200);
    expect(resetRes.body.ok).toBe(true);
    expect(resetRes.body.lastQuestionIndex).toBe(0);

    const sessionAfter = await request(app)
      .get(`/api/practice/session?bankId=${resetBankId}&mode=sequential`)
      .set('Authorization', `Bearer ${memberToken}`);
    expect(sessionAfter.status).toBe(200);
    expect(sessionAfter.body.lastProgressIndex).toBe(0);
    const firstQ = sessionAfter.body.questions[0];
    expect(firstQ.record.answeredCount).toBe(0);
    expect(firstQ.record.lastAnswer).toBeNull();
    expect(firstQ.record.lastIsCorrect).toBeNull();
    expect(firstQ.record.isFavorited).toBe(true);
    expect(firstQ.record.note).toBe('保留笔记内容');

    // 验证清空后正确率不会被除数归零放大超过 100%
    const dashAfterReset = await request(app)
      .get('/api/practice/dashboard')
      .set('Authorization', `Bearer ${memberToken}`);
    expect(dashAfterReset.status).toBe(200);
    expect(dashAfterReset.body.stats.accuracy).toBeLessThanOrEqual(100);
    expect(dashAfterReset.body.stats.accuracy).toBeGreaterThanOrEqual(0);

    // 验证错题练习不带入历史作答记录（避免一进去直接显示旧答案和已做状态）
    const wrongAnsRes = await request(app)
      .post('/api/practice/answer')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({ questionId: qIds[1], answer: 'A', currentIndex: 1, mode: 'sequential' });
    expect(wrongAnsRes.status).toBe(200);
    expect(wrongAnsRes.body.isCorrect).toBe(false);

    const mistakesSession = await request(app)
      .get('/api/practice/session?bankId=all&mode=mistakes')
      .set('Authorization', `Bearer ${memberToken}`);
    expect(mistakesSession.status).toBe(200);
    const wrongItem = (mistakesSession.body.questions as Array<{
      id: string;
      record?: {
        answeredCount: number;
        lastAnswer: string | null;
        lastIsCorrect: boolean | null;
        inMistakeBook: boolean;
        wrongCount: number;
      };
    }>).find((item) => item.id === qIds[1]);
    expect(wrongItem).toBeDefined();
    expect(wrongItem!.record?.inMistakeBook).toBe(true);
    expect(wrongItem!.record?.wrongCount).toBeGreaterThanOrEqual(1);
    expect(wrongItem!.record?.answeredCount).toBe(0);
    expect(wrongItem!.record?.lastAnswer).toBeNull();
    expect(wrongItem!.record?.lastIsCorrect).toBeNull();
  });

  it('支持管理员直接上传 APK 到服务器、扫描本地目录并向客户端推送可选更新（不依赖 GitHub）', async () => {
    const prevCacheDir = process.env.APP_UPDATE_CACHE_DIR;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prismq-selfhost-'));
    process.env.APP_UPDATE_CACHE_DIR = tmpDir;

    try {
      const apkPayload = Buffer.from('PK\x03\x04prismq-self-hosted-release-2.5.0-payload');

      const memberUpload = await request(app)
        .post('/api/app-update/admin/upload')
        .set('Authorization', `Bearer ${memberToken}`)
        .attach('file', apkPayload, 'prismq-v2.5.0.apk');
      expect(memberUpload.status).toBe(403);

      const uploadRes = await request(app)
        .post('/api/app-update/admin/upload')
        .set('Authorization', `Bearer ${adminToken}`)
        .field('versionName', '2.5.0')
        .field('versionCode', '20')
        .field('releaseNotes', '服务器自托管直连推送更新')
        .field('forceUpdate', 'false')
        .attach('file', apkPayload, 'prismq-v2.5.0.apk');

      expect(uploadRes.status).toBe(201);
      expect(uploadRes.body.ok).toBe(true);
      expect(uploadRes.body.latest.versionName).toBe('2.5.0');
      expect(uploadRes.body.latest.versionCode).toBe(20);
      expect(uploadRes.body.latest.forceUpdate).toBe(false);
      expect(uploadRes.body.latest.downloadUrl).toBe('/api/app-update/download');

      const latestRes = await request(app).get(
        '/api/app-update/latest?currentVersion=2.4.0&currentVersionCode=8'
      );
      expect(latestRes.status).toBe(200);
      expect(latestRes.body.hasUpdate).toBe(true);
      expect(latestRes.body.latest.versionName).toBe('2.5.0');
      expect(latestRes.body.latest.forceUpdate).toBe(false);

      const dlRes = await request(app)
        .get('/api/app-update/download')
        .buffer(true)
        .parse((res, cb) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => cb(null, Buffer.concat(chunks)));
        });
      expect(dlRes.status).toBe(200);
      expect(Buffer.isBuffer(dlRes.body)).toBe(true);
      expect((dlRes.body as Buffer).equals(apkPayload)).toBe(true);
      expect(dlRes.headers['x-apk-sha256']).toBe(uploadRes.body.latest.sha256);

      // 测试管理员点击扫描本地目录并强制推送（不发起任何 GitHub 请求）
      const syncLocalRes = await request(app)
        .post('/api/app-update/admin/sync')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(syncLocalRes.status).toBe(200);
      expect(syncLocalRes.body.ok).toBe(true);
      expect(syncLocalRes.body.latest.versionName).toBe('2.5.0');
      expect(syncLocalRes.body.latest.forceUpdate).toBe(false);
    } finally {
      if (prevCacheDir === undefined) delete process.env.APP_UPDATE_CACHE_DIR;
      else process.env.APP_UPDATE_CACHE_DIR = prevCacheDir;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('统一分享体系 v2：前缀码、智能口令提取、/api/share 解析、/s 微信落地页与官方太阳码降级正常', async () => {
    const { extractShareCode, shareCodeLookupCandidates } = await import('../src/shared/shareCode.js');
    const { clearWechatCachesForTest } = await import('../src/server/services/wechat.js');

    // 1. 客户端与服务端共用的口令/链接提取器
    expect(extractShareCode('bk7h9k2m')).toBe('BK-7H9K2M');
    expect(extractShareCode('https://prismq.example.com/s/EX-4P8W3N')).toBe('EX-4P8W3N');
    expect(
      extractShareCode('【PrismQ 棱题题库】Java 基础\n分享码：BK-7H9K2M\n微信点链接：https://prismq.example.com/s/BK-7H9K2M')
    ).toBe('BK-7H9K2M');
    expect(shareCodeLookupCandidates('bk7h9k2m')).toEqual(['BK-7H9K2M', 'BK7H9K2M']);

    // 2. 创建私有题库并开启分享，确认生成 BK- 前缀码与统一短链 /s/:code
    const bankRes = await request(app)
      .post('/api/banks')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        title: '统一分享测试题库 <XSS>',
        description: '用于验证微信小程序太阳码与 /s 落地页',
        visibility: 'private',
      });
    expect(bankRes.status).toBe(201);
    const shareBankId = bankRes.body.id as string;

    await request(app)
      .put(`/api/banks/${shareBankId}/share-settings`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ shareEnabled: true });

    const qrRes = await request(app)
      .get(`/api/banks/${shareBankId}/share-qrcode`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(qrRes.status).toBe(200);
    const bkCode = qrRes.body.shareCode as string;
    expect(bkCode).toMatch(/^BK-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$/);
    expect(qrRes.body.shareUrl).toContain(`/s/${bkCode}`);
    expect(qrRes.body.miniProgramPath).toBe(`/pages/share-entry/share-entry?code=${bkCode}`);

    // 3. /api/share/:code 支持带横线与不带横线查询
    const compactCode = bkCode.replace(/-/g, '');
    const resolveRes = await request(app).get(`/api/share/${compactCode}`);
    expect(resolveRes.status).toBe(200);
    expect(resolveRes.body.kind).toBe('bank');
    expect(resolveRes.body.code).toBe(bkCode);
    expect(resolveRes.body.webPath).toBe(`/banks/share/${bkCode}`);
    expect(resolveRes.body.miniProgramPath).toBe(`/pages/share-entry/share-entry?code=${bkCode}`);

    // 4. /s/:code 在微信 UA 与普通浏览器 UA 下分别输出正确页面与防 XSS 转义
    const wxLandingRes = await request(app)
      .get(`/s/${bkCode}`)
      .set('User-Agent', 'Mozilla/5.0 MicroMessenger/8.0.48');
    expect(wxLandingRes.status).toBe(200);
    expect(wxLandingRes.text).toContain('长按识别上方小程序码');
    expect(wxLandingRes.text).toContain(`/api/share/${bkCode}/wxacode.png`);
    expect(wxLandingRes.text).toContain('&lt;XSS&gt;');
    expect(wxLandingRes.text).not.toContain('统一分享测试题库 <XSS>');
    expect(wxLandingRes.text).not.toContain('prismq://share/');

    const browserLandingRes = await request(app)
      .get(`/s/${bkCode}`)
      .set('User-Agent', 'Mozilla/5.0 Chrome/125.0');
    expect(browserLandingRes.status).toBe(200);
    expect(browserLandingRes.text).toContain(`prismq://share/${bkCode}`);

    const notFoundLanding = await request(app).get('/s/BK-NOTEX1');
    expect(notFoundLanding.status).toBe(404);

    // 5. 未配微信 AppID 时 /api/share/:code/wxacode.png 平滑降级输出二维码 PNG
    const fallbackPngRes = await request(app)
      .get(`/api/share/${bkCode}/wxacode.png`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(fallbackPngRes.status).toBe(200);
    expect(fallbackPngRes.headers['x-prismq-code-type']).toBe('qrcode');
    expect((fallbackPngRes.body as Buffer).subarray(0, 4).toString('hex')).toBe('89504e47');

    // 6. 配置微信 AppID/AppSecret 后直接调用 wxa/getwxacodeunlimit 输出太阳码
    const prevAppId = process.env.WECHAT_APPID;
    const prevSecret = process.env.WECHAT_APPSECRET;
    const prevFetch = globalThis.fetch;
    try {
      clearWechatCachesForTest();
      process.env.WECHAT_APPID = 'wx_test_appid_001';
      process.env.WECHAT_APPSECRET = 'wx_test_secret_001';
      const fakeWxaPng = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('wxacode')]);

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.startsWith('https://api.weixin.qq.com/cgi-bin/token')) {
          return new Response(JSON.stringify({ access_token: 'mock-wx-access-token', expires_in: 7200 }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.startsWith('https://api.weixin.qq.com/wxa/getwxacodeunlimit')) {
          const body = JSON.parse(String(init?.body || '{}')) as { scene?: string; page?: string };
          expect(body.scene).toBe(bkCode);
          expect(body.page).toBe('pages/share-entry/share-entry');
          return new Response(fakeWxaPng, {
            status: 200,
            headers: { 'Content-Type': 'image/png' },
          });
        }
        return new Response('not found', { status: 404 });
      }) as typeof fetch;

      const wxaPngRes = await request(app)
        .get(`/api/share/${bkCode}/wxacode.png`)
        .buffer(true)
        .parse((res, cb) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => cb(null, Buffer.concat(chunks)));
        });
      expect(wxaPngRes.status).toBe(200);
      expect(wxaPngRes.headers['x-prismq-code-type']).toBe('wxacode');
      expect((wxaPngRes.body as Buffer).equals(fakeWxaPng)).toBe(true);
    } finally {
      clearWechatCachesForTest();
      globalThis.fetch = prevFetch;
      if (prevAppId === undefined) delete process.env.WECHAT_APPID;
      else process.env.WECHAT_APPID = prevAppId;
      if (prevSecret === undefined) delete process.env.WECHAT_APPSECRET;
      else process.env.WECHAT_APPSECRET = prevSecret;
    }
  });

  it('AI 洗题 JSON 容错抢救、代码块数据流标准化与零副本订阅/防重复克隆生效', async () => {
    // 1. 裸换行字符串 + 截断数组抢救
    const rawWithNewline = `{"questions":[{"type":"单选题","stem":"阅读代码：\n\`\`\`java\npublic class T{public static void main(String[] args){boolean ok=false;if(ok=true){System.out.print(1);}}}\n\`\`\`","options":{"A":"1","B":"0"},"answer":"A","explanation":"if (ok=true) 输出 1"}]}`;
    const parsedNewline = extractJsonObject<{ questions: unknown[] }>(rawWithNewline);
    expect(parsedNewline.questions).toHaveLength(1);

    const drafts = normalizeAiDraftItems(parsedNewline.questions, 'Java第一章');
    expect(drafts).toHaveLength(1);
    expect(drafts[0].type).toBe('single');
    expect(drafts[0].options).toEqual([
      { key: 'A', content: '1' },
      { key: 'B', content: '0' },
    ]);
    expect(drafts[0].stem).toContain('  public static void main(String[] args) {');
    expect(drafts[0].stem).toContain('    boolean ok = false;');
    expect(drafts[0].stem).toContain('    if (ok = true) {');
    expect(drafts[0].errors).toHaveLength(0);

    const truncatedRaw = `{"questions":[{"type":"判断题","stem":"Java支持多继承。","options":[],"answer":"错误"},{"type":"single","stem":"未完成`;
    const rescued = extractJsonObject<{ questions: unknown[] }>(truncatedRaw);
    expect(rescued.questions).toHaveLength(1);
    const rescuedDrafts = normalizeAiDraftItems(rescued.questions);
    expect(rescuedDrafts[0].type).toBe('boolean');
    expect(rescuedDrafts[0].answer).toBe('B');

    // 2. 多选题自动纠正
    const multiAuto = normalizeAiDraftItems([
      {
        type: 'single',
        stem: '以下属于编程语言的有？',
        options: ['A. Java', 'B. Python', 'C. HTTP'],
        answer: 'AB',
      },
    ]);
    expect(multiAuto[0].type).toBe('multiple');
    expect(multiAuto[0].errors).toHaveLength(0);

    // 3. 零副本订阅加入 + 同源克隆防重
    const subBankRes = await request(app)
      .post('/api/banks')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ title: '防重复订阅测试题库', category: '测试', visibility: 'public' });
    expect(subBankRes.status).toBe(201);
    const subBankId = subBankRes.body.id as string;

    const subRes = await request(app)
      .post(`/api/banks/${subBankId}/subscribe`)
      .set('Authorization', `Bearer ${memberToken}`)
      .send({});
    expect(subRes.status).toBe(200);
    expect(subRes.body.subscribed).toBe(true);
    expect(subRes.body.alreadyOwner).toBe(false);

    const sharedList = await request(app)
      .get('/api/banks?scope=shared')
      .set('Authorization', `Bearer ${memberToken}`);
    expect(sharedList.status).toBe(200);
    expect(sharedList.body.banks.some((b: { id: string }) => b.id === subBankId)).toBe(true);

    // 首次克隆创建副本，第二次默认幂等复用同一副本，不再重复建库
    const firstClone = await request(app)
      .post(`/api/banks/${subBankId}/clone`)
      .set('Authorization', `Bearer ${memberToken}`)
      .send({});
    expect(firstClone.status).toBe(201);
    expect(firstClone.body.reused).toBe(false);

    const secondClone = await request(app)
      .post(`/api/banks/${subBankId}/clone`)
      .set('Authorization', `Bearer ${memberToken}`)
      .send({});
    expect(secondClone.status).toBe(200);
    expect(secondClone.body.reused).toBe(true);
    expect(secondClone.body.id).toBe(firstClone.body.id);

    // 创建者克隆自己题库直接返回自身
    const selfClone = await request(app)
      .post(`/api/banks/${subBankId}/clone`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});
    expect(selfClone.status).toBe(200);
    expect(selfClone.body.reused).toBe(true);
    expect(selfClone.body.id).toBe(subBankId);

    // 取消订阅移出共享列表
    const unsubRes = await request(app)
      .delete(`/api/banks/${subBankId}/subscribe`)
      .set('Authorization', `Bearer ${memberToken}`);
    expect(unsubRes.status).toBe(200);
    const sharedAfter = await request(app)
      .get('/api/banks?scope=shared')
      .set('Authorization', `Bearer ${memberToken}`);
    expect(sharedAfter.body.banks.some((b: { id: string }) => b.id === subBankId)).toBe(false);
  });

  it('管理端针对任意题库可执行全局 AI 答案校验、一键采纳修正并记录审计日志', async () => {
    const bankRes = await request(app)
      .post('/api/banks')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ title: 'AI 全局校答案测试库', category: '编程', visibility: 'private' });
    expect(bankRes.status).toBe(201);
    const auditBankId = bankRes.body.id as string;

    const batchRes = await request(app)
      .post(`/api/banks/${auditBankId}/questions/batch`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        questions: [
          {
            type: 'single',
            stem: 'HTTP 默认端口是？',
            options: [
              { key: 'A', content: '80' },
              { key: 'B', content: '443' },
            ],
            answer: 'A',
          },
          {
            type: 'single',
            stem: 'HTTPS 默认端口是？',
            options: [
              { key: 'A', content: '80' },
              { key: 'B', content: '443' },
            ],
            answer: 'A', // 故意标错，正确应为 B
          },
          {
            type: 'boolean',
            stem: 'Java 中 String 是可变类。',
            options: [
              { key: 'A', content: '正确' },
              { key: 'B', content: '错误' },
            ],
            answer: 'A', // 故意标错，正确应为 B
          },
        ],
      });
    expect(batchRes.status).toBe(201);

    // 配置管理员 AI Key（通过 settings 或 env 兜底供 resolveEffectiveAIConfig 读取）
    const prevKey = process.env.DEEPSEEK_API_KEY;
    process.env.DEEPSEEK_API_KEY = 'sk-test-audit-key';

    // 非管理员禁止访问管理端 AI 校答案接口
    const memberForbidden = await request(app)
      .post(`/api/admin/banks/${auditBankId}/ai-audit-answers`)
      .set('Authorization', `Bearer ${memberToken}`)
      .send({ offset: 0, limit: 12 });
    expect(memberForbidden.status).toBe(403);

    setAiAnswerAuditBatchRunnerForTesting(async (_cfg, items) =>
      items.map((q) => {
        if (q.stem.includes('HTTPS 默认端口')) {
          return {
            id: q.id,
            verdict: 'incorrect',
            currentAnswer: q.answer,
            suggestedAnswer: 'B',
            confidence: 96,
            reason: 'HTTPS 默认使用 443 端口',
            suggestedExplanation: 'HTTPS 默认端口为 443，80 为 HTTP 端口。',
          };
        }
        if (q.stem.includes('String 是可变类')) {
          return {
            id: q.id,
            verdict: 'suspect',
            currentAnswer: q.answer,
            suggestedAnswer: 'B',
            confidence: 84,
            reason: 'Java 中 String 由 final char/byte[] 实现，属于不可变类',
            suggestedExplanation: 'String 在 Java 中是不可变类。',
          };
        }
        return {
          id: q.id,
          verdict: 'incorrect', // 故意给错 verdict，但 suggestedAnswer 与原答案 A 一致 -> 服务端应自动归为 correct
          currentAnswer: q.answer,
          suggestedAnswer: 'A',
          confidence: 99,
          reason: '等价答案测试',
          suggestedExplanation: '',
        };
      })
    );

    try {
      // 分页校验第 1 页 (limit=2)
      const page1 = await request(app)
        .post(`/api/admin/banks/${auditBankId}/ai-audit-answers`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ offset: 0, limit: 2, autoApplyHighConfidence: false });
      expect(page1.status).toBe(200);
      expect(page1.body.totalQuestions).toBe(3);
      expect(page1.body.processedCount).toBe(2);
      expect(page1.body.hasMore).toBe(true);
      expect(page1.body.summary.correctCount).toBe(1);
      expect(page1.body.summary.incorrectCount).toBe(1);
      expect(page1.body.summary.appliedCount).toBe(0);

      // 分页校验第 2 页 (offset=2, limit=2)
      const page2 = await request(app)
        .post(`/api/admin/banks/${auditBankId}/ai-audit-answers`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ offset: 2, limit: 2, autoApplyHighConfidence: false });
      expect(page2.status).toBe(200);
      expect(page2.body.processedCount).toBe(1);
      expect(page2.body.hasMore).toBe(false);
      expect(page2.body.summary.suspectCount).toBe(1);

      const httpsAuditItem = page1.body.items.find(
        (x: { verdict: string }) => x.verdict === 'incorrect'
      );
      expect(httpsAuditItem).toBeTruthy();

      // 批量采纳修正
      const applyRes = await request(app)
        .post(`/api/admin/banks/${auditBankId}/ai-audit-answers/apply`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          fixes: [
            {
              questionId: httpsAuditItem.questionId,
              answer: 'B',
              explanation: httpsAuditItem.suggestedExplanation,
            },
          ],
        });
      expect(applyRes.status).toBe(200);
      expect(applyRes.body.appliedCount).toBe(1);

      // 验证题库内对应题目答案已更新为 B
      const detailAfter = await request(app)
        .get(`/api/banks/${auditBankId}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(detailAfter.status).toBe(200);
      const updatedQ = detailAfter.body.questions.find(
        (q: { id: string }) => q.id === httpsAuditItem.questionId
      );
      expect(updatedQ.answer).toBe('B');
      expect(updatedQ.explanation).toContain('443');

      // 确认审计日志已记录
      const auditRes = await request(app)
        .get('/api/admin/audit-logs?limit=20')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(auditRes.status).toBe(200);
      const actions = auditRes.body.logs.map((l: { action: string }) => l.action);
      expect(actions).toContain('audit_bank_answers');
      expect(actions).toContain('apply_ai_answer_audit');

      // 题库详情页接口：非作者(member)无权校验他人题库，应返回 403
      const bankMemberForbidden = await request(app)
        .post(`/api/banks/${auditBankId}/ai-audit-answers`)
        .set('Authorization', `Bearer ${memberToken}`)
        .send({ offset: 0, limit: 12 });
      expect(bankMemberForbidden.status).toBe(403);

      // 普通用户对自己创建的题库可执行一键核验答案与采纳修正
      const ownBankRes = await request(app)
        .post('/api/banks')
        .set('Authorization', `Bearer ${memberToken}`)
        .send({ title: '个人自建待核验题库', category: 'Java', visibility: 'private' });
      expect(ownBankRes.status).toBe(201);
      const ownBankId = ownBankRes.body.id as string;

      await request(app)
        .post(`/api/banks/${ownBankId}/questions/batch`)
        .set('Authorization', `Bearer ${memberToken}`)
        .send({
          questions: [
            {
              type: 'boolean',
              stem: 'String 是可变类吗（个人题库）？',
              options: [
                { key: 'A', content: '正确' },
                { key: 'B', content: '错误' },
              ],
              answer: 'A',
              explanation: '',
            },
          ],
        });

      const ownAuditRes = await request(app)
        .post(`/api/banks/${ownBankId}/ai-audit-answers`)
        .set('Authorization', `Bearer ${memberToken}`)
        .send({ offset: 0, limit: 12, autoApplyHighConfidence: false });
      expect(ownAuditRes.status).toBe(200);
      expect(ownAuditRes.body.items).toHaveLength(1);
      expect(ownAuditRes.body.items[0].verdict).toBe('suspect');

      const ownApplyRes = await request(app)
        .post(`/api/banks/${ownBankId}/ai-audit-answers/apply`)
        .set('Authorization', `Bearer ${memberToken}`)
        .send({
          fixes: [
            {
              questionId: ownAuditRes.body.items[0].questionId,
              answer: 'B',
              explanation: 'String 是不可变类。',
            },
          ],
        });
      expect(ownApplyRes.status).toBe(200);
      expect(ownApplyRes.body.appliedCount).toBe(1);
    } finally {
      setAiAnswerAuditBatchRunnerForTesting(null);
      if (prevKey === undefined) delete process.env.DEEPSEEK_API_KEY;
      else process.env.DEEPSEEK_API_KEY = prevKey;
    }
  });

  it('AI 导题准确率加固：严禁英文选项误提取、选项正文反查字母、按章节分块与文末参考答案确定性纠偏、不误截断分章内嵌答案', async () => {
    // 1. normalizeCanonicalAnswer 不再把英文关键词误识别成 A-H 字母，并兼容带前缀判断题
    expect(normalizeCanonicalAnswer('single', 'boolean')).toBe('boolean');
    expect(normalizeCanonicalAnswer('single', 'Java')).toBe('Java');
    expect(normalizeCanonicalAnswer('multiple', 'boolean, class')).toBe('boolean, class');
    expect(normalizeCanonicalAnswer('single', '答案：C')).toBe('C');
    expect(normalizeCanonicalAnswer('single', 'B. 错误')).toBe('B');
    expect(normalizeCanonicalAnswer('boolean', 'A. 正确')).toBe('A');
    expect(normalizeCanonicalAnswer('boolean', 'B、错误')).toBe('B');

    // 2. normalizeAiDraftItems 支持选项正文反查选项字母
    const contentAnswerDrafts = normalizeAiDraftItems([
      {
        type: 'single',
        stem: 'HTTPS 默认端口是多少？',
        options: [
          { key: 'A', content: '80' },
          { key: 'B', content: '443' },
          { key: 'C', content: '22' },
        ],
        answer: '443',
      },
      {
        type: 'multiple',
        stem: '以下属于 Java 基本类型的有？',
        options: [
          { key: 'A', content: 'int' },
          { key: 'B', content: 'String' },
          { key: 'C', content: 'boolean' },
        ],
        answer: 'int, boolean',
      },
    ]);
    expect(contentAnswerDrafts[0].answer).toBe('B');
    expect(contentAnswerDrafts[0].errors).toHaveLength(0);
    expect(contentAnswerDrafts[1].answer).toBe('AC');
    expect(contentAnswerDrafts[1].errors).toHaveLength(0);

    // 3. 每章末尾附参考答案时，extractAnswerKeySection 不把后续章节的完整题目吞入答案区
    const perChapterPaper = [
      '习题1',
      '1. 第一章第一题',
      'A. 选项1',
      'B. 选项2',
      '2. 第一章第二题',
      'A. 选项1',
      'B. 选项2',
      '参考答案',
      '1. A 2. B',
      '习题2',
      '1. 第二章第一题',
      'A. 选项甲',
      'B. 选项乙',
      '2. 第二章第二题',
      'A. 选项丙',
      'B. 选项丁',
      '参考答案',
      '1. B 2. A',
    ].join('\n');
    const splitPerChap = extractAnswerKeySection(perChapterPaper);
    expect(splitPerChap.bodyText).toContain('习题1');
    expect(splitPerChap.bodyText).toContain('习题2');
    expect(splitPerChap.bodyText).toContain('第二章第二题');

    // 4. aiExtractQuestionsFromText：结合文末分层参考答案区对 LLM 错答进行确定性纠偏
    const docWithFinalKey = [
      '第一章',
      '单选题',
      '1. Java 源文件的扩展名是（ ）。',
      'A. .class',
      'B. .java',
      'C. .exe',
      '',
      '判断题',
      '1. 一个 Java 源文件中可以有多个 public 类。',
      '',
      '第二章',
      '单选题',
      '1. HTTP 默认端口是（ ）。',
      'A. 80',
      'B. 443',
      '',
      '参考答案',
      '第一章',
      '单选题',
      '1. B',
      '判断题',
      '1. ×',
      '第二章',
      '单选题',
      '1. A',
    ].join('\n');

    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: 'stop',
                message: {
                  role: 'assistant',
                  content: JSON.stringify({
                    schemaVersion: 'kaoshibao.qbank.v1',
                    questions: [
                      {
                        sourceNumber: 1,
                        type: 'single',
                        stem: 'Java 源文件的扩展名是（____）。',
                        options: [
                          { key: 'A', content: '.class' },
                          { key: 'B', content: '.java' },
                          { key: 'C', content: '.exe' },
                        ],
                        answer: 'A', // 故意模拟 LLM 答错成 A，应被参考答案 B 确定性纠偏
                        chapterTitle: '第一章',
                        aiInferredAnswer: true,
                      },
                      {
                        sourceNumber: 1,
                        type: 'boolean',
                        stem: '一个 Java 源文件中可以有多个 public 类。',
                        options: [
                          { key: 'A', content: '正确' },
                          { key: 'B', content: '错误' },
                        ],
                        answer: '', // 漏填答案，应被参考答案 × -> B 回填
                        chapterTitle: '第一章',
                        aiInferredAnswer: false,
                      },
                      {
                        sourceNumber: 1,
                        type: 'single',
                        stem: 'HTTP 默认端口是（____）。',
                        options: [
                          { key: 'A', content: '80' },
                          { key: 'B', content: '443' },
                        ],
                        answer: 'B', // 故意模拟跨章看错答案成 B，应被第二章参考答案 A 纠偏
                        chapterTitle: '第二章',
                        aiInferredAnswer: false,
                      },
                    ],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )) as typeof fetch;

      const extracted = await aiExtractQuestionsFromText(
        { baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-test-123', model: 'deepseek-chat', source: 'env' },
        docWithFinalKey
      );
      expect(extracted.detectedAnswerKey).toBe(true);
      expect(extracted.drafts).toHaveLength(3);
      expect(extracted.drafts[0].answer).toBe('B');
      expect(extracted.drafts[0].aiInferredAnswer).toBe(false);
      expect(extracted.drafts[1].answer).toBe('B');
      expect(extracted.drafts[2].answer).toBe('A');
      expect(extracted.summary.errorCount).toBe(0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('微信小程序 URL Link 生成：返回官方直达链接、命中内存缓存并在未配置密钥时安全返回 null', async () => {
    const prevId = process.env.WECHAT_APPID;
    const prevSecret = process.env.WECHAT_APPSECRET;
    const originalFetch = globalThis.fetch;
    clearWechatCachesForTest();

    try {
      delete process.env.WECHAT_APPID;
      delete process.env.WECHAT_APPSECRET;
      const unconfigured = await generateWechatUrlLink({
        path: 'pages/bank-share/bank-share',
        query: 'code=BK-ABC123',
      });
      expect(unconfigured).toBeNull();

      process.env.WECHAT_APPID = 'wx_test_appid_001';
      process.env.WECHAT_APPSECRET = 'wx_test_secret_001';
      let urlLinkCalls = 0;

      globalThis.fetch = (async (url: unknown) => {
        const u = String(url);
        if (u.includes('/cgi-bin/token')) {
          return new Response(JSON.stringify({ access_token: 'tok_mock_1', expires_in: 7200 }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (u.includes('/wxa/generate_urllink')) {
          urlLinkCalls += 1;
          return new Response(
            JSON.stringify({ errcode: 0, errmsg: 'ok', url_link: 'https://wxaurl.cn/prismqDemo1' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response('{}', { status: 404 });
      }) as typeof fetch;

      const link1 = await generateWechatUrlLink({
        path: '/pages/bank-share/bank-share',
        query: 'code=BK-ABC123',
      });
      expect(link1).toBe('https://wxaurl.cn/prismqDemo1');
      expect(urlLinkCalls).toBe(1);

      // 二次调用应命中内存缓存，不再请求微信接口
      const link2 = await generateWechatUrlLink({
        path: 'pages/bank-share/bank-share',
        query: 'code=BK-ABC123',
      });
      expect(link2).toBe('https://wxaurl.cn/prismqDemo1');
      expect(urlLinkCalls).toBe(1);
    } finally {
      clearWechatCachesForTest();
      globalThis.fetch = originalFetch;
      if (prevId === undefined) delete process.env.WECHAT_APPID;
      else process.env.WECHAT_APPID = prevId;
      if (prevSecret === undefined) delete process.env.WECHAT_APPSECRET;
      else process.env.WECHAT_APPSECRET = prevSecret;
    }
  });

  it('系统邮件发信配置（SMTP/Resend）、注册邮箱验证码及忘记密码重置全链路', async () => {
    const sentMails: Array<{ to: string; subject: string; text: string }> = [];
    setMailSenderForTesting(async (_cfg, payload) => {
      sentMails.push({ to: payload.to, subject: payload.subject, text: payload.text });
      return { messageId: `mock-${sentMails.length}` };
    });

    try {
      // 1. 管理员保存 Resend 配置，密钥对外脱敏返回
      const saveRes = await request(app)
        .put('/api/admin/mail-config')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          provider: 'resend',
          fromName: 'PrismQ Test',
          fromEmail: 'noreply@example.com',
          resendApiKey: 're_secret_test_123456',
        });
      expect(saveRes.status).toBe(200);
      expect(saveRes.body.config.enabled).toBe(true);
      expect(saveRes.body.config.hasResendApiKey).toBe(true);
      expect(saveRes.body.config.resendApiKeyMasked).not.toContain('re_secret_test_123456');

      // 2. 管理员发送测试邮件
      const testMailRes = await request(app)
        .post('/api/admin/mail-config/test')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ to: 'admin-verify@example.com' });
      expect(testMailRes.status).toBe(200);
      expect(testMailRes.body.ok).toBe(true);
      expect(sentMails.at(-1)?.to).toBe('admin-verify@example.com');

      // 3. 开启「注册时强制验证邮箱验证码」
      const policyRes = await request(app)
        .put('/api/admin/policy')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ requireEmailVerificationOnRegister: true });
      expect(policyRes.status).toBe(200);
      expect(policyRes.body.policy.requireEmailVerificationOnRegister).toBe(true);

      const statusRes = await request(app).get('/api/auth/bootstrap-status');
      expect(statusRes.status).toBe(200);
      expect(statusRes.body.emailEnabled).toBe(true);
      expect(statusRes.body.requireEmailVerificationOnRegister).toBe(true);

      // 4. 未填验证码直接注册被拒绝
      const noCodeReg = await request(app).post('/api/auth/register').send({
        username: 'emailuser01',
        email: 'emailuser01@example.com',
        password: 'Password123',
        nickname: '邮箱校验学员',
      });
      expect(noCodeReg.status).toBe(400);

      // 5. 发送注册验证码，验证 60s 冷却拦截
      const sendReg = await request(app).post('/api/auth/email-code/send').send({
        email: 'emailuser01@example.com',
        purpose: 'register',
      });
      expect(sendReg.status).toBe(200);
      const regMail = sentMails.at(-1)!;
      const regCode = regMail.text.match(/(\d{6})/)?.[1] || '';
      expect(regCode).toMatch(/^\d{6}$/);

      const sendCooldown = await request(app).post('/api/auth/email-code/send').send({
        email: 'emailuser01@example.com',
        purpose: 'register',
      });
      expect(sendCooldown.status).toBe(429);

      // 错误验证码拦截 -> 正确验证码注册成功
      const wrongCodeReg = await request(app).post('/api/auth/register').send({
        username: 'emailuser01',
        email: 'emailuser01@example.com',
        password: 'Password123',
        emailCode: '000000',
      });
      expect(wrongCodeReg.status).toBe(400);

      const okReg = await request(app).post('/api/auth/register').send({
        username: 'emailuser01',
        email: 'emailuser01@example.com',
        password: 'Password123',
        nickname: '邮箱校验学员',
        emailCode: regCode,
      });
      expect(okReg.status).toBe(201);
      expect(okReg.body.token).toBeTruthy();

      // 6. 忘记密码：未注册邮箱返回 404
      const unknownResetSend = await request(app).post('/api/auth/email-code/send').send({
        email: 'notfound999@example.com',
        purpose: 'reset_password',
      });
      expect(unknownResetSend.status).toBe(404);

      // 7. 忘记密码：发送重置验证码并重置新密码
      const sendReset = await request(app).post('/api/auth/email-code/send').send({
        email: 'emailuser01@example.com',
        purpose: 'reset_password',
      });
      expect(sendReset.status).toBe(200);
      const resetCode = sentMails.at(-1)?.text.match(/(\d{6})/)?.[1] || '';
      expect(resetCode).toMatch(/^\d{6}$/);

      const resetRes = await request(app).post('/api/auth/password/reset').send({
        email: 'emailuser01@example.com',
        code: resetCode,
        newPassword: 'NewPassword456',
      });
      expect(resetRes.status).toBe(200);
      expect(resetRes.body.ok).toBe(true);

      // 旧密码登录失败，新密码登录成功，且旧验证码不能复用
      const oldPwdLogin = await request(app).post('/api/auth/login').send({
        account: 'emailuser01@example.com',
        password: 'Password123',
      });
      expect(oldPwdLogin.status).toBe(401);

      const newPwdLogin = await request(app).post('/api/auth/login').send({
        account: 'emailuser01@example.com',
        password: 'NewPassword456',
      });
      expect(newPwdLogin.status).toBe(200);

      const reuseReset = await request(app).post('/api/auth/password/reset').send({
        email: 'emailuser01@example.com',
        code: resetCode,
        newPassword: 'AnotherPassword789',
      });
      expect(reuseReset.status).toBe(400);

      // 8. 关闭注册强制邮箱验证后，支持不填邮箱直接注册并隐藏占位邮箱，但内网免认证 SMTP 可正常配置启用
      await request(app)
        .put('/api/admin/policy')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ requireEmailVerificationOnRegister: false });

      const localSmtpRes = await request(app)
        .put('/api/admin/mail-config')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          provider: 'smtp',
          fromName: 'PrismQ Local Mail',
          fromEmail: 'noreply@example.com',
          smtpHost: 'kaoshibao-mail',
          smtpPort: 587,
          smtpSecure: false,
          smtpUser: '',
        });
      expect(localSmtpRes.status).toBe(200);
      expect(localSmtpRes.body.config.enabled).toBe(true);
      expect(localSmtpRes.body.config.smtpHost).toBe('kaoshibao-mail');

      const noEmailReg = await request(app).post('/api/auth/register').send({
        username: 'noemailuser01',
        email: '',
        password: 'Password123',
        nickname: '无邮箱同学',
      });
      expect(noEmailReg.status).toBe(201);
      expect(noEmailReg.body.user.email).toBe('');

      // 无真实邮箱账号不能通过占位邮箱重置密码
      const placeholderReset = await request(app).post('/api/auth/email-code/send').send({
        email: 'noemail_deadbeef@noemail.invalid',
        purpose: 'reset_password',
      });
      expect(placeholderReset.status).toBe(400);

      // 9. 无邮箱账号在线绑定安全邮箱（bind_email）与交卷后触发考试成绩通知（且支持关闭通知开关）
      const noEmailToken = noEmailReg.body.token as string;
      const sendBindRes = await request(app).post('/api/auth/email-code/send').send({
        email: 'boundmember01@example.com',
        purpose: 'bind_email',
      });
      expect(sendBindRes.status).toBe(200);
      const bindCode = sentMails.at(-1)?.text.match(/(\d{6})/)?.[1] || '';
      expect(bindCode).toMatch(/^\d{6}$/);

      const bindRes = await request(app)
        .put('/api/auth/email')
        .set('Authorization', `Bearer ${noEmailToken}`)
        .send({ email: 'boundmember01@example.com', emailCode: bindCode });
      expect(bindRes.status).toBe(200);
      expect(bindRes.body.user.email).toBe('boundmember01@example.com');
      // 非必要邮件通知默认关闭
      expect(bindRes.body.user.settings.emailNotificationsEnabled).toBe(false);

      // 创建公开题库并发布正式考试
      const notifyBankRes = await request(app)
        .post('/api/banks')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ title: '邮件通知测试题库', visibility: 'public' });
      expect(notifyBankRes.status).toBe(201);
      const notifyBankId = notifyBankRes.body.id as string;

      const addNotifyQ = await request(app)
        .post(`/api/banks/${notifyBankId}/questions`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          type: 'single',
          stem: '1 + 1 = ?',
          options: [
            { key: 'A', content: '2' },
            { key: 'B', content: '3' },
          ],
          answer: 'A',
        });
      expect(addNotifyQ.status).toBe(201);

      const notifyExamRes = await request(app)
        .post('/api/exams')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          bankId: notifyBankId,
          title: '邮件通知自动发送验证考场',
          examType: 'published',
          allowGuest: false,
          totalQuestions: 1,
          maxAttempts: 5,
        });
      expect(notifyExamRes.status).toBe(201);
      const notifyShareCode = notifyExamRes.body.shareCode as string;

      // 9a. 默认状态（全局与个人均关闭）交卷不应发送成绩邮件
      const sentBeforeDefault = sentMails.length;
      const defaultSubmitRes = await request(app)
        .post(`/api/exams/join/${notifyShareCode}/submit`)
        .set('Authorization', `Bearer ${noEmailToken}`)
        .send({
          participantName: '默认关闭测试考生',
          participantIdentifier: 'noemailuser01',
          answers: {},
          durationSeconds: 15,
          tabSwitchCount: 0,
        });
      expect(defaultSubmitRes.status).toBe(201);
      await new Promise((r) => setTimeout(r, 60));
      expect(sentMails.length).toBe(sentBeforeDefault);

      // 9b. 仅开启管理员全局策略但个人仍未勾选时，同样不发邮件
      const enableGlobalPolicy = await request(app)
        .put('/api/admin/policy')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ enableExamResultEmailNotifications: true });
      expect(enableGlobalPolicy.status).toBe(200);
      expect(enableGlobalPolicy.body.policy.enableExamResultEmailNotifications).toBe(true);

      const sentBeforeUserOff = sentMails.length;
      const userOffSubmitRes = await request(app)
        .post(`/api/exams/join/${notifyShareCode}/submit`)
        .set('Authorization', `Bearer ${noEmailToken}`)
        .send({
          participantName: '仅开全局测试考生',
          participantIdentifier: 'noemailuser01',
          answers: {},
          durationSeconds: 18,
          tabSwitchCount: 0,
        });
      expect(userOffSubmitRes.status).toBe(201);
      await new Promise((r) => setTimeout(r, 60));
      expect(sentMails.length).toBe(sentBeforeUserOff);

      // 9c. 管理员与用户均开启后，正式考试交卷成功发送成绩通知邮件
      const enableUserNotify = await request(app)
        .put('/api/auth/settings')
        .set('Authorization', `Bearer ${noEmailToken}`)
        .send({ emailNotificationsEnabled: true });
      expect(enableUserNotify.status).toBe(200);
      expect(enableUserNotify.body.user.settings.emailNotificationsEnabled).toBe(true);

      const sentBeforeSubmit = sentMails.length;
      const submitNotifyRes = await request(app)
        .post(`/api/exams/join/${notifyShareCode}/submit`)
        .set('Authorization', `Bearer ${noEmailToken}`)
        .send({
          participantName: '绑定邮箱考生',
          participantIdentifier: 'noemailuser01',
          answers: {},
          durationSeconds: 35,
          tabSwitchCount: 0,
        });
      expect(submitNotifyRes.status).toBe(201);

      await new Promise((r) => setTimeout(r, 80));
      expect(sentMails.length).toBe(sentBeforeSubmit + 1);
      const examMail = sentMails.at(-1)!;
      expect(examMail.to).toBe('boundmember01@example.com');
      expect(examMail.subject).toContain('考试成绩通知');
      expect(examMail.subject).toContain('邮件通知自动发送验证考场');
      expect(examMail.text).toContain('绑定邮箱考生');

      // 9d. 关闭个人通知开关后，再次交卷不再发送邮件
      const disableNotifyRes = await request(app)
        .put('/api/auth/settings')
        .set('Authorization', `Bearer ${noEmailToken}`)
        .send({ emailNotificationsEnabled: false });
      expect(disableNotifyRes.status).toBe(200);
      expect(disableNotifyRes.body.user.settings.emailNotificationsEnabled).toBe(false);

      const sentBeforeSecond = sentMails.length;
      const secondSubmitRes = await request(app)
        .post(`/api/exams/join/${notifyShareCode}/submit`)
        .set('Authorization', `Bearer ${noEmailToken}`)
        .send({
          participantName: '绑定邮箱考生',
          participantIdentifier: 'noemailuser01',
          answers: {},
          durationSeconds: 20,
          tabSwitchCount: 0,
        });
      expect(secondSubmitRes.status).toBe(201);
      await new Promise((r) => setTimeout(r, 60));
      expect(sentMails.length).toBe(sentBeforeSecond);
    } finally {
      setMailSenderForTesting(null);
      await request(app)
        .put('/api/admin/policy')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          requireEmailVerificationOnRegister: false,
          enableExamResultEmailNotifications: false,
        });
      await request(app)
        .put('/api/admin/mail-config')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ provider: 'disabled' });
    }
  });

  it('AI 校题异步后台任务：提交任务(202)、进度查看、手工编辑错题答案与解析、合并进题库以及取消任务', async () => {
    const prevKey = process.env.DEEPSEEK_API_KEY;
    process.env.DEEPSEEK_API_KEY = 'sk-test-bank-audit-async-key';

    const createBankRes = await request(app)
      .post('/api/banks')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({
        title: '异步 AI 校题测试题库',
        category: '计算机网络',
        visibility: 'private',
      });
    expect(createBankRes.status).toBe(201);
    const asyncBankId = createBankRes.body.id as string;

    const batchRes = await request(app)
      .post(`/api/banks/${asyncBankId}/questions/batch`)
      .set('Authorization', `Bearer ${memberToken}`)
      .send({
        questions: [
          {
            type: 'single',
            stem: 'HTTP 协议默认端口是？',
            options: [
              { key: 'A', content: '21' },
              { key: 'B', content: '80' },
              { key: 'C', content: '443' },
            ],
            answer: 'C', // 故意错误，AI 会建议 B，我们还要再手工改一次解析并验证
            explanation: '原错误解析',
          },
          {
            type: 'boolean',
            stem: 'TCP 是面向无连接的传输层协议。',
            options: [
              { key: 'A', content: '正确' },
              { key: 'B', content: '错误' },
            ],
            answer: 'A', // 故意错误，AI 标记 suspect 或 incorrect，手工改成 B 并合并
            explanation: '',
          },
        ],
      });
    expect(batchRes.status).toBe(201);

    const jobManager = getBankAuditJobManager(db);
    jobManager.setAuditorForTesting(async (_config, items) =>
      items.map((q) => {
        if (q.stem.includes('HTTP 协议默认端口')) {
          return {
            id: q.id,
            verdict: 'incorrect' as const,
            currentAnswer: q.answer,
            suggestedAnswer: 'B',
            confidence: 95,
            reason: 'HTTP 明文默认端口为 80，443 为 HTTPS',
            suggestedExplanation: 'HTTP 默认端口是 80。',
          };
        }
        return {
          id: q.id,
          verdict: 'suspect' as const,
          currentAnswer: q.answer,
          suggestedAnswer: 'A', // 假设 AI 给了误导建议 A，验证用户可手动改写为 B
          confidence: 65,
          reason: '需要用户核实是否指 UDP',
          suggestedExplanation: '待确认',
        };
      })
    );

    try {
      // 1. 非作者（另建另一个账号）无权提交任务 -> 先用未登录校验 401
      const unauthRes = await request(app)
        .post(`/api/banks/${asyncBankId}/ai-audit-jobs`)
        .send({});
      expect(unauthRes.status).toBe(401);

      // 2. 提交异步校题任务，立即返回 202（不阻塞请求避免 502）
      const submitRes = await request(app)
        .post(`/api/banks/${asyncBankId}/ai-audit-jobs`)
        .set('Authorization', `Bearer ${memberToken}`)
        .send({ autoApplyHighConfidence: false });
      expect(submitRes.status).toBe(202);
      expect(submitRes.body.reused).toBe(false);
      const jobId = submitRes.body.job.id as string;
      expect(['queued', 'running', 'completed']).toContain(submitRes.body.job.status);

      // 3. 等待后台队列完成并查询进度详情
      await jobManager.waitForIdle();
      const detailJobRes = await request(app)
        .get(`/api/banks/${asyncBankId}/ai-audit-jobs/${jobId}`)
        .set('Authorization', `Bearer ${memberToken}`);
      expect(detailJobRes.status).toBe(200);
      expect(detailJobRes.body.job.status).toBe('completed');
      expect(detailJobRes.body.job.progressPct).toBe(100);
      expect(detailJobRes.body.job.processedCount).toBe(2);
      expect(detailJobRes.body.job.incorrectCount).toBe(1);
      expect(detailJobRes.body.job.suspectCount).toBe(1);

      const listRes = await request(app)
        .get(`/api/banks/${asyncBankId}/ai-audit-jobs`)
        .set('Authorization', `Bearer ${memberToken}`);
      expect(listRes.status).toBe(200);
      expect(listRes.body.jobs.length).toBeGreaterThanOrEqual(1);

      const tcpItem = detailJobRes.body.job.items.find((x: { stem: string }) =>
        x.stem.includes('TCP')
      );
      expect(tcpItem).toBeTruthy();

      // 4. 用户手动修改存疑/错题的建议答案（把 AI 给的 A 改为 B）与解析，并暂存草稿
      const editDraftRes = await request(app)
        .put(`/api/banks/${asyncBankId}/ai-audit-jobs/${jobId}/items/${tcpItem.questionId}`)
        .set('Authorization', `Bearer ${memberToken}`)
        .send({
          suggestedAnswer: 'B',
          suggestedExplanation: 'TCP 是面向连接的可靠传输协议，UDP 才是无连接协议。',
        });
      expect(editDraftRes.status).toBe(200);
      const savedTcp = editDraftRes.body.job.items.find(
        (x: { questionId: string }) => x.questionId === tcpItem.questionId
      );
      expect(savedTcp.suggestedAnswer).toBe('B');
      expect(savedTcp.suggestedExplanation).toContain('面向连接');

      // 5. 合并修改后的错题答案与解析进当前题库
      const httpItem = detailJobRes.body.job.items.find((x: { stem: string }) =>
        x.stem.includes('HTTP')
      );
      const applyRes = await request(app)
        .post(`/api/banks/${asyncBankId}/ai-audit-jobs/${jobId}/apply`)
        .set('Authorization', `Bearer ${memberToken}`)
        .send({
          fixes: [
            {
              questionId: httpItem.questionId,
              answer: 'B',
              explanation: 'HTTP 80 / HTTPS 443',
            },
            {
              questionId: tcpItem.questionId,
              answer: 'B',
              explanation: 'TCP 是面向连接的可靠传输协议。',
            },
          ],
        });
      expect(applyRes.status).toBe(200);
      expect(applyRes.body.appliedCount).toBe(2);
      expect(applyRes.body.job.appliedCount).toBe(2);

      // 6. 验证题库内题目实际答案与解析已更新
      const bankDetailRes = await request(app)
        .get(`/api/banks/${asyncBankId}`)
        .set('Authorization', `Bearer ${memberToken}`);
      expect(bankDetailRes.status).toBe(200);
      const tcpQ = bankDetailRes.body.questions.find(
        (q: { id: string }) => q.id === tcpItem.questionId
      );
      const httpQ = bankDetailRes.body.questions.find(
        (q: { id: string }) => q.id === httpItem.questionId
      );
      expect(tcpQ.answer).toBe('B');
      expect(tcpQ.explanation).toContain('面向连接');
      expect(httpQ.answer).toBe('B');
      expect(httpQ.explanation).toContain('80');

      // 7. 验证慢速任务的取消接口与重复提交复用
      jobManager.setAuditorForTesting(async (_config, items) => {
        await new Promise((r) => setTimeout(r, 250));
        return items.map((q) => ({
          id: q.id,
          verdict: 'correct' as const,
          currentAnswer: q.answer,
          suggestedAnswer: q.answer,
          confidence: 99,
          reason: 'ok',
          suggestedExplanation: '',
        }));
      });

      const slowRes = await request(app)
        .post(`/api/banks/${asyncBankId}/ai-audit-jobs`)
        .set('Authorization', `Bearer ${memberToken}`)
        .send({});
      expect(slowRes.status).toBe(202);
      const slowJobId = slowRes.body.job.id as string;

      const reuseRes = await request(app)
        .post(`/api/banks/${asyncBankId}/ai-audit-jobs`)
        .set('Authorization', `Bearer ${memberToken}`)
        .send({});
      expect(reuseRes.status).toBe(202);
      expect(reuseRes.body.reused).toBe(true);
      expect(reuseRes.body.job.id).toBe(slowJobId);

      const cancelRes = await request(app)
        .post(`/api/banks/${asyncBankId}/ai-audit-jobs/${slowJobId}/cancel`)
        .set('Authorization', `Bearer ${memberToken}`)
        .send({});
      expect(cancelRes.status).toBe(200);
      expect(cancelRes.body.job.status).toBe('cancelled');
      await jobManager.waitForIdle();
    } finally {
      jobManager.setAuditorForTesting(null);
      if (prevKey === undefined) delete process.env.DEEPSEEK_API_KEY;
      else process.env.DEEPSEEK_API_KEY = prevKey;
    }
  });

  it('supports guest preview, expiry/max-uses/one-time links, editor role, and chapter-scoped sharing', async () => {
    const ownerUsername = `share_owner_${Date.now()}`;
    const ownerReg = await request(app)
      .post('/api/auth/register')
      .send({
        username: ownerUsername,
        email: `${ownerUsername}@example.com`,
        password: 'Password123',
        nickname: '分享作者',
      });
    expect(ownerReg.status).toBe(201);
    const ownerToken = ownerReg.body.token as string;

    const guest1Name = `share_g1_${Date.now()}`;
    const g1Reg = await request(app)
      .post('/api/auth/register')
      .send({
        username: guest1Name,
        email: `${guest1Name}@example.com`,
        password: 'Password123',
        nickname: '测试成员1',
      });
    expect(g1Reg.status).toBe(201);
    const guest1Token = g1Reg.body.token as string;

    const guest2Name = `share_g2_${Date.now()}`;
    const g2Reg = await request(app)
      .post('/api/auth/register')
      .send({
        username: guest2Name,
        email: `${guest2Name}@example.com`,
        password: 'Password123',
        nickname: '测试成员2',
      });
    expect(g2Reg.status).toBe(201);
    const guest2Token = g2Reg.body.token as string;
    const guest2Id = g2Reg.body.user.id as string;

    // 1. 创建私有题库并添加两个章节与对应题目
    const bankRes = await request(app)
      .post('/api/banks')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ title: '高数协作分章测试库', category: '数学', visibility: 'private' });
    expect(bankRes.status).toBe(201);
    const sBankId = bankRes.body.id as string;

    const ch1Res = await request(app)
      .post(`/api/banks/${sBankId}/chapters`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ title: '第一章 极限' });
    const ch2Res = await request(app)
      .post(`/api/banks/${sBankId}/chapters`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ title: '第二章 微分' });
    expect(ch1Res.status).toBe(201);
    expect(ch2Res.status).toBe(201);
    const ch1Id = ch1Res.body.id as string;
    const ch2Id = ch2Res.body.id as string;

    const q1Res = await request(app)
      .post(`/api/banks/${sBankId}/questions`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        chapterId: ch1Id,
        type: 'single',
        stem: 'CH1_Q1_LIMIT',
        options: [{ key: 'A', content: '0' }, { key: 'B', content: '1' }],
        answer: 'B',
      });
    const q2Res = await request(app)
      .post(`/api/banks/${sBankId}/questions`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        chapterId: ch2Id,
        type: 'single',
        stem: 'CH2_Q2_DERIVATIVE',
        options: [{ key: 'A', content: '2x' }, { key: 'B', content: 'x' }],
        answer: 'A',
      });
    expect(q1Res.status).toBe(201);
    expect(q2Res.status).toBe(201);
    const q2Id = q2Res.body.id as string;

    // 2. 开启主分享链接并测试已过期拦截
    const pastIso = new Date(Date.now() - 3600_000).toISOString();
    const expiredSetRes = await request(app)
      .put(`/api/banks/${sBankId}/share-settings`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ shareEnabled: true, shareExpiresAt: pastIso, shareMaxUses: 5 });
    expect(expiredSetRes.status).toBe(200);
    const mainCode = expiredSetRes.body.shareCode as string;
    expect(mainCode).toMatch(/^BK-/);

    // 未登录可直接预览并识别 isExpired 与 requiresAuth
    const guestExpiredPreview = await request(app).get(`/api/banks/share/${mainCode}`);
    expect(guestExpiredPreview.status).toBe(200);
    expect(guestExpiredPreview.body.bank.requiresAuth).toBe(true);
    expect(guestExpiredPreview.body.bank.isExpired).toBe(true);

    const joinExpiredRes = await request(app)
      .post('/api/banks/share/join')
      .set('Authorization', `Bearer ${guest1Token}`)
      .send({ shareCode: mainCode });
    expect(joinExpiredRes.status).toBe(410);

    // 3. 创建「一次性 + 限定第一章 + 只读」独立链接
    const oneTimeRes = await request(app)
      .post(`/api/banks/${sBankId}/share-links`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        label: '一次性第一章试学',
        role: 'viewer',
        maxUses: 1,
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        chapterIds: [ch1Id],
      });
    expect(oneTimeRes.status).toBe(201);
    const oneTimeCode = oneTimeRes.body.link.code as string;
    expect(oneTimeRes.body.link.chapterNames).toEqual(['第一章 极限']);

    // /api/share/:code 与未登录预览兼容独立邀请码
    const resolveLinkRes = await request(app).get(`/api/share/${oneTimeCode}`);
    expect(resolveLinkRes.status).toBe(200);
    expect(resolveLinkRes.body.kind).toBe('bank');
    expect(resolveLinkRes.body.isOneTime).toBe(true);

    const guestPreviewOk = await request(app).get(`/api/banks/share/${oneTimeCode}`);
    expect(guestPreviewOk.status).toBe(200);
    expect(guestPreviewOk.body.bank.requiresAuth).toBe(true);
    expect(guestPreviewOk.body.bank.isOneTime).toBe(true);
    expect(guestPreviewOk.body.bank.questionCount).toBe(1);
    expect(guestPreviewOk.body.bank.chapterNames).toEqual(['第一章 极限']);

    // guest1 使用一次性链接加入成功
    const g1Join = await request(app)
      .post('/api/banks/share/join')
      .set('Authorization', `Bearer ${guest1Token}`)
      .send({ shareCode: oneTimeCode });
    expect(g1Join.status).toBe(200);

    // guest2 再使用同一个一次性链接 -> 满员拦截 410 & 预览显示 isFull: true
    const g2PreviewFull = await request(app)
      .get(`/api/banks/share/${oneTimeCode}`)
      .set('Authorization', `Bearer ${guest2Token}`);
    expect(g2PreviewFull.status).toBe(200);
    expect(g2PreviewFull.body.bank.isFull).toBe(true);
    expect(g2PreviewFull.body.bank.remainingUses).toBe(0);

    const g2JoinFull = await request(app)
      .post('/api/banks/share/join')
      .set('Authorization', `Bearer ${guest2Token}`)
      .send({ shareCode: oneTimeCode });
    expect(g2JoinFull.status).toBe(410);

    // 4. 验证按章节隔离：guest1 在详情与刷题会话中均只能看到 CH1_Q1_LIMIT
    const g1DetailRes = await request(app)
      .get(`/api/banks/${sBankId}`)
      .set('Authorization', `Bearer ${guest1Token}`);
    expect(g1DetailRes.status).toBe(200);
    expect(g1DetailRes.body.bank.allowedChapterIds).toEqual([ch1Id]);
    expect(g1DetailRes.body.chapters).toHaveLength(1);
    expect(g1DetailRes.body.questions).toHaveLength(1);
    expect(g1DetailRes.body.questions[0].stem).toBe('CH1_Q1_LIMIT');

    const g1PracticeRes = await request(app)
      .get(`/api/practice/session?bankId=${sBankId}`)
      .set('Authorization', `Bearer ${guest1Token}`);
    expect(g1PracticeRes.status).toBe(200);
    expect(g1PracticeRes.body.questions).toHaveLength(1);
    expect(g1PracticeRes.body.questions[0].stem).toBe('CH1_Q1_LIMIT');

    // 5. 创建「协作编辑」链接，让 guest2 加入并验证协作者权限边界
    const editorLinkRes = await request(app)
      .post(`/api/banks/${sBankId}/share-links`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        label: '助教协作链接',
        role: 'editor',
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      });
    expect(editorLinkRes.status).toBe(201);
    const editorCode = editorLinkRes.body.link.code as string;

    const g2JoinEditor = await request(app)
      .post('/api/banks/share/join')
      .set('Authorization', `Bearer ${guest2Token}`)
      .send({ shareCode: editorCode });
    expect(g2JoinEditor.status).toBe(200);
    expect(g2JoinEditor.body.shareRole).toBe('editor');

    // 协作者可编辑题目，但不能删库或访问分享权限管理接口
    const g2Detail = await request(app)
      .get(`/api/banks/${sBankId}`)
      .set('Authorization', `Bearer ${guest2Token}`);
    expect(g2Detail.status).toBe(200);
    expect(g2Detail.body.bank.canEdit).toBe(true);
    expect(g2Detail.body.bank.canManageShare).toBe(false);

    const g2EditQ = await request(app)
      .put(`/api/banks/${sBankId}/questions/${q2Id}`)
      .set('Authorization', `Bearer ${guest2Token}`)
      .send({
        chapterId: ch2Id,
        type: 'single',
        stem: 'CH2_Q2_DERIVATIVE_EDITED',
        options: [{ key: 'A', content: '2x' }, { key: 'B', content: 'x' }],
        answer: 'A',
      });
    expect(g2EditQ.status).toBe(200);

    const g2TryDeleteBank = await request(app)
      .delete(`/api/banks/${sBankId}`)
      .set('Authorization', `Bearer ${guest2Token}`);
    expect(g2TryDeleteBank.status).toBe(403);

    const g2TryShares = await request(app)
      .get(`/api/banks/${sBankId}/shares`)
      .set('Authorization', `Bearer ${guest2Token}`);
    expect(g2TryShares.status).toBe(403);

    // 作者将 guest2 降级为 viewer -> 再改题返回 403
    const downgradeRes = await request(app)
      .put(`/api/banks/${sBankId}/shares/${guest2Id}`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ role: 'viewer' });
    expect(downgradeRes.status).toBe(200);

    const g2EditAfterDowngrade = await request(app)
      .put(`/api/banks/${sBankId}/questions/${q2Id}`)
      .set('Authorization', `Bearer ${guest2Token}`)
      .send({
        chapterId: ch2Id,
        type: 'single',
        stem: 'SHOULD_FAIL',
        options: [{ key: 'A', content: '2x' }],
        answer: 'A',
      });
    expect(g2EditAfterDowngrade.status).toBe(403);
  });

  it('pushes live-shortcut update notices for shared banks and supports bucketed deduplicated heartbeats', async () => {
    const ownerName = `live_owner_${Date.now()}`;
    const ownerRes = await request(app)
      .post('/api/auth/register')
      .send({
        username: ownerName,
        email: `${ownerName}@example.com`,
        password: 'Password123',
        nickname: '原库作者',
      });
    expect(ownerRes.status).toBe(201);
    const ownerToken = ownerRes.body.token as string;

    const memberName = `live_member_${Date.now()}`;
    const memberRes = await request(app)
      .post('/api/auth/register')
      .send({
        username: memberName,
        email: `${memberName}@example.com`,
        password: 'Password123',
        nickname: '订阅成员',
      });
    expect(memberRes.status).toBe(201);
    const memberToken = memberRes.body.token as string;

    // 1. 创建题库并开启分享，成员加入后初始化 last_seen_version，不应误报有更新
    const bRes = await request(app)
      .post('/api/banks')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ title: '动态同步题库', category: '计算机', visibility: 'private' });
    expect(bRes.status).toBe(201);
    const bankId = bRes.body.id as string;

    const shareRes = await request(app)
      .put(`/api/banks/${bankId}/share-settings`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ shareEnabled: true });
    expect(shareRes.status).toBe(200);
    const code = shareRes.body.shareCode as string;

    const joinRes = await request(app)
      .post('/api/banks/share/join')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({ shareCode: code });
    expect(joinRes.status).toBe(200);

    const initUpdates = await request(app)
      .get('/api/banks/shared-updates')
      .set('Authorization', `Bearer ${memberToken}`);
    expect(initUpdates.status).toBe(200);
    expect(initUpdates.body.count).toBe(0);

    // 2. 作者修改分享口令/上限不应触发题库内容更新通知
    await request(app)
      .put(`/api/banks/${bankId}/share-settings`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ shareMaxUses: 20 });
    const afterSettingsOnly = await request(app)
      .get('/api/banks/shared-updates')
      .set('Authorization', `Bearer ${memberToken}`);
    expect(afterSettingsOnly.body.count).toBe(0);

    // 3. 作者新增 1 道题，成员立刻在 /api/banks/shared-updates、/api/banks 与心跳中感知到更新
    const addQRes = await request(app)
      .post(`/api/banks/${bankId}/questions`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        type: 'boolean',
        stem: '快捷方式共享题库无需重复复制',
        answer: 'A',
      });
    expect(addQRes.status).toBe(201);

    const updatesRes = await request(app)
      .get('/api/banks/shared-updates')
      .set('Authorization', `Bearer ${memberToken}`);
    expect(updatesRes.status).toBe(200);
    expect(updatesRes.body.count).toBe(1);
    expect(updatesRes.body.updates[0].bankId).toBe(bankId);
    expect(updatesRes.body.updates[0].lastChangeSummary).toContain('新增了 1 道题目');

    const sharedListRes = await request(app)
      .get('/api/banks?scope=shared')
      .set('Authorization', `Bearer ${memberToken}`);
    expect(sharedListRes.status).toBe(200);
    expect(sharedListRes.body.banks[0].hasUpdate).toBe(true);
    expect(sharedListRes.body.banks[0].updateCount).toBe(1);

    // 4. 测试高精度多桶心跳 + clientEventId 幂等去重 + 顺带返回更新数量与今日时长
    const evtId = `evt-test-${Date.now()}`;
    const hbRes1 = await request(app)
      .post('/api/auth/heartbeat')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({
        deltaSeconds: 30,
        buckets: { general: 8, practice: 17, exam: 5 },
        clientEventId: evtId,
        path: '/practice/123',
      });
    expect(hbRes1.status).toBe(200);
    expect(hbRes1.body.addedSeconds).toBe(30);
    expect(hbRes1.body.deduplicated).toBe(false);
    expect(hbRes1.body.todayActiveSeconds).toBe(30);
    expect(hbRes1.body.todayPracticeSeconds).toBe(17);
    expect(hbRes1.body.todayExamSeconds).toBe(5);
    expect(hbRes1.body.sharedBankUpdateCount).toBe(1);

    // 同一个 clientEventId 重放 -> 幂等去重，不再重复加秒
    const hbDup = await request(app)
      .post('/api/auth/heartbeat')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({
        deltaSeconds: 30,
        buckets: { general: 8, practice: 17, exam: 5 },
        clientEventId: evtId,
        path: '/practice/123',
      });
    expect(hbDup.status).toBe(200);
    expect(hbDup.body.deduplicated).toBe(true);
    expect(hbDup.body.addedSeconds).toBe(0);
    expect(hbDup.body.todayActiveSeconds).toBe(30);

    // /api/auth/me 同步透出今日累计时长
    const meRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${memberToken}`);
    expect(meRes.status).toBe(200);
    expect(meRes.body.user.todayActiveSeconds).toBe(30);
    expect(meRes.body.user.todayPracticeSeconds).toBe(17);

    // 5. 成员进入题库确认已读后，hasUpdate 清除，心跳返回 sharedBankUpdateCount === 0
    const ackRes = await request(app)
      .post(`/api/banks/${bankId}/ack-update`)
      .set('Authorization', `Bearer ${memberToken}`)
      .send({});
    expect(ackRes.status).toBe(200);

    const hbAfterAck = await request(app)
      .post('/api/auth/heartbeat')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({
        buckets: { general: 5, practice: 0, exam: 0 },
        clientEventId: `evt-after-${Date.now()}`,
        path: '/banks',
      });
    expect(hbAfterAck.status).toBe(200);
    expect(hbAfterAck.body.sharedBankUpdateCount).toBe(0);
    expect(hbAfterAck.body.todayActiveSeconds).toBe(35);
  });

  it('全服考试、一键配置开考（最多按一下）与全服排行榜全链路正常', async () => {
    // 1. 管理员先新建一个公开题库，保证全服公共题池可用
    const pubBankRes = await request(app)
      .post('/api/banks')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        title: '全服测试公开题库',
        description: '用于验证全服考试与一键开考',
        visibility: 'public',
      });
    expect(pubBankRes.status).toBe(201);
    const pubId = pubBankRes.body.id as string;

    const batchRes = await request(app)
      .post(`/api/banks/${pubId}/questions/batch`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        questions: [
          {
            type: 'single',
            stem: 'HTTP 200 表示什么状态？',
            options: [
              { label: 'A', text: '请求成功' },
              { label: 'B', text: '未找到资源' },
            ],
            answer: 'A',
            difficulty: 1,
          },
          {
            type: 'boolean',
            stem: 'HTTPS 默认端口是 443。',
            options: [
              { label: 'A', text: '正确' },
              { label: 'B', text: '错误' },
            ],
            answer: 'A',
            difficulty: 2,
          },
          {
            type: 'single',
            stem: '以下哪个命令用于查看 Git 状态？',
            options: [
              { label: 'A', text: 'git status' },
              { label: 'B', text: 'git push' },
            ],
            answer: 'A',
            difficulty: 3,
          },
        ],
      });
    expect(batchRes.status).toBe(201);

    // 2. 获取一键开考预设
    const presetsRes = await request(app)
      .get('/api/exams/presets')
      .set('Authorization', `Bearer ${memberToken}`);
    expect(presetsRes.status).toBe(200);
    expect(Array.isArray(presetsRes.body.presets)).toBe(true);
    expect(presetsRes.body.presets.length).toBeGreaterThanOrEqual(4);

    // 3. 普通成员仅传空对象（最多按一下）一键发布全服考试
    const quickGlobalRes = await request(app)
      .post('/api/exams/quick-create')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({});
    expect(quickGlobalRes.status).toBe(201);
    expect(quickGlobalRes.body.examType).toBe('global');
    expect(quickGlobalRes.body.isGlobal).toBe(true);
    expect(quickGlobalRes.body.presetKey).toBe('global_standard');
    expect(quickGlobalRes.body.shareCode).toMatch(/^EX-/);
    expect(quickGlobalRes.body.questionCount).toBeGreaterThanOrEqual(3);

    const globalExamId = quickGlobalRes.body.id as string;
    const globalShareCode = quickGlobalRes.body.shareCode as string;

    // 4. 全站其他用户（admin）也能在考试大厅列表中看到该全服考试
    const listForAdmin = await request(app)
      .get('/api/exams')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(listForAdmin.status).toBe(200);
    const foundGlobal = (listForAdmin.body.exams as Array<Record<string, unknown>>).find(
      (e) => e.id === globalExamId
    );
    expect(foundGlobal).toBeDefined();
    expect(foundGlobal?.isGlobal).toBe(true);

    // 5. 也支持一键开考个人模拟考（mock_quick）
    const quickMockRes = await request(app)
      .post('/api/exams/quick-create')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({ preset: 'mock_quick' });
    expect(quickMockRes.status).toBe(201);
    expect(quickMockRes.body.examType).toBe('mock');
    expect(quickMockRes.body.isGlobal).toBe(false);

    // 6. 多名考生参试交卷，验证全服排行榜去重与排名顺序
    const joinRes = await request(app)
      .get(`/api/exams/join/${globalShareCode}`)
      .set('Authorization', `Bearer ${memberToken}`);
    expect(joinRes.status).toBe(200);
    const qs = joinRes.body.questions as Array<{ questionId: string; type: string; stem: string }>;
    const allCorrectAnswers: Record<string, string> = {};
    for (const q of qs) {
      if (q.stem.includes('HTTP 200') || q.stem.includes('443') || q.stem.includes('Git')) {
        allCorrectAnswers[q.questionId] = 'A';
      } else {
        allCorrectAnswers[q.questionId] = 'B';
      }
    }

    const subMember1 = await request(app)
      .post(`/api/exams/join/${globalShareCode}/submit`)
      .set('Authorization', `Bearer ${memberToken}`)
      .send({
        participantName: '小张',
        answers: allCorrectAnswers,
        durationSeconds: 45,
      });
    expect(subMember1.status).toBe(201);

    const subAdmin = await request(app)
      .post(`/api/exams/join/${globalShareCode}/submit`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        participantName: '总管理员',
        answers: {},
        durationSeconds: 20,
      });
    expect(subAdmin.status).toBe(201);

    const lbRes = await request(app)
      .get(`/api/exams/${globalExamId}/leaderboard`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(lbRes.status).toBe(200);
    expect(lbRes.body.isGlobal).toBe(true);
    expect(lbRes.body.totalParticipants).toBe(2);
    expect(lbRes.body.entries[0].participantName).toBe('小张');
    expect(lbRes.body.entries[0].rank).toBe(1);
    expect(lbRes.body.entries[1].rank).toBe(2);
    expect(lbRes.body.myRank).toBe(2);
  });

  it('Android 资源包热更新（免重装防风控）：在线打包 ZIP、版本检测与 SHA-256 下载校验正常', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prismq-respack-'));
    const prevCacheDir = process.env.APP_UPDATE_CACHE_DIR;
    process.env.APP_UPDATE_CACHE_DIR = tmpDir;

    try {
      // 1. 普通成员禁止打包/推送资源包
      const forbiddenRes = await request(app)
        .post('/api/app-update/admin/resource-pack/publish-config')
        .set('Authorization', `Bearer ${memberToken}`)
        .send({ releaseNotes: 'unauthorized' });
      expect(forbiddenRes.status).toBe(403);

      // 2. 管理员在线编辑公告 + 考试预设并打包生成标准 .zip 资源包
      const pubRes = await request(app)
        .post('/api/app-update/admin/resource-pack/publish-config')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          versionName: '1.0.1',
          releaseNotes: '推送全服统考公告与 15 分钟冲刺预设',
          minAppVersionCode: 24,
          silentUpdate: true,
          config: {
            noticeBanner: {
              id: 'notice_dec_01',
              enabled: true,
              title: '全服统考已开启',
              message: '点击「全服标准场」立即开考！',
              tone: 'brand',
              dismissible: true,
            },
          },
        });
      expect(pubRes.status).toBe(201);
      expect(pubRes.body.ok).toBe(true);
      const pack = pubRes.body.latest;
      expect(pack.versionCode).toBeGreaterThanOrEqual(1);
      expect(pack.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(pack.downloadUrl).toBe('/api/app-update/resource-pack/download');

      // 3. 新版 APK (versionCode=24) 且资源包较旧时，应返回 hasUpdate=true
      const checkNewer = await request(app).get(
        '/api/app-update/resource-pack/latest?currentPackVersion=0&appVersionCode=24'
      );
      expect(checkNewer.status).toBe(200);
      expect(checkNewer.body.hasUpdate).toBe(true);
      expect(checkNewer.body.latest.versionCode).toBe(pack.versionCode);

      // 4. 老版 APK (< minAppVersionCode) 应自动跳过，不提示不兼容性热更
      const checkOldApp = await request(app).get(
        '/api/app-update/resource-pack/latest?currentPackVersion=0&appVersionCode=23'
      );
      expect(checkOldApp.status).toBe(200);
      expect(checkOldApp.body.hasUpdate).toBe(false);

      // 5. 下载 .zip 并校验 PKZIP 魔数（PK\x03\x04）及 SHA-256 摘要
      const dlRes = await request(app)
        .get('/api/app-update/resource-pack/download')
        .buffer(true)
        .parse((res, callback) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => callback(null, Buffer.concat(chunks)));
        });
      expect(dlRes.status).toBe(200);
      expect(dlRes.headers['content-type']).toContain('application/zip');
      const zipBuf = dlRes.body as Buffer;
      expect(zipBuf.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))).toBe(true);
      const actualSha = crypto.createHash('sha256').update(zipBuf).digest('hex');
      expect(actualSha).toBe(pack.sha256);

      // 6. 管理员打包后，/api/exams/presets 同步返回最新预设（回退仍保持可用）
      const presetsAfter = await request(app)
        .get('/api/exams/presets')
        .set('Authorization', `Bearer ${memberToken}`);
      expect(presetsAfter.status).toBe(200);
      expect(presetsAfter.body.presets.length).toBeGreaterThanOrEqual(4);
    } finally {
      if (prevCacheDir === undefined) delete process.env.APP_UPDATE_CACHE_DIR;
      else process.env.APP_UPDATE_CACHE_DIR = prevCacheDir;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('APK 真实 versionCode 提取与同版本占位推算值防误判更新提示', () => {
    const fakeRelease = {
      versionName: '2.5.7',
      versionCode: 20507,
      tagName: 'v2.5.7',
      releaseNotes: 'test',
      publishedAt: new Date().toISOString(),
      fileName: 'prismq-v2.5.7.apk',
      fileSize: 1000,
      sha256: 'abc',
      downloadUrl: '/api/app-update/download',
      forceUpdate: false,
      syncedAt: new Date().toISOString(),
    };
    // 同版本 2.5.7 客户端真实 versionCode=24，不应被 20507 误判有更新
    expect(isReleaseNewer(fakeRelease, '2.5.7', 24)).toBe(false);
    // 较旧版本 2.5.6 仍应触发更新
    expect(isReleaseNewer(fakeRelease, '2.5.6', 23)).toBe(true);

    const apkPath = path.resolve(process.cwd(), 'releases/prismq-v2.5.7.apk');
    if (fs.existsSync(apkPath)) {
      const realCode = extractApkVersionCode(fs.readFileSync(apkPath));
      expect(realCode).toBe(24);
    }
  });

  it('Android 整包前端离线资源包（Web Bundle）一键打包、版本校验与下载一致', async () => {
    const tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), 'prismq-webres-cache-'));
    const tmpDist = fs.mkdtempSync(path.join(os.tmpdir(), 'prismq-webres-dist-'));
    const prevCacheDir = process.env.APP_UPDATE_CACHE_DIR;
    process.env.APP_UPDATE_CACHE_DIR = tmpCache;

    try {
      fs.mkdirSync(path.join(tmpDist, 'assets'), { recursive: true });
      fs.writeFileSync(path.join(tmpDist, 'index.html'), '<!doctype html><html><body>PrismQ Hybrid</body></html>');
      fs.writeFileSync(path.join(tmpDist, 'assets', 'app.js'), 'console.log("hybrid");');

      const pubRes = await publishWebBundleResourcePack(db, {
        clientDistDir: tmpDist,
        versionName: '2.6.1',
        releaseNotes: '测试整包前端离线热更新',
        minAppVersionCode: 26,
        silentUpdate: true,
      });

      expect(pubRes.ok).toBe(true);
      expect(pubRes.latest.hasWebBundle).toBe(true);
      expect(pubRes.latest.webFileCount).toBe(2);
      expect(pubRes.latest.sha256).toMatch(/^[a-f0-9]{64}$/);

      const checkV26 = await request(app).get(
        `/api/app-update/resource-pack/latest?currentPackVersion=${pubRes.latest.versionCode - 1}&appVersionCode=26`
      );
      expect(checkV26.status).toBe(200);
      expect(checkV26.body.hasUpdate).toBe(true);
      expect(checkV26.body.latest.hasWebBundle).toBe(true);

      const dlRes = await request(app)
        .get('/api/app-update/resource-pack/download')
        .buffer(true)
        .parse((res, cb) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => cb(null, Buffer.concat(chunks)));
        });
      expect(dlRes.status).toBe(200);
      const zipBuf = dlRes.body as Buffer;
      expect(zipBuf.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))).toBe(true);
      expect(crypto.createHash('sha256').update(zipBuf).digest('hex')).toBe(pubRes.latest.sha256);
    } finally {
      if (prevCacheDir === undefined) delete process.env.APP_UPDATE_CACHE_DIR;
      else process.env.APP_UPDATE_CACHE_DIR = prevCacheDir;
      fs.rmSync(tmpCache, { recursive: true, force: true });
      fs.rmSync(tmpDist, { recursive: true, force: true });
    }
  });

  it('默认刷题自动按题型分类排序（单选→多选→判断→填空→简答），乱序时保持同题型分组内洗牌，传 groupByType=false 恢复原录入顺序', async () => {
    const typeBankRes = await request(app)
      .post('/api/banks')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ title: '默认题型分组测试库', category: '综合', visibility: 'private' });
    expect(typeBankRes.status).toBe(201);
    const typeBankId = typeBankRes.body.id as string;

    // 刻意按交错顺序插入不同题型
    const batchRes = await request(app)
      .post(`/api/banks/${typeBankId}/questions/batch`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        questions: [
          {
            type: 'multiple',
            stem: '交错多选题1',
            options: [{ key: 'A', content: 'A' }, { key: 'B', content: 'B' }],
            answer: 'AB',
          },
          {
            type: 'boolean',
            stem: '交错判断题1',
            options: [{ key: 'A', content: '对' }, { key: 'B', content: '错' }],
            answer: 'A',
          },
          {
            type: 'single',
            stem: '交错单选题1',
            options: [{ key: 'A', content: 'A' }, { key: 'B', content: 'B' }],
            answer: 'A',
          },
          {
            type: 'short',
            stem: '交错简答题1',
            options: [],
            answer: '简答参考',
          },
          {
            type: 'fill',
            stem: '交错填空题1',
            options: [],
            answer: '填空参考',
          },
          {
            type: 'single',
            stem: '交错单选题2',
            options: [{ key: 'A', content: 'A' }, { key: 'B', content: 'B' }],
            answer: 'B',
          },
        ],
      });
    expect(batchRes.status).toBe(201);

    // 1. 默认 GET /api/practice/session 按 single -> multiple -> boolean -> fill -> short 归类
    const defaultSession = await request(app)
      .get(`/api/practice/session?bankId=${typeBankId}&mode=sequential`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(defaultSession.status).toBe(200);
    expect(defaultSession.body.groupByType).toBe(true);
    expect(defaultSession.body.questions.map((q: { type: string }) => q.type)).toEqual([
      'single',
      'single',
      'multiple',
      'boolean',
      'fill',
      'short',
    ]);

    // 2. 开启随机乱序时默认仍在各题型分组内部洗牌，不跨题型混串
    const shuffledSession = await request(app)
      .get(`/api/practice/session?bankId=${typeBankId}&mode=random`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(shuffledSession.status).toBe(200);
    expect(shuffledSession.body.questions.map((q: { type: string }) => q.type)).toEqual([
      'single',
      'single',
      'multiple',
      'boolean',
      'fill',
      'short',
    ]);

    // 3. 显式传入 groupByType=false 时恢复原题库录入顺序
    const rawOrderSession = await request(app)
      .get(`/api/practice/session?bankId=${typeBankId}&mode=sequential&groupByType=false`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(rawOrderSession.status).toBe(200);
    expect(rawOrderSession.body.groupByType).toBe(false);
    expect(rawOrderSession.body.questions.map((q: { type: string }) => q.type)).toEqual([
      'multiple',
      'boolean',
      'single',
      'short',
      'fill',
      'single',
    ]);
  });

  it('管理员精细化监控 AI 任务：捕获真实 Token 与速度遥测、逐题更改 Diff、分类筛选、强制终止与权限校验', async () => {
    const collector = new AiTelemetryCollector({ currentPhase: 'extracting' });
    collector.setConfigMeta({
      model: 'deepseek-chat',
      source: 'system',
      baseUrl: 'https://api.deepseek.com/v1',
    });

    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = vi.fn(async () => {
        await new Promise((r) => setTimeout(r, 40));
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: { content: '这是一段包含完整 JSON 结构的模拟响应文本' },
                finish_reason: 'stop',
              },
            ],
            usage: {
              prompt_tokens: 180,
              completion_tokens: 90,
              total_tokens: 270,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as typeof fetch;

      await runWithAiTelemetry(collector, () =>
        callDeepSeekChat(
          { baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-test-telemetry', model: 'deepseek-chat' },
          [{ role: 'user', content: '测试题目提取' }]
        )
      );
    } finally {
      globalThis.fetch = originalFetch;
    }

    const snap = collector.snapshot();
    expect(snap.promptTokens).toBe(180);
    expect(snap.completionTokens).toBe(90);
    expect(snap.totalTokens).toBe(270);
    expect(snap.estimated).toBe(false);
    expect(snap.callCount).toBe(1);
    expect(snap.currentTokensPerSec).toBeGreaterThan(0);
    expect(snap.avgTokensPerSec).toBeGreaterThan(0);
    expect(snap.events).toHaveLength(1);
    expect(snap.events[0].tokensPerSec).toBeGreaterThan(0);

    // 创建一个题库并运行一次带 telemetry 的校题任务 + 一个可取消的导题任务
    const auditBankRes = await request(app)
      .post('/api/banks')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ title: 'AI 精细监控校题测试库', category: '计算机', visibility: 'private' });
    expect(auditBankRes.status).toBe(201);
    const auditBankId = auditBankRes.body.id as string;

    const addQRes = await request(app)
      .post(`/api/banks/${auditBankId}/questions`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        type: 'single',
        stem: 'HTTP 默认端口是？',
        options: [
          { key: 'A', content: '80' },
          { key: 'B', content: '443' },
        ],
        answer: 'B',
        explanation: '旧错误解析',
      });
    expect(addQRes.status).toBe(201);
    const qId = addQRes.body.id as string;

    const auditManager = getBankAuditJobManager(db);
    auditManager.setAuditorForTesting(async (config, items) => {
      // 在测试替身内部通过一次 fetch 验证 AsyncLocalStorage 遥测透传
      const orig = globalThis.fetch;
      globalThis.fetch = vi.fn(async () => {
        await new Promise((r) => setTimeout(r, 30));
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 120, completion_tokens: 60, total_tokens: 180 },
          }),
          { status: 200 }
        );
      }) as typeof fetch;
      try {
        await callDeepSeekChat(config, [{ role: 'user', content: 'audit' }]);
      } finally {
        globalThis.fetch = orig;
      }
      return items.map((it) => ({
        id: it.id,
        verdict: 'incorrect' as const,
        currentAnswer: it.answer,
        suggestedAnswer: 'A',
        confidence: 96,
        reason: 'HTTP 明文默认端口为 80',
        suggestedExplanation: 'HTTP 默认端口为 80，HTTPS 为 443。',
      }));
    });

    await request(app)
      .put('/api/settings/ai')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: 'sk-admin-monitor-test',
        model: 'deepseek-chat',
      });

    const createAuditJobRes = await request(app)
      .post(`/api/banks/${auditBankId}/ai-audit-jobs`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ autoApplyHighConfidence: true });
    expect(createAuditJobRes.status).toBe(202);
    const auditJobId = createAuditJobRes.body.job.id as string;
    await auditManager.waitForIdle();
    auditManager.setAuditorForTesting(null);

    // 1. 管理员列表聚合接口同时返回校题任务、汇总指标、Token 与速度
    const listRes = await request(app)
      .get('/api/admin/ai-jobs?category=audit')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.summary).toBeTruthy();
    expect(listRes.body.summary.totalTokens).toBeGreaterThanOrEqual(180);
    const matchedAudit = (listRes.body.jobs as Array<Record<string, unknown>>).find(
      (j) => j.id === auditJobId
    ) as {
      category: string;
      appliedCount: number;
      telemetry: { totalTokens: number; currentTokensPerSec: number; events: unknown[] };
    };
    expect(matchedAudit).toBeTruthy();
    expect(matchedAudit.category).toBe('audit');
    expect(matchedAudit.appliedCount).toBe(1);
    expect(matchedAudit.telemetry.totalTokens).toBe(180);
    expect(matchedAudit.telemetry.currentTokensPerSec).toBeGreaterThan(0);

    // 2. 管理员精细详情接口应展示已做出的更改 Diff（原答案 B -> 新答案 A）与调用时间线
    const detailRes = await request(app)
      .get(`/api/admin/ai-jobs/audit/${auditJobId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.job.auditItems).toHaveLength(1);
    expect(detailRes.body.job.auditItems[0].applied).toBe(true);
    expect(detailRes.body.job.auditItems[0].originalAnswer).toBe('B');
    expect(detailRes.body.job.auditItems[0].suggestedAnswer).toBe('A');
    expect(detailRes.body.job.telemetry.events).toHaveLength(1);
    expect(qId).toBeTruthy();

    // 3. 验证管理员可直接终止运行中的导题任务
    const aiManager = getAiJobManager(db);
    let releaseSlowExtract!: () => void;
    const slowPromise = new Promise<void>((r) => {
      releaseSlowExtract = r;
    });
    aiManager.setExtractorForTesting(async (_cfg, _text, opts) => {
      await Promise.race([
        slowPromise,
        new Promise<void>((_resolve, reject) => {
          opts?.signal?.addEventListener('abort', () => {
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          });
        }),
      ]);
      return {
        drafts: [],
        summary: { total: 0, validCount: 0, errorCount: 0, warningCount: 0, duplicateCount: 0 },
        canonicalText: '',
        chunksProcessed: 0,
        detectedAnswerKey: false,
      };
    });

    const slowJobRes = await request(app)
      .post('/api/ai/jobs')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ rawText: '1. 待终止的慢任务\nA. 1\nB. 2\n答案：A', options: {} });
    expect(slowJobRes.status).toBe(202);
    const slowJobId = slowJobRes.body.job.id as string;

    const cancelRes = await request(app)
      .post(`/api/admin/ai-jobs/extract/${slowJobId}/cancel`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.status).toBe('cancelled');
    releaseSlowExtract();
    await aiManager.waitForIdle();
    aiManager.setExtractorForTesting(null);

    // 4. 非管理员访问精细监控与终止接口应严格返回 403
    const forbiddenDetailRes = await request(app)
      .get(`/api/admin/ai-jobs/audit/${auditJobId}`)
      .set('Authorization', `Bearer ${memberToken}`);
    expect(forbiddenDetailRes.status).toBe(403);
    const forbiddenCancelRes = await request(app)
      .post(`/api/admin/ai-jobs/audit/${auditJobId}/cancel`)
      .set('Authorization', `Bearer ${memberToken}`);
    expect(forbiddenCancelRes.status).toBe(403);

    // 5. 清理已结束的任务记录
    const delAuditRes = await request(app)
      .delete(`/api/admin/ai-jobs/audit/${auditJobId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(delAuditRes.status).toBe(200);
  });

  it('AI 一键补全解析答案流式过程（/api/ai/repair-stream）与全站 AI API 调用日志/Token 监控正常', async () => {
    // 配置系统全局 AI Key 供普通用户调用测试
    await request(app)
      .put('/api/settings/system-ai')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: 'sk-system-call-log-test',
        model: 'deepseek-chat',
      });

    const originalFetch = globalThis.fetch;
    try {
      // 1. 普通用户调用 AI 一键解析（/api/ai/explain）
      globalThis.fetch = vi.fn(async () => {
        await new Promise((r) => setTimeout(r, 25));
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    keyPoint: 'TCP 三次握手',
                    analysis: 'SYN -> SYN+ACK -> ACK 完成双向序列号确认。',
                    mnemonic: '一问一答再确认',
                  }),
                },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 150, completion_tokens: 80, total_tokens: 230 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as typeof fetch;

      const explainRes = await request(app)
        .post('/api/ai/explain')
        .set('Authorization', `Bearer ${memberToken}`)
        .send({
          type: 'single',
          stem: 'TCP 建立连接需要几次握手？',
          options: [
            { key: 'A', content: '2次' },
            { key: 'B', content: '3次' },
          ],
          answer: 'B',
          userAnswer: 'A',
        });
      expect(explainRes.status).toBe(200);
      expect(explainRes.body.totalTokens).toBe(230);
      expect(explainRes.body.latencyMs).toBeGreaterThan(0);

      // 2. 流式一键补全解析与答案（POST /api/ai/repair-stream）
      globalThis.fetch = vi.fn(async () => {
        await new Promise((r) => setTimeout(r, 25));
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    repaired: [
                      {
                        index: 0,
                        type: 'single',
                        stem: 'HTTP 默认端口是？',
                        options: [
                          { key: 'A', content: '80' },
                          { key: 'B', content: '443' },
                        ],
                        answer: 'A',
                        explanation: 'HTTP 默认端口为 80，HTTPS 为 443。',
                        aiInferredAnswer: true,
                      },
                    ],
                  }),
                },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 210, completion_tokens: 110, total_tokens: 320 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as typeof fetch;

      const repairStreamRes = await request(app)
        .post('/api/ai/repair-stream')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          fillMissingExplanation: true,
          drafts: [
            {
              tempId: 'draft-repair-1',
              type: 'single',
              stem: 'HTTP 默认端口是？',
              options: [
                { key: 'A', content: '80' },
                { key: 'B', content: '443' },
              ],
              answer: '',
              explanation: '',
              chapterTitle: '网络基础',
              difficulty: 2,
              tags: [],
              errors: ['缺少标准答案'],
              warnings: ['建议补充解析'],
            },
          ],
        });
      expect(repairStreamRes.status).toBe(200);
      expect(repairStreamRes.text).toContain('event: progress');
      expect(repairStreamRes.text).toContain('event: done');
      expect(repairStreamRes.text).toContain('HTTP 默认端口为 80');
      expect(repairStreamRes.text).toContain('"repairedCount":1');
      expect(repairStreamRes.text).toContain('"answerFilled":true');
      expect(repairStreamRes.text).toContain('"explanationFilled":true');
    } finally {
      globalThis.fetch = originalFetch;
    }

    // 3. 普通用户无权访问全站 AI API 调用日志（403）
    const forbiddenLogsRes = await request(app)
      .get('/api/admin/ai-call-logs')
      .set('Authorization', `Bearer ${memberToken}`);
    expect(forbiddenLogsRes.status).toBe(403);

    // 4. 管理员可查看到所有 AI API 调用记录（含 AI 一键解析与 Token/速度明细）
    const allLogsRes = await request(app)
      .get('/api/admin/ai-call-logs?days=30')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(allLogsRes.status).toBe(200);
    expect(allLogsRes.body.summary.totalCalls).toBeGreaterThanOrEqual(2);
    expect(allLogsRes.body.summary.totalTokens).toBeGreaterThanOrEqual(550);
    expect(allLogsRes.body.summary.byFeature.length).toBeGreaterThanOrEqual(2);
    expect(allLogsRes.body.summary.byUser.length).toBeGreaterThanOrEqual(1);

    const explainOnlyRes = await request(app)
      .get('/api/admin/ai-call-logs?feature=explain')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(explainOnlyRes.status).toBe(200);
    expect(explainOnlyRes.body.logs.length).toBeGreaterThanOrEqual(1);
    const explainLog = explainOnlyRes.body.logs[0] as {
      feature: string;
      totalTokens: number;
      promptTokens: number;
      completionTokens: number;
      targetLabel: string;
      tokensPerSec: number;
    };
    expect(explainLog.feature).toBe('explain');
    expect(explainLog.totalTokens).toBe(230);
    expect(explainLog.promptTokens).toBe(150);
    expect(explainLog.completionTokens).toBe(80);
    expect(explainLog.targetLabel).toContain('TCP');
    expect(explainLog.tokensPerSec).toBeGreaterThan(0);
  });

  it('全站安全防护、上传查毒/宏/Zip炸弹拦截、Excel 公式防注入及管理员安全监控应正常工作且不影响正常业务', async () => {
    const buildFakeZipWithEntry = (entryName: string, uncompressedSize = 1024): Buffer => {
      const nameBuf = Buffer.from(entryName, 'utf8');
      const localHeader = Buffer.alloc(30 + nameBuf.length);
      localHeader.writeUInt32LE(0x04034b50, 0);
      localHeader.writeUInt16LE(nameBuf.length, 26);
      nameBuf.copy(localHeader, 30);

      const cdHeader = Buffer.alloc(46 + nameBuf.length);
      cdHeader.writeUInt32LE(0x02014b50, 0);
      cdHeader.writeUInt32LE(uncompressedSize >>> 0, 24);
      cdHeader.writeUInt16LE(nameBuf.length, 28);
      nameBuf.copy(cdHeader, 46);

      const eocd = Buffer.alloc(22);
      eocd.writeUInt32LE(0x06054b50, 0);
      eocd.writeUInt16LE(1, 8);
      eocd.writeUInt16LE(1, 10);
      eocd.writeUInt32LE(cdHeader.length, 12);
      eocd.writeUInt32LE(localHeader.length, 16);

      return Buffer.concat([localHeader, cdHeader, eocd]);
    };

    try {
      // 1. 启用宏的扩展名 (.docm) 应直接拦截
      const docmRes = await request(app)
        .post('/api/import/extract-raw')
        .set('Authorization', `Bearer ${memberToken}`)
        .attach('file', Buffer.from('fake docm content'), 'evil.docm');
      expect(docmRes.status).toBe(400);
      expect(docmRes.body.error).toContain('宏');

      // 2. .docx 内部隐藏 vbaProject.bin 宏工程应被识别并拦截
      const hiddenMacroDocx = buildFakeZipWithEntry('word/vbaProject.bin', 2048);
      const hiddenMacroRes = await request(app)
        .post('/api/import/extract-raw')
        .set('Authorization', `Bearer ${memberToken}`)
        .attach('file', hiddenMacroDocx, 'disguised-macro.docx');
      expect(hiddenMacroRes.status).toBe(400);
      expect(hiddenMacroRes.body.error).toContain('宏');

      // 3. 伪装为 .docx 的 PE 可执行文件 (MZ) 应被拦截
      const mzFakeRes = await request(app)
        .post('/api/import/extract-raw')
        .set('Authorization', `Bearer ${memberToken}`)
        .attach('file', Buffer.from('MZfake-pe-executable-binary'), 'payload.docx');
      expect(mzFakeRes.status).toBe(400);

      // 4. Zip 炸弹（异常解压体积 > 150MB）应被拦截
      const zipBombBuf = buildFakeZipWithEntry('word/document.xml', 180 * 1024 * 1024);
      const zipBombRes = await request(app)
        .post('/api/import/extract-raw')
        .set('Authorization', `Bearer ${memberToken}`)
        .attach('file', zipBombBuf, 'bomb.docx');
      expect(zipBombRes.status).toBe(400);
      expect(zipBombRes.body.error).toContain('膨胀');

      // 5. ClamAV 检出病毒时应拦截
      setClamAvScannerForTesting(async () => ({
        status: 'infected',
        virusName: 'Win.Test.EICAR_HDB-1',
      }));
      const cleanDocx = buildDocxFromParagraphs([
        { text: '【单选题】1. HTTP 默认端口号是多少？' },
        { text: 'A. 21' },
        { text: 'B. 80' },
        { text: '答案：B' },
      ]);
      const virusRes = await request(app)
        .post('/api/import/extract-raw')
        .set('Authorization', `Bearer ${memberToken}`)
        .attach('file', cleanDocx, 'infected.docx');
      expect(virusRes.status).toBe(400);
      expect(virusRes.body.error).toContain('Win.Test.EICAR_HDB-1');

      // 6. ClamAV 离线/不可用时，安全文档应优雅降级放行，不影响正常业务
      setClamAvScannerForTesting(async () => ({ status: 'unavailable' }));
      const failOpenRes = await request(app)
        .post('/api/import/extract-raw')
        .set('Authorization', `Bearer ${memberToken}`)
        .attach('file', cleanDocx, 'normal-questions.docx');
      expect(failOpenRes.status).toBe(200);
      expect(failOpenRes.body.count).toBe(1);
      expect(failOpenRes.body.summary?.validCount).toBe(1);

      // 7. 教务系统常见 HTML 导出伪 .xls 应正常放行，不影响旧格式导入
      const htmlXls = Buffer.from(
        '<html><body><table><tr><th>题干</th><th>选项A</th><th>选项B</th><th>答案</th></tr><tr><td>1+1=?</td><td>1</td><td>2</td><td>B</td></tr></table></body></html>',
        'utf8'
      );
      const htmlXlsRes = await request(app)
        .post('/api/import/extract-raw')
        .set('Authorization', `Bearer ${memberToken}`)
        .attach('file', htmlXls, 'school-export.xls');
      expect(htmlXlsRes.status).toBe(200);
    } finally {
      setClamAvScannerForTesting(null);
    }

    // 8. Excel 导出防公式注入转义且保留纯负数
    const wbBuf = exportQuestionsToWorkbook([
      {
        chapterTitle: '安全测试',
        type: 'single',
        stem: "=CMD|'/C calc'!A0",
        options: [
          { key: 'A', content: '-42.5' },
          { key: 'B', content: '+SUM(A1:A2)' },
        ],
        answer: 'A',
        explanation: '@RISK_FORMULA',
        difficulty: 2,
        tags: ['安全'],
      },
    ]);
    const parsedWb = XLSX.read(wbBuf, { type: 'buffer' });
    const firstSheet = parsedWb.Sheets[parsedWb.SheetNames[0]];
    const exportedRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(firstSheet);
    expect(String(exportedRows[0]['题干'])).toBe("'=CMD|'/C calc'!A0");
    expect(String(exportedRows[0]['选项A'])).toBe('-42.5');
    expect(String(exportedRows[0]['选项B'])).toBe("'+SUM(A1:A2)");
    expect(String(exportedRows[0]['解析'])).toBe("'@RISK_FORMULA");

    // 9. 全站 CSP 安全响应头 + 敏感路径扫描器拦截
    const envProbe = await request(app).get('/.env');
    expect(envProbe.status).toBe(404);
    expect(String(envProbe.headers['content-security-policy'] || '')).toContain("default-src 'self'");

    const wpProbe = await request(app).get('/wp-login.php');
    expect(wpProbe.status).toBe(404);

    // 10. 管理员安全监控接口权限校验与数据返回
    const memberSecRes = await request(app)
      .get('/api/admin/security-events')
      .set('Authorization', `Bearer ${memberToken}`);
    expect(memberSecRes.status).toBe(403);

    const adminSecRes = await request(app)
      .get('/api/admin/security-events?limit=50')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminSecRes.status).toBe(200);
    expect(adminSecRes.body.clamav).toBeTruthy();
    expect(adminSecRes.body.summary.totalCount).toBeGreaterThanOrEqual(5);
    const types = (adminSecRes.body.events as Array<{ eventType: string }>).map((e) => e.eventType);
    expect(types).toContain('macro_blocked');
    expect(types).toContain('zip_bomb_blocked');
    expect(types).toContain('virus_detected');
    expect(types).toContain('scanner_probe');
  });

  it('按 userId 查询时长明细应严格隔离个人数据、用户列表返回注册时间、AI 运维走系统公共 API 且权限隔离', async () => {
    const usersRes = await request(app)
      .get('/api/admin/users')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(usersRes.status).toBe(200);
    const list = usersRes.body.users as Array<{
      id: string;
      username: string;
      createdAt: string;
    }>;
    expect(list.length).toBeGreaterThanOrEqual(2);
    for (const u of list) {
      expect(Date.parse(u.createdAt)).not.toBeNaN();
    }

    const adminUser = list.find((u) => u.username === 'boss')!;
    const memberUser = list.find((u) => u.username !== 'boss')!;
    expect(adminUser).toBeTruthy();
    expect(memberUser).toBeTruthy();

    // 插入差异化的今日使用时长记录，验证按 userId 查询时不会返回全站均值或所有人一致的汇总
    const todayStr = getChinaDateString();

    await db.query(
      `INSERT INTO user_usage_daily (user_id, usage_date, active_seconds, practice_seconds, exam_seconds, heartbeat_count, last_path)
       VALUES ($1, $2, 1200, 900, 300, 40, '/practice'),
              ($3, $2, 300, 120, 180, 10, '/exams')
       ON CONFLICT (user_id, usage_date) DO UPDATE SET
         active_seconds = EXCLUDED.active_seconds,
         practice_seconds = EXCLUDED.practice_seconds,
         exam_seconds = EXCLUDED.exam_seconds`,
      [adminUser.id, todayStr, memberUser.id]
    );

    const adminUsageRes = await request(app)
      .get(`/api/admin/usage?days=30&userId=${adminUser.id}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminUsageRes.status).toBe(200);
    expect(adminUsageRes.body.userRanking.length).toBe(1);
    expect(adminUsageRes.body.userRanking[0].userId).toBe(adminUser.id);
    expect(adminUsageRes.body.summary.totalSeconds).toBe(1200);
    expect(adminUsageRes.body.summary.practiceSeconds).toBe(900);
    expect(adminUsageRes.body.summary.examSeconds).toBe(300);

    const memberUsageRes = await request(app)
      .get(`/api/admin/usage?days=30&userId=${memberUser.id}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(memberUsageRes.status).toBe(200);
    expect(memberUsageRes.body.userRanking.length).toBe(1);
    expect(memberUsageRes.body.userRanking[0].userId).toBe(memberUser.id);
    expect(memberUsageRes.body.summary.totalSeconds).toBe(300);
    expect(memberUsageRes.body.summary.practiceSeconds).toBe(120);
    expect(memberUsageRes.body.summary.examSeconds).toBe(180);

    // 成员不可访问 AI 运维接口
    const memberOpsSnap = await request(app)
      .get('/api/admin/ai-ops/snapshot')
      .set('Authorization', `Bearer ${memberToken}`);
    expect(memberOpsSnap.status).toBe(403);

    const memberOpsRun = await request(app)
      .post('/api/admin/ai-ops')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({ mode: 'inspect' });
    expect(memberOpsRun.status).toBe(403);

    const prevAiCfgRes = await db.query<{ value: unknown }>(
      `SELECT value FROM system_settings WHERE key = 'ai_config'`
    );
    const prevAiCfg = prevAiCfgRes.rows[0]?.value ?? null;

    try {
      // 未配置系统公共 API 时，POST /api/admin/ai-ops 返回 400
      await db.query(`DELETE FROM system_settings WHERE key = 'ai_config'`);

      const unconfiguredRes = await request(app)
        .post('/api/admin/ai-ops')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ mode: 'inspect' });
      expect(unconfiguredRes.status).toBe(400);
      expect(unconfiguredRes.body.error).toContain('系统公共 AI API');

      // 配置系统公共 AI API 并注入运维 runner 校验真实调用链路
      await request(app)
        .put('/api/auth/admin/ai-config')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          baseUrl: 'https://api.deepseek.com/v1',
          model: 'deepseek-chat',
          apiKey: 'sk-sys-ops-secret',
        });

      let capturedSource: string | undefined;
      let capturedContextJson = '';
      setAdminAiOpsChatRunnerForTesting(async (cfg, messages) => {
        capturedSource = cfg.source;
        capturedContextJson = messages[1]?.content || '';
        return {
          content: '巡检完成：系统健康，所有用户与安全事件均已分析。',
          latencyMs: 120,
          finishReason: 'stop',
        };
      });

      const snapRes = await request(app)
        .get('/api/admin/ai-ops/snapshot')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(snapRes.status).toBe(200);
      expect(snapRes.body.snapshot.systemAiConfigured).toBe(true);
      expect(snapRes.body.snapshot.totalUsers).toBeGreaterThanOrEqual(2);

      const inspectRes = await request(app)
        .post('/api/admin/ai-ops')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ mode: 'inspect' });
      expect(inspectRes.status).toBe(200);
      expect(capturedSource).toBe('system');
      expect(capturedContextJson).toContain('"usersRecent50"');
      expect(inspectRes.body.answer).toContain('巡检完成');
      expect(inspectRes.body.model).toBe('deepseek-chat');
    } finally {
      setAdminAiOpsChatRunnerForTesting(null);
      if (prevAiCfg !== null) {
        await db.query(
          `INSERT INTO system_settings (key, value, updated_at)
           VALUES ('ai_config', $1::jsonb, NOW())
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
          [JSON.stringify(prevAiCfg)]
        );
      } else {
        await db.query(`DELETE FROM system_settings WHERE key = 'ai_config'`);
      }
    }
  });

  it('AI 一键解析输出归一化应自动还原转义换行、合并多余空行并清理冗余前缀', () => {
    const out = normalizeAiExplainOutput(
      {
        keyPoint: '**核心考点：HTTP 状态码语义**',
        analysis:
          '### 正确答案解析\\n选 B。\\n\\n\\n\\n### 干扰项逐一排错\\n- **A 选项**：错误\\r\\n- **C 选项**：超时',
        mnemonic: '记忆口诀：2成功3跳转4客错5服挂',
      },
      'fallback'
    );

    expect(out.keyPoint).toBe('HTTP 状态码语义');
    expect(out.mnemonic).toBe('2成功3跳转4客错5服挂');
    expect(out.analysis).toContain('### 正确答案解析\n选 B。');
    expect(out.analysis).not.toContain('\\n');
    expect(out.analysis).not.toContain('\n\n\n');
    expect(out.analysis).toContain('- **A 选项**：错误\n- **C 选项**：超时');
  });

  it('题库 Word/Excel 比对与覆盖补导、试卷生成日志实时答案一致性复查、以及 3 天过期日志自动清理（保留系统审计）均正常工作', async () => {
    // 1. 创建待比对题库并导入 2 道初始题
    const createBankRes = await request(app)
      .post('/api/banks')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        title: '比对与组卷日志测试题库',
        description: '测试文件比对与组卷一致性',
        category: '测试',
        visibility: 'private',
      });
    expect(createBankRes.status).toBe(201);
    const bankId = (createBankRes.body.id ?? createBankRes.body.bank?.id) as string;
    expect(bankId).toBeTruthy();

    const batchRes = await request(app)
      .post(`/api/banks/${bankId}/questions/batch`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        questions: [
          {
            type: 'single',
            stem: 'HTTP 协议默认端口是多少？',
            options: [
              { key: 'A', content: '21' },
              { key: 'B', content: '80' },
              { key: 'C', content: '443' },
            ],
            answer: 'A', // 故意先录错为 A，等待文件比对纠偏为 B
            explanation: '初始解析',
            difficulty: 2,
          },
          {
            type: 'single',
            stem: 'HTTPS 协议默认端口是多少？',
            options: [
              { key: 'A', content: '80' },
              { key: 'B', content: '443' },
            ],
            answer: 'B',
            explanation: '443端口',
            difficulty: 2,
          },
          {
            type: 'boolean',
            stem: 'TCP 是无连接协议。',
            options: [
              { key: 'A', content: '正确' },
              { key: 'B', content: '错误' },
            ],
            answer: 'B',
            difficulty: 1,
          },
        ],
      });
    expect(batchRes.status).toBe(201);

    // 2. 构造比对用 Word (.docx)：第1题正确答案为 B（差异），第2题相同，第4题为新增缺失题
    const compareDocx = buildDocxFromParagraphs([
      { text: '【单选题】1. HTTP 协议默认端口是多少？' },
      { text: 'A. 21' },
      { text: 'B. 80' },
      { text: 'C. 443' },
      { text: '答案：B' },
      { text: '解析：HTTP 默认端口为 80' },
      { text: '【单选题】2. HTTPS 协议默认端口是多少？' },
      { text: 'A. 80' },
      { text: 'B. 443' },
      { text: '答案：B' },
      { text: '【单选题】3. SSH 协议默认端口是多少？' },
      { text: 'A. 22' },
      { text: 'B. 23' },
      { text: '答案：A' },
    ]);

    const cmpRes = await request(app)
      .post(`/api/banks/${bankId}/compare-file`)
      .set('Authorization', `Bearer ${adminToken}`)
      .attach('file', compareDocx, 'compare-bank.docx');
    expect(cmpRes.status).toBe(200);
    expect(cmpRes.body.sameCount).toBe(1);
    expect(cmpRes.body.answerDiffs.length).toBe(1);
    expect(cmpRes.body.answerDiffs[0].bankAnswer).toBe('A');
    expect(cmpRes.body.answerDiffs[0].fileAnswer).toBe('B');
    expect(cmpRes.body.onlyInFile.length).toBe(1);
    expect(cmpRes.body.onlyInFile[0].stem).toContain('SSH');
    expect(cmpRes.body.onlyInBank.length).toBe(1);
    expect(cmpRes.body.onlyInBank[0].stem).toContain('TCP');

    // 3. 一键应用覆盖差异答案 + 补导缺失题
    const diffQid = cmpRes.body.answerDiffs[0].questionId as string;
    const applyRes = await request(app)
      .post(`/api/banks/${bankId}/compare-apply`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        overwriteAnswers: [
          {
            questionId: diffQid,
            answer: 'B',
            explanation: 'HTTP 默认端口为 80',
          },
        ],
        importDrafts: cmpRes.body.onlyInFile,
      });
    expect(applyRes.status).toBe(200);
    expect(applyRes.body.updatedCount).toBe(1);
    expect(applyRes.body.importedCount).toBe(1);

    // 4. 组卷生成考试 -> 写入 exam_generation_logs，随后修改原题答案并核查答案一致性提示
    const examRes = await request(app)
      .post('/api/exams')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        bankId,
        title: '日志复查测试考卷',
        examType: 'published',
        totalQuestions: 4,
        durationMinutes: 20,
        shuffleOptions: true,
      });
    expect(examRes.status).toBe(201);

    // 将 diffQid 题库实时答案修改回 C，模拟“组卷后题库被修改导致考卷答案与刷题不一致”
    await db.query(`UPDATE questions SET answer = 'C' WHERE id = $1`, [diffQid]);

    const genLogsRes = await request(app)
      .get('/api/admin/exam-generation-logs?limit=20')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(genLogsRes.status).toBe(200);
    expect(genLogsRes.body.retentionDays).toBe(3);
    const targetLog = (
      genLogsRes.body.logs as Array<{
        examTitle: string;
        mismatchCount: number;
        shuffleOptions: boolean;
        questions: Array<{ questionId: string; answer: string; liveAnswer: string | null; answerMismatch: boolean }>;
      }>
    ).find((l) => l.examTitle === '日志复查测试考卷');
    expect(targetLog).toBeTruthy();
    expect(targetLog!.shuffleOptions).toBe(true);
    expect(targetLog!.mismatchCount).toBe(1);
    const mismatchedQ = targetLog!.questions.find((q) => q.questionId === diffQid);
    expect(mismatchedQ?.answer).toBe('B');
    expect(mismatchedQ?.liveAnswer).toBe('C');
    expect(mismatchedQ?.answerMismatch).toBe(true);

    // 5. 测试 3 天日志保留策略：超过 3 天的运行日志被清除，系统审计日志 (admin_audit_logs) 严格保留
    const fiveDaysAgo = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString();
    await db.query(
      `INSERT INTO security_events (event_type, severity, client_ip, path, method, detail, created_at)
       VALUES ('scanner_probe', 'warn', '10.0.0.99', '/.env.old', 'GET', 'old probe log', $1)`,
      [fiveDaysAgo]
    );
    await db.query(
      `INSERT INTO exam_generation_logs (exam_title, exam_type, question_count, created_at)
       VALUES ('五天前旧组卷日志', 'mock', 1, $1)`,
      [fiveDaysAgo]
    );
    await db.query(
      `INSERT INTO admin_audit_logs (actor_name, action, target_type, target_id, target_label, created_at)
       VALUES ('boss', 'test_audit_keep', 'system', 'keep', '五天前系统审计应保留', $1)`,
      [fiveDaysAgo]
    );

    const pruneSummary = await pruneExpiredLogs(db, 3);
    expect(pruneSummary.deleted.securityEvents).toBeGreaterThanOrEqual(1);
    expect(pruneSummary.deleted.examGenerationLogs).toBeGreaterThanOrEqual(1);

    const oldGenCheck = await db.query<{ id: string }>(
      `SELECT id FROM exam_generation_logs WHERE exam_title = '五天前旧组卷日志'`
    );
    expect(oldGenCheck.rows.length).toBe(0);

    const oldAuditCheck = await db.query<{ id: string }>(
      `SELECT id FROM admin_audit_logs WHERE target_label = '五天前系统审计应保留'`
    );
    expect(oldAuditCheck.rows.length).toBe(1);

    // 手动触发接口 /api/admin/logs/prune 正常返回
    const pruneApiRes = await request(app)
      .post('/api/admin/logs/prune')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(pruneApiRes.status).toBe(200);
    expect(pruneApiRes.body.retentionDays).toBe(3);

    // 6. 考试考情统计返回知识点掌握度 (knowledgeMastery) 与题型掌握度 (typeMastery)
    const examIdCreated = examRes.body.exam?.id ?? examRes.body.id;
    const shareCodeCreated = examRes.body.exam?.shareCode ?? examRes.body.shareCode;
    const joinCreated = await request(app)
      .get(`/api/exams/join/${shareCodeCreated}`)
      .set('Authorization', `Bearer ${memberToken}`);
    expect(joinCreated.status).toBe(200);
    const submitWrongRes = await request(app)
      .post(`/api/exams/join/${shareCodeCreated}/submit`)
      .set('Authorization', `Bearer ${memberToken}`)
      .send({
        participantName: '错题分析考生',
        answers: {},
        durationSeconds: 30,
      });
    expect(submitWrongRes.status).toBe(201);

    const analyticsRes = await request(app)
      .get(`/api/exams/${examIdCreated}/analytics`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(analyticsRes.status).toBe(200);
    expect(Array.isArray(analyticsRes.body.knowledgeMastery)).toBe(true);
    expect(analyticsRes.body.knowledgeMastery.length).toBeGreaterThanOrEqual(1);
    expect(analyticsRes.body.knowledgeMastery[0].isWeak).toBe(true);
    expect(Array.isArray(analyticsRes.body.typeMastery)).toBe(true);
    expect(analyticsRes.body.typeMastery.length).toBeGreaterThanOrEqual(1);
  });

  it('260 题库八大题型解析、考试按空/多行判分、HUSTOJ/Pintia OJ 与题目图片/OCR 自动研判全链路验证', async () => {
    // 1. 260 题库八大题型混合文本解析
    const pythonSampleText = `
《Python 数据采集与处理》综合题库（260 题合集）
第一部分：单项选择题（100 题）
1. Requests 库发送 GET 请求常用的方法是（ ）。
A. requests.get
B. requests.fetch
【答案】A 【解析】requests.get 用于发起 GET 请求。

第二部分：判断题（100 题）
1. urllib.parse.urljoin 可用于将相对 URL 拼接为绝对 URL。（ ）
【答案】对 【解析】urljoin 专用于相对路径拼接。

第三部分：程序填空题（10 题）
代码填空题 1：使用 requests 发送带超时与查询参数的请求并校验状态码
import requests
resp = requests.get(url, ______=query_dict, timeout=______)  # 第 1 空：参数字典；第 2 空：超时秒数
resp.______()  # 第 3 空：非 200 抛异常方法
【答案】params ; 6.0（或 6） ; raise_for_status 【解析】params 传查询参数，timeout 设置超时，raise_for_status 检查状态码。

第四部分：代码纠错题（10 题）
1. 指出下面代码中可能导致文件名非法的问题并说明修改方式：
filename = url.split("/")[-1]
【参考答案与修改】
1. URL 结尾带斜杠或含 ?a=1 时会导致空串或非法字符；
2. 应过滤查询参数并清洗非法字符。

第五部分：场景选型题（10 题）
1. 场景：抓取前后端分离、接口直出 JSON 数据的分页列表页，应选什么方案？
【推荐方案】requests + json 解析接口 【选型理由】直调 API 无需无头浏览器，开销低且稳定。

第六部分：看片段写结果（10 题）
1. 阅读下面代码，写出程序执行后的输出结果：
items = [12, 5, 1]
print(items[0])
print(items[-1])
【输出结果】12 / 1 【解析】分别输出首尾两行结果。

第七部分：简答题（10 题）
1. 简述 HTTP 状态码 429 与 403 的区别及处理策略。
【参考答案与解析】
1. 429 表示触发频率限流，应指数退避重试；
2. 403 表示鉴权或权限拒绝，需检查请求头、Cookie 或账号授权。

第八部分：程序设计题（10 题）
程序设计题 1：编写函数 parse_kv(raw_str)，解析分号分隔的键值对字符串。
【参考代码实现】
    def parse_kv(raw_str):
        res = {}
        for part in raw_str.split(';'):
            if '=' in part:
                k, v = part.split('=', 1)
                res[k.strip()] = v.strip()
        return res
【设计要点解析】使用 split('=', 1) 防止值中带等号被误拆。
`;

    const parseRes = await request(app)
      .post('/api/import/parse-text')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ text: pythonSampleText });
    expect(parseRes.status).toBe(200);
    expect(parseRes.body.drafts.length).toBe(8);

    const parsedDrafts = parseRes.body.drafts as Array<{
      type: string;
      stem: string;
      answer: string;
      tags: string[];
    }>;
    expect(parsedDrafts[2].type).toBe('fill');
    expect(resolveQuestionSubtype(parsedDrafts[2] as never)).toBe('code_fill');
    expect(parsedDrafts[2].answer).toBe('params|6.0//6|raise_for_status');
    expect(resolveQuestionSubtype(parsedDrafts[3] as never)).toBe('code_debug');
    expect(resolveQuestionSubtype(parsedDrafts[4] as never)).toBe('scenario');
    expect(resolveQuestionSubtype(parsedDrafts[5] as never)).toBe('code_output');
    expect(resolveQuestionSubtype(parsedDrafts[6] as never)).toBe('short');
    expect(resolveQuestionSubtype(parsedDrafts[7] as never)).toBe('program');
    expect(parsedDrafts[7].answer).toContain('def parse_kv(raw_str):');

    // 2. 入库并创建考试，验证 code_fill 部分得分与 code_output 多行比对
    const bankCreate = await request(app)
      .post('/api/banks')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ title: 'Python 综合实训校验库', category: 'Python', visibility: 'private' });
    expect(bankCreate.status).toBe(201);
    const pyBankId = (bankCreate.body.bank?.id ?? bankCreate.body.id) as string;

    const batchPy = await request(app)
      .post(`/api/banks/${pyBankId}/questions/batch`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ questions: parsedDrafts });
    expect(batchPy.status).toBe(201);

    const pyDetail = await request(app)
      .get(`/api/banks/${pyBankId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(pyDetail.status).toBe(200);
    const pyQuestions = pyDetail.body.questions as Array<{ id: string; type: string; stem: string }>;
    const codeFillQ = pyQuestions.find((q) => resolveQuestionSubtype(q as never) === 'code_fill')!;
    const codeOutQ = pyQuestions.find((q) => resolveQuestionSubtype(q as never) === 'code_output')!;

    const examCreate = await request(app)
      .post('/api/exams')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        bankId: pyBankId,
        title: 'Python 按空部分得分测试卷',
        examType: 'published',
        totalQuestions: pyQuestions.length,
        durationMinutes: 20,
      });
    expect(examCreate.status).toBe(201);
    const pyShareCode = (examCreate.body.exam?.shareCode ?? examCreate.body.shareCode) as string;

    const pySubmit = await request(app)
      .post(`/api/exams/join/${pyShareCode}/submit`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        participantName: '部分得分测试员',
        answers: {
          [codeFillQ.id]: 'params|6|wrong_method',
          [codeOutQ.id]: '12\n1',
        },
        durationSeconds: 45,
      });
    expect(pySubmit.status).toBe(201);
    const gd = pySubmit.body.submission.gradingDetail as Record<
      string,
      {
        isCorrect: boolean;
        earnedScore: number;
        maxScore: number;
        blankResults?: Array<{ isCorrect: boolean }>;
      }
    >;
    expect(gd[codeFillQ.id].isCorrect).toBe(false);
    expect(gd[codeFillQ.id].earnedScore).toBeGreaterThan(0);
    expect(gd[codeFillQ.id].earnedScore).toBeLessThan(gd[codeFillQ.id].maxScore);
    expect(gd[codeFillQ.id].blankResults?.filter((b) => b.isCorrect).length).toBe(2);
    expect(gd[codeOutQ.id].isCorrect).toBe(true);
    expect(gd[codeOutQ.id].earnedScore).toBe(gd[codeOutQ.id].maxScore);

    // 3. HUSTOJ compareZoj 与 /api/oj/* 接口校验
    expect(compareZoj('12 34\n', '12 34').status).toBe('AC');
    expect(compareZoj('12 34', '12\n34').status).toBe('PE');
    expect(compareZoj('12 34', '99 00').status).toBe('WA');

    const fpsXml = `<?xml version="1.0" encoding="UTF-8"?>
<fps version="1.2">
  <item>
    <title><![CDATA[FPS 两数之和]]></title>
    <time_limit unit="s"><![CDATA[1]]></time_limit>
    <memory_limit unit="mb"><![CDATA[128]]></memory_limit>
    <description><![CDATA[输入两整数 a b，输出 a+b]]></description>
    <sample_input><![CDATA[3 4]]></sample_input>
    <sample_output><![CDATA[7]]></sample_output>
    <test_input><![CDATA[10 25]]></test_input>
    <test_output><![CDATA[35]]></test_output>
    <solution language="Python3"><![CDATA[a, b = map(int, input().split())\nprint(a + b)]]></solution>
  </item>
</fps>`;
    const fpsRes = await request(app)
      .post('/api/oj/import-fps')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ xmlText: fpsXml, bankTitle: 'FPS 测试导题' });
    expect(fpsRes.status).toBe(201);
    expect(fpsRes.body.importedCount).toBe(1);

    const seedRes = await request(app)
      .post('/api/oj/seed-demo')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});
    expect([200, 201]).toContain(seedRes.status);
    const fpsList = await request(app)
      .get(`/api/oj/problems?bankId=${fpsRes.body.bankId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(fpsList.status).toBe(200);
    expect(fpsList.body.problems.length).toBeGreaterThanOrEqual(1);
    const fpsQid = fpsList.body.problems[0].questionId as string;

    const ojRun = await request(app)
      .post('/api/oj/run')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        questionId: fpsQid,
        language: 'python3',
        code: 'a, b = map(int, input().split())\nprint(a + b)',
        stdin: '3 4',
      });
    expect(ojRun.status).toBe(200);
    expect(['AC', 'RE', 'CE']).toContain(ojRun.body.verdict);
    if (ojRun.body.verdict === 'AC') {
      expect(ojRun.body.stdout.trim()).toBe('7');
    }

    const ojSub = await request(app)
      .post('/api/oj/submit')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        questionId: fpsQid,
        language: 'python3',
        code: 'a, b = map(int, input().split())\nprint(a + b)',
      });
    expect(ojSub.status).toBe(201);
    expect(ojSub.body.submissionId).toBeTruthy();

    // 4. 题目图片持久化、Markdown 解析保护与 OCR / 原图直显自动研判测试
    const basePng = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64'
    );
    const makeTestPng = (w: number, h: number, seedByte: number): Buffer => {
      const buf = Buffer.from(basePng);
      buf.writeUInt32BE(w, 16);
      buf.writeUInt32BE(h, 20);
      buf[buf.length - 1] = seedByte;
      return buf;
    };
    const diagramPng = makeTestPng(320, 200, 0x11);
    const formulaPng = makeTestPng(180, 28, 0x22);

    const mediaUp1 = await request(app)
      .post('/api/media/upload')
      .set('Authorization', `Bearer ${adminToken}`)
      .attach('file', diagramPng, 'topology.png');
    expect(mediaUp1.status).toBe(200);
    expect(mediaUp1.body.width).toBe(320);
    expect(mediaUp1.body.height).toBe(200);
    expect(mediaUp1.body.url).toMatch(/^\/api\/media\//);

    const mediaUpDup = await request(app)
      .post('/api/media/upload')
      .set('Authorization', `Bearer ${adminToken}`)
      .attach('file', diagramPng, 'topology-copy.png');
    expect(mediaUpDup.status).toBe(200);
    expect(mediaUpDup.body.id).toBe(mediaUp1.body.id);

    const mediaFetch = await request(app).get(mediaUp1.body.url as string);
    expect(mediaFetch.status).toBe(200);
    expect(mediaFetch.headers['content-type']).toContain('image/png');

    // 验证 RichSegments 与填空占位保护不误伤图片 URL 内的下划线
    const imgStem = '观察下图所示网络 ![网络___拓扑图](/api/media/abc___123) 后，协议名是（____）。';
    expect(countFillBlankSlots(imgStem)).toBe(1);
    const segs = parseRichSegments('请看下图 ![题图](/api/media/abc123)\nprint(1)');
    expect(segs.some((s) => s.type === 'image' && s.content === '/api/media/abc123')).toBe(true);

    // 验证自动研判规则：完整图题直接嵌入(false)，截图残缺题与窄行公式小图走 AI 视觉(true)
    const mediaMap = new Map<string, { width: number; height: number }>([
      ['/api/media/diag-1', { width: 320, height: 200 }],
      ['/api/media/form-1', { width: 180, height: 28 }],
    ]);
    const completeDraft = validateDraftBatch([
      {
        type: 'single',
        stem: '如图所示网络拓扑结构属于哪一种？（ ）\n![题图](/api/media/diag-1)',
        options: [
          { key: 'A', content: '星型拓扑' },
          { key: 'B', content: '环型拓扑' },
        ],
        answer: 'A',
      },
    ]).drafts[0];
    expect(assessDraftNeedsAiVision(completeDraft, mediaMap)).toBe(false);

    const formulaDraft = validateDraftBatch([
      {
        type: 'fill',
        stem: '计算定积分结果为（____）：![公式](/api/media/form-1)',
        options: [],
        answer: '2',
      },
    ]).drafts[0];
    expect(assessDraftNeedsAiVision(formulaDraft, mediaMap)).toBe(true);

    // 校验 enforceStrictQuestionFormat 对 单选/判断/填空 的强格式校准
    const enforcedFill = enforceStrictQuestionFormat(
      validateDraftBatch([
        { type: 'fill', stem: '见图中箭头指示部分 ![题图](/api/media/x)', options: [], answer: 'a;b' },
      ]).drafts[0]
    );
    expect(countFillBlankSlots(enforcedFill.stem)).toBe(2);
    expect(enforcedFill.answer).toBe('a|b');

    // 配置全局测试 AI 密钥并测试 standalone 图片上传的 AI 视觉自动研判（ocr + keep_image）
    const cfgRes = await request(app)
      .put('/api/auth/admin/ai-config')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        baseUrl: 'https://api.deepseek.com/v1',
        model: 'deepseek-chat',
        apiKey: 'sk-test-vision-mock-key-123456',
        allowMemberUseSystemKey: true,
      });
    expect(cfgRes.status).toBe(200);

    try {
      setAiVisionRunnerForTesting(async () => ({
        modelUsed: 'vision-test-v1',
        questions: [
          {
            imageMode: 'ocr',
            imageIndices: [0],
            type: 'single',
            stem: 'HTTP 返回 200 表示请求成功，还是 404 表示未找到？（单选）',
            options: [
              { key: 'A', content: '200 表示成功' },
              { key: 'B', content: '500 表示成功' },
            ],
            answer: 'A',
            explanation: '200 OK 表示成功。',
          },
          {
            imageMode: 'keep_image',
            imageIndices: [0],
            type: 'boolean',
            stem: '如图中二叉树所示，根节点共有 2 个叶子子节点。',
            answer: '正确',
            explanation: '由题图可知左右叶子共 2 个。',
          },
          {
            imageMode: 'keep_image',
            imageIndices: [0],
            type: 'fill',
            stem: '图中所示开关 K1 闭合后电压表读数为',
            answer: '3.0V',
          },
        ],
      }));

      const visionImg = makeTestPng(400, 260, 0x33);
      const extractImgRes = await request(app)
        .post('/api/import/extract-raw')
        .set('Authorization', `Bearer ${adminToken}`)
        .attach('file', visionImg, 'mixed-exam-shot.png');
      expect(extractImgRes.status).toBe(200);
      expect(extractImgRes.body.mode).toBe('structured');
      expect(extractImgRes.body.imageTriage.ocrCount).toBe(1);
      expect(extractImgRes.body.imageTriage.hybridCount).toBe(2);
      expect(extractImgRes.body.imageTriage.modelUsed).toBe('vision-test-v1');

      const outDrafts = extractImgRes.body.drafts as Array<{
        type: string;
        stem: string;
        options: Array<{ key: string; content: string }>;
        answer: string;
        errors: string[];
      }>;
      expect(outDrafts.length).toBe(3);
      expect(outDrafts[0].type).toBe('single');
      expect(outDrafts[0].stem).not.toContain('![题图]');
      expect(outDrafts[0].errors.length).toBe(0);

      expect(outDrafts[1].type).toBe('boolean');
      expect(outDrafts[1].stem).toContain('![题图](/api/media/');
      expect(outDrafts[1].options.length).toBe(2);
      expect(outDrafts[1].answer).toBe('A');
      expect(outDrafts[1].errors.length).toBe(0);

      expect(outDrafts[2].type).toBe('fill');
      expect(outDrafts[2].stem).toContain('![题图](/api/media/');
      expect(countFillBlankSlots(outDrafts[2].stem)).toBe(1);
      expect(outDrafts[2].errors.length).toBe(0);
    } finally {
      setAiVisionRunnerForTesting(null);
    }

    // 确认窄行公式测试图 PNG 通过基础安检接口
    const formMediaUp = await request(app)
      .post('/api/media/upload')
      .set('Authorization', `Bearer ${adminToken}`)
      .attach('file', formulaPng, 'formula.png');
    expect(formMediaUp.status).toBe(200);
    expect(formMediaUp.body.width).toBe(180);
    expect(formMediaUp.body.height).toBe(28);
  });

  it('带编号填空合并、分号同义词判分、程序判断题/编程题细分及含换行代码块规范往返解析正常', async () => {
    const wrappedFill = validateDraftBatch([
      {
        type: 'fill',
        stem: '在线性回归中，_____(1)_____关系和_____(2)_____关系并称为多重共线性；mse为____MSE=(3)____，R2为____〔图片2〕=(4)____；调用 xgb.train() 与 resp.______()。',
        answer: '精确相关;高度相关|高度相关;精确相关|MSE_val|R2_val|raise_for_status',
      },
    ]).drafts[0];
    expect(countFillBlankSlots(wrappedFill.stem)).toBe(5);
    expect(wrappedFill.warnings.some((w) => w.includes('填空位'))).toBe(false);

    const slotGrade = gradeQuestionDetailed(
      {
        type: 'fill',
        stem: wrappedFill.stem,
        answer: wrappedFill.answer,
      },
      '高度相关|精确相关|MSE_val|R2_val|raise_for_status'
    );
    expect(slotGrade.isCorrect).toBe(true);
    expect(slotGrade.scoreRatio).toBe(1);

    const mixedRaw = `# 程序判断与编程专项

第一部分：程序判断题（共 2 题）
1. 在 Python 中，\`json.loads()\` 用于将字典转换为 JSON 字符串，\`json.dumps()\` 用于解析 JSON 字符串。
【答案】错误
【解析】两者功能相反。

2. HTML 的 <script> 标签内若直接嵌入 window.__INITIAL_STATE__ JSON 数据，可通过定位该节点提取数据。
【答案】正确

第二部分：编程题（共 2 题）
编程题 1：编写函数 \`add_nums(a, b)\` 返回两数之和。
【参考代码实现】
    def add_nums(a, b):
        # 初始化结果
        return a + b
【设计要点解析】基础函数题。

3. [简答题] 指出下面代码中的两处问题：
# 下载验证码
resp = requests.get("https://example.com/captcha")
# 提交登录
data = resp.json()
print(data['total'])
【参考答案与修改】
1. requests.get() 未设置 timeout，应增加 timeout=6.0。
2. 直接使用 data['total'] 可能抛出 KeyError：应改为 data.get('total', 0)。
`;

    const firstParse = validateDraftBatch(parseStructuredText(mixedRaw)).drafts;
    expect(firstParse.length).toBe(4);
    expect(firstParse[0].type).toBe('boolean');
    expect(resolveQuestionSubtype(firstParse[0])).toBe('code_boolean');
    expect(firstParse[1].type).toBe('boolean');
    expect(resolveQuestionSubtype(firstParse[1])).toBe('code_boolean');
    expect(firstParse[2].type).toBe('short');
    expect(resolveQuestionSubtype(firstParse[2])).toBe('program');
    expect(firstParse[2].answer).toContain('def add_nums(a, b):');
    expect(firstParse[2].answer).toContain('# 初始化结果');
    expect(firstParse[3].type).toBe('short');
    expect(firstParse[3].stem).toContain('```python');
    expect(firstParse[3].stem).toContain('# 下载验证码');
    expect(firstParse[3].stem).toContain('# 提交登录');
    expect(firstParse[3].answer).toContain('1. requests.get()');
    expect(firstParse[3].answer).toContain('2. 直接使用');

    // Canonical text round-trip should preserve all 4 questions without splitting multi-line numbered answers or code blocks
    const canonical = formatDraftsToCanonicalText(firstParse);
    const secondParse = validateDraftBatch(parseStructuredText(canonical)).drafts;
    expect(secondParse.length).toBe(4);
    expect(secondParse.map((d) => d.type)).toEqual(firstParse.map((d) => d.type));
    expect(secondParse[2].answer).toBe(firstParse[2].answer);
    expect(secondParse[3].stem).toBe(firstParse[3].stem);
    expect(secondParse[3].answer).toBe(firstParse[3].answer);

    // HTML `<br />` inside Word shaded code tables preserves newlines & indentation
    const codeTableText = htmlToStructuredTextWithImages(
      `<p>1. 补全代码：</p><table><tr><td><p>import requests<br />def run():<br />    return requests.get("https://example.com")</p></td></tr></table><p>【答案】ok</p>`
    );
    expect(codeTableText).toContain('import requests\ndef run():\n    return requests.get("https://example.com")');
  });

  it('独立判题微服务 kaoshibao-oj 鉴权、Java/TS 模板与语言识别、远程判题及本地优雅回退正常', async () => {
    const ojServer = createOjJudgeHttpServer({ token: 'oj-secret-token-test' });
    await new Promise<void>((resolve) => ojServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = ojServer.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    expect(port).toBeGreaterThan(0);
    const ojBaseUrl = `http://127.0.0.1:${port}`;

    try {
      // 1. /health 与 401 token 鉴权
      const healthRes = await fetch(`${ojBaseUrl}/health`);
      expect(healthRes.status).toBe(200);
      const healthJson = (await healthRes.json()) as {
        status: string;
        service: string;
        runtimes: Record<string, { available: boolean }>;
      };
      expect(healthJson.status).toBe('ok');
      expect(healthJson.service).toBe('kaoshibao-oj');
      expect(healthJson.runtimes.javascript?.available).toBe(true);
      expect(healthJson.runtimes.typescript?.available).toBe(true);

      const unauthRes = await fetch(`${ojBaseUrl}/v1/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ language: 'javascript', code: 'console.log(1)' }),
      });
      expect(unauthRes.status).toBe(401);

      // 2. Java/TS 模板生成与 6 语言自动检测
      const javaTpl = extractStarterTemplate('输入整数输出平方', '', 'java');
      expect(javaTpl).toContain('public class Main');
      expect(detectSubmissionLanguage('public class Main { public static void main(String[] args) { System.out.println(1); } }')).toBe('java');
      expect(detectSubmissionLanguage('#include <iostream>\nusing namespace std;\nint main(){return 0;}')).toBe('cpp');
      expect(detectSubmissionLanguage('#include <stdio.h>\nint main(){printf("hi");return 0;}')).toBe('c');
      expect(detectSubmissionLanguage('const x: number = 42;\nconsole.log(x);')).toBe('typescript');
      expect(detectSubmissionLanguage('console.log(42);')).toBe('javascript');
      expect(detectSubmissionLanguage('print(42)')).toBe('python3');

      // 3. 配置远程 kaoshibao-oj 后联调 /api/oj/engine-status、TS /api/oj/run 及 /api/oj/submit
      setOjRemoteForTesting({
        url: ojBaseUrl,
        token: 'oj-secret-token-test',
        fallbackLocal: false,
      });

      const statusRes = await request(app)
        .get('/api/oj/engine-status')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(statusRes.status).toBe(200);
      expect(statusRes.body.mode).toBe('remote');
      expect(statusRes.body.remoteOnline).toBe(true);

      const tsRunRes = await request(app)
        .post('/api/oj/run')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          language: 'typescript',
          code: 'const x: number = 19 + 23;\nconsole.log(x);',
          stdin: '',
        });
      expect(tsRunRes.status).toBe(200);
      expect(tsRunRes.body.verdict).toBe('AC');
      expect(tsRunRes.body.stdout.trim()).toBe('42');
      expect(tsRunRes.body.judgedBy).toBe('kaoshibao-oj');

      const fpsXml = `<?xml version="1.0" encoding="UTF-8"?>
<fps version="1.2">
  <item>
    <title><![CDATA[TS 远程沙箱求和]]></title>
    <time_limit unit="s"><![CDATA[2]]></time_limit>
    <memory_limit unit="mb"><![CDATA[128]]></memory_limit>
    <description><![CDATA[读取输入 a b 输出 a+b]]></description>
    <sample_input><![CDATA[10 32]]></sample_input>
    <sample_output><![CDATA[42]]></sample_output>
    <test_input><![CDATA[10 32]]></test_input>
    <test_output><![CDATA[42]]></test_output>
  </item>
</fps>`;
      const fpsImport = await request(app)
        .post('/api/oj/import-fps')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ xmlText: fpsXml, newBankTitle: '远程 OJ 测试库' });
      expect(fpsImport.status).toBe(201);

      const ojList = await request(app)
        .get(`/api/oj/problems?bankId=${fpsImport.body.bankId}`)
        .set('Authorization', `Bearer ${adminToken}`);
      const qid = ojList.body.problems[0].questionId as string;

      const remoteSub = await request(app)
        .post('/api/oj/submit')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          questionId: qid,
          language: 'typescript',
          code: 'const fs = require("node:fs");\nconst nums: number[] = fs.readFileSync(0, "utf8").trim().split(/\\s+/).map(Number);\nconsole.log(nums[0] + nums[1]);',
        });
      expect(remoteSub.status).toBe(201);
      expect(remoteSub.body.verdict).toBe('AC');
      expect(remoteSub.body.judgedBy).toBe('kaoshibao-oj');

      // 4. 关闭远端服务后验证 fallbackLocal 优雅回退
      await new Promise<void>((resolve) => ojServer.close(() => resolve()));
      setOjRemoteForTesting({
        url: ojBaseUrl,
        token: 'oj-secret-token-test',
        fallbackLocal: true,
      });

      const offlineStatus = await request(app)
        .get('/api/oj/engine-status')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(offlineStatus.status).toBe(200);
      expect(offlineStatus.body.remoteOnline).toBe(false);

      const fallbackRun = await request(app)
        .post('/api/oj/run')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          language: 'javascript',
          code: 'console.log(7 * 6);',
          stdin: '',
        });
      expect(fallbackRun.status).toBe(200);
      expect(fallbackRun.body.verdict).toBe('AC');
      expect(fallbackRun.body.stdout.trim()).toBe('42');
      expect(fallbackRun.body.judgedBy).toBe('local');
    } finally {
      setOjRemoteForTesting(null);
      try {
        ojServer.close();
      } catch {
        // ignore if already closed
      }
    }
  });

  it('题库重导与新老同屏比对：支持图文/代码骨架配对、全字段差异识别、原地更新保留刷题记录及全量镜像清理多余旧题', async () => {
    const createBankRes = await request(app)
      .post('/api/banks')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        title: '题库重导与同屏对比专项测试',
        category: '测试',
        visibility: 'private',
      });
    expect(createBankRes.status).toBe(201);
    const bankId = createBankRes.body.id as string;

    const batchRes = await request(app)
      .post(`/api/banks/${bankId}/questions/batch`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        questions: [
          {
            type: 'single',
            stem: '下列关于混淆矩阵精确率的说法哪项正确？',
            options: [
              { key: 'A', content: 'TP / (TP + FN)' },
              { key: 'B', content: 'TP / (TP + FP)' },
              { key: 'C', content: 'FP / (TP + FP)' },
            ],
            answer: 'A',
            explanation: '旧版解析有误',
            chapterTitle: '第一章',
            difficulty: 2,
          },
          {
            type: 'boolean',
            stem: '决策树剪枝可以降低过拟合风险。',
            options: [
              { key: 'A', content: '正确' },
              { key: 'B', content: '错误' },
            ],
            answer: 'A',
            explanation: '剪枝减少过拟合',
            chapterTitle: '第一章',
            difficulty: 1,
          },
          {
            type: 'short',
            stem: '旧题库中遗留的拆裂碎片条目',
            options: [],
            answer: '旧碎片',
            explanation: '',
            chapterTitle: '第一章',
            difficulty: 2,
          },
        ],
      });
    expect(batchRes.status).toBe(201);
    expect(batchRes.body.insertedCount).toBe(3);

    const detailBefore = await request(app)
      .get(`/api/banks/${bankId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(detailBefore.status).toBe(200);
    const oldQuestions = detailBefore.body.questions as Array<{ id: string; stem: string }>;
    const q1 = oldQuestions.find((q) => q.stem.includes('混淆矩阵精确率'))!;
    const q3 = oldQuestions.find((q) => q.stem.includes('拆裂碎片'))!;

    // 先在 Q1 上产生刷题做题与错题记录
    const ansRes = await request(app)
      .post('/api/practice/answer')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ questionId: q1.id, answer: 'C', currentIndex: 0 });
    expect(ansRes.status).toBe(200);
    expect(ansRes.body.record.inMistakeBook).toBe(true);

    // 新版本草稿：Q1 新增内嵌图片 + 修正选项/答案/解析；Q2 完全一致；新增 Q4；不包含 Q3
    const previewRes = await request(app)
      .post(`/api/banks/${bankId}/reimport-preview`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        filename: '新版机器学习题库.docx',
        drafts: [
          {
            type: 'single',
            stem: '下列关于混淆矩阵精确率的说法哪项正确？\n![公式](/api/media/mock-img-1)',
            options: [
              { key: 'A', content: 'TP / (TP + FN)' },
              { key: 'B', content: 'TP / (TP + FP) ![图](/api/media/mock-img-2)' },
              { key: 'C', content: 'FP / (TP + FP)' },
            ],
            answer: 'B',
            explanation: '精确率 Precision = TP / (TP + FP)',
            chapterTitle: '第二章 评估指标',
            difficulty: 3,
          },
          {
            type: 'boolean',
            stem: '决策树剪枝可以降低过拟合风险。',
            options: [
              { key: 'A', content: '正确' },
              { key: 'B', content: '错误' },
            ],
            answer: 'A',
            explanation: '剪枝减少过拟合',
            chapterTitle: '第一章',
            difficulty: 1,
          },
          {
            type: 'single',
            stem: '新增题目：ROC 曲线下的面积称为什么指标？',
            options: [
              { key: 'A', content: 'AUC' },
              { key: 'B', content: 'MAE' },
            ],
            answer: 'A',
            explanation: 'ROC 曲线下面积为 AUC',
            chapterTitle: '第二章 评估指标',
            difficulty: 2,
          },
        ],
      });
    expect(previewRes.status).toBe(200);
    expect(previewRes.body.modifiedCount).toBe(1);
    expect(previewRes.body.unchangedCount).toBe(1);
    expect(previewRes.body.addedCount).toBe(1);
    expect(previewRes.body.removedCount).toBe(1);

    const modPair = (previewRes.body.pairs as Array<any>).find((p) => p.status === 'modified');
    expect(modPair).toBeTruthy();
    expect(modPair.matchKind).toBe('skeleton');
    expect(modPair.oldItem.questionId).toBe(q1.id);
    expect(modPair.changedFields).toEqual(
      expect.arrayContaining(['stem', 'options', 'answer', 'explanation', 'chapter'])
    );

    const addedPair = (previewRes.body.pairs as Array<any>).find((p) => p.status === 'added');
    const removedPair = (previewRes.body.pairs as Array<any>).find((p) => p.status === 'removed');
    expect(removedPair.oldItem.questionId).toBe(q3.id);

    // 执行全量重导同步：原地全字段更新 Q1 + 新增 Q4 + 清理旧碎片 Q3
    const applyRes = await request(app)
      .post(`/api/banks/${bankId}/compare-apply`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        updateQuestions: [
          {
            questionId: q1.id,
            ...modPair.newItem,
          },
        ],
        importDrafts: [addedPair.newItem],
        deleteQuestionIds: [q3.id],
      });
    expect(applyRes.status).toBe(200);
    expect(applyRes.body.updatedCount).toBe(1);
    expect(applyRes.body.importedCount).toBe(1);
    expect(applyRes.body.deletedCount).toBe(1);

    const detailAfter = await request(app)
      .get(`/api/banks/${bankId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    const newQuestions = detailAfter.body.questions as Array<{
      id: string;
      stem: string;
      answer: string;
      explanation: string;
    }>;
    expect(newQuestions.length).toBe(3);
    expect(newQuestions.some((q) => q.id === q3.id)).toBe(false);
    const q1After = newQuestions.find((q) => q.id === q1.id)!;
    expect(q1After.stem).toContain('![公式](/api/media/mock-img-1)');
    expect(q1After.answer).toBe('B');
    expect(q1After.explanation).toContain('Precision');

    // 验证原地更新后，原题上的用户作答/错题记录完整保留
    const { rows: recRows } = await db.query<{ answered_count: number; in_mistake_book: boolean }>(
      `SELECT answered_count, in_mistake_book FROM user_question_records WHERE question_id = $1`,
      [q1.id]
    );
    expect(recRows.length).toBe(1);
    expect(recRows[0].answered_count).toBe(1);
    expect(recRows[0].in_mistake_book).toBe(true);
  });

  it('只读分享禁止导出、反爬虫拦截与导题去重/章名归一化/UTF-16 解码逻辑正常', async () => {
    // 1. 只读分享题库：viewer 角色 canExport === false 且访问 /export 与 /export-word 返回 403；editor 角色与作者仍可正常导出
    const createRes = await request(app)
      .post('/api/banks')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        title: '只读导出管控测试题库',
        category: '安全验证',
        visibility: 'private',
      });
    expect(createRes.status).toBe(201);
    const bankId = createRes.body.id as string;

    // 2. 导题优化：第一次批量导入含重复题与空格差异章节
    const batch1 = await request(app)
      .post(`/api/banks/${bankId}/questions/batch`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        skipDuplicates: true,
        questions: [
          {
            type: 'single',
            stem: 'HTTP 状态码 403 的含义是？',
            options: [
              { key: 'A', content: '禁止访问 (Forbidden)' },
              { key: 'B', content: '未找到 (Not Found)' },
            ],
            answer: 'A',
            explanation: '403 表示服务器拒绝执行请求',
            chapterTitle: '第一章   网络安全',
            difficulty: 2,
          },
          {
            type: 'single',
            stem: 'HTTP 状态码 403 的含义是？',
            options: [
              { key: 'A', content: '禁止访问 (Forbidden)' },
              { key: 'B', content: '未找到 (Not Found)' },
            ],
            answer: 'A',
            chapterTitle: '第一章 网络安全',
            difficulty: 2,
          },
        ],
      });
    expect(batch1.status).toBe(201);
    expect(batch1.body.insertedCount).toBe(1);
    expect(batch1.body.duplicateSkippedCount).toBe(1);

    // 再次导入同题干新题但章节标题仅空格不同，应跳过已存在题干；导入新题则复用同一章节不分裂
    const batch2 = await request(app)
      .post(`/api/banks/${bankId}/questions/batch`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        skipDuplicates: true,
        questions: [
          {
            type: 'single',
            stem: 'HTTP 状态码 403 的含义是？',
            options: [
              { key: 'A', content: '禁止访问 (Forbidden)' },
              { key: 'B', content: '未找到 (Not Found)' },
            ],
            answer: 'A',
            chapterTitle: '第一章 网络安全',
            difficulty: 2,
          },
          {
            type: 'boolean',
            stem: 'HTTPS 默认端口号是 443。',
            answer: 'A',
            chapterTitle: '第 一 章 网络安全',
            difficulty: 1,
          },
        ],
      });
    expect(batch2.status).toBe(201);
    expect(batch2.body.insertedCount).toBe(1);
    expect(batch2.body.duplicateSkippedCount).toBe(1);

    const bankCheckAfterImport = await request(app)
      .get(`/api/banks/${bankId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(bankCheckAfterImport.body.chapters).toHaveLength(1);
    expect(bankCheckAfterImport.body.questions).toHaveLength(2);

    // 3. UTF-16 LE BOM 文本解码测试
    const { decodeBufferToText } = await import('../src/server/services/parser.js');
    const sampleTxt = '1. 测试题干\u200B\u00A0OK';
    const utf16LeBuf = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(sampleTxt, 'utf16le')]);
    expect(decodeBufferToText(utf16LeBuf)).toBe('1. 测试题干 OK');

    // 4. 开启只读分享并让 memberToken 作为 viewer 加入
    const shareCfgRes = await request(app)
      .put(`/api/banks/${bankId}/share-settings`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ shareEnabled: true });
    expect(shareCfgRes.status).toBe(200);
    const shareCode = shareCfgRes.body.shareCode as string;

    const joinViewerRes = await request(app)
      .post('/api/banks/share/join')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({ shareCode });
    expect(joinViewerRes.status).toBe(200);
    expect(joinViewerRes.body.shareRole).toBe('viewer');

    const viewerDetail = await request(app)
      .get(`/api/banks/${bankId}`)
      .set('Authorization', `Bearer ${memberToken}`);
    expect(viewerDetail.status).toBe(200);
    expect(viewerDetail.body.bank.canExport).toBe(false);
    expect(viewerDetail.body.bank.canClone).toBe(false);

    const viewerCloneFail = await request(app)
      .post(`/api/banks/${bankId}/clone`)
      .set('Authorization', `Bearer ${memberToken}`)
      .send({});
    expect(viewerCloneFail.status).toBe(403);
    expect(viewerCloneFail.body.error).toContain('只读分享');

    const viewerExportXlsx = await request(app)
      .get(`/api/banks/${bankId}/export`)
      .set('Authorization', `Bearer ${memberToken}`);
    expect(viewerExportXlsx.status).toBe(403);
    expect(viewerExportXlsx.body.error).toContain('只读分享');

    const viewerExportWord = await request(app)
      .get(`/api/banks/${bankId}/export-word`)
      .set('Authorization', `Bearer ${memberToken}`);
    expect(viewerExportWord.status).toBe(403);

    // 作者本人可正常导出
    const ownerExportXlsx = await request(app)
      .get(`/api/banks/${bankId}/export`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(ownerExportXlsx.status).toBe(200);

    // 5. 反爬虫：robots.txt、API X-Robots-Tag、爬虫 UA 拦截与官方客户端放行
    const robotsRes = await request(app).get('/robots.txt');
    expect(robotsRes.status).toBe(200);
    expect(robotsRes.text).toContain('Disallow: /api/');
    expect(robotsRes.text).toContain('Disallow: /practice/');

    const healthHeadersRes = await request(app).get('/api/health');
    expect(healthHeadersRes.status).toBe(200);
    expect(healthHeadersRes.headers['x-robots-tag']).toContain('noindex');

    const crawlerBlocked = await request(app)
      .get('/api/banks')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('User-Agent', 'python-requests/2.31.0')
      .set('x-test-anticrawler', '1');
    expect(crawlerBlocked.status).toBe(403);
    expect(crawlerBlocked.body.error).toContain('爬虫');

    const androidAllowed = await request(app)
      .get('/api/banks')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('User-Agent', 'okhttp/4.12.0 PrismQAndroid/2.7.5')
      .set('x-test-anticrawler', '1');
    expect(androidAllowed.status).toBe(200);

    // 6. XHR 负载加密信封与浏览器地址栏直接导航 JSON 接口拦截
    const { decodePayloadEnvelope, isEncryptedPayloadEnvelope } = await import(
      '../src/shared/payloadCodec.js'
    );
    const encTs = '1797600000123';
    const encBankRes = await request(app)
      .get(`/api/banks/${bankId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .set('X-PrismQ-Client', 'web')
      .set('X-PrismQ-Ts', encTs)
      .set('X-PrismQ-Enc', '1');
    expect(encBankRes.status).toBe(200);
    expect(encBankRes.headers['x-prismq-enc']).toBe('1');
    expect(isEncryptedPayloadEnvelope(encBankRes.body)).toBe(true);
    expect(encBankRes.text).not.toContain('HTTP 状态码 403');
    expect(encBankRes.text).not.toContain('Forbidden');

    const decodedBank = decodePayloadEnvelope<{ bank: { id: string }; questions: Array<{ stem: string }> }>(
      encBankRes.body,
      encTs
    );
    expect(decodedBank.bank.id).toBe(bankId);
    expect(decodedBank.questions).toHaveLength(2);
    expect(decodedBank.questions[0].stem).toContain('HTTP 状态码 403');

    const plainBankRes = await request(app)
      .get(`/api/banks/${bankId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(plainBankRes.status).toBe(200);
    expect(isEncryptedPayloadEnvelope(plainBankRes.body)).toBe(false);
    expect(plainBankRes.body.questions).toHaveLength(2);

    const directNavBlocked = await request(app)
      .get(`/api/banks/${bankId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .set('User-Agent', 'Mozilla/5.0 Chrome/130.0.0.0 Safari/537.36')
      .set('Sec-Fetch-Mode', 'navigate')
      .set('x-test-anticrawler', '1');
    expect(directNavBlocked.status).toBe(403);
  });

  it('公开题库转为私有后，原通过公开广场加入学习的用户应立即失去访问与刷题权限，不影响定向私有授权用户', async () => {
    const pubBankRes = await request(app)
      .post('/api/banks')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        title: '公开转私有权限收回测试库',
        category: '安全验证',
        visibility: 'public',
      });
    expect(pubBankRes.status).toBe(201);
    const pubBankId = pubBankRes.body.id as string;

    const addQ = await request(app)
      .post(`/api/banks/${pubBankId}/questions/batch`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        questions: [
          {
            type: 'boolean',
            stem: '公开转私有权限校验题',
            answer: 'A',
            difficulty: 1,
          },
        ],
      });
    expect(addQ.status).toBe(201);

    // 1. memberToken 通过公开广场「加入共享学习」(via = 'subscribe')
    const subRes = await request(app)
      .post(`/api/banks/${pubBankId}/subscribe`)
      .set('Authorization', `Bearer ${memberToken}`)
      .send({});
    expect(subRes.status).toBe(200);
    expect(subRes.body.subscribed).toBe(true);

    // 2. 创建一个额外被作者定向私密授权的用户，验证其不受公开转私有影响
    const invitedReg = await request(app).post('/api/auth/register').send({
      username: 'priv_invited_user',
      email: 'priv_invited@example.com',
      password: 'Password123',
      nickname: '受邀成员',
    });
    expect(invitedReg.status).toBe(201);
    const invitedToken = invitedReg.body.token as string;
    const invitedId = invitedReg.body.user.id as string;

    const directShareRes = await request(app)
      .post(`/api/banks/${pubBankId}/shares`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ account: 'priv_invited_user', role: 'viewer' });
    expect(directShareRes.status).toBe(201);

    // 公开时双方均可打开详情与获取练习题
    const memberBefore = await request(app)
      .get(`/api/banks/${pubBankId}`)
      .set('Authorization', `Bearer ${memberToken}`);
    expect(memberBefore.status).toBe(200);
    const qId = memberBefore.body.questions[0].id as string;

    const pracBefore = await request(app)
      .get(`/api/practice/session?bankId=${pubBankId}`)
      .set('Authorization', `Bearer ${memberToken}`);
    expect(pracBefore.status).toBe(200);
    expect(pracBefore.body.questions).toHaveLength(1);

    // 3. 作者将题库转为私有
    const toPrivRes = await request(app)
      .put(`/api/banks/${pubBankId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ visibility: 'private' });
    expect(toPrivRes.status).toBe(200);

    // 4. 此前通过「加入共享学习」加入的 memberToken 立即无法打开、无法从共享列表看到、无法刷题/答题
    const memberAfterDetail = await request(app)
      .get(`/api/banks/${pubBankId}`)
      .set('Authorization', `Bearer ${memberToken}`);
    expect(memberAfterDetail.status).toBe(404);

    const memberSharedList = await request(app)
      .get('/api/banks?scope=shared')
      .set('Authorization', `Bearer ${memberToken}`);
    expect(memberSharedList.status).toBe(200);
    expect(
      (memberSharedList.body.banks as Array<{ id: string }>).some((b) => b.id === pubBankId)
    ).toBe(false);

    const memberAfterSession = await request(app)
      .get(`/api/practice/session?bankId=${pubBankId}`)
      .set('Authorization', `Bearer ${memberToken}`);
    expect(memberAfterSession.status).toBe(200);
    expect(memberAfterSession.body.questions).toHaveLength(0);

    const memberAfterPrac = await request(app)
      .post('/api/practice/answer')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({ questionId: qId, answer: 'A' });
    expect(memberAfterPrac.status).toBe(404);

    // 5. 定向私密授权的 invitedUser 仍可正常访问与查看题库，但只读禁止导出与克隆
    const invitedAfter = await request(app)
      .get(`/api/banks/${pubBankId}`)
      .set('Authorization', `Bearer ${invitedToken}`);
    expect(invitedAfter.status).toBe(200);
    expect(invitedAfter.body.bank.canClone).toBe(false);
    expect(invitedAfter.body.bank.canExport).toBe(false);

    // 清理测试账号授权（可选）
    await db.query('DELETE FROM bank_shares WHERE bank_id = $1 AND user_id = $2', [
      pubBankId,
      invitedId,
    ]);
  });

  it('BGE-M3 语义向量配置、全站索引、语义搜题、相似真题举一反三、薄弱知识点聚类与 AI RAG 解析增强全链路正常', async () => {
    const {
      rebuildAllEmbeddings,
      setEmbeddingRunnerForTesting,
    } = await import('../src/server/services/embeddings.js');
    const { setChatCompletionRunnerForTesting } = await import(
      '../src/server/services/deepseek.js'
    );

    // 确定性主题语义向量生成器：第0维=TCP网络主题，第1维=SQL数据库主题，第2维=未授权私有库主题
    const makeVec = (text: string): number[] => {
      const lower = text.toLowerCase();
      if (lower.includes('syn') || lower.includes('握手') || lower.includes('传输控制') || lower.includes('tcp')) {
        return [0.96, 0.08, 0.02, 0.26];
      }
      if (lower.includes('mvcc') || lower.includes('postgres') || lower.includes('事务') || lower.includes('数据库')) {
        return [0.08, 0.96, 0.04, 0.26];
      }
      return [0.1, 0.1, 0.95, 0.28];
    };

    setEmbeddingRunnerForTesting(async ({ inputs }) => inputs.map(makeVec));

    try {
      // 1. 管理员配置并启用 BGE-M3（普通成员禁止访问）
      const memberDenyCfg = await request(app)
        .get('/api/admin/embedding-config')
        .set('Authorization', `Bearer ${memberToken}`);
      expect(memberDenyCfg.status).toBe(403);

      const saveCfg = await request(app)
        .put('/api/admin/embedding-config')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          enabled: true,
          baseUrl: 'http://127.0.0.1:8788/v1',
          model: 'bge-m3',
          apiKey: 'test-bge-secret-key',
        });
      expect(saveCfg.status).toBe(200);
      expect(saveCfg.body.config.enabled).toBe(true);
      expect(saveCfg.body.config.hasApiKey).toBe(true);

      const testCfg = await request(app)
        .post('/api/admin/embedding-config/test')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({});
      expect(testCfg.status).toBe(200);
      expect(testCfg.body.ok).toBe(true);
      expect(testCfg.body.dim).toBe(4);

      // 2. 创建公共题库与私有隔离题库
      const pubRes = await request(app)
        .post('/api/banks')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ title: 'BGE-M3 语义测试公开库', category: '计算机', visibility: 'public' });
      expect(pubRes.status).toBe(201);
      const pubBankId = pubRes.body.id as string;

      const privRes = await request(app)
        .post('/api/banks')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ title: 'BGE-M3 私有隔离题库', category: '机密', visibility: 'private' });
      expect(privRes.status).toBe(201);
      const privBankId = privRes.body.id as string;

      const pubBatch = await request(app)
        .post(`/api/banks/${pubBankId}/questions/batch`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          questions: [
            {
              type: 'single',
              stem: '传输控制协议建立连接时为何采用三次交换报文（SYN/ACK）机制？',
              options: [
                { key: 'A', content: '确认双方收发能力正常' },
                { key: 'B', content: '加快磁盘顺序写入' },
              ],
              answer: 'A',
              explanation: 'SYN 报文与 ACK 确认保证双向序列号同步，避免失效连接请求引起资源浪费。',
              chapterTitle: '网络协议精讲',
              difficulty: 3,
            },
            {
              type: 'boolean',
              stem: '建立可靠流式传输连接时，SYN 标志位在首次报文中置为 1。',
              answer: 'A',
              explanation: '传输控制协议首包 SYN=1。',
              chapterTitle: '网络协议精讲',
              difficulty: 2,
            },
            {
              type: 'single',
              stem: '待解析新题：为何建立网络传输连接不能只握手两次？',
              options: [
                { key: 'A', content: '无法防止历史失效 SYN 报文导致服务端单方面分配资源' },
                { key: 'B', content: '与网络层无关' },
              ],
              answer: 'A',
              explanation: '',
              chapterTitle: '网络协议精讲',
              difficulty: 3,
            },
            {
              type: 'boolean',
              stem: 'PostgreSQL MVCC 多版本并发控制允许读写互不阻塞。',
              answer: 'A',
              explanation: '数据库快照隔离通过版本链实现读写分离。',
              chapterTitle: '数据库内核',
              difficulty: 3,
            },
          ],
        });
      expect(pubBatch.status).toBe(201);

      const privBatch = await request(app)
        .post(`/api/banks/${privBankId}/questions/batch`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          questions: [
            {
              type: 'boolean',
              stem: '私有隔离题：TCP 拥塞窗口初始化参数规范。',
              answer: 'A',
              chapterTitle: '私有网络',
              difficulty: 2,
            },
          ],
        });
      expect(privBatch.status).toBe(201);

      // 重建向量索引（同步等待完成以保证后续测试确定性）
      const rebuilt = await rebuildAllEmbeddings(db, { force: true });
      expect(rebuilt.indexed).toBeGreaterThanOrEqual(5);

      const idxStatusRes = await request(app)
        .get('/api/admin/embedding-index/status')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(idxStatusRes.status).toBe(200);
      expect(idxStatusRes.body.status.indexedQuestions).toBeGreaterThanOrEqual(5);

      // 3. 语义搜题：搜 “TCP三次握手” 能召回不含该字面串的 “传输控制协议建立连接...”，且绝不泄露私有隔离题给 memberToken
      const semSearchRes = await request(app)
        .get(`/api/practice/search?q=${encodeURIComponent('TCP三次握手')}&mode=hybrid`)
        .set('Authorization', `Bearer ${memberToken}`);
      expect(semSearchRes.status).toBe(200);
      expect(semSearchRes.body.semanticAvailable).toBe(true);
      const searchItems = semSearchRes.body.items as Array<{
        id: string;
        stem: string;
        bankId: string;
        similarityScore?: number;
      }>;
      expect(searchItems.some((x) => x.stem.includes('三次交换报文'))).toBe(true);
      expect(searchItems.some((x) => x.bankId === privBankId)).toBe(false);

      const detailRes = await request(app)
        .get(`/api/banks/${pubBankId}`)
        .set('Authorization', `Bearer ${memberToken}`);
      const qs = detailRes.body.questions as Array<{ id: string; stem: string }>;
      const targetTcpQ = qs.find((x) => x.stem.includes('为何建立网络传输连接不能只握手两次'))!;
      const mvccQ = qs.find((x) => x.stem.includes('MVCC'))!;

      // 4. 举一反三库内相似真题推荐
      const simRes = await request(app)
        .get(`/api/practice/similar/${targetTcpQ.id}?limit=3`)
        .set('Authorization', `Bearer ${memberToken}`);
      expect(simRes.status).toBe(200);
      expect(simRes.body.modeUsed).toBe('semantic');
      expect((simRes.body.items as Array<{ stem: string }>).length).toBeGreaterThanOrEqual(1);
      expect(simRes.body.items[0].stem).not.toContain('MVCC');

      // 5. 错题语义薄弱知识点聚类 & 按 questionIds 专攻练习
      await request(app)
        .post('/api/practice/answer')
        .set('Authorization', `Bearer ${memberToken}`)
        .send({ questionId: targetTcpQ.id, answer: 'B' });
      await request(app)
        .post('/api/practice/answer')
        .set('Authorization', `Bearer ${memberToken}`)
        .send({ questionId: mvccQ.id, answer: 'B' });

      const clusterRes = await request(app)
        .get('/api/practice/weakness-clusters')
        .set('Authorization', `Bearer ${memberToken}`);
      expect(clusterRes.status).toBe(200);
      expect(clusterRes.body.semanticAvailable).toBe(true);
      const clusters = clusterRes.body.clusters as Array<{
        label: string;
        questionIds: string[];
      }>;
      expect(clusters.length).toBeGreaterThanOrEqual(2);

      const focusedSession = await request(app)
        .get(`/api/practice/session?bankId=all&mode=sequential&questionIds=${targetTcpQ.id}`)
        .set('Authorization', `Bearer ${memberToken}`);
      expect(focusedSession.status).toBe(200);
      expect(focusedSession.body.questions).toHaveLength(1);
      expect(focusedSession.body.questions[0].id).toBe(targetTcpQ.id);

      // 6. AI 深度讲题 RAG：确认带参考解析注入到 Prompt 并返回 ragUsed: true
      await request(app)
        .put('/api/auth/admin/ai-config')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          baseUrl: 'https://api.deepseek.com/v1',
          apiKey: 'sk-test-rag-key',
          model: 'deepseek-chat',
        });

      let capturedPrompt = '';
      setChatCompletionRunnerForTesting(async (_cfg, messages) => {
        capturedPrompt = messages.map((m) => m.content).join('\n');
        return {
          content: JSON.stringify({
            keyPoint: 'TCP 三次握手防历史失效连接',
            analysis: '### 正确答案解析\n确认双向初始序列号。',
            mnemonic: '三握定双向，防旧SYN',
          }),
          usage: { promptTokens: 120, completionTokens: 45, totalTokens: 165 },
        };
      });

      const ragExplainRes = await request(app)
        .post('/api/ai/explain')
        .set('Authorization', `Bearer ${memberToken}`)
        .send({ questionId: targetTcpQ.id });
      expect(ragExplainRes.status).toBe(200);
      expect(ragExplainRes.body.ragUsed).toBe(true);
      expect(ragExplainRes.body.ragReferencesCount).toBeGreaterThanOrEqual(1);
      expect(capturedPrompt).toContain('BGE-M3 语义检索');
      expect(capturedPrompt).toContain('双向序列号同步');
    } finally {
      setChatCompletionRunnerForTesting(null);
      setEmbeddingRunnerForTesting(null);
    }
  });

  it('适配含图/非标准排版 PDF：无冒号答案、括号选项、多空编号、讲义过滤与真实 34 页 PDF 冒烟', async () => {
    const sampleText = [
      '第一章 机器学习概述',
      '1. 预测明天的气温属于？',
      'A. 分类问题 B. 回归问题',
      '答案 B',
      '2. 预测是否胜诉属于？',
      'A. 分类问题 B. 回归问题',
      '答 案 A',
      '3. 下列哪些属于监督学习？',
      'A. 聚类',
      'B. 回归',
      'C. 分类',
      '答案 C D',
      '4. 概率题：',
      'A P(y=1|x;θ)=0.6；B P(y=0|x;θ)=0.4',
      'C. P(y=1|x;θ)=0.4；D. P(y=0|x;θ)=0.6',
      '答案 C D',
      '5. （多选）下列说法正确的是？',
      '(A) 选项一 (B) 选项二',
      '（C）选项三 （D）选项四',
      '答案：A,C',
      '6. 以下哪张图描述了决策边界？',
      '![题图](/api/media/img-a)',
      '![题图](/api/media/img-b)',
      '![题图](/api/media/img-c)',
      '![题图](/api/media/img-d)',
      'A B C D',
      '答案 B',
      '7. 写出正则化逻辑回归代价函数',
      'J(θ)=____(1)____',
      '答案：',
      '![题图](/api/media/ans-eq)',
      '8. 交叉检验',
      '![题图](/api/media/cross-val)',
      '9.',
      '![题图](/api/media/sklearn-note)',
      '重要参数：criterion 决定不纯度的计算方法',
      '1) entropy',
      '2) gini',
      '10. 逻辑回归模型',
      '当正则化强度增大（即 C 逐渐变____(1)____），____(2)____压缩为 0，____(3)____不会取到 0，默认____(4)____',
      '答案：小L1，L2，L2',
    ].join('\n');

    const drafts = parseStructuredText(sampleText);
    // Q9 pure lecture note must be filtered, Q10 (with blanks + answer) must remain
    expect(drafts.length).toBe(9);
    expect(drafts.find((d) => d.stem.includes('criterion 决定不纯度'))).toBeUndefined();

    // Q1..Q3 colon-less answers
    expect(drafts[0].type).toBe('single');
    expect(drafts[0].answer).toBe('B');
    expect(drafts[1].answer).toBe('A');
    expect(drafts[2].type).toBe('multiple');
    expect(drafts[2].answer).toBe('CD');

    // Q4 `A ...；B ...` inline options
    expect(drafts[3].options.length).toBe(4);
    expect(drafts[3].answer).toBe('CD');

    // Q5 parenthesized `(A)` & `（C）` options + multiple
    expect(drafts[4].type).toBe('multiple');
    expect(drafts[4].options.map((o) => o.key)).toEqual(['A', 'B', 'C', 'D']);
    expect(drafts[4].answer).toBe('AC');

    // Q6 image-grid `A B C D` binding
    expect(drafts[5].type).toBe('single');
    expect(drafts[5].options.map((o) => o.content)).toEqual([
      '![题图](/api/media/img-a)',
      '![题图](/api/media/img-b)',
      '![题图](/api/media/img-c)',
      '![题图](/api/media/img-d)',
    ]);
    expect(drafts[5].answer).toBe('B');

    // Q7 image-only answer -> short
    expect(drafts[6].type).toBe('short');
    expect(drafts[6].answer).toContain('/api/media/ans-eq');

    // Q8 trailing solution screenshot separation
    expect(drafts[7].type).toBe('short');
    expect(drafts[7].stem).toBe('交叉检验');
    expect(drafts[7].answer).toContain('/api/media/cross-val');

    // Q10 kept with 4 normalized blanks
    expect(drafts[8].type).toBe('fill');
    expect(drafts[8].answer).toBe('小|L1|L2|L2');

    // Multi-blank slot splitter edge cases
    expect(splitFillAnswerSlots('小 L1，L2，L2', 4)).toEqual(['小', 'L1', 'L2', 'L2']);
    expect(splitFillAnswerSlots('小L1，L2，L2', 4)).toEqual(['小', 'L1', 'L2', 'L2']);
    expect(splitFillAnswerSlots('(1) a ; (2) b\nc ; (3) d', 3)).toEqual(['a', 'b c', 'd']);
    expect(splitFillAnswerSlots('（5，（16，31），（54，199））', 1)).toEqual([
      '（5，（16，31），（54，199））',
    ]);

    // Real PDF smoke test (runs when PRISMQ_SAMPLE_PDF_PATH is provided and exists)
    const realPdfPath = (process.env.PRISMQ_SAMPLE_PDF_PATH || '').trim();
    if (realPdfPath && fs.existsSync(realPdfPath)) {
      const pdfBuf = fs.readFileSync(realPdfPath);
      const shaMap = new Map<string, string>();
      let seq = 0;
      const parsed = await parsePdfDocumentBuffer(pdfBuf, '', {
        imageStore: async ({ buffer, contentType, altText }) => {
          const sha = crypto.createHash('sha256').update(buffer).digest('hex');
          let url = shaMap.get(sha);
          if (!url) {
            seq += 1;
            url = `/api/media/test-pdf-${seq}`;
            shaMap.set(sha, url);
          }
          return {
            id: `test-pdf-${seq}`,
            url,
            mimeType: contentType || 'image/png',
            width: buffer.readUInt32BE(16),
            height: buffer.readUInt32BE(20),
            altText: altText || '题图',
          };
        },
      });
      const chapters = new Set(parsed.drafts.map((d) => d.chapterTitle).filter(Boolean));
      const validDrafts = parsed.drafts.filter((d) => d.errors.length === 0);
      const screenshotOptionDrafts = parsed.drafts.filter((d) => d.tags.includes('截图选项'));
      expect(chapters.size).toBe(8);
      expect(parsed.drafts.length).toBeGreaterThanOrEqual(55);
      expect(parsed.extractedImages.length).toBeGreaterThanOrEqual(60);
      expect(validDrafts.length).toBeGreaterThanOrEqual(50);
      expect(screenshotOptionDrafts.length).toBe(14);
    }
  }, 30000);

  it('导题决策者-执行者双模型架构：配置脱敏、权限隔离、三阶段规划/抽取/终审、降级容错与修题分流', async () => {
    // 1. 管理员配置系统双模型（决策者强模型 + 执行者实惠模型），验证保存与脱敏
    const putSys = await request(app)
      .put('/api/auth/admin/ai-config')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: 'sk-main-secret-1111',
        model: 'deepseek-chat',
        allowMemberUseSystemKey: true,
        enableImportPlannerExecutor: true,
        importPlanner: {
          model: 'deepseek-reasoner',
          baseUrl: 'https://api.deepseek.com/v1',
          apiKey: 'sk-planner-secret-2222',
        },
        importExecutor: {
          model: 'deepseek-v4.1-flash',
        },
      });
    expect(putSys.status).toBe(200);
    expect(putSys.body.aiConfig.enableImportPlannerExecutor).toBe(true);
    expect(putSys.body.aiConfig.dualModelConfigured).toBe(true);
    expect(putSys.body.aiConfig.importPlanner.apiKey).toContain('****');
    expect(putSys.body.aiConfig.importPlanner.apiKey).not.toContain('planner-secret');

    // 重新提交脱敏 Key 时应保留既有真实 Key
    const putKeep = await request(app)
      .put('/api/auth/admin/ai-config')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: putSys.body.aiConfig.apiKey,
        model: 'deepseek-chat',
        enableImportPlannerExecutor: true,
        importPlanner: {
          model: 'deepseek-reasoner',
          baseUrl: 'https://api.deepseek.com/v1',
          apiKey: putSys.body.aiConfig.importPlanner.apiKey,
        },
        importExecutor: {
          model: 'deepseek-v4.1-flash',
        },
      });
    expect(putKeep.status).toBe(200);
    expect(putKeep.body.aiConfig.importPlanner.apiKey).toContain('****');

    // 2. 普通成员（未配个人 Key）只可见 dualModelImportAvailable: true，严禁泄露上游模型名或 Key
    const clearMemberAi = await request(app)
      .put('/api/auth/settings')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({ clearPersonalAiKey: true });
    expect(clearMemberAi.status).toBe(200);
    const sysMemberToken = memberToken;
    const memberMe = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${sysMemberToken}`);
    expect(memberMe.status).toBe(200);
    expect(memberMe.body.user.hasPersonalAiKey).toBe(false);
    expect(memberMe.body.user.dualModelImportAvailable).toBe(true);
    expect(JSON.stringify(memberMe.body.user)).not.toContain('deepseek-reasoner');
    expect(JSON.stringify(memberMe.body.user)).not.toContain('deepseek-v4.1-flash');

    const callTrace: Array<{ model: string; prompt: string }> = [];
    try {
      // 3. 验证三阶段：有错题时触发 Phase 1 (Planner) -> Phase 2 (Executor) -> Phase 3 (Planner 仅修错题)
      setChatCompletionRunnerForTesting(async (cfg, messages) => {
        const joined = messages.map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n');
        callTrace.push({ model: cfg.model, prompt: joined });

        if (joined.includes('总规划师')) {
          return {
            content: JSON.stringify({
              documentProfile: '机器学习混合试卷（含讲义干扰与缺答案题）',
              recommendedChunkSize: 1600,
              chapterStructure: ['第一章 概论'],
              skipPatterns: ['跳过重要参数讲义说明'],
              questionBoundaryRule: '按 1./2. 切题',
              answerMappingRule: '提取行尾答案',
              typeInferenceRule: '多选项为 single',
              specialDirectives: ['保留所有 ![题图] 标记'],
              needPlannerReview: true,
            }),
            usage: { promptTokens: 200, completionTokens: 90, totalTokens: 290 },
          };
        }

        if (joined.includes('待清洗转换的文本块')) {
          return {
            content: JSON.stringify({
              schemaVersion: 'kaoshibao.qbank.v1',
              questions: [
                {
                  sourceNumber: 1,
                  type: 'single',
                  stem: 'HTTP 默认端口是？',
                  options: [
                    { key: 'A', content: '80' },
                    { key: 'B', content: '443' },
                  ],
                  answer: 'A',
                  explanation: 'HTTP 使用 80 端口',
                  chapterTitle: '第一章 概论',
                },
                {
                  sourceNumber: 2,
                  type: 'single',
                  stem: 'HTTPS 默认端口是？',
                  options: [
                    { key: 'A', content: '80' },
                    { key: 'B', content: '443' },
                  ],
                  answer: '', // 故意留空，验证仅这道错题触发 Phase 3 决策者终审
                  explanation: '',
                  chapterTitle: '第一章 概论',
                },
              ],
            }),
            usage: { promptTokens: 500, completionTokens: 220, totalTokens: 720 },
          };
        }

        // Phase 3: 决策者终审修复
        return {
          content: JSON.stringify({
            repaired: [
              {
                index: 1,
                type: 'single',
                stem: 'HTTPS 默认端口是？',
                options: [
                  { key: 'A', content: '80' },
                  { key: 'B', content: '443' },
                ],
                answer: 'B',
                explanation: 'HTTPS 默认使用 443 端口',
              },
            ],
          }),
          usage: { promptTokens: 180, completionTokens: 80, totalTokens: 260 },
        };
      });

      const extractRes = await request(app)
        .post('/api/ai/extract')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          rawText: '第一章 概论\n1. HTTP 默认端口是？\nA. 80 B. 443 答案：A\n2. HTTPS 默认端口是？\nA. 80 B. 443',
          autoGenerateExplanation: true,
        });

      expect(extractRes.status).toBe(200);
      expect(extractRes.body.modelUsed).toContain('deepseek-reasoner');
      expect(extractRes.body.modelUsed).toContain('deepseek-v4.1-flash');
      expect(extractRes.body.dualModel.enabled).toBe(true);
      expect(extractRes.body.dualModel.plannerCalls).toBe(2); // 规划 1 次 + 终审 1 次
      expect(extractRes.body.dualModel.executorCalls).toBe(1);
      expect(extractRes.body.dualModel.reviewedCount).toBe(1);
      expect(extractRes.body.dualModel.plannerTokens).toBe(550);
      expect(extractRes.body.dualModel.executorTokens).toBe(720);
      expect(extractRes.body.summary.validCount).toBe(2);
      expect(extractRes.body.drafts[1].answer).toBe('B');

      // 确认执行者 Prompt 注入了决策者规划方案
      const executorCall = callTrace.find((c) => c.prompt.includes('待清洗转换的文本块'));
      expect(executorCall?.model).toBe('deepseek-v4.1-flash');
      expect(executorCall?.prompt).toContain('决策者制定的本文档抽取方案');
      expect(executorCall?.prompt).toContain('跳过重要参数讲义说明');
      // 确认终审仅送了报错题 Q2 给决策者
      const reviewCall = callTrace.find((c) => c.prompt.includes('待修复试题列表'));
      expect(reviewCall?.model).toBe('deepseek-reasoner');
      expect(reviewCall?.prompt).toContain('HTTPS 默认端口是');
      expect(reviewCall?.prompt).not.toContain('HTTP 默认端口是');

      // 普通成员调用接口：模型名应脱敏
      const memberExtract = await request(app)
        .post('/api/ai/extract')
        .set('Authorization', `Bearer ${sysMemberToken}`)
        .send({ rawText: '1. HTTP 默认端口是？\nA. 80 B. 443 答案：A' });
      expect(memberExtract.status).toBe(200);
      expect(memberExtract.body.modelUsed).toBe('系统双模型协作');
      expect(memberExtract.body.dualModel.plannerModel).toBe('系统决策者模型');
      expect(memberExtract.body.dualModel.executorModel).toBe('系统执行者模型');

      // 4. 验证无错题时跳过 Phase 3（Planner 仅调用 1 次）
      callTrace.length = 0;
      setChatCompletionRunnerForTesting(async (cfg, messages) => {
        const joined = messages.map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n');
        callTrace.push({ model: cfg.model, prompt: joined });
        if (joined.includes('总规划师')) {
          return {
            content: JSON.stringify({
              documentProfile: '规范单选试卷',
              recommendedChunkSize: 2400,
              chapterStructure: [],
              skipPatterns: [],
              questionBoundaryRule: '按题号',
              answerMappingRule: '内联答案',
              typeInferenceRule: 'single',
              specialDirectives: [],
              needPlannerReview: true,
            }),
          };
        }
        return {
          content: JSON.stringify({
            schemaVersion: 'kaoshibao.qbank.v1',
            questions: [
              {
                sourceNumber: 1,
                type: 'single',
                stem: 'SSH 默认端口是？',
                options: [
                  { key: 'A', content: '22' },
                  { key: 'B', content: '21' },
                ],
                answer: 'A',
                explanation: 'SSH 默认 22',
              },
            ],
          }),
        };
      });
      const cleanRes = await aiExtractQuestionsFromText(
        { baseUrl: 'https://api.deepseek.com/v1', apiKey: 'k', model: 'deepseek-chat', source: 'system' },
        '1. SSH 默认端口是？ A. 22 B. 21 答案：A',
        {
          usePlannerExecutor: true,
          plannerConfig: { baseUrl: 'https://api.deepseek.com/v1', apiKey: 'k', model: 'planner-pro', source: 'system' },
          executorConfig: { baseUrl: 'https://api.deepseek.com/v1', apiKey: 'k', model: 'executor-lite', source: 'system' },
        }
      );
      expect(cleanRes.dualModel?.plannerCalls).toBe(1);
      expect(cleanRes.dualModel?.executorCalls).toBe(1);
      expect(cleanRes.dualModel?.reviewedCount).toBe(0);

      // 5. 验证决策者规划异常时安全降级回执行者，不中断导题
      setChatCompletionRunnerForTesting(async (cfg, messages) => {
        const joined = messages.map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n');
        if (joined.includes('总规划师')) {
          throw new Error('planner timeout');
        }
        return {
          content: JSON.stringify({
            schemaVersion: 'kaoshibao.qbank.v1',
            questions: [
              {
                sourceNumber: 1,
                type: 'boolean',
                stem: 'TCP 是面向连接的协议。',
                options: [
                  { key: 'A', content: '正确' },
                  { key: 'B', content: '错误' },
                ],
                answer: 'A',
                explanation: 'TCP 需三次握手',
              },
            ],
          }),
        };
      });
      const fallbackRes = await aiExtractQuestionsFromText(
        { baseUrl: 'https://api.deepseek.com/v1', apiKey: 'k', model: 'deepseek-chat', source: 'system' },
        '1. TCP 是面向连接的协议。 答案：正确',
        {
          usePlannerExecutor: true,
          plannerConfig: { baseUrl: 'https://api.deepseek.com/v1', apiKey: 'k', model: 'planner-pro', source: 'system' },
          executorConfig: { baseUrl: 'https://api.deepseek.com/v1', apiKey: 'k', model: 'executor-lite', source: 'system' },
        }
      );
      expect(fallbackRes.drafts.length).toBe(1);
      expect(fallbackRes.dualModel?.plan?.fallbackReason).toContain('planner timeout');
      expect(fallbackRes.dualModel?.plannerCalls).toBe(0);
      expect(fallbackRes.dualModel?.executorCalls).toBe(1);

      // 6. 验证 aiRepairQuestions 双模型分流（报错题 -> Planner，仅缺解析合格题 -> Executor）
      const repairCalls: Array<{ model: string; prompt: string }> = [];
      setChatCompletionRunnerForTesting(async (cfg, messages) => {
        const joined = messages.map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n');
        repairCalls.push({ model: cfg.model, prompt: joined });
        if (cfg.model === 'planner-pro') {
          return {
            content: JSON.stringify({
              repaired: [
                {
                  index: 0,
                  type: 'single',
                  stem: '缺答案的题',
                  options: [{ key: 'A', content: '对' }, { key: 'B', content: '错' }],
                  answer: 'A',
                  explanation: '强模型推导解析',
                },
              ],
            }),
          };
        }
        return {
          content: JSON.stringify({
            repaired: [
              {
                index: 1,
                type: 'single',
                stem: '仅缺解析的题',
                options: [{ key: 'A', content: '对' }, { key: 'B', content: '错' }],
                answer: 'B',
                explanation: '实惠模型补解析',
              },
            ],
          }),
        };
      });
      const mixedDrafts = validateDraftBatch([
        {
          type: 'single',
          stem: '缺答案的题',
          options: [{ key: 'A', content: '对' }, { key: 'B', content: '错' }],
          answer: '',
          explanation: '',
        },
        {
          type: 'single',
          stem: '仅缺解析的题',
          options: [{ key: 'A', content: '对' }, { key: 'B', content: '错' }],
          answer: 'B',
          explanation: '',
        },
      ]).drafts;
      const repairedRes = await aiRepairQuestions(
        { baseUrl: 'https://api.deepseek.com/v1', apiKey: 'k', model: 'deepseek-chat', source: 'system' },
        mixedDrafts,
        {
          plannerConfig: { baseUrl: 'https://api.deepseek.com/v1', apiKey: 'k', model: 'planner-pro', source: 'system' },
          executorConfig: { baseUrl: 'https://api.deepseek.com/v1', apiKey: 'k', model: 'executor-lite', source: 'system' },
        }
      );
      expect(repairedRes.plannerCalls).toBe(1);
      expect(repairedRes.executorCalls).toBe(1);
      expect(repairCalls.find((c) => c.model === 'planner-pro')?.prompt).toContain('缺答案的题');
      expect(repairCalls.find((c) => c.model === 'executor-lite')?.prompt).toContain('仅缺解析的题');
      expect(repairedRes.summary.validCount).toBe(2);
    } finally {
      setChatCompletionRunnerForTesting(null);
    }
  });

  it('文档泛化加固与面向用户脱敏：非标表头、英文 Answer Key、区间答案、超星脏复制、Markdown/代码隔离、纯讲义防误提与视觉分流脱敏', async () => {
    // 1. 公考年份前缀
    const civil = parseStructuredText(
      `第 1 页 共 3 页\n内部资料严禁外传\n（2024年国考）1、下列不属于物权的是？（  B  ）\nA. 所有权\nB. 债权\nC. 用益物权\nD. 担保物权\n【解析】债权属于请求权。`
    );
    expect(civil.length).toBe(1);
    expect(civil[0].answer).toBe('B');

    // 2. 共用题干 + 区间紧凑答案
    const shared = parseStructuredText(
      `综合测验\n（1~2题共用题干）患者男，62岁，突发胸痛。\n1. 最可能诊断？\nA、心梗 B、心包炎\n2. 首选治疗？\nA、PCI B、观察\n参考答案：\n1-2: AA`
    );
    expect(shared.length).toBe(2);
    expect(shared[0].stem).toContain('62岁');
    expect(shared[1].stem).toContain('62岁');
    expect(shared[0].answer).toBe('A');
    expect(shared[1].answer).toBe('A');

    // 3. 英文试卷小写选项 + True/False + Answer Key
    const eng = parseStructuredText(
      `Part I Multiple Choice\n1. Default HTTPS port?\na) 80\nb) 443\nc) 22\nPart II True or False\n2. TCP is connection-oriented.\nAnswer Key\n1. B\n2. True`
    );
    expect(eng.length).toBe(2);
    expect(eng[0].type).toBe('single');
    expect(eng[0].options.length).toBe(3);
    expect(eng[0].answer).toBe('B');
    expect(eng[1].type).toBe('boolean');
    expect(eng[1].answer).toBe('A');

    // 4. 超星学习通脏复制（我的答案 vs 正确答案 + 第一空/第二空 + 得分）
    const cx = parseStructuredText(
      `1. (单选题, 2.0分) OSI 负责端到端传输的是？\nA. 网络层\nB. 传输层\n我的答案: A  正确答案: B  得分: 0.0分\nAI解析：传输层提供端到端服务。\n2. (填空题, 4.0分) 可靠协议是____，轻量协议是____。\n我的答案: 第一空: IP 第二空: UDP\n正确答案: 第一空: TCP 第二空: UDP\n得分: 2.0分`
    );
    expect(cx.length).toBe(2);
    expect(cx[0].type).toBe('single');
    expect(cx[0].answer).toBe('B');
    expect(cx[0].explanation).toContain('传输层');
    expect(cx[1].type).toBe('fill');
    expect(cx[1].answer).toBe('TCP|UDP');

    // 5. Markdown 面试题库（### 1. + - [x] + <details> + 代码围栏隔离）
    const md = parseStructuredText(
      `# 面试题\n### 1. 以下代码输出？\n\`\`\`js\n// 1. 假题干\nconsole.log("A. 假选项");\n\`\`\`\n- [x] A. 假选项\n- [ ] B. 无\n### 2. MySQL 默认隔离级别？\nA. RU\nB. RC\nC. RR\n<details><summary>查看答案</summary>答案：C</details>\n### 3. 容器优势？\n- [x] A. 轻量\n- [ ] B. 笨重\n- [x] C. 可移植`
    );
    expect(md.length).toBe(3);
    expect(md[0].type).toBe('single');
    expect(md[0].answer).toBe('A');
    expect(md[0].options.length).toBe(2);
    expect(md[1].answer).toBe('C');
    expect(md[2].type).toBe('multiple');
    expect(md[2].answer).toBe('AC');

    // 6. 非标列名 Word 表格 & Excel（题面 / 题目内容 / 标答）
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.aoa_to_sheet([
        ['试题类型', '题面', '选项1', '选项2', '标答'],
        ['单选', 'Linux 根目录？', '~', '/', 'B'],
      ]),
      '基础'
    );
    const xlsxBuf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    const excelDrafts = parseSpreadsheetBuffer(xlsxBuf, '.xlsx');
    expect(excelDrafts.length).toBe(1);
    expect(excelDrafts[0].answer).toBe('B');

    const tblDrafts = parseWordTablesFromHtml(
      `<table><tr><th>题目内容</th><th>A</th><th>B</th><th>标答</th></tr><tr><td>Python 定义函数？</td><td>fn</td><td>def</td><td>B</td></tr></table>`
    );
    expect(tblDrafts.length).toBe(1);
    expect(tblDrafts[0].answer).toBe('B');

    // 7. 纯讲义大纲防误提 & 数学表格不误包 python
    const lecture = parseStructuredText(
      `# 第三章 概述\n## 3.1 监督学习\n监督学习是指从有标签数据中学习映射函数的过程。\n## 3.2 无监督学习\n无监督学习处理无标签数据，典型算法有 PCA。`
    );
    expect(lecture.length).toBe(0);

    const mathTable = parseStructuredText(
      `1. 神经网络常用激活函数及其导数\nSigmoid h(z)=1/(1+exp(-z)) h'(z)=h(z)(1-h(z))\n答案：详见上表`
    );
    expect(mathTable.length).toBe(1);
    expect(mathTable[0].stem).not.toContain('```python');

    // 8. 视觉结果脱敏：普通用户不泄露模型名与上游错误细节；管理员保留
    const rawTriage = {
      totalImages: 3,
      embeddedCount: 1,
      ocrCount: 2,
      hybridCount: 0,
      modelUsed: 'kimi-k3.1-pro',
      fallbackNotice: 'upstream http://192.168.2.1:8788 failed with sk-secret',
    };
    const memberSafe = sanitizeImageTriageForRole(rawTriage, 'member');
    expect(memberSafe.modelUsed).toBeUndefined();
    expect(JSON.stringify(memberSafe)).not.toContain('kimi-k3.1-pro');
    expect(JSON.stringify(memberSafe)).not.toContain('192.168.2.1');
    expect(JSON.stringify(memberSafe)).not.toContain('sk-secret');
    expect(sanitizeImageTriageForRole(rawTriage, 'admin').modelUsed).toBe('kimi-k3.1-pro');

    // 9. 验证非管理员上传单图走 /api/import/extract-raw 时 modelUsed 脱敏
    const tinyPng = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64'
    );
    setAiVisionRunnerForTesting(async () => ({
      modelUsed: 'kimi-k3.1-pro',
      questions: [
        {
          imageMode: 'ocr',
          imageIndices: [],
          type: 'single',
          stem: '测试图片题？',
          options: [
            { key: 'A', content: '对的' },
            { key: 'B', content: '错的' },
          ],
          answer: 'A',
          explanation: '解析',
        },
      ],
    }));
    try {
      const memUpload = await request(app)
        .post('/api/import/extract-raw')
        .set('Authorization', `Bearer ${memberToken}`)
        .attach('file', tinyPng, { filename: 'q_test.png', contentType: 'image/png' });
      expect(memUpload.status).toBe(200);
      expect(memUpload.body.imageTriage.ocrCount).toBe(1);
      expect(memUpload.body.imageTriage.modelUsed).toBeUndefined();
      expect(JSON.stringify(memUpload.body.imageTriage)).not.toContain('kimi-k3.1-pro');

      const adminTriage = await autoTriageUploadedImport(db, {
        buffer: tinyPng,
        filename: 'q_test2.png',
        userId: undefined,
      });
      expect(adminTriage.imageTriage.modelUsed).toBe('kimi-k3.1-pro');
    } finally {
      setAiVisionRunnerForTesting(null);
    }
  });

  it('65. universal table parsing, word inner table conversion, green-dot neutralization, option batch vision, and parse-file sanitization', async () => {
    // 1. Markdown 管道表格（含对齐符与转义竖线）
    const mdSegs = parseRichSegments(
      `请看下表：\n| 激活函数 | 表达式 | 导数 |\n| :--- | :---: | ---: |\n| Sigmoid | 1/(1+e^-z) | s(1-s) |\n| ReLU | max(0, x) | x>0?1:0 |`
    );
    const mdTable = mdSegs.find((s) => s.type === 'table');
    expect(mdTable?.table?.headers).toEqual(['激活函数', '表达式', '导数']);
    expect(mdTable?.table?.alignments).toEqual(['left', 'center', 'right']);
    expect(mdTable?.table?.rows.length).toBe(2);

    // 2. TSV 制表符表格 & 不误判为代码块
    const tsvSegs = parseRichSegments(
      `ID\t年龄\t有工作\t有自己的房子\t类别\n1\t青年\t否\t否\t否\n2\t青年\t否\t否\t否\n3\t中年\t是\t是\t是`
    );
    expect(tsvSegs.some((s) => s.type === 'code')).toBe(false);
    const tsvTable = tsvSegs.find((s) => s.type === 'table');
    expect(tsvTable?.table?.headers.length).toBe(5);
    expect(tsvTable?.table?.rows.length).toBe(3);

    // 3. 空格对齐数据表格
    const spaceSegs = parseRichSegments(
      `根据下列贷款数据集计算信息增益：\nID 年龄 有工作 有自己的房子 类别\n1 青年 否 否 否\n2 青年 是 否 是\n3 中年 否 是 是`
    );
    const spaceTable = spaceSegs.find((s) => s.type === 'table');
    expect(spaceTable?.table?.headers).toEqual(['ID', '年龄', '有工作', '有自己的房子', '类别']);
    expect(spaceTable?.table?.rows.length).toBe(3);

    // 4. 防误判：普通选项行与英文散文不应被识别为表格
    const choiceSegs = parseRichSegments(
      `1. 请选择正确说法\nA. 第一项 正确 选项\nB. 第二项 错误 选项\nC. 第三项 未知 选项`
    );
    expect(choiceSegs.some((s) => s.type === 'table')).toBe(false);

    const proseSegs = parseRichSegments(
      `the quick brown fox jumps\nover every lazy sleeping dog\nwhile bright warm sunlight falls`
    );
    expect(proseSegs.some((s) => s.type === 'table')).toBe(false);

    // 5. Word 内嵌 HTML 表格转为标准 Markdown 管道表格（保留 < 比较符）
    const wordText = htmlToStructuredTextWithImages(
      `<p>1. 根据下表作答：</p><table><tr><th>算法</th><th>复杂度</th></tr><tr><td>二分</td><td>O(log n)</td></tr><tr><td>阈值</td><td>x &lt; 5</td></tr></table><p>答案：A</p>`
    );
    expect(wordText).toContain('| 算法 | 复杂度 |');
    expect(wordText).toContain('| --- | --- |');
    expect(wordText).toContain('x < 5');

    // 6. 绿点防剧透像素脱敏：脱敏后 detectOptionScreenshotFromRgba 必须返回 null
    const width = 160;
    const height = 80;
    const rgba = new Uint8Array(width * height * 4);
    rgba.fill(255); // 白色背景
    const drawBand = (y0: number, y1: number, isGreen: boolean) => {
      for (let y = y0; y <= y1; y += 1) {
        for (let x = 14; x <= 28; x += 1) {
          const o = (y * width + x) * 4;
          if (isGreen) {
            rgba[o] = 34;
            rgba[o + 1] = 197;
            rgba[o + 2] = 94;
          } else {
            rgba[o] = 120;
            rgba[o + 1] = 120;
            rgba[o + 2] = 120;
          }
          rgba[o + 3] = 255;
        }
      }
    };
    drawBand(10, 24, true);
    drawBand(42, 56, false);
    const beforeDet = detectOptionScreenshotFromRgba({ data: rgba, width, height });
    expect(beforeDet).toEqual({ optionCount: 2, answer: 'A' });
    const neutralized = neutralizeOptionScreenshotRgba({ data: rgba, width, height });
    const afterDet = detectOptionScreenshotFromRgba({ data: neutralized, width, height });
    expect(afterDet).toBeNull();
    // 原缓冲未遭修改
    expect(detectOptionScreenshotFromRgba({ data: rgba, width, height })).toEqual({
      optionCount: 2,
      answer: 'A',
    });

    // 7. 批量选项识别：/api/import/parse-file 成员响应必须脱敏 modelUsed
    const tinyPng = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64'
    );
    setAiVisionRunnerForTesting(async () => ({
      modelUsed: 'kimi-k3.1-pro',
      questions: [
        {
          imageMode: 'ocr',
          imageIndices: [],
          type: 'boolean',
          stem: 'Sigmoid激活函数可能会导致梯度消失；然而Tanh激活函数不会导致这个问题',
          options: [
            { key: 'A', content: '正确' },
            { key: 'B', content: '错误' },
          ],
          answer: 'B',
          explanation: 'Tanh 同样存在梯度消失问题。',
        },
      ],
    }));
    setAiOptionBatchRunnerForTesting(async ({ items }) => ({
      modelUsed: 'kimi-k3.1-pro',
      items: items.map((it) => ({
        itemIndex: it.itemIndex,
        imageMode: 'ocr',
        type: 'boolean',
        options: [
          { key: 'A', content: '正确' },
          { key: 'B', content: '错误' },
        ],
        answer: 'B',
      })),
    }));
    try {
      const memParseRes = await request(app)
        .post('/api/import/parse-file')
        .set('Authorization', `Bearer ${memberToken}`)
        .attach('file', tinyPng, { filename: 'q_batch_test.png', contentType: 'image/png' });
      expect(memParseRes.status).toBe(200);
      expect(memParseRes.body.imageTriage.modelUsed).toBeUndefined();
      expect(JSON.stringify(memParseRes.body.imageTriage)).not.toContain('kimi-k3.1-pro');
      expect(memParseRes.body.drafts[0].type).toBe('boolean');
      expect(memParseRes.body.drafts[0].answer).toBe('B');
    } finally {
      setAiVisionRunnerForTesting(null);
      setAiOptionBatchRunnerForTesting(null);
    }
  });

  it('66. nativeAccel C++17 / TS fallback parity and /api/health nativeAccel metadata', async () => {
    const status = getNativeCoreStatus();
    expect(typeof status.loaded).toBe('boolean');
    expect(typeof status.version).toBe('string');

    // 1. L2 normalization & cosine similarity
    const n1 = nativeNormalizeVectorL2([3, 4]);
    expect(Math.abs(n1[0] - 0.6)).toBeLessThan(1e-5);
    expect(Math.abs(n1[1] - 0.8)).toBeLessThan(1e-5);
    expect(Math.abs(nativeCosineSimilarityNormalized(n1, n1) - 1)).toBeLessThan(1e-5);
    expect(nativeCosineSimilarityNormalized(n1, new Float32Array([1]))).toBe(0);

    // 2. Batch cosine Top-K
    const toB64 = (arr: number[]) => {
      const f = nativeNormalizeVectorL2(arr);
      return Buffer.from(f.buffer, f.byteOffset, f.byteLength).toString('base64');
    };
    const cands = [toB64([1, 0]), toB64([0.6, 0.8]), toB64([0, 1]), ''];
    const topK = nativeBatchCosineTopK(nativeNormalizeVectorL2([1, 0]), cands, 0.5, 2);
    expect(topK.length).toBe(2);
    expect(topK[0].index).toBe(0);
    expect(Math.abs(topK[0].score - 1)).toBeLessThan(1e-5);
    expect(topK[1].index).toBe(1);
    expect(Math.abs(topK[1].score - 0.6)).toBeLessThan(1e-5);

    // 3. Greedy vector clustering
    const clusters = nativeClusterVectorsGreedy(
      [toB64([1, 0]), toB64([0.99, 0.14]), '', toB64([0, 1])],
      0.85
    );
    expect(clusters).toEqual([[0, 1], [3]]);

    // 4. RGBA screenshot detect / neutralize / PNG encode
    const width = 160;
    const height = 80;
    const rgba = new Uint8Array(width * height * 4);
    rgba.fill(255);
    const paint = (y0: number, y1: number, isGreen: boolean) => {
      for (let y = y0; y <= y1; y += 1) {
        for (let x = 14; x <= 28; x += 1) {
          const o = (y * width + x) * 4;
          rgba[o] = isGreen ? 34 : 120;
          rgba[o + 1] = isGreen ? 197 : 120;
          rgba[o + 2] = isGreen ? 94 : 120;
          rgba[o + 3] = 255;
        }
      }
    };
    paint(10, 24, true);
    paint(42, 56, false);

    const detBefore = nativeDetectOptionScreenshotFromRgba(rgba, width, height, () =>
      detectOptionScreenshotFromRgba({ data: rgba, width, height })
    );
    expect(detBefore).toEqual({ optionCount: 2, answer: 'A' });
    const safeRgba = nativeNeutralizeOptionScreenshotRgba(rgba, width, height, () =>
      neutralizeOptionScreenshotRgba({ data: rgba, width, height })
    );
    const detAfter = detectOptionScreenshotFromRgba({ data: safeRgba, width, height });
    expect(detAfter).toBeNull();
    // Original buffer untouched
    expect(detectOptionScreenshotFromRgba({ data: rgba, width, height })).toEqual({
      optionCount: 2,
      answer: 'A',
    });

    const pngBuf = nativeEncodeRgbaToPng(rgba, width, height, () =>
      encodeRgbaToPng(rgba, width, height)
    );
    expect(pngBuf[0]).toBe(0x89);
    expect(pngBuf[1]).toBe(0x50);
    expect(pngBuf[2]).toBe(0x4e);
    expect(pngBuf[3]).toBe(0x47);

    // 5. compareZoj parity (internally dispatches through nativeCompareZoj)
    expect(compareZoj('hello  \nworld\n', 'hello\r\nworld').status).toBe('AC');
    expect(compareZoj('1 2', '12').status).toBe('PE');
    expect(compareZoj('a\nb', 'a\nc').detail).toContain('第 2 行');

    // 6. /api/health exposes nativeAccel without breaking existing contract
    const healthRes = await request(app).get('/api/health');
    expect(healthRes.status).toBe(200);
    expect(healthRes.body.status).toBe('ok');
    expect(healthRes.body.dbEngine).toBeDefined();
    expect(healthRes.body.nativeAccel).toBeDefined();
    expect(typeof healthRes.body.nativeAccel.loaded).toBe('boolean');
  });
});
