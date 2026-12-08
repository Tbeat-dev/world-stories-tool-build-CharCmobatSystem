import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { buildProceduralWarriorRig } from '../combat/RigBuilder';
import { createAuthoredClipFromBindPose, sampleAuthoredClipAtFrame } from '../animator/KeyframeStore';
import type { PoseSnapshotMap } from '../animator/types';
import { runValidatedLlmPipeline } from './AiRequestPipeline';
import { resolveHumanBoneRoleMap } from './BoneRoleMap';
import { bakeEditListToAuthoredClip } from './ClipSequencer';
import { analyzeClipForCombat } from './CombatAnalyzer';
import { applyEditPlan, isClipLooped, validateEditPlan } from './EditPlan';
import {
  buildKeywordFallbackEditList,
  buildLibraryCatalog,
  searchLibraryClips,
  validateEditList,
} from './LibraryRetrieval';
import {
  checkGeminiModel,
  createDefaultAiSettings,
  createLlmProvider,
  GeminiAdapterError,
  GeminiProvider,
  generateGeminiStream,
  loadAiSettings,
  mapGeminiHttpErrorMessage,
  sanitizeResponseSchema,
  testGeminiConnection,
} from './LlmProvider';
import {
  getPoseScriptEndPose,
  planPoseScriptSegments,
  POSE_SCRIPT_JSON_SCHEMA,
  SAMPLE_POSE_SCRIPTS,
  stitchPoseScriptSegments,
  validatePoseScript,
} from './PoseScript';
import { computeAimBoneLocalQuat, solvePoseScriptToAuthoredClip } from './PoseSolver';
import type { LlmProvider, PoseScript } from './types';

function captureBindPose(skeleton: THREE.Skeleton): PoseSnapshotMap {
  const out: PoseSnapshotMap = {};
  for (const b of skeleton.bones) {
    out[b.name] = {
      q: [b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w],
      ...(b.name === 'hips' || b.name === 'root'
        ? { p: [b.position.x, b.position.y, b.position.z] }
        : {}),
    };
  }
  return out;
}

describe('Phase AI-0: Server-Backed Gemini Provider & Validated Request Pipeline', () => {
  it('distinguishes Gemini overload from missing server key on HTTP 503', () => {
    expect(
      mapGeminiHttpErrorMessage(
        503,
        'The model is currently experiencing high demand. Spikes in demand are usually temporary.'
      )
    ).toContain('Gemini đang quá tải');
    expect(mapGeminiHttpErrorMessage(503, 'No GEMINI_API_KEY configured')).toContain(
      'Settings > Secrets'
    );
  });

  it('creates server-backed GeminiProvider without requiring a browser API key', () => {
    const def = createDefaultAiSettings();
    const provider = createLlmProvider(def);
    expect(provider).not.toBeNull();
    expect(provider?.id).toBe('gemini');
  });

  it('stops a hanging Gemini connection check and reports a timeout', async () => {
    const fetchHang = vi.fn((_url: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        const abort = () => reject(new DOMException('Aborted', 'AbortError'));
        if (init?.signal?.aborted) abort();
        else init?.signal?.addEventListener('abort', abort, { once: true });
      })
    );
    vi.stubGlobal('fetch', fetchHang);

    try {
      const result = await testGeminiConnection('gemini-4-hydrogen', undefined, 5);
      expect(result.ok).toBe(false);
      expect(result.message).toContain('Quá thời gian chờ');
      expect(result.details?.status).toBe(504);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('clears legacy browser-stored Gemini settings without affecting Anthropic settings', () => {
    const sessionRemove = vi.fn();
    const localRemove = vi.fn();
    vi.stubGlobal('sessionStorage', {
      getItem: () => JSON.stringify({ provider: 'gemini', apiKey: 'legacy-gemini-key' }),
      removeItem: sessionRemove,
    });
    vi.stubGlobal('localStorage', {
      getItem: () => JSON.stringify({ provider: 'gemini', apiKey: 'legacy-gemini-key' }),
      removeItem: localRemove,
    });

    try {
      const settings = loadAiSettings();
      expect(settings.provider).toBe('gemini');
      expect(settings.apiKey).toBe('');
      expect(sessionRemove).toHaveBeenCalledOnce();
      expect(localRemove).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('retries ONCE with validation errors appended and recovers on valid 2nd response', async () => {
    let calls = 0;
    const mockProvider: LlmProvider = {
      id: 'gemini',
      generateJson: async (req) => {
        calls++;
        if (calls === 1) {
          // Invalid EditList: non-existent clip
          return { version: 1, name: 'Bad', loop: false, segments: [{ clip: 'Nope', from: 0, to: 1, speed: 1, blend: 0 }] };
        }
        expect(req.user).toContain('LẦN THỬ LẠI');
        return { version: 1, name: 'Good', loop: true, segments: [{ clip: 'Idle', from: 0, to: 1.0, speed: 1, blend: 0 }] };
      },
    };

    const candidates = [{ name: 'Idle', duration: 2.0, source_type: 'default-library' as const, tags: ['idle'], skeletonType: 'human' }];
    const res = await runValidatedLlmPipeline({
      provider: mockProvider,
      system: 'sys',
      user: 'usr',
      schema: {},
      validate: (raw) => validateEditList(raw, candidates, 4),
    });

    expect(calls).toBe(2);
    expect(res.ok).toBe(true);
    expect(res.retried).toBe(true);
    expect(res.data?.name).toBe('Good');
  });

  it('reports Vietnamese error after retry fails, supports Abort, and reports timeout', async () => {
    const alwaysBad: LlmProvider = {
      id: 'anthropic',
      generateJson: async () => ({ broken: true }),
    };
    const resBad = await runValidatedLlmPipeline({
      provider: alwaysBad,
      system: 'sys',
      user: 'usr',
      schema: {},
      validate: () => ({ valid: false, value: null, errors: ['Thiếu trường bắt buộc'] }),
    });
    expect(resBad.ok).toBe(false);
    expect(resBad.retried).toBe(true);
    expect(resBad.errors[0]).toContain('Thiếu trường bắt buộc');

    // Abort support
    const ac = new AbortController();
    ac.abort();
    const resAbort = await runValidatedLlmPipeline({
      provider: alwaysBad,
      system: 'sys',
      user: 'usr',
      schema: {},
      validate: () => ({ valid: true, value: {}, errors: [] }),
      externalSignal: ac.signal,
    });
    expect(resAbort.aborted).toBe(true);
    expect(resAbort.errors[0]).toContain('huỷ');

    // Timeout Vietnamese message
    const slowProvider: LlmProvider = {
      id: 'gemini',
      generateJson: (req) =>
        new Promise((_res, rej) => {
          req.signal.addEventListener('abort', () => rej(new Error('Aborted')));
        }),
    };
    const resTimeout = await runValidatedLlmPipeline({
      provider: slowProvider,
      system: 'sys',
      user: 'usr',
      schema: {},
      validate: () => ({ valid: true, value: {}, errors: [] }),
      timeoutMs: 25,
    });
    expect(resTimeout.ok).toBe(false);
    expect(resTimeout.errors[0]).toContain('Quá thời gian chờ');
  });

  it('retries one interrupted network call with the compact prompt and returns a short error if it fails', async () => {
    let calls = 0;
    const networkThenOk: LlmProvider = {
      id: 'gemini',
      generateJson: async (req) => {
        calls++;
        if (calls === 1) throw new TypeError('Failed to fetch');
        expect(req.system).toBe('compact system');
        expect(req.user).toContain('LẦN THỬ LẠI');
        return { ok: true };
      },
    };
    const result = await runValidatedLlmPipeline({
      provider: networkThenOk,
      system: 'long system',
      user: 'long request',
      schema: {},
      compactRetry: { system: 'compact system', user: 'short request' },
      validate: (raw) =>
        (raw as { ok?: boolean })?.ok
          ? { valid: true, value: { ok: true }, errors: [] }
          : { valid: false, value: null, errors: ['JSON không đúng'] },
    });
    expect(result.ok).toBe(true);
    expect(result.retried).toBe(true);
    expect(calls).toBe(2);

    const networkAlwaysFails: LlmProvider = {
      id: 'gemini',
      generateJson: async () => {
        throw new TypeError('Failed to fetch');
      },
    };
    const failed = await runValidatedLlmPipeline({
      provider: networkAlwaysFails,
      system: 'long system',
      user: 'long request',
      schema: {},
      compactRetry: { system: 'compact system', user: 'short request' },
      validate: () => ({ valid: false, value: null, errors: ['JSON không đúng'] }),
    });
    expect(failed.ok).toBe(false);
    expect(failed.errors.join(' ')).toContain('Không thể kết nối máy chủ AI');
    expect(failed.retried).toBe(true);
  });

  it('detects HTTP 200 HTML response ("Starting Server...") before parsing and reports host', async () => {
    const fetchHtml = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'text/html; charset=utf-8' }),
      text: async () => '<!doctype html><html><body>Starting Server...</body></html>',
    });
    vi.stubGlobal('fetch', fetchHtml);

    try {
      const provider = new GeminiProvider('gemini-4-hydrogen');
      const res = await runValidatedLlmPipeline({
        provider,
        system: 's',
        user: 'u',
        schema: {},
        validate: () => ({ valid: true, value: {}, errors: [] }),
      });

      expect(res.ok).toBe(false);
      expect(res.errors[0]).toContain('nhận được trang HTML');
      expect(res.errorDetails?.status).toBe(200);
      expect(res.errorDetails?.host).toBeTruthy();

      const conn = await testGeminiConnection('gemini-4-hydrogen');
      expect(conn.ok).toBe(false);
      expect(conn.message).toContain('FAIL');
      expect(conn.message).toContain('nhận được trang HTML');
    } finally {
      vi.unstubAllGlobals();
    }

    // Transient "Starting Server..." HTML followed by real server JSON should recover automatically
    const fetchWarmup = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'text/html; charset=utf-8' }),
        text: async () => '<!doctype html><html><title>Starting Server...</title></html>',
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        text: async () =>
          JSON.stringify({
            models: [{ name: 'models/gemini-4-hydrogen', displayName: 'Gemini 4 Hydrogen' }],
          }),
      });
    vi.stubGlobal('fetch', fetchWarmup);
    try {
      const connOk = await testGeminiConnection('gemini-4-hydrogen');
      expect(connOk.ok).toBe(true);
      expect(connOk.message).toContain('PASS');
      expect(fetchWarmup).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('calls /api/ai-anim/generate with no client API key header and maps HTTP 404, 413 & 503 cleanly', async () => {
    const rawBody404 = JSON.stringify({
      error: {
        code: 404,
        message: 'models/bad-model is not found at https://generativelanguage.googleapis.com/v1beta?key=AIzaSySecretKey1234567890',
        status: 'NOT_FOUND',
      },
      text: '',
      finishReason: null,
      blockReason: null,
      status: 404,
    });
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 404,
        statusText: 'Not Found',
        headers: new Headers({ 'content-type': 'application/json' }),
        text: async () => rawBody404,
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 413,
        statusText: 'Payload Too Large',
        headers: new Headers({ 'content-type': 'application/json' }),
        text: async () =>
          JSON.stringify({
            error: { message: 'Dữ liệu gửi lên vượt quá giới hạn 100 KB.', code: 413 },
            status: 413,
          }),
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 503,
        statusText: 'Service Unavailable',
        headers: new Headers({ 'content-type': 'application/json' }),
        text: async () =>
          JSON.stringify({
            error: { message: 'Máy chủ chưa có GEMINI_API_KEY trong Settings > Secrets.' },
            status: 503,
          }),
      });
    vi.stubGlobal('fetch', fetchSpy);

    try {
      const provider = new GeminiProvider('bad-model');
      const res = await runValidatedLlmPipeline({
        provider,
        system: 's',
        user: 'u',
        schema: {},
        validate: () => ({ valid: true, value: {}, errors: [] }),
      });

      expect(fetchSpy).toHaveBeenCalledTimes(1); // Never retries 404
      const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('/api/ai-anim/generate');
      expect((init.headers as Record<string, string>)['x-goog-api-key']).toBeUndefined();
      expect(res.ok).toBe(false);
      expect(res.errors[0]).toContain('Tên model không tồn tại, hãy kiểm tra lại');
      expect(res.errors[0]).toContain('404');
      expect(res.errors[0]).not.toContain('AIzaSySecretKey1234567890');
      expect(res.errors[0]).not.toContain('https://generativelanguage');
      expect(res.errorDetails?.status).toBe(404);
      expect(res.errorDetails?.rawSnippet).not.toContain('AIzaSySecretKey1234567890');

      const res413 = await runValidatedLlmPipeline({
        provider,
        system: 's',
        user: 'u',
        schema: {},
        validate: () => ({ valid: true, value: {}, errors: [] }),
      });
      expect(res413.ok).toBe(false);
      expect(res413.errors[0]).toContain('100 KB');

      const res503 = await runValidatedLlmPipeline({
        provider,
        system: 's',
        user: 'u',
        schema: {},
        validate: () => ({ valid: true, value: {}, errors: [] }),
      });
      expect(fetchSpy).toHaveBeenCalledTimes(3); // Never retries 404/413/503
      expect(res503.ok).toBe(false);
      expect(res503.errors[0]).toContain('Settings > Secrets');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('detects finishReason=MAX_TOKENS and blockReason explicitly', async () => {
    const fetchMaxTokens = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () =>
        JSON.stringify({
          text: '{"version": 1, "keys": [',
          finishReason: 'MAX_TOKENS',
          blockReason: null,
          status: 200,
        }),
    });
    vi.stubGlobal('fetch', fetchMaxTokens);

    try {
      const provider = new GeminiProvider('gemini-4-hydrogen');
      const resMax = await runValidatedLlmPipeline({
        provider,
        system: 's',
        user: 'u',
        schema: POSE_SCRIPT_JSON_SCHEMA,
        validate: () => ({ valid: true, value: {}, errors: [] }),
      });
      expect(resMax.ok).toBe(false);
      expect(resMax.errors[0]).toContain('Hết token, tăng giới hạn');
      expect(resMax.errorDetails?.finishReason).toBe('MAX_TOKENS');

      // Verify pose generation raised maxTokens >= 8192 in server request
      const sentBody = JSON.parse(String((fetchMaxTokens.mock.calls[0][1] as RequestInit).body));
      expect(sentBody.maxTokens).toBeGreaterThanOrEqual(8192);
      expect(sentBody.schema).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }

    const fetchBlocked = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () =>
        JSON.stringify({
          text: '',
          finishReason: null,
          blockReason: 'SAFETY',
          status: 200,
        }),
    });
    vi.stubGlobal('fetch', fetchBlocked);

    try {
      const provider = new GeminiProvider('gemini-4-hydrogen');
      await expect(
        provider.generateJson({
          system: 's',
          user: 'u',
          schema: {},
          maxTokens: 100,
          signal: new AbortController().signal,
        })
      ).rejects.toThrowError(GeminiAdapterError);
      try {
        await provider.generateJson({
          system: 's',
          user: 'u',
          schema: {},
          maxTokens: 100,
          signal: new AbortController().signal,
        });
      } catch (e) {
        const err = e as GeminiAdapterError;
        expect(err.message).toContain('SAFETY');
        expect(err.details.blockReason).toBe('SAFETY');
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('retries MAX_TOKENS once with a compact pose prompt and still omits Gemini responseSchema', async () => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        text: async () =>
          JSON.stringify({ text: '{"version":1,"keys":[', finishReason: 'MAX_TOKENS', status: 200 }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        text: async () =>
          JSON.stringify({
            text: JSON.stringify(SAMPLE_POSE_SCRIPTS.idle),
            finishReason: 'STOP',
            status: 200,
          }),
      });
    vi.stubGlobal('fetch', fetchSpy);

    try {
      const provider = new GeminiProvider('gemini-4-hydrogen');
      const result = await runValidatedLlmPipeline({
        provider,
        system: 'long pose instructions',
        user: 'long pose request',
        schema: POSE_SCRIPT_JSON_SCHEMA,
        validate: (raw) => validatePoseScript(raw),
        maxTokens: 8192,
        compactRetry: { system: 'compact instructions', user: 'short pose request' },
      });
      expect(result.ok).toBe(true);
      expect(result.retried).toBe(true);
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      const retryBody = JSON.parse(String((fetchSpy.mock.calls[1][1] as RequestInit).body));
      expect(retryBody.system).toBe('compact instructions');
      expect(retryBody.user).toContain('LẦN THỬ LẠI');
      expect(retryBody.maxTokens).toBeGreaterThanOrEqual(8192);
      expect(retryBody.schema).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('parses fenced JSON, prose-wrapped balanced JSON, retries once on invalid JSON, and verifies /api/ai-anim/models & connection', async () => {
    const fenced = '```json\n{"ok": true, "mode": "fenced"}\n```';
    const proseBalanced = 'Đây là kết quả:\n{"ok": true, "label": "chém {mạnh}", "count": 2}\nXong!';
    const validPlain = '{"ok": true, "mode": "plain"}';

    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        text: async () =>
          JSON.stringify({
            text: fenced,
            finishReason: 'STOP',
            blockReason: null,
            status: 200,
          }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        text: async () =>
          JSON.stringify({
            text: proseBalanced,
            finishReason: 'STOP',
            blockReason: null,
            status: 200,
          }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        text: async () =>
          JSON.stringify({
            text: validPlain,
            finishReason: 'STOP',
            blockReason: null,
            status: 200,
          }),
      })
      // Invalid JSON first attempt -> retries once -> valid JSON second attempt
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        text: async () =>
          JSON.stringify({
            text: 'not valid json at all',
            finishReason: 'STOP',
            blockReason: null,
            status: 200,
          }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        text: async () =>
          JSON.stringify({
            text: '{"ok": true}',
            finishReason: 'STOP',
            blockReason: null,
            status: 200,
          }),
      });
    vi.stubGlobal('fetch', fetchSpy);

    try {
      const provider = new GeminiProvider('gemini-4-hydrogen');
      const req = {
        system: 's',
        user: 'u',
        schema: {},
        maxTokens: 100,
        signal: new AbortController().signal,
      };
      expect(await provider.generateJson(req)).toEqual({ ok: true, mode: 'fenced' });
      expect(await provider.generateJson(req)).toEqual({
        ok: true,
        label: 'chém {mạnh}',
        count: 2,
      });
      expect(await provider.generateJson(req)).toEqual({ ok: true, mode: 'plain' });

      const retryRes = await runValidatedLlmPipeline({
        provider,
        system: 's',
        user: 'u',
        schema: {},
        validate: (raw) =>
          raw && (raw as { ok?: boolean }).ok
            ? { valid: true, value: raw as { ok: boolean }, errors: [] }
            : { valid: false, value: null, errors: ['Invalid'] },
      });
      expect(retryRes.ok).toBe(true);
      expect(retryRes.retried).toBe(true);

      const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('/api/ai-anim/generate');
      expect((init.headers as Record<string, string>)['x-goog-api-key']).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }

    // Verify SSE streaming helper calls /api/gemini/generate-stream
    const encoder = new TextEncoder();
    const sseStream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"text":"Xin "}\n\n'));
        controller.enqueue(encoder.encode('data: {"text":"chào!"}\n\n'));
        controller.enqueue(encoder.encode('event: done\ndata: {}\n\n'));
        controller.close();
      },
    });
    const fetchStream = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'text/event-stream' }),
      body: sseStream,
    });
    vi.stubGlobal('fetch', fetchStream);
    try {
      const deltas: string[] = [];
      const full = await generateGeminiStream({
        user: 'test',
        onChunk: (d) => deltas.push(d),
      });
      expect(full).toBe('Xin chào!');
      expect(deltas).toEqual(['Xin ', 'chào!']);
      expect(fetchStream.mock.calls[0][0]).toBe('/api/gemini/generate-stream');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('strips unsupported schema keys, checks models via /api/ai-anim/models, and verifies connection PASS', async () => {
    const dirtySchema = {
      $schema: 'http://json-schema.org/draft-07/schema#',
      title: 'IgnoredTitle',
      additionalProperties: false,
      type: 'object',
      description: 'Removed',
      properties: {
        itemsList: {
          type: 'array',
          maxItems: 5,
          minItems: 1,
          items: { type: 'string', enum: ['a', 'b'], nullable: true, default: 'a' },
        },
      },
      required: ['itemsList'],
    };
    const cleaned = sanitizeResponseSchema(dirtySchema);
    expect(cleaned).toEqual({
      type: 'object',
      properties: {
        itemsList: {
          type: 'array',
          maxItems: 5,
          items: { type: 'string', enum: ['a', 'b'], nullable: true },
        },
      },
      required: ['itemsList'],
    });

    const fetchModels = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () =>
        JSON.stringify({
          models: [
            { name: 'models/gemini-4-hydrogen', displayName: 'Gemini 4 Hydrogen' },
            { name: 'models/gemini-3.1-flash-lite', displayName: 'Gemini 3.1 Flash Lite' },
          ],
        }),
    });
    vi.stubGlobal('fetch', fetchModels);

    try {
      const okCheck = await checkGeminiModel('gemini-4-hydrogen');
      expect(okCheck.exists).toBe(true);
      const [mUrl] = fetchModels.mock.calls[0] as [string, RequestInit];
      expect(mUrl).toBe('/api/ai-anim/models');

      const missingCheck = await checkGeminiModel('gemini-unknown-99');
      expect(missingCheck.exists).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }

    const fetchPing = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () =>
        JSON.stringify({
          models: [{ name: 'models/gemini-4-hydrogen', displayName: 'Gemini 4 Hydrogen' }],
        }),
    });
    vi.stubGlobal('fetch', fetchPing);
    try {
      const pass = await testGeminiConnection('gemini-4-hydrogen');
      expect(pass.ok).toBe(true);
      expect(pass.message).toContain('PASS');
      expect(fetchPing.mock.calls[0][0]).toBe('/api/ai-anim/models');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('Phase AI-1: Library Retrieval & ClipSequencer', () => {
  it('retrieves candidates by bilingual Vietnamese/English synonyms including mirrored clips', () => {
    const rig = buildProceduralWarriorRig();
    const catalog = buildLibraryCatalog(rig.clips, 'human', true);
    const hits = searchLibraryClips('chạy rồi vung chém đảo trái', catalog, 'human');
    expect(hits.some((c) => c.name === 'Run')).toBe(true);
    expect(hits.some((c) => c.name === 'Slash_Light_1_mirror')).toBe(true);
  });

  it('rejects invalid EditList ranges and bakes multi-segment crossfade + loop closure cleanly', () => {
    const rig = buildProceduralWarriorRig();
    const bindPose = captureBindPose(rig.skeleton);
    const catalog = buildLibraryCatalog(rig.clips, 'human', true);

    const bad = validateEditList(
      {
        version: 1,
        name: 'Bad',
        loop: false,
        segments: [{ clip: 'Run', from: 0.5, to: 0.2, speed: 3.0, blend: 0.8 }],
      },
      catalog,
      5
    );
    expect(bad.valid).toBe(false);
    expect(bad.errors.length).toBeGreaterThanOrEqual(1);

    const fallback = buildKeywordFallbackEditList('đi bộ rồi chém nhẹ', catalog, 4);
    expect(fallback.segments.length).toBe(2);

    const baked = bakeEditListToAuthoredClip({
      editList: {
        version: 1,
        name: 'Walk_Then_Mirror_Slash',
        loop: true,
        segments: [
          { clip: 'Run', from: 0, to: 0.4, speed: 1, blend: 0 },
          { clip: 'Slash_Light_1_mirror', from: 0, to: 0.5, speed: 1, blend: 0.12 },
        ],
      },
      libraryClips: rig.clips,
      bindPose,
    });

    expect(baked.clip.lengthFrames).toBeGreaterThan(15);
    expect(isClipLooped(baked.clip)).toBe(true);
  });
});

describe('Phase AI-2: BoneRoleMap, PoseScript Validator & PoseSolver', () => {
  it('resolves full Human BoneRoleMap on warrior rig and recovers aim direction within 1 degree', () => {
    const rig = buildProceduralWarriorRig();
    const roleCheck = resolveHumanBoneRoleMap(rig.skeleton);
    expect(roleCheck.valid).toBe(true);
    expect(roleCheck.missingRoles).toEqual([]);

    const upperR = rig.bonesByName.upper_arm_r;
    const forearmR = rig.bonesByName.forearm_r;
    const restDir = forearmR.position.clone().normalize();
    const parentWQ = new THREE.Quaternion();
    upperR.parent!.getWorldQuaternion(parentWQ);

    const desired = new THREE.Vector3(-0.8, 0.5, 0.3).normalize();
    const q = computeAimBoneLocalQuat({
      bindLocalQ: upperR.quaternion.clone(),
      restDirBone: restDir,
      parentWorldQ: parentWQ,
      desiredWorldDir: desired,
    });

    const resultingDir = restDir.clone().applyQuaternion(q).applyQuaternion(parentWQ).normalize();
    const errDeg = THREE.MathUtils.radToDeg(resultingDir.angleTo(desired));
    expect(errDeg).toBeLessThan(1.0);
  });

  it('validates PoseScript, rejects zero/NaN vectors, and solves all 3 golden sample scripts cleanly', () => {
    const rig = buildProceduralWarriorRig();
    const bindPose = captureBindPose(rig.skeleton);
    const { map } = resolveHumanBoneRoleMap(rig.skeleton);

    const badScript = structuredClone(SAMPLE_POSE_SCRIPTS.wave);
    badScript.keys[0].arm_r!.upper = [0, 0, 0]; // Zero vector
    badScript.keys[0].hips!.yaw = 180; // Out of range [-90..90]
    const vBad = validatePoseScript(badScript);
    expect(vBad.valid).toBe(false);
    expect(vBad.errors.length).toBeGreaterThanOrEqual(2);

    for (const key of ['idle', 'wave', 'slash'] as const) {
      const script = SAMPLE_POSE_SCRIPTS[key];
      expect(validatePoseScript(script).valid).toBe(true);
      const solved = solvePoseScriptToAuthoredClip({
        script,
        skeleton: rig.skeleton,
        roleMap: map,
        bindPose,
      });
      expect(solved.clip.lengthFrames).toBe(script.lengthFrames);
      if (script.loop) {
        expect(isClipLooped(solved.clip)).toBe(true);
      }
      // Verify no NaN quaternions
      for (const ch of Object.values(solved.clip.bones)) {
        for (const k of ch.rot) {
          expect(k.q.every(Number.isFinite)).toBe(true);
        }
      }
    }
  });

  it('accepts sparse frame 0 pose groups that PoseSolver fills with neutral defaults', () => {
    const sparseScript = {
      version: 1,
      name: 'Friendly_Wave',
      lengthFrames: 60,
      loop: true,
      inPlace: true,
      keys: [
        { frame: 0, head: { pitch: 0 } },
        { frame: 30, arm_r: { upper: [0.2, 0.9, 0.1], lower: [0, 0.8, 0.2] } },
        { frame: 60, arm_r: { upper: [0, -1, 0], lower: [0, -1, 0] }, head: { pitch: 0 } },
      ],
    };
    expect(validatePoseScript(sparseScript).valid).toBe(true);
    expect(
      validatePoseScript({ ...sparseScript, keys: [{ frame: 0 }, { frame: 60 }] }).valid
    ).toBe(false);
  });

  it('keeps the pose key array cap in validation instead of the provider schema', () => {
    expect('maxItems' in POSE_SCRIPT_JSON_SCHEMA.properties.keys).toBe(false);
    expect(validatePoseScript({
      ...SAMPLE_POSE_SCRIPTS.wave,
      keys: Array.from({ length: 25 }, (_, frame) => ({ frame, head: { pitch: 0 } })),
    }).valid).toBe(false);
  });

  it('plans clips as contiguous <=60-frame segments and stitches sparse keys at shared boundaries', () => {
    for (const totalFrames of [12, 60, 61, 120, 121, 300]) {
      const segments = planPoseScriptSegments(totalFrames);
      expect(segments.reduce((sum, segment) => sum + segment.lengthFrames, 0)).toBe(totalFrames);
      expect(segments.every((segment) => segment.lengthFrames >= 12 && segment.lengthFrames <= 60)).toBe(true);
      expect(segments.reduce((sum, segment) => sum + segment.keyBudget, 0)).toBe(24);
      expect(segments[0].startFrame).toBe(0);
      for (let i = 1; i < segments.length; i++) {
        expect(segments[i].startFrame).toBe(segments[i - 1].startFrame + segments[i - 1].lengthFrames);
      }
    }

    const [firstRange, secondRange] = planPoseScriptSegments(61);
    const first: PoseScript = {
      ...SAMPLE_POSE_SCRIPTS.idle,
      lengthFrames: firstRange.lengthFrames,
      keys: [
        { frame: 0, spine: { pitch: 1 } },
        { frame: firstRange.lengthFrames, spine: { pitch: 2 }, head: { yaw: 5 } },
      ],
    };
    const second: PoseScript = {
      ...SAMPLE_POSE_SCRIPTS.wave,
      lengthFrames: secondRange.lengthFrames,
      keys: [
        { frame: 0, spine: { yaw: 3 }, arm_r: { upper: [0, 1, 0] as [number, number, number] } },
        { frame: secondRange.lengthFrames, spine: { pitch: 4 } },
      ],
    };
    const endPose = getPoseScriptEndPose(first);
    expect(endPose.frame).toBe(firstRange.lengthFrames);
    const stitched = stitchPoseScriptSegments(
      [
        { startFrame: firstRange.startFrame, script: first },
        { startFrame: secondRange.startFrame, script: second },
      ],
      61,
      false
    );
    expect(stitched.lengthFrames).toBe(61);
    expect(stitched.keys[0].frame).toBe(0);
    expect(stitched.keys[stitched.keys.length - 1].frame).toBe(61);
    const seam = stitched.keys.find((key) => key.frame === firstRange.lengthFrames);
    expect(seam?.spine).toMatchObject({ pitch: 2, yaw: 3 });
    expect(seam?.head?.yaw).toBe(5);
    expect(seam?.arm_r?.upper).toEqual([0, 1, 0]);
  });

  it('drops invalid pose tracks in recovery mode while retaining strict validation by default', () => {
    const malformed = structuredClone(SAMPLE_POSE_SCRIPTS.wave);
    malformed.keys[0].arm_r!.upper = [0, 0, 0];
    malformed.keys[0].hips!.yaw = 180;
    expect(validatePoseScript(malformed).valid).toBe(false);
    const recovered = validatePoseScript(malformed, { dropInvalidTracks: true });
    expect(recovered.valid).toBe(true);
    expect(recovered.value?.keys[0].arm_r).toBeUndefined();
    expect(recovered.value?.keys[0].hips).toBeUndefined();
    expect(recovered.value?.keys[0].arm_l).toBeDefined();
  });
});

describe('Phase AI-3: EditPlan Pure Ops & Loop Preservation', () => {
  it('applies time_scale + anticipation + mirror and preserves loop when source was looped', () => {
    const rig = buildProceduralWarriorRig();
    const bindPose = captureBindPose(rig.skeleton);
    const { map } = resolveHumanBoneRoleMap(rig.skeleton);
    const { clip: waveClip } = solvePoseScriptToAuthoredClip({
      script: SAMPLE_POSE_SCRIPTS.wave,
      skeleton: rig.skeleton,
      roleMap: map,
      bindPose,
    });
    expect(isClipLooped(waveClip)).toBe(true);

    const planCheck = validateEditPlan(
      {
        version: 1,
        ops: [
          { op: 'time_scale', from: 0, to: 1.0, factor: 1.5 },
          { op: 'anticipation', frames: 4, strength: 0.7 },
          { op: 'amplitude', group: 'arm_r', factor: 1.2 },
        ],
      },
      waveClip.lengthFrames
    );
    expect(planCheck.valid).toBe(true);

    const edited = applyEditPlan(waveClip, planCheck.value!.ops, {
      skeleton: rig.skeleton,
      roleMap: map,
      bindPose,
    });
    expect(edited.lengthFrames).toBeLessThan(waveClip.lengthFrames);
    expect(isClipLooped(edited)).toBe(true);

    // Ensure no NaNs at sampled frames
    const midPose = sampleAuthoredClipAtFrame(edited, Math.round(edited.lengthFrames / 2));
    expect(midPose.upper_arm_r.q.every(Number.isFinite)).toBe(true);
  });
});

describe('Phase AI-4: Offline Combat Motion Analyzer', () => {
  it('detects Startup/Active/Recovery within 2 frames of synthetic swing peak and rejects static idle', () => {
    const rig = buildProceduralWarriorRig();
    const bindPose = captureBindPose(rig.skeleton);

    // 1. Static clip -> must report not found instead of inventing data
    const staticAuthored = createAuthoredClipFromBindPose('Static_Pose', 30, bindPose);
    const staticThree = new THREE.AnimationClip(staticAuthored.name, 1.0, [
      new THREE.QuaternionKeyframeTrack('upper_arm_r.quaternion', [0, 1], [0, 0, 0, 1, 0, 0, 0, 1]),
    ]);
    const staticRes = analyzeClipForCombat({
      clip: staticThree,
      skeleton: rig.skeleton,
      bindPose,
    });
    expect(staticRes.found).toBe(false);
    expect(staticRes.reason).toContain('Không tìm thấy đòn đánh');

    // 2. Synthetic slash clip with fast peak centered at t = 0.45s (frame ~13.5 of 30)
    const slashClip = new THREE.AnimationClip('Synth_Slash', 1.0, [
      new THREE.QuaternionKeyframeTrack(
        'upper_arm_r.quaternion',
        [0, 0.3, 0.45, 0.6, 1.0],
        [
          ...new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, 0.2)).toArray(),
          ...new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.3, -0.4, 0.8)).toArray(),
          ...new THREE.Quaternion().setFromEuler(new THREE.Euler(-1.4, 0.7, -0.3)).toArray(),
          ...new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.7, 0.9, -0.4)).toArray(),
          ...new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, 0.2)).toArray(),
        ]
      ),
    ]);

    const analysis = analyzeClipForCombat({
      clip: slashClip,
      skeleton: rig.skeleton,
      bindPose,
    });
    expect(analysis.found).toBe(true);
    expect(Math.abs(analysis.peakFrame - 13)).toBeLessThanOrEqual(2);
    expect(analysis.startupEnd).toBeLessThan(analysis.activeEnd);
    expect(analysis.cancelStart).toBeGreaterThanOrEqual(analysis.activeEnd);
    expect(analysis.moveDraft?.hitboxes.length).toBe(1);
    expect(analysis.vfxBindingsDraft.length).toBeGreaterThanOrEqual(2);
  });
});
