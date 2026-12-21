import type { QuestionType } from '../../shared/types.js';
import {
  resolveQuestionSubtype,
  splitFillAnswerSlots,
  splitSlotAlternatives,
  type QuestionSubtype,
} from '../../shared/questionSubtypes.js';

export function normalizeBooleanToken(raw: string): 'A' | 'B' | '' {
  const cleaned = raw
    .trim()
    .replace(/^[（(\[【\s]+|[）)\]】\s.。、,，]+$/g, '')
    .trim()
    .toUpperCase();
  if (!cleaned) return '';
  if (['A', '对', '正确', '√', '✓', '✔', 'T', 'TRUE', 'YES', 'Y', '1', '是'].includes(cleaned)) {
    return 'A';
  }
  if (['B', '错', '错误', '×', '✗', 'X', '✘', '✕', '✖', 'F', 'FALSE', 'NO', 'N', '0', '否'].includes(cleaned)) {
    return 'B';
  }
  return '';
}

export function normalizeAnswer(type: QuestionType, raw: string): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return '';

  if (type === 'single') {
    const letters = trimmed.toUpperCase().match(/[A-H]/g);
    return letters && letters.length > 0 ? letters[0] : trimmed.toUpperCase();
  }

  if (type === 'multiple') {
    const letters = Array.from(new Set(trimmed.toUpperCase().match(/[A-H]/g) || [])).sort();
    return letters.join('');
  }

  if (type === 'boolean') {
    return normalizeBooleanToken(trimmed) || trimmed.toUpperCase();
  }

  if (type === 'fill') {
    return splitFillAnswerSlots(trimmed).join('|');
  }

  return trimmed;
}

function normalizeBlankText(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[\s，,。.;；:：!！?？“”"'‘’`~()（）\[\]【】]/g, '');
}

const CODE_TOKEN_RE = /[\\._()[\]@=+\-*<>/{}]/;

function normalizeCodeToken(text: string): string {
  return text.trim().replace(/\s+/g, ' ');
}

function stripBalancedOuterQuotes(text: string): string {
  const t = text.trim();
  if (
    (t.startsWith('"') && t.endsWith('"') && t.length >= 2) ||
    (t.startsWith("'") && t.endsWith("'") && t.length >= 2)
  ) {
    return t.slice(1, -1).trim();
  }
  return t;
}

function matchSingleFillSlot(stdSlot: string, userSlot: string, isCodeContext: boolean): boolean {
  const userTrim = userSlot.trim();
  if (!userTrim) return false;

  const rawCandidates = splitSlotAlternatives(stdSlot);

  for (const cand of rawCandidates) {
    if (cand === userTrim) return true;
    const candIsCode = isCodeContext || CODE_TOKEN_RE.test(cand);
    if (candIsCode) {
      if (normalizeCodeToken(cand) === normalizeCodeToken(userTrim)) return true;
      // Allow omitting/including outer quotes around simple identifiers or literals when unambiguous
      if (
        !cand.startsWith('"') &&
        !cand.startsWith("'") &&
        stripBalancedOuterQuotes(userTrim) === normalizeCodeToken(cand)
      ) {
        return true;
      }
      // Allow case-insensitive match ONLY for pure alphanumeric tags or HTTP methods/SQL keywords without backslashes
      if (/^[A-Za-z_@][\w@.-]*$/.test(cand) && cand.toLowerCase() === userTrim.toLowerCase()) {
        return true;
      }
    } else {
      if (normalizeBlankText(cand) === normalizeBlankText(userTrim) && normalizeBlankText(userTrim).length > 0) {
        return true;
      }
    }
  }
  return false;
}

function normalizeOutputLine(line: string): string {
  return line
    .trim()
    .replace(/"/g, "'")
    .replace(/\s*,\s*/g, ', ')
    .replace(/\s+/g, ' ');
}

function splitOutputLines(raw: string): string[] {
  const cleaned = raw.trim();
  if (!cleaned) return [];
  if (cleaned.includes('\n')) {
    return cleaned
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
  }
  if (/\s+\/\s+/.test(cleaned)) {
    return cleaned
      .split(/\s+\/\s+/)
      .map((l) => l.trim())
      .filter(Boolean);
  }
  return [cleaned];
}

export interface BlankGradeResult {
  index: number;
  userValue: string;
  standardValue: string;
  isCorrect: boolean;
}

export interface DetailedGradeResult {
  isCorrect: boolean;
  scoreRatio: number;
  normalizedUser: string;
  normalizedStandard: string;
  subtype: QuestionSubtype;
  blankResults?: BlankGradeResult[];
  comment?: string;
}

export function gradeQuestionDetailed(
  question: {
    type: QuestionType;
    stem?: string;
    answer: string;
    tags?: string[];
    chapterTitle?: string;
  },
  userAnswer: string
): DetailedGradeResult {
  const subtype = resolveQuestionSubtype(question);
  const type = question.type;
  const standardAnswer = question.answer || '';
  const normalizedStandard = normalizeAnswer(type, standardAnswer);
  const normalizedUser = normalizeAnswer(type, userAnswer);

  if (!normalizedUser) {
    return { isCorrect: false, scoreRatio: 0, normalizedUser, normalizedStandard, subtype };
  }

  if (type === 'single' || type === 'multiple' || type === 'boolean') {
    const isCorrect = normalizedUser === normalizedStandard && normalizedStandard.length > 0;
    return {
      isCorrect,
      scoreRatio: isCorrect ? 1 : 0,
      normalizedUser,
      normalizedStandard,
      subtype,
    };
  }

  if (type === 'fill') {
    const stdBlanks = splitFillAnswerSlots(standardAnswer);
    const usrBlanks = splitFillAnswerSlots(userAnswer, stdBlanks.length);
    const isCodeFill = subtype === 'code_fill';

    const blankResults: BlankGradeResult[] = stdBlanks.map((stdSlot, index) => {
      const userVal = (usrBlanks[index] ?? '').trim();
      const ok = matchSingleFillSlot(stdSlot, userVal, isCodeFill);
      return {
        index,
        userValue: userVal,
        standardValue: stdSlot,
        isCorrect: ok,
      };
    });

    const rightCount = blankResults.filter((b) => b.isCorrect).length;
    const scoreRatio = stdBlanks.length > 0 ? Number((rightCount / stdBlanks.length).toFixed(4)) : 0;
    const allMatch = stdBlanks.length > 0 && rightCount === stdBlanks.length;

    return {
      isCorrect: allMatch,
      scoreRatio,
      normalizedUser: usrBlanks.join('|'),
      normalizedStandard: stdBlanks.join('|'),
      subtype,
      blankResults,
      comment:
        stdBlanks.length > 1 && rightCount > 0 && !allMatch
          ? `共 ${stdBlanks.length} 空，答对 ${rightCount} 空，按空计分`
          : undefined,
    };
  }

  // 看片段写结果（支持多行输出或 ` / ` 分隔逐行比对）
  if (subtype === 'code_output') {
    const stdLines = splitOutputLines(normalizedStandard).map(normalizeOutputLine);
    const usrLines = splitOutputLines(normalizedUser).map(normalizeOutputLine);
    if (stdLines.length > 0) {
      let matched = 0;
      for (let i = 0; i < stdLines.length; i += 1) {
        if ((usrLines[i] ?? '') === stdLines[i]) {
          matched += 1;
        }
      }
      const ratio = Number((matched / stdLines.length).toFixed(4));
      return {
        isCorrect: matched === stdLines.length,
        scoreRatio: ratio,
        normalizedUser,
        normalizedStandard,
        subtype,
        comment:
          stdLines.length > 1 && matched > 0 && matched < stdLines.length
            ? `输出共 ${stdLines.length} 行，匹配 ${matched} 行`
            : undefined,
      };
    }
  }

  // short / code_debug / scenario / program fallback：关键词覆盖度 & 得分比例计算
  const cleanStd = normalizeBlankText(normalizedStandard);
  const cleanUser = normalizeBlankText(normalizedUser);
  if (!cleanStd) {
    const ok = cleanUser.length > 0;
    return { isCorrect: ok, scoreRatio: ok ? 1 : 0, normalizedUser, normalizedStandard, subtype };
  }
  if (cleanUser === cleanStd) {
    return { isCorrect: true, scoreRatio: 1, normalizedUser, normalizedStandard, subtype };
  }

  // 提炼中文关键短语及英文代码标识符
  const tokens = Array.from(
    new Set(
      [
        ...(normalizedStandard.match(/[A-Za-z_][A-Za-z0-9_.*()-]{2,}/g) || []).map((t) =>
          t.toLowerCase()
        ),
        ...normalizedStandard
          .split(/[\s，,。.;；:：、/()（）\[\]【】]+/)
          .map((t) => t.trim().toLowerCase())
          .filter((t) => t.length >= 2),
      ].filter(Boolean)
    )
  );

  if (tokens.length === 0) {
    const ok = cleanUser.includes(cleanStd);
    return {
      isCorrect: ok,
      scoreRatio: ok ? 1 : 0,
      normalizedUser,
      normalizedStandard,
      subtype,
    };
  }

  const lowerUser = normalizedUser.toLowerCase();
  const hits = tokens.filter((t) => lowerUser.includes(t)).length;
  const coverage = hits / tokens.length;
  const isCorrect = coverage >= 0.6;
  const scoreRatio = coverage >= 0.75 ? 1 : coverage >= 0.25 ? Number((coverage / 0.75).toFixed(2)) : 0;

  return {
    isCorrect,
    scoreRatio,
    normalizedUser,
    normalizedStandard,
    subtype,
    comment:
      !isCorrect && scoreRatio > 0
        ? `要点命中约 ${Math.round(coverage * 100)}%，已按采分点给予部分分数`
        : undefined,
  };
}

export function gradeQuestionAnswer(
  type: QuestionType,
  standardAnswer: string,
  userAnswer: string,
  meta?: { stem?: string; tags?: string[]; chapterTitle?: string }
): { isCorrect: boolean; normalizedUser: string; normalizedStandard: string } {
  const detail = gradeQuestionDetailed(
    {
      type,
      stem: meta?.stem,
      answer: standardAnswer,
      tags: meta?.tags,
      chapterTitle: meta?.chapterTitle,
    },
    userAnswer
  );
  return {
    isCorrect: detail.isCorrect,
    normalizedUser: detail.normalizedUser,
    normalizedStandard: detail.normalizedStandard,
  };
}
