import React, { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, ChevronUp, Copy, WrapText, X, ZoomIn } from 'lucide-react';
import { parseRichSegments, type RichTableData } from '../../shared/codeFormatter.js';

interface RichCodeTextProps {
  text: string;
  className?: string;
  inline?: boolean;
  darkCodeBlock?: boolean;
  filledBlanks?: string[];
}

const TOKEN_RE =
  /(#[^\n]*|\/\/[^\n]*|\/\*[\s\S]*?\*\/|"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|（[\s_＿]+）|_{3,}|@[A-Za-z_]\w*|\b(?:public|private|protected|static|final|class|interface|extends|implements|void|return|if|else|elif|for|while|do|switch|case|break|continue|new|import|package|from|as|with|try|except|finally|raise|def|async|await|pass|yield|lambda|in|is|not|and|or|self|cls|print|function|const|let|var|struct|enum|SELECT|FROM|WHERE|GROUP|BY|ORDER|JOIN|LEFT|RIGHT|INNER|INSERT|INTO|UPDATE|SET|DELETE|CREATE|TABLE|int|long|double|float|char|boolean|bool|str|list|dict|tuple|String|true|false|True|False|null|None|undefined)\b|\b\d+(?:\.\d+)?\b)/g;

interface BlankCounter {
  index: number;
}

function renderCodeLineWithBlanks(
  line: string,
  blankCounter: BlankCounter,
  filledBlanks?: string[]
): React.ReactNode {
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  TOKEN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  let k = 0;

  while ((m = TOKEN_RE.exec(line)) !== null) {
    if (m.index > cursor) {
      parts.push(line.slice(cursor, m.index));
    }
    const token = m[0];

    if (/^_{3,}$|^（[\s_＿]+）$/.test(token)) {
      const idx = blankCounter.index;
      blankCounter.index += 1;
      const filled = filledBlanks && filledBlanks[idx] ? filledBlanks[idx].trim() : '';
      if (filled) {
        parts.push(
          <span
            key={`b-${k++}`}
            className="mx-0.5 inline-flex items-center gap-1 rounded-md border border-emerald-400/70 bg-emerald-500/20 px-1.5 py-0 font-mono text-[12px] font-bold text-emerald-200"
          >
            <span className="rounded bg-emerald-500/40 px-1 text-[10px] text-emerald-100">
              {idx + 1}
            </span>
            <span>{filled}</span>
          </span>
        );
      } else {
        parts.push(
          <span
            key={`b-${k++}`}
            className="mx-0.5 inline-flex items-center rounded-md border border-amber-400/60 bg-amber-500/20 px-1.5 py-0 font-sans text-[11px] font-bold text-amber-200"
          >
            第 {idx + 1} 空
          </span>
        );
      }
      cursor = TOKEN_RE.lastIndex;
      continue;
    }

    let color = '#F1F5F9';
    let fontWeight: number | undefined;
    let fontStyle: 'italic' | undefined;

    if (
      token.startsWith('//') ||
      token.startsWith('/*') ||
      (token.startsWith('#') && !/^#\s*(?:include|define|ifdef|endif|pragma)\b/i.test(token))
    ) {
      color = '#94A3B8';
      fontStyle = 'italic';
    } else if (/^#\s*(?:include|define|ifdef|endif|pragma)\b/i.test(token)) {
      color = '#C084FC';
      fontWeight = 600;
    } else if (token.startsWith('@')) {
      color = '#F472B6';
      fontWeight = 600;
    } else if (token.startsWith('"') || token.startsWith("'")) {
      color = '#6EE7B7';
    } else if (/^\d/.test(token)) {
      color = '#FCD34D';
    } else if (/^(?:true|false|True|False|null|None|undefined)$/.test(token)) {
      color = '#FDBA74';
    } else if (/^(?:int|long|double|float|char|boolean|bool|str|list|dict|tuple|String|void)$/.test(token)) {
      color = '#67E8F9';
    } else {
      color = '#7DD3FC';
      fontWeight = 600;
    }

    parts.push(
      <span key={k++} style={{ color, fontWeight, fontStyle }}>
        {token}
      </span>
    );
    cursor = TOKEN_RE.lastIndex;
  }
  if (cursor < line.length) {
    parts.push(line.slice(cursor));
  }
  return parts.length > 0 ? parts : line;
}

const COLLAPSE_THRESHOLD_LINES = 24;

const CodeBlockView: React.FC<{
  code: string;
  lang?: string;
  filledBlanks?: string[];
  blankCounterRef: BlankCounter;
}> = ({ code, lang, filledBlanks, blankCounterRef }) => {
  const [copied, setCopied] = useState(false);
  const [wrapLines, setWrapLines] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const handleCopy = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore
    }
  };

  const lines = useMemo(() => code.split('\n'), [code]);
  const isLong = lines.length > COLLAPSE_THRESHOLD_LINES;
  const visibleLines = isLong && !expanded ? lines.slice(0, COLLAPSE_THRESHOLD_LINES) : lines;
  const showLineNumbers = visibleLines.length >= 2;

  const renderedLines = useMemo(() => {
    const localCounter: BlankCounter = { index: blankCounterRef.index };
    const nodes = visibleLines.map((ln) =>
      ln.length > 0 ? renderCodeLineWithBlanks(ln, localCounter, filledBlanks) : ' '
    );
    blankCounterRef.index = localCounter.index;
    return nodes;
  }, [visibleLines, filledBlanks]);

  return (
    <div
      data-no-swipe="1"
      onClick={(e) => e.stopPropagation()}
      className="ksb-code-box my-2.5 w-full max-w-full min-w-0 overflow-hidden rounded-xl border border-[#334155] bg-[#0F172A] text-left text-[#F1F5F9] shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-[#1E293B] px-3 py-1.5 text-[11px]">
        <div className="flex items-center gap-2">
          <span className="rounded bg-slate-700/80 px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider text-sky-300">
            {lang && lang !== 'code' ? lang : 'code'}
          </span>
          <span className="font-mono text-[10px] text-slate-400 tabular-nums">
            {lines.length} 行
          </span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setWrapLines((v) => !v);
            }}
            className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium transition ${
              wrapLines
                ? 'bg-sky-500/20 text-sky-300'
                : 'text-slate-300 hover:bg-slate-700/70 hover:text-white'
            }`}
          >
            <WrapText className="h-3 w-3" />
            <span>{wrapLines ? '已换行' : '自动换行'}</span>
          </button>
          <button
            type="button"
            onClick={(e) => void handleCopy(e)}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-slate-300 transition hover:bg-slate-700/70 hover:text-white"
          >
            {copied ? (
              <>
                <Check className="h-3 w-3 text-[#34D399]" />
                <span className="text-[#34D399]">已复制</span>
              </>
            ) : (
              <>
                <Copy className="h-3 w-3" />
                <span>复制</span>
              </>
            )}
          </button>
        </div>
      </div>

      <div className="flex items-stretch">
        {showLineNumbers && !wrapLines && (
          <div
            aria-hidden="true"
            className="select-none border-r border-[#1E293B] bg-[#0F172A] py-3 pl-3 pr-2.5 text-right font-mono text-[12px] leading-[1.65] text-[#64748B] tabular-nums sm:text-[12.5px]"
          >
            {visibleLines.map((_, idx) => (
              <div key={idx}>{idx + 1}</div>
            ))}
          </div>
        )}
        <pre
          className={`min-w-0 flex-1 overscroll-x-contain px-3.5 py-3 font-mono text-[12px] leading-[1.65] tabular-nums sm:text-[12.5px] ${
            wrapLines
              ? 'whitespace-pre-wrap break-words [overflow-wrap:anywhere]'
              : 'touch-pan-x overflow-x-auto'
          }`}
        >
          <code>
            {renderedLines.map((node, idx) => (
              <div
                key={idx}
                className={wrapLines ? 'whitespace-pre-wrap break-words' : 'whitespace-pre'}
              >
                {node}
              </div>
            ))}
          </code>
        </pre>
      </div>

      {isLong && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setExpanded((v) => !v);
          }}
          className="flex w-full items-center justify-center gap-1 border-t border-slate-800 bg-[#172033] py-1.5 text-[11px] font-semibold text-sky-300 transition hover:bg-[#1E293B]"
        >
          {expanded ? (
            <>
              <ChevronUp className="h-3.5 w-3.5" /> 收起代码（当前显示全部 {lines.length} 行）
            </>
          ) : (
            <>
              <ChevronDown className="h-3.5 w-3.5" /> 展开剩余 {lines.length - COLLAPSE_THRESHOLD_LINES} 行代码（共 {lines.length} 行）
            </>
          )}
        </button>
      )}
    </div>
  );
};

const ImageBlockView: React.FC<{ src: string; alt: string; inline?: boolean }> = ({
  src,
  alt,
  inline = false,
}) => {
  const [zoomed, setZoomed] = useState(false);

  return (
    <>
      <span
        data-no-swipe="1"
        onClick={(e) => {
          e.stopPropagation();
          setZoomed(true);
        }}
        className={`group relative my-2 ${
          inline ? 'mx-1 inline-flex align-middle' : 'flex w-fit max-w-full'
        } cursor-zoom-in overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs dark:border-slate-700 dark:bg-slate-900`}
      >
        <img
          src={src}
          alt={alt || '题图'}
          loading="lazy"
          className={`block object-contain ${
            inline ? 'max-h-36 max-w-full sm:max-h-44' : 'max-h-80 max-w-full'
          }`}
        />
        <span className="pointer-events-none absolute bottom-1.5 right-1.5 inline-flex items-center gap-1 rounded-md bg-slate-900/70 px-1.5 py-0.5 text-[10px] font-medium text-white opacity-0 transition group-hover:opacity-100">
          <ZoomIn className="h-3 w-3" />
          放大
        </span>
      </span>

      {zoomed &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            data-no-swipe="1"
            onClick={(e) => {
              e.stopPropagation();
              setZoomed(false);
            }}
            className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/80 p-4 backdrop-blur-xs"
          >
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setZoomed(false);
              }}
              aria-label="关闭大图预览"
              className="fixed right-4 top-4 flex h-10 w-10 items-center justify-center rounded-full bg-white/15 text-white transition hover:bg-white/25"
            >
              <X className="h-5 w-5" />
            </button>
            <img
              src={src}
              alt={alt || '题图'}
              onClick={(e) => e.stopPropagation()}
              className="max-h-[90vh] max-w-[92vw] rounded-lg object-contain shadow-2xl"
            />
          </div>,
          document.body
        )}
    </>
  );
};

function renderTableCellInline(cell: string): React.ReactNode {
  const tokenRe = /(`[^`\n]+`|\*\*[^*\n]+?\*\*)/g;
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  let m: RegExpExecArray | null;
  let idx = 0;
  while ((m = tokenRe.exec(cell)) !== null) {
    if (m.index > cursor) {
      parts.push(cell.slice(cursor, m.index));
    }
    const token = m[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(
        <code
          key={`tc-${idx++}`}
          className="mx-0.5 rounded bg-slate-100 px-1 py-0 font-mono text-[0.9em] font-semibold text-indigo-700 dark:bg-slate-800 dark:text-sky-300"
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(
        <strong key={`tb-${idx++}`} className="font-semibold text-slate-900 dark:text-slate-100">
          {token.slice(2, -2)}
        </strong>
      );
    }
    cursor = tokenRe.lastIndex;
  }
  if (cursor < cell.length) {
    parts.push(cell.slice(cursor));
  }
  return parts.length > 0 ? parts : cell;
}

export const RichTableView: React.FC<{
  table: RichTableData;
  compact?: boolean;
  className?: string;
}> = ({ table, compact = false, className = '' }) => {
  const colCount = table.headers.length;
  const wideTable = colCount >= 6;
  const alignClass = (idx: number) => {
    const align = table.alignments?.[idx];
    if (align === 'center') return 'text-center';
    if (align === 'right') return 'text-right';
    return 'text-left';
  };
  const cellPad = compact ? 'px-2.5 py-1.5' : 'px-3 py-2';

  return (
    <div
      data-no-swipe="1"
      onClick={(e) => e.stopPropagation()}
      className={`ksb-table-box my-2.5 w-full max-w-full min-w-0 overflow-x-auto touch-pan-x overscroll-x-contain rounded-xl border border-slate-200/90 bg-white shadow-xs dark:border-slate-700/80 dark:bg-slate-900/70 ${className}`}
    >
      <table
        className={`w-full border-collapse tabular-nums ${
          compact ? 'text-[11.5px] leading-snug' : 'text-[12.5px] leading-relaxed'
        }`}
      >
        <thead className="border-b border-slate-200 bg-slate-100/90 dark:border-slate-700 dark:bg-slate-800/90">
          <tr>
            {table.headers.map((header, idx) => (
              <th
                key={idx}
                className={`${cellPad} ${alignClass(idx)} font-semibold text-slate-700 dark:text-slate-200 ${
                  wideTable || header.length <= 8 ? 'whitespace-nowrap' : ''
                } border-r border-slate-200/70 last:border-r-0 dark:border-slate-700/60`}
              >
                {renderTableCellInline(header)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, rIdx) => (
            <tr
              key={rIdx}
              className="border-b border-slate-100 transition-colors even:bg-slate-50/70 hover:bg-indigo-50/45 last:border-b-0 dark:border-slate-800/80 dark:even:bg-slate-800/35 dark:hover:bg-slate-700/35"
            >
              {table.headers.map((_, cIdx) => {
                const cell = row[cIdx] ?? '';
                return (
                  <td
                    key={cIdx}
                    className={`${cellPad} ${alignClass(cIdx)} text-slate-700 dark:text-slate-200 ${
                      wideTable ? 'whitespace-nowrap' : 'break-words'
                    } border-r border-slate-100/80 last:border-r-0 dark:border-slate-800/60`}
                  >
                    {renderTableCellInline(cell)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

export const RichCodeText: React.FC<RichCodeTextProps> = ({
  text,
  className = '',
  inline = false,
  filledBlanks,
}) => {
  const segments = useMemo(() => parseRichSegments(text || ''), [text]);

  if (!text) return null;

  if (segments.length === 0) {
    return <span className={className}>{text}</span>;
  }

  const Wrapper = inline ? 'span' : 'div';
  const blankCounter: BlankCounter = { index: 0 };

  return (
    <Wrapper className={`whitespace-pre-wrap break-words [overflow-wrap:anywhere] ${className}`}>
      {segments.map((seg, i) => {
        if (seg.type === 'code') {
          return (
            <CodeBlockView
              key={i}
              code={seg.content}
              lang={seg.lang}
              filledBlanks={filledBlanks}
              blankCounterRef={blankCounter}
            />
          );
        }
        if (seg.type === 'image') {
          return (
            <ImageBlockView
              key={i}
              src={seg.content}
              alt={seg.alt || '题图'}
              inline={inline}
            />
          );
        }
        if (seg.type === 'table' && seg.table) {
          if (inline) {
            return <React.Fragment key={i}>{seg.content}</React.Fragment>;
          }
          return <RichTableView key={i} table={seg.table} />;
        }
        if (seg.type === 'inline') {
          return (
            <code
              key={i}
              className="mx-0.5 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[0.9em] font-semibold text-indigo-700 dark:bg-slate-800 dark:text-sky-300 [overflow-wrap:anywhere]"
            >
              {seg.content}
            </code>
          );
        }
        return <React.Fragment key={i}>{seg.content}</React.Fragment>;
      })}
    </Wrapper>
  );
};
