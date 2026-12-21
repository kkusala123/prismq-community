import zlib from 'node:zlib';
import {
  nativeDetectOptionScreenshotFromRgba,
  nativeEncodeRgbaToPng,
  nativeNeutralizeOptionScreenshotRgba,
} from './nativeAccel.js';
import mammoth from 'mammoth';
import { extractImages, extractText, extractTextItems, getDocumentProxy } from 'unpdf';
import * as xlsxNamespace from 'xlsx';
import type {
  ImportValidationSummary,
  ParsedQuestionDraft,
  QuestionOption,
  QuestionType,
} from '../../shared/types.js';
import {
  formatDraftsToCanonicalText,
  normalizeAndValidateDraft,
  validateDraftBatch,
} from '../../shared/questionSchema.js';
import { detectCodeLanguage } from '../../shared/codeFormatter.js';
import { normalizeBooleanToken } from './grader.js';
import { sanitizeSpreadsheetCell } from './uploadSecurity.js';

const XLSX: typeof xlsxNamespace =
  (xlsxNamespace as unknown as { default?: typeof xlsxNamespace }).default?.read
    ? (xlsxNamespace as unknown as { default: typeof xlsxNamespace }).default
    : xlsxNamespace;

const mammothApi =
  (mammoth as unknown as { default?: typeof mammoth }).default?.extractRawText
    ? (mammoth as unknown as { default: typeof mammoth }).default
    : mammoth;

export function decodeBufferToText(buffer: Buffer): string {
  let text: string;
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    text = new TextDecoder('utf-16le').decode(buffer.subarray(2));
  } else if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    const swapped = Buffer.from(buffer.subarray(2));
    swapped.swap16();
    text = new TextDecoder('utf-16le').decode(swapped);
  } else {
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    } catch {
      text = new TextDecoder('gb18030').decode(buffer);
    }
  }
  return text.replace(/[\uFEFF\u200B]/g, '').replace(/\u00A0/g, ' ');
}

function detectTypeFromLabel(label: string): { type: QuestionType | null; subtypeTag?: string } {
  const s = label.trim().toLowerCase();
  if (!s) return { type: null };
  if (s.includes('单选') || s === 'single' || s === 'choice' || s === 'single_choice') {
    return { type: 'single' };
  }
  if (s.includes('多选') || s.includes('不定项') || s === 'multiple' || s === 'multiple_choice') {
    return { type: 'multiple' };
  }
  if (s.includes('程序判断') || s.includes('代码判断')) {
    return { type: 'boolean', subtypeTag: '程序判断题' };
  }
  if (
    s.includes('判断') ||
    s.includes('是非') ||
    s === 'boolean' ||
    s === 'bool' ||
    s === 'tf' ||
    s === 'true_false'
  ) {
    return { type: 'boolean' };
  }
  if (s.includes('代码填空') || s.includes('程序填空')) {
    return { type: 'fill', subtypeTag: '程序填空题' };
  }
  if (s.includes('填空') || s === 'fill' || s === 'blank') {
    return { type: 'fill' };
  }
  if (s.includes('代码纠错') || s.includes('改错')) {
    return { type: 'short', subtypeTag: '代码纠错题' };
  }
  if (s.includes('场景选型')) {
    return { type: 'short', subtypeTag: '场景选型题' };
  }
  if (s.includes('看片段写结果') || s.includes('写结果') || s.includes('程序阅读')) {
    return { type: 'short', subtypeTag: '看片段写结果' };
  }
  if (
    s.includes('程序设计') ||
    s.includes('程序编程') ||
    s.includes('代码编程') ||
    s.includes('算法编程') ||
    s.includes('编程大题') ||
    s.includes('编程') ||
    s.includes('函数题')
  ) {
    return { type: 'short', subtypeTag: '程序设计题' };
  }
  if (s.includes('简答') || s.includes('问答') || s.includes('论述') || s === 'short' || s === 'essay') {
    return { type: 'short' };
  }
  return { type: null };
}

const FILL_BLANK_SLOT_RE =
  /(?<![A-Za-z0-9_])[（(][\s_＿]+[）)]|(?<![A-Za-z0-9_])（[\s_＿]*）|(?<=[\u4e00-\u9fa5，,。：:])\(\)|_{3,}|＿{3,}/;

function inferQuestionType(
  explicitType: QuestionType | null,
  stem: string,
  options: QuestionOption[],
  rawAnswer: string
): QuestionType {
  if (explicitType) return explicitType;

  const ansTrim = rawAnswer.trim();
  const boolVal = normalizeBooleanToken(ansTrim);
  const isBoolOptions =
    options.length === 2 &&
    ['正确', '对', 'true', '是'].includes(options[0].content.trim().toLowerCase()) &&
    ['错误', '错', 'false', '否'].includes(options[1].content.trim().toLowerCase());

  if (isBoolOptions || (options.length === 0 && boolVal && !/^[AB]$/i.test(ansTrim))) {
    return 'boolean';
  }

  if (options.length >= 2) {
    const letters = ansTrim.toUpperCase().match(/[A-H]/g) || [];
    const uniqueLetters = Array.from(new Set(letters));
    if (uniqueLetters.length > 1) return 'multiple';
    if (
      /[（(【\[]\s*多选(?:题)?\s*[)）】\]]|(?:[）)]\s*)多选\s*$/.test(stem.trim()) &&
      uniqueLetters.length === 0
    ) {
      return 'multiple';
    }
    return 'single';
  }

  if (ansTrim.includes('|') || ansTrim.includes('｜') || FILL_BLANK_SLOT_RE.test(stem)) {
    return 'fill';
  }

  return 'short';
}

export function normalizeChapterKey(chapterTitle: string): string {
  return chapterTitle.trim().replace(/\s+/g, '').toLowerCase();
}

function extractCoreChapterKey(chapterTitle: string): string {
  const trimmed = chapterTitle.trim();
  const m = trimmed.match(
    /^(第\s*[一二三四五六七八九十百千\d]+\s*[章节部分讲篇单元回课]|(?:习题|练习|单元|实验|项目|专题|测试|测验)\s*[一二三四五六七八九十百\d]+|(?:Chapter|Unit|Lesson|Section|Part)\s*\d+)/i
  );
  return m ? normalizeChapterKey(m[1]) : normalizeChapterKey(trimmed);
}

const SECTION_TYPE_HEADING_RE =
  /^(?:(?:(第\s*[一二三四五六七八九十百\d]+\s*[部分章节篇])|[一二三四五六七八九十百]+|[（(]\s*[一二三四五六七八九十\d]+\s*[)）]|\d{1,2})\s*[、.．:：]?\s*)?(单项选择题|多项选择题|不定项选择题|单选题|多选题|不定项|程序判断题|代码判断题|判断题|是非题|代码填空题|程序填空题|填空题|代码纠错题|改错题|场景选型题|看片段写结果题|看片段写结果|程序阅读题|程序设计题|程序编程题|代码编程题|算法编程题|编程大题|编程题|函数题|简答题|问答题|论述题|选择题)(?:\s*(?:\([^()\n]*\)|（[^（）\n]*）|【[^【】\n]*】|\[[^\[\]\n]*\]|(?:共\s*\d+\s*[小]?题|每[小]?题\s*\d+\s*分)[^\n]*))*\s*[:：]?\s*$/;

const ENGLISH_SECTION_TYPE_HEADING_RE =
  /^(?:(?:Part|Section)\s+[IVX\d]+\s*[:.\-\s]*)?(Single\s+Choice(?:\s+Questions?)?|Multiple\s+Choice(?:\s+Questions?)?|True\s*(?:or|\/)\s*False(?:\s+Questions?)?|Fill\s+in\s+the\s+Blanks?|Short\s+Answers?)\s*(?:\([^()\n]*\))?\s*[:：]?\s*$/i;

export function matchSectionTypeHeading(line: string): {
  matched: true;
  type: QuestionType | null;
  subtypeTag?: string;
  partChapterTitle?: string;
} | null {
  const trimmed = line.trim();
  const enMatch = trimmed.match(ENGLISH_SECTION_TYPE_HEADING_RE);
  if (enMatch) {
    const kw = enMatch[1].toLowerCase();
    let enType: QuestionType | null = null;
    if (kw.includes('true')) enType = 'boolean';
    else if (kw.includes('fill')) enType = 'fill';
    else if (kw.includes('short')) enType = 'short';
    else if (kw.includes('single')) enType = 'single';
    return { matched: true, type: enType };
  }
  const m = trimmed.match(SECTION_TYPE_HEADING_RE);
  if (!m) return null;
  const partPrefix = m[1]?.trim();
  const keyword = m[2];
  const detected = keyword === '选择题' ? { type: null } : detectTypeFromLabel(keyword);
  const partChapterTitle = partPrefix
    ? trimmed
        .replace(/(?:\s*(?:\([^()\n]*\)|（[^（）\n]*）))*\s*[:：]?\s*$/, '')
        .trim()
    : undefined;
  return {
    matched: true,
    type: detected.type,
    subtypeTag: detected.subtypeTag,
    partChapterTitle,
  };
}

export function matchChapterHeading(line: string): string | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.length > 50 || /[。！？?!]$/.test(trimmed)) {
    return null;
  }

  const mdMatch = trimmed.match(/^#{1,6}\s+(.+)$/);
  if (mdMatch) {
    const inner = mdMatch[1].trim();
    if (matchQuestionStart(inner) || matchSectionTypeHeading(inner)) {
      return null;
    }
    return trimmed.startsWith('####') ? null : inner;
  }

  if (
    /^(?:第\s*[一二三四五六七八九十百千\d]+\s*[章节部分讲篇单元回课](?:\s*[·:：.\-、\s]*.*)?|(?:习题|练习|单元|实验|项目|专题|测试|测验|模拟卷|真题)\s*[一二三四五六七八九十百\d]+(?:\s*[·:：.\-、\s]*[^\n]{0,30})?|(?:Chapter|Unit|Lesson|Section|Part)\s*\d+(?:\s*[:.\-\s]+[^\n]{0,30})?)$/i.test(
      trimmed
    )
  ) {
    return trimmed;
  }

  return null;
}

function matchQuestionStart(line: string): {
  num: number;
  rest: string;
  startedWithParen: boolean;
  startedWithRightParen?: boolean;
  isBareHeading?: boolean;
  explicitType?: QuestionType;
  subtypeTag?: string;
} | null {
  const trimmed = line
    .trim()
    .replace(/^[（(\[]\s*(?:19|20)\d{2}\s*年?[^）)\]]{0,16}[）)\]]\s*/, '');
  const progMatch = trimmed.match(
    /^(程序设计题|程序编程题|代码编程题|算法编程题|编程大题|编程题|函数题)\s*(\d{1,4})\s*[：:.\s]+(.+)$/
  );
  if (progMatch) {
    const num = Number(progMatch[2]);
    const rest = `${progMatch[1]} ${num}：${progMatch[3].trim()}`;
    if (num >= 1) {
      return {
        num,
        rest,
        startedWithParen: false,
        explicitType: 'short',
        subtypeTag: '程序设计题',
      };
    }
  }
  const codeFillMatch = trimmed.match(/^(?:代码填空题|程序填空题)\s*(\d{1,4})\s*[：:.\s]+(.+)$/);
  if (codeFillMatch) {
    const num = Number(codeFillMatch[1]);
    const rest = codeFillMatch[2].trim();
    if (num >= 1 && rest) {
      return {
        num,
        rest,
        startedWithParen: false,
        explicitType: 'fill',
        subtypeTag: '程序填空题',
      };
    }
  }

  const patterns: Array<{ re: RegExp; paren: boolean; rightParen?: boolean }> = [
    { re: /^第\s*(\d{1,4})\s*题\s*[：:.\s]*(.+)$/, paren: false },
    { re: /^(\d{1,4})\s*(?:\.(?!\d)|[、．])\s*(.+)$/, paren: false },
    { re: /^(\d{1,4})\s*[)）]\s*[.、．:：]?\s*(.+)$/, paren: false, rightParen: true },
    { re: /^[（(]\s*(\d{1,4})\s*[)）]\s*[.、．:：]?\s*(.+)$/, paren: true },
  ];
  for (const { re, paren, rightParen } of patterns) {
    const m = trimmed.match(re);
    if (m) {
      const num = Number(m[1]);
      const rest = m[2].trim();
      if (num >= 1 && rest) {
        return { num, rest, startedWithParen: paren, startedWithRightParen: Boolean(rightParen) };
      }
    }
  }
  return null;
}

function matchBareQuestionNumberLine(line: string): number | null {
  const m = line.trim().match(/^(\d{1,3})\s*[.、．]\s*$/);
  if (!m) return null;
  const num = Number(m[1]);
  return num >= 1 && num <= 200 ? num : null;
}

const TOP_LEVEL_CODE_START_RE =
  /^(?:(?:public|private|protected|abstract|final|static)\s+)*(?:class|interface|enum|record)\s+[A-Za-z_$][\w$]*|^import\s+(?:static\s+)?[A-Za-z_$][\w$.*]*\s*;?|^from\s+[A-Za-z_][\w.]*\s+import\s+|^package\s+[A-Za-z_$][\w$.]*\s*;?|^#include\s*[<"]|^(?:async\s+)?def\s+[A-Za-z_]\w*\s*\(|^function\s+[A-Za-z_$][\w$]*\s*\(/;

function hasUnclosedBrace(text: string): boolean {
  let balance = 0;
  for (const ch of text) {
    if (ch === '{') balance += 1;
    else if (ch === '}') balance -= 1;
  }
  return balance > 0;
}

function isCodeLikeLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return false;
  if (/^!\[[^\]]*\]\([^)]+\)$/.test(trimmed)) return false;
  if (/[α-ωΑ-Ω∂∑∏∫√∞≈≠≤≥±×÷∈∉⊂⊃∪∩∧∨¬⇒⇔∀∃⋅ˆ˜⋯⋮\uF020-\uF0FF]/.test(trimmed)) {
    return false;
  }
  // Ignore math/activation-function table rows like `Sigmoid h(z)=... h'(z)=...`
  if (
    /\b(?:sigmoid|tanh|relu|softmax|exp)\s*\(/i.test(trimmed) ||
    /\bh\s*['′]?\s*\(\s*z\s*\)\s*=/i.test(trimmed)
  ) {
    if (!/;\s*$/.test(trimmed) && !/^(?:def|class|import|from|return)\b/.test(trimmed)) {
      return false;
    }
  }
  // Ignore bare algebra/equation lines like `MSE= (3)`, `x1=ax2+b`, `h(z)=...`
  if (
    /^(?:[A-Z]{2,6}|[a-z]\d?)\s*=\s*(?:\(\d+\)|[a-z0-9+\-*/^().\s]+)$/i.test(trimmed) &&
    !/[;{}]/.test(trimmed)
  ) {
    return false;
  }
  const blankStripped = trimmed.replace(
    /(?:_{2,}|＿{2,})\s*(?:[^\n_（）()]{1,18}=\s*)?[（(]\s*\d{1,2}\s*[)）]\s*(?:_{2,}|＿{2,})|[（(]\s*\d{1,2}\s*[)）]/g,
    ''
  );
  if (TOP_LEVEL_CODE_START_RE.test(trimmed)) return true;
  if (/^[{}\[\]();]+$/.test(trimmed)) return true;
  if (/^(?:\/\/|\/\*|\*\/)/.test(trimmed)) return true;
  if (/^(?:try|finally|else)\s*:\s*$/.test(trimmed)) return true;
  if (/^(?:for|while|if|elif|with|except)\b.+:\s*(?:#.*)?$/.test(trimmed)) return true;
  if (/^(?:print|return)\s*\(/.test(trimmed) || trimmed.startsWith('return ')) return true;
  const codeWithoutInlineComment = blankStripped.replace(/\s+#\s+.*$/, '');
  const hanCount = (codeWithoutInlineComment.match(/[\u4e00-\u9fa5]/g) || []).length;
  if (hanCount <= 4 && /_{3,}|＿{3,}/.test(trimmed) && /[=().#]/.test(blankStripped)) return true;
  if (hanCount === 0 && /[;{}()=<>+\-*/[\]]/.test(codeWithoutInlineComment)) return true;
  if (
    hanCount <= 3 &&
    /^(?:(?:public|private|protected|static|final|void|int|double|float|char|boolean|byte|short|long|String|return|if|else|for|while|switch|case|break|continue|new|try|catch|throw|System\.)\b|[A-Za-z_$][\w$.]*\s*[.(={\[]])/.test(
      trimmed
    ) &&
    /[;{}()=]/.test(trimmed)
  ) {
    return true;
  }
  return false;
}

function splitInlineOptions(
  line: string,
  allowMissingA = false,
  allowLowercase = false
): Array<{ key: string; content: string }> | null {
  const regex = /(?:^|[\s;；]+)(?:[（(]\s*([A-H])\s*[)）]|([A-H])\s*[.、．:：)）])\s*/g;
  const matches: Array<{ key: string; index: number; end: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = regex.exec(line)) !== null) {
    const key = (m[1] || m[2] || '').toUpperCase();
    matches.push({
      key,
      index: m.index,
      end: m.index + m[0].length,
    });
  }

  // Fallback for lowercase options like `a) Stack` or `a) ... b) ...`
  if (matches.length === 0) {
    const lowerRe = /(?:^|[\s;；]+)([a-h])\s*[)）.、．]\s+(?=\S)/g;
    const lowerHits: Array<{ key: string; index: number; end: number }> = [];
    let lm: RegExpExecArray | null;
    while ((lm = lowerRe.exec(line)) !== null) {
      lowerHits.push({
        key: lm[1].toUpperCase(),
        index: lm.index,
        end: lm.index + lm[0].length,
      });
    }
    const isValidSingleLower =
      lowerHits.length === 1 &&
      lowerHits[0].index === 0 &&
      (allowLowercase || lowerHits[0].key === 'A');
    const isValidMultiLower =
      lowerHits.length >= 2 &&
      lowerHits[0].key === 'A' &&
      lowerHits.every((h, idx) => idx === 0 || h.key.charCodeAt(0) === lowerHits[idx - 1].key.charCodeAt(0) + 1);
    if (isValidSingleLower || isValidMultiLower) {
      matches.push(...lowerHits);
    }
  }

  // Fallback for space-delimited sequential options separated by semicolons like:
  // `A P(y=1|x;θ)=0.6；B P(y=0|x;θ)=0.4`
  if (matches.length === 0) {
    const semiOptRe = /(?:^|[\s;；]+)([A-H])\s+(?=[A-Za-z(（\u4e00-\u9fff])/g;
    const semiHits: Array<{ key: string; index: number; end: number }> = [];
    let sm: RegExpExecArray | null;
    while ((sm = semiOptRe.exec(line)) !== null) {
      semiHits.push({
        key: sm[1].toUpperCase(),
        index: sm.index,
        end: sm.index + sm[0].length,
      });
    }
    if (
      semiHits.length >= 2 &&
      /[;；]/.test(line) &&
      semiHits[0].index === 0 &&
      semiHits[0].key === 'A'
    ) {
      let ascending = true;
      for (let i = 1; i < semiHits.length; i += 1) {
        if (semiHits[i].key.charCodeAt(0) !== semiHits[i - 1].key.charCodeAt(0) + 1) {
          ascending = false;
          break;
        }
      }
      if (ascending) {
        matches.push(...semiHits);
      }
    }
  }

  if (matches.length === 0) return null;

  if (matches[0].index > 0 && matches.length < 2) {
    return null;
  }

  for (let i = 1; i < matches.length; i += 1) {
    if (matches[i].key.charCodeAt(0) <= matches[i - 1].key.charCodeAt(0)) {
      return null;
    }
  }

  const out: Array<{ key: string; content: string }> = [];

  // 容错恢复首项漏写 "A." 的同行选项（如 `m---<=0   B.++m>0   C.m++>0   D.--m<0`）
  if (allowMissingA && matches.length >= 2 && matches[0].key === 'B' && matches[0].index > 0) {
    const prefix = line.slice(0, matches[0].index).trim();
    if (
      prefix &&
      prefix.length <= 80 &&
      !/(?:[？?：:]$|下列|以下|正确的是|错误的是|说法|叙述|[（(]\s*[)）])/.test(prefix)
    ) {
      out.push({ key: 'A', content: prefix });
    }
  }

  for (let i = 0; i < matches.length; i += 1) {
    const start = matches[i].end;
    const isLast = i + 1 >= matches.length;
    const end = isLast ? line.length : matches[i + 1].index;
    const rawSlice = line.slice(start, end);
    const content = (isLast ? rawSlice : rawSlice.replace(/[;；]\s*$/, '')).trim();
    if (content) {
      out.push({ key: matches[i].key, content });
    }
  }
  return out.length > 0 ? out : null;
}

/**
 * 解析 Moodle GIFT 标准格式（支持单选、多选、判断、填空）
 */
function tryParseGiftFormat(rawText: string, defaultChapter = ''): ParsedQuestionDraft[] | null {
  const cleanLines = rawText
    .replace(/\r\n/g, '\n')
    .split('\n')
    .filter((l) => !l.trim().startsWith('//'));

  const cleaned = cleanLines.join('\n').trim();
  const giftSignal = /\{(?:\s*(?:T|F|TRUE|FALSE)\s*|[~=][^}]+)\}/i;
  if (!giftSignal.test(cleaned)) return null;

  const blocks = cleaned.split(/\n{2,}/).map((b) => b.trim()).filter(Boolean);
  const rawDrafts: Array<Partial<ParsedQuestionDraft>> = [];
  let currentChapter = defaultChapter.trim();

  for (let idx = 0; idx < blocks.length; idx += 1) {
    const block = blocks[idx];
    const catMatch = block.match(/^\$CATEGORY:\s*(.+)$/i);
    if (catMatch) {
      currentChapter = catMatch[1].trim();
      continue;
    }

    const braceMatch = block.match(/\{([\s\S]+?)\}/);
    if (!braceMatch || braceMatch.index === undefined) continue;

    let before = block.slice(0, braceMatch.index).trim();
    const after = block.slice(braceMatch.index + braceMatch[0].length).trim();
    const titleMatch = before.match(/^::([^:]+)::\s*/);
    const chapter = currentChapter;
    if (titleMatch) {
      before = before.slice(titleMatch[0].length).trim();
    }

    const inner = braceMatch[1].trim();
    const upperInner = inner.toUpperCase();

    if (['T', 'TRUE', 'F', 'FALSE'].includes(upperInner)) {
      rawDrafts.push({
        type: 'boolean',
        stem: `${before}${after ? ' ' + after : ''}`.trim(),
        answer: upperInner.startsWith('T') ? 'A' : 'B',
        chapterTitle: chapter,
      });
      continue;
    }

    // 拆解 = / ~ 选项条目
    const tokens: Array<{ prefix: '=' | '~'; text: string; isPositiveWeight: boolean }> = [];
    const itemRe = /([=~])\s*([^=~]+)/g;
    let im: RegExpExecArray | null;
    while ((im = itemRe.exec(inner)) !== null) {
      const prefix = im[1] as '=' | '~';
      let itemBody = im[2].trim();
      let isPos = prefix === '=';
      const weightMatch = itemBody.match(/^%(-?\d+(?:\.\d+)?)%\s*/);
      if (weightMatch) {
        isPos = Number(weightMatch[1]) > 0;
        itemBody = itemBody.slice(weightMatch[0].length).trim();
      }
      // 剥离 GIFT 反馈注释 `#feedback`
      const feedbackIdx = itemBody.indexOf('#');
      if (feedbackIdx >= 0) {
        itemBody = itemBody.slice(0, feedbackIdx).trim();
      }
      if (itemBody) {
        tokens.push({ prefix, text: itemBody, isPositiveWeight: isPos });
      }
    }

    if (tokens.length === 0) continue;

    // 全部是 `=` 且没有 `~` -> 填空题
    if (tokens.every((t) => t.prefix === '=')) {
      const fillStem = `${before}（____）${after}`.trim();
      const fillAnswer = tokens.map((t) => t.text).join('//');
      rawDrafts.push({
        type: 'fill',
        stem: fillStem,
        options: [],
        answer: fillAnswer,
        chapterTitle: chapter,
      });
      continue;
    }

    // 单选 / 多选
    const options: QuestionOption[] = tokens.slice(0, 8).map((t, oIdx) => ({
      key: String.fromCharCode(65 + oIdx),
      content: t.text,
    }));
    const correctKeys = tokens
      .slice(0, 8)
      .map((t, oIdx) => (t.isPositiveWeight ? String.fromCharCode(65 + oIdx) : ''))
      .filter(Boolean);

    rawDrafts.push({
      type: correctKeys.length > 1 ? 'multiple' : 'single',
      stem: `${before}${after ? ' ' + after : ''}`.trim(),
      options,
      answer: correctKeys.join(''),
      chapterTitle: chapter,
    });
  }

  if (rawDrafts.length === 0) return null;
  return validateDraftBatch(rawDrafts).drafts;
}

const ANSWER_KEY_HEADER_RE =
  /^(?:#{1,3}\s*)?(?:[【\[]?(?:附\s*[:：]\s*)?(?:试卷|本卷|综合|教材|习题)?\s*(?:参考答案|标准答案|答案与解析|参考答案及解析)[】\]]?\s*[:：]?|(?:answer\s*keys?|answers?|solutions?|key\s+to\s+exercises?)\s*[:：]?)\s*$/i;

/**
 * 识别文档后半段集中出现的“参考答案/标准答案”区块（供规则解析与 AI 分块回填答案使用）
 */
export function extractAnswerKeySection(rawText: string): {
  bodyText: string;
  answerKeyText: string;
} {
  const normalized = rawText.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length < 8) {
    return { bodyText: normalized, answerKeyText: '' };
  }

  // 只从文档 30% 位置以后寻找独立答案区标题，避免误伤开篇书名/卷头或单题“答案：A”
  // 若标题之后仍包含大量带完整 A./B. 选项的新题干，说明这是某一章自带的小节答案而非文末总答案区
  const minLineIndex = Math.floor(lines.length * 0.3);
  let splitIdx = -1;
  for (let i = minLineIndex; i < lines.length; i += 1) {
    if (!ANSWER_KEY_HEADER_RE.test(lines[i].trim())) continue;
    let trailingOptionLines = 0;
    let trailingHasInlineQuestions = false;
    for (let j = i + 1; j < lines.length; j += 1) {
      const jt = lines[j].trim();
      if (/^\s*[A-H]\s*[.、．)）]\s*\S/.test(jt)) {
        trailingOptionLines += 1;
        if (trailingOptionLines >= 4) break;
      }
      if (/^(?:【(?:参考代码实现|设计要点解析|输出结果|推荐方案|答案)】|(?:程序设计题|编程题|函数题)\s*\d+)/.test(jt)) {
        trailingHasInlineQuestions = true;
        break;
      }
    }
    if (trailingOptionLines < 4 && !trailingHasInlineQuestions) {
      splitIdx = i;
      break;
    }
  }

  if (splitIdx < 0) {
    return { bodyText: normalized, answerKeyText: '' };
  }

  const bodyText = lines.slice(0, splitIdx).join('\n').trim();
  const answerKeyText = lines.slice(splitIdx).join('\n').trim();
  return { bodyText, answerKeyText };
}

/**
 * 按当前文本块涉及的章节标题，从总参考答案区精准裁出对应章节答案（避免全书截断丢失后半部章节）
 */
export function extractChapterAnswerKeySlice(
  answerKeyText: string,
  chapterHints: string[],
  maxLength = 6000
): string {
  const trimmed = answerKeyText.trim();
  if (!trimmed) return '';
  if (!chapterHints.length) return trimmed.slice(0, 8000);

  const hintPairs = chapterHints
    .map((c) => ({
      full: normalizeChapterKey(c),
      core: extractCoreChapterKey(c),
    }))
    .filter((h) => Boolean(h.full));
  if (hintPairs.length === 0) return trimmed.slice(0, 8000);

  const sections: Array<{ fullKey: string; coreKey: string; lines: string[] }> = [];
  let current: { fullKey: string; coreKey: string; lines: string[] } | null = null;

  for (const rawLine of trimmed.split('\n')) {
    const ch = matchChapterHeading(rawLine);
    if (ch) {
      current = {
        fullKey: normalizeChapterKey(ch),
        coreKey: extractCoreChapterKey(ch),
        lines: [rawLine],
      };
      sections.push(current);
      continue;
    }
    if (current) {
      current.lines.push(rawLine);
    }
  }

  if (sections.length === 0) {
    return trimmed.slice(0, 8000);
  }

  const matched = sections.filter((sec) =>
    hintPairs.some(
      (h) =>
        sec.fullKey === h.full ||
        sec.coreKey === h.core ||
        (h.core.length >= 2 && (sec.fullKey.includes(h.core) || h.full.includes(sec.coreKey)))
    )
  );

  if (matched.length === 0) {
    return trimmed.slice(0, 8000);
  }

  return matched
    .map((sec) => sec.lines.join('\n'))
    .join('\n\n')
    .slice(0, maxLength);
}

export interface StructuredAnswerKey {
  hasHierarchy: boolean;
  totalEntries: number;
  byChapterSectionNum: Map<string, string>;
  byChapterNum: Map<string, string>;
  bySectionNum: Map<string, string>;
  flat: Map<number, string>;
}

function cleanParsedAnswerValue(rawVal: string, sectionType: QuestionType | null): string {
  const stripped = rawVal
    .trim()
    .replace(/[,，;；|｜\s]+$/g, '')
    .replace(/^[（(\[【\s]+|[）)\]】\s]+$/g, '')
    .replace(/[,，;；|｜.\s]+$/g, '')
    .trim();

  if (!stripped) return '';

  if (sectionType === 'boolean') {
    const tok = stripped.replace(/^[（(\[【\s]+|[）)\]】\s.。、,，]+$/g, '').trim();
    if (normalizeBooleanToken(tok)) {
      return tok;
    }
  }

  if (sectionType === 'single' || sectionType === 'multiple') {
    if (/^[A-Ha-h\s,，、.。()（）]+$/.test(stripped)) {
      const letters = stripped.toUpperCase().match(/[A-H]/g);
      if (letters && letters.length > 0) {
        return sectionType === 'single' ? letters[0] : Array.from(new Set(letters)).join('');
      }
    }
  }

  return stripped;
}

/**
 * 解析文末参考答案区：同时支持「章节 -> 大题型 -> 重置题号」分层结构与传统扁平全局序号
 */
export function parseStructuredAnswerKey(answerKeyText: string): StructuredAnswerKey {
  const result: StructuredAnswerKey = {
    hasHierarchy: false,
    totalEntries: 0,
    byChapterSectionNum: new Map<string, string>(),
    byChapterNum: new Map<string, string>(),
    bySectionNum: new Map<string, string>(),
    flat: new Map<number, string>(),
  };
  if (!answerKeyText.trim()) return result;

  const lines = answerKeyText.replace(/\r\n/g, '\n').split('\n');
  let curChapterKey = '';
  let curCoreChapterKey = '';
  let curSectionType: QuestionType | null = null;

  const tokenRe =
    /(?:^|(?<=[\s,，;；|｜、)）]))(?:[（(]\s*(\d{1,4})\s*[)）]\s*[.、．:：]?|(?:第\s*)?(\d{1,4})\s*(?:题)?\s*[.、．:：)）])\s*/g;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || ANSWER_KEY_HEADER_RE.test(line)) {
      continue;
    }

    const sec = matchSectionTypeHeading(line);
    if (sec) {
      curSectionType = sec.type;
      result.hasHierarchy = true;
      continue;
    }

    const ch = matchChapterHeading(line);
    if (ch) {
      curChapterKey = normalizeChapterKey(ch);
      curCoreChapterKey = extractCoreChapterKey(ch);
      curSectionType = null;
      result.hasHierarchy = true;
      continue;
    }

    const rangeRe =
      /(?:^|(?<=[\s,，;；|｜]))(\d{1,4})\s*[-~～至到]\s*(\d{1,4})\s*[:：.\s]\s*([A-H√✓×✗对错TF](?:[\s,，]?[A-H√✓×✗对错TF])+)(?=$|[\s,，;；|｜])/gi;
    let lineRemainder = line;
    const expandedRanges: Array<{ num: number; ans: string }> = [];
    lineRemainder = lineRemainder.replace(rangeRe, (full, sStr: string, eStr: string, seqRaw: string) => {
      const startNum = Number(sStr);
      const endNum = Number(eStr);
      const chars = seqRaw.replace(/[\s,，]/g, '').split('');
      if (endNum > startNum && endNum - startNum <= 200 && chars.length === endNum - startNum + 1) {
        for (let k = 0; k < chars.length; k += 1) {
          const ch = chars[k];
          let norm = ch.toUpperCase();
          if (ch === '√' || ch === '✓' || ch === '对' || norm === 'T') norm = 'A';
          else if (ch === '×' || ch === '✗' || ch === '错' || norm === 'F') norm = 'B';
          expandedRanges.push({ num: startNum + k, ans: norm });
        }
        return ' ';
      }
      return full;
    });

    for (const item of expandedRanges) {
      result.totalEntries += 1;
      result.flat.set(item.num, item.ans);
      if (curChapterKey && curSectionType) {
        result.byChapterSectionNum.set(`${curChapterKey}::${curSectionType}::${item.num}`, item.ans);
        if (curCoreChapterKey && curCoreChapterKey !== curChapterKey) {
          result.byChapterSectionNum.set(`${curCoreChapterKey}::${curSectionType}::${item.num}`, item.ans);
        }
      }
      if (curChapterKey) {
        result.byChapterNum.set(`${curChapterKey}::${item.num}`, item.ans);
        if (curCoreChapterKey && curCoreChapterKey !== curChapterKey) {
          result.byChapterNum.set(`${curCoreChapterKey}::${item.num}`, item.ans);
        }
      }
      if (curSectionType) {
        result.bySectionNum.set(`${curSectionType}::${item.num}`, item.ans);
      }
    }

    tokenRe.lastIndex = 0;
    const hits: Array<{ num: number; index: number; end: number }> = [];
    let m: RegExpExecArray | null;
    while ((m = tokenRe.exec(lineRemainder)) !== null) {
      const num = Number(m[1] || m[2]);
      if (num >= 1) {
        hits.push({ num, index: m.index, end: m.index + m[0].length });
      }
    }
    if (hits.length === 0) continue;

    for (let i = 0; i < hits.length; i += 1) {
      const num = hits[i].num;
      const valEnd = i + 1 < hits.length ? hits[i + 1].index : lineRemainder.length;
      const ans = cleanParsedAnswerValue(lineRemainder.slice(hits[i].end, valEnd), curSectionType);
      if (!ans) continue;

      result.totalEntries += 1;
      result.flat.set(num, ans);

      if (curChapterKey && curSectionType) {
        result.byChapterSectionNum.set(`${curChapterKey}::${curSectionType}::${num}`, ans);
        if (curCoreChapterKey && curCoreChapterKey !== curChapterKey) {
          result.byChapterSectionNum.set(`${curCoreChapterKey}::${curSectionType}::${num}`, ans);
        }
      }
      if (curChapterKey) {
        result.byChapterNum.set(`${curChapterKey}::${num}`, ans);
        if (curCoreChapterKey && curCoreChapterKey !== curChapterKey) {
          result.byChapterNum.set(`${curCoreChapterKey}::${num}`, ans);
        }
      }
      if (curSectionType) {
        result.bySectionNum.set(`${curSectionType}::${num}`, ans);
      }
    }
  }

  return result;
}

/**
 * 从文末集中参考答案区解析 题号(1-based) -> 答案 映射（兼容既有调用方）
 */
export function parseAnswerKeyMap(answerKeyText: string): Map<number, string> {
  return parseStructuredAnswerKey(answerKeyText).flat;
}

export function lookupHierarchicalAnswer(
  answerKey: StructuredAnswerKey,
  chapterTitle: string,
  tentativeType: QuestionType | null,
  questionNum: number | null,
  sectionOrdinal: number,
  globalOrdinal: number
): string {
  const chKey = normalizeChapterKey(chapterTitle);
  const coreChKey = extractCoreChapterKey(chapterTitle);
  const candidateNums = questionNum !== null ? [questionNum] : [sectionOrdinal];

  if (chKey && tentativeType) {
    for (const num of candidateNums) {
      const hit =
        answerKey.byChapterSectionNum.get(`${chKey}::${tentativeType}::${num}`) ||
        answerKey.byChapterSectionNum.get(`${coreChKey}::${tentativeType}::${num}`);
      if (hit) return hit;
    }
  }

  if (chKey && answerKey.byChapterSectionNum.size === 0) {
    for (const num of candidateNums) {
      const hit =
        answerKey.byChapterNum.get(`${chKey}::${num}`) ||
        answerKey.byChapterNum.get(`${coreChKey}::${num}`);
      if (hit) return hit;
    }
  }

  if (
    tentativeType &&
    answerKey.byChapterSectionNum.size === 0 &&
    answerKey.byChapterNum.size === 0
  ) {
    for (const num of candidateNums) {
      const hit = answerKey.bySectionNum.get(`${tentativeType}::${num}`);
      if (hit) return hit;
    }
  }

  // 分层参考答案严禁跨章节借用错位全局序号
  if (!answerKey.hasHierarchy) {
    return (
      answerKey.flat.get(questionNum ?? globalOrdinal) ||
      answerKey.flat.get(globalOrdinal) ||
      ''
    );
  }

  return '';
}

function dedentCodeLinesBlock(rawLines: string[]): string {
  const cleaned = rawLines.map((l) => l.replace(/\t/g, '    ').replace(/\s+$/g, ''));
  while (cleaned.length > 0 && !cleaned[0].trim()) cleaned.shift();
  while (cleaned.length > 0 && !cleaned[cleaned.length - 1].trim()) cleaned.pop();
  let minIndent = Infinity;
  for (const l of cleaned) {
    if (!l.trim()) continue;
    const m = l.match(/^(\s*)/);
    if (m && m[1].length < minIndent) {
      minIndent = m[1].length;
    }
  }
  if (!Number.isFinite(minIndent) || minIndent === 0) {
    return cleaned.join('\n');
  }
  return cleaned.map((l) => (l.trim() ? l.slice(minIndent) : '')).join('\n');
}

function fenceContiguousCodeInStem(stemLines: string[]): string {
  const joined = stemLines.join('\n').trim();
  if (!joined || joined.includes('```')) {
    return joined;
  }
  const hasCodeSignal = stemLines.some((l) => isCodeLikeLine(l));
  if (!hasCodeSignal) {
    return stemLines.map((l) => l.trim()).join('\n').trim();
  }

  const out: string[] = [];
  let codeBuf: string[] = [];

  const flushCodeBuf = () => {
    if (codeBuf.length === 0) return;
    const nonEmpty = codeBuf.filter((l) => l.trim().length > 0);
    if (nonEmpty.length >= 2) {
      const codeStr = dedentCodeLinesBlock(codeBuf);
      const lang = detectCodeLanguage(codeStr);
      out.push(`\`\`\`${lang === 'code' ? 'python' : lang}\n${codeStr}\n\`\`\``);
    } else {
      out.push(...codeBuf.map((l) => l.trim()).filter(Boolean));
    }
    codeBuf = [];
  };

  for (let i = 0; i < stemLines.length; i += 1) {
    const raw = stemLines[i];
    const t = raw.trim();
    const isImageTag = /^!\[[^\]]*\]\([^)]+\)$/.test(t);
    const nextTrim = stemLines[i + 1]?.trim() ?? '';
    const nextAfterTrim = stemLines[i + 2]?.trim() ?? '';
    const isLeadingCodeComment =
      /^(?:#(?!#)\s+|\/\/)/.test(t) && isCodeLikeLine(nextTrim);
    const isCode =
      !isImageTag &&
      (isCodeLikeLine(t) ||
        isLeadingCodeComment ||
        (codeBuf.length > 0 &&
          (/^[\u4e00-\u9fa5]/.test(t) === false || /^(?:#|\/\/)/.test(t)) &&
          !/^[（(]\s*\d+\s*[)）]/.test(t)));
    if (isCode) {
      codeBuf.push(raw);
    } else if (!t && codeBuf.length > 0) {
      // keep blank line only if next line is code (or comment immediately followed by code)
      if (
        isCodeLikeLine(nextTrim) ||
        (/^(?:#(?!#)\s+|\/\/)/.test(nextTrim) && isCodeLikeLine(nextAfterTrim))
      ) {
        codeBuf.push('');
      } else {
        flushCodeBuf();
      }
    } else {
      flushCodeBuf();
      if (t) out.push(t);
    }
  }
  flushCodeBuf();
  return out.join('\n').trim();
}

function splitInlineAnswerAndExplanation(rawTail: string): {
  answerPart: string;
  explanationPart: string;
} {
  const expSplitRe =
    /(?:\s+|(?<=[^\s]))[【\[]\s*(?:答案|试题|题目|参考)?\s*(?:解析|详解|分析|选型理由|设计要点解析)\s*[】\]]\s*[:：]?\s*/;
  const m = rawTail.match(expSplitRe);
  if (!m || m.index === undefined) {
    return { answerPart: rawTail.trim(), explanationPart: '' };
  }
  return {
    answerPart: rawTail.slice(0, m.index).trim(),
    explanationPart: rawTail.slice(m.index + m[0].length).trim(),
  };
}

export interface OptionScreenshotMeta {
  optionCount: number;
  answer: string;
}

export function parseStructuredText(
  rawText: string,
  defaultChapter = '',
  opts?: {
    optionScreenshotMap?: Map<string, OptionScreenshotMeta>;
    imageMetaMap?: Map<string, { width: number; height: number }>;
  }
): ParsedQuestionDraft[] {
  // 优先检测 GIFT 格式
  const giftResult = tryParseGiftFormat(rawText, defaultChapter);
  if (giftResult && giftResult.length > 0) {
    return giftResult;
  }

  // 预处理 Markdown <details><summary>...</summary>...</details> 折叠块，保留内部答案/解析
  const unwrappedText = rawText
    .replace(/<summary[^>]*>[\s\S]*?<\/summary>/gi, '\n')
    .replace(/<\/?details[^>]*>/gi, '\n');

  // 自动识别并剥离文末集中参考答案区，供无内联答案的试卷/教材自动回填
  const { bodyText, answerKeyText } = extractAnswerKeySection(unwrappedText);
  const answerKey = parseStructuredAnswerKey(answerKeyText);

  const normalized = (answerKey.totalEntries > 0 && bodyText ? bodyText : unwrappedText)
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\u00A0/g, ' ');

  const lines = normalized.split('\n');
  let currentChapter = defaultChapter.trim();
  let currentSectionType: QuestionType | null = null;
  let currentSubtypeTag = '';
  let sharedStemContext: { from: number; to: number; text: string } | null = null;
  let readingSharedStem = false;
  let inFencedStemCode = false;

  interface WorkingBlock {
    explicitType: QuestionType | null;
    subtypeTag: string;
    hasExplicitTypeTag: boolean;
    questionNum: number | null;
    startedWithParen: boolean;
    startedWithRightParen: boolean;
    inSubPartMode: boolean;
    stemLines: string[];
    options: QuestionOption[];
    checkedOptionKeys: string[];
    answer: string;
    answerLines: string[];
    answerCodeLines: string[];
    explanationLines: string[];
    chapterTitle: string;
    difficulty: number;
    tags: string[];
    readingExplanation: boolean;
    readingAnswerMode: 'none' | 'text' | 'code' | 'fenced';
    answerLastBullet: number;
    seenAnswerBullets: Set<number>;
    inPostOptionsCode: boolean;
    inStemCode: boolean;
    sourceLine: number;
  }

  const blocks: WorkingBlock[] = [];
  let active: WorkingBlock | null = null;

  const normalizeFillBlankLabels = (ans: string): string => {
    const trimmed = ans.trim();
    if (!/第[一二三四五六七八九十\d]+空\s*[:：]/.test(trimmed)) return trimmed;
    const parts: string[] = [];
    const re = /第[一二三四五六七八九十\d]+空\s*[:：]\s*/g;
    const hits: Array<{ end: number; idx: number }> = [];
    let hm: RegExpExecArray | null;
    while ((hm = re.exec(trimmed)) !== null) {
      hits.push({ idx: hm.index, end: hm.index + hm[0].length });
    }
    for (let i = 0; i < hits.length; i += 1) {
      const sliceEnd = i + 1 < hits.length ? hits[i + 1].idx : trimmed.length;
      const val = trimmed.slice(hits[i].end, sliceEnd).replace(/[\s;；,，]+$/, '').trim();
      if (val) parts.push(val);
    }
    return parts.length > 0 ? parts.join('|') : trimmed;
  };

  const flushActive = () => {
    if (active && active.stemLines.join('').trim()) {
      if (!active.answer.trim() && active.checkedOptionKeys.length > 0) {
        const sorted = Array.from(new Set(active.checkedOptionKeys)).sort();
        active.answer = sorted.join('');
        if (!active.explicitType) {
          active.explicitType = sorted.length > 1 ? 'multiple' : 'single';
        }
      }
      if (!active.answer.trim()) {
        if (active.answerCodeLines.length > 0) {
          const codeBody = dedentCodeLinesBlock(active.answerCodeLines);
          if (codeBody) {
            const lang = detectCodeLanguage(codeBody);
            active.answer = `\`\`\`${lang === 'code' ? 'python' : lang}\n${codeBody}\n\`\`\``;
          }
        } else if (active.answerLines.length > 0) {
          const cleanedAnsLines = active.answerLines.some((l) => l.includes('!['))
            ? active.answerLines.filter((l) => !/^[,\s，;；.。|｜]+$/.test(l.trim()))
            : active.answerLines;
          if (
            active.explicitType === 'fill' &&
            cleanedAnsLines.length > 1 &&
            cleanedAnsLines.every((l) => /^!\[[^\]]*\]\([^)]+\)$/.test(l.trim()))
          ) {
            active.answer = cleanedAnsLines.map((l) => l.trim()).join('|');
          } else {
            active.answer = cleanedAnsLines.join('\n').trim();
          }
        }
      }
      if (active.answer) {
        active.answer = normalizeFillBlankLabels(active.answer);
      }
      if (active.subtypeTag && !active.tags.includes(active.subtypeTag)) {
        active.tags.unshift(active.subtypeTag);
      }
      blocks.push(active);
    }
    active = null;
    inFencedStemCode = false;
  };

  const typeTagPrefixRe =
    /^(?:[【\[（(]\s*(单选题|多选题|多项选择题|单项选择题|单选|多选|不定项|程序判断题|代码判断题|判断题|是非题|判断|代码填空题|程序填空题|代码填空|填空题|填空|代码纠错题|代码纠错|改错题|场景选型题|场景选型|看片段写结果题|看片段写结果|程序设计题|程序编程题|代码编程题|算法编程题|编程大题|程序设计|编程题|函数题|简答题|简答|问答|论述)(?:\s*[,，]\s*\d+(?:\.\d+)?\s*分)?\s*[】\]）)])\s*/;
  const answerLineRe =
    /^(?:[【\[]?\s*(?:参考|标准|正确)?\s*答\s*案\s*[】\]]?|答|ANSWER)\s*[:：]\s*(.*)$/i;
  const answerNoColonRe =
    /^(?:[【\[]?\s*(?:参考|标准|正确)?\s*答\s*案\s*[】\]]?|ANSWER)(?:\s+(?!(?:解析|详解|分析)\b)(.+))?$/i;
  const answerBracketRe =
    /^[【\[]\s*(?:(?:参考|标准|正确)?\s*答\s*案|输出结果|推荐方案)\s*[】\]]\s*[:：]?\s*(.*)$/i;
  const multiAnswerTextRe =
    /^[【\[]\s*(?:参考答案与修改|参考答案与解析|参考答案及解析|参考解答)\s*[】\]]\s*[:：]?\s*(.*)$/i;
  const referenceCodeStartRe =
    /^[【\[]\s*(?:参考代码实现|参考代码|标准代码)\s*[】\]]\s*[:：]?\s*(.*)$/i;
  const explanationLineRe =
    /^(?:[【\[]?\s*(?:AI|智能|答案|试题|题目)?\s*(?:解析|详解|分析|选型理由|设计要点解析|要点解析)\s*[】\]]?|解析|EXPLANATION)\s*[:：]\s*(.*)$/i;
  const explanationBracketRe =
    /^[【\[]\s*(?:(?:AI|智能|答案|试题|题目)?\s*(?:解析|详解|分析)|选型理由|设计要点解析|要点解析)\s*[】\]]\s*[:：]?\s*(.*)$/i;
  const difficultyLineRe = /^(?:[【\[]?\s*难度\s*[】\]]?)\s*[:：]?\s*(\d)/;
  const chapterMetaLineRe = /^(?:[【\[]?\s*(?:章节|模块|分类)\s*[】\]]?)\s*[:：]\s*(.+)$/;
  const tagsLineRe = /^(?:[【\[]?\s*(?:标签|考点)\s*[】\]]?)\s*[:：]\s*(.+)$/;
  const sharedStemHeaderRe =
    /^[（(\[]\s*(\d{1,3})\s*[-~～至到、]\s*(\d{1,3})\s*题?\s*共用(?:题干|材料|资料|备选答案)[）)\]]\s*(.*)$/;
  const mdCheckboxOptionRe =
    /^\s*[-*]\s*\[([ xX])\]\s*(?:([A-H])\s*[.、．:：)）]\s*)?(.+)$/;
  const myAnswerOnlyRe =
    /^(?:我的答案|考生答案|学生答案|作答结果|你的答案)\s*[:：]/;
  const scoreOnlyRe = /^得分\s*[:：]\s*[\d.]+\s*分?$/;
  const pdfPageNoiseRe =
    /^(?:\d{1,3}\s*\/\s*\d{1,3}|-\s*\d{1,3}\s*-|第\s*\d{1,4}\s*页(?:\s*共\s*\d{1,4}\s*页)?|(?:.{0,24}\s*[-–—]\s*)?Page\s+\d+\s*(?:of|\/)\s*\d+|内部资料\s*严禁外传|机密文件\s*严禁复制)$/i;

  const isMetadataLine = (l: string): boolean =>
    answerLineRe.test(l) ||
    answerNoColonRe.test(l) ||
    answerBracketRe.test(l) ||
    multiAnswerTextRe.test(l) ||
    referenceCodeStartRe.test(l) ||
    explanationLineRe.test(l) ||
    explanationBracketRe.test(l) ||
    difficultyLineRe.test(l) ||
    chapterMetaLineRe.test(l) ||
    tagsLineRe.test(l);

  const createWorkingBlock = (
    overrides: Partial<WorkingBlock> & { sourceLine: number; stemLines: string[] }
  ): WorkingBlock => ({
    explicitType: currentSectionType,
    subtypeTag: currentSubtypeTag,
    hasExplicitTypeTag: false,
    questionNum: null,
    startedWithParen: false,
    startedWithRightParen: false,
    inSubPartMode: false,
    options: [],
    checkedOptionKeys: [],
    answer: '',
    answerLines: [],
    answerCodeLines: [],
    explanationLines: [],
    chapterTitle: currentChapter,
    difficulty: 2,
    tags: [],
    readingExplanation: false,
    readingAnswerMode: 'none',
    answerLastBullet: 0,
    seenAnswerBullets: new Set<number>(),
    inPostOptionsCode: false,
    inStemCode: false,
    ...overrides,
  });

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
    const lineNumber = lineIdx + 1;
    const rawLine = lines[lineIdx].replace(/\t/g, '    ').replace(/\s+$/g, '');
    const line = rawLine.trim();
    if (!line) {
      if (active?.readingAnswerMode === 'fenced') {
        active.answerLines.push('');
        continue;
      }
      if (active?.readingAnswerMode === 'code' && active.answerCodeLines.length > 0) {
        active.answerCodeLines.push('');
        continue;
      }
      if (active?.inStemCode && active.readingAnswerMode === 'none' && !active.readingExplanation) {
        const nextTrim = (lines[lineIdx + 1] ?? '').trim();
        const nextAfterTrim = (lines[lineIdx + 2] ?? '').trim();
        if (
          isCodeLikeLine(nextTrim) ||
          (/^(?:#(?!#)\s+|\/\/)/.test(nextTrim) && isCodeLikeLine(nextAfterTrim))
        ) {
          active.stemLines.push('');
          continue;
        }
      }
      if (active?.readingExplanation) {
        active.readingExplanation = false;
      }
      continue;
    }

    // 题干围栏代码块 ```...``` 状态机：保护代码内伪题号/伪选项/伪注释不被拆题或误认
    if (active && active.readingAnswerMode === 'none' && !active.readingExplanation) {
      if (inFencedStemCode) {
        active.stemLines.push(rawLine);
        if (line.startsWith('```')) {
          inFencedStemCode = false;
        }
        continue;
      }
      if (line.startsWith('```')) {
        inFencedStemCode = true;
        active.inStemCode = true;
        active.stemLines.push(rawLine);
        continue;
      }
    }

    if (pdfPageNoiseRe.test(line)) {
      continue;
    }

    // 共用题干提示行（如 `（1~2题共用题干）患者男，62岁...`）
    const sharedMatch = line.match(sharedStemHeaderRe);
    if (sharedMatch) {
      flushActive();
      const from = Number(sharedMatch[1]);
      const to = Number(sharedMatch[2]);
      const body = sharedMatch[3].trim();
      if (from >= 1 && to >= from) {
        sharedStemContext = { from, to, text: body ? `${line}` : line };
        readingSharedStem = true;
        continue;
      }
    }
    if (readingSharedStem && sharedStemContext) {
      const probeNoMd = line.replace(/^#{1,6}\s+/, '');
      if (matchQuestionStart(probeNoMd) || matchSectionTypeHeading(line) || matchChapterHeading(line)) {
        readingSharedStem = false;
      } else {
        sharedStemContext.text = `${sharedStemContext.text}\n${line}`.trim();
        continue;
      }
    }

    // 独立大图候选检测：若当前题已有实质文字答案，且紧跟一张独立大图（下一非空行为新章节/新题号/文档末尾），单独切出供视觉 OCR 研判
    if (active && /^!\[[^\]]*\]\(([^)\s]+)\)$/.test(line) && opts?.imageMetaMap) {
      const imgUrl = line.match(/^!\[[^\]]*\]\(([^)\s]+)\)$/)?.[1] || '';
      const imgMeta = opts.imageMetaMap.get(imgUrl);
      const isOptionShot = Boolean(opts.optionScreenshotMap?.has(imgUrl));
      const hasTextAnswer =
        Boolean(active.answer.trim() && !/^!\[[^\]]*\]\([^)]+\)$/.test(active.answer.trim())) ||
        active.answerLines.some((l) => l.trim() && !/^!\[[^\]]*\]\([^)]+\)$/.test(l.trim()));
      if (!isOptionShot && hasTextAnswer && imgMeta && imgMeta.width >= 350 && imgMeta.height >= 120) {
        let nextNonEmpty = '';
        for (let k = lineIdx + 1; k < lines.length; k += 1) {
          const cand = lines[k].trim();
          if (cand) {
            nextNonEmpty = cand;
            break;
          }
        }
        const nextIsBoundary =
          !nextNonEmpty ||
          Boolean(matchChapterHeading(nextNonEmpty)) ||
          Boolean(matchSectionTypeHeading(nextNonEmpty)) ||
          Boolean(matchQuestionStart(nextNonEmpty.replace(/^#{1,6}\s+/, '')));
        if (nextIsBoundary) {
          flushActive();
          active = createWorkingBlock({
            stemLines: [line],
            tags: ['纯图候选'],
            sourceLine: lineNumber,
          });
          continue;
        }
      }
    }

    // 在答案栅栏代码块 ```...``` 中：保留全部原始缩进与换行直到闭合栅栏（必须在章节/大题型标题前检查）
    if (active && active.readingAnswerMode === 'fenced') {
      active.answerLines.push(rawLine);
      if (line.startsWith('```')) {
        active.readingAnswerMode = 'text';
      }
      continue;
    }

    // 1. 大题型分组标题（必须在题号匹配之前检查，防止 `1.判断题` / `2.单选题` 被当成题目）
    const secMatch = matchSectionTypeHeading(line);
    if (secMatch) {
      flushActive();
      currentSectionType = secMatch.type;
      currentSubtypeTag = secMatch.subtypeTag || '';
      if (secMatch.partChapterTitle && !defaultChapter.trim()) {
        currentChapter = secMatch.partChapterTitle;
      }
      continue;
    }

    // 2. 章节标题（如 `习题1` / `第一章 概述` / `# 标题`）
    const chMatch = matchChapterHeading(line);
    let isSingleHashCodeComment = false;
    if (chMatch && /^#(?!#)\s+/.test(line) && active) {
      const bareHeading = line.replace(/^#\s+/, '').trim();
      const looksLikeStructuredChapterOrSection =
        Boolean(matchChapterHeading(bareHeading)) || Boolean(matchSectionTypeHeading(bareHeading));
      if (!looksLikeStructuredChapterOrSection) {
        let nextNonEmptyAfterHash = '';
        for (let k = lineIdx + 1; k < lines.length; k += 1) {
          const cand = lines[k].trim();
          if (cand) {
            nextNonEmptyAfterHash = cand;
            break;
          }
        }
        isSingleHashCodeComment =
          active.readingAnswerMode === 'code' ||
          (active.readingAnswerMode === 'text' && isCodeLikeLine(nextNonEmptyAfterHash)) ||
          (!active.answer.trim() &&
            active.readingAnswerMode === 'none' &&
            !active.readingExplanation &&
            (active.inStemCode || isCodeLikeLine(nextNonEmptyAfterHash)));
      }
    }
    if (chMatch && !isSingleHashCodeComment) {
      flushActive();
      currentChapter = chMatch;
      currentSectionType = null;
      currentSubtypeTag = '';
      continue;
    }

    // 3. 过滤文档封面/简介横幅（未进入任何章节或正式题目之前）
    if (
      !active &&
      blocks.length === 0 &&
      !currentChapter &&
      !currentSectionType &&
      !typeTagPrefixRe.test(line) &&
      !isMetadataLine(line) &&
      !splitInlineOptions(line)
    ) {
      if (
        /^《.+》/.test(line) ||
        /^(?:说明|目录|注)\s*[:：]/.test(line) ||
        /^(?:单选|多选|判断|填空|代码填空|程序设计)\s*\(\d+\)/.test(line) ||
        /^程序设计\s*\(\d+\)/.test(line)
      ) {
        continue;
      }
      if (!matchQuestionStart(line)) {
        let nextNonEmpty = '';
        for (let k = lineIdx + 1; k < lines.length; k += 1) {
          const candidate = lines[k].trim();
          if (candidate) {
            nextNonEmpty = candidate;
            break;
          }
        }
        if (
          nextNonEmpty &&
          (matchChapterHeading(nextNonEmpty) ||
            matchSectionTypeHeading(nextNonEmpty) ||
            matchQuestionStart(nextNonEmpty))
        ) {
          continue;
        }
      }
    }


    if (active && active.readingAnswerMode === 'text' && line.startsWith('```')) {
      active.answerLines.push(rawLine);
      if (!/^```[\s\S]*```$/.test(line) || line === '```' || /^```[a-zA-Z0-9_+#-]*$/.test(line)) {
        active.readingAnswerMode = 'fenced';
      }
      continue;
    }

    // 读取参考代码实现模式下：仅遇新大题型、新章节、解释说明块或下一个程序设计题标题才退出代码块
    if (active && active.readingAnswerMode === 'code') {
      const expAfterCode = line.match(explanationBracketRe) || line.match(explanationLineRe);
      if (expAfterCode) {
        active.readingAnswerMode = 'none';
        active.readingExplanation = true;
        if (expAfterCode[1].trim()) {
          active.explanationLines.push(expAfterCode[1].trim());
        }
        continue;
      }
      const nextProgMatch = matchQuestionStart(line);
      if (nextProgMatch && nextProgMatch.subtypeTag === '程序设计题') {
        // 交由下方 step 4 启动下一题
      } else {
        active.answerCodeLines.push(rawLine);
        continue;
      }
    }

    // Post-answer standalone image attachment (e.g., formula/solution screenshot right under `答案 A`)
    if (
      active &&
      active.answer &&
      !active.readingExplanation &&
      active.readingAnswerMode === 'none' &&
      /^!\[[^\]]*\]\([^)]+\)$/.test(line)
    ) {
      active.explanationLines.push(line);
      continue;
    }

    // Aiken 兼容性：如果当前题目已经填完 ANSWER 行且不在读取多行解析/多行答案中，遇到非元数据、非选项的新文本行时自动开启下一道无序号题目
    if (
      active &&
      active.answer &&
      !active.readingExplanation &&
      active.readingAnswerMode === 'none' &&
      !isMetadataLine(line) &&
      !splitInlineOptions(line) &&
      active.questionNum === null
    ) {
      flushActive();
    }

    // 4. 检测新题开始（兼容 Markdown `### 1. ...` 标题式题干）
    let workingLine = line.replace(/^#{1,6}\s+(?=(?:[（(\[]\s*(?:19|20)\d{2}|第\s*\d+\s*题|\d{1,4}\s*(?:\.(?!\d)|[、．)）])|[（(]\s*\d{1,4}\s*[)）]))/, '');
    let prefixType: QuestionType | null = null;
    let prefixSubtypeTag = '';
    const tagMatch = workingLine.match(typeTagPrefixRe);
    if (tagMatch) {
      const det = detectTypeFromLabel(tagMatch[1]);
      prefixType = det.type;
      prefixSubtypeTag = det.subtypeTag || '';
      workingLine = workingLine.slice(tagMatch[0].length).trim();
    }

    const bareQNum = matchBareQuestionNumberLine(workingLine);
    let qStartMatch = matchQuestionStart(workingLine);
    if (!qStartMatch && bareQNum !== null) {
      let nextNonEmpty = '';
      for (let k = lineIdx + 1; k < lines.length; k += 1) {
        const cand = lines[k].trim();
        if (cand) {
          nextNonEmpty = cand;
          break;
        }
      }
      const nextIsImageOrPrompt =
        Boolean(nextNonEmpty) &&
        (/^!\[[^\]]*\]\([^)]+\)$/.test(nextNonEmpty) ||
          /^(?:请|设|给定|样本|对于|已知|下面|下列|以下|如图|根据|\d+\))/.test(nextNonEmpty));
      if (nextIsImageOrPrompt) {
        qStartMatch = {
          num: bareQNum,
          rest: '',
          startedWithParen: false,
          isBareHeading: true,
        };
      }
    }

    let suppressAsNestedClause = false;
    if (qStartMatch && active) {
      // 在题干/选项阶段遇到 `(1)` 子要求（如程序设计题要求(1)(2)(3)），只要当前题本身不是 `(1)` 编号风格，不拆分成新题
      if (qStartMatch.startedWithParen && !active.startedWithParen) {
        suppressAsNestedClause = true;
      }
      // 在题干阶段遇到 `1)` / `2)` / `3)` 小问序号（如 `1) 线性回归... 2) 回归类...` 或 `重要参数：1)... 2)...`）
      if (
        !suppressAsNestedClause &&
        qStartMatch.startedWithRightParen &&
        !active.startedWithRightParen &&
        active.readingAnswerMode === 'none' &&
        !active.readingExplanation &&
        !active.answer
      ) {
        suppressAsNestedClause = true;
        active.inSubPartMode = true;
      }
      // 在题干阶段遇到多步计算题内部 `1. 初始化 ... 2. 基分类器 ...` / `第二次循环 -> 1. 更新 ...`
      if (
        !suppressAsNestedClause &&
        !qStartMatch.startedWithParen &&
        !qStartMatch.startedWithRightParen &&
        !qStartMatch.isBareHeading &&
        active.readingAnswerMode === 'none' &&
        !active.readingExplanation &&
        !active.answer &&
        active.options.length === 0
      ) {
        let prevStemNonEmpty = '';
        for (let s = active.stemLines.length - 1; s >= 0; s -= 1) {
          const st = active.stemLines[s].trim();
          if (st) {
            prevStemNonEmpty = st;
            break;
          }
        }
        const prevIsStepCue =
          /(?:第[一二三四五]次循环|第[一二三四五]步|步骤|重要参数|参数\s*[:：]|要求\s*[:：]|如下\s*[:：]|过程\s*[:：])/.test(
            prevStemNonEmpty
          );
        if (qStartMatch.num === 1 && prevIsStepCue) {
          suppressAsNestedClause = true;
          active.inSubPartMode = true;
        } else if (
          active.inSubPartMode &&
          qStartMatch.num >= 1 &&
          qStartMatch.num <= Math.max(4, (active.questionNum ?? 0) - 1) &&
          !/[?？]$/.test(qStartMatch.rest) &&
          active.questionNum !== null &&
          qStartMatch.num !== active.questionNum + 1
        ) {
          suppressAsNestedClause = true;
        }
      }
      // 在多行【参考答案与修改】/【参考答案与解析】中遇到 `1. ...` / `2. ...` 答案要点序号，智能区分答案要点与下一题题干
      if (active.readingAnswerMode === 'text' && !qStartMatch.startedWithParen && !qStartMatch.isBareHeading) {
        const rest = qStartMatch.rest;
        const looksLikeNewQuestionStem =
          /[：:?？]$/.test(rest) ||
          /^(?:指出下面|写出下面|简述|对比|请说明|阅读下面|补全下面|编写|某|下列|以下|在\s*.+?\s*中|当\s+.+?\s*时|为什么|场景\s*[:：]|程序设计题\s*\d+|程序编程题\s*\d+|代码编程题\s*\d+|算法编程题\s*\d+|编程大题\s*\d+|编程题\s*\d+|函数题\s*\d+)/.test(
            rest
          );
        const alreadySeenNum = active.seenAnswerBullets.has(qStartMatch.num);
        const isFirstBulletUnderQuestion =
          active.questionNum !== null &&
          qStartMatch.num <= active.questionNum &&
          !alreadySeenNum &&
          (active.hasExplicitTypeTag || !looksLikeNewQuestionStem);
        const isSequentialBullet =
          qStartMatch.num === active.answerLastBullet + 1 &&
          !alreadySeenNum &&
          (active.hasExplicitTypeTag || !looksLikeNewQuestionStem);

        if (!tagMatch && (isFirstBulletUnderQuestion || isSequentialBullet)) {
          suppressAsNestedClause = true;
          active.seenAnswerBullets.add(qStartMatch.num);
          active.answerLastBullet = qStartMatch.num;
        }
      }
    }

    if (
      !suppressAsNestedClause &&
      (qStartMatch ||
        (tagMatch &&
          workingLine.length > 0 &&
          !isMetadataLine(line)))
    ) {
      let stemText = qStartMatch ? qStartMatch.rest : workingLine;
      const innerTagMatch = stemText.match(typeTagPrefixRe);
      if (!prefixType && innerTagMatch) {
        const det = detectTypeFromLabel(innerTagMatch[1]);
        prefixType = det.type;
        prefixSubtypeTag = det.subtypeTag || '';
        stemText = stemText.slice(innerTagMatch[0].length).trim();
      }

      const inlineSplit = splitInlineOptions(stemText);
      let firstStem = stemText;
      let initialOpts: QuestionOption[] = [];
      if (inlineSplit && inlineSplit.length >= 2) {
        const firstOptIdx = stemText.search(
          /\s+(?:[（(]\s*[A-H]\s*[)）]|[A-H]\s*[.、．:：)）])/
        );
        if (firstOptIdx > 0) {
          firstStem = stemText.slice(0, firstOptIdx).trim();
          initialOpts = inlineSplit;
        }
      }

      // 对连续重复粘贴的同题号同题干去重（不覆盖已采集的选项或答案）
      if (
        active &&
        qStartMatch &&
        active.options.length === 0 &&
        !active.answer &&
        active.questionNum === qStartMatch.num &&
        active.stemLines.length === 1 &&
        active.stemLines[0] === firstStem
      ) {
        continue;
      }

      const initialStemLines: string[] = [];
      if (
        sharedStemContext &&
        qStartMatch &&
        qStartMatch.num >= sharedStemContext.from &&
        qStartMatch.num <= sharedStemContext.to
      ) {
        initialStemLines.push(sharedStemContext.text);
      }
      if (firstStem) initialStemLines.push(firstStem);

      flushActive();
      active = createWorkingBlock({
        explicitType: qStartMatch?.explicitType ?? prefixType ?? currentSectionType,
        subtypeTag: qStartMatch?.subtypeTag || prefixSubtypeTag || currentSubtypeTag,
        hasExplicitTypeTag: Boolean(tagMatch || innerTagMatch),
        questionNum: qStartMatch ? qStartMatch.num : null,
        startedWithParen: Boolean(qStartMatch?.startedWithParen),
        startedWithRightParen: Boolean(qStartMatch?.startedWithRightParen),
        stemLines: initialStemLines,
        options: initialOpts,
        inStemCode: firstStem ? isCodeLikeLine(firstStem) : false,
        sourceLine: lineNumber,
      });
      continue;
    }

    if (!active) {
      if (!isMetadataLine(line) && !splitInlineOptions(line)) {
        active = createWorkingBlock({
          explicitType: prefixType ?? currentSectionType,
          subtypeTag: prefixSubtypeTag || currentSubtypeTag,
          stemLines: [rawLine],
          inStemCode: isCodeLikeLine(workingLine),
          sourceLine: lineNumber,
        });
      }
      continue;
    }

    // 5. 元数据行：参考代码 / 多行答案与修改 / 单行答案与解析 / 难度 / 章节 / 标签
    const refCodeMatch = line.match(referenceCodeStartRe);
    if (refCodeMatch) {
      active.readingAnswerMode = 'code';
      active.readingExplanation = false;
      active.inPostOptionsCode = false;
      if (refCodeMatch[1].trim()) {
        active.answerCodeLines.push(refCodeMatch[1].trim());
      }
      if (!active.subtypeTag) {
        active.subtypeTag = '程序设计题';
      }
      continue;
    }

    const multiAnsMatch = line.match(multiAnswerTextRe);
    if (multiAnsMatch) {
      active.readingAnswerMode = 'text';
      active.readingExplanation = false;
      active.inPostOptionsCode = false;
      const tail = multiAnsMatch[1].trim();
      if (tail) {
        const sub = matchQuestionStart(tail);
        if (sub) {
          active.seenAnswerBullets.add(sub.num);
          active.answerLastBullet = sub.num;
        }
        active.answerLines.push(tail);
      }
      continue;
    }

    // 超星学习通 / 雨课堂脏复制行清理：忽略单独的“我的答案”或“得分”，同行含“正确答案”时剥离前后杂音
    if (scoreOnlyRe.test(line)) {
      continue;
    }
    let normalizedMetaLine = line;
    if (myAnswerOnlyRe.test(normalizedMetaLine)) {
      const rightAnsIdx = normalizedMetaLine.search(/(?:正确答案|参考答案|标准答案)\s*[:：]/);
      if (rightAnsIdx < 0) {
        continue;
      }
      normalizedMetaLine = normalizedMetaLine.slice(rightAnsIdx).trim();
    }
    if (/(?:正确答案|参考答案|标准答案)\s*[:：]/.test(normalizedMetaLine)) {
      normalizedMetaLine = normalizedMetaLine.replace(/\s+得分\s*[:：]\s*[\d.]+\s*分?\s*$/, '').trim();
    }

    const ansMatch =
      normalizedMetaLine.match(answerLineRe) ||
      normalizedMetaLine.match(answerBracketRe) ||
      normalizedMetaLine.match(answerNoColonRe);
    if (ansMatch) {
      active.readingAnswerMode = 'none';
      active.readingExplanation = false;
      active.inPostOptionsCode = false;
      const { answerPart, explanationPart } = splitInlineAnswerAndExplanation(ansMatch[1] ?? '');
      if (answerPart) {
        if (answerPart.startsWith('```') && !/^```[\s\S]+```$/.test(answerPart)) {
          active.answerLines.push(answerPart);
          active.readingAnswerMode = 'fenced';
        } else if (
          active.explicitType === 'short' ||
          /^(?:\d+\s*[.、．)）]|[（(]\s*\d+\s*[)）]|[①-⑳])/.test(answerPart)
        ) {
          active.answerLines.push(answerPart);
          active.readingAnswerMode = 'text';
          const sub = matchQuestionStart(answerPart);
          if (sub && !sub.startedWithParen) {
            active.seenAnswerBullets.add(sub.num);
            active.answerLastBullet = sub.num;
          }
        } else {
          active.answer = answerPart;
        }
      } else {
        active.readingAnswerMode = 'text';
      }
      if (explanationPart) {
        active.readingExplanation = true;
        active.explanationLines.push(explanationPart);
      }
      continue;
    }

    const expMatch = line.match(explanationBracketRe) || line.match(explanationLineRe);
    if (expMatch) {
      active.readingAnswerMode = 'none';
      active.readingExplanation = true;
      active.inPostOptionsCode = false;
      if (expMatch[1].trim()) {
        active.explanationLines.push(expMatch[1].trim());
      }
      continue;
    }

    const diffMatch = line.match(difficultyLineRe);
    if (diffMatch) {
      active.difficulty = Number(diffMatch[1]) || 2;
      continue;
    }

    const chMetaMatch = line.match(chapterMetaLineRe);
    if (chMetaMatch) {
      active.chapterTitle = chMetaMatch[1].trim();
      continue;
    }

    const tagMetaMatch = line.match(tagsLineRe);
    if (tagMetaMatch) {
      active.tags = tagMetaMatch[1]
        .split(/[,，、;；\s]+/)
        .map((t) => t.trim())
        .filter(Boolean);
      continue;
    }

    // 6. 选项之后附加的独立代码块（如题干先写 A~D 选项、末尾再附 class/import 代码块）：归入题干而非污染选项 D
    if (!active.readingExplanation && active.readingAnswerMode === 'none' && active.options.length >= 2) {
      if (active.inPostOptionsCode) {
        active.stemLines.push(rawLine);
        continue;
      }
      const lastOpt = active.options[active.options.length - 1];
      if (TOP_LEVEL_CODE_START_RE.test(line) && !hasUnclosedBrace(lastOpt.content)) {
        active.inPostOptionsCode = true;
        active.stemLines.push(rawLine);
        continue;
      }
    }

    // 7. 已集齐选项的选择题后紧跟漏写题号的新选择题题干时自动拆题
    if (
      !active.readingExplanation &&
      active.readingAnswerMode === 'none' &&
      !active.inPostOptionsCode &&
      active.options.length >= 3 &&
      !hasUnclosedBrace(active.options[active.options.length - 1].content) &&
      !splitInlineOptions(line) &&
      !/^[①-⑳]/.test(line) &&
      !isCodeLikeLine(line) &&
      /(?:[（(]\s*[)）]\s*[。.?？]?$|[？?]$|(?:下列|以下|对于|用下列|关于).*(?:正确的是|错误的是|的是|说法|叙述|代码))/.test(
        line
      )
    ) {
      flushActive();
      active = createWorkingBlock({
        stemLines: [rawLine],
        sourceLine: lineNumber,
      });
      continue;
    }

    // 8. 判断题分组内无序号连续命题按完整句自动拆题
    if (
      currentSectionType === 'boolean' &&
      active.explicitType === 'boolean' &&
      active.questionNum === null &&
      active.options.length === 0 &&
      !active.answer &&
      !active.readingExplanation &&
      active.readingAnswerMode === 'none' &&
      !active.inStemCode
    ) {
      if (isCodeLikeLine(line)) {
        active.inStemCode = true;
        active.stemLines.push(rawLine);
        continue;
      }
      if (/^!\[[^\]]*\]\([^)]+\)$/.test(line)) {
        active.stemLines.push(rawLine);
        continue;
      }
      const prevStemLine = (active.stemLines[active.stemLines.length - 1] || '').trim();
      if (/[。！？?!）)]$/.test(prevStemLine)) {
        flushActive();
        active = createWorkingBlock({
          stemLines: [rawLine],
          sourceLine: lineNumber,
        });
        continue;
      }
    }

    // 9. 选项行（支持 Markdown 复选框 `- [x]`、含图网格选项行 `A B C D`、以及小写英文选项 `a) b)`）
    if (!active.readingExplanation && active.readingAnswerMode === 'none') {
      const mdCheckMatch = line.match(mdCheckboxOptionRe);
      if (mdCheckMatch) {
        const isChecked = mdCheckMatch[1].toLowerCase() === 'x';
        const optKey = (mdCheckMatch[2] || String.fromCharCode(65 + active.options.length)).toUpperCase();
        const optContent = mdCheckMatch[3].trim();
        const existingIdx = active.options.findIndex((o) => o.key === optKey);
        if (existingIdx >= 0) {
          active.options[existingIdx] = { key: optKey, content: optContent };
        } else {
          active.options.push({ key: optKey, content: optContent });
        }
        if (isChecked && !active.checkedOptionKeys.includes(optKey)) {
          active.checkedOptionKeys.push(optKey);
        }
        continue;
      }

      if (active.options.length === 0 && /^A(?:\s+[B-H]){1,7}$/.test(line)) {
        const letters = line.split(/\s+/);
        let contiguous = true;
        for (let li = 1; li < letters.length; li += 1) {
          if (letters[li].charCodeAt(0) !== letters[li - 1].charCodeAt(0) + 1) {
            contiguous = false;
            break;
          }
        }
        if (contiguous) {
          let trailingImgCount = 0;
          for (let si = active.stemLines.length - 1; si >= 0; si -= 1) {
            if (/^!\[[^\]]*\]\([^)]+\)$/.test(active.stemLines[si].trim())) {
              trailingImgCount += 1;
            } else {
              break;
            }
          }
          if (trailingImgCount === letters.length) {
            const imgs = active.stemLines
              .splice(active.stemLines.length - trailingImgCount, trailingImgCount)
              .map((s) => s.trim());
            active.options = letters.map((k, idx) => ({ key: k, content: imgs[idx] }));
            continue;
          }
          if (active.stemLines.some((s) => /^!\[[^\]]*\]\([^)]+\)$/.test(s.trim()))) {
            active.options = letters.map((k) => ({ key: k, content: `见题图选项 ${k}` }));
            continue;
          }
        }
      }

      const opts = splitInlineOptions(line, active.options.length === 0, active.options.length > 0);
      if (opts && opts.length > 0) {
        for (const opt of opts) {
          const existingIdx = active.options.findIndex((o) => o.key === opt.key);
          if (existingIdx >= 0) {
            active.options[existingIdx] = opt;
          } else {
            active.options.push(opt);
          }
        }
        continue;
      }
    }

    if (active.readingAnswerMode === 'text') {
      active.answerLines.push(rawLine);
    } else if (active.readingExplanation) {
      active.explanationLines.push(line);
    } else if (active.options.length > 0) {
      const last = active.options[active.options.length - 1];
      const useNewline =
        /[{;}]$/.test(last.content) || /^[{}①-⑳]/.test(line) || isCodeLikeLine(line);
      last.content = `${last.content}${useNewline ? '\n' : ' '}${line}`.trim();
    } else {
      if (isCodeLikeLine(line) || line.startsWith('```') || isSingleHashCodeComment) {
        active.inStemCode = true;
      }
      active.stemLines.push(rawLine);
    }
  }

  flushActive();

  const lastNumByBucket = new Map<string, number>();

  const standaloneImgLineRe = /^!\[[^\]]*\]\(([^)\s]+)\)$/;
  const lectureNoteTaskVerbRe =
    /(?:请|写出|画出|简述|论述|计算(?!方法|方式)|证明|为什么|哪个|哪些)/;
  const solutionPromptVerbRe =
    /(?:写出|画出|计算|要求给出|简述|论述|为什么|是否|构建|设计|求|证明|分析|比较|说明|交叉检验|交叉验证)/;

  const rawDrafts: ParsedQuestionDraft[] = [];

  for (let idx = 0; idx < blocks.length; idx += 1) {
    const b = blocks[idx];
    const stemLinesCopy = [...b.stemLines];
    let options = [...b.options];
    let explicitType = b.explicitType;
    const tags = [...b.tags];
    let explanation = b.explanationLines.join('\n').trim();
    let stem = b.inStemCode
      ? fenceContiguousCodeInStem(stemLinesCopy)
      : stemLinesCopy.map((l) => l.trim()).join('\n').trim();
    let rawAnswer = b.answer.trim();

    // Filter pure sklearn/API lecture-note blocks
    if (
      options.length === 0 &&
      !rawAnswer &&
      !FILL_BLANK_SLOT_RE.test(stem) &&
      !/[?？]/.test(stem) &&
      !lectureNoteTaskVerbRe.test(stem) &&
      /(?:^|\n)\s*重要参数/.test(stem)
    ) {
      continue;
    }

    // Filter pure lecture outline paragraphs (no number, no type tag, no options, no answer, no image, no prompt signal)
    if (
      b.questionNum === null &&
      !b.hasExplicitTypeTag &&
      !explicitType &&
      options.length === 0 &&
      !rawAnswer &&
      b.answerLines.length === 0 &&
      b.answerCodeLines.length === 0 &&
      !stem.includes('![') &&
      !/[?？]/.test(stem) &&
      !FILL_BLANK_SLOT_RE.test(stem) &&
      !/[（(]\s*[)）]/.test(stem) &&
      !/(?:简述|试述|计算|求|写出|设计|证明|画|判断|选择|下列|以下|说明|分析|比较|举例)/.test(stem)
    ) {
      continue;
    }

    // Online-homework option-screenshot auto-fill (green-dot selected radio/checkbox)
    if (options.length === 0 && !rawAnswer && opts?.optionScreenshotMap) {
      const stemImgMatches = Array.from(stem.matchAll(/!\[[^\]]*\]\(([^)\s]+)\)/g));
      for (const im of stemImgMatches) {
        const meta = opts.optionScreenshotMap.get(im[1]);
        if (meta && meta.optionCount >= 2 && meta.answer) {
          options = Array.from({ length: meta.optionCount }, (_, oi) => ({
            key: String.fromCharCode(65 + oi),
            content: `见题图选项 ${String.fromCharCode(65 + oi)}`,
          }));
          rawAnswer = meta.answer;
          explicitType = meta.answer.length > 1 ? 'multiple' : 'single';
          if (!tags.includes('截图选项')) tags.push('截图选项');
          break;
        }
      }
    }

    // Implicit image-choice binding (e.g. Ch5 Q4: 3 plots + `答案 C`, Ch8 Q11: 1 composite plot + `答案：B`)
    const hasExplicitUnderlineBlank = /_{3,}|＿{3,}|（____）/.test(stem);
    if (
      options.length === 0 &&
      !hasExplicitUnderlineBlank &&
      stem.includes('![') &&
      rawAnswer
    ) {
      const compactAns = rawAnswer.replace(/[\s,，、]/g, '').toUpperCase();
      if (/^[A-F]{1,6}$/.test(compactAns)) {
        const ansLetters = Array.from(new Set(compactAns.split(''))).sort();
        const maxLetterIdx = Math.max(...ansLetters.map((ch) => ch.charCodeAt(0) - 65));
        let trailingImgCount = 0;
        for (let si = stemLinesCopy.length - 1; si >= 0; si -= 1) {
          if (standaloneImgLineRe.test(stemLinesCopy[si].trim())) {
            trailingImgCount += 1;
          } else {
            break;
          }
        }
        if (trailingImgCount >= 2 && trailingImgCount <= 6 && maxLetterIdx < trailingImgCount) {
          const imgs = stemLinesCopy
            .splice(stemLinesCopy.length - trailingImgCount, trailingImgCount)
            .map((s) => s.trim());
          options = imgs.map((imgMd, oi) => ({
            key: String.fromCharCode(65 + oi),
            content: imgMd,
          }));
          stem = b.inStemCode
            ? fenceContiguousCodeInStem(stemLinesCopy)
            : stemLinesCopy.map((l) => l.trim()).join('\n').trim();
        } else {
          const optCount = Math.max(4, maxLetterIdx + 1);
          options = Array.from({ length: optCount }, (_, oi) => ({
            key: String.fromCharCode(65 + oi),
            content: `见题图选项 ${String.fromCharCode(65 + oi)}`,
          }));
        }
        rawAnswer = ansLetters.join('');
        explicitType = ansLetters.length > 1 ? 'multiple' : 'single';
      }
    }

    // Trailing solution screenshot separation when there is no explicit `答案：` line
    if (options.length === 0 && !rawAnswer && stemLinesCopy.length >= 2) {
      let endIdx = stemLinesCopy.length - 1;
      const trailingConclusion: string[] = [];
      const lastTrim = stemLinesCopy[endIdx].trim();
      if (
        !standaloneImgLineRe.test(lastTrim) &&
        /^(?:因此|所以|综上|由此)/.test(lastTrim) &&
        endIdx >= 1 &&
        standaloneImgLineRe.test(stemLinesCopy[endIdx - 1].trim())
      ) {
        trailingConclusion.unshift(lastTrim);
        endIdx -= 1;
      }
      const trailingImgs: string[] = [];
      while (endIdx >= 0 && standaloneImgLineRe.test(stemLinesCopy[endIdx].trim())) {
        trailingImgs.unshift(stemLinesCopy[endIdx].trim());
        endIdx -= 1;
      }
      if (trailingImgs.length > 0 && endIdx >= 0) {
        const prefixLines = stemLinesCopy.slice(0, endIdx + 1);
        const prefixText = prefixLines.map((l) => l.trim()).join('\n').trim();
        const prefixPlain = prefixText.replace(/!\[[^\]]*\]\([^)]+\)/g, '').trim();
        const prefixHasImg = prefixText.includes('![');
        const looksLikeSolutionPrompt =
          /[?？]/.test(prefixPlain) ||
          FILL_BLANK_SLOT_RE.test(prefixPlain) ||
          /[（(]\s*1\s*[)）]/.test(prefixPlain) ||
          solutionPromptVerbRe.test(prefixPlain) ||
          (!prefixHasImg && prefixPlain.length > 0 && prefixPlain.length <= 24);
        if (prefixPlain.length > 0 && looksLikeSolutionPrompt) {
          stemLinesCopy.splice(endIdx + 1);
          stem = b.inStemCode
            ? fenceContiguousCodeInStem(stemLinesCopy)
            : stemLinesCopy.map((l) => l.trim()).join('\n').trim();
          rawAnswer = [...trailingImgs, ...trailingConclusion].join('\n').trim();
          explicitType = 'short';
        }
      }
    }

    if (!rawAnswer) {
      const inlineAnsRe = /[（(]\s*([A-H]{1,8}|对|错|正确|错误|√|✓|×|✗|X)\s*[)）]/;
      const m = stem.match(inlineAnsRe);
      if (m) {
        rawAnswer = m[1];
        stem = stem.replace(m[0], '（   ）');
      }
    }

    const tentativeType: QuestionType | null =
      explicitType ?? (options.length >= 2 ? 'single' : null);
    const bucketKey = `${normalizeChapterKey(b.chapterTitle)}::${tentativeType || 'unknown'}`;
    const sectionOrdinal = (lastNumByBucket.get(bucketKey) ?? 0) + 1;
    const effectiveNum = b.questionNum ?? sectionOrdinal;
    lastNumByBucket.set(bucketKey, effectiveNum);

    if (!rawAnswer && answerKey.totalEntries > 0) {
      rawAnswer = lookupHierarchicalAnswer(
        answerKey,
        b.chapterTitle,
        tentativeType,
        b.questionNum,
        sectionOrdinal,
        idx + 1
      );
    }

    // Trailing `( )` / `（）` with a non-letter formula/long answer (e.g. Ch8 Q14) should be `short`, not `fill`
    let finalType = inferQuestionType(explicitType, stem, options, rawAnswer);
    if (
      finalType === 'fill' &&
      !explicitType &&
      options.length === 0 &&
      !/_{3,}|＿{3,}|（____）/.test(stem) &&
      /[（(]\s*[)）]\s*$/.test(stem.trim()) &&
      rawAnswer.includes('=')
    ) {
      finalType = 'short';
    }
    // Image-only answers should classify as `short` so students aren't asked to type markdown URLs into fill blanks
    if (
      options.length === 0 &&
      rawAnswer.includes('![') &&
      (!explicitType || explicitType === 'fill')
    ) {
      const ansTextOnly = rawAnswer
        .replace(/!\[[^\]]*\]\([^)]+\)/g, '')
        .replace(/[（(]\s*\d{1,2}\s*[)）]/g, '')
        .replace(/[\s,，;；:：.。|｜]+/g, '');
      if (ansTextOnly.length < 4) {
        finalType = 'short';
      }
    }

    rawDrafts.push(
      normalizeAndValidateDraft(
        {
          type: finalType,
          stem,
          options,
          answer: rawAnswer,
          explanation,
          chapterTitle: b.chapterTitle,
          difficulty: b.difficulty,
          tags,
          sourceLine: b.sourceLine,
        },
        rawDrafts.length
      )
    );
  }

  return validateDraftBatch(rawDrafts).drafts;
}

function normalizeHeaderName(key: string): string {
  return key.trim().toLowerCase().replace(/[\s_（）()【】\[\]]/g, '');
}

function getRowField(row: Record<string, unknown>, aliases: string[]): string {
  for (const [k, v] of Object.entries(row)) {
    const norm = normalizeHeaderName(k);
    if (aliases.includes(norm)) {
      return String(v ?? '').trim();
    }
  }
  return '';
}

const STEM_HEADER_ALIASES = [
  '题干',
  '题目',
  '问题',
  '内容',
  '试题内容',
  '题面',
  '题目内容',
  '试题',
  '试题题干',
  '题目描述',
  'stem',
  'question',
  'questiontext',
];

const ANSWER_HEADER_ALIASES = [
  '答案',
  '正确答案',
  '参考答案',
  '标准答案',
  '标答',
  '参考标答',
  '标准标答',
  'answer',
  'correctanswer',
];

export function parseTabularRecords(
  rows: Array<Record<string, unknown>>,
  defaultChapter = ''
): ParsedQuestionDraft[] {
  const optionAliases: Array<{ key: string; aliases: string[] }> = [
    { key: 'A', aliases: ['a', '选项a', 'optiona', '选项1'] },
    { key: 'B', aliases: ['b', '选项b', 'optionb', '选项2'] },
    { key: 'C', aliases: ['c', '选项c', 'optionc', '选项3'] },
    { key: 'D', aliases: ['d', '选项d', 'optiond', '选项4'] },
    { key: 'E', aliases: ['e', '选项e', 'optione', '选项5'] },
    { key: 'F', aliases: ['f', '选项f', 'optionf', '选项6'] },
    { key: 'G', aliases: ['g', '选项g', 'optiong', '选项7'] },
    { key: 'H', aliases: ['h', '选项h', 'optionh', '选项8'] },
  ];

  const rawDrafts: ParsedQuestionDraft[] = [];

  rows.forEach((row, idx) => {
    const stem = getRowField(row, STEM_HEADER_ALIASES);
    if (!stem) return;

    const rawType = getRowField(row, ['题型', '类型', '题目类型', '试题类型', 'type', 'questiontype']);
    const rawAnswer = getRowField(row, ANSWER_HEADER_ALIASES);
    const explanation = getRowField(row, [
      '解析',
      '答案解析',
      '试题解析',
      '详解',
      '分析',
      'explanation',
      'analysis',
    ]);
    const chapterTitle =
      getRowField(row, ['章节', '所属章节', '分类', '模块', 'chapter', 'chaptertitle']) ||
      defaultChapter;
    const rawDifficulty = getRowField(row, ['难度', '难易度', 'difficulty']);
    const rawTags = getRowField(row, ['标签', '考点', '知识点', 'tags']);

    let options: QuestionOption[] = [];
    for (const oa of optionAliases) {
      const val = getRowField(row, oa.aliases);
      if (val) {
        options.push({ key: oa.key, content: val.replace(/^[A-H][.、:：\s]+/, '').trim() });
      }
    }

    if (options.length === 0) {
      const combinedOptions = getRowField(row, ['选项', '候选选项', 'options']);
      if (combinedOptions) {
        const inline = splitInlineOptions(combinedOptions.replace(/\n+/g, ' '));
        if (inline) {
          options = inline;
        } else {
          options = combinedOptions
            .split(/[\n;；|]+/)
            .map((s) => s.trim())
            .filter(Boolean)
            .map((s, oIdx) => ({
              key: String.fromCharCode(65 + oIdx),
              content: s.replace(/^[A-H][.、:：\s]+/, '').trim(),
            }));
        }
      }
    }

    const explicitType = detectTypeFromLabel(rawType);
    const inferredType = inferQuestionType(explicitType.type, stem, options, rawAnswer);
    const parsedTags = rawTags
      ? rawTags
          .split(/[,，、;；\s]+/)
          .map((t) => t.trim())
          .filter(Boolean)
      : [];
    if (explicitType.subtypeTag && !parsedTags.includes(explicitType.subtypeTag)) {
      parsedTags.push(explicitType.subtypeTag);
    }

    rawDrafts.push(
      normalizeAndValidateDraft(
        {
          type: inferredType,
          stem,
          options,
          answer: rawAnswer,
          explanation,
          chapterTitle,
          difficulty: Number(rawDifficulty) || 2,
          tags: parsedTags,
        },
        idx
      )
    );
  });

  return validateDraftBatch(rawDrafts).drafts;
}

export function parseSpreadsheetBuffer(
  buffer: Buffer,
  ext: string,
  defaultChapter = ''
): ParsedQuestionDraft[] {
  let workbook: xlsxNamespace.WorkBook;
  if (ext === '.csv') {
    const text = decodeBufferToText(buffer);
    workbook = XLSX.read(text, { type: 'string' });
  } else {
    workbook = XLSX.read(buffer, { type: 'buffer' });
  }

  const allDrafts: ParsedQuestionDraft[] = [];
  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) continue;
    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' });
    if (rows.length === 0) continue;
    const sheetChapter =
      defaultChapter ||
      (workbook.SheetNames.length > 1 && !/^sheet\d+$/i.test(sheetName) ? sheetName : '');
    const parsed = parseTabularRecords(rows, sheetChapter);
    allDrafts.push(...parsed);
  }

  return validateDraftBatch(allDrafts).drafts;
}

export function parseJsonBuffer(buffer: Buffer, defaultChapter = ''): ParsedQuestionDraft[] {
  const raw = decodeBufferToText(buffer);
  const data = JSON.parse(raw) as unknown;
  const list = Array.isArray(data)
    ? data
    : Array.isArray((data as { questions?: unknown[] })?.questions)
      ? (data as { questions: unknown[] }).questions
      : [];

  const rawDrafts = list
    .map((item, idx) => {
      const obj = item as Record<string, unknown>;
      const stem = String(obj.stem ?? obj.question ?? '').trim();
      if (!stem) return null;
      const options: QuestionOption[] = Array.isArray(obj.options)
        ? obj.options.map((opt, oIdx) => {
            if (typeof opt === 'string') {
              return { key: String.fromCharCode(65 + oIdx), content: opt };
            }
            const o = opt as Record<string, unknown>;
            return {
              key: String(o.key || String.fromCharCode(65 + oIdx)).toUpperCase(),
              content: String(o.content || o.text || ''),
            };
          })
        : [];
      const explicitType = detectTypeFromLabel(String(obj.type ?? obj.question_type ?? ''));
      const rawAns = Array.isArray(obj.answer)
        ? obj.answer.join('')
        : String(obj.answer ?? '');
      const inferredType = inferQuestionType(explicitType.type, stem, options, rawAns);
      const tags = Array.isArray(obj.tags) ? obj.tags.map(String) : [];
      if (explicitType.subtypeTag && !tags.includes(explicitType.subtypeTag)) {
        tags.push(explicitType.subtypeTag);
      }
      return normalizeAndValidateDraft(
        {
          type: inferredType,
          stem,
          options,
          answer: rawAns,
          explanation: String(obj.explanation ?? obj.analysis ?? ''),
          chapterTitle: String(obj.chapterTitle ?? obj.chapter ?? defaultChapter),
          difficulty: Number(obj.difficulty ?? 2),
          tags,
        },
        idx
      );
    })
    .filter((d): d is ParsedQuestionDraft => Boolean(d));

  return validateDraftBatch(rawDrafts).drafts;
}

function replaceHtmlImgTags(rawHtml: string): string {
  return rawHtml.replace(/<img\b[^>]*>/gi, (tag) => {
    const srcMatch = tag.match(/\bsrc=["']([^"']+)["']/i);
    if (!srcMatch?.[1]) return ' ';
    const cleanSrc = srcMatch[1].replace(/&amp;/gi, '&').trim();
    if (!cleanSrc) return ' ';
    const altMatch = tag.match(/\balt=["']([^"']*)["']/i);
    const cleanAlt = (altMatch?.[1] || '题图').replace(/[\[\]()]/g, '').trim() || '题图';
    return `\n![${cleanAlt}](${cleanSrc})\n`;
  });
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
}

function decodeHtmlCellText(cellHtml: string): string {
  return decodeHtmlEntities(
    replaceHtmlImgTags(cellHtml)
      .replace(/<\/p>|<\/div>|<\/li>|<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, '')
  )
    .replace(/\n{2,}/g, '\n')
    .trim();
}

function convertHtmlTablesToMarkdown(html: string): string {
  if (!/<table[\s>]/i.test(html)) return html;
  return html.replace(/<table[^>]*>([\s\S]*?)<\/table>/gi, (full, tableInner: string) => {
    const rowRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
    const rows: string[][] = [];
    let rm: RegExpExecArray | null;
    let maxCols = 0;
    while ((rm = rowRegex.exec(tableInner)) !== null) {
      const cellRegex = /<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi;
      const cells: string[] = [];
      let cm: RegExpExecArray | null;
      while ((cm = cellRegex.exec(rm[1])) !== null) {
        const cellText = decodeHtmlCellText(cm[1])
          .replace(/\r?\n+/g, ' ')
          .replace(/\|/g, '\\|')
          .replace(/\s+/g, ' ')
          .trim()
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;');
        cells.push(cellText);
      }
      if (cells.length > 0 && cells.some((c) => c.length > 0)) {
        maxCols = Math.max(maxCols, cells.length);
        rows.push(cells);
      }
    }
    if (rows.length < 2 || maxCols < 2) return full;
    const padRow = (r: string[]) =>
      r.length >= maxCols ? r.slice(0, maxCols) : [...r, ...Array.from({ length: maxCols - r.length }, () => '')];
    const header = padRow(rows[0]);
    const sep = Array.from({ length: maxCols }, () => '---');
    const body = rows.slice(1).map((r) => `| ${padRow(r).join(' | ')} |`);
    return `\n| ${header.join(' | ')} |\n| ${sep.join(' | ')} |\n${body.join('\n')}\n`;
  });
}

export function htmlToStructuredTextWithImages(html: string): string {
  const withMdTables = convertHtmlTablesToMarkdown(html || '');
  const withImgs = replaceHtmlImgTags(withMdTables);
  const plain = decodeHtmlEntities(
    withImgs
      .replace(/<\/(?:p|div|h[1-6]|li|tr|blockquote|pre)>/gi, '\n')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/t[hd]>/gi, '  ')
      .replace(/<[^>]+>/g, '')
  );

  const rawLines = plain
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\u00A0/g, ' ')
    .replace(/\t/g, '    ')
    .split('\n')
    .map((l) => l.replace(/[ \t]+$/g, ''));

  const merged: string[] = [];
  for (let i = 0; i < rawLines.length; i += 1) {
    const cur = rawLines[i];
    const curTrim = cur.trim();
    if (!curTrim) continue;
    const nextTrim = (rawLines[i + 1] || '').trim();
    if (
      nextTrim &&
      /^!\[[^\]]*\]\([^)]+\)$/.test(nextTrim) &&
      (/^[A-H]\s*[.、．:：)）]$/.test(curTrim) ||
        /^(?:第\s*\d+\s*题\s*[：:.]?|\d{1,4}\s*[.、．)）]|[（(]\s*\d+\s*[)）]\s*[.、．:：]?)$/.test(curTrim))
    ) {
      merged.push(`${curTrim} ${nextTrim}`);
      i += 1;
      continue;
    }
    merged.push(cur);
  }

  return merged.join('\n').trim();
}

/**
 * 解析 Word (.docx) 转换后的 HTML 表格（当 Word 题库采用与 Excel 类似的表头表格排版时自动识别）
 */
export function parseWordTablesFromHtml(html: string, defaultChapter = ''): ParsedQuestionDraft[] {
  if (!/<table[\s>]/i.test(html)) return [];

  const tableRegex = /<table[^>]*>([\s\S]*?)<\/table>/gi;
  const allDrafts: ParsedQuestionDraft[] = [];
  let tm: RegExpExecArray | null;

  while ((tm = tableRegex.exec(html)) !== null) {
    const tableInner = tm[1];
    const rowRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
    const rawRows: string[][] = [];
    let rm: RegExpExecArray | null;

    while ((rm = rowRegex.exec(tableInner)) !== null) {
      const rowInner = rm[1];
      const cellRegex = /<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi;
      const cells: string[] = [];
      let cm: RegExpExecArray | null;
      while ((cm = cellRegex.exec(rowInner)) !== null) {
        cells.push(decodeHtmlCellText(cm[1]));
      }
      if (cells.some((c) => c.length > 0)) {
        rawRows.push(cells);
      }
    }

    if (rawRows.length < 2) continue;

    // 寻找表头行（前 3 行内包含标准或别名题干列）
    let headerIdx = -1;
    for (let r = 0; r < Math.min(3, rawRows.length - 1); r += 1) {
      const normalizedCells = rawRows[r].map((c) => normalizeHeaderName(c));
      if (normalizedCells.some((nc) => STEM_HEADER_ALIASES.includes(nc))) {
        headerIdx = r;
        break;
      }
    }
    if (headerIdx < 0) continue;

    const headers = rawRows[headerIdx];
    const records: Array<Record<string, unknown>> = [];
    for (let r = headerIdx + 1; r < rawRows.length; r += 1) {
      const rowCells = rawRows[r];
      const rec: Record<string, unknown> = {};
      for (let c = 0; c < headers.length; c += 1) {
        const key = headers[c] || `col_${c}`;
        rec[key] = rowCells[c] ?? '';
      }
      records.push(rec);
    }

    const parsed = parseTabularRecords(records, defaultChapter);
    if (parsed.length > 0) {
      allDrafts.push(...parsed);
    }
  }

  return allDrafts.length > 0 ? validateDraftBatch(allDrafts).drafts : [];
}

export interface ExtractedWordMediaItem {
  id?: string;
  url: string;
  mimeType: string;
  width: number;
  height: number;
  altText: string;
  dataBase64?: string;
  visionDataBase64?: string;
  optionScreenshotMeta?: OptionScreenshotMeta;
}

export type ParseDocumentImageStore = (img: {
  buffer: Buffer;
  contentType: string;
  altText?: string;
}) => Promise<ExtractedWordMediaItem | null>;

/**
 * 解析标准 Word (.docx) 文档：同时支持「Word 表格模式」与「Word 规范段落模式」，并可选提取内嵌题图
 */
export async function parseWordDocumentBuffer(
  buffer: Buffer,
  defaultChapter = '',
  options?: {
    imageStore?: ParseDocumentImageStore;
  }
): Promise<{
  drafts: ParsedQuestionDraft[];
  rawText: string;
  sourceFormat: 'word-table' | 'word-paragraph';
  extractedImages: ExtractedWordMediaItem[];
}> {
  const extractedImages: ExtractedWordMediaItem[] = [];
  const mammothWithExtras = mammothApi as unknown as {
    extractRawText: (input: { buffer: Buffer }) => Promise<{ value: string }>;
    convertToHtml?: (
      input: { buffer: Buffer },
      opts?: Record<string, unknown>
    ) => Promise<{ value: string }>;
    images?: {
      imgElement: (
        fn: (image: {
          contentType?: string;
          altText?: string;
          read: (enc?: string) => Promise<string | Buffer>;
        }) => Promise<Record<string, string>>
      ) => unknown;
    };
  };

  const convertOpts: Record<string, unknown> = {};
  if (options?.imageStore && mammothWithExtras.images?.imgElement) {
    const storeFn = options.imageStore;
    convertOpts.convertImage = mammothWithExtras.images.imgElement(
      async (image): Promise<Record<string, string>> => {
      try {
        const rawData = await image.read('base64');
        const imgBuf = Buffer.isBuffer(rawData)
          ? rawData
          : Buffer.from(String(rawData || ''), 'base64');
        if (imgBuf.length === 0) return { src: '' };
        const stored = await storeFn({
          buffer: imgBuf,
          contentType: String(image.contentType || ''),
          altText: image.altText,
        });
        if (!stored || !stored.url) return { src: '' };
        if (
          stored.width > 0 &&
          stored.height > 0 &&
          stored.width <= 14 &&
          stored.height <= 14
        ) {
          return { src: '' };
        }
        if (!extractedImages.some((x) => x.url === stored.url)) {
          extractedImages.push(stored);
        }
        return {
          src: stored.url,
          alt: stored.altText || '题图',
        };
      } catch {
        return { src: '' };
      }
    });
  }

  const [rawResult, htmlResult] = await Promise.all([
    mammothWithExtras.extractRawText({ buffer }),
    typeof mammothWithExtras.convertToHtml === 'function'
      ? mammothWithExtras.convertToHtml({ buffer }, convertOpts).catch(() => ({ value: '' }))
      : Promise.resolve({ value: '' }),
  ]);

  const rawText = (rawResult.value || '').trim();
  const html = htmlResult.value || '';
  const textWithHtml = html ? htmlToStructuredTextWithImages(html) : '';

  const tableDrafts = parseWordTablesFromHtml(html, defaultChapter);
  const paragraphDrafts = parseStructuredText(textWithHtml || rawText, defaultChapter);

  if (tableDrafts.length > 0 && tableDrafts.length >= paragraphDrafts.length) {
    return {
      drafts: tableDrafts,
      rawText: textWithHtml || rawText,
      sourceFormat: 'word-table',
      extractedImages,
    };
  }

  return {
    drafts: paragraphDrafts,
    rawText: textWithHtml || rawText,
    sourceFormat: 'word-paragraph',
    extractedImages,
  };
}

const PNG_CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function pngCrc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = PNG_CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.allocUnsafe(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.allocUnsafe(4);
  crcBuf.writeUInt32BE(pngCrc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

/**
 * Pure-JS RGBA pixel buffer -> valid PNG Buffer (zero native dependencies, works on node:22-alpine).
 */
export function encodeRgbaToPng(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number
): Buffer {
  return nativeEncodeRgbaToPng(rgba, width, height, () => {
    const stride = width * 4;
    const raw = Buffer.allocUnsafe((stride + 1) * height);
    for (let y = 0; y < height; y += 1) {
      const rowStart = y * (stride + 1);
      raw[rowStart] = 0; // filter type 0 (None)
      raw.set(rgba.subarray(y * stride, y * stride + stride), rowStart + 1);
    }
    const compressed = zlib.deflateSync(raw, { level: 6 });

    const ihdr = Buffer.allocUnsafe(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 6; // color type RGBA
    ihdr[10] = 0; // compression
    ihdr[11] = 0; // filter
    ihdr[12] = 0; // interlace

    const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    return Buffer.concat([
      signature,
      pngChunk('IHDR', ihdr),
      pngChunk('IDAT', compressed),
      pngChunk('IEND', Buffer.alloc(0)),
    ]);
  });
}

/**
 * Detects online-homework option screenshots (2-6 white-background option rows with a green-dot selected radio/checkbox).
 */
export function detectOptionScreenshotFromRgba(im: {
  data: Uint8Array | Uint8ClampedArray;
  width: number;
  height: number;
}): OptionScreenshotMeta | null {
  return nativeDetectOptionScreenshotFromRgba(im.data, im.width, im.height, () => {
    const { width, height, data } = im;
    if (width < 85 || width > 520 || height < 45 || height > 240) return null;
    if (data.length < width * height * 4) return null;

    const totalPx = width * height;
    let whiteBg = 0;
    const leftLimit = Math.min(80, Math.floor(width * 0.45));
    const radioLimit = Math.min(65, Math.floor(width * 0.42));
    const rowInk = new Int32Array(height);
    const rowGreen = new Int32Array(height);

    for (let y = 0; y < height; y += 1) {
      const rowOff = y * width * 4;
      for (let x = 0; x < width; x += 1) {
        const o = rowOff + x * 4;
        const r = data[o];
        const g = data[o + 1];
        const b = data[o + 2];
        const a = data[o + 3];
        if (a < 128 || (r > 235 && g > 235 && b > 235)) {
          whiteBg += 1;
          continue;
        }
        if (x < leftLimit && (r < 210 || g < 210 || b < 210)) {
          rowInk[y] += 1;
        }
        if (x < radioLimit && g > r + 25 && g > b + 15 && g > 100) {
          rowGreen[y] += 1;
        }
      }
    }

    if (whiteBg / totalPx < 0.72) return null;

    const bands: Array<[number, number]> = [];
    let inBand = false;
    let bStart = 0;
    for (let y = 0; y < height; y += 1) {
      if (rowInk[y] >= 2) {
        if (!inBand) {
          inBand = true;
          bStart = y;
        }
      } else if (inBand) {
        const h = y - bStart;
        if (h > 34) return null; // continuous axis/plot, not discrete option rows
        if (h >= 6) bands.push([bStart, y - 1]);
        inBand = false;
      }
    }
    if (inBand) {
      const h = height - bStart;
      if (h > 34) return null;
      if (h >= 6) bands.push([bStart, height - 1]);
    }

    if (bands.length < 2 || bands.length > 6) return null;

    const bandGreens = bands.map(([s, e]) => {
      let sum = 0;
      for (let y = s; y <= e; y += 1) sum += rowGreen[y];
      return sum;
    });

    const selectedIndices: number[] = [];
    let unselectedMax = 0;
    for (let i = 0; i < bandGreens.length; i += 1) {
      if (bandGreens[i] >= 35) {
        selectedIndices.push(i);
      } else if (bandGreens[i] > unselectedMax) {
        unselectedMax = bandGreens[i];
      }
    }

    if (selectedIndices.length === 0 || unselectedMax >= 18) return null;

    return {
      optionCount: bands.length,
      answer: selectedIndices.map((i) => String.fromCharCode(65 + i)).join(''),
    };
  });
}

/**
 * Neutralizes green selected radio/checkbox dots on the left side of online-homework option screenshots
 * so persisted question images never spoil answers.
 */
export function neutralizeOptionScreenshotRgba(im: {
  data: Uint8Array | Uint8ClampedArray;
  width: number;
  height: number;
}): Uint8Array {
  return nativeNeutralizeOptionScreenshotRgba(im.data, im.width, im.height, () => {
    const out = new Uint8Array(im.data);
    const { width, height } = im;
    if (width <= 0 || height <= 0 || out.length < width * height * 4) return out;
    const radioLimit = Math.min(65, Math.floor(width * 0.42));

    for (let y = 0; y < height; y += 1) {
      const rowOff = y * width * 4;
      for (let x = 0; x < radioLimit; x += 1) {
        const o = rowOff + x * 4;
        const r = out[o];
        const g = out[o + 1];
        const b = out[o + 2];
        const a = out[o + 3];
        if (a < 128) continue;
        if (g > r + 18 && g > b + 12 && g > 85) {
          out[o] = 214;
          out[o + 1] = 218;
          out[o + 2] = 224;
        }
      }
    }
    return out;
  });
}

function normalizePdfMathLine(rawLine: string): string {
  let line = rawLine
    .replace(/\uF04C/g, '⋯')
    .replace(/\uF04D/g, '⋮')
    .replace(/[\uF0E6\uF0E7\uF0E8]/g, '[')
    .replace(/[\uF0F6\uF0F7\uF0F8]/g, ']')
    .replace(/[\uF0EC\uF0ED\uF0EE]/g, '{')
    .replace(/[\uF0FC\uF0FD\uF0FE]/g, '}')
    .replace(/\u00A0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Collapse Word justified single-space CJK kerning (when >= 4 isolated `CJK space CJK` pairs occur)
  const cjkSpaceMatches = line.match(/[\u4e00-\u9fff]\s+[\u4e00-\u9fff]/g);
  if (cjkSpaceMatches && cjkSpaceMatches.length >= 4) {
    let prev = '';
    while (prev !== line) {
      prev = line;
      line = line.replace(
        /([\u4e00-\u9fff，。；：、！？（）“”‘’])\s+([\u4e00-\u9fff，。；：、！？（）“”‘’])/g,
        '$1$2'
      );
    }
  }

  line = line.replace(/^答\s+案(?=\s|[:：]|$)/, '答案').replace(/^正确\s+答\s+案/, '正确答案');
  return line;
}

const CJK_CHAR_RE = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/;

interface PdfTextItemLike {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fontSize?: number;
}

function reconstructPdfPageLines(
  rawItems: PdfTextItemLike[]
): Array<{ y: number; x: number; text: string }> {
  const items = rawItems.filter((it) => it && typeof it.str === 'string' && it.str.trim().length > 0);
  if (items.length === 0) return [];

  items.sort((a, b) => b.y - a.y || a.x - b.x);

  const bands: Array<{ anchorY: number; maxFont: number; items: PdfTextItemLike[] }> = [];
  for (const it of items) {
    const itFont = Number(it.fontSize || it.height || 10.5) || 10.5;
    let best: { anchorY: number; maxFont: number; items: PdfTextItemLike[] } | null = null;
    for (const b of bands) {
      const isSubOrSup = itFont < b.maxFont * 0.88;
      const tol = isSubOrSup ? Math.max(6.8, b.maxFont * 0.68) : Math.max(4.5, b.maxFont * 0.45);
      if (Math.abs(it.y - b.anchorY) <= tol) {
        best = b;
        break;
      }
    }
    if (best) {
      best.items.push(it);
      if (itFont > best.maxFont) {
        best.maxFont = itFont;
        best.anchorY = it.y;
      }
    } else {
      bands.push({ anchorY: it.y, maxFont: itFont, items: [it] });
    }
  }

  bands.sort((a, b) => b.anchorY - a.anchorY);
  const out: Array<{ y: number; x: number; text: string }> = [];

  for (const b of bands) {
    b.items.sort((u, v) => u.x - v.x);
    let s = '';
    let prevRight: number | null = null;
    let prevChar = '';
    for (const it of b.items) {
      const itFont = Number(it.fontSize || it.height || 10) || 10;
      const firstChar = it.str.trim()[0] || '';
      if (prevRight !== null) {
        const gap = it.x - prevRight;
        const bothCjk = CJK_CHAR_RE.test(prevChar) && CJK_CHAR_RE.test(firstChar);
        const spaceThreshold = bothCjk ? Math.max(8, itFont * 0.85) : Math.max(2.6, itFont * 0.30);
        if (gap > spaceThreshold) {
          s += ' ';
        }
      }
      s += it.str;
      prevRight = it.x + (it.width || 0);
      const trimmed = it.str.trim();
      if (trimmed) prevChar = trimmed[trimmed.length - 1];
    }
    const normalized = normalizePdfMathLine(s);
    if (normalized) {
      out.push({ y: b.anchorY, x: b.items[0].x, text: normalized });
    }
  }

  return out;
}

/**
 * 解析 PDF 文档：空间重构文本行（保留上下标/数学公式同行）+ 提取内嵌题图并按视觉坐标穿插，
 * 同时自动识别在线作业绿色单选点选项截图。
 */
export async function parsePdfDocumentBuffer(
  buffer: Buffer,
  defaultChapter = '',
  options?: {
    imageStore?: ParseDocumentImageStore;
  }
): Promise<{
  drafts: ParsedQuestionDraft[];
  rawText: string;
  sourceFormat: 'pdf';
  extractedImages: ExtractedWordMediaItem[];
}> {
  const extractedImages: ExtractedWordMediaItem[] = [];
  const optionScreenshotMap = new Map<string, OptionScreenshotMeta>();
  const imageMetaMap = new Map<string, { width: number; height: number }>();
  const allLines: string[] = [];

  const pdf = await getDocumentProxy(new Uint8Array(buffer), {
    isOffscreenCanvasSupported: false,
    isImageDecoderSupported: false,
  });

  try {
    const tiRes = await extractTextItems(pdf);
    for (let p = 1; p <= pdf.numPages; p += 1) {
      const pageItems = (tiRes.items[p - 1] || []) as PdfTextItemLike[];
      const textEntries = reconstructPdfPageLines(pageItems).map((l) => ({
        y: l.y,
        x: l.x,
        lines: [l.text],
      }));

      const placedImages: Array<{
        x: number;
        y: number;
        w: number;
        h: number;
        centerY: number;
        url: string;
      }> = [];

      if (options?.imageStore) {
        try {
          const rawImgs = await extractImages(pdf, p);
          for (const im of rawImgs) {
            if (!im || im.width <= 14 || im.height <= 14) continue;
            const det = detectOptionScreenshotFromRgba(im);
            const rawPngBuf = encodeRgbaToPng(im.data, im.width, im.height);
            const persistPngBuf = det
              ? encodeRgbaToPng(neutralizeOptionScreenshotRgba(im), im.width, im.height)
              : rawPngBuf;
            const stored = await options.imageStore({
              buffer: persistPngBuf,
              contentType: 'image/png',
              altText: '题图',
            });
            if (!stored || !stored.url) continue;
            if (!imageMetaMap.has(stored.url)) {
              imageMetaMap.set(stored.url, { width: im.width, height: im.height });
            }
            if (det) {
              stored.optionScreenshotMeta = det;
              stored.visionDataBase64 = rawPngBuf.toString('base64');
              optionScreenshotMap.set(stored.url, det);
            }
            if (!extractedImages.some((x) => x.url === stored.url)) {
              extractedImages.push(stored);
            }
            const bx = Number(im.bounds?.x ?? 0);
            const by = Number(im.bounds?.y ?? 0);
            const bw = Number(im.bounds?.width ?? 0);
            const bh = Number(im.bounds?.height ?? 0);
            placedImages.push({
              x: bx,
              y: by,
              w: bw,
              h: bh,
              centerY: by + bh * 0.5,
              url: stored.url,
            });
          }
        } catch {
          // Corrupt image XObject on a single page must not abort the entire PDF extraction
        }
      }

      // Group page images into visual horizontal rows so multi-column A/B/C/D plots keep L->R order
      const imgRows: Array<{ centerY: number; maxH: number; items: typeof placedImages }> = [];
      for (const pi of [...placedImages].sort((a, b) => b.centerY - a.centerY || a.x - b.x)) {
        const hit = imgRows.find(
          (row) => Math.abs(row.centerY - pi.centerY) <= Math.max(row.maxH, pi.h, 20) * 0.42
        );
        if (hit) {
          hit.items.push(pi);
          hit.maxH = Math.max(hit.maxH, pi.h);
          hit.centerY =
            hit.items.reduce((acc, cur) => acc + cur.centerY, 0) / hit.items.length;
        } else {
          imgRows.push({ centerY: pi.centerY, maxH: pi.h, items: [pi] });
        }
      }

      const imgEntries = imgRows.map((row) => {
        row.items.sort((a, b) => a.x - b.x);
        return {
          y: row.centerY,
          x: row.items[0].x,
          lines: row.items.map((it) => `![题图](${it.url})`),
        };
      });

      const merged = [...textEntries, ...imgEntries].sort((a, b) => b.y - a.y || a.x - b.x);
      let prevLine = '';
      for (const entry of merged) {
        for (const l of entry.lines) {
          // Collapse immediately consecutive identical image markdown lines (Word-cropped duplicate XObjects)
          if (l === prevLine && /^!\[[^\]]*\]\([^)]+\)$/.test(l)) {
            continue;
          }
          allLines.push(l);
          prevLine = l;
        }
      }
    }
  } finally {
    await (pdf as unknown as { destroy?: () => Promise<void> }).destroy?.().catch(() => {});
  }

  const rawText = allLines.join('\n').trim();
  const drafts = parseStructuredText(rawText, defaultChapter, {
    optionScreenshotMap: optionScreenshotMap.size > 0 ? optionScreenshotMap : undefined,
    imageMetaMap: imageMetaMap.size > 0 ? imageMetaMap : undefined,
  });

  return {
    drafts,
    rawText,
    sourceFormat: 'pdf',
    extractedImages,
  };
}

export async function extractRawTextFromUpload(buffer: Buffer, filename: string): Promise<string> {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.docx')) {
    const mammothWithExtras = mammothApi as unknown as {
      extractRawText: (input: { buffer: Buffer }) => Promise<{ value: string }>;
      convertToHtml?: (input: { buffer: Buffer }) => Promise<{ value: string }>;
    };
    const [rawRes, htmlRes] = await Promise.all([
      mammothWithExtras.extractRawText({ buffer }),
      typeof mammothWithExtras.convertToHtml === 'function'
        ? mammothWithExtras.convertToHtml({ buffer }).catch(() => ({ value: '' }))
        : Promise.resolve({ value: '' }),
    ]);
    const structuredFromHtml = htmlRes.value ? htmlToStructuredTextWithImages(htmlRes.value) : '';
    return structuredFromHtml || rawRes.value || '';
  }
  if (lower.endsWith('.pdf')) {
    try {
      const pdfRes = await parsePdfDocumentBuffer(buffer);
      if (pdfRes.rawText.trim()) return pdfRes.rawText;
    } catch {
      // Fallback to unpdf extractText
    }
    const result = await extractText(new Uint8Array(buffer), { mergePages: true });
    return Array.isArray(result.text) ? result.text.join('\n') : String(result.text ?? '');
  }
  return decodeBufferToText(buffer);
}

export type UploadedSourceFormat =
  | 'excel'
  | 'word-table'
  | 'word-paragraph'
  | 'pdf'
  | 'json'
  | 'text';

export async function parseUploadedFile(
  buffer: Buffer,
  filename: string,
  defaultChapter = '',
  options?: {
    imageStore?: ParseDocumentImageStore;
  }
): Promise<{
  drafts: ParsedQuestionDraft[];
  summary: ImportValidationSummary;
  canonicalText: string;
  rawTextPreview: string;
  isStructuredSource: boolean;
  sourceFormat: UploadedSourceFormat;
  extractedImages: ExtractedWordMediaItem[];
}> {
  const lower = filename.toLowerCase();
  let drafts: ParsedQuestionDraft[];
  let rawTextPreview: string;
  let isStructuredSource = false;
  let sourceFormat: UploadedSourceFormat = 'text';
  let extractedImages: ExtractedWordMediaItem[] = [];

  if (lower.endsWith('.xlsx') || lower.endsWith('.xls') || lower.endsWith('.csv')) {
    drafts = parseSpreadsheetBuffer(buffer, lower.slice(lower.lastIndexOf('.')), defaultChapter);
    rawTextPreview = formatDraftsToCanonicalText(drafts);
    isStructuredSource = true;
    sourceFormat = 'excel';
  } else if (lower.endsWith('.json')) {
    drafts = parseJsonBuffer(buffer, defaultChapter);
    rawTextPreview = formatDraftsToCanonicalText(drafts);
    isStructuredSource = true;
    sourceFormat = 'json';
  } else if (lower.endsWith('.docx')) {
    const wordRes = await parseWordDocumentBuffer(buffer, defaultChapter, {
      imageStore: options?.imageStore,
    });
    drafts = wordRes.drafts;
    rawTextPreview = wordRes.rawText;
    isStructuredSource = wordRes.drafts.length > 0;
    sourceFormat = wordRes.sourceFormat;
    extractedImages = wordRes.extractedImages;
  } else if (lower.endsWith('.pdf')) {
    const pdfRes = await parsePdfDocumentBuffer(buffer, defaultChapter, {
      imageStore: options?.imageStore,
    });
    drafts = pdfRes.drafts;
    rawTextPreview = pdfRes.rawText;
    isStructuredSource = pdfRes.drafts.length > 0;
    sourceFormat = 'pdf';
    extractedImages = pdfRes.extractedImages;
  } else {
    const rawText = await extractRawTextFromUpload(buffer, filename);
    drafts = parseStructuredText(rawText, defaultChapter);
    rawTextPreview = rawText;
    sourceFormat = 'text';
  }

  const validated = validateDraftBatch(drafts);
  return {
    drafts: validated.drafts,
    summary: validated.summary,
    canonicalText: formatDraftsToCanonicalText(validated.drafts),
    rawTextPreview,
    isStructuredSource,
    sourceFormat,
    extractedImages,
  };
}

export function generateImportTemplateWorkbook(): Buffer {
  const rows = [
    {
      章节: '第一章 计算机基础',
      题型: '单选题',
      题干: '以下哪种 HTTP 状态码表示客户端请求的资源未找到？',
      选项A: '200',
      选项B: '301',
      选项C: '404',
      选项D: '500',
      选项E: '',
      选项F: '',
      正确答案: 'C',
      解析: '404 Not Found 表示服务器找不到请求的资源；200 表示成功，500 表示服务器内部错误。',
      难度: 1,
      标签: 'HTTP,基础',
    },
    {
      章节: '第一章 计算机基础',
      题型: '多选题',
      题干: '下列哪些属于常见的关系型数据库？',
      选项A: 'PostgreSQL',
      选项B: 'MySQL',
      选项C: 'Redis',
      选项D: 'Oracle',
      选项E: '',
      选项F: '',
      正确答案: 'ABD',
      解析: 'Redis 属于基于内存的键值型非关系型数据库（NoSQL）。',
      难度: 2,
      标签: '数据库',
    },
    {
      章节: '第二章 运维常识',
      题型: '判断题',
      题干: 'HTTPS 协议是在 HTTP 与 TCP 之间增加了 TLS/SSL 安全层以提供加密传输。',
      选项A: '正确',
      选项B: '错误',
      选项C: '',
      选项D: '',
      选项E: '',
      选项F: '',
      正确答案: '正确',
      解析: 'HTTPS = HTTP + TLS/SSL，可防窃听、防篡改并验证服务端身份。',
      难度: 1,
      标签: '网络安全',
    },
    {
      章节: '第二章 运维常识',
      题型: '填空题',
      题干: 'PostgreSQL 数据库默认监听的 TCP 端口是（____）。',
      选项A: '',
      选项B: '',
      选项C: '',
      选项D: '',
      选项E: '',
      选项F: '',
      正确答案: '5432',
      解析: 'PostgreSQL 默认端口为 5432，多空题答案请用竖线 | 分隔，如 80|443。',
      难度: 1,
      标签: 'PostgreSQL',
    },
    {
      章节: '第二章 运维常识',
      题型: '简答题',
      题干: '简述 Docker Compose 中 volumes 数据卷的作用。',
      选项A: '',
      选项B: '',
      选项C: '',
      选项D: '',
      选项E: '',
      选项F: '',
      正确答案: '实现容器数据持久化存储，容器重建或升级后数据库等重要数据不会丢失。',
      解析: '容器内部文件系统默认随容器销毁而消失，挂载卷可将数据保存在宿主机持久化存储中。',
      难度: 2,
      标签: 'Docker',
    },
  ];

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(rows);
  ws['!cols'] = [
    { wch: 18 },
    { wch: 10 },
    { wch: 44 },
    { wch: 20 },
    { wch: 20 },
    { wch: 20 },
    { wch: 20 },
    { wch: 12 },
    { wch: 12 },
    { wch: 14 },
    { wch: 44 },
    { wch: 8 },
    { wch: 16 },
  ];
  XLSX.utils.book_append_sheet(wb, ws, '棱题标准导题模板');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

const TYPE_LABEL_EXPORT: Record<QuestionType, string> = {
  single: '单选题',
  multiple: '多选题',
  boolean: '判断题',
  fill: '填空题',
  short: '简答题',
};

export function exportQuestionsToWorkbook(
  questions: Array<{
    chapterTitle?: string;
    type: QuestionType;
    stem: string;
    options: QuestionOption[];
    answer: string;
    explanation: string;
    difficulty: number;
    tags: string[];
  }>,
  sheetName = '题库导出'
): Buffer {
  const rows = questions.map((q) => {
    const optMap = new Map(q.options.map((o) => [o.key.toUpperCase(), o.content]));
    const exportedAnswer =
      q.type === 'boolean' ? (q.answer === 'A' ? '正确' : q.answer === 'B' ? '错误' : q.answer) : q.answer;
    return {
      章节: sanitizeSpreadsheetCell(q.chapterTitle || ''),
      题型: TYPE_LABEL_EXPORT[q.type] || q.type,
      题干: sanitizeSpreadsheetCell(q.stem),
      选项A: sanitizeSpreadsheetCell(optMap.get('A') || ''),
      选项B: sanitizeSpreadsheetCell(optMap.get('B') || ''),
      选项C: sanitizeSpreadsheetCell(optMap.get('C') || ''),
      选项D: sanitizeSpreadsheetCell(optMap.get('D') || ''),
      选项E: sanitizeSpreadsheetCell(optMap.get('E') || ''),
      选项F: sanitizeSpreadsheetCell(optMap.get('F') || ''),
      正确答案: sanitizeSpreadsheetCell(exportedAnswer),
      解析: sanitizeSpreadsheetCell(q.explanation || ''),
      难度: q.difficulty || 2,
      标签: sanitizeSpreadsheetCell((q.tags || []).join(',')),
    };
  });

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(
    rows.length > 0
      ? rows
      : [
          {
            章节: '',
            题型: '单选题',
            题干: '',
            选项A: '',
            选项B: '',
            选项C: '',
            选项D: '',
            选项E: '',
            选项F: '',
            正确答案: '',
            解析: '',
            难度: 2,
            标签: '',
          },
        ]
  );
  XLSX.utils.book_append_sheet(wb, ws, sheetName.slice(0, 30) || '题库导出');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

/* ==================== 标准 Word (.docx) 生成器（零外部依赖 OpenXML + ZIP） ==================== */

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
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

function createZipArchive(entries: Array<{ name: string; data: Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const uncompressed = entry.data;
    const compressed = zlib.deflateRawSync(uncompressed);
    const sum = crc32(uncompressed);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 flag
    localHeader.writeUInt16LE(8, 8); // deflate
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(sum, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(uncompressed.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressed);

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
    centralHeader.writeUInt32LE(uncompressed.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export interface DocxParagraphSpec {
  text: string;
  bold?: boolean;
  sizeHalfPt?: number;
  colorHex?: string;
}

export function buildDocxFromParagraphs(paragraphs: DocxParagraphSpec[]): Buffer {
  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

  const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  const bodyParagraphs = paragraphs
    .map((p) => {
      if (!p.text) {
        return '<w:p/>';
      }
      const rPrParts: string[] = [];
      if (p.bold) rPrParts.push('<w:b/>');
      if (p.sizeHalfPt) rPrParts.push(`<w:sz w:val="${p.sizeHalfPt}"/><w:szCs w:val="${p.sizeHalfPt}"/>`);
      if (p.colorHex) rPrParts.push(`<w:color w:val="${p.colorHex}"/>`);
      const rPr = rPrParts.length > 0 ? `<w:rPr>${rPrParts.join('')}</w:rPr>` : '';
      return `<w:p><w:r>${rPr}<w:t xml:space="preserve">${escapeXml(p.text)}</w:t></w:r></w:p>`;
    })
    .join('\n    ');

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${bodyParagraphs}
    <w:sectPr>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/>
    </w:sectPr>
  </w:body>
</w:document>`;

  return createZipArchive([
    { name: '[Content_Types].xml', data: Buffer.from(contentTypesXml, 'utf8') },
    { name: '_rels/.rels', data: Buffer.from(relsXml, 'utf8') },
    { name: 'word/document.xml', data: Buffer.from(documentXml, 'utf8') },
  ]);
}

/**
 * 生成棱题 · PrismQ 标准 Word (.docx) 导题模板（涵盖单选、多选、判断、填空、简答 5 大题型与章节规范）
 */
export function generateImportTemplateDocx(): Buffer {
  const sampleQuestions: Array<{
    chapterTitle?: string;
    type: QuestionType;
    stem: string;
    options: QuestionOption[];
    answer: string;
    explanation: string;
    difficulty: number;
    tags: string[];
  }> = [
    {
      chapterTitle: '第一章 计算机基础',
      type: 'single',
      stem: '以下哪种 HTTP 状态码表示客户端请求的资源未找到？',
      options: [
        { key: 'A', content: '200' },
        { key: 'B', content: '301' },
        { key: 'C', content: '404' },
        { key: 'D', content: '500' },
      ],
      answer: 'C',
      explanation: '404 Not Found 表示服务器找不到请求的资源；200 表示成功，500 表示服务器内部错误。',
      difficulty: 1,
      tags: ['HTTP', '基础'],
    },
    {
      chapterTitle: '第一章 计算机基础',
      type: 'multiple',
      stem: '下列哪些属于常见的关系型数据库？',
      options: [
        { key: 'A', content: 'PostgreSQL' },
        { key: 'B', content: 'MySQL' },
        { key: 'C', content: 'Redis' },
        { key: 'D', content: 'Oracle' },
      ],
      answer: 'ABD',
      explanation: 'Redis 属于基于内存的键值型非关系型数据库（NoSQL）。',
      difficulty: 2,
      tags: ['数据库'],
    },
    {
      chapterTitle: '第二章 运维常识',
      type: 'boolean',
      stem: 'HTTPS 协议是在 HTTP 与 TCP 之间增加了 TLS/SSL 安全层以提供加密传输。',
      options: [
        { key: 'A', content: '正确' },
        { key: 'B', content: '错误' },
      ],
      answer: 'A',
      explanation: 'HTTPS = HTTP + TLS/SSL，可防窃听、防篡改并验证服务端身份。',
      difficulty: 1,
      tags: ['网络安全'],
    },
    {
      chapterTitle: '第二章 运维常识',
      type: 'fill',
      stem: 'PostgreSQL 数据库默认监听的 TCP 端口是（____）。',
      options: [],
      answer: '5432',
      explanation: 'PostgreSQL 默认端口为 5432，多空题答案请用竖线 | 分隔，如 80|443。',
      difficulty: 1,
      tags: ['PostgreSQL'],
    },
    {
      chapterTitle: '第二章 运维常识',
      type: 'short',
      stem: '简述 Docker Compose 中 volumes 数据卷的作用。',
      options: [],
      answer: '实现容器数据持久化存储，容器重建或升级后数据库等重要数据不会丢失。',
      explanation: '容器内部文件系统默认随容器销毁而消失，挂载卷可将数据保存在宿主机持久化存储中。',
      difficulty: 2,
      tags: ['Docker'],
    },
  ];

  return exportQuestionsToDocx(sampleQuestions);
}

/**
 * 将题库或试题列表导出为符合棱题 · PrismQ 规范的 Word (.docx) 文档（可直接在 Word 编辑，亦可原样重新导入）
 */
export function exportQuestionsToDocx(
  questions: Array<{
    chapterTitle?: string;
    type: QuestionType;
    stem: string;
    options: QuestionOption[];
    answer: string;
    explanation: string;
    difficulty: number;
    tags: string[];
  }>
): Buffer {
  const paragraphs: DocxParagraphSpec[] = [];
  let lastChapter = '';

  questions.forEach((q, idx) => {
    const ch = (q.chapterTitle || '').trim();
    if (ch && ch !== lastChapter) {
      if (paragraphs.length > 0) paragraphs.push({ text: '' });
      paragraphs.push({
        text: `# ${ch}`,
        bold: true,
        sizeHalfPt: 26,
        colorHex: '1E3A8A',
      });
      paragraphs.push({ text: '' });
      lastChapter = ch;
    }

    const typeLabel = TYPE_LABEL_EXPORT[q.type] || '单选题';
    paragraphs.push({
      text: `${idx + 1}. [${typeLabel}] ${q.stem}`,
      bold: true,
      sizeHalfPt: 22,
    });

    if (q.type === 'single' || q.type === 'multiple') {
      for (const opt of q.options) {
        paragraphs.push({
          text: `${opt.key}. ${opt.content}`,
          sizeHalfPt: 21,
        });
      }
    }

    const displayAns =
      q.type === 'boolean'
        ? q.answer === 'A' || q.answer === '正确'
          ? '正确'
          : '错误'
        : q.answer;
    paragraphs.push({
      text: `答案：${displayAns}`,
      bold: true,
      sizeHalfPt: 21,
      colorHex: '047857',
    });

    if (q.explanation) {
      paragraphs.push({
        text: `解析：${q.explanation}`,
        sizeHalfPt: 20,
        colorHex: '475569',
      });
    }

    if (q.difficulty && q.difficulty !== 2) {
      paragraphs.push({
        text: `难度：${q.difficulty}`,
        sizeHalfPt: 19,
        colorHex: '64748B',
      });
    }

    if (q.tags && q.tags.length > 0) {
      paragraphs.push({
        text: `标签：${q.tags.join(', ')}`,
        sizeHalfPt: 19,
        colorHex: '64748B',
      });
    }

    paragraphs.push({ text: '' });
  });

  if (paragraphs.length === 0) {
    paragraphs.push({ text: '1. [单选题] 示例题目题干', bold: true, sizeHalfPt: 22 });
    paragraphs.push({ text: 'A. 选项A', sizeHalfPt: 21 });
    paragraphs.push({ text: 'B. 选项B', sizeHalfPt: 21 });
    paragraphs.push({ text: '答案：A', bold: true, sizeHalfPt: 21 });
  }

  return buildDocxFromParagraphs(paragraphs);
}
