import { Router } from 'express';
import type { DbClient } from '../db/client.js';
import { createAuthMiddlewares } from '../middleware/auth.js';
import { createRateLimiter } from '../middleware/security.js';
import {
  resolveQuestionSubtype,
  QUESTION_SUBTYPE_LABELS,
} from '../../shared/questionSubtypes.js';
import type {
  OjLanguage,
  OjProblemConfig,
  OjProblemSummary,
  OjSubmissionItem,
  OjTestPair,
  OjVerdict,
  QuestionType,
} from '../../shared/types.js';
import {
  extractStarterTemplate,
  getOjEngineStatus,
  judgeProgrammingSubmission,
  parseHustojFpsXml,
  runCodeInSandbox,
} from '../services/ojJudge.js';

const DEMO_BANK_TITLE = 'Pintia · Python 数据采集与处理 OJ 精选实训';

const DEMO_PROBLEMS: Array<{
  type: QuestionType;
  stem: string;
  answer: string;
  explanation: string;
  difficulty: number;
  tags: string[];
  config?: Omit<OjProblemConfig, 'questionId'>;
}> = [
  {
    type: 'short',
    stem: `程序设计题 1：lxml XPath / 正则复杂表格结构抽取与价格清洗（HUSTOJ 函数题模式）
给定一段包含商品信息的 HTML 字符串，其中 <table id='products'> 的每个 <tr> 行包含 3 个 <td>：
第 1 列为商品编号（如 'SKU-1024'），第 2 列为商品名称（含多余换行与空格），第 3 列为价格字符串（如 '￥ 299.50 元'）。请编写函数 parse_product_table(html: str) -> list[dict]，抽取行数据并用正则清洗出纯净名称与浮点型价格。
(1) 空 HTML 输入应安全返回空列表 []；
(2) 跳过列数不足 3 个 <td> 的表头/异常行；
(3) 将名称中的连续空白合并为单个空格并去除首尾空白。`,
    answer: `\`\`\`python
import re


def parse_product_table(html: str) -> list[dict]:
    if not html or not html.strip():
        return []

    rows = re.findall(r"<tr[^>]*>([\\s\\S]*?)</tr>", html, flags=re.IGNORECASE)
    products = []
    for row in rows:
        cells = re.findall(r"<td[^>]*>([\\s\\S]*?)</td>", row, flags=re.IGNORECASE)
        if len(cells) < 3:
            continue
        sku = re.sub(r"<[^>]+>", "", cells[0]).strip()
        raw_name = re.sub(r"<[^>]+>", "", cells[1])
        clean_name = re.sub(r"\\s+", " ", raw_name).strip()
        raw_price = re.sub(r"<[^>]+>", "", cells[2]).strip()
        price_match = re.search(r"\\d+(?:\\.\\d+)?", raw_price)
        price = float(price_match.group()) if price_match else 0.0
        if sku and clean_name:
            products.append({"sku": sku, "name": clean_name, "price": price})
    return products
\`\`\``,
    explanation: '采用 HUSTOJ Prepend/Template/Append 函数题驱动：由系统 append 代码读取 .in 测试数据并调用 parse_product_table，再经 compare_zoj 比对标准 JSON 输出。',
    difficulty: 3,
    tags: ['程序设计题', 'HUSTOJ函数题', '正则清洗'],
    config: {
      timeLimitMs: 2000,
      memoryLimitMb: 128,
      judgeMode: 'oi',
      sampleInput: "<table id='products'><tr><td>SKU-1024</td><td>Python\n爬虫</td><td>￥ 299.50 元</td></tr></table>",
      sampleOutput: '[{"sku": "SKU-1024", "name": "Python 爬虫", "price": 299.5}]',
      prependCode: {
        python3: 'import json, re, sys',
      },
      templateCode: {
        python3:
          'def parse_product_table(html: str) -> list[dict]:\n    # 请在此处编写你的实现代码\n    pass',
      },
      appendCode: {
        python3:
          'if __name__ == "__main__":\n    raw_html = sys.stdin.read()\n    print(json.dumps(parse_product_table(raw_html), ensure_ascii=False))',
      },
      testCases: [
        { name: '1.in (空输入边界)', input: '', output: '[]' },
        {
          name: '2.in (标准表格+多空白+跳过表头)',
          input: "<table id='products'><tr><th>SKU</th><th>Name</th></tr><tr><td>SKU-1024</td><td>Python\n  爬虫\t实战</td><td>￥ 299.50 元</td></tr><tr><td>ONLY1</td></tr></table>",
          output: '[{"sku": "SKU-1024", "name": "Python 爬虫 实战", "price": 299.5}]',
        },
        {
          name: '3.in (整数价格与多行商品)',
          input: "<table id='products'><tr><td>A-1</td><td>书籍A</td><td>88元</td></tr><tr><td>A-2</td><td>书籍 B</td><td>12.50</td></tr></table>",
          output: '[{"sku": "A-1", "name": "书籍A", "price": 88.0}, {"sku": "A-2", "name": "书籍 B", "price": 12.5}]',
        },
      ],
    },
  },
  {
    type: 'short',
    stem: `程序设计题 2：主副双接口数据关联聚合与 SHA-256 内容指纹去重（HUSTOJ 函数题）
在多接口抓取场景中，已通过接口分别获取了文章列表 posts（含 id、title、body）和评论列表 comments（含 id、postId、body）。请编写函数 merge_posts_and_comments(posts: list[dict], comments: list[dict]) -> list[dict]：
(1) 在 O(N+M) 时间复杂度内将评论按 postId 聚合到对应文章下，计算评论总数 comment_count 并保留前 2 条评论摘要 sample_comments；
(2) 对文章清洗后的 title + ":" + body 计算 SHA-256 哈希值作为 content_hash；
(3) 基于 id 对文章去重后返回清洗结果列表。`,
    answer: `\`\`\`python
import hashlib
import re


def merge_posts_and_comments(posts: list[dict], comments: list[dict]) -> list[dict]:
    comment_index: dict[int, list[str]] = {}
    for c in comments:
        pid = c.get("postId")
        c_body = re.sub(r"\\s+", " ", (c.get("body") or "")).strip()
        if isinstance(pid, int) and c_body:
            comment_index.setdefault(pid, []).append(c_body)

    merged = []
    seen_ids = set()
    for post in posts:
        pid = post.get("id")
        if not isinstance(pid, int) or pid in seen_ids:
            continue
        seen_ids.add(pid)
        title = re.sub(r"\\s+", " ", (post.get("title") or "")).strip()
        body = re.sub(r"\\s+", " ", (post.get("body") or "")).strip()
        digest = hashlib.sha256(f"{title}:{body}".encode("utf-8")).hexdigest()
        related = comment_index.get(pid, [])
        merged.append({
            "article_id": pid,
            "title": title,
            "body": body,
            "comment_count": len(related),
            "sample_comments": related[:2],
            "content_hash": digest,
        })
    return merged
\`\`\``,
    explanation: '借助哈希字典实现 O(N+M) 聚合避免双重嵌套循环，配合集合去重与 hashlib.sha256 生成 64 位摘要。',
    difficulty: 3,
    tags: ['程序设计题', 'HUSTOJ函数题', 'SHA-256'],
  },
  {
    type: 'short',
    stem: `程序设计题 3：SQLite 建表、参数化批量插入与主键冲突防重更新
编写函数 save_articles_sqlite(records: list[dict], db_path: str = 'articles.db') -> int：
(1) 连接 SQLite 数据库，若不存在 articles 表则自动创建（包含主键 article_id INTEGER PRIMARY KEY、title TEXT NOT NULL、author TEXT、tags_json TEXT）；
(2) 使用参数化 SQL（? 占位符）与 ON CONFLICT(article_id) DO UPDATE SET 实现存在则更新、不存在则插入；
(3) 使用 executemany 批量写入，显式调用 conn.commit() 提交事务并在 finally 中关闭连接。`,
    answer: `\`\`\`python
import json
from pathlib import Path
import sqlite3


def save_articles_sqlite(records: list[dict], db_path: str = "articles.db") -> int:
    if not records:
        return 0
    Path(db_path).parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(db_path)
    try:
        cursor = conn.cursor()
        cursor.execute(
            """
            CREATE TABLE IF NOT EXISTS articles (
                article_id INTEGER PRIMARY KEY,
                title TEXT NOT NULL,
                author TEXT,
                tags_json TEXT
            )
            """
        )
        sql = """
        INSERT INTO articles (article_id, title, author, tags_json)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(article_id) DO UPDATE SET
            title = excluded.title,
            author = excluded.author,
            tags_json = excluded.tags_json
        """
        rows = [
            (
                rec["article_id"],
                rec["title"],
                rec.get("author", ""),
                json.dumps(rec.get("tags", []), ensure_ascii=False),
            )
            for rec in records
        ]
        cursor.executemany(sql, rows)
        conn.commit()
        return len(rows)
    finally:
        conn.close()
\`\`\``,
    explanation: '重点考察参数化防 SQL 注入、ON CONFLICT 幂等更新、conn.commit() 事务提交与 finally 关闭连接。',
    difficulty: 3,
    tags: ['程序设计题', 'SQLite', '幂等写入'],
  },
  {
    type: 'short',
    stem: `程序设计题 4：浏览器 Cookie 字符串安全解析与持久化保存
编写函数 save_cookie_header_to_file(cookie_header: str, domain: str, filepath: str) -> None：
(1) 将从 Chrome DevTools 复制的 'sid=abc==123; theme=dark' 原始 Cookie 字符串解析为列表；
(2) 必须使用 split("=", 1) 拆分键与值，避免 Base64 或令牌末尾的 '=' 被错误拆分；
(3) 补全 domain 与 path="/" 属性，使用 ensure_ascii=False 写入 UTF-8 编码的 JSON 文件。`,
    answer: `\`\`\`python
import json
from pathlib import Path


def save_cookie_header_to_file(cookie_header: str, domain: str, filepath: str) -> None:
    records = []
    for part in cookie_header.split(";"):
        part = part.strip()
        if "=" in part:
            name, value = part.split("=", 1)
            records.append({
                "name": name.strip(),
                "value": value.strip(),
                "domain": domain,
                "path": "/",
            })
    path = Path(filepath)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(records, ensure_ascii=False, indent=2), encoding="utf-8")
\`\`\``,
    explanation: 'split("=", 1) 保证值内自带的 "=" 不丢失，配合 Path().mkdir(parents=True, exist_ok=True) 安全落盘。',
    difficulty: 2,
    tags: ['程序设计题', 'Cookie', 'JSON'],
  },
  {
    type: 'short',
    stem: `程序设计题 5：标准输入输出算法题 · 爬虫日志状态码统计（HUSTOJ ACM/OI \`.in/.out\` 模式）
从标准输入读取若干行 HTTP 请求状态码记录，第一行为整数 N（记录条数），随后 N 行每行一个整数状态码（如 200、404、500）。
请编写完整程序统计成功（2xx）、重定向/客户端错误（3xx/4xx）及服务端错误（5xx）的数量，并按顺序以空格分隔输出一行三个整数。
【样例输入】
5
200
201
404
502
200
【样例输出】
3 1 1`,
    answer: `\`\`\`python
import sys

def solve():
    tokens = sys.stdin.read().split()
    if not tokens:
        return
    n = int(tokens[0])
    ok = warn = err = 0
    for code_str in tokens[1:1 + n]:
        c = int(code_str)
        if 200 <= c < 300:
            ok += 1
        elif 300 <= c < 500:
            warn += 1
        elif c >= 500:
            err += 1
    print(f"{ok} {warn} {err}")

if __name__ == "__main__":
    solve()
\`\`\``,
    explanation: '标准 HUSTOJ stdio 模式题目：多组 .in/.out 测试数据重定向标准输入，经 compare_zoj 流式比对判定 OJ_AC / OJ_PE / OJ_WA。',
    difficulty: 2,
    tags: ['程序设计题', 'HUSTOJ标准IO', '统计'],
    config: {
      timeLimitMs: 1500,
      memoryLimitMb: 64,
      judgeMode: 'oi',
      sampleInput: '5\n200\n201\n404\n502\n200',
      sampleOutput: '3 1 1',
      prependCode: {},
      templateCode: {},
      appendCode: {},
      testCases: [
        { name: '1.in (样例)', input: '5\n200\n201\n404\n502\n200', output: '3 1 1' },
        { name: '2.in (全成功)', input: '3\n200\n204\n206', output: '3 0 0' },
        { name: '3.in (限流与网关超时)', input: '4\n429\n302\n503\n504', output: '0 2 2' },
      ],
    },
  },
];

function extractTitleLine(stem: string): string {
  const firstLine =
    (stem || '')
      .replace(/```[\s\S]*?```/g, '')
      .split('\n')
      .map((l) => l.trim())
      .find(Boolean) || '编程题';
  return firstLine.replace(/^[（(]?\d+[)）.、\s]*/, '').slice(0, 80);
}

function mapProblemConfigRow(row: Record<string, unknown>, includeFullDriver: boolean): OjProblemConfig {
  const rawTestCases = Array.isArray(row.test_cases) ? (row.test_cases as OjTestPair[]) : [];
  return {
    questionId: String(row.question_id),
    timeLimitMs: Number(row.time_limit_ms ?? 2000),
    memoryLimitMb: Number(row.memory_limit_mb ?? 128),
    judgeMode: row.judge_mode === 'acm' ? 'acm' : 'oi',
    sampleInput: String(row.sample_input || ''),
    sampleOutput: String(row.sample_output || ''),
    prependCode: includeFullDriver
      ? ((row.prepend_code as Partial<Record<OjLanguage, string>>) || {})
      : {},
    templateCode: (row.template_code as Partial<Record<OjLanguage, string>>) || {},
    appendCode: includeFullDriver
      ? ((row.append_code as Partial<Record<OjLanguage, string>>) || {})
      : {},
    testCases: includeFullDriver
      ? rawTestCases
      : rawTestCases.map((tc, i) => ({
          name: tc.name || `${i + 1}.in`,
          input: '',
          output: '',
          score: tc.score,
        })),
  };
}

async function loadProblemConfig(db: DbClient, questionId: string): Promise<OjProblemConfig | null> {
  const { rows } = await db.query<Record<string, unknown>>(
    'SELECT * FROM oj_problem_configs WHERE question_id = $1',
    [questionId]
  );
  if (rows.length === 0) return null;
  return mapProblemConfigRow(rows[0], true);
}

function parseOjLanguage(raw: unknown): OjLanguage {
  if (
    raw === 'cpp' ||
    raw === 'c' ||
    raw === 'javascript' ||
    raw === 'typescript' ||
    raw === 'java'
  ) {
    return raw;
  }
  return 'python3';
}

export function createOjRouter(db: DbClient): Router {
  const router = Router();
  const { requireAuth, optionalAuth } = createAuthMiddlewares(db);
  const runLimiter = createRateLimiter({
    windowMs: 60 * 1000,
    max: 40,
    keyPrefix: 'oj:run',
    message: '代码自测过于频繁，请稍后再试',
  });

  // 查看 kaoshibao-oj 独立判题沙箱与各语言编译器健康状态
  router.get('/engine-status', requireAuth, async (_req, res) => {
    try {
      const status = await getOjEngineStatus();
      res.json(status);
    } catch (err) {
      console.error('[oj engine-status]', err);
      res.status(500).json({ error: '检测 OJ 判题沙箱状态失败' });
    }
  });

  // 一键创建或获取内置 Pintia + HUSTOJ Python 实训题库
  router.post('/seed-demo', requireAuth, async (req, res) => {
    try {
      const { rows: existing } = await db.query<{ id: string }>(
        `SELECT id FROM question_banks
         WHERE owner_id = $1 AND title = $2
         LIMIT 1`,
        [req.user!.userId, DEMO_BANK_TITLE]
      );
      if (existing.length > 0) {
        res.json({ bankId: existing[0].id, created: false });
        return;
      }

      const bankId = await db.withTransaction(async (tx) => {
        const { rows: bankRows } = await tx.query<{ id: string }>(
          `INSERT INTO question_banks (owner_id, title, description, category, visibility)
           VALUES ($1, $2, $3, $4, 'private')
           RETURNING id`,
          [
            req.user!.userId,
            DEMO_BANK_TITLE,
            '对标 HUSTOJ + Pintia 实训题集：含 .in/.out 测试数据、Prepend/Template/Append 函数题驱动与沙箱判题',
            'Python 数据采集 OJ',
          ]
        );
        const bid = bankRows[0].id;
        const { rows: chapRows } = await tx.query<{ id: string }>(
          `INSERT INTO chapters (bank_id, title, sort_order) VALUES ($1, $2, 1) RETURNING id`,
          [bid, 'Python 核心编程实训']
        );
        const cid = chapRows[0].id;

        for (let i = 0; i < DEMO_PROBLEMS.length; i += 1) {
          const item = DEMO_PROBLEMS[i];
          const { rows: qRows } = await tx.query<{ id: string }>(
            `INSERT INTO questions (
               bank_id, chapter_id, type, stem, options, answer, explanation, difficulty, tags, sort_order
             ) VALUES ($1, $2, $3, $4, '[]'::jsonb, $5, $6, $7, $8::jsonb, $9)
             RETURNING id`,
            [
              bid,
              cid,
              item.type,
              item.stem,
              item.answer,
              item.explanation,
              item.difficulty,
              JSON.stringify(item.tags),
              i + 1,
            ]
          );
          const qid = qRows[0].id;
          if (item.config) {
            await tx.query(
              `INSERT INTO oj_problem_configs (
                 question_id, time_limit_ms, memory_limit_mb, judge_mode,
                 sample_input, sample_output, prepend_code, template_code, append_code, test_cases
               ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9::jsonb, $10::jsonb)`,
              [
                qid,
                item.config.timeLimitMs,
                item.config.memoryLimitMb,
                item.config.judgeMode,
                item.config.sampleInput,
                item.config.sampleOutput,
                JSON.stringify(item.config.prependCode || {}),
                JSON.stringify(item.config.templateCode || {}),
                JSON.stringify(item.config.appendCode || {}),
                JSON.stringify(item.config.testCases || []),
              ]
            );
          }
        }
        return bid;
      });

      res.status(201).json({ bankId, created: true });
    } catch (err) {
      console.error('[oj seed-demo]', err);
      res.status(500).json({ error: '初始化 OJ 实训题集失败' });
    }
  });

  // 导入 HUSTOJ FPS (.xml) 标准题目包
  router.post('/import-fps', requireAuth, async (req, res) => {
    try {
      const xmlText = String(req.body?.xmlText ?? '');
      const targetBankId = String(req.body?.bankId ?? '').trim();
      const newBankTitle = String(req.body?.newBankTitle ?? '').trim() || 'HUSTOJ FPS 导入题库';

      if (!xmlText.trim()) {
        res.status(400).json({ error: '请先提供 FPS XML 内容' });
        return;
      }

      const parsedItems = parseHustojFpsXml(xmlText);
      if (parsedItems.length === 0) {
        res.status(400).json({ error: '未解析到有效的 <item> 题目节点，请确认 XML 符合 HUSTOJ FPS 规范' });
        return;
      }

      const result = await db.withTransaction(async (tx) => {
        let bid = targetBankId;
        if (bid) {
          const { rows: bRows } = await tx.query<{ owner_id: string }>(
            'SELECT owner_id FROM question_banks WHERE id = $1',
            [bid]
          );
          if (bRows.length === 0) throw new Error('目标题库不存在');
          if (bRows[0].owner_id !== req.user!.userId && req.user!.role !== 'admin') {
            throw new Error('无权向该题库导入 FPS 题目');
          }
        } else {
          const { rows: createdBank } = await tx.query<{ id: string }>(
            `INSERT INTO question_banks (owner_id, title, description, category, visibility)
             VALUES ($1, $2, $3, $4, 'private') RETURNING id`,
            [
              req.user!.userId,
              newBankTitle,
              '通过 HUSTOJ Free Problem Set (FPS) XML 导入的在线编程评测题集',
              'HUSTOJ FPS 题库',
            ]
          );
          bid = createdBank[0].id;
        }

        const { rows: chapRows } = await tx.query<{ id: string }>(
          `INSERT INTO chapters (bank_id, title, sort_order) VALUES ($1, $2, 1) RETURNING id`,
          [bid, 'HUSTOJ FPS 导入题目']
        );
        const cid = chapRows[0].id;

        for (let i = 0; i < parsedItems.length; i += 1) {
          const item = parsedItems[i];
          const { rows: qRows } = await tx.query<{ id: string }>(
            `INSERT INTO questions (
               bank_id, chapter_id, type, stem, options, answer, explanation, difficulty, tags, sort_order
             ) VALUES ($1, $2, 'short', $3, '[]'::jsonb, $4, $5, 3, $6::jsonb, $7)
             RETURNING id`,
            [
              bid,
              cid,
              item.stem,
              item.answer,
              item.explanation,
              JSON.stringify(['程序设计题', 'HUSTOJ', 'FPS导入']),
              i + 1,
            ]
          );
          const qid = qRows[0].id;
          await tx.query(
            `INSERT INTO oj_problem_configs (
               question_id, time_limit_ms, memory_limit_mb, judge_mode,
               sample_input, sample_output, prepend_code, template_code, append_code, test_cases
             ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9::jsonb, $10::jsonb)`,
            [
              qid,
              item.config.timeLimitMs,
              item.config.memoryLimitMb,
              item.config.judgeMode,
              item.config.sampleInput,
              item.config.sampleOutput,
              JSON.stringify(item.config.prependCode || {}),
              JSON.stringify(item.config.templateCode || {}),
              JSON.stringify(item.config.appendCode || {}),
              JSON.stringify(item.config.testCases || []),
            ]
          );
        }

        return { bankId: bid, importedCount: parsedItems.length };
      });

      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'HUSTOJ FPS 导入失败' });
    }
  });

  // 列出当前用户有权限练习的编程 / 程序填空题目集合
  router.get('/problems', requireAuth, async (req, res) => {
    try {
      const bankFilter = String(req.query.bankId ?? '').trim();
      const subtypeFilter = String(req.query.subtype ?? '').trim();
      const searchQ = String(req.query.q ?? '').trim().toLowerCase();

      const { rows } = await db.query<{
        id: string;
        bank_id: string;
        bank_title: string;
        chapter_title: string | null;
        type: QuestionType;
        stem: string;
        answer: string;
        difficulty: number;
        tags: string[];
      }>(
        `SELECT q.id, q.bank_id, b.title AS bank_title, c.title AS chapter_title,
                q.type, q.stem, q.answer, q.difficulty, q.tags
         FROM questions q
         JOIN question_banks b ON b.id = q.bank_id
         LEFT JOIN chapters c ON c.id = q.chapter_id
         WHERE q.type IN ('short', 'fill')
           AND (
             b.owner_id = $1
             OR b.visibility = 'public'
             OR EXISTS (SELECT 1 FROM bank_shares bs WHERE bs.bank_id = b.id AND bs.user_id = $1 AND (b.visibility = 'public' OR bs.via <> 'subscribe'))
             OR $2 = 'admin'
           )
           ${bankFilter ? 'AND q.bank_id = $3' : ''}
         ORDER BY b.updated_at DESC, q.sort_order ASC
         LIMIT 600`,
        bankFilter ? [req.user!.userId, req.user!.role, bankFilter] : [req.user!.userId, req.user!.role]
      );

      const { rows: subRows } = await db.query<{
        question_id: string;
        verdict: OjVerdict;
        score: string | number;
        created_at: string;
      }>(
        `SELECT question_id, verdict, score, created_at
         FROM oj_submissions
         WHERE user_id = $1
         ORDER BY created_at DESC`,
        [req.user!.userId]
      );

      const statsByQ = new Map<
        string,
        { bestVerdict: OjVerdict | null; bestScore: number | null; count: number; lastAt: string | null }
      >();
      const rank: Record<OjVerdict, number> = {
        AC: 6,
        PC: 5,
        PE: 4,
        WA: 3,
        OLE: 2,
        MLE: 2,
        TLE: 2,
        RE: 2,
        CE: 1,
      };
      for (const sr of subRows) {
        const cur = statsByQ.get(sr.question_id) || {
          bestVerdict: null,
          bestScore: null,
          count: 0,
          lastAt: null,
        };
        cur.count += 1;
        if (!cur.lastAt) cur.lastAt = new Date(sr.created_at).toISOString();
        const sc = Number(sr.score ?? 0);
        if (cur.bestScore === null || sc > cur.bestScore) cur.bestScore = sc;
        if (!cur.bestVerdict || rank[sr.verdict] > rank[cur.bestVerdict]) {
          cur.bestVerdict = sr.verdict;
        }
        statsByQ.set(sr.question_id, cur);
      }

      const problems: OjProblemSummary[] = [];
      for (const r of rows) {
        const tags = Array.isArray(r.tags) ? r.tags : [];
        const st = resolveQuestionSubtype({
          type: r.type,
          stem: r.stem,
          answer: r.answer,
          tags,
          chapterTitle: r.chapter_title || '',
        });
        if (st !== 'program' && st !== 'code_fill') continue;
        if (subtypeFilter && st !== subtypeFilter) continue;
        if (searchQ && !r.stem.toLowerCase().includes(searchQ) && !r.bank_title.toLowerCase().includes(searchQ)) {
          continue;
        }
        const stat = statsByQ.get(r.id);
        problems.push({
          questionId: r.id,
          bankId: r.bank_id,
          bankTitle: r.bank_title,
          chapterTitle: r.chapter_title || '',
          subtype: st,
          subtypeLabel: QUESTION_SUBTYPE_LABELS[st],
          title: extractTitleLine(r.stem),
          stem: r.stem,
          difficulty: Number(r.difficulty ?? 2),
          tags,
          bestVerdict: stat?.bestVerdict ?? null,
          bestScore: stat?.bestScore ?? null,
          submissionCount: stat?.count ?? 0,
          lastSubmittedAt: stat?.lastAt ?? null,
        });
      }

      res.json({ problems });
    } catch (err) {
      console.error('[oj list problems]', err);
      res.status(500).json({ error: '加载 OJ 题目列表失败' });
    }
  });

  // 读取单个 OJ 题目详情、HUSTOJ 配置与初始代码模板
  router.get('/problems/:questionId', requireAuth, async (req, res) => {
    try {
      const { rows } = await db.query<{
        id: string;
        bank_id: string;
        bank_title: string;
        owner_id: string;
        chapter_title: string | null;
        type: QuestionType;
        stem: string;
        answer: string;
        explanation: string;
        difficulty: number;
        tags: string[];
      }>(
        `SELECT q.id, q.bank_id, b.title AS bank_title, b.owner_id, c.title AS chapter_title,
                q.type, q.stem, q.answer, q.explanation, q.difficulty, q.tags
         FROM questions q
         JOIN question_banks b ON b.id = q.bank_id
         LEFT JOIN chapters c ON c.id = q.chapter_id
         WHERE q.id = $1 AND (
           b.owner_id = $2
           OR b.visibility = 'public'
           OR EXISTS (SELECT 1 FROM bank_shares bs WHERE bs.bank_id = b.id AND bs.user_id = $2 AND (b.visibility = 'public' OR bs.via <> 'subscribe'))
           OR $3 = 'admin'
         )`,
        [req.params.questionId, req.user!.userId, req.user!.role]
      );
      if (rows.length === 0) {
        res.status(404).json({ error: '题目不存在或无权访问' });
        return;
      }
      const q = rows[0];
      const canEdit = q.owner_id === req.user!.userId || req.user!.role === 'admin';
      const tags = Array.isArray(q.tags) ? q.tags : [];
      const subtype = resolveQuestionSubtype({
        type: q.type,
        stem: q.stem,
        answer: q.answer,
        tags,
        chapterTitle: q.chapter_title || '',
      });

      const { rows: cfgRows } = await db.query<Record<string, unknown>>(
        'SELECT * FROM oj_problem_configs WHERE question_id = $1',
        [q.id]
      );
      const rawCfg = cfgRows[0] ? mapProblemConfigRow(cfgRows[0], true) : null;
      const publicCfg = cfgRows[0] ? mapProblemConfigRow(cfgRows[0], canEdit) : null;

      const { rows: subRows } = await db.query<Record<string, unknown>>(
        `SELECT id, user_id, question_id, bank_id, language, code, verdict, result_code, pass_rate,
                score, max_score, pass_count, total_count, time_ms, memory_kb, test_results, feedback, created_at
         FROM oj_submissions
         WHERE user_id = $1 AND question_id = $2
         ORDER BY created_at DESC
         LIMIT 15`,
        [req.user!.userId, q.id]
      );

      res.json({
        problem: {
          id: q.id,
          bankId: q.bank_id,
          bankTitle: q.bank_title,
          chapterTitle: q.chapter_title || '',
          canEdit,
          type: q.type,
          subtype,
          subtypeLabel: QUESTION_SUBTYPE_LABELS[subtype],
          title: extractTitleLine(q.stem),
          stem: q.stem,
          answer: q.answer,
          explanation: q.explanation,
          difficulty: Number(q.difficulty ?? 2),
          tags,
          config: publicCfg,
          hasPrependAppend: Boolean(
            rawCfg &&
              (Object.keys(rawCfg.prependCode).length > 0 ||
                Object.keys(rawCfg.appendCode).length > 0)
          ),
          testCaseCount: rawCfg?.testCases.length ?? 0,
          templates: {
            python3: extractStarterTemplate(q.stem, q.answer, 'python3', rawCfg),
            cpp: extractStarterTemplate(q.stem, q.answer, 'cpp', rawCfg),
            c: extractStarterTemplate(q.stem, q.answer, 'c', rawCfg),
            javascript: extractStarterTemplate(q.stem, q.answer, 'javascript', rawCfg),
            typescript: extractStarterTemplate(q.stem, q.answer, 'typescript', rawCfg),
            java: extractStarterTemplate(q.stem, q.answer, 'java', rawCfg),
          },
        },
        submissions: subRows.map((s) => ({
          id: String(s.id),
          userId: s.user_id ? String(s.user_id) : null,
          questionId: String(s.question_id),
          bankId: s.bank_id ? String(s.bank_id) : null,
          language: parseOjLanguage(s.language),
          code: String(s.code || ''),
          verdict: s.verdict as OjVerdict,
          resultCode: Number(s.result_code ?? 4),
          passRate: Number(s.pass_rate ?? 0),
          score: Number(s.score ?? 0),
          maxScore: Number(s.max_score ?? 10),
          passCount: Number(s.pass_count ?? 0),
          totalCount: Number(s.total_count ?? 0),
          timeMs: Number(s.time_ms ?? 0),
          memoryKb: Number(s.memory_kb ?? 0),
          testResults: Array.isArray(s.test_results) ? s.test_results : [],
          feedback: String(s.feedback || ''),
          createdAt: new Date(String(s.created_at)).toISOString(),
        })),
      });
    } catch (err) {
      console.error('[oj get problem]', err);
      res.status(500).json({ error: '读取 OJ 题目详情失败' });
    }
  });

  // 题库作者/管理员保存 HUSTOJ 题目配置（测试点 .in/.out、Prepend/Template/Append、OI/ACM 模式）
  router.put('/problems/:questionId/config', requireAuth, async (req, res) => {
    try {
      const { rows } = await db.query<{ owner_id: string }>(
        `SELECT b.owner_id
         FROM questions q
         JOIN question_banks b ON b.id = q.bank_id
         WHERE q.id = $1`,
        [req.params.questionId]
      );
      if (rows.length === 0) {
        res.status(404).json({ error: '题目不存在' });
        return;
      }
      if (rows[0].owner_id !== req.user!.userId && req.user!.role !== 'admin') {
        res.status(403).json({ error: '仅题库创建者或管理员可配置 OJ 判题参数与测试点' });
        return;
      }

      const timeLimitMs = Math.min(5000, Math.max(500, Number(req.body?.timeLimitMs ?? 2000) || 2000));
      const memoryLimitMb = Math.min(512, Math.max(32, Number(req.body?.memoryLimitMb ?? 128) || 128));
      const judgeMode = req.body?.judgeMode === 'acm' ? 'acm' : 'oi';
      const sampleInput = String(req.body?.sampleInput ?? '');
      const sampleOutput = String(req.body?.sampleOutput ?? '');
      const prependCode = req.body?.prependCode && typeof req.body.prependCode === 'object' ? req.body.prependCode : {};
      const templateCode = req.body?.templateCode && typeof req.body.templateCode === 'object' ? req.body.templateCode : {};
      const appendCode = req.body?.appendCode && typeof req.body.appendCode === 'object' ? req.body.appendCode : {};
      const rawCases = Array.isArray(req.body?.testCases) ? req.body.testCases : [];
      const testCases: OjTestPair[] = rawCases
        .slice(0, 50)
        .map((c: Record<string, unknown>, i: number) => ({
          name: String(c?.name ?? `${i + 1}.in`).slice(0, 60),
          input: String(c?.input ?? ''),
          output: String(c?.output ?? ''),
          score: c?.score !== undefined ? Number(c.score) : undefined,
        }));

      await db.query(
        `INSERT INTO oj_problem_configs (
           question_id, time_limit_ms, memory_limit_mb, judge_mode,
           sample_input, sample_output, prepend_code, template_code, append_code, test_cases, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9::jsonb, $10::jsonb, NOW())
         ON CONFLICT (question_id) DO UPDATE SET
           time_limit_ms = $2,
           memory_limit_mb = $3,
           judge_mode = $4,
           sample_input = $5,
           sample_output = $6,
           prepend_code = $7::jsonb,
           template_code = $8::jsonb,
           append_code = $9::jsonb,
           test_cases = $10::jsonb,
           updated_at = NOW()`,
        [
          req.params.questionId,
          timeLimitMs,
          memoryLimitMb,
          judgeMode,
          sampleInput,
          sampleOutput,
          JSON.stringify(prependCode),
          JSON.stringify(templateCode),
          JSON.stringify(appendCode),
          JSON.stringify(testCases),
        ]
      );

      res.json({ ok: true, testCaseCount: testCases.length });
    } catch (err) {
      console.error('[oj update config]', err);
      res.status(500).json({ error: '保存 OJ 判题配置失败' });
    }
  });

  // HUSTOJ OJ_TR 自测运行（支持拼接 Prepend / Append 驱动与 rlimit）
  router.post('/run', optionalAuth, runLimiter, async (req, res) => {
    try {
      const language = parseOjLanguage(req.body?.language);
      const code = String(req.body?.code ?? '');
      const stdin = String(req.body?.stdin ?? '');
      const questionId = String(req.body?.questionId ?? '').trim();
      const useAppend = req.body?.useAppend !== false;
      if (code.length > 60_000) {
        res.status(400).json({ error: '代码长度不能超过 60KB' });
        return;
      }
      const config = questionId && useAppend ? await loadProblemConfig(db, questionId) : null;
      const result = await runCodeInSandbox({
        language,
        code,
        stdin,
        timeoutMs: config?.timeLimitMs ?? 2500,
        memoryLimitMb: config?.memoryLimitMb ?? 128,
        config,
      });
      res.json(result);
    } catch (err) {
      console.error('[oj run]', err);
      res.status(500).json({ error: '沙箱运行异常' });
    }
  });

  // 提交代码至 HUSTOJ 引擎评测（.in/.out + compare_zoj + Prepend/Append）并落库同步刷题记录
  router.post('/submit', requireAuth, runLimiter, async (req, res) => {
    try {
      const questionId = String(req.body?.questionId ?? '').trim();
      const language = parseOjLanguage(req.body?.language);
      const code = String(req.body?.code ?? '');
      if (!questionId) {
        res.status(400).json({ error: '缺少 questionId' });
        return;
      }
      if (code.length > 60_000) {
        res.status(400).json({ error: '提交代码长度不能超过 60KB' });
        return;
      }

      const { rows } = await db.query<{
        id: string;
        bank_id: string;
        stem: string;
        answer: string;
      }>(
        `SELECT q.id, q.bank_id, q.stem, q.answer
         FROM questions q
         JOIN question_banks b ON b.id = q.bank_id
         WHERE q.id = $1 AND (
           b.owner_id = $2
           OR b.visibility = 'public'
           OR EXISTS (SELECT 1 FROM bank_shares bs WHERE bs.bank_id = b.id AND bs.user_id = $2 AND (b.visibility = 'public' OR bs.via <> 'subscribe'))
           OR $3 = 'admin'
         )`,
        [questionId, req.user!.userId, req.user!.role]
      );
      if (rows.length === 0) {
        res.status(404).json({ error: '题目不存在或无权提交' });
        return;
      }
      const q = rows[0];
      const config = await loadProblemConfig(db, q.id);

      const judged = await judgeProgrammingSubmission({
        stem: q.stem,
        referenceAnswer: q.answer,
        userCode: code,
        language,
        maxScore: 10,
        config,
      });

      const { rows: subRows } = await db.query<{ id: string; created_at: string }>(
        `INSERT INTO oj_submissions (
           user_id, question_id, bank_id, language, code, verdict, result_code, pass_rate,
           score, max_score, pass_count, total_count, time_ms, memory_kb, test_results, feedback
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::jsonb, $16)
         RETURNING id, created_at`,
        [
          req.user!.userId,
          q.id,
          q.bank_id,
          language,
          code,
          judged.verdict,
          judged.resultCode,
          judged.passRate,
          judged.score,
          judged.maxScore,
          judged.passCount,
          judged.totalCount,
          judged.timeMs,
          judged.memoryKb,
          JSON.stringify(judged.testResults),
          judged.feedback,
        ]
      );

      const isAc = judged.verdict === 'AC';
      await db.query(
        `INSERT INTO user_question_records (
           user_id, question_id, bank_id, answered_count, correct_count, wrong_count,
           consecutive_correct, in_mistake_book, last_answer, last_is_correct, updated_at
         ) VALUES ($1, $2, $3, 1, $4, $5, $6, $7, $8, $9, NOW())
         ON CONFLICT (user_id, question_id) DO UPDATE SET
           answered_count = user_question_records.answered_count + 1,
           correct_count = user_question_records.correct_count + $4,
           wrong_count = user_question_records.wrong_count + $5,
           consecutive_correct = CASE WHEN $9 THEN user_question_records.consecutive_correct + 1 ELSE 0 END,
           in_mistake_book = CASE WHEN $9 THEN user_question_records.in_mistake_book ELSE TRUE END,
           last_answer = $8,
           last_is_correct = $9,
           updated_at = NOW()`,
        [
          req.user!.userId,
          q.id,
          q.bank_id,
          isAc ? 1 : 0,
          isAc ? 0 : 1,
          isAc ? 1 : 0,
          !isAc,
          code,
          isAc,
        ]
      );

      res.status(201).json({
        submissionId: subRows[0].id,
        createdAt: new Date(subRows[0].created_at).toISOString(),
        ...judged,
      });
    } catch (err) {
      console.error('[oj submit]', err);
      res.status(500).json({ error: '代码评测提交失败' });
    }
  });

  // 全站/个人提交记录列表
  router.get('/submissions', requireAuth, async (req, res) => {
    try {
      const onlyMine = req.query.onlyMine !== 'false';
      const questionId = String(req.query.questionId ?? '').trim();
      const params: unknown[] = [req.user!.userId, req.user!.role];
      const filters: string[] = [];

      if (onlyMine) {
        filters.push('s.user_id = $1');
      }
      if (questionId) {
        params.push(questionId);
        filters.push(`s.question_id = $${params.length}`);
      }

      const whereSql = filters.length > 0 ? `AND ${filters.join(' AND ')}` : '';
      const { rows } = await db.query<Record<string, unknown>>(
        `SELECT s.*, u.username, b.title AS bank_title, q.stem AS question_stem
         FROM oj_submissions s
         LEFT JOIN users u ON u.id = s.user_id
         JOIN questions q ON q.id = s.question_id
         JOIN question_banks b ON b.id = q.bank_id
         WHERE (
           b.owner_id = $1
           OR b.visibility = 'public'
           OR EXISTS (SELECT 1 FROM bank_shares bs WHERE bs.bank_id = b.id AND bs.user_id = $1)
           OR $2 = 'admin'
         ) ${whereSql}
         ORDER BY s.created_at DESC
         LIMIT 80`,
        params
      );

      const submissions: OjSubmissionItem[] = rows.map((s) => ({
        id: String(s.id),
        userId: s.user_id ? String(s.user_id) : null,
        username: s.username ? String(s.username) : undefined,
        questionId: String(s.question_id),
        questionTitle: extractTitleLine(String(s.question_stem || '')),
        bankId: s.bank_id ? String(s.bank_id) : null,
        bankTitle: s.bank_title ? String(s.bank_title) : undefined,
        language: parseOjLanguage(s.language),
        code: String(s.code || ''),
        verdict: s.verdict as OjVerdict,
        resultCode: Number(s.result_code ?? 4),
        passRate: Number(s.pass_rate ?? 0),
        score: Number(s.score ?? 0),
        maxScore: Number(s.max_score ?? 10),
        passCount: Number(s.pass_count ?? 0),
        totalCount: Number(s.total_count ?? 0),
        timeMs: Number(s.time_ms ?? 0),
        memoryKb: Number(s.memory_kb ?? 0),
        testResults: Array.isArray(s.test_results) ? (s.test_results as OjSubmissionItem['testResults']) : [],
        feedback: String(s.feedback || ''),
        createdAt: new Date(String(s.created_at)).toISOString(),
      }));

      res.json({ submissions });
    } catch (err) {
      console.error('[oj list submissions]', err);
      res.status(500).json({ error: '获取提交记录失败' });
    }
  });

  return router;
}
