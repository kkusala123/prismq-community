export const SHARE_CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

/**
 * 生成带业务前缀的可读分享码：
 * - 题库：`BK-XXXXXX`
 * - 考场：`EX-XXXXXX`
 */
export function generatePrefixedShareCode(
  prefix: 'BK' | 'EX',
  randomBytesFn?: (len: number) => Uint8Array
): string {
  const len = 6;
  let bytes: Uint8Array;
  if (randomBytesFn) {
    bytes = randomBytesFn(len);
  } else {
    bytes = new Uint8Array(len);
    for (let i = 0; i < len; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let suffix = '';
  for (let i = 0; i < len; i += 1) {
    suffix += SHARE_CODE_ALPHABET[bytes[i] % SHARE_CODE_ALPHABET.length];
  }
  return `${prefix}-${suffix}`;
}

/**
 * 规范化分享码：
 * - `bk7h9k2m` / `BK-7H9K2M` -> `BK-7H9K2M`
 * - `ex4p8w3n` / `EX-4P8W3N` -> `EX-4P8W3N`
 * - 兼容旧版无前缀 8 位分享码（原样大写）
 */
export function normalizeShareCode(raw: string): string {
  const cleaned = String(raw || '').trim().toUpperCase();
  if (!cleaned) return '';
  const prefixed = cleaned.match(/^(BK|EX)-?([A-Z0-9]{4,12})$/);
  if (prefixed) {
    return `${prefixed[1]}-${prefixed[2]}`;
  }
  return cleaned.replace(/[^A-Z0-9-]/g, '');
}

/**
 * 从整段分享文案、短链/长链 URL、小程序 scene 参数或裸分享码中自动提取标准化分享码。
 */
export function extractShareCode(raw: string): string {
  let text = String(raw || '').trim();
  if (!text) return '';

  // 尝试解码 URI 编码（例如微信太阳码 scene 或二维码 url 参数）
  if (/%[0-9A-Fa-f]{2}/.test(text)) {
    try {
      text = decodeURIComponent(text);
    } catch {
      // ignore malformed encoding
    }
  }

  // 1. 优先匹配 URL 路径：/s/CODE, /banks/share/CODE, /exam/join/CODE
  const pathMatch = text.match(
    /(?:\/s\/|\/banks\/share\/|\/exam\/join\/)([A-Za-z0-9]{2}-[A-Za-z0-9]{4,12}|[A-Za-z0-9]{4,14})/i
  );
  if (pathMatch?.[1]) {
    return normalizeShareCode(pathMatch[1]);
  }

  // 2. 匹配查询参数：?code=CODE / ?shareCode=CODE / ?scene=CODE
  const queryMatch = text.match(
    /(?:[?&#](?:code|shareCode|scene)=)([A-Za-z0-9-]{4,16})/i
  );
  if (queryMatch?.[1]) {
    return normalizeShareCode(queryMatch[1]);
  }

  // 3. 匹配文案中显式声明：分享码：BK-XXXXXX / code: XXXXXXXX
  const labelMatch = text.match(
    /(?:分享码|考试码|题库码|加入码|口令码|code)\s*[:：]?\s*([A-Za-z0-9]{2}-[A-Za-z0-9]{4,12}|[A-Za-z0-9]{4,14})/i
  );
  if (labelMatch?.[1]) {
    return normalizeShareCode(labelMatch[1]);
  }

  // 4. 匹配标准带前缀分享码（BK-XXXXXX 或 EX-XXXXXX，或紧凑型 BKXXXXXX）
  const prefixMatch = text.match(/\b((?:BK|EX)-?[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4,10})\b/i);
  if (prefixMatch?.[1]) {
    return normalizeShareCode(prefixMatch[1]);
  }

  // 5. 匹配旧版 6~12 位纯字母数字短码（排除常见单词如 HTTP/HTTPS/PRISMQ）
  const compact = text.trim();
  if (/^[A-Za-z0-9-]{4,16}$/.test(compact)) {
    return normalizeShareCode(compact);
  }

  const tokenMatches = text.match(/\b[A-Za-z0-9]{6,12}\b/g) || [];
  const blacklist = new Set(['HTTPS', 'HTTP', 'PRISMQ', 'WECHAT', 'EXAM', 'BANK', 'SHARE']);
  for (let i = tokenMatches.length - 1; i >= 0; i -= 1) {
    const cand = tokenMatches[i].toUpperCase();
    if (!blacklist.has(cand) && /[0-9]/.test(cand)) {
      return normalizeShareCode(cand);
    }
  }

  return normalizeShareCode(compact);
}

/**
 * 生成数据库精确查询用的候选大写分享码集合（同时兼容带短横线与去短横线写法）。
 */
export function shareCodeLookupCandidates(raw: string): string[] {
  const code = extractShareCode(raw);
  if (!code) return [];
  const set = new Set<string>([code]);
  if (code.includes('-')) {
    set.add(code.replace(/-/g, ''));
  } else {
    const m = code.match(/^(BK|EX)([A-Z0-9]{4,12})$/);
    if (m) {
      set.add(`${m[1]}-${m[2]}`);
    }
  }
  return Array.from(set);
}
