import type { DbClient } from '../db/client.js';
import type {
  ImportValidationSummary,
  ParsedQuestionDraft,
  QuestionOption,
  QuestionType,
} from '../../shared/types.js';
import {
  countFillBlankSlots,
  formatDraftsToCanonicalText,
  normalizeAndValidateDraft,
  normalizeCanonicalAnswer,
  normalizeOptionsForType,
  validateDraftBatch,
} from '../../shared/questionSchema.js';
import { splitFillAnswerSlots } from '../../shared/questionSubtypes.js';
import { normalizeCodeInText } from '../../shared/codeFormatter.js';
import {
  callDeepSeekChat,
  extractJsonObject,
  fetchAvailableModels,
  normalizeAiDraftItems,
  resolveEffectiveAIConfig,
  resolveEffectiveImportDualConfig,
  type ChatContentPart,
  type ResolvedAIConfig,
} from './deepseek.js';
import {
  parseUploadedFile,
  type ExtractedWordMediaItem,
  type UploadedSourceFormat,
} from './parser.js';
import {
  getQuestionImageById,
  inspectImageBuffer,
  isImageFilename,
  saveQuestionImageTriageCache,
  storeQuestionImage,
  type StoredQuestionMedia,
} from './questionMedia.js';

export interface ImageTriageSummary {
  totalImages: number;
  embeddedCount: number;
  ocrCount: number;
  hybridCount: number;
  modelUsed?: string;
  fallbackNotice?: string;
}

export interface VisionQuestionInputImage {
  id?: string;
  url: string;
  mimeType: string;
  dataBase64: string;
  altText?: string;
}

export interface VisionExtractedQuestionItem {
  imageMode?: 'ocr' | 'keep_image';
  imageIndices?: number[];
  type?: string;
  stem?: string;
  options?: unknown;
  answer?: unknown;
  explanation?: string;
  chapterTitle?: string;
  difficulty?: number;
  tags?: string[];
}

export interface AiVisionRunnerResult {
  questions: VisionExtractedQuestionItem[];
  modelUsed?: string;
}

export interface OptionBatchInputItem {
  itemIndex: number;
  stemPlain: string;
  optionCountHint: number;
  images: VisionQuestionInputImage[];
}

export interface OptionBatchResultItem {
  itemIndex?: number;
  imageMode?: 'ocr' | 'keep_image';
  type?: string;
  options?: unknown;
  answer?: unknown;
  explanation?: string;
  tags?: string[];
}

export interface AiOptionBatchRunnerResult {
  items: OptionBatchResultItem[];
  modelUsed?: string;
}

export type AiVisionRunnerFn = (opts: {
  config: ResolvedAIConfig;
  images: VisionQuestionInputImage[];
  hintText?: string;
  defaultChapter?: string;
}) => Promise<AiVisionRunnerResult>;

export type AiOptionBatchRunnerFn = (opts: {
  config: ResolvedAIConfig;
  items: OptionBatchInputItem[];
}) => Promise<AiOptionBatchRunnerResult>;

let aiVisionRunnerForTesting: AiVisionRunnerFn | null = null;
let aiOptionBatchRunnerForTesting: AiOptionBatchRunnerFn | null = null;

export function setAiVisionRunnerForTesting(fn: AiVisionRunnerFn | null): void {
  aiVisionRunnerForTesting = fn;
}

export function setAiOptionBatchRunnerForTesting(fn: AiOptionBatchRunnerFn | null): void {
  aiOptionBatchRunnerForTesting = fn;
}

function stripInternalMediaFields(
  items: ExtractedWordMediaItem[]
): ExtractedWordMediaItem[] {
  return items.map(({ dataBase64: _d, visionDataBase64: _v, ...rest }) => rest);
}

const VISION_MODEL_NAME_RE =
  /(?:^|[-_/.])(?:vl|vision|gpt-4o|gpt-4\.1|o1|o3|o4|gemini|claude|glm-4v|glm-4\.6v|glm-5v|kimi-k3|kimi-k2\.5|pixtral|omni|qvq|internvl|minicpm-v)/i;

/**
 * 对非管理员且使用系统内置模型的请求，脱敏题图研判结果中的上游模型名与技术报错细节。
 */
export function sanitizeImageTriageForRole(
  triage: ImageTriageSummary,
  role: string,
  configSource?: string
): ImageTriageSummary {
  if (role === 'admin' || configSource === 'personal') {
    return triage;
  }
  const hasNotice = Boolean(triage.fallbackNotice && triage.fallbackNotice.trim());
  let safeNotice: string | undefined;
  if (hasNotice) {
    const raw = triage.fallbackNotice!;
    if (/保留原图|可直接做题|深度识图/.test(raw) && !/(?:http|upstream|sk-|192\.|127\.|kimi|deepseek|glm)/i.test(raw)) {
      safeNotice = raw;
    } else {
      safeNotice = '部分题图暂未完成文字识别，已自动保留原图展示，可直接做题或稍后使用深度导题重试';
    }
  }
  return {
    totalImages: triage.totalImages,
    embeddedCount: triage.embeddedCount,
    ocrCount: triage.ocrCount,
    hybridCount: triage.hybridCount,
    ...(safeNotice ? { fallbackNotice: safeNotice } : {}),
  };
}

async function resolveEffectiveVisionAIConfig(
  db: DbClient,
  userId?: string
): Promise<ResolvedAIConfig> {
  try {
    const dual = await resolveEffectiveImportDualConfig(db, userId);
    if (VISION_MODEL_NAME_RE.test(dual.planner.model)) {
      return dual.planner;
    }
    if (VISION_MODEL_NAME_RE.test(dual.primary.model)) {
      return dual.primary;
    }
    if (VISION_MODEL_NAME_RE.test(dual.executor.model)) {
      return dual.executor;
    }
    return dual.primary;
  } catch {
    return resolveEffectiveAIConfig(db, userId);
  }
}

const MEDIA_MARKDOWN_RE = /!\[[^\]]*\]\(([^)\s]+)\)/g;
const MEDIA_UUID_URL_RE = /\/api\/media\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi;

function stripMarkdownImages(text: string): string {
  return String(text || '').replace(MEDIA_MARKDOWN_RE, ' ').replace(/\s+/g, ' ').trim();
}

function extractMediaUrlsFromText(text: string): string[] {
  const out: string[] = [];
  MEDIA_MARKDOWN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = MEDIA_MARKDOWN_RE.exec(String(text || ''))) !== null) {
    if (m[1] && !out.includes(m[1])) {
      out.push(m[1]);
    }
  }
  return out;
}

function extractMediaIdsFromDraft(draft: ParsedQuestionDraft): string[] {
  const ids = new Set<string>();
  const texts = [
    draft.stem,
    draft.explanation,
    ...draft.options.map((o) => o.content),
  ];
  for (const t of texts) {
    MEDIA_UUID_URL_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = MEDIA_UUID_URL_RE.exec(t || '')) !== null) {
      ids.add(m[1]);
    }
  }
  return Array.from(ids);
}

/**
 * 强约束校对输出草稿结构，确保单选 / 多选 / 判断 / 填空 / 简答 100% 满足系统数据与判分规范。
 */
export function enforceStrictQuestionFormat(
  draft: ParsedQuestionDraft,
  fallbackImageUrls: string[] = []
): ParsedQuestionDraft {
  let type: QuestionType = draft.type;
  let stem = String(draft.stem || '').trim();
  let options: QuestionOption[] = normalizeOptionsForType(type, draft.options);
  let answer = String(draft.answer || '').trim();

  if (type === 'boolean') {
    options = [
      { key: 'A', content: '正确' },
      { key: 'B', content: '错误' },
    ];
    answer = normalizeCanonicalAnswer('boolean', answer);
  } else if (type === 'single' || type === 'multiple') {
    const normSingle = normalizeCanonicalAnswer('single', answer);
    const normMulti = normalizeCanonicalAnswer('multiple', answer);
    if (type === 'single' && /^[A-H]{2,}$/.test(normMulti)) {
      type = 'multiple';
      answer = normMulti;
    } else if (type === 'multiple' && /^[A-H]$/.test(normMulti)) {
      type = 'single';
      answer = normMulti;
    } else {
      answer = type === 'single' ? normSingle : normMulti;
    }

    if (options.length < 2 && (/!\[[^\]]*\]\([^)]+\)/.test(stem) || fallbackImageUrls.length > 0)) {
      const neededLetters = new Set(['A', 'B', 'C', 'D']);
      for (const ch of answer.split('')) {
        if (/^[A-H]$/.test(ch)) neededLetters.add(ch);
      }
      options = Array.from(neededLetters)
        .sort()
        .map((k) => ({ key: k, content: `见题图选项 ${k}` }));
    }
  } else if (type === 'fill') {
    options = [];
    if (!stem && fallbackImageUrls.length > 0) {
      stem = `请根据下图填写答案：\n![题图](${fallbackImageUrls[0]})（____）`;
    }
    const stemSlots = countFillBlankSlots(stem);
    const expectedForSplit =
      stemSlots > 1
        ? stemSlots
        : stemSlots === 0 && /;/.test(answer) && !/["'(){}]/.test(answer)
          ? 2
          : undefined;
    const slots = splitFillAnswerSlots(answer, expectedForSplit);
    answer = slots.join('|');
    if (stemSlots === 0) {
      const targetSlots = Math.max(1, slots.filter(Boolean).length);
      if (targetSlots === 1) {
        stem = `${stem}（____）`.trim();
      } else {
        const placeholders = Array.from(
          { length: targetSlots },
          (_, i) => `第${i + 1}空（____）`
        ).join('  ');
        stem = `${stem}\n请作答：${placeholders}`.trim();
      }
    }
  } else {
    options = [];
    if (!stem && fallbackImageUrls.length > 0) {
      stem = `请根据题图作答：\n![题图](${fallbackImageUrls[0]})`;
    }
  }

  const normalized = normalizeAndValidateDraft({
    ...draft,
    type,
    stem,
    options,
    answer,
  });

  return normalized;
}

function buildVisionExtractPrompt(hintText = '', defaultChapter = '', imageCount = 1): string {
  return `你是专业的试卷与题图多模态识别解析引擎。请仔细观察上传的 ${imageCount} 张题目图片${
    hintText ? `以及上下文文本片段` : ''
  }，识别并提取其中的全部试题，同时对每道题自动研判最合适的呈现方式（"ocr" 或 "keep_image"）。

【自动研判规则（至关重要）】
1. 设置 "imageMode": "ocr"：当图片仅包含可文字化的题干、选项、程序代码或纯数学/文字内容（无必需几何图、电路图、流程图、统计图表、图像选项）时使用。请完整转录文字/代码，不要保留多余图片。
2. 设置 "imageMode": "keep_image"：当题目必须依赖图片才能做题（例如：几何图形、电路/拓扑/流程图、运行界面截图、带图表数据、图像式 A/B/C/D 选项等）时使用，并在 imageIndices 中指出该题关联的图片序号（从 0 开始，如 [0]）。
3. 必须严格按照真实题型归类并满足格式约束：
   - "single"（单选题）：必须提取 2~8 个选项 [{"key":"A","content":"..."}]，answer 为单个字母如 "B"。若 A/B/C/D 选项画在整张题图内无法文字拆出，仍须返回 [{"key":"A","content":"见题图选项 A"}, ...]。
   - "multiple"（多选题）：必须提取 2~8 个选项，answer 为升序多字母如 "ABD"。
   - "boolean"（判断题）：options 固定 [{"key":"A","content":"正确"},{"key":"B","content":"错误"}]，answer 为 "A" 或 "B"。
   - "fill"（填空题）：options 固定 []；题干空位必须写成 "（____）" 或代码块内 "______"，多空 answer 用 "|" 分隔（如 "443|22"）。
   - "short"（简答题/计算题/编程大题/看图作答）：options 固定 []，代码采用标准 Markdown 围栏块（如 \`\`\`python\\n...\\n\`\`\`）。
4. 若图片未直接印出答案，请根据专业知识在 explanation 推导并在 answer 给出答案（同时写清解析），如实在无法判断可将 answer 留空 ""。
5. **严禁幻觉铁律**：严禁套用教材同名例题记忆脑补图片或题干中未出现的表格列、特征属性、选项或额外子问；严格只提取图内真实可见的内容。
6. **选项截图与判断题规则**：若图中选项为对错符号（如 ✓/✗ 或 对/错）且某个圆点被绿色/高亮选中，请按 "boolean" 类型输出（options 固定 A=正确、B=错误），并按真实勾选语义填写 answer（"A" 或 "B"）；若为普通单/多选选项截图且文字清晰，请完整转写各选项文字并将 "imageMode" 设为 "ocr"。
7. **非试题插图规则**：若图片仅是章节装饰图、纯参数讲义表、思维导图或普通配图而非独立试题（尤其当未附带题干文本时），直接返回 {"schemaVersion":"kaoshibao.qbank.v1","questions":[]}，严禁强凑空壳题。
8. 输出必须严格是单个合法 JSON 对象：
{
  "schemaVersion": "kaoshibao.qbank.v1",
  "questions": [
    {
      "imageMode": "ocr" | "keep_image",
      "imageIndices": [0],
      "type": "single" | "multiple" | "boolean" | "fill" | "short",
      "stem": "题干内容...",
      "options": [{"key":"A","content":"..."}],
      "answer": "A",
      "explanation": "解析内容...",
      "chapterTitle": "${defaultChapter}",
      "difficulty": 2,
      "tags": ["考点"]
    }
  ]
}
${hintText ? `\n【同题附带的文档上下文文本（如有）】\n"""\n${hintText}\n"""` : ''}`;
}

function looksLikeUnsupportedVisionError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return /image_url|vision|multimodal|does not support image|unknown variant|invalid content|expected.*string|400|404|422/i.test(
    msg
  );
}

export async function callAiVisionForImageQuestions(
  config: ResolvedAIConfig,
  opts: {
    images: VisionQuestionInputImage[];
    hintText?: string;
    defaultChapter?: string;
  }
): Promise<AiVisionRunnerResult> {
  if (aiVisionRunnerForTesting) {
    return aiVisionRunnerForTesting({
      config,
      images: opts.images,
      hintText: opts.hintText,
      defaultChapter: opts.defaultChapter,
    });
  }

  const promptText = buildVisionExtractPrompt(
    opts.hintText || '',
    opts.defaultChapter || '',
    opts.images.length
  );

  const contentParts: ChatContentPart[] = [
    { type: 'text', text: promptText },
    ...opts.images.map(
      (img): ChatContentPart => ({
        type: 'image_url',
        image_url: {
          url: `data:${img.mimeType};base64,${img.dataBase64}`,
          detail: 'high',
        },
      })
    ),
  ];

  const systemPrompt =
    '你是高精度试卷图像识别与题库结构化引擎。严格只输出合法 JSON 对象 {"schemaVersion":"kaoshibao.qbank.v1","questions":[...]}，所有字符串内换行写为 \\n。';

  const invokeWithModel = async (targetCfg: ResolvedAIConfig) => {
    const { content } = await callDeepSeekChat(
      targetCfg,
      [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: contentParts },
      ],
      { temperature: 0.1, jsonMode: true, maxTokens: 8192 }
    );
    const parsed = extractJsonObject<{ questions?: VisionExtractedQuestionItem[] }>(content);
    const questions = Array.isArray(parsed)
      ? (parsed as VisionExtractedQuestionItem[])
      : Array.isArray(parsed?.questions)
        ? parsed.questions
        : [];
    return { questions, modelUsed: targetCfg.model };
  };

  try {
    return await invokeWithModel(config);
  } catch (err) {
    if (!looksLikeUnsupportedVisionError(err)) {
      throw err;
    }
    const models = await fetchAvailableModels({
      baseUrl: config.baseUrl,
      apiKey: config.apiKey,
    }).catch(() => []);
    const visionCandidate = models.find(
      (m) => m.id !== config.model && VISION_MODEL_NAME_RE.test(m.id)
    );
    if (!visionCandidate) {
      throw err;
    }
    return await invokeWithModel({
      ...config,
      model: visionCandidate.id,
    });
  }
}

export async function callAiVisionForOptionBatch(
  config: ResolvedAIConfig,
  items: OptionBatchInputItem[]
): Promise<AiOptionBatchRunnerResult> {
  if (aiOptionBatchRunnerForTesting) {
    return aiOptionBatchRunnerForTesting({ config, items });
  }

  const contentParts: ChatContentPart[] = [
    {
      type: 'text',
      text: `你是高精度在线作业选项截图批量识别引擎。下面将依次给出 ${items.length} 道题的题干与选项截图（每道题用 [itemIndex=N] 标记）。请逐题严格按图内真实可见内容返回结果：

【核心规则】
1. 若选项截图为对错符号（如 ✓/✗ 或 对/错）且有绿色/高亮选中圆点：
   - 必须设为 "imageMode": "ocr"、"type": "boolean"
   - "options": [{"key":"A","content":"正确"},{"key":"B","content":"错误"}]
   - "answer" 必须按绿色圆点所选符号的**真实语义**填写："A" 表示该说法正确（选中了 ✓/对），"B" 表示该说法错误（选中了 ✗/错）！（例如图中 A. ✗ 被绿点选中，则语义为错误，answer 必须为 "B"。）
2. 若选项截图为清晰文字选项（单选或多选）：
   - 设为 "imageMode": "ocr"、"type": "single" 或 "multiple"
   - 完整逐字转写选项文字，按绿色/高亮选中项给出 "answer"（多选用升序多字母如 "AC"）。
3. 若选项截图为纯函数图像、曲线图、散点图等无法文字化的图像选项：
   - 设为 "imageMode": "keep_image"、"type": "single" 或 "multiple"
   - **严格按图中真实可见的选项个数输出占位选项**（例如图中只有 A、B 两幅子图时，只输出 [{"key":"A","content":"见题图选项 A"},{"key":"B","content":"见题图选项 B"}]，严禁强行补齐 C/D！）。
4. 严禁幻觉：严格只识别图内真实可见的选项和勾选状态；若某题实在无法辨认，可返回 "imageMode": "keep_image" 并保留当前占位选项数。
5. 只输出单个合法 JSON 对象：
{
  "items": [
    {
      "itemIndex": 0,
      "imageMode": "ocr" | "keep_image",
      "type": "single" | "multiple" | "boolean",
      "options": [{"key":"A","content":"..."}],
      "answer": "B",
      "explanation": "",
      "tags": []
    }
  ]
}`,
    },
  ];

  for (const item of items) {
    contentParts.push({
      type: 'text',
      text: `[itemIndex=${item.itemIndex}] 题干：${item.stemPlain}（当前占位选项数：${item.optionCountHint}，附图 ${item.images.length} 张）`,
    });
    for (const img of item.images) {
      contentParts.push({
        type: 'image_url',
        image_url: {
          url: `data:${img.mimeType};base64,${img.dataBase64}`,
          detail: 'high',
        },
      });
    }
  }

  const systemPrompt =
    '你是高精度试题选项截图批量识别引擎。严格只输出合法 JSON 对象 {"items":[...]}，每个对象必须带回对应的 itemIndex。';

  const invokeWithModel = async (targetCfg: ResolvedAIConfig) => {
    const { content } = await callDeepSeekChat(
      targetCfg,
      [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: contentParts },
      ],
      { temperature: 0.1, jsonMode: true, maxTokens: 4096 }
    );
    const parsed = extractJsonObject<{ items?: OptionBatchResultItem[] }>(content);
    const list = Array.isArray(parsed)
      ? (parsed as OptionBatchResultItem[])
      : Array.isArray(parsed?.items)
        ? parsed.items
        : [];
    return { items: list, modelUsed: targetCfg.model };
  };

  try {
    return await invokeWithModel(config);
  } catch (err) {
    if (!looksLikeUnsupportedVisionError(err)) {
      throw err;
    }
    const models = await fetchAvailableModels({
      baseUrl: config.baseUrl,
      apiKey: config.apiKey,
    }).catch(() => []);
    const visionCandidate = models.find(
      (m) => m.id !== config.model && VISION_MODEL_NAME_RE.test(m.id)
    );
    if (!visionCandidate) {
      throw err;
    }
    return await invokeWithModel({
      ...config,
      model: visionCandidate.id,
    });
  }
}

/**
 * 研判单个已解析试题内嵌图片是否完整清晰，还是需要调用 AI 视觉 OCR/补全。
 * 返回 false 表示可直接在题目放出原图（零 AI 消耗）；返回 true 表示建议走 AI 视觉识别。
 */
export function assessDraftNeedsAiVision(
  draft: ParsedQuestionDraft,
  mediaMap: Map<string, { width: number; height: number }>
): boolean {
  const stemUrls = extractMediaUrlsFromText(draft.stem);
  const optionUrls = draft.options.flatMap((o) => extractMediaUrlsFromText(o.content));
  const allUrls = Array.from(new Set([...stemUrls, ...optionUrls]));
  if (allUrls.length === 0) return false;

  const plainStem = stripMarkdownImages(draft.stem);

  for (const url of allUrls) {
    const meta = mediaMap.get(url);
    if (
      meta &&
      meta.height > 0 &&
      meta.height < 72 &&
      meta.width > meta.height * 2.2 &&
      !/[图表示画表曲框拓扑波形截图照片]/u.test(plainStem)
    ) {
      return true;
    }
  }

  if (draft.type === 'single' || draft.type === 'multiple') {
    const validOpts = draft.options.filter(
      (o) => stripMarkdownImages(o.content).length > 0 || extractMediaUrlsFromText(o.content).length > 0
    );
    const hasPlaceholderOpts = draft.options.some((o) =>
      /^见题图选项\s+[A-H]$/.test(o.content.trim())
    );
    return plainStem.length < 6 || validOpts.length < 2 || hasPlaceholderOpts;
  }
  if (draft.type === 'boolean') {
    return plainStem.length < 6;
  }
  if (draft.type === 'fill') {
    return plainStem.length < 4 || countFillBlankSlots(plainStem) < 1;
  }
  return plainStem.length < 6;
}

function buildDraftsFromVisionItems(
  items: VisionExtractedQuestionItem[],
  images: VisionQuestionInputImage[],
  defaultChapter: string
): { drafts: ParsedQuestionDraft[]; ocrCount: number; hybridCount: number } {
  const drafts: ParsedQuestionDraft[] = [];
  let ocrCount = 0;
  let hybridCount = 0;

  for (const rawItem of items) {
    const mode = rawItem.imageMode === 'ocr' ? 'ocr' : 'keep_image';
    const indices =
      Array.isArray(rawItem.imageIndices) && rawItem.imageIndices.length > 0
        ? rawItem.imageIndices.filter((n) => Number.isInteger(n) && n >= 0 && n < images.length)
        : [0];
    const targetUrls = Array.from(
      new Set((indices.length > 0 ? indices : [0]).map((idx) => images[idx]?.url).filter(Boolean))
    );

    const baseDraftList = normalizeAiDraftItems(
      [
        {
          type: rawItem.type || 'single',
          stem: rawItem.stem || '',
          options: rawItem.options || [],
          answer: rawItem.answer ?? '',
          explanation: rawItem.explanation || '',
          chapterTitle: rawItem.chapterTitle || defaultChapter,
          difficulty: rawItem.difficulty ?? 2,
          tags: rawItem.tags || [],
        },
      ],
      defaultChapter
    );
    if (baseDraftList.length === 0) continue;
    let draft = baseDraftList[0];

    if (mode === 'ocr') {
      const cleanedStem = draft.stem.replace(MEDIA_MARKDOWN_RE, '').trim();
      draft = {
        ...draft,
        stem: cleanedStem || draft.stem,
        tags: Array.from(new Set([...draft.tags, 'OCR识别'])),
      };
      ocrCount += 1;
    } else {
      const alreadyHasImg =
        extractMediaUrlsFromText(draft.stem).length > 0 ||
        draft.options.some((o) => extractMediaUrlsFromText(o.content).length > 0);
      let nextStem = draft.stem;
      if (!alreadyHasImg && targetUrls.length > 0) {
        const mdImgs = targetUrls.map((u) => `![题图](${u})`).join('\n');
        nextStem = nextStem ? `${nextStem}\n${mdImgs}` : mdImgs;
      }
      draft = {
        ...draft,
        stem: nextStem,
        tags: Array.from(new Set([...draft.tags, '题图题目'])),
      };
      hybridCount += 1;
    }

    drafts.push(enforceStrictQuestionFormat(draft, mode === 'keep_image' ? targetUrls : []));
  }

  return { drafts, ocrCount, hybridCount };
}

export interface AutoTriageImportResult {
  drafts: ParsedQuestionDraft[];
  summary: ImportValidationSummary;
  canonicalText: string;
  rawTextPreview: string;
  sourceFormat: UploadedSourceFormat | 'image' | 'image-ocr';
  extractedImages: ExtractedWordMediaItem[];
  imageTriage: ImageTriageSummary;
}

/**
 * 统一处理文件（图片单图 / 含图 Word / 常规文档）的结构化解析与系统自动研判：
 * - 单图或纯截图 Word：自动调用 AI 视觉识别并研判是转纯文本/代码(ocr)还是保留题图+结构化(keep_image)
 * - 含图 Word 文档：文字与选项/填空完整的题目直接保留题图展示（零 AI 消耗），疑似整题截图或小图公式则自动送 AI 视觉 OCR/补全
 * - 无可用视觉模型时安全降级，直接保留原图并严格规范化题型字段
 */
export async function autoTriageUploadedImport(
  db: DbClient,
  opts: {
    buffer: Buffer;
    filename: string;
    defaultChapter?: string;
    userId?: string;
    existingFingerprints?: Set<string>;
    maxVisionBudgetMs?: number;
    visionConcurrency?: number;
  }
): Promise<AutoTriageImportResult> {
  const defaultChapter = (opts.defaultChapter || '').trim();
  const existingFingerprints = opts.existingFingerprints;
  const maxVisionBudgetMs = Math.max(0, Number(opts.maxVisionBudgetMs ?? 60_000));
  const visionConcurrency = Math.min(6, Math.max(1, Number(opts.visionConcurrency ?? 4)));
  const mediaCacheByUrl = new Map<string, StoredQuestionMedia>();

  const storeFromUpload = async (img: {
    buffer: Buffer;
    contentType: string;
    altText?: string;
  }): Promise<ExtractedWordMediaItem | null> => {
    const info = inspectImageBuffer(img.buffer);
    if (!info) return null;
    if (info.width > 0 && info.height > 0 && info.width <= 14 && info.height <= 14) {
      return null;
    }
    const stored = await storeQuestionImage(db, {
      buffer: img.buffer,
      altText: img.altText || '题图',
      uploaderId: opts.userId || null,
    });
    mediaCacheByUrl.set(stored.url, stored);
    return {
      id: stored.id,
      url: stored.url,
      mimeType: stored.mimeType,
      width: stored.width,
      height: stored.height,
      altText: stored.altText,
      dataBase64: stored.dataBase64,
    };
  };

  // Case 1: 直接上传单张题目图片 (.png / .jpg / .jpeg / .webp / .gif / .bmp)
  if (isImageFilename(opts.filename)) {
    const stored = await storeQuestionImage(db, {
      buffer: opts.buffer,
      altText: '题图',
      uploaderId: opts.userId || null,
    });
    const visionImg: VisionQuestionInputImage = {
      id: stored.id,
      url: stored.url,
      mimeType: stored.mimeType,
      dataBase64: stored.dataBase64,
      altText: stored.altText,
    };

    const triage: ImageTriageSummary = {
      totalImages: 1,
      embeddedCount: 0,
      ocrCount: 0,
      hybridCount: 0,
    };

    let drafts: ParsedQuestionDraft[] = [];
    try {
      const cfg = await resolveEffectiveVisionAIConfig(db, opts.userId);
      const visionRes = await callAiVisionForImageQuestions(cfg, {
        images: [visionImg],
        defaultChapter,
      });
      triage.modelUsed = visionRes.modelUsed;
      const converted = buildDraftsFromVisionItems(visionRes.questions, [visionImg], defaultChapter);
      drafts = converted.drafts;
      triage.ocrCount = converted.ocrCount;
      triage.hybridCount = converted.hybridCount;

      if (drafts.length > 0) {
        await saveQuestionImageTriageCache(db, stored.id, {
          ocrText: formatDraftsToCanonicalText(drafts),
          triageDecision: triage.ocrCount > 0 && triage.hybridCount === 0 ? 'ocr' : 'hybrid',
        });
      }
    } catch (err) {
      triage.fallbackNotice =
        err instanceof Error
          ? `未成功调用视觉识别（${err.message}），已保留原图直显并按简答题录入，可在右侧修改题型（单选/判断/填空）后入库`
          : '当前未配置支持视觉识别的 AI 模型，已保留原图直显';
    }

    if (drafts.length === 0) {
      triage.embeddedCount = 1;
      await saveQuestionImageTriageCache(db, stored.id, { triageDecision: 'embed' });
      const fallbackDraft = normalizeAndValidateDraft({
        type: 'short',
        stem: `请根据下图作答：\n![题图](${stored.url})`,
        options: [],
        answer: '',
        explanation: '',
        chapterTitle: defaultChapter,
        difficulty: 2,
        tags: ['题图题目'],
      });
      if (triage.fallbackNotice && !fallbackDraft.warnings.includes(triage.fallbackNotice)) {
        fallbackDraft.warnings.push(triage.fallbackNotice);
      }
      drafts = [fallbackDraft];
    }

    const validated = validateDraftBatch(drafts, existingFingerprints);
    const canonicalText = formatDraftsToCanonicalText(validated.drafts);
    return {
      drafts: validated.drafts,
      summary: validated.summary,
      canonicalText,
      rawTextPreview: canonicalText,
      sourceFormat: triage.ocrCount > 0 ? 'image-ocr' : 'image',
      extractedImages: [
        {
          id: stored.id,
          url: stored.url,
          mimeType: stored.mimeType,
          width: stored.width,
          height: stored.height,
          altText: stored.altText,
        },
      ],
      imageTriage: triage,
    };
  }

  // Case 2: Word (.docx) / PDF (.pdf) 或其它文档解析（携带图片提取回调）
  const lowerFilename = opts.filename.toLowerCase();
  const parsed = await parseUploadedFile(opts.buffer, opts.filename, defaultChapter, {
    imageStore:
      lowerFilename.endsWith('.docx') || lowerFilename.endsWith('.pdf')
        ? storeFromUpload
        : undefined,
  });

  const totalImages = parsed.extractedImages.length;
  const triage: ImageTriageSummary = {
    totalImages,
    embeddedCount: 0,
    ocrCount: 0,
    hybridCount: 0,
  };

  // 若无任何提取图片，直接按标准格式约束 & 去重校验返回
  if (totalImages === 0) {
    const validated = validateDraftBatch(parsed.drafts, existingFingerprints);
    return {
      drafts: validated.drafts,
      summary: validated.summary,
      canonicalText: formatDraftsToCanonicalText(validated.drafts),
      rawTextPreview: parsed.rawTextPreview,
      sourceFormat: parsed.sourceFormat,
      extractedImages: [],
      imageTriage: triage,
    };
  }

  // Case 2A: 纯截图 Word（有图片但正文未解析出题目） -> 批量 AI 视觉识别
  if (parsed.drafts.length === 0) {
    const collectedDrafts: ParsedQuestionDraft[] = [];
    const visionInputs: VisionQuestionInputImage[] = parsed.extractedImages
      .filter((img) => Boolean(img.visionDataBase64 || img.dataBase64))
      .map((img) => ({
        id: img.id,
        url: img.url,
        mimeType: img.mimeType,
        dataBase64: (img.visionDataBase64 || img.dataBase64)!,
        altText: img.altText,
      }));

    try {
      const cfg = await resolveEffectiveVisionAIConfig(db, opts.userId);
      for (let i = 0; i < visionInputs.length; i += 3) {
        const batch = visionInputs.slice(i, i + 3);
        const visionRes = await callAiVisionForImageQuestions(cfg, {
          images: batch,
          hintText: parsed.rawTextPreview.slice(0, 1500),
          defaultChapter,
        });
        if (visionRes.modelUsed) triage.modelUsed = visionRes.modelUsed;
        const converted = buildDraftsFromVisionItems(visionRes.questions, batch, defaultChapter);
        collectedDrafts.push(...converted.drafts);
        triage.ocrCount += converted.ocrCount;
        triage.hybridCount += converted.hybridCount;
      }
    } catch (err) {
      triage.fallbackNotice =
        err instanceof Error
          ? `纯截图文档调用视觉识别失败（${err.message}），已保留全部提取原图待人工补充`
          : '当前未配置支持视觉识别的 AI 模型，已保留全部提取原图';
    }

    if (collectedDrafts.length === 0) {
      triage.embeddedCount = visionInputs.length;
      for (const img of visionInputs) {
        const fallbackDraft = normalizeAndValidateDraft({
          type: 'short',
          stem: `请根据题图作答：\n![题图](${img.url})`,
          options: [],
          answer: '',
          explanation: '',
          chapterTitle: defaultChapter,
          difficulty: 2,
          tags: ['题图题目'],
        });
        if (triage.fallbackNotice) {
          fallbackDraft.warnings.push(triage.fallbackNotice);
        }
        collectedDrafts.push(fallbackDraft);
      }
    }

    const validated = validateDraftBatch(collectedDrafts, existingFingerprints);
    return {
      drafts: validated.drafts,
      summary: validated.summary,
      canonicalText: formatDraftsToCanonicalText(validated.drafts),
      rawTextPreview: parsed.rawTextPreview,
      sourceFormat: parsed.sourceFormat,
      extractedImages: stripInternalMediaFields(parsed.extractedImages),
      imageTriage: triage,
    };
  }

  // Case 2B: Word/PDF 正文已有题目且部分含内嵌图片 -> 优先级队列 + 选项截图批量识别 + 4路并发 + 总预算控制
  const sizeMap = new Map<string, { width: number; height: number }>();
  const parsedMediaByUrl = new Map<string, ExtractedWordMediaItem>();
  for (const img of parsed.extractedImages) {
    sizeMap.set(img.url, { width: img.width, height: img.height });
    parsedMediaByUrl.set(img.url, img);
  }

  let cachedAiConfig: ResolvedAIConfig | null | undefined;
  const getAiConfigOnce = async (): Promise<ResolvedAIConfig | null> => {
    if (cachedAiConfig !== undefined) return cachedAiConfig;
    try {
      cachedAiConfig = await resolveEffectiveVisionAIConfig(db, opts.userId);
    } catch {
      cachedAiConfig = null;
    }
    return cachedAiConfig;
  };

  interface PendingVisionTask {
    draftIdx: number;
    priority: 1 | 2;
    draft: ParsedQuestionDraft;
    refIds: string[];
    refUrls: string[];
    isStandaloneCandidate: boolean;
    hasPlaceholderOpts: boolean;
  }

  const slotResults: Array<ParsedQuestionDraft[] | null> = new Array(parsed.drafts.length).fill(null);
  const pendingTasks: PendingVisionTask[] = [];
  const embedCacheIds: string[] = [];

  for (let i = 0; i < parsed.drafts.length; i += 1) {
    const draft = parsed.drafts[i];
    const refIds = extractMediaIdsFromDraft(draft);
    const refUrls = Array.from(
      new Set([
        ...extractMediaUrlsFromText(draft.stem),
        ...draft.options.flatMap((o) => extractMediaUrlsFromText(o.content)),
        ...extractMediaUrlsFromText(draft.answer),
        ...extractMediaUrlsFromText(draft.explanation),
      ])
    );

    if (refIds.length === 0 && refUrls.length === 0) {
      slotResults[i] = [draft];
      continue;
    }

    const isStandaloneCandidate = (draft.tags || []).includes('纯图候选');
    const hasPlaceholderOpts = draft.options.some((o) =>
      /^见题图选项\s+[A-H]$/.test(o.content.trim())
    );

    if (isStandaloneCandidate) {
      pendingTasks.push({
        draftIdx: i,
        priority: 1,
        draft,
        refIds,
        refUrls,
        isStandaloneCandidate: true,
        hasPlaceholderOpts: false,
      });
      continue;
    }

    if (draft.errors.length === 0) {
      let shouldUpgradeWithVision = false;
      if (hasPlaceholderOpts) {
        if (aiVisionRunnerForTesting) {
          shouldUpgradeWithVision = true;
        } else {
          const maybeCfg = await getAiConfigOnce();
          shouldUpgradeWithVision = Boolean(
            maybeCfg && VISION_MODEL_NAME_RE.test(maybeCfg.model)
          );
        }
      }
      if (!shouldUpgradeWithVision) {
        triage.embeddedCount += refUrls.length || 1;
        embedCacheIds.push(...refIds);
        slotResults[i] = [draft];
        continue;
      }
      pendingTasks.push({
        draftIdx: i,
        priority: 2,
        draft,
        refIds,
        refUrls,
        isStandaloneCandidate: false,
        hasPlaceholderOpts: true,
      });
      continue;
    }

    if (!assessDraftNeedsAiVision(draft, sizeMap)) {
      triage.embeddedCount += refUrls.length || 1;
      embedCacheIds.push(...refIds);
      slotResults[i] = [enforceStrictQuestionFormat(draft, refUrls)];
      continue;
    }

    pendingTasks.push({
      draftIdx: i,
      priority: 1,
      draft,
      refIds,
      refUrls,
      isStandaloneCandidate: false,
      hasPlaceholderOpts,
    });
  }

  for (const rid of embedCacheIds) {
    await saveQuestionImageTriageCache(db, rid, { triageDecision: 'embed' });
  }

  if (pendingTasks.length > 0) {
    pendingTasks.sort((a, b) => a.priority - b.priority || a.draftIdx - b.draftIdx);
    const aiCfg = await getAiConfigOnce();
    let visionUnavailable = !aiCfg;
    const visionStartMs = Date.now();
    let budgetExceeded = false;

    const keepFallback = (task: PendingVisionTask) => {
      if (task.isStandaloneCandidate) {
        // 无法识图时跳过纯图候选以免生成无意义空壳题
        slotResults[task.draftIdx] = [];
        return;
      }
      triage.embeddedCount += task.refUrls.length || 1;
      slotResults[task.draftIdx] = [enforceStrictQuestionFormat(task.draft, task.refUrls)];
    };

    const loadVisionInputsForTask = async (
      task: PendingVisionTask
    ): Promise<VisionQuestionInputImage[]> => {
      const visionInputs: VisionQuestionInputImage[] = [];
      for (const url of task.refUrls) {
        const parsedImg = parsedMediaByUrl.get(url);
        const cached = mediaCacheByUrl.get(url);
        const bestBase64 = parsedImg?.visionDataBase64 || cached?.dataBase64 || parsedImg?.dataBase64;
        if (bestBase64) {
          visionInputs.push({
            id: parsedImg?.id || cached?.id,
            url,
            mimeType: parsedImg?.mimeType || cached?.mimeType || 'image/png',
            dataBase64: bestBase64,
            altText: parsedImg?.altText || cached?.altText,
          });
        }
      }
      if (visionInputs.length === 0 && task.refIds.length > 0) {
        for (const rid of task.refIds) {
          const loaded = await getQuestionImageById(db, rid);
          if (loaded) {
            visionInputs.push({
              id: loaded.id,
              url: `/api/media/${loaded.id}`,
              mimeType: loaded.mimeType,
              dataBase64: loaded.buffer.toString('base64'),
            });
          }
        }
      }
      return visionInputs;
    };

    const canBatchOptionScreenshots = !aiVisionRunnerForTesting || Boolean(aiOptionBatchRunnerForTesting);
    const singleTasks: PendingVisionTask[] = [];
    const optionBatchPool: PendingVisionTask[] = [];
    for (const task of pendingTasks) {
      if (
        canBatchOptionScreenshots &&
        task.hasPlaceholderOpts &&
        !task.isStandaloneCandidate &&
        stripMarkdownImages(task.draft.stem).length >= 6
      ) {
        optionBatchPool.push(task);
      } else {
        singleTasks.push(task);
      }
    }

    type VisionWorkItem =
      | { kind: 'single'; task: PendingVisionTask }
      | { kind: 'option_batch'; tasks: PendingVisionTask[] };

    const OPTION_BATCH_SIZE = 5;
    const workQueue: VisionWorkItem[] = singleTasks.map((task) => ({ kind: 'single', task }));
    for (let i = 0; i < optionBatchPool.length; i += OPTION_BATCH_SIZE) {
      workQueue.push({
        kind: 'option_batch',
        tasks: optionBatchPool.slice(i, i + OPTION_BATCH_SIZE),
      });
    }

    const processSingleTask = async (task: PendingVisionTask): Promise<void> => {
      const { draft, refUrls, isStandaloneCandidate, hasPlaceholderOpts } = task;
      if (visionUnavailable) {
        if (!triage.fallbackNotice) {
          triage.fallbackNotice = '部分题图文字不完整，已自动保留原图展示，可直接做题或稍后使用深度导题重试';
        }
        keepFallback(task);
        return;
      }
      if (maxVisionBudgetMs > 0 && Date.now() - visionStartMs >= maxVisionBudgetMs) {
        budgetExceeded = true;
        keepFallback(task);
        return;
      }

      const visionInputs = await loadVisionInputsForTask(task);
      if (visionInputs.length === 0 || !aiCfg) {
        keepFallback(task);
        return;
      }

      try {
        const hintParts = isStandaloneCandidate
          ? ''
          : [
              draft.stem ? `已识别题干：${stripMarkdownImages(draft.stem)}` : '',
              !hasPlaceholderOpts && draft.options.length > 0
                ? `已识别选项：${draft.options.map((o) => `${o.key}.${o.content}`).join(' / ')}`
                : '',
              !hasPlaceholderOpts && draft.answer ? `参考答案：${draft.answer}` : '',
            ]
              .filter(Boolean)
              .join('\n');

        const visionRes = await callAiVisionForImageQuestions(aiCfg, {
          images: visionInputs,
          hintText: hintParts,
          defaultChapter: draft.chapterTitle || defaultChapter,
        });
        if (visionRes.modelUsed) triage.modelUsed = visionRes.modelUsed;

        if (isStandaloneCandidate && visionRes.questions.length === 0) {
          // 非试题插图（如参数说明/思维导图），安静丢弃
          slotResults[task.draftIdx] = [];
          return;
        }

        const converted = buildDraftsFromVisionItems(
          visionRes.questions,
          visionInputs,
          draft.chapterTitle || defaultChapter
        );
        if (converted.drafts.length > 0) {
          triage.ocrCount += converted.ocrCount;
          triage.hybridCount += converted.hybridCount;
          const upgraded: ParsedQuestionDraft[] = [];
          for (const cd of converted.drafts) {
            const mergedAns =
              cd.type === 'boolean' && cd.answer
                ? cd.answer
                : cd.answer || draft.answer;
            const mergedExp = cd.explanation || draft.explanation;
            const mergedTags = cd.tags.filter((t) => t !== '纯图候选');
            upgraded.push(
              enforceStrictQuestionFormat(
                {
                  ...cd,
                  answer: mergedAns,
                  explanation: mergedExp,
                  chapterTitle: cd.chapterTitle || draft.chapterTitle,
                  tags: mergedTags,
                },
                refUrls
              )
            );
          }
          slotResults[task.draftIdx] = upgraded;
          return;
        }
        keepFallback(task);
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (looksLikeUnsupportedVisionError(err) || /401|403|api key/i.test(msg)) {
          visionUnavailable = true;
        }
        if (!triage.fallbackNotice) {
          triage.fallbackNotice = '部分题图暂未完成文字识别，已自动保留原图展示，可直接做题或稍后使用深度导题重试';
        }
        keepFallback(task);
      }
    };

    const processOptionBatch = async (tasks: PendingVisionTask[]): Promise<void> => {
      if (visionUnavailable) {
        if (!triage.fallbackNotice) {
          triage.fallbackNotice = '部分题图文字不完整，已自动保留原图展示，可直接做题或稍后使用深度导题重试';
        }
        tasks.forEach(keepFallback);
        return;
      }
      if (maxVisionBudgetMs > 0 && Date.now() - visionStartMs >= maxVisionBudgetMs) {
        budgetExceeded = true;
        tasks.forEach(keepFallback);
        return;
      }

      const batchInputs: OptionBatchInputItem[] = [];
      const taskByItemIndex = new Map<number, PendingVisionTask>();
      for (let idx = 0; idx < tasks.length; idx += 1) {
        const t = tasks[idx];
        const imgs = await loadVisionInputsForTask(t);
        if (imgs.length === 0) {
          keepFallback(t);
          continue;
        }
        taskByItemIndex.set(idx, t);
        batchInputs.push({
          itemIndex: idx,
          stemPlain: stripMarkdownImages(t.draft.stem),
          optionCountHint: t.draft.options.length,
          images: imgs,
        });
      }

      if (batchInputs.length === 0 || !aiCfg) {
        for (const t of taskByItemIndex.values()) {
          keepFallback(t);
        }
        return;
      }

      try {
        const batchRes = await callAiVisionForOptionBatch(aiCfg, batchInputs);
        if (batchRes.modelUsed) triage.modelUsed = batchRes.modelUsed;
        const resultMap = new Map<number, OptionBatchResultItem>();
        for (const item of batchRes.items) {
          if (typeof item.itemIndex === 'number' && Number.isInteger(item.itemIndex)) {
            resultMap.set(item.itemIndex, item);
          }
        }

        for (const [idx, task] of taskByItemIndex.entries()) {
          const hit = resultMap.get(idx);
          if (!hit) {
            keepFallback(task);
            continue;
          }
          const mode = hit.imageMode === 'ocr' ? 'ocr' : 'keep_image';
          const normalizedList = normalizeAiDraftItems(
            [
              {
                type: hit.type || task.draft.type,
                stem: task.draft.stem,
                options: hit.options ?? task.draft.options,
                answer: hit.answer ?? '',
                explanation: hit.explanation || task.draft.explanation,
                chapterTitle: task.draft.chapterTitle || defaultChapter,
                difficulty: task.draft.difficulty ?? 2,
                tags: Array.isArray(hit.tags) ? hit.tags : [],
              },
            ],
            task.draft.chapterTitle || defaultChapter
          );
          if (normalizedList.length === 0) {
            keepFallback(task);
            continue;
          }
          const nd = normalizedList[0];
          if ((nd.type === 'single' || nd.type === 'multiple') && nd.options.length < 2) {
            keepFallback(task);
            continue;
          }

          if (mode === 'ocr') {
            const cleanedStem = task.draft.stem.replace(MEDIA_MARKDOWN_RE, '').trim();
            const mergedAns =
              nd.type === 'boolean' && nd.answer
                ? nd.answer
                : nd.answer || task.draft.answer;
            const mergedTags = Array.from(
              new Set([...task.draft.tags.filter((tg) => tg !== '题图题目'), ...nd.tags, 'OCR识别'])
            );
            slotResults[task.draftIdx] = [
              enforceStrictQuestionFormat(
                {
                  ...task.draft,
                  type: nd.type,
                  stem: cleanedStem || task.draft.stem,
                  options: nd.options,
                  answer: mergedAns,
                  explanation: nd.explanation || task.draft.explanation,
                  tags: mergedTags,
                },
                []
              ),
            ];
            triage.ocrCount += 1;
          } else {
            const mergedAns =
              nd.type === 'boolean' && nd.answer
                ? nd.answer
                : nd.answer || task.draft.answer;
            const mergedTags = Array.from(
              new Set([...task.draft.tags, ...nd.tags, '题图题目'])
            );
            slotResults[task.draftIdx] = [
              enforceStrictQuestionFormat(
                {
                  ...task.draft,
                  type: nd.type,
                  stem: task.draft.stem,
                  options: nd.options,
                  answer: mergedAns,
                  explanation: nd.explanation || task.draft.explanation,
                  tags: mergedTags,
                },
                nd.options.length >= 2 ? [] : task.refUrls
              ),
            ];
            triage.hybridCount += 1;
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (looksLikeUnsupportedVisionError(err) || /401|403|api key/i.test(msg)) {
          visionUnavailable = true;
        }
        if (!triage.fallbackNotice) {
          triage.fallbackNotice = '部分题图暂未完成文字识别，已自动保留原图展示，可直接做题或稍后使用深度导题重试';
        }
        for (const t of taskByItemIndex.values()) {
          keepFallback(t);
        }
      }
    };

    let cursor = 0;
    const workerCount = Math.min(visionConcurrency, workQueue.length);
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (cursor < workQueue.length) {
          const item = workQueue[cursor];
          cursor += 1;
          if (item.kind === 'single') {
            await processSingleTask(item.task);
          } else {
            await processOptionBatch(item.tasks);
          }
        }
      })
    );

    if (budgetExceeded && !triage.fallbackNotice) {
      triage.fallbackNotice = '部分题图已保留原图展示，可直接做题或使用 AI 后台任务深度识图';
    }
  }

  const finalDrafts: ParsedQuestionDraft[] = [];
  for (const list of slotResults) {
    if (list && list.length > 0) {
      finalDrafts.push(...list);
    }
  }

  const validated = validateDraftBatch(finalDrafts, existingFingerprints);
  return {
    drafts: validated.drafts,
    summary: validated.summary,
    canonicalText: formatDraftsToCanonicalText(validated.drafts),
    rawTextPreview: parsed.rawTextPreview,
    sourceFormat: parsed.sourceFormat,
    extractedImages: stripInternalMediaFields(parsed.extractedImages),
    imageTriage: triage,
  };
}

export function normalizeTextWithCode(text: string): string {
  return normalizeCodeInText(text);
}
