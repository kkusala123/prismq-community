import { getAppConfig, type AppConfig } from '../config.js';

interface AccessTokenCache {
  token: string;
  expiresAtMs: number;
}

interface WxaCodeCacheEntry {
  png: Buffer;
  expiresAtMs: number;
}

interface UrlLinkCacheEntry {
  urlLink: string;
  expiresAtMs: number;
}

let cachedToken: AccessTokenCache | null = null;
let tokenInFlight: Promise<string | null> | null = null;
const wxaCodeCache = new Map<string, WxaCodeCacheEntry>();
const urlLinkCache = new Map<string, UrlLinkCacheEntry>();
const WXACODE_CACHE_TTL_MS = 30 * 60 * 1000;
const WXACODE_CACHE_MAX_ENTRIES = 200;

export function isWechatMiniProgramConfigured(cfg: AppConfig = getAppConfig()): boolean {
  return Boolean(cfg.wechatAppId && cfg.wechatAppSecret);
}

export function clearWechatCachesForTest(): void {
  cachedToken = null;
  tokenInFlight = null;
  wxaCodeCache.clear();
  urlLinkCache.clear();
}

async function fetchWechatAccessToken(cfg: AppConfig): Promise<string | null> {
  if (!isWechatMiniProgramConfigured(cfg)) {
    return null;
  }
  const now = Date.now();
  if (cachedToken && cachedToken.expiresAtMs > now + 300_000) {
    return cachedToken.token;
  }
  if (tokenInFlight) {
    return tokenInFlight;
  }

  tokenInFlight = (async () => {
    try {
      const url = new URL('https://api.weixin.qq.com/cgi-bin/token');
      url.searchParams.set('grant_type', 'client_credential');
      url.searchParams.set('appid', cfg.wechatAppId);
      url.searchParams.set('secret', cfg.wechatAppSecret);

      const res = await fetch(url.toString(), {
        method: 'GET',
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) {
        console.warn(`[wechat token] HTTP ${res.status}`);
        return null;
      }
      const data = (await res.json()) as {
        access_token?: string;
        expires_in?: number;
        errcode?: number;
        errmsg?: string;
      };
      if (!data.access_token) {
        console.warn('[wechat token] failed:', data.errcode, data.errmsg);
        return null;
      }
      const expiresSec = Math.max(600, Number(data.expires_in) || 7200);
      cachedToken = {
        token: data.access_token,
        expiresAtMs: Date.now() + expiresSec * 1000,
      };
      return data.access_token;
    } catch (err) {
      console.warn('[wechat token] exception:', err instanceof Error ? err.message : err);
      return null;
    } finally {
      tokenInFlight = null;
    }
  })();

  return tokenInFlight;
}

function isPngBuffer(buf: Buffer): boolean {
  return (
    buf.length > 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  );
}

/**
 * 调用微信开放接口 wxa/getwxacodeunlimit 生成官方微信小程序太阳码（PNG Buffer）。
 * 若未配置 WECHAT_APPID/WECHAT_APPSECRET 或微信接口受限，安全返回 null 供上层降级普通二维码。
 */
export async function generateWechatWxaCodePng(opts: {
  scene: string;
  page?: string;
  width?: number;
  envVersion?: 'release' | 'trial' | 'develop';
}): Promise<Buffer | null> {
  const cfg = getAppConfig();
  if (!isWechatMiniProgramConfigured(cfg)) {
    return null;
  }

  const scene = String(opts.scene || '').trim().slice(0, 32);
  if (!scene) return null;
  const page = (opts.page || 'pages/share-entry/share-entry').replace(/^\/+/, '');
  const width = Math.min(1280, Math.max(280, Math.round(opts.width || 430)));
  const envVersion = opts.envVersion || 'release';
  const cacheKey = `${envVersion}|${page}|${width}|${scene}`;

  const now = Date.now();
  const hit = wxaCodeCache.get(cacheKey);
  if (hit && hit.expiresAtMs > now) {
    return hit.png;
  }

  const accessToken = await fetchWechatAccessToken(cfg);
  if (!accessToken) return null;

  const requestWxaCode = async (token: string): Promise<{ png: Buffer | null; tokenExpired: boolean }> => {
    const apiUrl = `https://api.weixin.qq.com/wxa/getwxacodeunlimit?access_token=${encodeURIComponent(token)}`;
    const res = await fetch(apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scene,
        page,
        check_path: false,
        env_version: envVersion,
        width,
        auto_color: false,
        line_color: { r: 15, g: 23, b: 42 },
        is_hyaline: false,
      }),
      signal: AbortSignal.timeout(10000),
    });

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    const arrBuf = await res.arrayBuffer();
    const buf = Buffer.from(arrBuf);

    if (res.ok && isPngBuffer(buf)) {
      return { png: buf, tokenExpired: false };
    }

    if (contentType.includes('application/json') || !isPngBuffer(buf)) {
      try {
        const errJson = JSON.parse(buf.toString('utf-8')) as { errcode?: number; errmsg?: string };
        const expired = errJson.errcode === 40001 || errJson.errcode === 42001;
        console.warn('[wechat wxacode]', errJson.errcode, errJson.errmsg);
        return { png: null, tokenExpired: expired };
      } catch {
        console.warn('[wechat wxacode] non-PNG response status=', res.status);
        return { png: null, tokenExpired: false };
      }
    }
    return { png: null, tokenExpired: false };
  };

  try {
    let result = await requestWxaCode(accessToken);
    if (!result.png && result.tokenExpired) {
      cachedToken = null;
      const freshToken = await fetchWechatAccessToken(cfg);
      if (freshToken) {
        result = await requestWxaCode(freshToken);
      }
    }
    if (!result.png) {
      return null;
    }

    if (wxaCodeCache.size >= WXACODE_CACHE_MAX_ENTRIES) {
      const oldestKey = wxaCodeCache.keys().next().value;
      if (oldestKey) wxaCodeCache.delete(oldestKey);
    }
    wxaCodeCache.set(cacheKey, {
      png: result.png,
      expiresAtMs: Date.now() + WXACODE_CACHE_TTL_MS,
    });
    return result.png;
  } catch (err) {
    console.warn('[wechat wxacode] request failed:', err instanceof Error ? err.message : err);
    return null;
  }
}

export async function generateWechatWxaCodeDataUrl(opts: {
  scene: string;
  page?: string;
  width?: number;
  envVersion?: 'release' | 'trial' | 'develop';
}): Promise<string | null> {
  const buf = await generateWechatWxaCodePng(opts);
  if (!buf) return null;
  return `data:image/png;base64,${buf.toString('base64')}`;
}

/**
 * 调用微信开放接口 wxa/generate_urllink 生成微信小程序直达 URL Link（https://wxaurl.cn/...），
 * 便于外部 App（如 Android 原生客户端）通过系统分享或微信分享直接拉起对应小程序页面。
 * 若未配置 WECHAT_APPID/WECHAT_APPSECRET 或微信接口受限，安全返回 null 供客户端降级使用 /s/:code 短链。
 */
export async function generateWechatUrlLink(opts: {
  path: string;
  query?: string;
  envVersion?: 'release' | 'trial' | 'develop';
  expireIntervalDays?: number;
}): Promise<string | null> {
  const cfg = getAppConfig();
  if (!isWechatMiniProgramConfigured(cfg)) {
    return null;
  }

  const pagePath = String(opts.path || '').replace(/^\/+/, '').trim();
  if (!pagePath) return null;
  const query = String(opts.query || '').trim();
  const envVersion = opts.envVersion || 'release';
  const expireIntervalDays = Math.min(30, Math.max(1, Math.round(opts.expireIntervalDays || 30)));
  const cacheKey = `${envVersion}|${pagePath}|${query}`;

  const now = Date.now();
  const hit = urlLinkCache.get(cacheKey);
  if (hit && hit.expiresAtMs > now) {
    return hit.urlLink;
  }

  const accessToken = await fetchWechatAccessToken(cfg);
  if (!accessToken) return null;

  const requestUrlLink = async (
    token: string
  ): Promise<{ urlLink: string | null; tokenExpired: boolean }> => {
    const apiUrl = `https://api.weixin.qq.com/wxa/generate_urllink?access_token=${encodeURIComponent(token)}`;
    const res = await fetch(apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        path: pagePath,
        query,
        expire_type: 1,
        expire_interval: expireIntervalDays,
        env_version: envVersion,
      }),
      signal: AbortSignal.timeout(8000),
    });

    const raw = await res.text();
    try {
      const parsed = JSON.parse(raw) as {
        errcode?: number;
        errmsg?: string;
        url_link?: string;
      };
      if (res.ok && parsed.url_link) {
        return { urlLink: String(parsed.url_link).trim(), tokenExpired: false };
      }
      const expired = parsed.errcode === 40001 || parsed.errcode === 42001;
      console.warn('[wechat urllink]', parsed.errcode, parsed.errmsg);
      return { urlLink: null, tokenExpired: expired };
    } catch {
      console.warn('[wechat urllink] non-JSON response status=', res.status);
      return { urlLink: null, tokenExpired: false };
    }
  };

  try {
    let result = await requestUrlLink(accessToken);
    if (!result.urlLink && result.tokenExpired) {
      cachedToken = null;
      const freshToken = await fetchWechatAccessToken(cfg);
      if (freshToken) {
        result = await requestUrlLink(freshToken);
      }
    }
    if (!result.urlLink) return null;

    if (urlLinkCache.size >= WXACODE_CACHE_MAX_ENTRIES) {
      const oldestKey = urlLinkCache.keys().next().value;
      if (oldestKey) urlLinkCache.delete(oldestKey);
    }
    urlLinkCache.set(cacheKey, {
      urlLink: result.urlLink,
      expiresAtMs: Date.now() + WXACODE_CACHE_TTL_MS,
    });
    return result.urlLink;
  } catch (err) {
    console.warn('[wechat urllink] request failed:', err instanceof Error ? err.message : err);
    return null;
  }
}
