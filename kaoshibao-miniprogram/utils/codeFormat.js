/**
 * 棱题 · PrismQ 小程序端代码格式化、高亮分词与富文本分段解析器
 * 与 Web (src/shared/codeFormatter.ts) 及 Android (FormattedContentText.kt) 保持标准一致
 */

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
    'code',
]);

const LANG_ALIASES = {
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
const FENCE_RE = /```([a-zA-Z0-9_+#-]*)\s*\n?([\s\S]*?)```/g;

const TOKEN_RE =
    /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b(?:public|private|protected|static|final|class|interface|extends|implements|void|return|if|else|for|while|do|switch|case|default|break|continue|new|import|package|from|def|elif|pass|yield|async|await|function|const|let|var|struct|enum|SELECT|FROM|WHERE|GROUP|BY|ORDER|JOIN|LEFT|RIGHT|INNER|INSERT|INTO|UPDATE|SET|DELETE|CREATE|TABLE|int|long|double|float|char|boolean|bool|String|true|false|null|None|undefined)\b|\b\d+(?:\.\d+)?\b)/g;

const TYPE_SET = new Set(['int', 'long', 'double', 'float', 'char', 'boolean', 'bool', 'String', 'void']);
const LIT_SET = new Set(['true', 'false', 'null', 'None', 'undefined']);

function detectCodeLanguage(code) {
    const s = String(code || '').trim();
    if (!s) return 'code';
    if (/^\s*#\s*include\b|std::|cout\s*<<|cin\s*>>/m.test(s)) return 'cpp';
    if (/\bprintf\s*\(|\bscanf\s*\(|\bmalloc\s*\(/m.test(s)) return 'c';
    if (/\bpublic\s+(?:static\s+)?(?:class|void|int|String)\b|System\.out\.print|\bString\[\]\s*args\b/m.test(s)) {
        return 'java';
    }
    if (/^\s*(?:def\s+\w+\s*\(|class\s+\w+\s*[:(]|elif\b|print\s*\([^;]*$)/m.test(s) || /\bfrom\s+\w+\s+import\b/.test(s)) {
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

function normalizeLanguageTag(raw, codeForFallback) {
    const lower = String(raw || '').trim().toLowerCase();
    const mapped = Object.prototype.hasOwnProperty.call(LANG_ALIASES, lower) ? LANG_ALIASES[lower] : lower;
    if (mapped) return mapped;
    return codeForFallback ? detectCodeLanguage(codeForFallback) : 'code';
}

function dedentLines(text) {
    const lines = String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    while (lines.length > 0 && !lines[0].trim()) lines.shift();
    while (lines.length > 0 && !lines[lines.length - 1].trim()) lines.pop();
    let minIndent = Infinity;
    for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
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
        const cut = Math.min(minIndent, expanded.search(/\S|$/) >= 0 ? minIndent : 0);
        return expanded.slice(cut).replace(/\s+$/g, '');
    });
}

function normalizeInlineCommaOnly(line) {
    let out = '';
    let quote = null;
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

function trimTrailingSpaces(buf) {
    while (buf.length > 0 && (buf[buf.length - 1] === ' ' || buf[buf.length - 1] === '\t')) {
        buf.pop();
    }
}

function normalizeCodeLineSpacing(line, lang) {
    const trimmed = String(line || '').trim();
    if (!trimmed) return '';

    if (trimmed[0] === '#') {
        const incMatch = trimmed.match(/^#\s*include\s*(<[^>]+>|"[^"]+")(.*)$/);
        if (incMatch) {
            return '#include ' + incMatch[1] + incMatch[2];
        }
        return trimmed;
    }

    if (lang === 'css') {
        return normalizeInlineCommaOnly(trimmed);
    }

    const out = [];
    let i = 0;
    while (i < trimmed.length) {
        const ch = trimmed[i];
        const next = trimmed[i + 1] || '';

        if (ch === '/' && next === '/') {
            out.push(trimmed.slice(i));
            break;
        }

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

        if (ch === ' ' || ch === '\t') {
            if (out.length > 0 && out[out.length - 1] !== ' ') {
                out.push(' ');
            }
            i += 1;
            continue;
        }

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

        const twoChar = trimmed.slice(i, i + 2);
        if (twoChar === '->' || twoChar === '::' || twoChar === '++' || twoChar === '--' || twoChar === '**') {
            out.push(twoChar);
            i += 2;
            continue;
        }

        let matchedOp = '';
        for (let oi = 0; oi < SPACED_MULTI_OPS.length; oi += 1) {
            const op = SPACED_MULTI_OPS[oi];
            if (trimmed.slice(i, i + op.length) === op) {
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

function isDoWhileTail(tail) {
    if (!/^while\b/.test(tail)) return false;
    let i = 5;
    while (i < tail.length && /\s/.test(tail[i])) i += 1;
    if (tail[i] !== '(') return false;
    let depth = 0;
    let quote = null;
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

function formatBraceCode(code, lang) {
    const rawLines = dedentLines(code);
    const rawJoined = rawLines.join('\n').trim();
    if (!rawJoined) return '';

    const outLines = [];
    let buf = '';
    let indent = 0;
    let parenDepth = 0;
    let inSingle = false;
    let inDouble = false;
    let inTemplate = false;
    let inLineComment = false;
    let inBlockComment = false;

    function pushLine(levelOffset) {
        const trimmed = buf.trim();
        buf = '';
        if (!trimmed) return;
        const safeIndent = Math.max(0, indent + (levelOffset || 0));
        outLines.push('  '.repeat(safeIndent) + normalizeCodeLineSpacing(trimmed, lang));
    }

    for (let i = 0; i < rawJoined.length; i += 1) {
        const ch = rawJoined[i];
        const next = rawJoined[i + 1] || '';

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
                    const restSameLine = rawJoined.slice(i + 1).split('\n')[0].trim();
                    if (!restSameLine) pushLine();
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
                    if (restSameLine && restSameLine.indexOf('//') !== 0 && restSameLine.indexOf('/*') !== 0) {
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

        if (ch === '>' && /^#\s*include\s*</.test(buf.trim())) {
            buf += '>';
            const restSameLine = rawJoined.slice(i + 1).split('\n')[0].trim();
            if (restSameLine && restSameLine.indexOf('//') !== 0 && restSameLine.indexOf('/*') !== 0) {
                pushLine();
            }
            continue;
        }

        if (ch === '\n') {
            const t = buf.trim();
            if (t) {
                if (
                    t[0] === '#' ||
                    t[0] === '@' ||
                    t.indexOf('import ') === 0 ||
                    t.indexOf('package ') === 0 ||
                    t.indexOf('//') === 0 ||
                    /^(?:case\b[^:]*|default)\s*:$/.test(t)
                ) {
                    pushLine();
                } else if (rawLines.length > 1 && t.slice(-1) !== '{' && t.slice(-1) !== ';' && t.slice(-1) !== ',') {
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
                if (restSameLine.indexOf('//') !== 0) {
                    pushLine();
                }
                continue;
            }
        }

        if (ch === '{') {
            const before = buf.trim();
            const restSlice = rawJoined.slice(i + 1);
            const closeIdx = restSlice.indexOf('}');
            const inner = closeIdx >= 0 ? restSlice.slice(0, closeIdx) : '';
            const looksLikeInlineArrayInit =
                before.slice(-1) === '=' ||
                before.slice(-2) === '[]' ||
                before.slice(-6) === 'return' ||
                (closeIdx >= 0 &&
                    closeIdx <= 40 &&
                    inner.indexOf(';') === -1 &&
                    inner.indexOf('\n') === -1 &&
                    /[\w"']/.test(inner));

            if (looksLikeInlineArrayInit && closeIdx >= 0) {
                buf += '{' + normalizeInlineCommaOnly(inner.trim()) + '}';
                i += closeIdx + 1;
                continue;
            }

            buf = before ? before + ' {' : '{';
            pushLine();
            indent += 1;
            continue;
        }

        if (ch === '}') {
            if (buf.trim()) pushLine();
            indent = Math.max(0, indent - 1);
            let k = i + 1;
            while (k < rawJoined.length && (rawJoined[k] === ' ' || rawJoined[k] === '\t' || rawJoined[k] === '\n')) {
                k += 1;
            }
            const tail = rawJoined.slice(k);
            if (tail[0] === ';') {
                outLines.push('  '.repeat(indent) + '};');
                i = k;
            } else if (/^(?:else|catch|finally)\b/.test(tail) || isDoWhileTail(tail)) {
                buf = '} ';
                i = k - 1;
            } else {
                outLines.push('  '.repeat(indent) + '}');
            }
            continue;
        }

        if (ch === ';' && parenDepth === 0) {
            buf += ';';
            const sameLineRest = rawJoined.slice(i + 1).split('\n')[0];
            if (/^\s*\/\//.test(sameLineRest)) {
                buf += ' ';
            } else {
                pushLine();
            }
            continue;
        }

        if ((ch === ' ' || ch === '\t') && (!buf || buf[buf.length - 1] === ' ')) {
            continue;
        }
        buf += ch;
    }

    if (buf.trim()) pushLine();
    return outLines.join('\n').trim();
}

function formatPythonCode(code) {
    return dedentLines(code)
        .map((line) => {
            const m = line.match(/^(\s*)(.*)$/);
            if (!m) return line;
            const spaces = m[1].replace(/\t/g, '    ').length;
            const normalizedIndent = ' '.repeat(Math.round(spaces / 2) * 2);
            return normalizedIndent + normalizeInlineCommaOnly(m[2].trim());
        })
        .join('\n');
}

function formatSqlCode(code) {
    const lines = dedentLines(code);
    if (lines.length === 1 && lines[0].length > 55) {
        return lines[0]
            .replace(/\s+(FROM|WHERE|GROUP\s+BY|HAVING|ORDER\s+BY|LIMIT|INNER\s+JOIN|LEFT\s+JOIN|RIGHT\s+JOIN|JOIN|VALUES|SET)\b/gi, '\n$1')
            .trim();
    }
    return lines.join('\n');
}

function formatCodeSnippet(code, langHint) {
    const lang = normalizeLanguageTag(langHint, code);
    if (lang === 'python') return formatPythonCode(code);
    if (lang === 'sql') return formatSqlCode(code);
    if (lang === 'json') {
        try {
            return JSON.stringify(JSON.parse(String(code || '').trim()), null, 2);
        } catch (_err) {
            return dedentLines(code).join('\n');
        }
    }
    if (BRACE_LANGS.has(lang)) return formatBraceCode(code, lang);
    return dedentLines(code).join('\n');
}

function looksLikeMultiStatementCode(block) {
    const trimmed = String(block || '').trim();
    if (!trimmed) return false;
    const signals = [
        /(?:public|private|protected)\s+(?:static\s+)?(?:class|interface|void|int|double|String|boolean)\b/,
        /^\s*#\s*include\s*<[^>]+>/m,
        /\b(?:System\.out\.println|System\.out\.print|printf|scanf|console\.log)\s*\(/,
        /\b(?:for|while|if)\s*\([^)]*\)\s*\{/,
        /^\s*(?:def\s+\w+\s*\([^)]*\)\s*:|class\s+\w+\s*:)/m,
        /^\s*(?:SELECT\s+.+?\s+FROM\s+\w+|CREATE\s+TABLE\s+\w+)/im,
        /\bfunction\s+\w+\s*\([^)]*\)\s*\{/,
        /\b(?:int|char|double|float|long|boolean|String|var|let|const)\s+[A-Za-z_]\w*(?:\s*\[[^\]]*\])?(?:\s*,\s*[A-Za-z_]\w*(?:\s*\[[^\]]*\])?)*\s*(?:=|;)/,
    ];
    let score = 0;
    for (let i = 0; i < signals.length; i += 1) {
        if (signals[i].test(trimmed)) score += 1;
    }
    if (score >= 2) return true;
    return score === 1 && (trimmed.indexOf('{') >= 0 || trimmed.indexOf(';') >= 0 || trimmed.indexOf('\n') >= 0);
}

function normalizeUnfencedCodeBlocks(text) {
    let out = text.replace(
        /[“"']\s*((?:(?:public|private|static|const|let|var|int|long|double|float|char|boolean|String|void)\b|[A-Za-z_]\w*\s*(?:\+\+|--|\([^)]*\)))\s*[^“”"'\n]{2,60})\s*[”"']/g,
        (full, expr) => {
            const cleaned = expr.trim();
            if (/[\u4e00-\u9fa5]/.test(cleaned)) return full;
            if (!/[;(){}\[\]=+\-*/<>]/.test(cleaned)) return full;
            return '`' + normalizeCodeLineSpacing(cleaned, 'code') + '`';
        }
    );

    const splitMatch = out.match(
        /^([\s\S]*?[\u4e00-\u9fa5][^:\n]*[：:？?。\s])\s*((?:#\s*include\b|(?:public|private|protected)\s+(?:static\s+)?class\b|class\s+\w+\s*\{|(?:int|void|double|String|def|function)\s+\w+\s*\()[\s\S]+)$/
    );
    if (splitMatch) {
        const prefix = splitMatch[1].trim();
        const candidateCode = splitMatch[2].trim();
        if (looksLikeMultiStatementCode(candidateCode)) {
            const lang = detectCodeLanguage(candidateCode);
            const formatted = formatCodeSnippet(candidateCode, lang);
            return prefix + '\n```' + lang + '\n' + formatted + '\n```';
        }
    }

    const lines = out.split('\n');
    if (lines.length >= 2) {
        let startIdx = -1;
        let endIdx = -1;
        for (let idx = 0; idx < lines.length; idx += 1) {
            const t = lines[idx].trim();
            if (!t) continue;
            const isCodeLine =
                /^(?:#\s*include\b|(?:public|private|protected)\b|(?:class|interface|struct|def|function)\s+\w+|(?:int|long|double|float|char|boolean|String|void|const|let|var)\s+\w+|for\s*\(|while\s*\(|if\s*\(|else\b|return\b|System\.out\.|printf\(|console\.log\(|[{}];?$|\/\/|\/\*)/.test(
                    t
                ) ||
                (/^[A-Za-z0-9_\s()\[\]{}.,;:=+\-*/<>!&|"'`]+$/.test(t) && /[;{}()]/.test(t));
            if (isCodeLine) {
                if (startIdx === -1) startIdx = idx;
                endIdx = idx;
            }
        }
        if (startIdx >= 0 && endIdx > startIdx) {
            const codeSlice = lines.slice(startIdx, endIdx + 1).join('\n');
            if (looksLikeMultiStatementCode(codeSlice)) {
                const before = lines.slice(0, startIdx).join('\n').trim();
                const after = lines.slice(endIdx + 1).join('\n').trim();
                const lang = detectCodeLanguage(codeSlice);
                const formatted = formatCodeSnippet(codeSlice, lang);
                const parts = [];
                if (before) parts.push(before);
                parts.push('```' + lang + '\n' + formatted + '\n```');
                if (after) parts.push(after);
                return parts.join('\n');
            }
        }
    } else if (looksLikeMultiStatementCode(out) && !/[\u4e00-\u9fa5]/.test(out)) {
        const lang = detectCodeLanguage(out);
        const formatted = formatCodeSnippet(out, lang);
        return '```' + lang + '\n' + formatted + '\n```';
    }

    out = out.replace(/`([^`\n]{2,120})`/g, (_m, inner) => {
        if (/[\u4e00-\u9fa5]/.test(inner)) return '`' + inner + '`';
        return '`' + normalizeCodeLineSpacing(inner.trim(), 'code') + '`';
    });

    return out;
}

function normalizeCodeInText(raw) {
    const input = String(raw || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
    if (!input) return '';

    if (input.indexOf('```') >= 0) {
        const chunks = [];
        let lastIndex = 0;
        FENCE_RE.lastIndex = 0;
        let m;
        while ((m = FENCE_RE.exec(input)) !== null) {
            const plainBefore = input.slice(lastIndex, m.index).trim();
            if (plainBefore) chunks.push(plainBefore);
            const rawCode = m[2] || '';
            const lang = normalizeLanguageTag(m[1], rawCode);
            const formatted = formatCodeSnippet(rawCode, lang);
            chunks.push('```' + lang + '\n' + formatted + '\n```');
            lastIndex = FENCE_RE.lastIndex;
        }
        const plainAfter = input.slice(lastIndex).trim();
        if (plainAfter) chunks.push(plainAfter);
        return chunks.join('\n').trim();
    }

    return normalizeUnfencedCodeBlocks(input).trim();
}

function highlightCodeLineTokens(line) {
    if (!line) return [{ t: ' ', c: 'plain' }];
    const tokens = [];
    let cursor = 0;
    TOKEN_RE.lastIndex = 0;
    let m;
    while ((m = TOKEN_RE.exec(line)) !== null) {
        if (m.index > cursor) {
            tokens.push({ t: line.slice(cursor, m.index), c: 'plain' });
        }
        const tok = m[0];
        let cls = 'kw';
        if (tok.indexOf('//') === 0 || tok.indexOf('/*') === 0) {
            cls = 'cmt';
        } else if (tok[0] === '"' || tok[0] === "'") {
            cls = 'str';
        } else if (/^\d/.test(tok)) {
            cls = 'num';
        } else if (LIT_SET.has(tok)) {
            cls = 'lit';
        } else if (TYPE_SET.has(tok)) {
            cls = 'type';
        }
        tokens.push({ t: tok, c: cls });
        cursor = TOKEN_RE.lastIndex;
    }
    if (cursor < line.length) {
        tokens.push({ t: line.slice(cursor), c: 'plain' });
    }
    return tokens.length > 0 ? tokens : [{ t: ' ', c: 'plain' }];
}

function buildHighlightedLines(code) {
    const rawLines = String(code || '').split('\n');
    return rawLines.map((ln, idx) => ({
        num: String(idx + 1),
        tokens: highlightCodeLineTokens(ln),
    }));
}

function parseRichSegments(raw) {
    const normalized = normalizeCodeInText(raw);
    if (!normalized) return [];

    const segments = [];
    let lastIndex = 0;
    FENCE_RE.lastIndex = 0;
    let m;

    function pushInlineAndText(textPart) {
        if (!textPart) return;
        const inlineRe = /`([^`\n]+)`/g;
        let cursor = 0;
        let im;
        while ((im = inlineRe.exec(textPart)) !== null) {
            if (im.index > cursor) {
                segments.push({ type: 'text', content: textPart.slice(cursor, im.index) });
            }
            segments.push({ type: 'inline', content: im[1] });
            cursor = inlineRe.lastIndex;
        }
        if (cursor < textPart.length) {
            segments.push({ type: 'text', content: textPart.slice(cursor) });
        }
    }

    while ((m = FENCE_RE.exec(normalized)) !== null) {
        if (m.index > lastIndex) {
            pushInlineAndText(normalized.slice(lastIndex, m.index).replace(/^\n+|\n+$/g, ''));
        }
        const codeBody = (m[2] || '').replace(/^\n+|\n+$/g, '');
        const lang = normalizeLanguageTag(m[1], codeBody);
        const lines = buildHighlightedLines(codeBody);
        segments.push({
            type: 'code',
            lang: lang,
            displayLang: lang.toUpperCase(),
            content: codeBody,
            showLineNumbers: lines.length >= 2,
            lines: lines,
        });
        lastIndex = FENCE_RE.lastIndex;
    }

    if (lastIndex < normalized.length) {
        pushInlineAndText(normalized.slice(lastIndex).replace(/^\n+|\n+$/g, ''));
    }

    return segments.filter((s) => s.content && s.content.length > 0);
}

module.exports = {
    detectCodeLanguage: detectCodeLanguage,
    normalizeLanguageTag: normalizeLanguageTag,
    formatCodeSnippet: formatCodeSnippet,
    normalizeCodeInText: normalizeCodeInText,
    parseRichSegments: parseRichSegments,
};
