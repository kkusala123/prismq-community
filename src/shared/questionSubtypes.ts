import type { QuestionType } from './types.js';

export type QuestionSubtype =
  | 'single'
  | 'multiple'
  | 'boolean'
  | 'code_boolean'
  | 'fill'
  | 'code_fill'
  | 'code_output'
  | 'code_debug'
  | 'scenario'
  | 'short'
  | 'program';

export const QUESTION_SUBTYPE_LABELS: Record<QuestionSubtype, string> = {
  single: '单选题',
  multiple: '多选题',
  boolean: '判断题',
  code_boolean: '程序判断题',
  fill: '填空题',
  code_fill: '程序填空题',
  code_output: '看片段写结果',
  code_debug: '代码纠错题',
  scenario: '场景选型题',
  short: '简答题',
  program: '程序设计题',
};

const CODE_FILL_SIGNAL_RE =
  /```|(?:^|\n)\s*(?:import|from|def|class|#\s*include|public\s+class|for\s+|while\s+|with\s+)\b|requests\.|BeautifulSoup|etree\.|sqlite3\.|MongoClient|RidgeCV|#\s*第\s*\d+\s*空|\/\/\s*第\s*\d+\s*空/;

const CODE_BOOLEAN_SIGNAL_RE =
  /```|`[^`\n]{2,}`|\b(?:requests\.(?:get|post|Session)|urllib\.|BeautifulSoup|etree\.|driver\.|WebDriverWait|expected_conditions|sqlite3|pymongo|MongoClient|json\.(?:loads|dumps|load|dump)|re\.(?:findall|search|sub|compile)|collection\.|session\.|conn\.|System\.out\.|console\.log|printf|scanf|sklearn\.|xgb\.)|(?:#\s*include\b|CREATE\s+TABLE|INSERT\s+INTO|SELECT\s+.+\s+FROM|<\s*(?:script|iframe|input)\b|\/\/(?:div|ul|a|p)\b)/i;

const PROGRAM_SIGNAL_RE =
  /(?:^|\n)\s*(?:程序设计题|编程题|函数题)\s*\d*|编写一个完整的.*?(?:函数|程序)|请编写(?:两个工具)?函数|编写函数\s+[A-Za-z_]\w*\s*\(|(?:实现|补全)函数\s+[A-Za-z_]\w*/;

const CODE_ANSWER_RE =
  /(?:^|\n)\s*(?:```[a-z]*\s*\n)?\s*(?:(?:from\s+[\w.]+\s+import|import\s+\w+|def\s+[A-Za-z_]\w*\s*\(|#include\s*[<"]|public\s+(?:static\s+)?class\s+\w+))/;

const CODE_OUTPUT_SIGNAL_RE =
  /阅读下面.*?(?:代码|程序).*?写出.*?(?:输出|结果)|写出(?:该程序|下面代码)?执行后的输出(?:结果)?/;

const CODE_DEBUG_SIGNAL_RE =
  /指出下面.*?(?:代码|程序).*?(?:问题|错误).*?并(?:说明)?修改|找出下面.*?代码.*?(?:bug|错误|问题)/i;

const SCENARIO_SIGNAL_RE = /^\s*(?:\d+\s*[.、．]\s*)?场景\s*[:：]/;

export function resolveQuestionSubtype(q: {
  type: QuestionType;
  stem?: string;
  answer?: string;
  tags?: string[];
  chapterTitle?: string;
}): QuestionSubtype {
  const tagText = [...(q.tags || []), q.chapterTitle || ''].join(' ').toLowerCase();

  if (tagText.includes('程序填空') || tagText.includes('代码填空')) {
    return 'code_fill';
  }
  if (
    tagText.includes('程序设计') ||
    tagText.includes('编程题') ||
    tagText.includes('函数题') ||
    tagText.includes('oj实训') ||
    tagText === 'oj'
  ) {
    return 'program';
  }
  if (
    tagText.includes('看片段写结果') ||
    tagText.includes('写结果') ||
    tagText.includes('程序阅读')
  ) {
    return 'code_output';
  }
  if (tagText.includes('代码纠错') || tagText.includes('改错')) {
    return 'code_debug';
  }
  if (tagText.includes('程序判断') || tagText.includes('代码判断')) {
    return 'code_boolean';
  }
  if (tagText.includes('场景选型')) {
    return 'scenario';
  }

  const stem = q.stem || '';
  const answer = q.answer || '';

  if (q.type === 'boolean') {
    if (CODE_BOOLEAN_SIGNAL_RE.test(stem)) {
      return 'code_boolean';
    }
    return 'boolean';
  }

  if (q.type === 'fill') {
    if (/_{3,}|＿{3,}|（____）/.test(stem) && CODE_FILL_SIGNAL_RE.test(stem)) {
      return 'code_fill';
    }
    if (/```/.test(stem) || /#\s*第\s*\d+\s*空/.test(stem)) {
      return 'code_fill';
    }
    return 'fill';
  }

  if (q.type === 'short') {
    if (PROGRAM_SIGNAL_RE.test(stem) || (CODE_ANSWER_RE.test(answer) && answer.split('\n').length >= 4)) {
      return 'program';
    }
    if (CODE_OUTPUT_SIGNAL_RE.test(stem)) {
      return 'code_output';
    }
    if (CODE_DEBUG_SIGNAL_RE.test(stem)) {
      return 'code_debug';
    }
    if (SCENARIO_SIGNAL_RE.test(stem)) {
      return 'scenario';
    }
    return 'short';
  }

  return q.type;
}

export function getQuestionDisplayTypeLabel(q: {
  type: QuestionType;
  stem?: string;
  answer?: string;
  tags?: string[];
  chapterTitle?: string;
}): string {
  return QUESTION_SUBTYPE_LABELS[resolveQuestionSubtype(q)];
}

/**
 * Normalize parenthetical alternatives like `6.0（或 6）` / `6.0 (或 6)` into `6.0//6`
 */
function normalizeParentheticalAlt(slot: string): string {
  const trimmed = slot.trim();
  const parenMatch = trimmed.match(/^(.+?)\s*[（(]\s*(?:或|或者)\s*(.+?)\s*[)）]\s*$/);
  if (parenMatch) {
    const a = parenMatch[1].trim();
    const b = parenMatch[2].trim();
    if (a && b && a !== b) {
      return `${a}//${b}`;
    }
  }
  return trimmed;
}

/**
 * Split multi-blank fill answer text supporting numbered markers `(1)...(2)...`,
 * `|`, `｜`, newlines, `;` / `；`, and exact-count comma/space fallbacks
 * while protecting semicolons inside quoted tokens where possible.
 */
function splitSequentialNumberedAnswerSlots(raw: string): string[] | null {
  const markerRe = /(?:^|[\s;,，；。|｜])[（(]\s*(\d{1,2})\s*[)）]\s*/g;
  const hits: Array<{ num: number; index: number; end: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = markerRe.exec(raw)) !== null) {
    hits.push({
      num: Number(m[1]),
      index: m.index,
      end: m.index + m[0].length,
    });
  }
  if (hits.length < 2) return null;

  // Must start at 1 and contain sequential markers 1, 2, ... (allow occasional duplicates? keep strictly sequential)
  const seq: Array<{ num: number; index: number; end: number }> = [];
  let expected = 1;
  for (const h of hits) {
    if (h.num === expected) {
      seq.push(h);
      expected += 1;
    }
  }
  if (seq.length < 2) return null;

  // Reject if a marker starts inside something like a tuple answer `（5，（16，31））` (handled because num != 1,2)
  const slots: string[] = [];
  for (let i = 0; i < seq.length; i += 1) {
    const start = seq[i].end;
    const end = i + 1 < seq.length ? seq[i + 1].index : raw.length;
    const val = raw
      .slice(start, end)
      .replace(/\s*\n+\s*/g, ' ')
      .replace(/[\s;；,，、|｜]+$/g, '')
      .trim();
    slots.push(normalizeParentheticalAlt(val));
  }
  return slots.some((s) => s.length > 0) ? slots : null;
}

export function splitFillAnswerSlots(rawAnswer: string, expectedSlots?: number): string[] {
  const raw = (rawAnswer ?? '').trim();
  if (!raw) return [''];

  // Priority 1: Sequential numbered markers `(1) ... (2) ...`
  const numbered = splitSequentialNumberedAnswerSlots(raw);
  if (numbered && numbered.length >= 2) {
    return numbered;
  }

  // Priority 2: Existing explicit separators
  let parts: string[];
  if (raw.includes('|') || raw.includes('｜') || raw.includes('\n')) {
    parts = raw.split(/[|｜\n]+/);
  } else if (/\s+[;；]\s+|；/.test(raw) || ((expectedSlots ?? 0) > 1 && /;/.test(raw))) {
    parts = raw.split(/\s*[;；]\s*/);
  } else {
    parts = [raw];
  }

  let normalized = parts
    .map((p) => normalizeParentheticalAlt(p))
    .filter((p, _idx, arr) => p.length > 0 || arr.length === 1);

  // Priority 3: Exact-count fallback for comma/space-separated multi-blank answers
  if (expectedSlots && expectedSlots > 1 && normalized.length < expectedSlots) {
    const commaParts = raw
      .split(/[,，、]+/)
      .map((p) => normalizeParentheticalAlt(p.trim()))
      .filter(Boolean);
    if (commaParts.length === expectedSlots) {
      normalized = commaParts;
    } else if (commaParts.length === expectedSlots - 1 && commaParts.length >= 2) {
      const firstSplit = commaParts[0].match(/^([\u4e00-\u9fff]+)\s*([A-Za-z0-9].*)$/);
      if (firstSplit) {
        normalized = [firstSplit[1], firstSplit[2], ...commaParts.slice(1)];
      }
    }
    if (normalized.length < expectedSlots) {
      const spaceCommaParts = raw
        .split(/[,，、\s]+/)
        .map((p) => normalizeParentheticalAlt(p.trim()))
        .filter(Boolean);
      if (spaceCommaParts.length === expectedSlots) {
        normalized = spaceCommaParts;
      }
    }
  }

  return normalized.length > 0 ? normalized : [''];
}

function splitUnquotedSemicolons(input: string): string[] {
  const parts: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (quote) {
      cur += ch;
      if (ch === '\\' && i + 1 < input.length) {
        cur += input[i + 1];
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === ';' || ch === '；') {
      parts.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  parts.push(cur.trim());
  return parts.filter(Boolean);
}

/**
 * Split alternative accepted answers inside a single fill slot (`//` and unquoted `;` / `；`).
 */
export function splitSlotAlternatives(slot: string): string[] {
  const raw = (slot ?? '').trim();
  if (!raw) return [];
  const primary = raw
    .split('//')
    .flatMap((part) => splitUnquotedSemicolons(part))
    .map((part) => normalizeParentheticalAlt(part))
    .flatMap((part) => part.split('//'))
    .map((part) => part.trim())
    .filter(Boolean);
  return Array.from(new Set(primary));
}

export function formatSlotPrimaryAnswer(slot: string): string {
  const alts = splitSlotAlternatives(slot);
  if (alts.length <= 1) return alts[0] ?? slot;
  return `${alts[0]} (或 ${alts.slice(1).join(' / ')})`;
}

/**
 * Extract per-blank comment hints from code-fill stems, e.g. `# 第 1 空：传入查询参数字典`
 */
export function extractCodeBlankHints(stem: string, slotCount: number): string[] {
  const hints: string[] = Array.from({ length: Math.max(1, slotCount) }, () => '');
  if (!stem) return hints;

  const lines = stem.replace(/\r\n/g, '\n').split('\n');
  let seqIdx = 0;

  for (const line of lines) {
    const explicitMatch = line.match(/(?:#|\/\/)\s*第\s*(\d+)\s*空\s*[:：]\s*(.+)$/);
    if (explicitMatch) {
      const idx = Math.max(0, Number(explicitMatch[1]) - 1);
      const hint = explicitMatch[2].trim();
      if (idx < hints.length && hint) {
        hints[idx] = hint;
      } else if (idx >= 0 && idx < 16) {
        while (hints.length <= idx) hints.push('');
        hints[idx] = hint;
      }
      if (/_{3,}|＿{3,}|（\s*_{2,}\s*）/.test(line)) {
        seqIdx = Math.max(seqIdx + 1, idx + 1);
      }
      continue;
    }

    if (/_{3,}|＿{3,}/.test(line)) {
      const commentMatch = line.match(/(?:#|\/\/)\s*(.+)$/);
      if (commentMatch && seqIdx < hints.length && !hints[seqIdx]) {
        hints[seqIdx] = commentMatch[1].trim();
      }
      seqIdx += 1;
    }
  }

  return hints.slice(0, Math.max(1, slotCount));
}

export function collapseBareNumberedBlanks(text: string, replacement = '（____）'): string {
  // Replace mid-line numbered blank markers like `= (1)`, `min (1)`, `越 (4)`, `接近于 (6)`, `写作 (4) 。`
  // Never touch start-of-line sub-headings like `(1) 均方误差 MSE`.
  return text.replace(
    /((?:=|＝|：|:|min|max|越|接近于|写作|为|是)\s*)[（(]\s*(\d{1,2})\s*[)）](?!\s*[\u4e00-\u9fa5A-Za-z]{2,}\s*(?:=|＝|（|\(|MSE|RSS|ROC|FPR))/gi,
    (full, prefix: string, numStr: string) => {
      const n = Number(numStr);
      if (!Number.isInteger(n) || n < 1 || n > 20) return full;
      return `${prefix}${replacement}`;
    }
  );
}

export function collapseWrappedNumberedBlanks(
  text: string,
  replacement = '（____）',
  includeBare = true
): string {
  const numTag = '(?:[^\\n_（）()]{1,18}=\\s*)?[（(]\\s*\\d{1,2}\\s*[)）]';
  const blankTok = '(?:_{2,}|＿{2,}|（____）)';
  const re = new RegExp(
    `${blankTok}\\s*${numTag}\\s*${blankTok}|(${blankTok})\\s*([。．.])\\s*${numTag}|${numTag}(?:\\s*${blankTok})+|${blankTok}\\s*${numTag}`,
    'g'
  );
  const wrapped = text.replace(re, (_m, _bTok?: string, punct?: string) =>
    punct ? `${replacement}${punct}` : replacement
  );
  return includeBare ? collapseBareNumberedBlanks(wrapped, replacement) : wrapped;
}

export function countStemBlankSlots(stem: string): number {
  if (!stem) return 0;
  const withoutImages = stem.replace(/!\[[^\]]*\]\([^)]+\)/g, ' ');
  const collapsed = collapseWrappedNumberedBlanks(withoutImages, '（____）');
  const matches = collapsed.match(
    /(?:（[\s_＿]+）|(?<![A-Za-z0-9_＿.)\]])（[\s_＿]*）|(?<![A-Za-z0-9_＿.)\]])\(\s*[_＿\s]+\)|_{3,}|＿{3,})/g
  );
  return matches ? matches.length : 0;
}
