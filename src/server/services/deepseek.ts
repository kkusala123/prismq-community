import { AsyncLocalStorage } from 'node:async_hooks';
import { getAppConfig } from '../config.js';
import type { DbClient } from '../db/client.js';
import { assertSafeAiBaseUrl } from '../middleware/security.js';
import type {
  AIConfig,
  AiCallFeature,
  AiDualModelSummary,
  AiJobTelemetry,
  AiRepairChangeItem,
  AiRoleEndpointConfig,
  AiTelemetryCallEvent,
  ImportExecutionPlan,
  ImportValidationSummary,
  ParsedQuestionDraft,
  QuestionOption,
  QuestionType,
  UserSettings,
} from '../../shared/types.js';
import { normalizeCodeInText } from '../../shared/codeFormatter.js';
import {
  formatDraftsToCanonicalText,
  normalizeAndValidateDraft,
  normalizeCanonicalAnswer,
  normalizeOptionsForType,
  validateDraftBatch,
} from '../../shared/questionSchema.js';
import {
  extractAnswerKeySection,
  extractChapterAnswerKeySlice,
  lookupHierarchicalAnswer,
  matchChapterHeading,
  matchSectionTypeHeading,
  parseStructuredAnswerKey,
  parseStructuredText,
} from './parser.js';

export interface ResolvedAIConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  source: 'personal' | 'system' | 'env';
}

export function extractEndpointHost(baseUrl: string): string {
  try {
    const parsed = new URL(normalizeChatUrl(baseUrl));
    return parsed.host || '';
  } catch {
    return '';
  }
}

export function estimateTokensFromText(text: string): number {
  const s = String(text || '');
  if (!s) return 0;
  let cjk = 0;
  for (let i = 0; i < s.length; i += 1) {
    const code = s.charCodeAt(i);
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjk += 1;
    }
  }
  const other = Math.max(0, s.length - cjk);
  return Math.max(1, Math.round(cjk * 1.15 + other / 3.6));
}

export function createEmptyAiJobTelemetry(overrides?: Partial<AiJobTelemetry>): AiJobTelemetry {
  return {
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    estimated: false,
    callCount: 0,
    errorCount: 0,
    totalLatencyMs: 0,
    lastLatencyMs: 0,
    currentTokensPerSec: 0,
    avgTokensPerSec: 0,
    peakTokensPerSec: 0,
    inFlight: false,
    inFlightStartedAt: null,
    inFlightElapsedMs: 0,
    currentPhase: '',
    modelActual: '',
    configSource: 'unknown',
    endpointHost: '',
    lastCallAt: null,
    events: [],
    ...overrides,
  };
}

export function normalizeAiJobTelemetry(raw: unknown): AiJobTelemetry {
  let obj: Record<string, unknown> = {};
  if (raw && typeof raw === 'string') {
    try {
      obj = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      obj = {};
    }
  } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    obj = raw as Record<string, unknown>;
  }

  const eventsRaw = Array.isArray(obj.events) ? obj.events : [];
  const events: AiTelemetryCallEvent[] = eventsRaw
    .filter((ev): ev is Record<string, unknown> => Boolean(ev && typeof ev === 'object'))
    .map((ev, idx) => ({
      seq: Number(ev.seq ?? idx + 1),
      phase: String(ev.phase ?? ''),
      label: String(ev.label ?? ''),
      model: String(ev.model ?? ''),
      promptTokens: Number(ev.promptTokens ?? 0),
      completionTokens: Number(ev.completionTokens ?? 0),
      totalTokens: Number(ev.totalTokens ?? 0),
      latencyMs: Number(ev.latencyMs ?? 0),
      tokensPerSec: Number(ev.tokensPerSec ?? 0),
      estimated: Boolean(ev.estimated),
      finishReason: ev.finishReason ? String(ev.finishReason) : undefined,
      status: ev.status === 'error' ? 'error' : 'ok',
      errorMessage: ev.errorMessage ? String(ev.errorMessage) : undefined,
      timestamp: String(ev.timestamp ?? ''),
    }));

  const inFlight = Boolean(obj.inFlight);
  const inFlightStartedAt =
    typeof obj.inFlightStartedAt === 'string' && obj.inFlightStartedAt ? obj.inFlightStartedAt : null;
  const computedElapsed =
    inFlight && inFlightStartedAt
      ? Math.max(0, Date.now() - new Date(inFlightStartedAt).getTime())
      : 0;

  return createEmptyAiJobTelemetry({
    promptTokens: Number(obj.promptTokens ?? 0),
    completionTokens: Number(obj.completionTokens ?? 0),
    totalTokens: Number(obj.totalTokens ?? 0),
    estimated: Boolean(obj.estimated),
    callCount: Number(obj.callCount ?? 0),
    errorCount: Number(obj.errorCount ?? 0),
    totalLatencyMs: Number(obj.totalLatencyMs ?? 0),
    lastLatencyMs: Number(obj.lastLatencyMs ?? 0),
    currentTokensPerSec: Number(obj.currentTokensPerSec ?? 0),
    avgTokensPerSec: Number(obj.avgTokensPerSec ?? 0),
    peakTokensPerSec: Number(obj.peakTokensPerSec ?? 0),
    inFlight,
    inFlightStartedAt,
    inFlightElapsedMs: Number.isFinite(computedElapsed) ? computedElapsed : Number(obj.inFlightElapsedMs ?? 0),
    currentPhase: String(obj.currentPhase ?? ''),
    modelActual: String(obj.modelActual ?? ''),
    configSource:
      obj.configSource === 'personal' || obj.configSource === 'system' || obj.configSource === 'env'
        ? obj.configSource
        : 'unknown',
    endpointHost: String(obj.endpointHost ?? ''),
    lastCallAt: typeof obj.lastCallAt === 'string' && obj.lastCallAt ? obj.lastCallAt : null,
    events,
    ...(obj.dualModel && typeof obj.dualModel === 'object'
      ? { dualModel: obj.dualModel as AiDualModelSummary }
      : {}),
  });
}

function roundSpeed(val: number): number {
  if (!Number.isFinite(val) || val <= 0) return 0;
  return Math.round(val * 10) / 10;
}

export class AiTelemetryCollector {
  private state: AiJobTelemetry;
  private currentLabel = '';

  constructor(initial?: Partial<AiJobTelemetry>) {
    this.state = createEmptyAiJobTelemetry(initial);
  }

  setConfigMeta(meta: { model?: string; source?: 'personal' | 'system' | 'env'; baseUrl?: string }): void {
    if (meta.model) this.state.modelActual = meta.model;
    if (meta.source) this.state.configSource = meta.source;
    if (meta.baseUrl) this.state.endpointHost = extractEndpointHost(meta.baseUrl);
  }

  setPhase(phase: string, label?: string): void {
    this.state.currentPhase = phase;
    if (label !== undefined) {
      this.currentLabel = label;
    }
  }

  setDualModel(summary: AiDualModelSummary): void {
    this.state.dualModel = {
      ...summary,
      ...(summary.plan ? { plan: { ...summary.plan } } : {}),
    };
  }

  beginCall(meta: { model: string; baseUrl?: string; phase?: string; label?: string }): void {
    if (meta.model) this.state.modelActual = meta.model;
    if (meta.baseUrl && !this.state.endpointHost) {
      this.state.endpointHost = extractEndpointHost(meta.baseUrl);
    }
    if (meta.phase) this.state.currentPhase = meta.phase;
    if (meta.label !== undefined) this.currentLabel = meta.label;
    this.state.inFlight = true;
    this.state.inFlightStartedAt = new Date().toISOString();
    this.state.inFlightElapsedMs = 0;
  }

  endCallOk(meta: {
    model: string;
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    latencyMs: number;
    estimated: boolean;
    finishReason?: string;
  }): void {
    const latencyMs = Math.max(1, Math.round(meta.latencyMs));
    const completionTokens = Math.max(0, Math.round(meta.completionTokens));
    const promptTokens = Math.max(0, Math.round(meta.promptTokens));
    const totalTokens = Math.max(promptTokens + completionTokens, Math.round(meta.totalTokens));
    const speed = completionTokens > 0 ? roundSpeed(completionTokens / Math.max(0.05, latencyMs / 1000)) : 0;
    const nowIso = new Date().toISOString();

    this.state.inFlight = false;
    this.state.inFlightStartedAt = null;
    this.state.inFlightElapsedMs = 0;
    this.state.callCount += 1;
    this.state.promptTokens += promptTokens;
    this.state.completionTokens += completionTokens;
    this.state.totalTokens += totalTokens;
    if (meta.estimated) {
      this.state.estimated = true;
    }
    this.state.totalLatencyMs += latencyMs;
    this.state.lastLatencyMs = latencyMs;
    this.state.currentTokensPerSec = speed;
    this.state.avgTokensPerSec =
      this.state.totalLatencyMs > 0
        ? roundSpeed(this.state.completionTokens / (this.state.totalLatencyMs / 1000))
        : 0;
    this.state.peakTokensPerSec = Math.max(this.state.peakTokensPerSec, speed);
    this.state.lastCallAt = nowIso;
    if (meta.model) this.state.modelActual = meta.model;

    this.pushEvent({
      seq: this.state.callCount + this.state.errorCount,
      phase: this.state.currentPhase || 'llm',
      label: this.currentLabel || `LLM 调用 #${this.state.callCount}`,
      model: meta.model || this.state.modelActual,
      promptTokens,
      completionTokens,
      totalTokens,
      latencyMs,
      tokensPerSec: speed,
      estimated: meta.estimated,
      finishReason: meta.finishReason,
      status: 'ok',
      timestamp: nowIso,
    });
  }

  endCallError(meta: {
    model: string;
    promptTokens: number;
    latencyMs: number;
    errorMessage: string;
  }): void {
    const latencyMs = Math.max(1, Math.round(meta.latencyMs));
    const nowIso = new Date().toISOString();
    this.state.inFlight = false;
    this.state.inFlightStartedAt = null;
    this.state.inFlightElapsedMs = 0;
    this.state.errorCount += 1;
    this.state.lastLatencyMs = latencyMs;
    this.state.currentTokensPerSec = 0;
    this.state.lastCallAt = nowIso;

    this.pushEvent({
      seq: this.state.callCount + this.state.errorCount,
      phase: this.state.currentPhase || 'llm',
      label: this.currentLabel || `LLM 失败 #${this.state.errorCount}`,
      model: meta.model || this.state.modelActual,
      promptTokens: Math.max(0, Math.round(meta.promptTokens)),
      completionTokens: 0,
      totalTokens: Math.max(0, Math.round(meta.promptTokens)),
      latencyMs,
      tokensPerSec: 0,
      estimated: true,
      status: 'error',
      errorMessage: String(meta.errorMessage || '').slice(0, 240),
      timestamp: nowIso,
    });
  }

  finishJob(finalPhase?: string): void {
    this.state.inFlight = false;
    this.state.inFlightStartedAt = null;
    this.state.inFlightElapsedMs = 0;
    if (finalPhase) {
      this.state.currentPhase = finalPhase;
    }
  }

  private pushEvent(ev: AiTelemetryCallEvent): void {
    this.state.events.push(ev);
    if (this.state.events.length > 40) {
      this.state.events.splice(0, this.state.events.length - 40);
    }
  }

  snapshot(): AiJobTelemetry {
    const inFlightElapsedMs =
      this.state.inFlight && this.state.inFlightStartedAt
        ? Math.max(0, Date.now() - new Date(this.state.inFlightStartedAt).getTime())
        : 0;
    return {
      ...this.state,
      inFlightElapsedMs: Number.isFinite(inFlightElapsedMs) ? inFlightElapsedMs : 0,
      events: this.state.events.map((ev) => ({ ...ev })),
      ...(this.state.dualModel
        ? {
            dualModel: {
              ...this.state.dualModel,
              ...(this.state.dualModel.plan ? { plan: { ...this.state.dualModel.plan } } : {}),
            },
          }
        : {}),
    };
  }
}

const aiTelemetryStorage = new AsyncLocalStorage<AiTelemetryCollector>();

export function getCurrentAiTelemetryCollector(): AiTelemetryCollector | undefined {
  return aiTelemetryStorage.getStore();
}

export function runWithAiTelemetry<T>(
  collector: AiTelemetryCollector,
  fn: () => Promise<T>
): Promise<T> {
  return aiTelemetryStorage.run(collector, fn);
}

export interface AiCallLogContext {
  db: DbClient;
  userId?: string | null;
  feature: AiCallFeature;
  targetType?: string;
  targetId?: string;
  targetLabel?: string;
  configSource?: 'personal' | 'system' | 'env' | 'unknown';
}

const aiCallContextStorage = new AsyncLocalStorage<AiCallLogContext>();

export function getCurrentAiCallContext(): AiCallLogContext | undefined {
  return aiCallContextStorage.getStore();
}

export function runWithAiCallContext<T>(
  ctx: AiCallLogContext,
  fn: () => Promise<T>
): Promise<T> {
  return aiCallContextStorage.run(ctx, fn);
}

async function persistAiCallLog(
  ctx: AiCallLogContext,
  entry: {
    model: string;
    baseUrl: string;
    configSource?: 'personal' | 'system' | 'env' | 'unknown';
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    estimated: boolean;
    latencyMs: number;
    tokensPerSec: number;
    status: 'ok' | 'error';
    finishReason?: string;
    errorMessage?: string;
  }
): Promise<void> {
  try {
    const endpointHost = extractEndpointHost(entry.baseUrl);
    const source = entry.configSource || ctx.configSource || 'unknown';
    await ctx.db.query(
      `INSERT INTO ai_api_call_logs (
         user_id, feature, target_type, target_id, target_label,
         model, config_source, endpoint_host,
         prompt_tokens, completion_tokens, total_tokens, estimated,
         latency_ms, tokens_per_sec, status, finish_reason, error_message
       ) VALUES (
         $1, $2, $3, $4, $5,
         $6, $7, $8,
         $9, $10, $11, $12,
         $13, $14, $15, $16, $17
       )`,
      [
        ctx.userId || null,
        ctx.feature || 'other',
        String(ctx.targetType || '').slice(0, 64),
        String(ctx.targetId || '').slice(0, 128),
        String(ctx.targetLabel || '').slice(0, 200),
        String(entry.model || '').slice(0, 128),
        source,
        endpointHost,
        Math.max(0, Math.round(entry.promptTokens)),
        Math.max(0, Math.round(entry.completionTokens)),
        Math.max(0, Math.round(entry.totalTokens)),
        Boolean(entry.estimated),
        Math.max(0, Math.round(entry.latencyMs)),
        Math.max(0, roundSpeed(entry.tokensPerSec)),
        entry.status === 'error' ? 'error' : 'ok',
        String(entry.finishReason || '').slice(0, 64),
        String(entry.errorMessage || '').slice(0, 500),
      ]
    );
  } catch {
    // 审计日志持久化失败不阻塞主流程
  }
}

export function normalizeChatUrl(baseUrl: string): string {
  const cleaned = (baseUrl || 'https://api.deepseek.com/v1').trim().replace(/\/+$/, '');
  if (cleaned.endsWith('/chat/completions')) {
    return cleaned;
  }
  if (/\/v\d+$/i.test(cleaned)) {
    return `${cleaned}/chat/completions`;
  }
  return `${cleaned}/v1/chat/completions`;
}

export function normalizeModelsUrl(baseUrl: string): string {
  const chatUrl = normalizeChatUrl(baseUrl);
  return chatUrl.replace(/\/chat\/completions$/, '/models');
}

export function maskApiKey(key: string): string {
  const trimmed = (key || '').trim();
  if (!trimmed) return '';
  if (trimmed.length <= 8) return '****';
  return `${trimmed.slice(0, 4)}****${trimmed.slice(-4)}`;
}

function sanitizeJsonCandidate(text: string): string {
  return text
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim();
}

function escapeRawNewlinesInJsonStrings(text: string): string {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (ch === '\\' && i + 1 < text.length) {
        out += ch + text[i + 1];
        i += 1;
        continue;
      }
      if (ch === '"') {
        inString = false;
        out += '"';
      } else if (ch === '\r') {
        if (text[i + 1] === '\n') {
          i += 1;
        }
        out += '\\n';
      } else if (ch === '\n') {
        out += '\\n';
      } else if (ch === '\t') {
        out += '\\t';
      } else {
        out += ch;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    }
    out += ch;
  }
  return out;
}

function salvageTruncatedQuestionsArray<T>(text: string): T | null {
  const m = /"questions"\s*:\s*\[/i.exec(text);
  if (!m) return null;
  let i = m.index + m[0].length;
  const rescued: Record<string, unknown>[] = [];
  let inString = false;
  let depth = 0;
  let objStart = -1;

  for (; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (ch === '\\' && i + 1 < text.length) {
        i += 1;
        continue;
      }
      if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{') {
      if (depth === 0) objStart = i;
      depth += 1;
    } else if (ch === '}') {
      if (depth > 0) {
        depth -= 1;
        if (depth === 0 && objStart >= 0) {
          const slice = text.slice(objStart, i + 1);
          objStart = -1;
          try {
            const parsedObj = JSON.parse(slice) as unknown;
            if (parsedObj && typeof parsedObj === 'object' && !Array.isArray(parsedObj)) {
              rescued.push(parsedObj as Record<string, unknown>);
            }
          } catch {
            try {
              const repairedSlice = slice.replace(/,\s*([}\]])/g, '$1');
              const parsedObj = JSON.parse(repairedSlice) as unknown;
              if (parsedObj && typeof parsedObj === 'object' && !Array.isArray(parsedObj)) {
                rescued.push(parsedObj as Record<string, unknown>);
              }
            } catch {
              // ignore broken element
            }
          }
        }
      }
    } else if (ch === ']' && depth === 0) {
      break;
    }
  }

  if (rescued.length > 0) {
    return { questions: rescued } as unknown as T;
  }
  return null;
}

function tryParseRelaxedJson<T>(raw: string): T | null {
  const cleaned = sanitizeJsonCandidate(raw);
  if (!cleaned) return null;

  const tryDirect = (s: string): T | null => {
    try {
      return JSON.parse(s) as T;
    } catch {
      return null;
    }
  };

  const normalizedStrings = escapeRawNewlinesInJsonStrings(cleaned);

  for (const base of [cleaned, normalizedStrings]) {
    const direct = tryDirect(base);
    if (direct !== null) return direct;

    const slices: string[] = [];
    const firstBrace = base.indexOf('{');
    const lastBrace = base.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      slices.push(base.slice(firstBrace, lastBrace + 1));
    }
    const firstBracket = base.indexOf('[');
    const lastBracket = base.lastIndexOf(']');
    if (firstBracket >= 0 && lastBracket > firstBracket) {
      slices.push(base.slice(firstBracket, lastBracket + 1));
    }

    for (const s of slices) {
      const ok = tryDirect(s);
      if (ok !== null) return ok;
    }

    for (const s of [base, ...slices]) {
      const repaired = s
        .replace(/,\s*([}\]])/g, '$1')
        .replace(/\}\s*\{/g, '},{')
        .replace(/\]\s*\[/g, '],[');
      const ok = tryDirect(repaired);
      if (ok !== null) return ok;
    }
  }

  // 若返回因超长截断导致缺少收尾 `]}`，尝试抢救已完整生成的题目对象
  return salvageTruncatedQuestionsArray<T>(normalizedStrings);
}

export function extractJsonObject<T = Record<string, unknown>>(rawText: string): T {
  const cleaned = rawText.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();

  // 先尝试直接解析，避免误把题目正文里的 ```java / ```python 代码块当成外层 JSON 围栏剥离
  if (cleaned.startsWith('{') || cleaned.startsWith('[')) {
    const directParsed = tryParseRelaxedJson<T>(cleaned);
    if (directParsed !== null) {
      return directParsed;
    }
  }

  // 仅当响应以 ``` / ```json 作为外层围栏开头时才剥除外层围栏（切勿匹配字符串值内部的 ```java）
  let candidate = cleaned;
  if (/^```(?:json)?\b/i.test(candidate)) {
    candidate = candidate
      .replace(/^```(?:json)?\s*\r?\n?/i, '')
      .replace(/\r?\n?```\s*$/i, '')
      .trim();
  }

  const parsed = tryParseRelaxedJson<T>(candidate);
  if (parsed !== null) {
    return parsed;
  }
  throw new Error('AI 返回内容不是合法的 JSON 格式，请重试或换用 deepseek-chat 模型');
}

function cleanRoleConfig(raw?: AiRoleEndpointConfig | null): AiRoleEndpointConfig | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const baseUrl = typeof raw.baseUrl === 'string' ? raw.baseUrl.trim() : '';
  const apiKey = typeof raw.apiKey === 'string' ? raw.apiKey.trim() : '';
  const model = typeof raw.model === 'string' ? raw.model.trim() : '';
  if (!baseUrl && !apiKey && !model) return undefined;
  return {
    ...(baseUrl ? { baseUrl } : {}),
    ...(apiKey ? { apiKey } : {}),
    ...(model ? { model } : {}),
  };
}

export async function getSystemAIConfig(db: DbClient): Promise<AIConfig> {
  const appCfg = getAppConfig();
  const { rows } = await db.query<{ value: Partial<AIConfig> }>(
    `SELECT value FROM system_settings WHERE key = 'ai_config'`
  );
  const stored = rows[0]?.value ?? {};
  const importPlanner = cleanRoleConfig(stored.importPlanner);
  const importExecutor = cleanRoleConfig(stored.importExecutor);
  return {
    baseUrl: (stored.baseUrl || appCfg.deepseekBaseUrl || 'https://api.deepseek.com/v1').trim(),
    apiKey: (stored.apiKey || appCfg.deepseekApiKey || '').trim(),
    model: (stored.model || appCfg.deepseekModel || 'deepseek-chat').trim(),
    allowMemberUseSystemKey: stored.allowMemberUseSystemKey !== false,
    ...(importPlanner ? { importPlanner } : {}),
    ...(importExecutor ? { importExecutor } : {}),
    ...(typeof stored.enableImportPlannerExecutor === 'boolean'
      ? { enableImportPlannerExecutor: stored.enableImportPlannerExecutor }
      : {}),
  };
}

export interface ResolvedImportDualConfig {
  enabled: boolean;
  planner: ResolvedAIConfig;
  executor: ResolvedAIConfig;
  primary: ResolvedAIConfig;
}

export function isDualModelConfigured(source?: {
  model?: string;
  importPlanner?: AiRoleEndpointConfig;
  importExecutor?: AiRoleEndpointConfig;
  enableImportPlannerExecutor?: boolean;
}): boolean {
  if (!source) return false;
  if (source.enableImportPlannerExecutor === false) return false;
  const mainModel = (source.model || '').trim();
  const plannerModel = (source.importPlanner?.model || '').trim();
  const executorModel = (source.importExecutor?.model || '').trim();
  if (source.enableImportPlannerExecutor === true) {
    return Boolean(plannerModel || executorModel || mainModel);
  }
  const effPlanner = plannerModel || mainModel;
  const effExecutor = executorModel || mainModel;
  return Boolean(effPlanner && effExecutor && effPlanner !== effExecutor);
}

export async function resolveEffectiveImportDualConfig(
  db: DbClient,
  userId?: string,
  options?: { forceDisable?: boolean; forceEnable?: boolean }
): Promise<ResolvedImportDualConfig> {
  const primary = await resolveEffectiveAIConfig(db, userId);
  const sysCfg = await getSystemAIConfig(db);

  let sourceRole: string = 'member';
  let sourceCfg: {
    baseUrl?: string;
    apiKey?: string;
    model?: string;
    importPlanner?: AiRoleEndpointConfig;
    importExecutor?: AiRoleEndpointConfig;
    enableImportPlannerExecutor?: boolean;
  } = sysCfg;

  if (userId) {
    const { rows } = await db.query<{ role: string; settings: UserSettings }>(
      'SELECT role, settings FROM users WHERE id = $1',
      [userId]
    );
    const userRow = rows[0];
    if (userRow) {
      sourceRole = userRow.role || 'member';
      if (primary.source === 'personal' && userRow.settings?.aiConfig) {
        sourceCfg = userRow.settings.aiConfig;
      }
    }
  }

  const resolveRoleCfg = async (role?: AiRoleEndpointConfig): Promise<ResolvedAIConfig> => {
    const rawUrl = (role?.baseUrl || primary.baseUrl).trim();
    if (role?.baseUrl && sourceRole !== 'admin' && primary.source === 'personal') {
      await assertSafeAiBaseUrl(rawUrl, { allowPrivate: false });
    }
    return {
      baseUrl: rawUrl,
      apiKey: (role?.apiKey || primary.apiKey).trim(),
      model: (role?.model || primary.model).trim(),
      source: primary.source,
    };
  };

  const planner = await resolveRoleCfg(sourceCfg.importPlanner);
  const executor = await resolveRoleCfg(sourceCfg.importExecutor);

  let enabled = false;
  if (options?.forceDisable) {
    enabled = false;
  } else if (sourceCfg.enableImportPlannerExecutor === false) {
    enabled = false;
  } else {
    const hasDistinctModels = planner.model !== executor.model;
    const explicitEnabled = sourceCfg.enableImportPlannerExecutor === true;
    const hasRoleOverride = Boolean(
      sourceCfg.importPlanner?.model?.trim() ||
        sourceCfg.importExecutor?.model?.trim() ||
        sourceCfg.importPlanner?.baseUrl?.trim() ||
        sourceCfg.importExecutor?.baseUrl?.trim()
    );
    if (explicitEnabled || hasDistinctModels) {
      enabled = true;
    } else if (options?.forceEnable && hasRoleOverride) {
      enabled = true;
    }
  }

  return { enabled, planner, executor, primary };
}

export async function resolveEffectiveAIConfig(
  db: DbClient,
  userId?: string
): Promise<ResolvedAIConfig> {
  const sysCfg = await getSystemAIConfig(db);

  if (userId) {
    const { rows } = await db.query<{ role: string; settings: UserSettings }>(
      'SELECT role, settings FROM users WHERE id = $1',
      [userId]
    );
    const userRow = rows[0];
    const personal = userRow?.settings?.aiConfig;
    if (personal?.apiKey && personal.apiKey.trim()) {
      const personalUrl = (personal.baseUrl || sysCfg.baseUrl || 'https://api.deepseek.com/v1').trim();
      if (userRow.role !== 'admin') {
        await assertSafeAiBaseUrl(personalUrl, { allowPrivate: false });
      }
      return {
        baseUrl: personalUrl,
        apiKey: personal.apiKey.trim(),
        model: (personal.model || sysCfg.model || 'deepseek-chat').trim(),
        source: 'personal',
      };
    }

    if (userRow && userRow.role !== 'admin' && sysCfg.allowMemberUseSystemKey === false) {
      throw new Error('管理员未开放系统公共 AI 额度，请在「设置」中配置您个人的 DeepSeek API Key');
    }
  }

  if (!sysCfg.apiKey) {
    throw new Error('尚未配置 DeepSeek API Key，请前往「设置」页填写您的 API Key 后再使用 AI 功能');
  }

  return {
    baseUrl: sysCfg.baseUrl,
    apiKey: sysCfg.apiKey,
    model: sysCfg.model,
    source: 'system',
  };
}

export type ChatContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string; detail?: 'auto' | 'low' | 'high' } };

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | ChatContentPart[];
}

function createTaggedAiError(message: string, code?: string): Error {
  const err = new Error(message) as Error & { code?: string };
  if (code) {
    err.code = code;
  }
  return err;
}

function extractMessageText(rawContent: unknown): string {
  if (typeof rawContent === 'string') {
    return rawContent;
  }
  if (Array.isArray(rawContent)) {
    return rawContent
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object') {
          const p = part as Record<string, unknown>;
          if (typeof p.text === 'string') return p.text;
          if (typeof p.content === 'string') return p.content;
        }
        return '';
      })
      .join('');
  }
  return '';
}

interface ParsedUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

function parseUsageObject(rawUsage: unknown): ParsedUsage | undefined {
  if (!rawUsage || typeof rawUsage !== 'object' || Array.isArray(rawUsage)) return undefined;
  const u = rawUsage as Record<string, unknown>;
  const promptTokens = Number(u.prompt_tokens ?? u.input_tokens ?? 0);
  const completionTokens = Number(u.completion_tokens ?? u.output_tokens ?? 0);
  const totalTokens = Number(u.total_tokens ?? promptTokens + completionTokens);
  if (
    !Number.isFinite(promptTokens) ||
    !Number.isFinite(completionTokens) ||
    (promptTokens <= 0 && completionTokens <= 0 && totalTokens <= 0)
  ) {
    return undefined;
  }
  return {
    promptTokens: Math.max(0, Math.round(promptTokens)),
    completionTokens: Math.max(0, Math.round(completionTokens)),
    totalTokens: Math.max(0, Math.round(totalTokens || promptTokens + completionTokens)),
  };
}

function parseUpstreamCompletionPayload(rawBody: string): {
  content: string;
  reasoningContent: string;
  finishReason?: string;
  usage?: ParsedUsage;
} {
  try {
    const data = JSON.parse(rawBody) as Record<string, unknown>;
    const choices = Array.isArray(data.choices)
      ? (data.choices as Array<Record<string, unknown>>)
      : [];
    const choice = choices[0];
    const message = (choice?.message && typeof choice.message === 'object'
      ? choice.message
      : {}) as Record<string, unknown>;

    const content =
      extractMessageText(message.content) ||
      (typeof choice?.text === 'string' ? choice.text : '') ||
      (typeof data.output_text === 'string' ? data.output_text : '');
    const reasoningContent =
      extractMessageText(message.reasoning_content) || extractMessageText(message.reasoning);
    const finishReason =
      typeof choice?.finish_reason === 'string' && choice.finish_reason
        ? choice.finish_reason
        : undefined;
    const usage = parseUsageObject(data.usage);

    return { content, reasoningContent, finishReason, usage };
  } catch {
    // 兼容部分反向代理即使未传 stream:true 仍以 SSE data: 分片返回的情况
    if (/(?:^|\n)\s*data:\s*/.test(rawBody)) {
      let content = '';
      let reasoningContent = '';
      let finishReason: string | undefined;
      let usage: ParsedUsage | undefined;
      let parsedChunks = 0;

      for (const rawLine of rawBody.split('\n')) {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) continue;
        const payloadText = line.slice(5).trim();
        if (!payloadText || payloadText === '[DONE]') continue;
        try {
          const chunk = JSON.parse(payloadText) as Record<string, unknown>;
          parsedChunks += 1;
          const chunkUsage = parseUsageObject(chunk.usage);
          if (chunkUsage) usage = chunkUsage;
          const choices = Array.isArray(chunk.choices)
            ? (chunk.choices as Array<Record<string, unknown>>)
            : [];
          const choice = choices[0];
          if (!choice) continue;
          const delta = (choice.delta && typeof choice.delta === 'object'
            ? choice.delta
            : choice.message && typeof choice.message === 'object'
              ? choice.message
              : {}) as Record<string, unknown>;
          content += extractMessageText(delta.content);
          reasoningContent +=
            extractMessageText(delta.reasoning_content) || extractMessageText(delta.reasoning);
          if (typeof choice.finish_reason === 'string' && choice.finish_reason) {
            finishReason = choice.finish_reason;
          }
        } catch {
          // 忽略单个无法解析的 SSE 心跳/注释分片
        }
      }

      if (parsedChunks > 0) {
        return { content, reasoningContent, finishReason, usage };
      }
    }

    throw new Error(`AI 服务返回了非 JSON 响应: ${rawBody.slice(0, 180)}`);
  }
}

async function waitWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    const abortErr = new Error('任务已取消');
    abortErr.name = 'AbortError';
    throw abortErr;
  }
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      const abortErr = new Error('任务已取消');
      abortErr.name = 'AbortError';
      reject(abortErr);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function sendSingleCompletionRequest(
  url: string,
  apiKey: string,
  body: Record<string, unknown>,
  externalSignal?: AbortSignal
): Promise<{ ok: boolean; status: number; rawBody: string; latencyMs: number }> {
  const start = Date.now();
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(new Error('AI 接口请求超时')), 180000);
  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason || new Error('任务已取消'));
  };
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const rawBody = await res.text();
    return {
      ok: res.ok,
      status: res.status,
      rawBody,
      latencyMs: Date.now() - start,
    };
  } finally {
    clearTimeout(timeoutId);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

type ChatCompletionTestRunner = (
  config: { baseUrl: string; apiKey: string; model: string; source?: 'personal' | 'system' | 'env' },
  messages: ChatMessage[],
  options?: { temperature?: number; maxTokens?: number; jsonMode?: boolean; signal?: AbortSignal }
) => Promise<{ content: string; usage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number } }>;

let chatCompletionRunnerForTesting: ChatCompletionTestRunner | null = null;

export function setChatCompletionRunnerForTesting(runner: ChatCompletionTestRunner | null): void {
  chatCompletionRunnerForTesting = runner;
}

export async function callDeepSeekChat(
  config: { baseUrl: string; apiKey: string; model: string; source?: 'personal' | 'system' | 'env' },
  messages: ChatMessage[],
  options?: { temperature?: number; maxTokens?: number; jsonMode?: boolean; signal?: AbortSignal }
): Promise<{
  content: string;
  latencyMs: number;
  finishReason?: string;
  usage?: { promptTokens: number; completionTokens: number; totalTokens: number };
}> {
  const collector = aiTelemetryStorage.getStore();
  const estimatedPromptForTest = messages.reduce((sum, m) => {
    if (typeof m.content === 'string') return sum + estimateTokensFromText(m.content);
    if (Array.isArray(m.content)) {
      return (
        sum +
        m.content.reduce(
          (inner, part) =>
            inner + (part.type === 'image_url' ? 765 : estimateTokensFromText(part.text || '')),
          0
        )
      );
    }
    return sum;
  }, 0);
  if (chatCompletionRunnerForTesting) {
    const started = Date.now();
    const res = await chatCompletionRunnerForTesting(config, messages, options);
    const latencyMs = Math.max(1, Date.now() - started);
    const promptTokens = res.usage?.promptTokens ?? estimatedPromptForTest;
    const completionTokens = res.usage?.completionTokens ?? estimateTokensFromText(res.content);
    const totalTokens = res.usage?.totalTokens ?? promptTokens + completionTokens;
    collector?.endCallOk({
      model: (config.model || 'deepseek-chat').trim(),
      promptTokens,
      completionTokens,
      totalTokens,
      latencyMs,
      estimated: !res.usage,
    });
    return {
      content: res.content,
      latencyMs,
      usage: { promptTokens, completionTokens, totalTokens },
    };
  }
  const url = normalizeChatUrl(config.baseUrl);
  const modelName = (config.model || 'deepseek-chat').trim() || 'deepseek-chat';
  const isReasoner = modelName.toLowerCase().includes('reasoner');

  let reqMaxTokens = options?.maxTokens ?? 4096;
  let includeResponseFormat = Boolean(options?.jsonMode && !isReasoner);
  let downgradedMaxTokens = false;
  let retriedEmpty = false;
  const callCtx = aiCallContextStorage.getStore();
  const estimatedPromptTokens =
    collector || callCtx
      ? messages.reduce((sum, m) => {
          if (typeof m.content === 'string') {
            return sum + estimateTokensFromText(m.content);
          }
          if (Array.isArray(m.content)) {
            return (
              sum +
              m.content.reduce(
                (inner, part) =>
                  inner +
                  (part.type === 'image_url' ? 765 : estimateTokensFromText(part.text || '')),
                0
              )
            );
          }
          return sum;
        }, 0)
      : 0;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (options?.signal?.aborted) {
      const abortErr = new Error('任务已取消');
      abortErr.name = 'AbortError';
      throw abortErr;
    }

    const body: Record<string, unknown> = {
      model: modelName,
      messages,
      max_tokens: reqMaxTokens,
    };

    if (!isReasoner) {
      body.temperature = options?.temperature ?? 0.15;
      if (includeResponseFormat) {
        body.response_format = { type: 'json_object' };
      }
    }

    collector?.beginCall({ model: modelName, baseUrl: config.baseUrl });
    const reqStartedAt = Date.now();
    let reqRes: { ok: boolean; status: number; rawBody: string; latencyMs: number };
    try {
      reqRes = await sendSingleCompletionRequest(
        url,
        config.apiKey,
        body,
        options?.signal
      );
    } catch (reqErr) {
      const errLatency = Date.now() - reqStartedAt;
      const errMsg = reqErr instanceof Error ? reqErr.message : 'AI 请求失败';
      collector?.endCallError({
        model: modelName,
        promptTokens: estimatedPromptTokens,
        latencyMs: errLatency,
        errorMessage: errMsg,
      });
      if (callCtx) {
        await persistAiCallLog(callCtx, {
          model: modelName,
          baseUrl: config.baseUrl,
          configSource: config.source,
          promptTokens: estimatedPromptTokens,
          completionTokens: 0,
          totalTokens: estimatedPromptTokens,
          estimated: true,
          latencyMs: errLatency,
          tokensPerSec: 0,
          status: 'error',
          errorMessage: errMsg,
        });
      }
      throw reqErr;
    }

    const { ok, status, rawBody, latencyMs } = reqRes;

    if (!ok) {
      if (
        status === 400 &&
        !downgradedMaxTokens &&
        reqMaxTokens > 8192 &&
        /(?:max_tokens|8192)/i.test(rawBody)
      ) {
        const retryMsg = `HTTP 400 max_tokens=${reqMaxTokens} 自动降级重试`;
        collector?.endCallError({
          model: modelName,
          promptTokens: estimatedPromptTokens,
          latencyMs,
          errorMessage: retryMsg,
        });
        if (callCtx) {
          await persistAiCallLog(callCtx, {
            model: modelName,
            baseUrl: config.baseUrl,
            configSource: config.source,
            promptTokens: estimatedPromptTokens,
            completionTokens: 0,
            totalTokens: estimatedPromptTokens,
            estimated: true,
            latencyMs,
            tokensPerSec: 0,
            status: 'error',
            errorMessage: retryMsg,
          });
        }
        downgradedMaxTokens = true;
        reqMaxTokens = 8192;
        continue;
      }

      let errMsg = `DeepSeek 接口请求失败 (HTTP ${status})`;
      try {
        const parsed = JSON.parse(rawBody);
        if (parsed?.error?.message) {
          errMsg = `${errMsg}: ${parsed.error.message}`;
        }
      } catch {
        if (rawBody) errMsg = `${errMsg}: ${rawBody.slice(0, 200)}`;
      }
      collector?.endCallError({
        model: modelName,
        promptTokens: estimatedPromptTokens,
        latencyMs,
        errorMessage: errMsg,
      });
      if (callCtx) {
        await persistAiCallLog(callCtx, {
          model: modelName,
          baseUrl: config.baseUrl,
          configSource: config.source,
          promptTokens: estimatedPromptTokens,
          completionTokens: 0,
          totalTokens: estimatedPromptTokens,
          estimated: true,
          latencyMs,
          tokensPerSec: 0,
          status: 'error',
          errorMessage: errMsg,
        });
      }
      throw new Error(errMsg);
    }

    const { content, reasoningContent, finishReason, usage } =
      parseUpstreamCompletionPayload(rawBody);

    const recordUsageSuccess = async (outText: string) => {
      if (!collector && !callCtx) return;
      const promptTokens = usage?.promptTokens ?? estimatedPromptTokens;
      const completionTokens =
        usage?.completionTokens ?? estimateTokensFromText(outText || content);
      const totalTokens = usage?.totalTokens ?? promptTokens + completionTokens;
      const estimated = !usage;
      const speed =
        completionTokens > 0
          ? roundSpeed(completionTokens / Math.max(0.05, latencyMs / 1000))
          : 0;
      collector?.endCallOk({
        model: modelName,
        promptTokens,
        completionTokens,
        totalTokens,
        latencyMs,
        estimated,
        finishReason,
      });
      if (callCtx) {
        await persistAiCallLog(callCtx, {
          model: modelName,
          baseUrl: config.baseUrl,
          configSource: config.source,
          promptTokens,
          completionTokens,
          totalTokens,
          estimated,
          latencyMs,
          tokensPerSec: speed,
          status: 'ok',
          finishReason,
        });
      }
    };

    if (content.trim().length > 0) {
      const promptTokens = usage?.promptTokens ?? estimatedPromptTokens;
      const completionTokens =
        usage?.completionTokens ?? estimateTokensFromText(reasoningContent ? `${reasoningContent}\n${content}` : content);
      const totalTokens = usage?.totalTokens ?? promptTokens + completionTokens;
      await recordUsageSuccess(reasoningContent ? `${reasoningContent}\n${content}` : content);
      return {
        content,
        latencyMs,
        finishReason,
        usage: { promptTokens, completionTokens, totalTokens },
      };
    }

    // 首次正文为空时：思考耗尽 length 则自动扩容 max_tokens 并去掉 response_format 重试；否则短暂停顿重试
    if (!retriedEmpty && !options?.signal?.aborted) {
      const retryErrMsg = `空正文重试 (finish_reason=${finishReason || 'unknown'})`;
      collector?.endCallError({
        model: modelName,
        promptTokens: usage?.promptTokens ?? estimatedPromptTokens,
        latencyMs,
        errorMessage: retryErrMsg,
      });
      if (callCtx) {
        await persistAiCallLog(callCtx, {
          model: modelName,
          baseUrl: config.baseUrl,
          configSource: config.source,
          promptTokens: usage?.promptTokens ?? estimatedPromptTokens,
          completionTokens: 0,
          totalTokens: usage?.promptTokens ?? estimatedPromptTokens,
          estimated: !usage,
          latencyMs,
          tokensPerSec: 0,
          status: 'error',
          finishReason,
          errorMessage: retryErrMsg,
        });
      }
      retriedEmpty = true;
      if (finishReason === 'length' || reasoningContent.trim().length > 0) {
        if (!downgradedMaxTokens) {
          reqMaxTokens = Math.min(32768, Math.max(reqMaxTokens * 2, 16384));
        }
        includeResponseFormat = false;
        continue;
      }
      includeResponseFormat = false;
      await waitWithAbort(500, options?.signal);
      continue;
    }

    // 若未截断但模型把 JSON 写进了 reasoning_content，在 jsonMode 下尝试直接救回合法 JSON
    if (reasoningContent.trim().length > 0 && finishReason !== 'length' && options?.jsonMode) {
      try {
        extractJsonObject(reasoningContent);
        const promptTokens = usage?.promptTokens ?? estimatedPromptTokens;
        const completionTokens = usage?.completionTokens ?? estimateTokensFromText(reasoningContent);
        const totalTokens = usage?.totalTokens ?? promptTokens + completionTokens;
        await recordUsageSuccess(reasoningContent);
        return {
          content: reasoningContent,
          latencyMs,
          finishReason,
          usage: { promptTokens, completionTokens, totalTokens },
        };
      } catch {
        // 思考文本中不含完整 JSON，继续抛出明确错误
      }
    }

    const emptyErrMsg = `空响应 (${finishReason || 'unknown'})`;
    collector?.endCallError({
      model: modelName,
      promptTokens: usage?.promptTokens ?? estimatedPromptTokens,
      latencyMs,
      errorMessage: emptyErrMsg,
    });
    if (callCtx) {
      await persistAiCallLog(callCtx, {
        model: modelName,
        baseUrl: config.baseUrl,
        configSource: config.source,
        promptTokens: usage?.promptTokens ?? estimatedPromptTokens,
        completionTokens: 0,
        totalTokens: usage?.promptTokens ?? estimatedPromptTokens,
        estimated: !usage,
        latencyMs,
        tokensPerSec: 0,
        status: 'error',
        finishReason,
        errorMessage: emptyErrMsg,
      });
    }

    if (finishReason === 'length' && reasoningContent.trim().length > 0) {
      throw createTaggedAiError(
        'AI 模型思考过程耗尽了输出长度上限（finish_reason=length），未能输出正文；请适当缩短单次文本或切换非思考模型',
        'AI_EMPTY_LENGTH'
      );
    }

    throw createTaggedAiError(
      `AI 服务返回了空响应（finish_reason=${finishReason || 'unknown'}），请稍后重试或检查模型网关配置`,
      finishReason === 'length' ? 'AI_EMPTY_LENGTH' : 'AI_EMPTY_RESPONSE'
    );
  }

  throw createTaggedAiError('AI 服务返回了空响应，请稍后重试', 'AI_EMPTY_RESPONSE');
}

export async function fetchAvailableModels(config: {
  baseUrl: string;
  apiKey: string;
}): Promise<Array<{ id: string; name?: string }>> {
  if (!config.apiKey?.trim()) {
    throw new Error('API Key 不能为空');
  }
  const url = normalizeModelsUrl(config.baseUrl);
  const res = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${config.apiKey.trim()}`,
    },
    signal: AbortSignal.timeout(15000),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`拉取模型列表失败 (HTTP ${res.status}): ${text.slice(0, 200)}`);
  }
  const data = JSON.parse(text) as {
    data?: Array<{ id?: string; name?: string }>;
  };
  const list = Array.isArray(data?.data) ? data.data : [];
  return list
    .filter((m) => Boolean(m?.id))
    .map((m) => ({ id: String(m.id), name: m.name ? String(m.name) : undefined }));
}

export async function testAIConnection(config: {
  baseUrl: string;
  apiKey: string;
  model: string;
}): Promise<{ ok: boolean; latencyMs: number; reply: string; endpoint: string }> {
  if (!config.apiKey?.trim()) {
    throw new Error('API Key 不能为空');
  }
  const { content, latencyMs } = await callDeepSeekChat(
    config,
    [{ role: 'user', content: '请只回复 OK' }],
    { temperature: 0, maxTokens: 1024 }
  );
  return {
    ok: true,
    latencyMs,
    reply: content.trim(),
    endpoint: normalizeChatUrl(config.baseUrl),
  };
}

const AI_SECTION_LABELS: Record<QuestionType, string> = {
  single: '单选题',
  multiple: '多选题',
  boolean: '判断题',
  fill: '填空题',
  short: '简答题',
};

function scanHeadingContext(
  text: string,
  state: { chapter: string; sectionLabel: string }
): void {
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const sec = matchSectionTypeHeading(line);
    if (sec) {
      state.sectionLabel = sec.type ? AI_SECTION_LABELS[sec.type] : line;
      continue;
    }
    const ch = matchChapterHeading(line);
    if (ch) {
      state.chapter = ch;
      state.sectionLabel = '';
    }
  }
}

function prependContextBannerIfNeeded(
  chunk: string,
  state: { chapter: string; sectionLabel: string }
): string {
  const firstNonEmpty =
    chunk
      .split('\n')
      .map((l) => l.trim())
      .find(Boolean) || '';
  if (matchChapterHeading(firstNonEmpty) || matchSectionTypeHeading(firstNonEmpty)) {
    return chunk;
  }
  const parts = [state.chapter, state.sectionLabel].filter(Boolean);
  if (parts.length === 0) return chunk;
  return `【续前文：${parts.join(' / ')}】\n${chunk}`;
}

function isQuestionBoundaryStart(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return false;
  // 排除 A.-H. 选项行，避免把选项当作新题起点拆开
  if (/^[A-H]\s*[.、．)）:：\s]/.test(trimmed)) return false;
  return /^(?:第\s*\d{1,4}\s*题\s*[：:.\s]*\S|\d{1,4}\s*[.、．)）]\s*\S|[（(]\s*\d{1,4}\s*[)）]\s*[.、．:：]?\s*\S)/.test(
    trimmed
  );
}

function splitAtomicQuestionUnits(rawText: string): string[] {
  const lines = rawText.replace(/\r\n/g, '\n').split('\n');
  const units: string[] = [];
  let buf: string[] = [];
  let inFence = false;

  const flush = () => {
    const text = buf.join('\n').trim();
    if (text) units.push(text);
    buf = [];
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('```')) {
      inFence = !inFence;
      buf.push(line);
      continue;
    }
    if (
      !inFence &&
      buf.length > 0 &&
      (matchChapterHeading(trimmed) ||
        matchSectionTypeHeading(trimmed) ||
        isQuestionBoundaryStart(trimmed))
    ) {
      // 保留紧邻在题号前的章节/大题型标题与紧接其后的第一道题在一起，防止孤立标题独占一块
      const prevMeaningful = [...buf].reverse().find((l) => l.trim().length > 0)?.trim() || '';
      const prevIsHeadingOnly =
        buf.every((l) => !l.trim() || matchChapterHeading(l.trim()) || matchSectionTypeHeading(l.trim())) &&
        Boolean(prevMeaningful);
      if (!prevIsHeadingOnly) {
        flush();
      }
    }
    buf.push(line);
  }
  flush();
  return units;
}

function collectChunkChapters(chunk: string, initialChapter: string): string[] {
  const found: string[] = [];
  if (initialChapter) found.push(initialChapter);
  for (const rawLine of chunk.split('\n')) {
    const ch = matchChapterHeading(rawLine);
    if (ch && !found.includes(ch)) found.push(ch);
  }
  return found;
}

function splitTextIntoChunks(rawText: string, maxChunkSize = 2000): string[] {
  const units = splitAtomicQuestionUnits(rawText);
  const chunks: string[] = [];
  const ctxState = { chapter: '', sectionLabel: '' };
  let current = '';

  const pushChunk = (rawChunk: string) => {
    const trimmed = rawChunk.trim();
    if (!trimmed) return;
    const decorated = chunks.length > 0 ? prependContextBannerIfNeeded(trimmed, ctxState) : trimmed;
    chunks.push(decorated);
    scanHeadingContext(trimmed, ctxState);
  };

  for (const unit of units) {
    if (unit.length > maxChunkSize) {
      if (current.trim()) {
        pushChunk(current);
        current = '';
      }
      const lines = unit.split('\n');
      for (const line of lines) {
        if ((current + '\n' + line).length > maxChunkSize && current.trim()) {
          pushChunk(current);
          current = line;
        } else {
          current = current ? `${current}\n${line}` : line;
        }
      }
      continue;
    }

    if ((current + '\n\n' + unit).length > maxChunkSize && current.trim()) {
      pushChunk(current);
      current = unit;
    } else {
      current = current ? `${current}\n\n${unit}` : unit;
    }
  }

  if (current.trim()) {
    pushChunk(current);
  }
  return chunks.slice(0, 120);
}

const AI_TYPE_ALIAS_MAP: Record<string, QuestionType> = {
  single: 'single',
  单选题: 'single',
  单选: 'single',
  单项选择题: 'single',
  choice: 'single',
  mcq: 'single',
  multiple: 'multiple',
  多选题: 'multiple',
  多选: 'multiple',
  多项选择题: 'multiple',
  multi: 'multiple',
  boolean: 'boolean',
  判断题: 'boolean',
  判断: 'boolean',
  是非题: 'boolean',
  true_false: 'boolean',
  tf: 'boolean',
  bool: 'boolean',
  fill: 'fill',
  填空题: 'fill',
  填空: 'fill',
  short: 'short',
  简答题: 'short',
  简答: 'short',
  问答: 'short',
  问答题: 'short',
  论述: 'short',
  论述题: 'short',
  essay: 'short',
  qa: 'short',
};

function normalizeAiQuestionType(raw: unknown): QuestionType {
  const key = String(raw ?? 'single')
    .trim()
    .toLowerCase();
  return AI_TYPE_ALIAS_MAP[key] || 'single';
}

function resolveChoiceAnswerWithOptions(
  type: QuestionType,
  rawAnswer: string,
  options: QuestionOption[]
): string {
  const canonical = normalizeCanonicalAnswer(type, rawAnswer);
  if (type === 'single') {
    if (/^[A-H]$/.test(canonical) && (options.length === 0 || options.some((o) => o.key === canonical))) {
      return canonical;
    }
    const targetNorm = rawAnswer.trim().replace(/\s+/g, '').toLowerCase();
    if (targetNorm && options.length > 0) {
      const hit = options.find((o) => o.content.trim().replace(/\s+/g, '').toLowerCase() === targetNorm);
      if (hit) return hit.key;
    }
    return canonical;
  }

  if (type === 'multiple') {
    const validSet = new Set(options.map((o) => o.key));
    if (
      /^[A-H]+$/.test(canonical) &&
      (options.length === 0 || canonical.split('').every((k) => validSet.has(k)))
    ) {
      return canonical;
    }
    const parts = rawAnswer
      .split(/[|｜,，、;\n]+/)
      .map((s) => s.trim().replace(/\s+/g, '').toLowerCase())
      .filter(Boolean);
    if (parts.length > 0 && options.length > 0) {
      const matchedKeys: string[] = [];
      for (const p of parts) {
        const hit = options.find((o) => o.content.trim().replace(/\s+/g, '').toLowerCase() === p);
        if (hit && !matchedKeys.includes(hit.key)) {
          matchedKeys.push(hit.key);
        }
      }
      if (matchedKeys.length === parts.length) {
        return matchedKeys.sort().join('');
      }
    }
    return canonical;
  }

  return canonical;
}

interface AiDraftWithMeta {
  draft: ParsedQuestionDraft;
  sourceNumber: number | null;
}

function normalizeAiDraftItemsWithMeta(
  rawItems: unknown[],
  defaultChapter = ''
): AiDraftWithMeta[] {
  const results: AiDraftWithMeta[] = [];
  for (let i = 0; i < rawItems.length; i += 1) {
    const item = rawItems[i] as Record<string, unknown>;
    if (!item || typeof item !== 'object') continue;
    const rawStem = String(item.stem ?? item.question ?? '').trim();
    if (!rawStem) continue;

    let type = normalizeAiQuestionType(item.type ?? item.question_type);
    const normalizedOpts = normalizeOptionsForType(type, item.options);

    const answerRaw = Array.isArray(item.answer)
      ? item.answer.join(type === 'fill' ? '|' : '')
      : String(item.answer ?? '');

    if (type === 'single' && normalizedOpts.length >= 2) {
      const strictNorm = normalizeCanonicalAnswer('multiple', answerRaw);
      if (/^[A-H]{2,}$/.test(strictNorm)) {
        const validSet = new Set(normalizedOpts.map((o) => o.key));
        const validLetters = strictNorm.split('').filter((k) => validSet.has(k));
        if (validLetters.length >= 2 && validLetters.length <= normalizedOpts.length) {
          type = 'multiple';
        }
      }
    }

    const formattedStem = normalizeCodeInText(rawStem);
    const formattedOptions = normalizedOpts.map((opt) =>
      opt.content.includes('```') || opt.content.includes('\n')
        ? { ...opt, content: normalizeCodeInText(opt.content) }
        : opt
    );
    const resolvedAnswer = resolveChoiceAnswerWithOptions(type, answerRaw, formattedOptions);
    const rawExp = String(item.explanation ?? item.analysis ?? '').trim();
    const formattedExp = rawExp ? normalizeCodeInText(rawExp) : '';

    const rawSourceNum = Number(item.sourceNumber ?? item.number ?? item.no);
    const sourceNumber =
      Number.isInteger(rawSourceNum) && rawSourceNum >= 1 && rawSourceNum <= 9999
        ? rawSourceNum
        : null;

    const draft = normalizeAndValidateDraft(
      {
        type,
        stem: formattedStem,
        options: formattedOptions,
        answer: resolvedAnswer,
        explanation: formattedExp,
        chapterTitle: String(item.chapterTitle ?? item.chapter ?? defaultChapter).trim(),
        difficulty: Number(item.difficulty ?? 2) || 2,
        tags: Array.isArray(item.tags) ? item.tags.map((t) => String(t).trim()).filter(Boolean) : [],
        aiInferredAnswer: Boolean(item.aiInferredAnswer),
      },
      i
    );

    results.push({ draft, sourceNumber });
  }
  return results;
}

export function normalizeAiDraftItems(rawItems: unknown[], defaultChapter = ''): ParsedQuestionDraft[] {
  return normalizeAiDraftItemsWithMeta(rawItems, defaultChapter).map((x) => x.draft);
}

export interface AiExtractOptions {
  defaultChapter?: string;
  preserveOriginalWording?: boolean;
  autoGenerateExplanation?: boolean;
  autoInferMissingAnswer?: boolean;
  existingFingerprints?: Set<string>;
  signal?: AbortSignal;
  plannerConfig?: ResolvedAIConfig;
  executorConfig?: ResolvedAIConfig;
  usePlannerExecutor?: boolean;
  onProgress?: (event: {
    phase: 'starting' | 'planning' | 'extracting' | 'reviewing' | 'validating';
    chunkIndex: number;
    totalChunks: number;
    chunkDrafts?: ParsedQuestionDraft[];
    plan?: ImportExecutionPlan;
    message?: string;
    reviewedCount?: number;
  }) => void | Promise<void>;
}

function normalizeStringList(raw: unknown, maxLen = 8): string[] {
  if (!Array.isArray(raw)) return [];
  return Array.from(
    new Set(
      raw
        .map((x) => String(x ?? '').trim())
        .filter(Boolean)
    )
  ).slice(0, maxLen);
}

function buildFallbackImportPlan(reason: string): ImportExecutionPlan {
  return {
    documentProfile: '通用题库/试卷文档（默认策略）',
    recommendedChunkSize: 2000,
    chapterStructure: [],
    skipPatterns: ['页码', '页眉页脚', '无关封面水印'],
    questionBoundaryRule: '按题号与章节/大题型标题逐题切分，保持子问与选项完整',
    answerMappingRule: '优先读取题内答案；若有文末集中答案区则按章节/题型/题号精确对齐',
    typeInferenceRule: '依据大题标题、选项特征、填空空位与答案形态判定单选/多选/判断/填空/简答',
    specialDirectives: ['原位保留所有 ![题图](/api/media/...) 图片标记'],
    needPlannerReview: true,
    fallbackReason: reason,
  };
}

function formatPlanDirectivesForExecutor(plan?: ImportExecutionPlan): string {
  if (!plan) return '';
  const lines: string[] = [
    `【决策者制定的本文档抽取方案（请严格遵守）】`,
    `- 文档特征：${plan.documentProfile}`,
  ];
  if (plan.chapterStructure.length > 0) {
    lines.push(`- 章节体系：${plan.chapterStructure.join(' / ')}`);
  }
  if (plan.skipPatterns.length > 0) {
    lines.push(`- 忽略/跳过内容：${plan.skipPatterns.join('；')}`);
  }
  if (plan.questionBoundaryRule) {
    lines.push(`- 切题边界规则：${plan.questionBoundaryRule}`);
  }
  if (plan.answerMappingRule) {
    lines.push(`- 答案匹配规则：${plan.answerMappingRule}`);
  }
  if (plan.typeInferenceRule) {
    lines.push(`- 题型判定规则：${plan.typeInferenceRule}`);
  }
  if (plan.specialDirectives.length > 0) {
    lines.push(`- 特别指令：${plan.specialDirectives.join('；')}`);
  }
  return `\n${lines.join('\n')}\n`;
}

export async function planImportStrategy(
  plannerConfig: ResolvedAIConfig,
  rawText: string,
  meta: {
    defaultChapter?: string;
    detectedAnswerKey?: boolean;
    signal?: AbortSignal;
  }
): Promise<{
  plan: ImportExecutionPlan;
  tokens: number;
  usedFallback: boolean;
}> {
  const collector = aiTelemetryStorage.getStore();
  collector?.setPhase('planning', `决策者全局规划 (${plannerConfig.model})`);

  const lines = rawText.replace(/\r\n/g, '\n').split('\n');
  const detectedChapters: string[] = [];
  const detectedSections: string[] = [];
  for (const rawLine of lines) {
    const t = rawLine.trim();
    if (!t) continue;
    const ch = matchChapterHeading(t);
    if (ch && !detectedChapters.includes(ch)) detectedChapters.push(ch);
    const sec = matchSectionTypeHeading(t);
    if (sec && !detectedSections.includes(t)) detectedSections.push(t);
  }

  let ruleSummaryText = '未运行';
  try {
    const quickDrafts = parseStructuredText(rawText, meta.defaultChapter || '');
    const errCount = quickDrafts.filter((d) => d.errors.length > 0).length;
    const warnCount = quickDrafts.filter((d) => d.warnings.length > 0).length;
    const sampleErrs = quickDrafts
      .filter((d) => d.errors.length > 0)
      .slice(0, 3)
      .map((d) => `${d.type}:${d.errors[0]}`);
    ruleSummaryText = `规则预检 ${quickDrafts.length} 题（报错 ${errCount}，警告 ${warnCount}${
      sampleErrs.length > 0 ? `，示例：${sampleErrs.join('；')}` : ''
    }）`;
  } catch {
    ruleSummaryText = '规则预检异常';
  }

  const totalLen = rawText.length;
  const head = rawText.slice(0, 900);
  const midStart = Math.max(900, Math.floor(totalLen * 0.45) - 350);
  const mid = totalLen > 1600 ? rawText.slice(midStart, midStart + 700) : '';
  const tail = totalLen > 2300 ? rawText.slice(Math.max(midStart + 700, totalLen - 700)) : '';
  const hasImages = /!\[[^\]]*\]\([^)]+\)/.test(rawText);
  const hasCode = /```|(?:public\s+class|def\s+\w+\s*\(|#include\s*<)/.test(rawText);

  const scoutPrompt = `你是题库导题系统的【决策者 / 总规划师】。请根据下方文档侦察摘要，为下游【执行者（高性价比模型）】制定一份紧凑、精确、零废话的 JSON 抽取执行方案，使执行者少走弯路、避免拆错题或漏答案。

【文档侦察统计】
- 总字符数：${totalLen}，总行数：${lines.length}
- 默认章节：${meta.defaultChapter || '（未指定）'}
- 已识别章节标题（${detectedChapters.length} 个）：${detectedChapters.slice(0, 12).join(' | ') || '无'}
- 已识别大题型标题：${detectedSections.slice(0, 10).join(' | ') || '无'}
- 是否检测到文末集中答案区：${meta.detectedAnswerKey ? '是' : '否'}
- 是否包含题图占位符 (![题图]...)：${hasImages ? '是' : '否'}
- 是否包含程序代码：${hasCode ? '是' : '否'}
- ${ruleSummaryText}（注：快速正则预检统计仅供参考，非标准排版下可能存在多拆或漏拆，一切以原文实际题目为准）

【文档首部采样】
${head}
${mid ? `\n【文档中部采样】\n${mid}\n` : ''}${tail ? `\n【文档尾部采样】\n${tail}\n` : ''}

严格只输出单个合法 JSON 对象：
{
  "documentProfile": "一句话描述文档类型、学科、排版特征与难点",
  "recommendedChunkSize": 2000,
  "chapterStructure": ["章节1", "章节2"],
  "skipPatterns": ["需要跳过的页眉页脚/讲义说明特征"],
  "questionBoundaryRule": "精确说明如何识别新题起点与题内子问",
  "answerMappingRule": "精确说明答案所在位置与提取/匹配规则（若调用方允许合理推导且纯文本客观题确无答案，可结合学科常识补充并附推导说明；若题干依赖看不到的图片信息则留空待人工复核）",
  "typeInferenceRule": "精确说明单选/多选/判断/填空/简答的判定要点",
  "specialDirectives": ["例如：保留全部 ![题图](...)；代码按2空格围栏格式化"],
  "needPlannerReview": true
}
要求：recommendedChunkSize 必须在 1200 到 3600 之间（代码/公式/超长题建议 1400~1800，短选择题建议 2400~3200）。`;

  try {
    const res = await callDeepSeekChat(
      plannerConfig,
      [
        {
          role: 'system',
          content: '你是题库导题总规划师。严格只输出单个合法 JSON 对象，不含任何额外文字。',
        },
        { role: 'user', content: scoutPrompt },
      ],
      { temperature: 0.1, jsonMode: true, maxTokens: 2048, signal: meta.signal }
    );
    const parsed = extractJsonObject<Record<string, unknown>>(res.content);
    const rawChunk = Number(parsed.recommendedChunkSize);
    const recommendedChunkSize = Number.isFinite(rawChunk)
      ? Math.min(3600, Math.max(1200, Math.round(rawChunk)))
      : 2000;
    const plan: ImportExecutionPlan = {
      documentProfile:
        String(parsed.documentProfile || '').trim().slice(0, 200) ||
        '已自动识别的混合题库文档',
      recommendedChunkSize,
      chapterStructure:
        normalizeStringList(parsed.chapterStructure, 16).length > 0
          ? normalizeStringList(parsed.chapterStructure, 16)
          : detectedChapters.slice(0, 12),
      skipPatterns: normalizeStringList(parsed.skipPatterns, 8),
      questionBoundaryRule: String(parsed.questionBoundaryRule || '').trim().slice(0, 280),
      answerMappingRule: String(parsed.answerMappingRule || '').trim().slice(0, 280),
      typeInferenceRule: String(parsed.typeInferenceRule || '').trim().slice(0, 280),
      specialDirectives: normalizeStringList(parsed.specialDirectives, 8),
      needPlannerReview: parsed.needPlannerReview !== false,
    };
    return {
      plan,
      tokens: res.usage?.totalTokens ?? estimateTokensFromText(scoutPrompt + res.content),
      usedFallback: false,
    };
  } catch (err) {
    if ((err as { name?: string })?.name === 'AbortError' || meta.signal?.aborted) {
      throw err;
    }
    const reason = err instanceof Error ? err.message : '决策者规划失败';
    return {
      plan: buildFallbackImportPlan(`决策者规划异常已安全降级：${reason.slice(0, 120)}`),
      tokens: 0,
      usedFallback: true,
    };
  }
}

function splitChunkInHalf(chunkText: string): [string, string] | null {
  const len = chunkText.length;
  if (len <= 600) return null;
  const mid = Math.floor(len / 2);
  const minPos = Math.floor(len * 0.25);
  const maxPos = Math.floor(len * 0.75);

  let bestIdx = -1;
  let bestDist = Infinity;

  let pos = chunkText.indexOf('\n\n', minPos);
  while (pos !== -1 && pos <= maxPos) {
    const dist = Math.abs(pos - mid);
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = pos;
    }
    pos = chunkText.indexOf('\n\n', pos + 2);
  }

  if (bestIdx < 0) {
    pos = chunkText.indexOf('\n', minPos);
    while (pos !== -1 && pos <= maxPos) {
      const dist = Math.abs(pos - mid);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = pos;
      }
      pos = chunkText.indexOf('\n', pos + 1);
    }
  }

  if (bestIdx < 0) {
    bestIdx = mid;
  }

  const left = chunkText.slice(0, bestIdx).trim();
  const rightRaw = chunkText.slice(bestIdx).trim();
  if (!left || !rightRaw) return null;

  const ctxState = { chapter: '', sectionLabel: '' };
  scanHeadingContext(left, ctxState);
  const right = prependContextBannerIfNeeded(rightRaw, ctxState);
  return [left, right];
}

function isSplittableExtractError(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code;
  if (code === 'AI_EMPTY_LENGTH' || code === 'AI_EMPTY_RESPONSE') return true;
  const msg = err instanceof Error ? err.message : '';
  return /空响应|finish_reason=length|不是合法的 JSON|思考过程耗尽|Unexpected end/i.test(msg);
}

export async function aiExtractQuestionsFromText(
  config: ResolvedAIConfig,
  rawText: string,
  options: AiExtractOptions = {}
): Promise<{
  drafts: ParsedQuestionDraft[];
  summary: ImportValidationSummary;
  canonicalText: string;
  chunksProcessed: number;
  detectedAnswerKey: boolean;
  dualModel?: AiDualModelSummary;
}> {
  const defaultChapter = (options.defaultChapter || '').trim();
  const preserveOriginalWording = options.preserveOriginalWording !== false;
  const autoGenerateExplanation = options.autoGenerateExplanation !== false;
  const autoInferMissingAnswer = Boolean(options.autoInferMissingAnswer);

  const useDual = Boolean(options.usePlannerExecutor);
  const plannerCfg = options.plannerConfig || config;
  const executorCfg = options.executorConfig || config;
  const collector = aiTelemetryStorage.getStore();

  let plannerCalls = 0;
  let executorCalls = 0;
  let plannerTokens = 0;
  let executorTokens = 0;
  let reviewedCount = 0;
  let executionPlan: ImportExecutionPlan | undefined;

  const { bodyText, answerKeyText } = extractAnswerKeySection(rawText);
  const detectedAnswerKey = Boolean(answerKeyText);

  if (useDual) {
    await options.onProgress?.({
      phase: 'planning',
      chunkIndex: 0,
      totalChunks: 0,
      message: `决策者模型 (${plannerCfg.model}) 正在侦察文档结构与制定抽取方案...`,
    });
    const planRes = await planImportStrategy(plannerCfg, bodyText || rawText, {
      defaultChapter,
      detectedAnswerKey,
      signal: options.signal,
    });
    executionPlan = planRes.plan;
    if (!planRes.usedFallback) {
      plannerCalls += 1;
      plannerTokens += planRes.tokens;
    }
    await options.onProgress?.({
      phase: 'planning',
      chunkIndex: 0,
      totalChunks: 0,
      plan: executionPlan,
      message: executionPlan.fallbackReason
        ? `决策者已降级默认策略，交由执行者 (${executorCfg.model}) 处理`
        : `决策者规划完成：${executionPlan.documentProfile}（推荐分块 ${executionPlan.recommendedChunkSize} 字）`,
    });
  }

  const chunkSize = executionPlan?.recommendedChunkSize ?? 2000;
  const chunks = splitTextIntoChunks(bodyText || rawText, chunkSize);
  const collectedWithMeta: AiDraftWithMeta[] = [];
  const planDirectiveBlock = useDual ? formatPlanDirectivesForExecutor(executionPlan) : '';

  await options.onProgress?.({
    phase: 'starting',
    chunkIndex: 0,
    totalChunks: chunks.length,
    ...(executionPlan ? { plan: executionPlan } : {}),
  });

  const buildChunkPrompt = (chunk: string, chunkLabel: string, scopedAnswerKey: string) =>
    `你是专业的题库标准化清洗引擎。请把下方的原始文档、试卷或笔记片段，严格清洗并转换为遵循 kaoshibao.qbank.v1 规范的结构化 JSON 数据流。

【必须严格遵守的 JSON 与数据流规范】
1. 严格只输出一个合法 JSON 对象，结构固定为：{"schemaVersion":"kaoshibao.qbank.v1","questions":[...]}。严禁输出 Markdown 代码块围栏之外的任何解释文字，严禁出现未转义换行（字符串值内换行必须写成 \\n、双引号必须写成 \\"）或尾随逗号。
2. **零漏题、零篡改选项原则**：必须逐题完整提取本段中出现的每一道题，严禁合并、跳过或凭空省略任何选项。
3. 自动剔除无关页码（如 "第 3 页 / 共 12 页"）、页眉页脚、零宽字符与水印文字。
4. 每道题的字段规范：
   - "sourceNumber": 原文题号整数（如 1、12）；无题号时填 null。
   - "type": 只能是 "single" | "multiple" | "boolean" | "fill" | "short"
     * 重要：凡属于「判断题 / 是非题」大题分组（或「续前文：.../ 判断题」）下的题目，即使原文无选项、无内联答案或句末带 "(    )"，type 也必须严格设为 "boolean"，严禁误判为 "short" 或 "fill"！
     * 若选择题明确包含 ≥2 个正确选项，type 必须设为 "multiple"，严禁标为 "single"。
   - "stem": 题干正文。
     * 去掉前导序号（如 "1." / "(1)" / "第1题："）和题型标签（如 "[单选]"）；修复 OCR/PDF 异常断行；填空空位统一写成 "（____）"；${preserveOriginalWording ? '其余文字务必忠实保留原题措辞，不要随意改写。' : '可适度润色不通顺语句。'}
     * **题图保留规范（关键）**：若原文或选项、解析中已含有 Markdown 图片标记（如 \`![题图](/api/media/...)\`），必须在对应的 stem、options 或 explanation 原位完整保留，严禁删除或改写图片路径。
     * **代码格式化规范（关键）**：若题干或解析中包含多行/多语句代码（如 Java/C/C++/Python/JS/SQL），必须完整包裹在标准围栏代码块中（示例：\`\`\`java\\npublic class Test {\\n  ...\\n}\\n\`\`\`），采用 **2 空格标准缩进**、控制关键字与运算符空格规范（如 \`if (a == 1) {\`、\`boolean b = false;\`）；短代码片段或变量/表达式使用行内反引号 \`int a = 1;\` 包裹。
   - "options":
     * single / multiple: 必须为对象数组 [{"key":"A","content":"..."}, {"key":"B","content":"..."}]（保留原文全部选项，去掉 "A." 等前缀，严禁把选项本身写成字母答案或合并多个选项）
     * boolean: 固定 [{"key":"A","content":"正确"}, {"key":"B","content":"错误"}]
     * fill / short: 固定 []
   - "answer":
     * single: **只能填单个选项字母**（如 "B"，严禁填选项正文）
     * multiple: **按字母升序拼合的选项字母**（如 "ABD"）
     * boolean: 只能填 "A"（代表正确 / √ / 对）或 "B"（代表错误 / × / X / 错）
     * fill: 多空用 "|" 分隔如 "22|5432"（顺序与题干 （____） 空位严格一一对应）
     * short: 参考答案要点
     * ${autoInferMissingAnswer ? '若原文及参考答案区均未提供答案：请**先在 explanation 中逐步推导/逐行模拟代码执行或核对知识点**，确认结论无误后再写出匹配的 answer，并同时设置 "aiInferredAnswer": true（强制保证 explanation 结论与 answer 完全一致）；若原文或下方参考答案区可查到答案，设置 "aiInferredAnswer": false。' : '如果原文和下方参考答案区都没有给出答案，请将 "answer" 留空 ""，不要凭空捏造！'}
   - "explanation": ${autoGenerateExplanation ? '若原文无解析，请简明补充一条核心考点/推导解析；涉及代码请使用标准反引号或代码块。' : '仅保留原文中的解析，原文无解析则留空 ""。'}
   - "chapterTitle": 所属章节（如 "习题1" / "第一章"；若原文无章节名，填入 "${defaultChapter}"）
   - "difficulty": 1~5 整数（默认 2）
   - "tags": 字符串数组（1~3 个核心考点词）

【标准输出 Few-Shot 示例】
{
  "schemaVersion": "kaoshibao.qbank.v1",
  "questions": [
    {
      "sourceNumber": 1,
      "type": "single",
      "stem": "阅读以下 Java 代码，其运行结果为（____）：\\n\`\`\`java\\npublic class Demo {\\n  public static void main(String[] args) {\\n    boolean ok = false;\\n    if (ok = true) {\\n      System.out.print(\\"YES\\");\\n    } else {\\n      System.out.print(\\"NO\\");\\n    }\\n  }\\n}\\n\`\`\`",
      "options": [{"key":"A","content":"YES"},{"key":"B","content":"NO"},{"key":"C","content":"编译错误"},{"key":"D","content":"无输出"}],
      "answer": "A",
      "explanation": "\`ok = true\` 是赋值表达式且结果为 \`true\`，故进入 \`if\` 分支输出 YES。",
      "chapterTitle": "Java流程控制",
      "difficulty": 2,
      "tags": ["Java", "条件语句"],
      "aiInferredAnswer": false
    },
    {
      "sourceNumber": 2,
      "type": "fill",
      "stem": "HTTPS 默认端口是（____），SSH 默认端口是（____）。",
      "options": [],
      "answer": "443|22",
      "explanation": "HTTPS 使用 443，SSH 使用 22。",
      "chapterTitle": "网络协议",
      "difficulty": 1,
      "tags": ["端口"],
      "aiInferredAnswer": false
    }
  ]
}
${planDirectiveBlock}${
  scopedAnswerKey
    ? `\n【本段关联的原文集中参考答案区（请优先按「章节 -> 题型 -> 原题号 sourceNumber」精准核对并回填答案，严禁跨章节借用）】\n"""\n${scopedAnswerKey}\n"""\n`
    : ''
}
【待清洗转换的文本块（${chunkLabel}）】
"""
${chunk}
"""`;

  const extractChunkWithFallback = async (
    chunkText: string,
    chunkLabel: string,
    scopedAnswerKey: string,
    depth = 0
  ): Promise<AiDraftWithMeta[]> => {
    if (options.signal?.aborted) {
      const abortErr = new Error('任务已取消');
      abortErr.name = 'AbortError';
      throw abortErr;
    }

    try {
      const targetCfg = useDual ? executorCfg : config;
      collector?.setPhase(
        'extracting',
        useDual ? `执行者 · ${chunkLabel}` : chunkLabel
      );
      const callRes = await callDeepSeekChat(
        targetCfg,
        [
          {
            role: 'system',
            content:
              '你是 kaoshibao.qbank.v1 题库清洗引擎。严格只输出一个合法 JSON 对象 {"schemaVersion":"kaoshibao.qbank.v1","questions":[...]}，所有字符串内的换行与双引号必须严格 JSON 转义，严禁输出任何多余文本。',
          },
          { role: 'user', content: buildChunkPrompt(chunkText, chunkLabel, scopedAnswerKey) },
        ],
        { temperature: 0, jsonMode: true, maxTokens: 16384, signal: options.signal }
      );
      if (useDual) {
        executorCalls += 1;
        executorTokens += callRes.usage?.totalTokens ?? 0;
      }

      const parsed = extractJsonObject<{ questions?: unknown[] }>(callRes.content);
      const items = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed.questions)
          ? parsed.questions
          : [];
      return normalizeAiDraftItemsWithMeta(items, defaultChapter);
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError' || options.signal?.aborted) {
        throw err;
      }
      if (depth < 2 && isSplittableExtractError(err)) {
        const pair = splitChunkInHalf(chunkText);
        if (pair) {
          const leftDrafts = await extractChunkWithFallback(
            pair[0],
            `${chunkLabel}·上半`,
            scopedAnswerKey,
            depth + 1
          );
          const rightDrafts = await extractChunkWithFallback(
            pair[1],
            `${chunkLabel}·下半`,
            scopedAnswerKey,
            depth + 1
          );
          return [...leftDrafts, ...rightDrafts];
        }
      }
      throw err;
    }
  };

  const ctxTracker = { chapter: '', sectionLabel: '' };
  for (let idx = 0; idx < chunks.length; idx += 1) {
    const chunk = chunks[idx];
    const chunkChapters = collectChunkChapters(chunk, ctxTracker.chapter || defaultChapter);
    const scopedAnswerKey = answerKeyText
      ? extractChapterAnswerKeySlice(answerKeyText, chunkChapters)
      : '';
    scanHeadingContext(chunk, ctxTracker);

    const normalizedChunk = await extractChunkWithFallback(
      chunk,
      `第 ${idx + 1}/${chunks.length} 段`,
      scopedAnswerKey,
      0
    );
    collectedWithMeta.push(...normalizedChunk);

    await options.onProgress?.({
      phase: 'extracting',
      chunkIndex: idx + 1,
      totalChunks: chunks.length,
      chunkDrafts: normalizedChunk.map((x) => x.draft),
    });
  }

  if (options.signal?.aborted) {
    const abortErr = new Error('任务已取消');
    abortErr.name = 'AbortError';
    throw abortErr;
  }

  // 若检测到原文文末集中参考答案区，用确定性分层查表做一次答案对齐与纠偏（防止 LLM 串号或猜错）
  let alignedDrafts = collectedWithMeta.map((x) => x.draft);
  if (detectedAnswerKey && answerKeyText) {
    const structuredKey = parseStructuredAnswerKey(answerKeyText);
    if (structuredKey.totalEntries > 0) {
      const sectionCounters = new Map<string, number>();
      alignedDrafts = collectedWithMeta.map((entry, idx) => {
        const d = entry.draft;
        const secKey = `${d.chapterTitle}::${d.type}`;
        const sectionOrdinal = (sectionCounters.get(secKey) || 0) + 1;
        sectionCounters.set(secKey, sectionOrdinal);

        const hitRaw = lookupHierarchicalAnswer(
          structuredKey,
          d.chapterTitle,
          d.type,
          entry.sourceNumber,
          sectionOrdinal,
          idx + 1
        );
        if (!hitRaw) return d;

        const resolvedHit = resolveChoiceAnswerWithOptions(d.type, hitRaw, d.options);
        const checked = normalizeAndValidateDraft(
          {
            ...d,
            answer: resolvedHit,
            aiInferredAnswer: false,
          },
          idx
        );
        if (checked.errors.length > 0) return d;

        const shouldReplace =
          !d.answer.trim() ||
          d.aiInferredAnswer ||
          (entry.sourceNumber !== null && checked.answer !== d.answer);
        return shouldReplace ? checked : d;
      });
    }
  }

  await options.onProgress?.({
    phase: 'validating',
    chunkIndex: chunks.length,
    totalChunks: chunks.length,
  });

  let validated = validateDraftBatch(alignedDrafts, options.existingFingerprints);

  // 阶段 3（决策者-执行者模式）：仅筛选存在报错或填空空位不匹配警告的疑难题目交由决策者强模型定向终审
  if (useDual && executionPlan?.needPlannerReview !== false && !options.signal?.aborted) {
    const suspectIndices: number[] = [];
    validated.drafts.forEach((d, idx) => {
      const hasSlotMismatch = d.warnings.some((w) => w.includes('填空位'));
      if (d.errors.length > 0 || hasSlotMismatch) {
        suspectIndices.push(idx);
      }
    });
    const reviewIndices = suspectIndices.slice(0, 24);
    if (reviewIndices.length > 0) {
      await options.onProgress?.({
        phase: 'reviewing',
        chunkIndex: chunks.length,
        totalChunks: chunks.length,
        reviewedCount: reviewIndices.length,
        message: `决策者模型 (${plannerCfg.model}) 正在对 ${reviewIndices.length} 道疑难/报错题执行定向终审复核...`,
      });
      collector?.setPhase('reviewing', `决策者终审复核 (${reviewIndices.length} 题)`);
      try {
        const reviewed = await aiRepairQuestions(plannerCfg, validated.drafts, {
          onlyIndices: reviewIndices,
          fillMissingExplanation: autoGenerateExplanation,
          existingFingerprints: options.existingFingerprints,
          signal: options.signal,
        });
        validated = {
          drafts: reviewed.drafts,
          summary: reviewed.summary,
        };
        reviewedCount = reviewed.repairedCount;
        plannerCalls += reviewed.plannerCalls ?? 0;
        plannerTokens += reviewed.plannerTokens ?? 0;
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError' || options.signal?.aborted) {
          throw err;
        }
        // 终审失败保留执行者已抽取结果
      }
    }
  } else {
    // 开启自动补全缺失答案时，若仍有格式错误残缺草稿（不超过 24 题），自动走一轮 AI 定向修复
    const errorCount = validated.drafts.filter((d) => d.errors.length > 0).length;
    if (autoInferMissingAnswer && errorCount > 0 && errorCount <= 24 && !options.signal?.aborted) {
      try {
        const repaired = await aiRepairQuestions(config, validated.drafts, {
          fillMissingExplanation: autoGenerateExplanation,
          existingFingerprints: options.existingFingerprints,
        });
        validated = {
          drafts: repaired.drafts,
          summary: repaired.summary,
        };
      } catch {
        // 定向修复失败时保留已抽取的校验结果
      }
    }
  }

  const dualModelSummary: AiDualModelSummary | undefined = useDual
    ? {
        enabled: true,
        plannerModel: plannerCfg.model,
        executorModel: executorCfg.model,
        ...(executionPlan ? { plan: executionPlan } : {}),
        plannerCalls,
        executorCalls,
        plannerTokens,
        executorTokens,
        reviewedCount,
      }
    : undefined;

  if (dualModelSummary) {
    collector?.setDualModel(dualModelSummary);
  }

  return {
    drafts: validated.drafts,
    summary: validated.summary,
    canonicalText: formatDraftsToCanonicalText(validated.drafts),
    chunksProcessed: chunks.length,
    detectedAnswerKey,
    ...(dualModelSummary ? { dualModel: dualModelSummary } : {}),
  };
}

export interface AiRepairProgressEvent {
  phase: 'starting' | 'batch' | 'done';
  batchIndex: number;
  totalBatches: number;
  processedCount: number;
  totalTargetCount: number;
  repairedCount: number;
  message: string;
  batchChanges?: AiRepairChangeItem[];
}

export async function aiRepairQuestions(
  config: ResolvedAIConfig,
  drafts: ParsedQuestionDraft[],
  options?: {
    fillMissingExplanation?: boolean;
    existingFingerprints?: Set<string>;
    signal?: AbortSignal;
    plannerConfig?: ResolvedAIConfig;
    executorConfig?: ResolvedAIConfig;
    onlyIndices?: number[];
    onProgress?: (ev: AiRepairProgressEvent) => void | Promise<void>;
  }
): Promise<{
  drafts: ParsedQuestionDraft[];
  summary: ImportValidationSummary;
  canonicalText: string;
  repairedCount: number;
  changes: AiRepairChangeItem[];
  plannerCalls?: number;
  executorCalls?: number;
  plannerTokens?: number;
  executorTokens?: number;
}> {
  const fillExp = options?.fillMissingExplanation !== false;
  const targetIndices: number[] = [];
  if (Array.isArray(options?.onlyIndices)) {
    for (const idx of options.onlyIndices) {
      if (Number.isInteger(idx) && idx >= 0 && idx < drafts.length && !targetIndices.includes(idx)) {
        targetIndices.push(idx);
      }
    }
  } else {
    drafts.forEach((d, idx) => {
      if (d.errors.length > 0 || (fillExp && !d.explanation.trim()) || d.warnings.length > 0) {
        targetIndices.push(idx);
      }
    });
  }

  if (targetIndices.length === 0) {
    const validated = validateDraftBatch(drafts, options?.existingFingerprints);
    await options?.onProgress?.({
      phase: 'done',
      batchIndex: 0,
      totalBatches: 0,
      processedCount: 0,
      totalTargetCount: 0,
      repairedCount: 0,
      message: '当前全部题目答案与解析已完整规范，无需补全修复',
      batchChanges: [],
    });
    return {
      drafts: validated.drafts,
      summary: validated.summary,
      canonicalText: formatDraftsToCanonicalText(validated.drafts),
      repairedCount: 0,
      changes: [],
    };
  }

  const nextDrafts = drafts.map((d) => ({ ...d }));
  const allChanges: AiRepairChangeItem[] = [];
  let repairedCount = 0;
  let plannerCalls = 0;
  let executorCalls = 0;
  let plannerTokens = 0;
  let executorTokens = 0;
  const batchSize = 6;
  const collector = aiTelemetryStorage.getStore();

  const useDualSplit = Boolean(
    !options?.onlyIndices &&
      options?.plannerConfig &&
      options?.executorConfig &&
      (options.plannerConfig.model !== options.executorConfig.model ||
        options.plannerConfig.baseUrl !== options.executorConfig.baseUrl)
  );

  interface RepairWorkGroup {
    role: 'planner' | 'executor' | 'default';
    label: string;
    cfg: ResolvedAIConfig;
    indices: number[];
  }

  const workGroups: RepairWorkGroup[] = [];
  if (useDualSplit && options?.plannerConfig && options?.executorConfig) {
    const hardIndices: number[] = [];
    const explainOnlyIndices: number[] = [];
    for (const idx of targetIndices) {
      const d = drafts[idx];
      const hasHardIssue =
        d.errors.length > 0 || d.warnings.some((w) => w.includes('填空位'));
      if (hasHardIssue) {
        hardIndices.push(idx);
      } else {
        explainOnlyIndices.push(idx);
      }
    }
    if (hardIndices.length > 0) {
      workGroups.push({
        role: 'planner',
        label: '决策者修复',
        cfg: options.plannerConfig,
        indices: hardIndices,
      });
    }
    if (explainOnlyIndices.length > 0) {
      workGroups.push({
        role: 'executor',
        label: '执行者补解析',
        cfg: options.executorConfig,
        indices: explainOnlyIndices,
      });
    }
  } else {
    workGroups.push({
      role: options?.onlyIndices ? 'planner' : 'default',
      label: options?.onlyIndices ? '决策者复核' : '补全',
      cfg: config,
      indices: targetIndices,
    });
  }

  const totalBatches = workGroups.reduce(
    (sum, g) => sum + Math.ceil(g.indices.length / batchSize),
    0
  );

  await options?.onProgress?.({
    phase: 'starting',
    batchIndex: 0,
    totalBatches,
    processedCount: 0,
    totalTargetCount: targetIndices.length,
    repairedCount: 0,
    message: useDualSplit
      ? `共扫描到 ${targetIndices.length} 道待处理题目，已按难度分流（决策者修复 + 执行者补解析），共 ${totalBatches} 批…`
      : `共扫描到 ${targetIndices.length} 道待修复/补全解析与答案的题目，分 ${totalBatches} 批处理…`,
  });

  let batchNo = 0;
  let processedCount = 0;

  for (const group of workGroups) {
    for (let start = 0; start < group.indices.length; start += batchSize) {
      if (options?.signal?.aborted) {
        const abortErr = new Error('任务已取消');
        abortErr.name = 'AbortError';
        throw abortErr;
      }

      batchNo += 1;
      const batchIdx = group.indices.slice(start, start + batchSize);
      collector?.setPhase(
        group.role === 'planner' ? 'reviewing' : 'repair',
        `第 ${batchNo}/${totalBatches} 批${group.label}`
      );

      const payload = batchIdx.map((origIdx) => {
        const item = nextDrafts[origIdx];
        return {
          index: origIdx,
          type: item.type,
          stem: item.stem,
          options: item.options,
          answer: item.answer,
          explanation: item.explanation,
          errors: item.errors,
          warnings: item.warnings,
        };
      });

      const prompt = `下面是一批存在格式问题（如缺答案、选项/题型不匹配、填空空位数量不符、缺解析）的试题草稿。请按 kaoshibao.qbank.v1 标准逐题修复：
1. 若某题原本没有 answer，请推导并补全标准答案；若原题标注为多选但只有1个正确项，请把 type 修正为 "single"（或补充正确项）；
2. 若填空题题干空位数量与 answer 用 "|" 分隔的数量不一致，请修正题干 （____） 空位或规范化答案；
3. 为每道缺少 explanation 的题目补充精准简明的解析；
4. 保持每道题对应的 "index" 数值不变！

严格输出 JSON：
{
  "repaired": [
    {
      "index": 0,
      "type": "single|multiple|boolean|fill|short",
      "stem": "修复后题干",
      "options": [{"key":"A","content":"..."}],
      "answer": "修复后答案",
      "explanation": "完整解析",
      "aiInferredAnswer": true
    }
  ]
}

待修复试题列表：
${JSON.stringify(payload, null, 2)}`;

      const callRes = await callDeepSeekChat(
        group.cfg,
        [
          { role: 'system', content: '你是题库质检专家，只输出严格 JSON。' },
          { role: 'user', content: prompt },
        ],
        { temperature: 0.15, jsonMode: true, maxTokens: 16384, signal: options?.signal }
      );
      if (group.role === 'planner') {
        plannerCalls += 1;
        plannerTokens += callRes.usage?.totalTokens ?? 0;
      } else if (group.role === 'executor') {
        executorCalls += 1;
        executorTokens += callRes.usage?.totalTokens ?? 0;
      }

      const parsed = extractJsonObject<{ repaired?: Array<Record<string, unknown>> }>(callRes.content);
      const list = Array.isArray(parsed.repaired) ? parsed.repaired : [];
      const batchChanges: AiRepairChangeItem[] = [];

      for (const fixed of list) {
        const idx = Number(fixed.index);
        if (!Number.isInteger(idx) || idx < 0 || idx >= nextDrafts.length) continue;
        const orig = nextDrafts[idx];
        const merged = normalizeAndValidateDraft(
          {
            ...orig,
            type: (fixed.type as QuestionType) || orig.type,
            stem: String(fixed.stem ?? orig.stem),
            options: Array.isArray(fixed.options) ? (fixed.options as QuestionOption[]) : orig.options,
            answer: String(fixed.answer ?? orig.answer),
            explanation: String(fixed.explanation ?? orig.explanation),
            aiInferredAnswer: !orig.answer.trim() ? true : orig.aiInferredAnswer,
          },
          idx
        );
        nextDrafts[idx] = merged;
        repairedCount += 1;

        const changeItem: AiRepairChangeItem = {
          index: idx + 1,
          tempId: orig.tempId,
          stem: merged.stem.slice(0, 140),
          oldType: orig.type,
          newType: merged.type,
          oldAnswer: orig.answer || '',
          newAnswer: merged.answer || '',
          oldExplanation: orig.explanation || '',
          newExplanation: merged.explanation || '',
          answerFilled:
            (!orig.answer.trim() && Boolean(merged.answer.trim())) ||
            orig.answer.trim() !== merged.answer.trim(),
          explanationFilled:
            (!orig.explanation.trim() && Boolean(merged.explanation.trim())) ||
            orig.explanation.trim() !== merged.explanation.trim(),
        };
        batchChanges.push(changeItem);
        allChanges.push(changeItem);
      }

      processedCount += batchIdx.length;
      await options?.onProgress?.({
        phase: 'batch',
        batchIndex: batchNo,
        totalBatches,
        processedCount,
        totalTargetCount: targetIndices.length,
        repairedCount,
        message: `已完成第 ${batchNo} / ${totalBatches} 批·${group.label}（已处理 ${processedCount}/${targetIndices.length} 题，累计修复 ${repairedCount} 题）`,
        batchChanges,
      });
    }
  }

  const validated = validateDraftBatch(nextDrafts, options?.existingFingerprints);
  return {
    drafts: validated.drafts,
    summary: validated.summary,
    canonicalText: formatDraftsToCanonicalText(validated.drafts),
    repairedCount,
    changes: allChanges,
    ...(plannerCalls > 0 ? { plannerCalls, plannerTokens } : {}),
    ...(executorCalls > 0 ? { executorCalls, executorTokens } : {}),
  };
}

export async function aiGenerateQuestionsFromTopic(
  config: ResolvedAIConfig,
  params: {
    topicOrMaterial: string;
    singleCount: number;
    multipleCount: number;
    booleanCount: number;
    fillCount: number;
    shortCount: number;
    difficulty: number;
    chapterTitle?: string;
  }
): Promise<{
  drafts: ParsedQuestionDraft[];
  summary: ImportValidationSummary;
  canonicalText: string;
}> {
  const total =
    params.singleCount +
    params.multipleCount +
    params.booleanCount +
    params.fillCount +
    params.shortCount;
  if (total <= 0 || total > 30) {
    throw new Error('单次 AI 出题总数须在 1 到 30 题之间');
  }

  const prompt = `请根据以下主题或复习材料，精准命制 ${total} 道严格符合 kaoshibao.qbank.v1 规范的高质量中文考试题：
- 单选题 (single)：${params.singleCount} 道（每题4个选项 A-D）
- 多选题 (multiple)：${params.multipleCount} 道（每题4个选项 A-D，至少2个正确项，答案按字母升序如 ABD）
- 判断题 (boolean)：${params.booleanCount} 道（options 固定为 A:正确, B:错误，答案填 A 或 B）
- 填空题 (fill)：${params.fillCount} 道（题干空位统一写成 （____），多空答案用 | 分隔）
- 简答题 (short)：${params.shortCount} 道
- 目标难度等级：${params.difficulty}（1最简单 ~ 5最难）

请严格输出合法 JSON：
{
  "questions": [
    {
      "type": "single|multiple|boolean|fill|short",
      "stem": "题干",
      "options": [{"key": "A", "content": "..."}],
      "answer": "标准答案",
      "explanation": "清晰详尽的解析",
      "chapterTitle": "${params.chapterTitle || ''}",
      "difficulty": ${params.difficulty},
      "tags": ["核心考点"]
    }
  ]
}

主题或材料：
"""
${params.topicOrMaterial.slice(0, 6000)}
"""`;

  const { content } = await callDeepSeekChat(
    config,
    [
      { role: 'system', content: '你是资深命题专家，只返回标准 JSON 格式试题。' },
      { role: 'user', content: prompt },
    ],
    { temperature: 0.4, jsonMode: true, maxTokens: 16384 }
  );

  const parsed = extractJsonObject<{ questions?: unknown[] }>(content);
  const items = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed.questions)
      ? parsed.questions
      : [];
  const normalized = normalizeAiDraftItems(items, params.chapterTitle || '');
  const validated = validateDraftBatch(normalized);
  return {
    drafts: validated.drafts,
    summary: validated.summary,
    canonicalText: formatDraftsToCanonicalText(validated.drafts),
  };
}

export function normalizeAiExplainOutput(
  parsed: { analysis?: unknown; keyPoint?: unknown; mnemonic?: unknown },
  fallbackRaw: string
): { analysis: string; keyPoint: string; mnemonic: string } {
  const cleanSingleLine = (raw: unknown, prefixRe: RegExp, fallback: string): string => {
    let text = String(raw ?? '')
      .replace(/\r\n?/g, '\n')
      .replace(/\\r\\n?|\\n/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    text = text.replace(/^\*{1,2}(.+?)\*{1,2}$/, '$1').trim();
    text = text.replace(prefixRe, '').replace(/^\*{1,2}(.+?)\*{1,2}$/, '$1').trim();
    return text || fallback;
  };

  let analysis = String(parsed.analysis ?? fallbackRaw ?? '').replace(/\r\n?/g, '\n');
  if (analysis.includes('\\n')) {
    const escapedCount = (analysis.match(/\\n/g) || []).length;
    const realCount = (analysis.match(/\n/g) || []).length;
    if (escapedCount >= 2 && realCount <= 1) {
      analysis = analysis.replace(/\\r\\n?/g, '\n').replace(/\\n/g, '\n');
    }
  }
  analysis = analysis
    .replace(/\t/g, '  ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return {
    keyPoint: cleanSingleLine(parsed.keyPoint, /^(?:核心)?考点[：:]\s*/, '核心概念辨析'),
    analysis,
    mnemonic: cleanSingleLine(parsed.mnemonic, /^(?:记忆)?口诀[：:]\s*/, ''),
  };
}

export async function aiExplainQuestion(
  config: ResolvedAIConfig,
  params: {
    type: QuestionType;
    stem: string;
    options: QuestionOption[];
    answer: string;
    explanation?: string;
    userAnswer?: string;
    ragReferences?: Array<{
      stem: string;
      answer: string;
      explanation: string;
      similarity?: number;
    }>;
  }
): Promise<{ analysis: string; keyPoint: string; mnemonic: string }> {
  const optionsText = params.options.map((o) => `${o.key}. ${o.content}`).join('\n');
  const isChoice = params.type === 'single' || params.type === 'multiple';
  const ragBlock =
    Array.isArray(params.ragReferences) && params.ragReferences.length > 0
      ? `\n\n【题库相似参考题及标准解析（经 BGE-M3 语义检索，仅供对齐考点与术语，请结合本题独立验证）】\n${params.ragReferences
          .map(
            (r, idx) =>
              `${idx + 1}. 参考题干：${r.stem}\n   参考答案：${r.answer}\n   参考解析：${r.explanation}`
          )
          .join('\n')}`
      : '';
  const prompt = `请为考生深度讲解下面这道题，帮助彻底吃透考点并避坑：
题型：${params.type}
题干：${params.stem}
${optionsText ? `选项：\n${optionsText}` : ''}
标准答案：${params.answer}
${params.userAnswer ? `考生作答：${params.userAnswer}` : ''}
${params.explanation ? `已有简略解析：${params.explanation}` : ''}${ragBlock}

请返回严格 JSON 格式（不要输出 Markdown 表格，不要多余装饰符号）：
{
  "keyPoint": "一句话概括核心考点（不要带“核心考点：”前缀）",
  "analysis": "结构化 Markdown 深度解析，必须按以下三段组织且段落清晰换行：\n### 正确答案解析\n简明说明为什么标准答案 ${params.answer} 正确。\n\n### ${isChoice ? '干扰项逐一排错' : '常见误区与评分要点'}\n${isChoice ? '- **X 选项**：说明该干扰项错在哪里' : '- 列出常见错误写法或漏答要点'}\n\n### 易错陷阱与避坑\n- 指出本题最容易踩的思维陷阱",
  "mnemonic": "一句简明易记的口诀或秒杀技巧（不要带“记忆口诀：”前缀）"
}

格式要求：涉及多行代码时请使用标准围栏代码块（如 \`\`\`java\\n...\\n\`\`\`），行内变量/表达式用反引号 \`...\` 包裹，保持要点分明、排版整洁。`;

  const { content } = await callDeepSeekChat(
    config,
    [
      { role: 'system', content: '你是耐心、精准的备考名师，只返回标准 JSON，解析使用整洁规范的 Markdown。' },
      { role: 'user', content: prompt },
    ],
    { temperature: 0.3, jsonMode: true, maxTokens: 4096 }
  );

  const parsed = extractJsonObject<{ analysis?: string; keyPoint?: string; mnemonic?: string }>(content);
  return normalizeAiExplainOutput(parsed, content);
}

export async function aiGenerateSimilarQuestion(
  config: ResolvedAIConfig,
  params: {
    type: QuestionType;
    stem: string;
    options: QuestionOption[];
    answer: string;
    chapterTitle?: string;
  }
): Promise<ParsedQuestionDraft> {
  const optionsText = params.options.map((o) => `${o.key}. ${o.content}`).join('\n');
  const prompt = `请根据下面这道原题的核心考点，出一道“举一反三”的全新变式题（不要照抄原题题干，而是换个角度或结合场景考查同一知识点，题型保持一致为 ${params.type}）：
原题：${params.stem}
${optionsText ? `原选项：\n${optionsText}` : ''}
原答案：${params.answer}

严格返回 JSON：
{
  "type": "${params.type}",
  "stem": "全新变式题题干",
  "options": [{"key": "A", "content": "..."}],
  "answer": "标准答案",
  "explanation": "变式题解析及与原题考点的联系",
  "chapterTitle": "${params.chapterTitle || ''}",
  "difficulty": 2,
  "tags": ["举一反三"]
}`;

  const { content } = await callDeepSeekChat(
    config,
    [
      { role: 'system', content: '你是资深命题教研员，只输出严格 JSON。' },
      { role: 'user', content: prompt },
    ],
    { temperature: 0.5, jsonMode: true, maxTokens: 4096 }
  );

  const parsed = extractJsonObject<Record<string, unknown>>(content);
  const drafts = normalizeAiDraftItems([parsed], params.chapterTitle || '');
  if (drafts.length === 0) {
    throw new Error('AI 未能生成有效变式题，请重试');
  }
  return drafts[0];
}

export interface AiQuestionRatingInput {
  id: string;
  type: QuestionType;
  stem: string;
  options: QuestionOption[];
  answer: string;
  explanation?: string;
}

export interface AiQuestionRatingResult {
  id: string;
  difficulty: number;
  starRating: number;
  reason: string;
}

type AiRatingBatchRunner = (
  config: ResolvedAIConfig,
  items: AiQuestionRatingInput[]
) => Promise<AiQuestionRatingResult[]>;

let ratingRunnerForTesting: AiRatingBatchRunner | null = null;

export function setAiRatingBatchRunnerForTesting(fn: AiRatingBatchRunner | null): void {
  ratingRunnerForTesting = fn;
}

function clampRatingInt(val: unknown, min: number, max: number, fallback: number): number {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.round(Math.min(max, Math.max(min, num)));
}

export interface AiRateQuestionsOptions {
  onBatchRated?: (batchResults: AiQuestionRatingResult[]) => Promise<void> | void;
}

function sanitizeRatingReason(raw: unknown): string {
  return String(raw ?? '')
    .replace(/\\"/g, '"')
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, 80);
}

/**
 * 容错提取 DeepSeek 题目评级结果：
 * 1. 优先使用强化版 extractJsonObject（支持数组、ratings/items/results 包装、尾逗号与缺逗号修复）；
 * 2. 若整体 JSON 因个别条目引号未转义或输出截断而解析失败，则按独立对象块逐条容错恢复已生成条目。
 */
export function parseRatingItemsFromRawText(
  rawText: string,
  chunk: AiQuestionRatingInput[]
): AiQuestionRatingResult[] {
  const byId = new Map<string, AiQuestionRatingInput>(chunk.map((q) => [q.id, q]));
  const byIdx = new Map<number, AiQuestionRatingInput>(chunk.map((q, i) => [i + 1, q]));
  const pickedMap = new Map<string, AiQuestionRatingResult>();

  const resolveTargetId = (rawId: unknown, rawIdx: unknown): string | null => {
    const idStr = String(rawId ?? '').trim();
    if (idStr && byId.has(idStr)) return idStr;
    const idxNum = Number(rawIdx ?? (idStr && /^\d+$/.test(idStr) ? idStr : NaN));
    if (Number.isInteger(idxNum) && byIdx.has(idxNum)) {
      return byIdx.get(idxNum)!.id;
    }
    return null;
  };

  const acceptObj = (obj: Record<string, unknown>) => {
    let targetId = resolveTargetId(obj.id, obj.idx ?? obj.index ?? obj.no);
    if (!targetId && chunk.length === 1 && (obj.difficulty !== undefined || obj.starRating !== undefined || obj.star_rating !== undefined)) {
      targetId = chunk[0].id;
    }
    if (!targetId || pickedMap.has(targetId)) return;
    pickedMap.set(targetId, {
      id: targetId,
      difficulty: clampRatingInt(obj.difficulty, 1, 5, 2),
      starRating: clampRatingInt(obj.starRating ?? obj.star_rating ?? obj.star, 1, 5, 3),
      reason: sanitizeRatingReason(obj.reason),
    });
  };

  try {
    const parsed = extractJsonObject<
      { ratings?: unknown[]; items?: unknown[]; results?: unknown[] } | unknown[]
    >(rawText);
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed.ratings)
        ? parsed.ratings
        : Array.isArray(parsed.items)
          ? parsed.items
          : Array.isArray(parsed.results)
            ? parsed.results
            : [parsed];
    for (const raw of list) {
      if (raw && typeof raw === 'object') {
        acceptObj(raw as Record<string, unknown>);
      }
    }
    if (pickedMap.size > 0) {
      return Array.from(pickedMap.values());
    }
  } catch {
    // 进入逐条对象级恢复模式
  }

  let cleaned = rawText.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)(?:```|$)/i);
  if (fenceMatch && fenceMatch[1]) {
    cleaned = fenceMatch[1].trim();
  }

  const objectBlocks = cleaned.match(/\{[^{}]*\}/g) || [];
  for (const block of objectBlocks) {
    const objParsed = tryParseRelaxedJson<Record<string, unknown>>(block);
    if (objParsed && typeof objParsed === 'object') {
      acceptObj(objParsed);
      continue;
    }

    const idMatch = block.match(/"id"\s*:\s*"([^"]+)"/i);
    const idxMatch = block.match(/"(?:idx|index|no)"\s*:\s*"?(\d+)"?/i);
    const diffMatch = block.match(/"difficulty"\s*:\s*(\d+)/i);
    const starMatch = block.match(/"(?:starRating|star_rating|star)"\s*:\s*(\d+)/i);
    if (!diffMatch && !starMatch) continue;

    const reasonMatch = block.match(/"reason"\s*:\s*"([\s\S]*?)"\s*(?:,|\}|$)/i);
    acceptObj({
      id: idMatch?.[1],
      idx: idxMatch?.[1],
      difficulty: diffMatch?.[1],
      starRating: starMatch?.[1],
      reason: reasonMatch ? reasonMatch[1] : '',
    });
  }

  return Array.from(pickedMap.values());
}

/**
 * 调用 DeepSeek 对题目进行星级质量评分 (1~5★) 与难度评级 (1~5 级)。
 * 内置紧凑序号协议、单批容错恢复、异常自动二分重试与逐批回调落库。
 */
export async function aiRateQuestionsBatch(
  config: ResolvedAIConfig,
  items: AiQuestionRatingInput[],
  options?: AiRateQuestionsOptions
): Promise<AiQuestionRatingResult[]> {
  if (items.length === 0) return [];
  if (ratingRunnerForTesting) {
    const mocked = await ratingRunnerForTesting(config, items);
    const allowed = new Set(items.map((it) => it.id));
    const normalized = mocked
      .filter((r) => allowed.has(r.id))
      .map((r) => ({
        id: r.id,
        difficulty: clampRatingInt(r.difficulty, 1, 5, 2),
        starRating: clampRatingInt(r.starRating, 1, 5, 3),
        reason: sanitizeRatingReason(r.reason),
      }));
    if (normalized.length > 0) {
      await options?.onBatchRated?.(normalized);
    }
    return normalized;
  }

  const allRecovered = new Map<string, AiQuestionRatingResult>();

  const requestChunkOnce = async (
    chunk: AiQuestionRatingInput[],
    plainJsonMode = false
  ): Promise<AiQuestionRatingResult[]> => {
    const payloadItems = chunk.map((q, i) => ({
      idx: i + 1,
      type: q.type,
      stem: q.stem.slice(0, 300),
      options: (q.options || []).slice(0, 6).map((o) => `${o.key}.${o.content.slice(0, 80)}`),
      answer: q.answer.slice(0, 100),
      hasExplanation: Boolean(q.explanation && q.explanation.trim()),
    }));

    const prompt = `你是资深命题教研专家，请对下面这 ${chunk.length} 道试题逐题进行【难度评级】与【星级质量打评】，便于动态均衡组卷与高星题精选。

【评分标准】
1. "difficulty" (1~5 整数难度评级):
   - 1 = 简单（概念识记，一眼可辨）
   - 2 = 基础（常规理解或单步推导）
   - 3 = 中等（需分析辨析或两步推理）
   - 4 = 较难（多知识点串联、细微概念对比）
   - 5 = 困难（高阶综合应用或高频难点）
2. "starRating" (1~5 整数题目星级):
   - 5 = 极优经典题（题干严谨、考点核心、区分度高）
   - 4 = 优质标准题（规范清晰，适合考试）
   - 3 = 常规合格题（可用，区分度一般）
   - 2 = 质量偏弱（表述或干扰项较粗糙）
   - 1 = 待完善题（存在模糊或缺少关键信息）
3. "reason": 不超过 30 字的简明评级理由；注意严禁在文本值内出现英文双引号 " ，如需强调请使用「」。

【待评级试题（按 idx 序号 1~${chunk.length}）】
${JSON.stringify(payloadItems)}

请严格只输出合法 JSON（务必保证数组元素之间都有英文逗号）：
{
  "ratings": [
    { "idx": 1, "difficulty": 3, "starRating": 4, "reason": "考点典型，干扰项具区分度" }
  ]
}`;

    const { content } = await callDeepSeekChat(
      config,
      [
        {
          role: 'system',
          content:
            '你是严格遵循 JSON 语法的考试题目评级引擎，只输出 {"ratings": [...]}，禁止输出多余解释。',
        },
        { role: 'user', content: prompt },
      ],
      { temperature: plainJsonMode ? 0 : 0.15, jsonMode: !plainJsonMode, maxTokens: 4096 }
    );

    return parseRatingItemsFromRawText(content, chunk);
  };

  const rateChunkWithFallback = async (
    chunk: AiQuestionRatingInput[],
    depth = 0,
    plainJsonMode = false
  ): Promise<void> => {
    if (chunk.length === 0) return;

    try {
      const recovered = await requestChunkOnce(chunk, plainJsonMode);
      const freshItems: AiQuestionRatingResult[] = [];
      for (const item of recovered) {
        if (!allRecovered.has(item.id)) {
          allRecovered.set(item.id, item);
          freshItems.push(item);
        }
      }
      if (freshItems.length > 0) {
        await options?.onBatchRated?.(freshItems);
      }

      const missing = chunk.filter((q) => !allRecovered.has(q.id));
      if (missing.length === 0) return;

      if (missing.length > 1 && depth < 3) {
        const mid = Math.ceil(missing.length / 2);
        await rateChunkWithFallback(missing.slice(0, mid), depth + 1, plainJsonMode);
        await rateChunkWithFallback(missing.slice(mid), depth + 1, plainJsonMode);
      } else if (missing.length === 1 && !plainJsonMode) {
        await rateChunkWithFallback(missing, depth + 1, true);
      } else if (recovered.length === 0) {
        throw new Error('AI 未能返回有效的 JSON 评级数据，请重试或检查模型兼容性');
      }
    } catch (err) {
      if (chunk.length > 1 && depth < 3) {
        const mid = Math.ceil(chunk.length / 2);
        await rateChunkWithFallback(chunk.slice(0, mid), depth + 1, plainJsonMode);
        await rateChunkWithFallback(chunk.slice(mid), depth + 1, plainJsonMode);
        return;
      }
      if (chunk.length === 1 && !plainJsonMode) {
        await rateChunkWithFallback(chunk, depth + 1, true);
        return;
      }
      throw err;
    }
  };

  const batchSize = 10;
  for (let start = 0; start < items.length; start += batchSize) {
    const chunk = items.slice(start, start + batchSize);
    await rateChunkWithFallback(chunk, 0, false);
  }

  return Array.from(allRecovered.values());
}

/* ==================== 全局 AI 答案校验（管理端） ==================== */

export interface AnswerAuditQuestionInput {
  id: string;
  type: QuestionType;
  stem: string;
  options: QuestionOption[];
  answer: string;
  explanation: string;
}

export type AnswerAuditVerdict = 'correct' | 'suspect' | 'incorrect';

export interface AnswerAuditItemResult {
  id: string;
  verdict: AnswerAuditVerdict;
  currentAnswer: string;
  suggestedAnswer: string;
  confidence: number;
  reason: string;
  suggestedExplanation: string;
}

type AnswerAuditBatchRunner = (
  config: ResolvedAIConfig,
  items: AnswerAuditQuestionInput[]
) => Promise<AnswerAuditItemResult[]>;

let answerAuditRunnerForTesting: AnswerAuditBatchRunner | null = null;

export function setAiAnswerAuditBatchRunnerForTesting(
  runner: AnswerAuditBatchRunner | null
): void {
  answerAuditRunnerForTesting = runner;
}

function areCanonicalAnswersEquivalent(
  type: QuestionType,
  a: string,
  b: string
): boolean {
  const na = normalizeCanonicalAnswer(type, a);
  const nb = normalizeCanonicalAnswer(type, b);
  if (!na || !nb) return false;
  if (type === 'fill') {
    return (
      na
        .split('|')
        .map((s) => s.trim().toLowerCase())
        .join('|') ===
      nb
        .split('|')
        .map((s) => s.trim().toLowerCase())
        .join('|')
    );
  }
  return na === nb;
}

function reconcileAnswerAuditItem(
  q: AnswerAuditQuestionInput,
  raw: {
    verdict?: unknown;
    suggestedAnswer?: unknown;
    confidence?: unknown;
    reason?: unknown;
    suggestedExplanation?: unknown;
  }
): AnswerAuditItemResult {
  const currentAnswer = normalizeCanonicalAnswer(q.type, q.answer);
  const rawSuggested = String(raw.suggestedAnswer ?? '').trim();
  let suggestedAnswer = rawSuggested ? normalizeCanonicalAnswer(q.type, rawSuggested) : '';
  const confidence = clampRatingInt(raw.confidence, 0, 100, 80);
  const rawVerdict = String(raw.verdict ?? '').trim().toLowerCase();
  let verdict: AnswerAuditVerdict =
    rawVerdict === 'incorrect'
      ? 'incorrect'
      : rawVerdict === 'suspect'
        ? 'suspect'
        : 'correct';

  if (suggestedAnswer && currentAnswer && areCanonicalAnswersEquivalent(q.type, currentAnswer, suggestedAnswer)) {
    verdict = 'correct';
    suggestedAnswer = currentAnswer;
  }

  if (verdict === 'incorrect') {
    const draftCheck = normalizeAndValidateDraft(
      {
        type: q.type,
        stem: q.stem,
        options: q.options,
        answer: suggestedAnswer,
      },
      0
    );
    if (!suggestedAnswer || draftCheck.errors.length > 0) {
      verdict = 'suspect';
      if (draftCheck.errors.length > 0) {
        suggestedAnswer = '';
      }
    }
  }

  const rawReason = String(raw.reason ?? '').trim();
  const reason =
    rawReason.slice(0, 160) ||
    (verdict === 'correct'
      ? '原答案与独立推导结果一致'
      : verdict === 'incorrect'
        ? '建议修订为更准确的标准答案'
        : '答案存在歧义或缺少依据，建议人工复核');
  const rawExp = String(raw.suggestedExplanation ?? '').trim();
  const suggestedExplanation = rawExp ? normalizeCodeInText(rawExp) : '';

  return {
    id: q.id,
    verdict,
    currentAnswer: currentAnswer || q.answer,
    suggestedAnswer,
    confidence,
    reason,
    suggestedExplanation,
  };
}

export async function aiAuditBankAnswersBatch(
  config: ResolvedAIConfig,
  items: AnswerAuditQuestionInput[]
): Promise<AnswerAuditItemResult[]> {
  if (items.length === 0) return [];

  if (answerAuditRunnerForTesting) {
    const mocked = await answerAuditRunnerForTesting(config, items);
    const byId = new Map(mocked.map((m) => [m.id, m]));
    return items.map((q) => {
      const hit = byId.get(q.id);
      return reconcileAnswerAuditItem(q, hit || { verdict: 'suspect', confidence: 0 });
    });
  }

  const resultMap = new Map<string, AnswerAuditItemResult>();

  const requestChunk = async (
    chunk: AnswerAuditQuestionInput[],
    plainJsonMode = false
  ): Promise<AnswerAuditItemResult[]> => {
    const payloadItems = chunk.map((q, i) => ({
      idx: i + 1,
      type: q.type,
      stem: q.stem.slice(0, 900),
      options: (q.options || []).map((o) => `${o.key}. ${o.content.slice(0, 180)}`),
      currentAnswer: q.answer,
      explanation: q.explanation ? q.explanation.slice(0, 300) : '',
    }));

    const prompt = `你是严谨的题库教研与答案校对专家。请逐题【独立思考推导出正确标准答案】，再与题目当前标注的 "currentAnswer" 对比核验。

【判定标准】
1. "verdict":
   - "correct": 原答案准确无误（或与等价标准答案一致）
   - "incorrect": 原答案明显错误、漏选、多选或判断题正误颠倒，且你有明确正确结论
   - "suspect": 题干缺失条件、一题多解、表述存在歧义或无法 100% 确定，需管理员人工复核
2. "suggestedAnswer":
   - 必须使用规范格式：单选单字母("B")、多选升序大写("ABD")、判断("A"代表正确，"B"代表错误)、填空多空用"|"分隔；
   - 若为 "correct" 可直接回填原规范答案；若为 "suspect" 无法给出确定答案可留空 ""。
3. "confidence": 0~100 整数置信度（仅在把握极大时给 >= 90）。
4. "reason": 不超过 60 字的简明核验依据；文本值内不要直接写未转义英文双引号 "，请使用「」。
5. "suggestedExplanation": 若 verdict 为 "incorrect" 或 "suspect"，给出 1~2 句核心纠正解析（"correct" 可留空 ""）。

【待核验试题（idx 1~${chunk.length}）】
${JSON.stringify(payloadItems)}

严格只输出合法 JSON 对象：
{
  "results": [
    {
      "idx": 1,
      "verdict": "correct",
      "suggestedAnswer": "B",
      "confidence": 98,
      "reason": "依据概念定义，选项 B 正确",
      "suggestedExplanation": ""
    }
  ]
}`;

    const { content } = await callDeepSeekChat(
      config,
      [
        {
          role: 'system',
          content:
            '你是题库全局答案校对引擎，只输出严格 JSON 对象 {"results":[...]}，不输出任何多余文本。',
        },
        { role: 'user', content: prompt },
      ],
      { temperature: plainJsonMode ? 0 : 0.1, jsonMode: !plainJsonMode, maxTokens: 4096 }
    );

    const parsed = extractJsonObject<{ results?: unknown[]; items?: unknown[] } | unknown[]>(content);
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed.results)
        ? parsed.results
        : Array.isArray(parsed.items)
          ? parsed.items
          : [];

    const out: AnswerAuditItemResult[] = [];
    for (const rawItem of list) {
      if (!rawItem || typeof rawItem !== 'object') continue;
      const obj = rawItem as Record<string, unknown>;
      const idxNum = Number(obj.idx ?? obj.index ?? 0);
      let target: AnswerAuditQuestionInput | undefined;
      if (Number.isFinite(idxNum) && idxNum >= 1 && idxNum <= chunk.length) {
        target = chunk[idxNum - 1];
      } else if (typeof obj.id === 'string') {
        target = chunk.find((c) => c.id === obj.id);
      }
      if (!target) continue;
      out.push(reconcileAnswerAuditItem(target, obj));
    }
    return out;
  };

  const runChunkWithFallback = async (
    chunk: AnswerAuditQuestionInput[],
    depth = 0,
    plainJsonMode = false
  ): Promise<void> => {
    if (chunk.length === 0) return;
    try {
      const recovered = await requestChunk(chunk, plainJsonMode);
      for (const r of recovered) {
        if (!resultMap.has(r.id)) {
          resultMap.set(r.id, r);
        }
      }
      const missing = chunk.filter((q) => !resultMap.has(q.id));
      if (missing.length === 0) return;
      if (missing.length > 1 && depth < 2) {
        const mid = Math.ceil(missing.length / 2);
        await runChunkWithFallback(missing.slice(0, mid), depth + 1, plainJsonMode);
        await runChunkWithFallback(missing.slice(mid), depth + 1, plainJsonMode);
      } else if (missing.length === 1 && !plainJsonMode) {
        await runChunkWithFallback(missing, depth + 1, true);
      }
    } catch (err) {
      if (chunk.length > 1 && depth < 2) {
        const mid = Math.ceil(chunk.length / 2);
        await runChunkWithFallback(chunk.slice(0, mid), depth + 1, plainJsonMode);
        await runChunkWithFallback(chunk.slice(mid), depth + 1, plainJsonMode);
        return;
      }
      if (chunk.length === 1 && !plainJsonMode) {
        await runChunkWithFallback(chunk, depth + 1, true);
        return;
      }
      throw err;
    }
  };

  const batchSize = 6;
  for (let start = 0; start < items.length; start += batchSize) {
    const chunk = items.slice(start, start + batchSize);
    await runChunkWithFallback(chunk, 0, false);
  }

  return items.map((q) => {
    const hit = resultMap.get(q.id);
    if (hit) return hit;
    return reconcileAnswerAuditItem(q, {
      verdict: 'suspect',
      confidence: 0,
      reason: 'AI 未返回该题结论，建议人工复核',
    });
  });
}
