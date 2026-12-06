import { GeminiAdapterError } from './LlmProvider';
import {
  AI_HARD_LIMITS,
  type AiPipelineResult,
  type AiPreviewPayload,
  type GeminiErrorDetails,
  type LlmProvider,
} from './types';

export interface ValidationOutcome<T> {
  valid: boolean;
  value: T | null;
  errors: string[];
}

export function buildPreviewPayload(system: string, user: string): AiPreviewPayload {
  const estimatedChars = system.length + user.length;
  return {
    system,
    user,
    estimatedChars,
    estimatedTokens: Math.ceil(estimatedChars / 4),
  };
}

/**
 * Unified LLM request pipeline with:
 * - 60s timeout + external AbortSignal support
 * - Untrusted JSON validation
 * - Automatic retry ONCE with parse/validation errors appended (never retries fatal 4xx/safety/MAX_TOKENS)
 * - Structured errorDetails for collapsible UI diagnostics
 */
export async function runValidatedLlmPipeline<T>(params: {
  provider: LlmProvider;
  system: string;
  user: string;
  schema: object;
  validate: (raw: unknown) => ValidationOutcome<T>;
  maxTokens?: number;
  timeoutMs?: number;
  externalSignal?: AbortSignal;
}): Promise<AiPipelineResult<T>> {
  const timeoutMs = params.timeoutMs ?? AI_HARD_LIMITS.REQUEST_TIMEOUT_MS;
  const maxTokens = params.maxTokens ?? AI_HARD_LIMITS.MAX_TOKENS;

  const invokeOnce = async (
    userPrompt: string
  ): Promise<{
    raw?: unknown;
    error?: string;
    aborted?: boolean;
    retryable?: boolean;
    errorDetails?: GeminiErrorDetails | null;
  }> => {
    const controller = new AbortController();
    let timedOut = false;

    const onExternalAbort = () => controller.abort();
    if (params.externalSignal) {
      if (params.externalSignal.aborted) {
        return { aborted: true, error: 'Đã huỷ yêu cầu AI theo thao tác người dùng.' };
      }
      params.externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }

    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    try {
      const raw = await params.provider.generateJson({
        system: params.system,
        user: userPrompt,
        schema: params.schema,
        maxTokens,
        signal: controller.signal,
      });
      return { raw };
    } catch (err) {
      if (timedOut) {
        return {
          error: `Quá thời gian chờ (${Math.round(timeoutMs / 1000)}s) khi gọi AI.`,
          retryable: false,
        };
      }
      if (controller.signal.aborted || params.externalSignal?.aborted) {
        return { aborted: true, error: 'Đã huỷ yêu cầu AI.' };
      }
      if (err instanceof GeminiAdapterError) {
        return {
          error: err.message,
          retryable: err.retryable,
          errorDetails: err.details,
        };
      }
      if (err instanceof SyntaxError) {
        return {
          error: `AI trả về JSON không hợp lệ: ${err.message}`,
          retryable: true,
        };
      }
      return {
        error: `Lỗi gọi AI: ${(err as Error).message}`,
        retryable: false,
      };
    } finally {
      clearTimeout(timer);
      params.externalSignal?.removeEventListener('abort', onExternalAbort);
    }
  };

  // Attempt 1
  const first = await invokeOnce(params.user);
  if (first.aborted) {
    return {
      ok: false,
      data: null,
      errors: [first.error!],
      errorDetails: first.errorDetails,
      retried: false,
      aborted: true,
    };
  }

  let firstErrors: string[] = [];
  if (!first.error) {
    const check = params.validate(first.raw);
    if (check.valid && check.value !== null) {
      return { ok: true, data: check.value, errors: [], retried: false, aborted: false };
    }
    firstErrors = check.errors;
  } else {
    if (first.retryable === false) {
      return {
        ok: false,
        data: null,
        errors: [first.error],
        errorDetails: first.errorDetails,
        retried: false,
        aborted: false,
      };
    }
    firstErrors = [first.error];
  }

  // Retry ONCE with parse/validation errors appended
  const retryPrompt = `${params.user}\n\n[LẦN THỬ LẠI — SỬA LỖI]\nKết quả trước chưa hợp lệ vì các lỗi sau:\n- ${firstErrors.join(
    '\n- '
  )}\nHãy sửa chính xác các lỗi trên và chỉ trả về JSON hợp lệ.`;

  const second = await invokeOnce(retryPrompt);
  if (second.aborted) {
    return {
      ok: false,
      data: null,
      errors: [second.error!],
      errorDetails: second.errorDetails ?? first.errorDetails,
      retried: true,
      aborted: true,
    };
  }
  if (second.error) {
    return {
      ok: false,
      data: null,
      errors: [`Thử lại vẫn thất bại: ${second.error}`],
      errorDetails: second.errorDetails ?? first.errorDetails,
      retried: true,
      aborted: false,
    };
  }

  const check2 = params.validate(second.raw);
  if (check2.valid && check2.value !== null) {
    return { ok: true, data: check2.value, errors: [], retried: true, aborted: false };
  }

  return {
    ok: false,
    data: null,
    errors:
      check2.errors.length > 0
        ? check2.errors
        : ['Dữ liệu AI trả về không đạt kiểm tra hợp lệ.'],
    errorDetails: second.errorDetails ?? first.errorDetails,
    retried: true,
    aborted: false,
  };
}
