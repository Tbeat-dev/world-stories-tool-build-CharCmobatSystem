import type {
  AiSettings,
  GeminiErrorDetails,
  LlmGenerateJsonRequest,
  LlmProvider,
  LlmProviderId,
} from './types';

const SESSION_KEY = 'm2m_ai_anim_settings_session_v1';
const LOCAL_KEY = 'm2m_ai_anim_settings_local_v1';

export const DEFAULT_MODELS: Record<LlmProviderId, string> = {
  gemini: 'gemini-4-hydrogen',
  anthropic: 'claude-3-5-sonnet-latest',
};

const ALLOWED_SCHEMA_KEYS = new Set([
  'type',
  'properties',
  'required',
  'items',
  'maxItems',
  'enum',
  'nullable',
]);

const BLOCKING_FINISH_REASONS = new Set([
  'SAFETY',
  'RECITATION',
  'PROHIBITED_CONTENT',
  'BLOCKLIST',
  'SPII',
  'IMAGE_SAFETY',
]);

export class GeminiAdapterError extends Error {
  public readonly details: GeminiErrorDetails;
  public readonly retryable: boolean;

  constructor(message: string, details: GeminiErrorDetails = {}, retryable = false) {
    super(message);
    this.name = 'GeminiAdapterError';
    this.details = details;
    this.retryable = retryable;
  }
}

/**
 * Redact potential API keys and full URLs from diagnostic text before displaying or storing.
 */
export function redactSensitiveText(input: string, knownKey?: string): string {
  let out = input
    .replace(/AIza[0-9A-Za-z_-]{12,}/g, '[REDACTED_KEY]')
    .replace(/sk-[0-9A-Za-z_-]{12,}/g, '[REDACTED_KEY]')
    .replace(/([?&]key=)[^&\s"']+/gi, '$1[REDACTED_KEY]')
    .replace(/https?:\/\/[^\s"'<>]+/gi, '[URL_REDACTED]');
  if (knownKey && knownKey.trim().length >= 4) {
    out = out.split(knownKey.trim()).join('[REDACTED_KEY]');
  }
  return out;
}

export function createDefaultAiSettings(): AiSettings {
  return {
    provider: 'gemini',
    apiKey: '',
    model: DEFAULT_MODELS.gemini,
    maxLengthSec: 4,
    rememberSession: true,
    persistLocalOptIn: false,
  };
}

export function loadAiSettings(): AiSettings {
  const def = createDefaultAiSettings();
  try {
    if (typeof sessionStorage !== 'undefined') {
      const sRaw = sessionStorage.getItem(SESSION_KEY);
      if (sRaw) {
        const parsed = JSON.parse(sRaw) as Partial<AiSettings>;
        if (parsed.provider === 'anthropic') {
          return { ...def, ...parsed };
        }
        // Discard legacy browser-side Gemini credentials from older builds.
        if (parsed.provider === 'gemini') sessionStorage.removeItem(SESSION_KEY);
      }
    }
    if (typeof localStorage !== 'undefined') {
      const lRaw = localStorage.getItem(LOCAL_KEY);
      if (lRaw) {
        const parsed = JSON.parse(lRaw) as Partial<AiSettings>;
        if (parsed.provider === 'anthropic' && parsed.persistLocalOptIn) {
          return { ...def, ...parsed };
        }
        // Keep Anthropic's opt-in storage, but remove any legacy Gemini key record.
        if (parsed.provider === 'gemini') localStorage.removeItem(LOCAL_KEY);
      }
    }
  } catch {
    // Ignore storage read errors in sandboxed contexts
  }
  return def;
}

export function saveAiSettings(settings: AiSettings): void {
  if (settings.provider !== 'anthropic') {
    return;
  }
  try {
    if (typeof sessionStorage !== 'undefined') {
      if (settings.rememberSession) {
        sessionStorage.setItem(SESSION_KEY, JSON.stringify(settings));
      } else {
        sessionStorage.removeItem(SESSION_KEY);
      }
    }
    if (typeof localStorage !== 'undefined') {
      if (settings.persistLocalOptIn) {
        localStorage.setItem(LOCAL_KEY, JSON.stringify(settings));
      } else {
        localStorage.removeItem(LOCAL_KEY);
      }
    }
  } catch {
    // Ignore storage quota errors
  }
}

export function clearStoredAiKeys(): void {
  try {
    if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(SESSION_KEY);
    if (typeof localStorage !== 'undefined') localStorage.removeItem(LOCAL_KEY);
  } catch {
    // Ignore
  }
}

/**
 * Extract the first balanced JSON object {...} while respecting string literals and escapes.
 */
export function extractBalancedJsonObject(text: string): string | null {
  const start = text.indexOf('{');
  if (start < 0) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return text.slice(start, i + 1);
      }
    }
  }

  return null;
}

/**
 * Robust JSON parser: strips ```json fences, tries JSON.parse, and falls back to
 * extracting the first balanced {...} before throwing a SyntaxError.
 */
export function parseJsonResponseText(rawText: string): unknown {
  const trimmed = rawText.trim();
  const fullFence = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const inlineFence = fullFence ? fullFence[1] : trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i)?.[1];
  const candidate = (inlineFence ?? trimmed).trim();

  try {
    return JSON.parse(candidate);
  } catch (firstErr) {
    const balanced = extractBalancedJsonObject(candidate) ?? extractBalancedJsonObject(trimmed);
    if (balanced) {
      try {
        return JSON.parse(balanced);
      } catch {
        // Fall through and throw SyntaxError
      }
    }
    throw new SyntaxError(
      firstErr instanceof Error ? firstErr.message : 'Không thể phân tích JSON từ phản hồi AI.'
    );
  }
}

/**
 * Keep ONLY Gemini-supported responseSchema keys:
 * type, properties, required, items, maxItems, enum, nullable.
 */
export function sanitizeResponseSchema(schema: unknown): Record<string, unknown> {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    return {};
  }
  const src = schema as Record<string, unknown>;
  const out: Record<string, unknown> = {};

  for (const [k, v] of Object.entries(src)) {
    if (!ALLOWED_SCHEMA_KEYS.has(k)) continue;
    if (k === 'properties' && v && typeof v === 'object' && !Array.isArray(v)) {
      const cleanedProps: Record<string, unknown> = {};
      for (const [pk, pv] of Object.entries(v as Record<string, unknown>)) {
        const sub = sanitizeResponseSchema(pv);
        if (Object.keys(sub).length > 0) {
          cleanedProps[pk] = sub;
        }
      }
      if (Object.keys(cleanedProps).length > 0) {
        out.properties = cleanedProps;
      }
    } else if (k === 'items' && v && typeof v === 'object') {
      const sub = sanitizeResponseSchema(v);
      if (Object.keys(sub).length > 0) {
        out.items = sub;
      }
    } else if (k === 'required' && Array.isArray(v)) {
      out.required = v.filter((x): x is string => typeof x === 'string');
    } else if (k === 'enum' && Array.isArray(v)) {
      out.enum = v;
    } else if (k === 'maxItems' && typeof v === 'number' && Number.isFinite(v)) {
      out.maxItems = Math.max(1, Math.floor(v));
    } else if (k === 'nullable' && typeof v === 'boolean') {
      out.nullable = v;
    } else if (k === 'type' && typeof v === 'string') {
      out.type = v;
    }
  }

  return out;
}

export function modelSupportsThinking(model: string): boolean {
  const m = model.trim().replace(/^models\//, '').toLowerCase();
  if (!m) return false;
  if (
    m.includes('flash-lite') ||
    m.includes('-tts') ||
    m.includes('-image') ||
    m.includes('embedding')
  ) {
    return false;
  }
  return m.startsWith('gemini-2.5') || m.startsWith('gemini-3') || m.startsWith('gemini-4');
}

function isPoseGenerationSchema(schema: object): boolean {
  const props = (schema as { properties?: Record<string, unknown> })?.properties;
  return Boolean(props && 'lengthFrames' in props && 'keys' in props);
}

export function mapGeminiHttpErrorMessage(
  status: number,
  rawErrorMsg?: string,
  knownKey?: string
): string {
  const cleanMsg = rawErrorMsg ? redactSensitiveText(rawErrorMsg, knownKey).trim() : '';
  const suffix = cleanMsg ? ` — ${cleanMsg.slice(0, 180)}` : '';

  if (status === 404) {
    return `Tên model không tồn tại, hãy kiểm tra lại (HTTP 404)${suffix}`;
  }
  if (status === 400) {
    if (/API_KEY_INVALID|API key not valid|invalid API key/i.test(cleanMsg)) {
      return `Gemini từ chối API key. Hãy tạo hoặc kiểm tra key có quyền dùng Generative Language API (HTTP 400)${suffix}`;
    }
    return `Yêu cầu hoặc schema không hợp lệ (HTTP 400)${suffix}`;
  }
  if (status === 401 || status === 403) {
    return `API key của máy chủ không hợp lệ hoặc không có quyền truy cập (HTTP ${status})${suffix}`;
  }
  if (status === 413) {
    return `Dữ liệu gửi lên vượt quá giới hạn 100 KB (HTTP 413)${suffix}`;
  }
  if (status === 429) {
    return `Đã vượt giới hạn gọi API / hết quota (HTTP 429)${suffix}`;
  }
  if (status === 503 && /GEMINI_API_KEY|Settings\s*>\s*Secrets|API key|not configured|missing/i.test(cleanMsg)) {
    return `Máy chủ chưa được cấu hình GEMINI_API_KEY trong Settings > Secrets (HTTP 503)${suffix}`;
  }
  if (status === 503) {
    return `Gemini đang quá tải hoặc tạm thời không khả dụng (HTTP 503). Hãy thử lại sau hoặc chọn model khác.${suffix}`;
  }
  if (status === 504) {
    return `Quá thời gian chờ (60s) khi gọi Gemini trên máy chủ (HTTP 504)${suffix}`;
  }
  return `Lỗi Gemini API (HTTP ${status})${suffix}`;
}

interface RawGeminiErrorBody {
  error?: string | { message?: string; status?: string; code?: number };
}

interface RawGeminiCandidatePart {
  text?: string;
}

interface RawGeminiCandidate {
  finishReason?: string;
  content?: { parts?: RawGeminiCandidatePart[] };
}

interface RawGeminiPayload extends RawGeminiErrorBody {
  promptFeedback?: { blockReason?: string };
  candidates?: RawGeminiCandidate[];
  text?: string;
  finishReason?: string | null;
  blockReason?: string | null;
  status?: number;
  model?: string;
}

function extractBodyErrorMessage(parsed: RawGeminiErrorBody | null, rawText: string): string {
  if (parsed?.error) {
    if (typeof parsed.error === 'string') return parsed.error;
    if (typeof parsed.error.message === 'string') return parsed.error.message;
  }
  return rawText.slice(0, 200);
}

function readContentType(res: Response): string {
  try {
    if (res.headers && typeof res.headers.get === 'function') {
      return res.headers.get('content-type') ?? '';
    }
    const rawHeaders = res.headers as unknown as Record<string, string> | undefined;
    if (rawHeaders && typeof rawHeaders === 'object') {
      const key = Object.keys(rawHeaders).find((k) => k.toLowerCase() === 'content-type');
      return key ? String(rawHeaders[key] ?? '') : '';
    }
  } catch {
    // Ignore
  }
  return '';
}

function getAppHostLabel(): string {
  try {
    if (typeof window !== 'undefined' && window.location?.host) {
      return window.location.host;
    }
  } catch {
    // Ignore
  }
  return 'app-server';
}

function isHtmlSplashOrPage(contentType: string, rawBodyText: string): boolean {
  return (
    contentType.toLowerCase().includes('text/html') ||
    /^\s*<!doctype\s+html|^\s*<html/i.test(rawBodyText)
  );
}

function isStartingServerSplash(contentType: string, rawBodyText: string): boolean {
  return (
    isHtmlSplashOrPage(contentType, rawBodyText) &&
    /starting server/i.test(rawBodyText)
  );
}

async function waitAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function fetchSkippingBootSplash(
  url: string,
  init: RequestInit,
  maxBootRetries = 2,
  retryDelayMs = 600
): Promise<{ res: Response; contentType: string; rawBodyText: string }> {
  for (let attempt = 0; attempt <= maxBootRetries; attempt++) {
    const res = await fetch(url, init);
    const contentType = readContentType(res);
    const rawBodyText = await res.text().catch(() => '');
    if (attempt < maxBootRetries && isStartingServerSplash(contentType, rawBodyText)) {
      await waitAbortable(retryDelayMs, init.signal ?? undefined);
      continue;
    }
    return { res, contentType, rawBodyText };
  }
  throw new Error('Unexpected fetch retry termination');
}

/**
 * Server-backed Google Gemini adapter for src/ai-anim/.
 * Calls `POST /api/ai-anim/generate` on the application server so `GEMINI_API_KEY`
 * stays strictly server-side and works for all users.
 */
export class GeminiProvider implements LlmProvider {
  public readonly id = 'gemini' as const;
  private readonly model: string;

  constructor(model: string = DEFAULT_MODELS.gemini) {
    this.model = model.trim().replace(/^models\//, '') || DEFAULT_MODELS.gemini;
  }

  public async generateJson(req: LlmGenerateJsonRequest): Promise<unknown> {
    const host = getAppHostLabel();
    const cleanSchema = sanitizeResponseSchema(req.schema);
    const hasSchema = Object.keys(cleanSchema).length > 0;
    const poseGeneration = isPoseGenerationSchema(req.schema);

    const maxOutputTokens = poseGeneration
      ? Math.max(8192, req.maxTokens || 0)
      : Math.max(2048, req.maxTokens || 0);

    const { res, contentType, rawBodyText } = await fetchSkippingBootSplash(
      '/api/ai-anim/generate',
      {
        method: 'POST',
        signal: req.signal,
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: this.model,
          system: req.system,
          user: req.user,
          // PoseScript is validated and repaired client-side. Gemini's constrained
          // schema mode has rejected long key arrays for this response shape.
          schema: hasSchema && !poseGeneration ? cleanSchema : undefined,
          maxTokens: maxOutputTokens,
        }),
      }
    );

    const rawSnippet = redactSensitiveText(rawBodyText).slice(0, 300);

    // 1. Check Content-Type BEFORE parsing (detect HTML page from app shell / proxy)
    if (isHtmlSplashOrPage(contentType, rawBodyText)) {
      throw new GeminiAdapterError(
        'Yêu cầu không tới được API Gemini của máy chủ (nhận được trang HTML). Kiểm tra server API.',
        {
          status: res.status,
          host,
          rawSnippet,
          model: this.model,
        },
        false
      );
    }

    let parsed: RawGeminiPayload | null = null;
    try {
      parsed = rawBodyText ? (JSON.parse(rawBodyText) as RawGeminiPayload) : null;
    } catch {
      parsed = null;
    }

    // 2. Check response.ok FIRST
    if (!res.ok) {
      const errMsg = extractBodyErrorMessage(parsed, rawBodyText);
      const finishReason = parsed?.finishReason ?? parsed?.candidates?.[0]?.finishReason ?? undefined;
      const blockReason = parsed?.blockReason ?? parsed?.promptFeedback?.blockReason ?? undefined;
      const isRetryable = res.status >= 500 && res.status !== 503 && res.status !== 504;
      throw new GeminiAdapterError(
        mapGeminiHttpErrorMessage(res.status, errMsg),
        {
          status: res.status,
          host,
          finishReason,
          blockReason,
          rawSnippet,
          model: this.model,
        },
        isRetryable
      );
    }

    if (!parsed || typeof parsed !== 'object') {
      throw new GeminiAdapterError(
        'Máy chủ trả về phản hồi không đúng định dạng JSON.',
        {
          status: res.status,
          host,
          rawSnippet,
          model: this.model,
        },
        true
      );
    }

    // 3. Read blockReason & finishReason (supports both { text, finishReason, blockReason, status } and raw candidates)
    const blockReason = parsed.blockReason ?? parsed.promptFeedback?.blockReason ?? undefined;
    if (blockReason) {
      throw new GeminiAdapterError(
        `Yêu cầu bị bộ lọc an toàn của Gemini chặn (${blockReason}).`,
        {
          status: parsed.status ?? res.status,
          host,
          blockReason,
          rawSnippet,
          model: this.model,
        },
        false
      );
    }

    const candidate0 = parsed.candidates?.[0];
    const finishReason = parsed.finishReason ?? candidate0?.finishReason ?? undefined;

    if (finishReason === 'MAX_TOKENS') {
      throw new GeminiAdapterError(
        'Hết token, tăng giới hạn (finishReason: MAX_TOKENS).',
        {
          status: parsed.status ?? res.status,
          host,
          finishReason,
          rawSnippet,
          model: this.model,
        },
        false
      );
    }

    if (finishReason && BLOCKING_FINISH_REASONS.has(finishReason)) {
      throw new GeminiAdapterError(
        `Nội dung phản hồi bị Gemini chặn (${finishReason}).`,
        {
          status: parsed.status ?? res.status,
          host,
          finishReason,
          rawSnippet,
          model: this.model,
        },
        false
      );
    }

    // 4. Read text (server returns { text, finishReason, blockReason, status }; fallback to candidates parts)
    const directText = typeof parsed.text === 'string' ? parsed.text : '';
    const partsText = (candidate0?.content?.parts ?? [])
      .map((p) => (typeof p?.text === 'string' ? p.text : ''))
      .filter(Boolean)
      .join('\n');
    const combinedText = directText.trim() ? directText : partsText;

    if (!combinedText.trim()) {
      throw new GeminiAdapterError(
        `Gemini không trả về nội dung văn bản (finishReason: ${finishReason ?? 'không rõ'}).`,
        {
          status: parsed.status ?? res.status,
          host,
          finishReason,
          rawSnippet,
          model: this.model,
        },
        false
      );
    }

    // 5. Parse robustly (fences + first balanced {...}); only throw retryable error on JSON parse failure
    try {
      return parseJsonResponseText(combinedText);
    } catch (parseErr) {
      throw new GeminiAdapterError(
        `Không thể phân tích JSON từ Gemini: ${
          parseErr instanceof Error ? parseErr.message : String(parseErr)
        }`,
        {
          status: parsed.status ?? res.status,
          host,
          finishReason,
          rawSnippet: redactSensitiveText(combinedText).slice(0, 300),
          model: this.model,
        },
        true
      );
    }
  }
}

/**
 * Stream text from `/api/gemini/generate-stream` (Server-Sent Events).
 */
export async function generateGeminiStream(params: {
  model?: string;
  system?: string;
  user: string;
  signal?: AbortSignal;
  onChunk?: (textDelta: string) => void;
}): Promise<string> {
  const model = (params.model ?? DEFAULT_MODELS.gemini).trim().replace(/^models\//, '') || DEFAULT_MODELS.gemini;
  const host = getAppHostLabel();
  const res = await fetch('/api/gemini/generate-stream', {
    method: 'POST',
    signal: params.signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      system: params.system,
      user: params.user,
    }),
  });

  const contentType = readContentType(res);
  if (!res.ok) {
    const rawText = await res.text().catch(() => '');
    let parsed: RawGeminiErrorBody | null = null;
    try {
      parsed = rawText ? (JSON.parse(rawText) as RawGeminiErrorBody) : null;
    } catch {
      parsed = null;
    }
    throw new GeminiAdapterError(
      mapGeminiHttpErrorMessage(res.status, extractBodyErrorMessage(parsed, rawText)),
      { status: res.status, host, rawSnippet: redactSensitiveText(rawText).slice(0, 300), model },
      false
    );
  }

  if (contentType.toLowerCase().includes('text/html')) {
    const rawText = await res.text().catch(() => '');
    throw new GeminiAdapterError(
      'Yêu cầu không tới được API Gemini của máy chủ (nhận được trang HTML). Kiểm tra server API.',
      { status: res.status, host, rawSnippet: redactSensitiveText(rawText).slice(0, 300), model },
      false
    );
  }

  if (!res.body) {
    return '';
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let accumulated = '';
  let currentEvent = 'message';

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';

    for (const line of lines) {
      if (line.startsWith('event:')) {
        currentEvent = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        const rawData = line.slice(5).trim();
        if (!rawData) continue;
        try {
          const payload = JSON.parse(rawData) as { text?: string; error?: string };
          if (currentEvent === 'error' && payload.error) {
            throw new GeminiAdapterError(payload.error, { host, model }, false);
          }
          if (payload.text) {
            accumulated += payload.text;
            params.onChunk?.(payload.text);
          }
        } catch (err) {
          if (err instanceof GeminiAdapterError) throw err;
        }
      } else if (line.trim() === '') {
        currentEvent = 'message';
      }
    }
  }

  return accumulated;
}

/**
 * Call server endpoint `GET /api/ai-anim/models` to verify model existence.
 */
export async function checkGeminiModel(
  modelName: string,
  signal?: AbortSignal,
  timeoutMs = 15_000
): Promise<{ exists: boolean; message: string; availableSample: string[] }> {
  const target = modelName.trim().replace(/^models\//, '');
  if (!target) {
    return {
      exists: false,
      message: 'Vui lòng nhập tên model trước khi kiểm tra.',
      availableSample: [],
    };
  }

  const host = getAppHostLabel();
  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort();
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener('abort', onExternalAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  let response: { res: Response; contentType: string; rawBodyText: string };
  try {
    response = await fetchSkippingBootSplash('/api/ai-anim/models', {
      method: 'GET',
      signal: controller.signal,
    });
  } catch (err) {
    if (timedOut) {
      throw new GeminiAdapterError(
        `Quá thời gian chờ ${Math.round(timeoutMs / 1000)} giây khi kiểm tra model Gemini.`,
        { status: 504, host, model: target },
        false
      );
    }
    throw err;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onExternalAbort);
  }

  const { res, contentType, rawBodyText: rawText } = response;

  const rawSnippet = redactSensitiveText(rawText).slice(0, 300);

  if (isHtmlSplashOrPage(contentType, rawText)) {
    throw new GeminiAdapterError(
      'Yêu cầu không tới được API Gemini của máy chủ (nhận được trang HTML). Kiểm tra server API.',
      { status: res.status, host, rawSnippet, model: target }
    );
  }

  type RawGeminiModelsPayload = RawGeminiErrorBody & {
    models?: { name?: string; displayName?: string }[];
  };
  let parsed: RawGeminiModelsPayload | null = null;
  try {
    parsed = rawText ? (JSON.parse(rawText) as RawGeminiModelsPayload) : null;
  } catch {
    parsed = null;
  }

  if (!res.ok) {
    const errMsg = extractBodyErrorMessage(parsed, rawText);
    throw new GeminiAdapterError(mapGeminiHttpErrorMessage(res.status, errMsg), {
      status: res.status,
      host,
      rawSnippet,
      model: target,
    });
  }

  const models = Array.isArray(parsed?.models) ? parsed.models : [];
  const names = models
    .map((m) => (typeof m?.name === 'string' ? m.name.replace(/^models\//, '') : ''))
    .filter(Boolean);

  const exists = names.some((n) => n === target);
  const sample = names.slice(0, 6);
  if (exists) {
    return {
      exists: true,
      message: `Model "${target}" tồn tại và sẵn sàng (${names.length} model khả dụng).`,
      availableSample: sample,
    };
  }
  return {
    exists: false,
    message: `Không tìm thấy model "${target}". Gợi ý: ${sample.join(', ') || 'gemini-4-hydrogen'}.`,
    availableSample: sample,
  };
}

/**
 * Check server authorization and model availability without generating content.
 */
export async function testGeminiConnection(
  modelName: string,
  signal?: AbortSignal,
  timeoutMs = 30_000
): Promise<{ ok: boolean; message: string; details?: GeminiErrorDetails }> {
  const target = modelName.trim().replace(/^models\//, '') || DEFAULT_MODELS.gemini;
  const host = getAppHostLabel();

  try {
    const check = await checkGeminiModel(target, signal, timeoutMs);
    if (!check.exists) {
      return {
        ok: false,
        message: `FAIL — ${check.message}`,
        details: { status: 404, host, model: target },
      };
    }
    return {
      ok: true,
      message: `PASS — API key Gemini dùng được và model "${target}" khả dụng.`,
      details: { status: 200, host, model: target },
    };
  } catch (err) {
    if (signal?.aborted) {
      return {
        ok: false,
        message: 'FAIL — Đã huỷ kiểm tra kết nối Gemini.',
        details: { host, model: target },
      };
    }
    if (err instanceof GeminiAdapterError) {
      return {
        ok: false,
        message: `FAIL — ${err.message}`,
        details: err.details,
      };
    }
    const msg = err instanceof Error ? redactSensitiveText(err.message) : String(err);
    return {
      ok: false,
      message: `FAIL — ${msg}`,
      details: { host, model: target },
    };
  }
}

/**
 * Anthropic Messages API adapter with browser-access header.
 * Sends API key via `x-api-key` header (NEVER in URL).
 */
export class AnthropicProvider implements LlmProvider {
  public readonly id = 'anthropic' as const;
  private readonly apiKey: string;
  private readonly model: string;

  constructor(apiKey: string, model: string) {
    this.apiKey = apiKey.trim();
    this.model = model.trim() || DEFAULT_MODELS.anthropic;
  }

  public async generateJson(req: LlmGenerateJsonRequest): Promise<unknown> {
    if (!this.apiKey) {
      throw new Error('Thiếu Anthropic API key.');
    }
    const endpoint = 'https://api.anthropic.com/v1/messages';

    const res = await fetch(endpoint, {
      method: 'POST',
      signal: req.signal,
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': this.apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify({
        model: this.model,
        max_tokens: req.maxTokens,
        system: `${req.system}\n\nChỉ trả về duy nhất một đối tượng JSON hợp lệ khớp schema, không giải thích thêm.`,
        messages: [
          {
            role: 'user',
            content: `${req.user}\n\nJSON Schema:\n${JSON.stringify(req.schema)}`,
          },
        ],
      }),
    });

    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      throw new Error(`Anthropic API lỗi (${res.status}): ${errBody.slice(0, 180) || res.statusText}`);
    }

    const payload = (await res.json()) as {
      content?: { type: string; text?: string }[];
    };
    const text = payload.content?.find((c) => c.type === 'text')?.text;
    if (!text) {
      throw new Error('Anthropic không trả về nội dung JSON hợp lệ.');
    }
    return parseJsonResponseText(text);
  }
}

export function createLlmProvider(settings: AiSettings): LlmProvider | null {
  if (settings.provider === 'anthropic') {
    if (!settings.apiKey.trim()) return null;
    return new AnthropicProvider(settings.apiKey, settings.model);
  }
  return new GeminiProvider(settings.model);
}
