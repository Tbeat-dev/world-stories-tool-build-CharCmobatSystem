import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { GoogleGenAI, ThinkingLevel, type Schema } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const DEFAULT_GEMINI_MODEL = 'gemini-4-hydrogen';
const MAX_AI_ANIM_BYTES = 100 * 1024;
const SERVER_GEMINI_TIMEOUT_MS = 60_000;
let runtimeGeminiApiKey: string | null = null;

const ALLOWED_SCHEMA_KEYS = new Set([
  'type',
  'properties',
  'required',
  'items',
  'maxItems',
  'enum',
  'nullable',
]);

function resolveGeminiModel(requested?: unknown): string {
  if (typeof requested !== 'string') return DEFAULT_GEMINI_MODEL;
  const cleaned = requested.trim().replace(/^models\//, '');
  return cleaned || DEFAULT_GEMINI_MODEL;
}

function createServerGeminiClient(): GoogleGenAI | null {
  const apiKey = runtimeGeminiApiKey ?? process.env.GEMINI_API_KEY?.trim() ?? '';
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function redactSensitiveText(input: string): string {
  return input
    .replace(/AIza[0-9A-Za-z_-]{12,}/g, '[REDACTED_KEY]')
    .replace(/sk-[0-9A-Za-z_-]{12,}/g, '[REDACTED_KEY]')
    .replace(/([?&]key=)[^&\s"']+/gi, '$1[REDACTED_KEY]')
    .replace(/https?:\/\/[^\s"'<>]+/gi, '[URL_REDACTED]');
}

const SCHEMA_TYPE_MAP: Record<string, string> = {
  string: 'STRING',
  number: 'NUMBER',
  integer: 'INTEGER',
  boolean: 'BOOLEAN',
  array: 'ARRAY',
  object: 'OBJECT',
  null: 'NULL',
};

function normalizeSchema(input: unknown): Schema | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const src = input as Record<string, unknown>;
  const out: Record<string, unknown> = {};

  for (const [k, v] of Object.entries(src)) {
    if (!ALLOWED_SCHEMA_KEYS.has(k)) continue;
    if (k === 'type' && typeof v === 'string') {
      out.type = SCHEMA_TYPE_MAP[v.toLowerCase()] ?? v.toUpperCase();
    } else if (k === 'properties' && v && typeof v === 'object' && !Array.isArray(v)) {
      const propsOut: Record<string, unknown> = {};
      for (const [pk, pv] of Object.entries(v as Record<string, unknown>)) {
        const sub = normalizeSchema(pv);
        if (sub && Object.keys(sub).length > 0) {
          propsOut[pk] = sub;
        }
      }
      if (Object.keys(propsOut).length > 0) {
        out.properties = propsOut;
      }
    } else if (k === 'items' && v && typeof v === 'object') {
      const sub = normalizeSchema(v);
      if (sub && Object.keys(sub).length > 0) {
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
    }
  }

  return Object.keys(out).length > 0 ? (out as Schema) : undefined;
}

function supportsThinkingLevel(model: string): boolean {
  const m = model.toLowerCase();
  if (m.includes('flash-lite') || m.includes('-tts') || m.includes('-image') || m.includes('embedding')) {
    return false;
  }
  return m.startsWith('gemini-2.5') || m.startsWith('gemini-3') || m.startsWith('gemini-4');
}

function extractGeminiError(err: unknown): { status: number; message: string } {
  const anyErr = err as {
    status?: number;
    code?: number;
    message?: string;
    cause?: { code?: string; message?: string };
  };
  let rawMsg = typeof anyErr?.message === 'string' ? anyErr.message : String(err);

  try {
    const parsed = JSON.parse(rawMsg) as { error?: { message?: string; code?: number } };
    if (parsed?.error?.message) {
      rawMsg = parsed.error.message;
    }
  } catch {
    // rawMsg is plain text
  }

  const causeCode = anyErr?.cause?.code ?? '';
  const networkFailure =
    /fetch failed|ECONNRESET|ECONNREFUSED|ENETUNREACH|EAI_AGAIN|ETIMEDOUT/i.test(
      `${rawMsg} ${causeCode} ${anyErr?.cause?.message ?? ''}`
    );

  const status =
    typeof anyErr?.status === 'number'
      ? anyErr.status
      : typeof anyErr?.code === 'number'
        ? anyErr.code
        : networkFailure
          ? 502
        : /429|RESOURCE_EXHAUSTED/i.test(rawMsg)
          ? 429
          : /401|UNAUTHENTICATED/i.test(rawMsg)
            ? 401
            : /403|PERMISSION_DENIED/i.test(rawMsg)
              ? 403
              : /404|NOT_FOUND/i.test(rawMsg)
                ? 404
                : /400|INVALID_ARGUMENT|API_KEY_INVALID/i.test(rawMsg)
                  ? 400
                  : 500;

  return {
    status,
    message: status === 502
      ? 'Máy chủ không kết nối được Google Gemini API. Hãy kiểm tra quyền mạng HTTPS của máy chủ.'
      : redactSensitiveText(rawMsg).slice(0, 240),
  };
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));

  const handleJsonParseError: express.ErrorRequestHandler = (err, _req, res, next) => {
    const anyErr = err as { type?: string; status?: number };
    if (anyErr?.type === 'entity.too.large' || anyErr?.status === 413) {
      res.status(413).json({
        error: { message: 'Dữ liệu gửi lên vượt quá giới hạn 100 KB.', code: 413 },
        status: 413,
      });
      return;
    }
    next(err);
  };
  app.use(handleJsonParseError);

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      geminiConfigured: Boolean(runtimeGeminiApiKey ?? process.env.GEMINI_API_KEY?.trim()),
      defaultModel: DEFAULT_GEMINI_MODEL,
    });
  });

  app.post('/api/ai-anim/key', (req, res) => {
    const apiKey = typeof req.body?.apiKey === 'string' ? req.body.apiKey.trim() : '';
    if (!apiKey || apiKey.length > 512) {
      res.status(400).json({ error: { message: 'API key Gemini không hợp lệ.', code: 400 } });
      return;
    }
    runtimeGeminiApiKey = apiKey;
    res.json({ ok: true, configured: true });
  });

  app.delete('/api/ai-anim/key', (_req, res) => {
    runtimeGeminiApiKey = null;
    res.json({
      ok: true,
      configured: Boolean(process.env.GEMINI_API_KEY?.trim()),
    });
  });

  const handleListGeminiModels: express.RequestHandler = async (req, res) => {
    const ai = createServerGeminiClient();
    if (!ai) {
      res.status(503).json({
        error: {
          message: 'Máy chủ chưa có Gemini API key. Hãy nhập key trong Cài đặt AI hoặc cấu hình Settings > Secrets.',
          status: 'UNAVAILABLE',
        },
      });
      return;
    }

    const abortController = new AbortController();
    const timer = setTimeout(() => abortController.abort(), SERVER_GEMINI_TIMEOUT_MS);
    res.on('close', () => {
      if (!res.writableEnded) abortController.abort();
    });

    try {
      const pager = await ai.models.list({
        config: { pageSize: 100, abortSignal: abortController.signal },
      });
      const models: { name: string; displayName?: string }[] = [];
      for await (const m of pager) {
        if (abortController.signal.aborted) return;
        if (m.name) {
          models.push({ name: m.name, displayName: m.displayName });
        }
        if (models.length >= 200) break;
      }
      res.json({ models });
    } catch (err) {
      if (abortController.signal.aborted) return;
      const mapped = extractGeminiError(err);
      res.status(mapped.status).json({
        error: { message: mapped.message, code: mapped.status },
      });
    } finally {
      clearTimeout(timer);
    }
  };

  app.get('/api/ai-anim/models', handleListGeminiModels);
  app.get('/api/gemini/models', handleListGeminiModels);

  app.post('/api/ai-anim/generate', async (req, res) => {
    const ai = createServerGeminiClient();
    if (!ai) {
      res.status(503).json({
        error: {
          message: 'Máy chủ chưa có Gemini API key. Hãy nhập key trong Cài đặt AI hoặc cấu hình Settings > Secrets.',
          status: 'UNAVAILABLE',
        },
        text: '',
        finishReason: null,
        blockReason: null,
        status: 503,
      });
      return;
    }

    const rawBytes = Buffer.byteLength(JSON.stringify(req.body ?? {}), 'utf8');
    if (rawBytes > MAX_AI_ANIM_BYTES) {
      res.status(413).json({
        error: {
          message: 'Dữ liệu gửi lên vượt quá giới hạn 100 KB.',
          code: 413,
        },
        text: '',
        finishReason: null,
        blockReason: null,
        status: 413,
      });
      return;
    }

    const body = req.body as {
      model?: unknown;
      system?: unknown;
      user?: unknown;
      schema?: unknown;
      maxTokens?: unknown;
      includeThinking?: unknown;
    };

    const userPrompt = typeof body?.user === 'string' ? body.user.trim() : '';
    if (!userPrompt) {
      res.status(400).json({
        error: { message: 'Thiếu nội dung prompt gửi tới Gemini.', code: 400 },
        text: '',
        finishReason: null,
        blockReason: null,
        status: 400,
      });
      return;
    }

    const model = resolveGeminiModel(body?.model);
    const systemInstruction = typeof body?.system === 'string' ? body.system : undefined;
    const responseSchema = normalizeSchema(body?.schema);
    const maxOutputTokens =
      typeof body?.maxTokens === 'number' && Number.isFinite(body.maxTokens) && body.maxTokens > 0
        ? Math.floor(body.maxTokens)
        : 2048;
    // Keep more of the bounded output budget available for the structured JSON pose script.
    const shouldUseLowThinking = /^gemini-(3|4)(?:[.-]|$)/i.test(model);

    const abortController = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      abortController.abort();
    }, SERVER_GEMINI_TIMEOUT_MS);
    res.on('close', () => {
      if (!res.writableEnded) abortController.abort();
    });

    try {
      const generateOptions = {
        model,
        contents: userPrompt,
        config: {
          ...(systemInstruction ? { systemInstruction } : {}),
          responseMimeType: 'application/json',
          ...(responseSchema ? { responseSchema } : {}),
          maxOutputTokens,
          ...(shouldUseLowThinking
            ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
            : {}),
          abortSignal: abortController.signal,
        },
      };
      let response;
      for (let attempt = 0; ; attempt++) {
        try {
          response = await ai.models.generateContent(generateOptions);
          break;
        } catch (err) {
          if (attempt > 0 || extractGeminiError(err).status !== 503) throw err;
          await new Promise((resolve) => setTimeout(resolve, 800));
          if (abortController.signal.aborted) throw err;
        }
      }

      const candidate0 = response.candidates?.[0];
      const partsText = (candidate0?.content?.parts ?? [])
        .map((p) => (typeof p?.text === 'string' ? p.text : ''))
        .filter(Boolean)
        .join('\n');
      const text = partsText.trim() ? partsText : (response.text ?? '');
      const finishReason = candidate0?.finishReason ?? null;
      const blockReason = response.promptFeedback?.blockReason ?? null;

      res.status(200).json({
        text,
        finishReason,
        blockReason,
        status: 200,
        model,
      });
    } catch (err) {
      if (timedOut) {
        res.status(504).json({
          error: {
            message: 'Quá thời gian chờ (60s) khi gọi Gemini trên máy chủ.',
            code: 504,
          },
          text: '',
          finishReason: null,
          blockReason: null,
          status: 504,
        });
        return;
      }
      if (abortController.signal.aborted) return;
      const mapped = extractGeminiError(err);
      res.status(mapped.status).json({
        error: { message: mapped.message, code: mapped.status },
        text: '',
        finishReason: null,
        blockReason: null,
        status: mapped.status,
      });
    } finally {
      clearTimeout(timer);
    }
  });



  app.post('/api/gemini/generate-json', async (req, res) => {
    const ai = createServerGeminiClient();
    if (!ai) {
      res.status(503).json({
        error: {
          message: 'Máy chủ chưa có Gemini API key. Hãy nhập key trong Cài đặt AI hoặc cấu hình Settings > Secrets.',
          status: 'UNAVAILABLE',
        },
      });
      return;
    }

    const body = req.body as {
      model?: unknown;
      system?: unknown;
      user?: unknown;
      schema?: unknown;
      maxTokens?: unknown;
      includeThinking?: unknown;
    };

    const userPrompt = typeof body?.user === 'string' ? body.user.trim() : '';
    if (!userPrompt) {
      res.status(400).json({ error: { message: 'Thiếu nội dung prompt gửi tới Gemini.' } });
      return;
    }

    const model = resolveGeminiModel(body?.model);
    const systemInstruction = typeof body?.system === 'string' ? body.system : undefined;
    const responseSchema = normalizeSchema(body?.schema);
    const maxOutputTokens =
      typeof body?.maxTokens === 'number' && Number.isFinite(body.maxTokens) && body.maxTokens > 0
        ? Math.floor(body.maxTokens)
        : undefined;
    const shouldIncludeThinking =
      body?.includeThinking === true && supportsThinkingLevel(model);

    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) abortController.abort();
    });

    try {
      const response = await ai.models.generateContent({
        model,
        contents: userPrompt,
        config: {
          ...(systemInstruction ? { systemInstruction } : {}),
          responseMimeType: 'application/json',
          ...(responseSchema ? { responseSchema } : {}),
          ...(maxOutputTokens ? { maxOutputTokens } : {}),
          ...(shouldIncludeThinking
            ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
            : {}),
          abortSignal: abortController.signal,
        },
      });

      res.json({
        candidates: response.candidates ?? [],
        promptFeedback: response.promptFeedback ?? undefined,
        text: response.text ?? undefined,
        model,
      });
    } catch (err) {
      if (abortController.signal.aborted) return;
      const mapped = extractGeminiError(err);
      res.status(mapped.status).json({
        error: { message: mapped.message, code: mapped.status },
      });
    }
  });

  app.post('/api/gemini/generate-stream', async (req, res) => {
    const ai = createServerGeminiClient();
    if (!ai) {
      res.status(503).json({
        error: {
          message: 'Máy chủ chưa có GEMINI_API_KEY trong Settings > Secrets.',
          status: 'UNAVAILABLE',
        },
      });
      return;
    }

    const body = req.body as {
      model?: unknown;
      system?: unknown;
      user?: unknown;
      includeThinking?: unknown;
    };
    const userPrompt = typeof body?.user === 'string' ? body.user.trim() : '';
    if (!userPrompt) {
      res.status(400).json({ error: { message: 'Thiếu nội dung prompt.' } });
      return;
    }

    const model = resolveGeminiModel(body?.model);
    const systemInstruction = typeof body?.system === 'string' ? body.system : undefined;
    const shouldIncludeThinking =
      body?.includeThinking === true && supportsThinkingLevel(model);

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');

    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) abortController.abort();
    });

    try {
      const stream = await ai.models.generateContentStream({
        model,
        contents: userPrompt,
        config: {
          ...(systemInstruction ? { systemInstruction } : {}),
          ...(shouldIncludeThinking
            ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
            : {}),
          abortSignal: abortController.signal,
        },
      });

      for await (const chunk of stream) {
        if (chunk.text) {
          res.write(`data: ${JSON.stringify({ text: chunk.text })}\n\n`);
        }
      }
      res.write('event: done\ndata: {}\n\n');
      res.end();
    } catch (err) {
      if (abortController.signal.aborted) return;
      const mapped = extractGeminiError(err);
      res.write(`event: error\ndata: ${JSON.stringify({ error: mapped.message })}\n\n`);
      res.end();
    }
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: { message: 'API endpoint không tồn tại.', code: 404 } });
  });

  if (process.env.NODE_ENV !== 'production') {
    const vitePromise = import('vite').then(({ createServer: createViteServer }) =>
      createViteServer({
        server: { middlewareMode: true, hmr: false },
        appType: 'spa',
      })
    );
    app.use(async (req, res, next) => {
      try {
        const vite = await vitePromise;
        vite.middlewares(req, res, next);
      } catch (err) {
        next(err);
      }
    });
  } else {
    const distDir = path.join(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
