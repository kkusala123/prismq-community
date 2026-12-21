import React, { useMemo } from 'react';
import { parseMarkdownTableBlock, type RichTableData } from '../../shared/codeFormatter.js';
import { RichCodeText, RichTableView } from './RichCodeText';

interface AiMarkdownContentProps {
  content: string;
  compact?: boolean;
  className?: string;
}

type BlockNode =
  | { type: 'code'; rawFence: string }
  | { type: 'table'; table: RichTableData }
  | { type: 'heading'; level: number; text: string }
  | { type: 'ul'; items: string[] }
  | { type: 'ol'; items: Array<{ marker: string; text: string }> }
  | { type: 'quote'; lines: string[] }
  | { type: 'paragraph'; text: string };

function normalizeRawMarkdown(raw: string): string {
  let text = String(raw || '').replace(/\r\n?/g, '\n');
  if (text.includes('\\n')) {
    const escapedCount = (text.match(/\\n/g) || []).length;
    const realCount = (text.match(/\n/g) || []).length;
    if (escapedCount >= 2 && realCount <= 1) {
      text = text.replace(/\\n/g, '\n');
    }
  }
  return text.replace(/\n{3,}/g, '\n\n').trim();
}

function parseBlocks(raw: string): BlockNode[] {
  const normalized = normalizeRawMarkdown(raw);
  if (!normalized) return [];

  const blocks: BlockNode[] = [];
  // 先拆分围栏代码块 ```lang ... ```
  const fenceRe = /```[^\n]*\n[\s\S]*?```/g;
  let lastIdx = 0;
  let match: RegExpExecArray | null;

  const pushTextChunk = (chunk: string) => {
    const lines = chunk.split('\n');
    let i = 0;

    while (i < lines.length) {
      const line = lines[i].trim();
      if (!line) {
        i += 1;
        continue;
      }

      // 标题行：### 标题 或 【标题】
      const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
      if (headingMatch) {
        blocks.push({
          type: 'heading',
          level: headingMatch[1].length,
          text: headingMatch[2].trim(),
        });
        i += 1;
        continue;
      }

      const bracketHeading = line.match(/^【([^】]{2,36})】$/);
      if (bracketHeading) {
        blocks.push({
          type: 'heading',
          level: 3,
          text: bracketHeading[1].trim(),
        });
        i += 1;
        continue;
      }

      // 引用块 >
      if (/^>\s?/.test(line)) {
        const quoteLines: string[] = [];
        while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
          quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
          i += 1;
        }
        blocks.push({ type: 'quote', lines: quoteLines });
        continue;
      }

      // 无序列表 (- / * / •)
      if (/^(?:[-*•])\s+/.test(line)) {
        const items: string[] = [];
        while (i < lines.length) {
          const cur = lines[i].trim();
          if (/^(?:[-*•])\s+/.test(cur)) {
            items.push(cur.replace(/^(?:[-*•])\s+/, ''));
            i += 1;
          } else if (
            cur &&
            !/^(?:#{1,4}\s+|>\s?|\d+[.)、]\s+|【[^】]{2,36}】$)/.test(cur) &&
            /^\s{2,}/.test(lines[i])
          ) {
            items[items.length - 1] += ` ${cur}`;
            i += 1;
          } else {
            break;
          }
        }
        blocks.push({ type: 'ul', items });
        continue;
      }

      // 有序列表 (1. / 1、 / 1))
      const olStart = line.match(/^(\d+[.)、]|[A-D][.)])\s+(.+)$/);
      if (olStart) {
        const items: Array<{ marker: string; text: string }> = [];
        while (i < lines.length) {
          const cur = lines[i].trim();
          const m = cur.match(/^(\d+[.)、]|[A-D][.)])\s+(.+)$/);
          if (m) {
            items.push({ marker: m[1].replace(/[.)、]$/, '.'), text: m[2] });
            i += 1;
          } else if (
            cur &&
            !/^(?:#{1,4}\s+|>\s?|(?:[-*•])\s+|【[^】]{2,36}】$)/.test(cur) &&
            /^\s{2,}/.test(lines[i])
          ) {
            items[items.length - 1].text += ` ${cur}`;
            i += 1;
          } else {
            break;
          }
        }
        blocks.push({ type: 'ol', items });
        continue;
      }

      // Markdown 管道表格
      const mdTable = parseMarkdownTableBlock(lines, i);
      if (mdTable) {
        blocks.push({ type: 'table', table: mdTable.table });
        i = mdTable.endIdx;
        continue;
      }

      // 普通段落（合并相邻非结构化文本行）
      const paraLines: string[] = [];
      while (i < lines.length) {
        const cur = lines[i].trim();
        if (
          !cur ||
          /^(?:#{1,4}\s+|>\s?|(?:[-*•])\s+|(?:\d+[.)、]|[A-D][.)])\s+|【[^】]{2,36}】$)/.test(cur) ||
          parseMarkdownTableBlock(lines, i) !== null
        ) {
          break;
        }
        paraLines.push(cur);
        i += 1;
      }
      if (paraLines.length > 0) {
        blocks.push({ type: 'paragraph', text: paraLines.join('\n') });
      }
    }
  };

  while ((match = fenceRe.exec(normalized)) !== null) {
    if (match.index > lastIdx) {
      pushTextChunk(normalized.slice(lastIdx, match.index));
    }
    blocks.push({ type: 'code', rawFence: match[0] });
    lastIdx = fenceRe.lastIndex;
  }

  if (lastIdx < normalized.length) {
    pushTextChunk(normalized.slice(lastIdx));
  }

  return blocks;
}

function renderInlineFormatting(text: string): React.ReactNode {
  // 按优先级拆分：行内代码 `...`、粗体 **...**、斜体 *...*
  const tokenRe = /(`[^`\n]+`|\*\*[^*\n]+?\*\*|\*[^\s*\n][^*\n]*?\*)/g;
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  let m: RegExpExecArray | null;
  let idx = 0;

  while ((m = tokenRe.exec(text)) !== null) {
    if (m.index > cursor) {
      parts.push(text.slice(cursor, m.index));
    }
    const token = m[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(
        <code
          key={`c-${idx++}`}
          className="mx-0.5 rounded bg-white/90 px-1.5 py-0.5 font-mono text-[0.88em] font-semibold text-indigo-700 ring-1 ring-indigo-200/70 dark:bg-slate-800 dark:text-indigo-300 dark:ring-indigo-500/30 [overflow-wrap:anywhere]"
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(
        <strong key={`b-${idx++}`} className="font-semibold text-slate-900 dark:text-slate-100">
          {token.slice(2, -2)}
        </strong>
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      parts.push(
        <em key={`i-${idx++}`} className="italic text-slate-700 dark:text-slate-300">
          {token.slice(1, -1)}
        </em>
      );
    }
    cursor = tokenRe.lastIndex;
  }

  if (cursor < text.length) {
    parts.push(text.slice(cursor));
  }
  return parts.length > 0 ? parts : text;
}

export const AiMarkdownContent: React.FC<AiMarkdownContentProps> = ({
  content,
  compact = false,
  className = '',
}) => {
  const blocks = useMemo(() => parseBlocks(content), [content]);

  if (blocks.length === 0) return null;

  return (
    <div
      className={`${compact ? 'space-y-2 text-xs' : 'space-y-2.5 text-[13.5px]'} leading-relaxed text-slate-800 dark:text-slate-200 [overflow-wrap:anywhere] ${className}`}
    >
      {blocks.map((block, idx) => {
        if (block.type === 'code') {
          return <RichCodeText key={idx} text={block.rawFence} />;
        }

        if (block.type === 'table') {
          return <RichTableView key={idx} table={block.table} compact={compact} />;
        }

        if (block.type === 'heading') {
          return (
            <div
              key={idx}
              className={`flex items-center gap-1.5 font-bold text-indigo-900 dark:text-indigo-200 ${
                idx > 0 ? 'pt-1' : ''
              } ${compact ? 'text-xs' : 'text-[13px]'}`}
            >
              <span className="h-3.5 w-1 shrink-0 rounded-full bg-indigo-500 dark:bg-indigo-400" />
              <span>{renderInlineFormatting(block.text)}</span>
            </div>
          );
        }

        if (block.type === 'quote') {
          return (
            <blockquote
              key={idx}
              className="rounded-r-lg border-l-2 border-indigo-400 bg-white/75 px-3 py-2 text-slate-700 dark:border-indigo-400/70 dark:bg-slate-900/50 dark:text-slate-300"
            >
              {block.lines.map((ln, lIdx) => (
                <div key={lIdx}>{renderInlineFormatting(ln)}</div>
              ))}
            </blockquote>
          );
        }

        if (block.type === 'ul') {
          return (
            <ul key={idx} className="space-y-1.5 pl-1">
              {block.items.map((item, itemIdx) => (
                <li key={itemIdx} className="flex items-start gap-2">
                  <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-indigo-500 dark:bg-indigo-400" />
                  <span className="min-w-0 flex-1">{renderInlineFormatting(item)}</span>
                </li>
              ))}
            </ul>
          );
        }

        if (block.type === 'ol') {
          return (
            <ol key={idx} className="space-y-1.5 pl-0.5">
              {block.items.map((item, itemIdx) => (
                <li key={itemIdx} className="flex items-start gap-2">
                  <span className="mt-0.5 shrink-0 font-mono text-[0.9em] font-bold text-indigo-700 dark:text-indigo-300 tabular-nums">
                    {item.marker}
                  </span>
                  <span className="min-w-0 flex-1">{renderInlineFormatting(item.text)}</span>
                </li>
              ))}
            </ol>
          );
        }

        return (
          <p key={idx} className="whitespace-pre-wrap break-words">
            {renderInlineFormatting(block.text)}
          </p>
        );
      })}
    </div>
  );
};
