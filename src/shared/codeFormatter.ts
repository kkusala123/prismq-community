export interface RichTableData {
  headers: string[];
  rows: string[][];
  alignments?: Array<'left' | 'center' | 'right'>;
}

export interface RichTextSegment {
  type: 'text' | 'code' | 'inline' | 'image' | 'table';
  content: string;
  lang?: string;
  alt?: string;
  table?: RichTableData;
}

const BRACE_LANGS = new Set([
  'java',
  'c',
  'cpp',
  'c++',
  'cs',
  'csharp',
  'js',
  'javascript',
  'ts',
  'typescript',
  'go',
  'rust',
  'php',
  'kotlin',
  'swift',
  'css',
]);

const LANG_ALIASES: Record<string, string> = {
  'c++': 'cpp',
  py: 'python',
  js: 'javascript',
  ts: 'typescript',
  cs: 'csharp',
  htm: 'html',
  sh: 'bash',
  shell: 'bash',
  text: '',
  plaintext: '',
  txt: '',
};

export function normalizeLanguageTag(raw?: string, codeForFallback = ''): string {
  const lower = (raw ?? '').trim().toLowerCase();
  const mapped = lower in LANG_ALIASES ? LANG_ALIASES[lower] : lower;
  if (mapped) return mapped;
  return codeForFallback ? detectCodeLanguage(codeForFallback) : 'code';
}

export function detectCodeLanguage(code: string): string {
  const s = code.trim();
  if (!s) return 'code';
  if (/^\s*#\s*include\b|std::|cout\s*<<|cin\s*>>/m.test(s)) return 'cpp';
  if (/\bprintf\s*\(|\bscanf\s*\(|\bmalloc\s*\(/m.test(s)) return 'c';
  if (/\bpublic\s+(?:static\s+)?(?:class|void|int|String)\b|System\.out\.print|\bString\[\]\s*args\b/m.test(s)) {
    return 'java';
  }
  if (
    /^\s*(?:(?:async\s+)?def\s+\w+\s*\(|class\s+\w+\s*[:(]|from\s+[\w.]+\s+import\b|import\s+(?:re|json|requests|sqlite3|time|hashlib|pymongo|urllib|bs4|lxml|selenium|playwright|datetime|pathlib)\b|with\s+open\s*\(|try\s*:\s*$|except\b|finally\s*:\s*$|elif\b)/m.test(
      s
    ) ||
    /\b(?:requests\.(?:get|post|Session)|BeautifulSoup|etree\.HTML|MongoClient|WebDriverWait|#\s*第\s*\d+\s*空)\b/.test(
      s
    )
  ) {
    return 'python';
  }
  if (/\b(?:interface|type)\s+\w+\s*=|:\s*(?:string|number|boolean|void)\b/.test(s)) {
    return 'typescript';
  }
  if (/\b(?:console\.log|function\s+\w+|const\s+\w+\s*=|let\s+\w+\s*=|=>\s*\{)/m.test(s)) {
    return 'javascript';
  }
  if (/^\s*(?:SELECT|INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM|CREATE\s+TABLE)\b/i.test(s)) {
    return 'sql';
  }
  if (/^[\[{][\s\S]*[\]}]$/.test(s) && /"\w+"\s*:/.test(s)) return 'json';
  if (/^\s*<[a-zA-Z][^>]*>[\s\S]*<\/[a-zA-Z]+>\s*$/.test(s)) return 'html';
  return 'code';
}

function dedentLines(text: string): string[] {
  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  while (lines.length > 0 && !lines[0].trim()) lines.shift();
  while (lines.length > 0 && !lines[lines.length - 1].trim()) lines.pop();
  let minIndent = Infinity;
  for (const line of lines) {
    if (!line.trim()) continue;
    const m = line.match(/^(\s*)/);
    if (m) {
      const expanded = m[1].replace(/\t/g, '  ').length;
      if (expanded < minIndent) minIndent = expanded;
    }
  }
  if (!Number.isFinite(minIndent) || minIndent === 0) {
    return lines.map((l) => l.replace(/\t/g, '  ').replace(/\s+$/g, ''));
  }
  return lines.map((l) => {
    const expanded = l.replace(/\t/g, '  ');
    return expanded.slice(Math.min(minIndent, expanded.search(/\S|$/) >= 0 ? minIndent : 0)).replace(/\s+$/g, '');
  });
}

const SPACED_MULTI_OPS = [
  '===',
  '!==',
  '>>>',
  '<<=',
  '>>=',
  '==',
  '!=',
  '<=',
  '>=',
  '+=',
  '-=',
  '*=',
  '/=',
  '%=',
  '&=',
  '|=',
  '^=',
  '&&',
  '||',
  '=>',
];

const CONTROL_PARENS_RE = /^(?:if|for|while|switch|catch)$/;

function trimTrailingSpaces(buf: string[]): void {
  while (buf.length > 0 && (buf[buf.length - 1] === ' ' || buf[buf.length - 1] === '\t')) {
    buf.pop();
  }
}

function normalizeInlineCommaOnly(line: string): string {
  let out = '';
  let quote: string | null = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < line.length) {
        out += line[i + 1];
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      out += ch;
      continue;
    }
    if (ch === ',') {
      out = out.replace(/[ \t]+$/, '') + ',';
      let j = i + 1;
      while (j < line.length && (line[j] === ' ' || line[j] === '\t')) j += 1;
      const next = line[j];
      if (next && next !== '\n' && next !== ')' && next !== ']') {
        out += ' ';
      }
      i = j - 1;
      continue;
    }
    out += ch;
  }
  return out;
}

function normalizeCodeLineSpacing(line: string, lang = 'code'): string {
  const trimmed = line.trim();
  if (!trimmed) return '';

  // Preprocessor lines: `#include<stdio.h>` -> `#include <stdio.h>`, leave other `#` directives untouched
  if (trimmed.startsWith('#')) {
    const incMatch = trimmed.match(/^#\s*include\s*(<[^>]+>|"[^"]+")(.*)$/);
    if (incMatch) {
      return `#include ${incMatch[1]}${incMatch[2]}`;
    }
    return trimmed;
  }

  if (lang === 'css') {
    return normalizeInlineCommaOnly(trimmed);
  }

  const out: string[] = [];
  let i = 0;
  while (i < trimmed.length) {
    const ch = trimmed[i];
    const next = trimmed[i + 1] ?? '';

    // 1. Preserve line comments verbatim
    if (ch === '/' && next === '/') {
      out.push(trimmed.slice(i));
      break;
    }

    // 2. Preserve block comments verbatim
    if (ch === '/' && next === '*') {
      const endIdx = trimmed.indexOf('*/', i + 2);
      if (endIdx >= 0) {
        out.push(trimmed.slice(i, endIdx + 2));
        i = endIdx + 2;
      } else {
        out.push(trimmed.slice(i));
        break;
      }
      continue;
    }

    // 3. Preserve string / char / template literals verbatim
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      out.push(ch);
      i += 1;
      while (i < trimmed.length) {
        const sc = trimmed[i];
        out.push(sc);
        if (sc === '\\' && i + 1 < trimmed.length) {
          i += 1;
          out.push(trimmed[i]);
          i += 1;
          continue;
        }
        i += 1;
        if (sc === quote) break;
      }
      continue;
    }

    // 4. Control keywords followed by `(` -> `kw (`
    if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_') {
      const prevOut = out.length > 0 ? out[out.length - 1] : '';
      const isWordStart = !prevOut || !/[A-Za-z0-9_$]/.test(prevOut);
      let j = i;
      while (j < trimmed.length && /[A-Za-z0-9_$]/.test(trimmed[j])) j += 1;
      const ident = trimmed.slice(i, j);
      if (isWordStart && CONTROL_PARENS_RE.test(ident)) {
        let k = j;
        while (k < trimmed.length && (trimmed[k] === ' ' || trimmed[k] === '\t')) k += 1;
        if (trimmed[k] === '(') {
          out.push(ident, ' ', '(');
          i = k + 1;
          continue;
        }
      }
      out.push(ident);
      i = j;
      continue;
    }

    // 5. Collapse horizontal spaces
    if (ch === ' ' || ch === '\t') {
      if (out.length > 0 && out[out.length - 1] !== ' ') {
        out.push(' ');
      }
      i += 1;
      continue;
    }

    // 6. Comma spacing
    if (ch === ',') {
      trimTrailingSpaces(out);
      out.push(',');
      let j = i + 1;
      while (j < trimmed.length && (trimmed[j] === ' ' || trimmed[j] === '\t')) j += 1;
      const after = trimmed[j];
      if (after && after !== ')' && after !== ']' && after !== '}') {
        out.push(' ');
      }
      i = j;
      continue;
    }

    // 7. Semicolon spacing (for loop headers & inline comments)
    if (ch === ';') {
      trimTrailingSpaces(out);
      out.push(';');
      let j = i + 1;
      while (j < trimmed.length && (trimmed[j] === ' ' || trimmed[j] === '\t')) j += 1;
      const after = trimmed[j];
      if (after && after !== ')' && after !== ';') {
        out.push(' ');
      }
      i = j;
      continue;
    }

    // 8. Non-spaced 2-char symbolic operators (`->`, `::`, `<<`, `>>`, `++`, `--`, `**`)
    const twoChar = trimmed.slice(i, i + 2);
    if (
      twoChar === '->' ||
      twoChar === '::' ||
      twoChar === '++' ||
      twoChar === '--' ||
      twoChar === '**'
    ) {
      out.push(twoChar);
      i += 2;
      continue;
    }

    // 9. Multi-char assignment / comparison / logical operators
    let matchedOp = '';
    for (const op of SPACED_MULTI_OPS) {
      if (trimmed.startsWith(op, i)) {
        matchedOp = op;
        break;
      }
    }
    if (!matchedOp && ch === '=') {
      matchedOp = '=';
    }
    if (matchedOp) {
      trimTrailingSpaces(out);
      if (out.length > 0) out.push(' ');
      out.push(matchedOp);
      let j = i + matchedOp.length;
      while (j < trimmed.length && (trimmed[j] === ' ' || trimmed[j] === '\t')) j += 1;
      const after = trimmed[j];
      if (after && after !== ';' && after !== ')' && after !== ',') {
        out.push(' ');
      }
      i = j;
      continue;
    }

    out.push(ch);
    i += 1;
  }

  return out.join('').trim();
}

function isDoWhileTail(tail: string): boolean {
  if (!/^while\b/.test(tail)) return false;
  let i = 5;
  while (i < tail.length && /\s/.test(tail[i])) i += 1;
  if (tail[i] !== '(') return false;
  let depth = 0;
  let quote: string | null = null;
  while (i < tail.length) {
    const c = tail[i];
    if (quote) {
      if (c === '\\' && i + 1 < tail.length) {
        i += 2;
        continue;
      }
      if (c === quote) quote = null;
      i += 1;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      quote = c;
      i += 1;
      continue;
    }
    if (c === '(') depth += 1;
    else if (c === ')') {
      depth -= 1;
      if (depth === 0) {
        i += 1;
        break;
      }
    }
    i += 1;
  }
  while (i < tail.length && /\s/.test(tail[i])) i += 1;
  return tail[i] === ';';
}

function formatBraceCode(code: string, lang = 'code'): string {
  const rawLines = dedentLines(code);
  const rawJoined = rawLines.join('\n').trim();
  if (!rawJoined) return '';

  // Tokenize lexically to reflow minified or badly indented code cleanly
  const outLines: string[] = [];
  let buf = '';
  let indent = 0;
  let parenDepth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inLineComment = false;
  let inBlockComment = false;

  const pushLine = (levelOffset = 0) => {
    const trimmed = buf.trim();
    buf = '';
    if (!trimmed) return;
    const safeIndent = Math.max(0, indent + levelOffset);
    outLines.push(`${'  '.repeat(safeIndent)}${normalizeCodeLineSpacing(trimmed, lang)}`);
  };

  for (let i = 0; i < rawJoined.length; i += 1) {
    const ch = rawJoined[i];
    const next = rawJoined[i + 1] ?? '';

    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false;
        pushLine();
      } else {
        buf += ch;
      }
      continue;
    }
    if (inBlockComment) {
      buf += ch;
      if (ch === '*' && next === '/') {
        buf += '/';
        i += 1;
        inBlockComment = false;
        if (/^\/\*/.test(buf.trim())) {
          const restSameLine = rawJoined.slice(i + 1).split('\n')[0];
          if (!restSameLine.trim()) {
            pushLine();
          }
        }
      }
      continue;
    }
    if (inSingle || inDouble || inTemplate) {
      buf += ch;
      if (ch === '\\' && i + 1 < rawJoined.length) {
        buf += rawJoined[i + 1];
        i += 1;
      } else if (inSingle && ch === "'") {
        inSingle = false;
      } else if (inDouble && ch === '"') {
        inDouble = false;
        if (/^#\s*include\b/.test(buf.trim())) {
          const restSameLine = rawJoined.slice(i + 1).split('\n')[0].trim();
          if (restSameLine && !restSameLine.startsWith('//') && !restSameLine.startsWith('/*')) {
            pushLine();
          }
        }
      } else if (inTemplate && ch === '`') {
        inTemplate = false;
      }
      continue;
    }

    if (ch === '/' && next === '/') {
      inLineComment = true;
      buf += '//';
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      buf += '/*';
      i += 1;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      buf += ch;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      buf += ch;
      continue;
    }
    if (ch === '`') {
      inTemplate = true;
      buf += ch;
      continue;
    }

    if (ch === '(') {
      parenDepth += 1;
      buf += ch;
      continue;
    }
    if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
      buf += ch;
      continue;
    }

    if (ch === '\r') continue;

    // Split `#include<stdio.h> int main()` onto its own line
    if (ch === '>' && /^#\s*include\s*</.test(buf.trim())) {
      buf += '>';
      const restSameLine = rawJoined.slice(i + 1).split('\n')[0].trim();
      if (restSameLine && !restSameLine.startsWith('//') && !restSameLine.startsWith('/*')) {
        pushLine();
      }
      continue;
    }

    if (ch === '\n') {
      // Preserve single preprocessor/import/comment/case/multiline boundaries
      const t = buf.trim();
      if (t) {
        if (
          t.startsWith('#') ||
          t.startsWith('@') ||
          t.startsWith('import ') ||
          t.startsWith('package ') ||
          t.startsWith('//') ||
          /^(?:case\b[^:]*|default)\s*:$/.test(t)
        ) {
          pushLine();
        } else if (rawLines.length > 1 && !t.endsWith('{') && !t.endsWith(';') && !t.endsWith(',')) {
          // Keep existing newline if it's already multi-line formatted code
          pushLine();
        } else {
          buf += ' ';
        }
      }
      continue;
    }

    if (ch === ':' && parenDepth === 0) {
      const candidate = buf.trim();
      if (/^(?:case\s+[^:]+|default)$/.test(candidate)) {
        buf += ':';
        const restSameLine = rawJoined.slice(i + 1).split('\n')[0].trim();
        if (!restSameLine.startsWith('//')) {
          pushLine();
        }
        continue;
      }
    }

    if (ch === '{') {
      // Check for array initializer like `new int[]{1, 2}` vs block
      const before = buf.trim();
      const restSlice = rawJoined.slice(i + 1);
      const closeIdx = restSlice.indexOf('}');
      const looksLikeInlineArrayInit =
        before.endsWith('=') ||
        before.endsWith('[]') ||
        before.endsWith('return') ||
        (closeIdx >= 0 &&
          closeIdx <= 40 &&
          !restSlice.slice(0, closeIdx).includes(';') &&
          !restSlice.slice(0, closeIdx).includes('\n') &&
          /[\w"']/.test(restSlice.slice(0, closeIdx)));

      if (looksLikeInlineArrayInit && closeIdx >= 0) {
        const inner = restSlice.slice(0, closeIdx);
        buf += `{${normalizeInlineCommaOnly(inner.trim())}}`;
        i += closeIdx + 1;
        continue;
      }

      const trimmedBefore = buf.trim();
      buf = trimmedBefore ? `${trimmedBefore} {` : '{';
      pushLine();
      indent += 1;
      continue;
    }

    if (ch === '}') {
      if (buf.trim()) {
        pushLine();
      }
      indent = Math.max(0, indent - 1);
      // Look ahead for else / catch / finally / do-while / ;
      let k = i + 1;
      while (k < rawJoined.length && (rawJoined[k] === ' ' || rawJoined[k] === '\t' || rawJoined[k] === '\n')) {
        k += 1;
      }
      const tail = rawJoined.slice(k);
      if (tail.startsWith(';')) {
        outLines.push(`${'  '.repeat(indent)}};`);
        i = k;
      } else if (/^(?:else|catch|finally)\b/.test(tail) || isDoWhileTail(tail)) {
        buf = '} ';
        i = k - 1;
      } else {
        outLines.push(`${'  '.repeat(indent)}}`);
      }
      continue;
    }

    if (ch === ';' && parenDepth === 0) {
      buf += ';';
      // Check if trailing inline comment on same line
      const sameLineRest = rawJoined.slice(i + 1).split('\n')[0];
      if (/^\s*\/\//.test(sameLineRest)) {
        buf += ' ';
      } else {
        pushLine();
      }
      continue;
    }

    if ((ch === ' ' || ch === '\t') && (buf.endsWith(' ') || buf.length === 0)) {
      continue;
    }
    buf += ch;
  }

  if (buf.trim()) {
    pushLine();
  }

  return outLines.join('\n').trim();
}

function formatPythonCode(code: string): string {
  const lines = dedentLines(code);
  return lines
    .map((line) => line.replace(/\s+$/g, ''))
    .join('\n');
}

function formatSqlCode(code: string): string {
  const lines = dedentLines(code);
  if (lines.length === 1 && lines[0].length > 55) {
    return lines[0]
      .replace(/\s+(FROM|WHERE|GROUP\s+BY|HAVING|ORDER\s+BY|LIMIT|INNER\s+JOIN|LEFT\s+JOIN|RIGHT\s+JOIN|JOIN|VALUES|SET)\b/gi, '\n$1')
      .trim();
  }
  return lines.join('\n');
}

export function formatCodeSnippet(code: string, langHint?: string): string {
  const lang = normalizeLanguageTag(langHint, code);
  if (lang === 'python') {
    return formatPythonCode(code);
  }
  if (lang === 'sql') {
    return formatSqlCode(code);
  }
  if (lang === 'json') {
    try {
      return JSON.stringify(JSON.parse(code.trim()), null, 2);
    } catch {
      return dedentLines(code).join('\n');
    }
  }
  if (BRACE_LANGS.has(lang)) {
    return formatBraceCode(code, lang);
  }
  return dedentLines(code).join('\n');
}

const FENCE_RE = /```([a-zA-Z0-9_+#-]*)\s*\n?([\s\S]*?)```/g;

const MD_TABLE_SEP_LINE_RE = /^\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\|?\s*$/;

function splitMarkdownPipeRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, -1);
  const cells: string[] = [];
  let buf = '';
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === '\\' && trimmed[i + 1] === '|') {
      buf += '|';
      i += 1;
      continue;
    }
    if (ch === '|') {
      cells.push(buf.trim());
      buf = '';
      continue;
    }
    buf += ch;
  }
  cells.push(buf.trim());
  return cells;
}

function parseMarkdownAlignments(sepCells: string[]): Array<'left' | 'center' | 'right'> {
  return sepCells.map((raw) => {
    const s = raw.trim();
    const left = s.startsWith(':');
    const right = s.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    return 'left';
  });
}

function normalizeTableRow(cells: string[], colCount: number): string[] {
  if (cells.length === colCount) return cells;
  if (cells.length < colCount) {
    return [...cells, ...Array.from({ length: colCount - cells.length }, () => '')];
  }
  return cells.slice(0, colCount);
}

export function parseMarkdownTableBlock(
  lines: string[],
  startIdx: number
): { table: RichTableData; endIdx: number } | null {
  if (startIdx + 1 >= lines.length) return null;
  const headerLine = (lines[startIdx] ?? '').trim();
  const sepLine = (lines[startIdx + 1] ?? '').trim();
  if (!headerLine.includes('|') || !sepLine.includes('|')) return null;
  if (headerLine.startsWith('```') || headerLine.startsWith('![')) return null;
  if (!MD_TABLE_SEP_LINE_RE.test(sepLine)) return null;

  const headers = splitMarkdownPipeRow(headerLine);
  const sepCells = splitMarkdownPipeRow(sepLine);
  if (headers.length < 2 || headers.length > 16) return null;
  if (sepCells.length < 2) return null;
  const colCount = headers.length;
  const alignments = normalizeTableRow(
    parseMarkdownAlignments(sepCells),
    colCount
  ) as Array<'left' | 'center' | 'right'>;

  const rows: string[][] = [];
  let cursor = startIdx + 2;
  while (cursor < lines.length) {
    const cur = (lines[cursor] ?? '').trim();
    if (!cur || !cur.includes('|')) break;
    if (/^(?:```|#{1,4}\s+|>\s?|!\[)/.test(cur)) break;
    const rawCells = splitMarkdownPipeRow(cur);
    if (rawCells.length < 2) break;
    rows.push(normalizeTableRow(rawCells, colCount));
    cursor += 1;
  }

  return {
    table: { headers, rows, alignments },
    endIdx: cursor,
  };
}

function parseTsvTableBlock(
  lines: string[],
  startIdx: number
): { table: RichTableData; endIdx: number } | null {
  const first = (lines[startIdx] ?? '').replace(/\s+$/g, '');
  if (!first.includes('\t') || /^\s*(?:```|!\[)/.test(first)) return null;
  const headerCells = first.trim().split('\t').map((c) => c.trim());
  const colCount = headerCells.length;
  if (colCount < 2 || colCount > 16) return null;
  if (headerCells.every((c) => !c)) return null;

  const rows: string[][] = [];
  let cursor = startIdx + 1;
  while (cursor < lines.length) {
    const cur = (lines[cursor] ?? '').replace(/\s+$/g, '');
    if (!cur.trim() || !cur.includes('\t') || /^\s*(?:```|!\[)/.test(cur)) break;
    const cells = cur.trim().split('\t').map((c) => c.trim());
    if (cells.length !== colCount) break;
    rows.push(cells);
    cursor += 1;
  }

  if (rows.length < 1) return null;
  return {
    table: { headers: headerCells, rows },
    endIdx: cursor,
  };
}

const NON_TABLE_LINE_RE =
  /^\s*(?:\d{1,4}\s*[.、．)）]|第\s*\d+\s*题|[A-H]\s*[.、．:：)）]|答案|参考答案|正确答案|解析|提示|注[:：]|注意|说明|来源|第[一二三四五六七八九十\d]+[章节讲篇]|Chapter\s+\d+)/i;

function isCandidateSpaceTableLine(line: string): string[] | null {
  const t = line.trim();
  if (!t) return null;
  if (t.includes('|') || t.includes('\t') || t.includes('![') || t.includes('```')) return null;
  if (t.includes('//') || /[;{}]$/.test(t)) return null;
  if (NON_TABLE_LINE_RE.test(t)) return null;
  if (/[。？！?!]$/.test(t)) return null;

  const tokens = t.split(/\s+/);
  if (tokens.length < 3 || tokens.length > 14) return null;
  let totalLen = 0;
  for (const tok of tokens) {
    if (tok.length > 18) return null;
    totalLen += tok.length;
  }
  if (totalLen / tokens.length > 10) return null;
  return tokens;
}

function parseAlignedSpaceTableBlock(
  lines: string[],
  startIdx: number
): { table: RichTableData; endIdx: number } | null {
  const headerTokens = isCandidateSpaceTableLine(lines[startIdx] ?? '');
  if (!headerTokens) return null;
  const colCount = headerTokens.length;

  const rows: string[][] = [];
  let cursor = startIdx + 1;
  while (cursor < lines.length) {
    const tokens = isCandidateSpaceTableLine(lines[cursor] ?? '');
    if (!tokens || tokens.length !== colCount) break;
    rows.push(tokens);
    cursor += 1;
  }

  if (rows.length < 2) return null;

  let dataCellTotal = 0;
  let shortCellCount = 0;
  let lowerEngCount = 0;
  let hasDigitOrCjk = false;
  for (const row of rows) {
    for (const cell of row) {
      dataCellTotal += 1;
      if (cell.length <= 4) shortCellCount += 1;
      if (/^[a-z]{2,8}$/.test(cell)) lowerEngCount += 1;
      if (/[\d\u4e00-\u9fff]/.test(cell)) hasDigitOrCjk = true;
    }
  }
  if (dataCellTotal === 0 || shortCellCount / dataCellTotal < 0.4) return null;
  // 避免将等词数英文散文误判为表格
  if (!hasDigitOrCjk && lowerEngCount / dataCellTotal > 0.7) return null;

  return {
    table: { headers: headerTokens, rows },
    endIdx: cursor,
  };
}

function hasTableSignal(block: string): boolean {
  const lines = block.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    if (parseMarkdownTableBlock(lines, i)) return true;
    if (parseTsvTableBlock(lines, i)) return true;
  }
  return false;
}

export function splitTextWithTables(
  textPart: string
): Array<{ type: 'text'; content: string } | { type: 'table'; content: string; table: RichTableData }> {
  if (!textPart) return [];
  const lines = textPart.split('\n');
  const out: Array<
    { type: 'text'; content: string } | { type: 'table'; content: string; table: RichTableData }
  > = [];
  let textBuf: string[] = [];

  const flushText = () => {
    if (textBuf.length === 0) return;
    const joined = textBuf.join('\n');
    textBuf = [];
    if (joined.length > 0) {
      out.push({ type: 'text', content: joined });
    }
  };

  let i = 0;
  while (i < lines.length) {
    const mdHit = parseMarkdownTableBlock(lines, i);
    if (mdHit) {
      flushText();
      out.push({
        type: 'table',
        content: lines.slice(i, mdHit.endIdx).join('\n'),
        table: mdHit.table,
      });
      i = mdHit.endIdx;
      continue;
    }

    const tsvHit = parseTsvTableBlock(lines, i);
    if (tsvHit) {
      flushText();
      out.push({
        type: 'table',
        content: lines.slice(i, tsvHit.endIdx).join('\n'),
        table: tsvHit.table,
      });
      i = tsvHit.endIdx;
      continue;
    }

    const spaceHit = parseAlignedSpaceTableBlock(lines, i);
    if (spaceHit) {
      flushText();
      out.push({
        type: 'table',
        content: lines.slice(i, spaceHit.endIdx).join('\n'),
        table: spaceHit.table,
      });
      i = spaceHit.endIdx;
      continue;
    }

    textBuf.push(lines[i]);
    i += 1;
  }

  flushText();
  return out;
}

function looksLikeMultiStatementCode(block: string): boolean {
  const trimmed = block.trim();
  if (!trimmed) return false;
  if (hasTableSignal(trimmed)) return false;
  const codeSignals = [
    /(?:public|private|protected)\s+(?:static\s+)?(?:class|interface|void|int|double|String|boolean)\b/,
    /^\s*#\s*include\s*<[^>]+>/m,
    /\b(?:System\.out\.println|printf|scanf|console\.log)\s*\(/,
    /\b(?:for|while|if)\s*\([^)]*\)\s*\{/,
    /^\s*(?:(?:async\s+)?def\s+\w+\s*\([^)]*\)\s*:|class\s+\w+\s*[:(]|import\s+\w+|from\s+[\w.]+\s+import\b)/m,
    /\b(?:requests\.(?:get|post|Session)|BeautifulSoup|etree\.HTML|MongoClient|WebDriverWait)\b/,
    /^\s*(?:SELECT\s+.+?\s+FROM\s+\w+|CREATE\s+TABLE\s+\w+)/im,
    /\bfunction\s+\w+\s*\([^)]*\)\s*\{/,
    /\b(?:int|char|double|float|long|boolean|String|var|let|const)\s+[A-Za-z_]\w*(?:\s*\[[^\]]*\])?(?:\s*,\s*[A-Za-z_]\w*(?:\s*\[[^\]]*\])?)*\s*(?:=|;)/,
  ];
  let score = 0;
  for (const re of codeSignals) {
    if (re.test(trimmed)) score += 1;
  }
  if (score >= 2) return true;
  if (score === 1 && (trimmed.includes('{') || trimmed.includes(';') || trimmed.includes('\n'))) {
    return true;
  }
  return false;
}

function normalizeUnfencedCodeBlocks(text: string): string {
  // 1. Format short inline code expressions wrapped in Chinese quotes like `“int a[],b;”` -> `` `int a[], b;` ``
  let out = text.replace(
    /[“"']\s*((?:(?:public|private|static|const|let|var|int|long|double|float|char|boolean|String|void)\b|[A-Za-z_]\w*\s*(?:\+\+|--|\([^)]*\)))\s*[^“”"'\n]{2,60})\s*[”"']/g,
    (full, expr: string) => {
      const cleaned = expr.trim();
      if (/[\u4e00-\u9fa5]/.test(cleaned)) return full;
      if (!/[;(){}\[\]=+\-*/<>]/.test(cleaned)) return full;
      return `\`${normalizeCodeLineSpacing(cleaned)}\``;
    }
  );

  // 2. If Chinese prompt is immediately followed by a full multi-statement code body on the same/next lines
  //    e.g. `阅读下面代码：public class A { ... }`
  const splitMatch = out.match(
    /^([\s\S]*?[\u4e00-\u9fa5][^:\n]*[：:？?。\s])\s*((?:#\s*include\b|(?:public|private|protected)\s+(?:static\s+)?class\b|class\s+\w+\s*\{|(?:int|void|double|String|def|function)\s+\w+\s*\()[\s\S]+)$/
  );
  if (splitMatch) {
    const prefix = splitMatch[1].trim();
    const candidateCode = splitMatch[2].trim();
    if (looksLikeMultiStatementCode(candidateCode)) {
      const lang = detectCodeLanguage(candidateCode);
      const formatted = formatCodeSnippet(candidateCode, lang);
      return `${prefix}\n\`\`\`${lang}\n${formatted}\n\`\`\``;
    }
  }

  // 3. If the entire text (or multi-line block) is predominantly unfenced multi-statement code
  const lines = out.split('\n');
  if (lines.length >= 2) {
    let startIdx = -1;
    let endIdx = -1;
    lines.forEach((line, idx) => {
      const t = line.trim();
      if (!t || /^!\[[^\]]*\]\([^)]+\)$/.test(t)) return;
      const isCodeLine =
        /^(?:#\s*include\b|(?:public|private|protected)\b|(?:class|interface|struct|def|function)\s+\w+|(?:int|long|double|float|char|boolean|String|void|const|let|var)\s+\w+|for\s*\(|while\s*\(|if\s*\(|else\b|return\b|System\.out\.|printf\(|console\.log\(|[{}];?$|\/\/|\/\*)/.test(
          t
        ) ||
        (/^[A-Za-z0-9_\s()\[\]{}.,;:=+\-*/<>!&|"'`]+$/.test(t) && /[;{}()]/.test(t));
      if (isCodeLine) {
        if (startIdx === -1) startIdx = idx;
        endIdx = idx;
      }
    });
    if (startIdx >= 0 && endIdx > startIdx) {
      const codeSlice = lines.slice(startIdx, endIdx + 1).join('\n');
      if (looksLikeMultiStatementCode(codeSlice)) {
        const before = lines.slice(0, startIdx).join('\n').trim();
        const after = lines.slice(endIdx + 1).join('\n').trim();
        const lang = detectCodeLanguage(codeSlice);
        const formatted = formatCodeSnippet(codeSlice, lang);
        const parts: string[] = [];
        if (before) parts.push(before);
        parts.push(`\`\`\`${lang}\n${formatted}\n\`\`\``);
        if (after) parts.push(after);
        return parts.join('\n');
      }
    }
  } else if (looksLikeMultiStatementCode(out) && !/[\u4e00-\u9fa5]/.test(out)) {
    const lang = detectCodeLanguage(out);
    const formatted = formatCodeSnippet(out, lang);
    return `\`\`\`${lang}\n${formatted}\n\`\`\``;
  }

  // 4. Normalize existing inline backticks
  out = out.replace(/`([^`\n]{2,120})`/g, (_m, inner: string) => {
    if (/[\u4e00-\u9fa5]/.test(inner)) return `\`${inner}\``;
    return `\`${normalizeCodeLineSpacing(inner.trim())}\``;
  });

  return out;
}

export function hasCodeContent(raw: string): boolean {
  if (!raw) return false;
  if (/```[\s\S]*?```/.test(raw) || /`[^`\n]+`/.test(raw)) return true;
  return looksLikeMultiStatementCode(raw);
}

export function normalizeCodeInText(raw: string): string {
  const input = (raw ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (!input) return '';

  if (input.includes('```')) {
    const chunks: string[] = [];
    let lastIndex = 0;
    FENCE_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = FENCE_RE.exec(input)) !== null) {
      const plainBefore = input.slice(lastIndex, m.index).trim();
      if (plainBefore) {
        chunks.push(plainBefore);
      }
      const rawCode = m[2] || '';
      const lang = normalizeLanguageTag(m[1], rawCode);
      const formatted = formatCodeSnippet(rawCode, lang);
      chunks.push(`\`\`\`${lang}\n${formatted}\n\`\`\``);
      lastIndex = FENCE_RE.lastIndex;
    }
    const plainAfter = input.slice(lastIndex).trim();
    if (plainAfter) {
      chunks.push(plainAfter);
    }
    return chunks.join('\n').trim();
  }

  return normalizeUnfencedCodeBlocks(input).trim();
}

export function parseRichSegments(raw: string): RichTextSegment[] {
  const normalized = normalizeCodeInText(raw);
  if (!normalized) return [];

  const segments: RichTextSegment[] = [];
  let lastIndex = 0;
  FENCE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;

  const pushInlineAndText = (textPart: string) => {
    if (!textPart) return;
    const parts = splitTextWithTables(textPart);
    const tokenRe = /!\[([^\]]*)\]\(([^)\s]+)\)|`([^`\n]+)`/g;
    for (const part of parts) {
      if (part.type === 'table') {
        segments.push({
          type: 'table',
          content: part.content,
          table: part.table,
        });
        continue;
      }
      const plain = part.content;
      let cursor = 0;
      let im: RegExpExecArray | null;
      tokenRe.lastIndex = 0;
      while ((im = tokenRe.exec(plain)) !== null) {
        if (im.index > cursor) {
          segments.push({ type: 'text', content: plain.slice(cursor, im.index) });
        }
        if (im[2]) {
          segments.push({
            type: 'image',
            alt: (im[1] || '题图').trim() || '题图',
            content: im[2],
          });
        } else if (im[3] !== undefined) {
          segments.push({ type: 'inline', content: im[3] });
        }
        cursor = tokenRe.lastIndex;
      }
      if (cursor < plain.length) {
        segments.push({ type: 'text', content: plain.slice(cursor) });
      }
    }
  };

  while ((m = FENCE_RE.exec(normalized)) !== null) {
    if (m.index > lastIndex) {
      pushInlineAndText(normalized.slice(lastIndex, m.index).replace(/^\n+|\n+$/g, ''));
    }
    const codeBody = (m[2] || '').replace(/^\n+|\n+$/g, '');
    const lang = normalizeLanguageTag(m[1], codeBody);
    segments.push({
      type: 'code',
      lang,
      content: codeBody,
    });
    lastIndex = FENCE_RE.lastIndex;
  }

  if (lastIndex < normalized.length) {
    pushInlineAndText(normalized.slice(lastIndex).replace(/^\n+|\n+$/g, ''));
  }

  return segments.filter((s) => s.content.length > 0);
}
