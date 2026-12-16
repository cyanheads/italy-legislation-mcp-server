/**
 * @fileoverview Paced HTTP exchanges, byte bounds, and safe network failures.
 * @module services/normattiva/normattiva-transport
 */

import {
  JsonRpcErrorCode,
  McpError,
  rateLimited,
  serializationError,
  serviceUnavailable,
} from '@cyanheads/mcp-ts-core/errors';
import { createPacer, withRetry } from '@cyanheads/mcp-ts-core/utils';
import type { ZodType } from 'zod';

const transientStatuses = new Set([408, 429, 500, 502, 503, 504]);
const jsonLimitBytes = 32 * 1024 * 1024;

/** Identifies a connection reset to the URN circuit without exposing transport details. */
export class ConnectionReset extends McpError {
  constructor() {
    super(JsonRpcErrorCode.ServiceUnavailable, 'Normattiva closed the connection.', {
      reason: 'upstream_unavailable',
      retryable: true,
    });
  }
}

/** Whether a read failed because Normattiva closed the connection, on its last attempt too. */
export function endedInReset(error: unknown): boolean {
  // The retry wraps the last attempt's error as its cause.
  return (
    error instanceof ConnectionReset ||
    (error instanceof Error && error.cause instanceof ConnectionReset)
  );
}

class PacerShed extends McpError {
  constructor() {
    super(
      JsonRpcErrorCode.ServiceUnavailable,
      'Normattiva request queue could not start in time.',
      {
        reason: 'upstream_unavailable',
        retryable: true,
      },
    );
  }
}

/** Injectable network and timings for boundary tests. */
export type NormattivaTransportOptions = {
  fetch?: typeof fetch;
  minStartGapMs?: number;
  requestTimeoutMs?: number;
  urnCooldownMs?: number;
};

/** Paces each actual request, including retries and followed download redirects. */
export class NormattivaTransport {
  private readonly pacer;
  private readonly requestTimeoutMs: number;
  private readonly fetchRequest: typeof fetch;

  constructor(options: NormattivaTransportOptions) {
    this.fetchRequest = options.fetch ?? ((url, init) => fetch(url, init));
    this.requestTimeoutMs = options.requestTimeoutMs ?? 20_000;
    this.pacer = createPacer({
      name: 'normattiva',
      limits: [],
      minStartGapMs: options.minStartGapMs ?? 2_500,
      maxConcurrent: 1,
      maxQueueDepth: 24,
    });
  }

  /** Executes a single paced exchange and consumes or cancels its body before releasing the slot. */
  async exchange<T>(
    url: string,
    init: RequestInit,
    signal: AbortSignal,
    consume: (response: Response, signal: AbortSignal) => Promise<T>,
    beforeFetch?: () => void,
  ): Promise<T> {
    try {
      return await this.pacer.run(
        async () => {
          signal.throwIfAborted();
          beforeFetch?.();
          const timeout = AbortSignal.timeout(this.requestTimeoutMs);
          const attemptSignal = AbortSignal.any([signal, timeout]);
          let response: Response | undefined;
          try {
            response = await this.fetchRequest(url, {
              ...init,
              signal: attemptSignal,
              redirect: 'manual',
            });
            const result = await consume(response, attemptSignal);
            attemptSignal.throwIfAborted();
            return result;
          } catch (error) {
            signal.throwIfAborted();
            // An optional diagnostic timing out cannot make a received HTTP rejection retryable.
            if (error instanceof McpError && error.data?.reason === 'upstream_rejected')
              throw error;
            if (timeout.aborted) {
              throw unavailable();
            }
            if (error instanceof Error) {
              const code = transportCode(error);
              if (
                code === 'ECONNRESET' ||
                code === 'UND_ERR_SOCKET' ||
                code === 'ConnectionClosed'
              ) {
                throw new ConnectionReset();
              }
              if (!response || error instanceof TypeError || code) {
                throw unavailable();
              }
            }
            throw error;
          } finally {
            if (response?.body && !response.bodyUsed) await response.body.cancel();
          }
        },
        { signal, maxWaitMs: 50_000 },
      );
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof McpError && error.data?.reason === 'pacer_shed') {
        throw new PacerShed();
      }
      throw error;
    }
  }

  /** Retries safe reads after the complete exchange fails transiently. */
  read<T>(operation: (signal: AbortSignal) => Promise<T>, signal: AbortSignal): Promise<T> {
    return withRetry(({ signal }) => operation(signal), {
      signal,
      maxRetries: 1,
      baseDelayMs: 500,
      maxDelayMs: 5_000,
      isTransient: (error) =>
        error instanceof McpError &&
        !(error instanceof PacerShed) &&
        error.data?.retryable === true,
    });
  }
}

function transportCode(error: Error): string | undefined {
  for (const item of [error, error.cause]) {
    if (item instanceof Error && 'code' in item && typeof item.code === 'string') {
      return item.code;
    }
  }
  return undefined;
}

function unavailable() {
  return serviceUnavailable('Normattiva did not complete the request.', {
    reason: 'upstream_unavailable',
    retryable: true,
  });
}

/** Maps an unusable HTTP status without retaining headers, URLs or provider debug text. */
export function httpFailure(response: Response): McpError {
  const { status } = response;
  const retryAfterSeconds = readRetryAfter(response);
  const retryData =
    retryAfterSeconds === undefined
      ? {}
      : {
          retryAfter: retryAfterSeconds,
          retry_after_seconds: retryAfterSeconds,
        };
  if (status === 429) {
    return rateLimited('Normattiva is rate limiting requests.', {
      reason: 'upstream_rate_limited',
      retryable: true,
      ...retryData,
    });
  }
  if (status === 408 || status >= 500) {
    return serviceUnavailable('Normattiva is temporarily unavailable.', {
      reason: 'upstream_unavailable',
      retryable: transientStatuses.has(status),
      ...retryData,
    });
  }
  return serviceUnavailable('Normattiva rejected the request.', {
    reason: 'upstream_rejected',
    retryable: false,
  });
}

/** Converts a numeric or HTTP-date retry hint to safe integral seconds. */
export function readRetryAfter(response: Response): number | undefined {
  const header = response.headers.get('Retry-After')?.trim();
  if (!header) return undefined;
  const seconds = /^\d+$/.test(header)
    ? Number(header)
    : Math.max(0, Math.ceil((Date.parse(header) - Date.now()) / 1000));
  return Number.isSafeInteger(seconds) ? seconds : undefined;
}

/** Creates a stable malformed-response error without exposing parse or schema diagnostics. */
export function invalidResponse() {
  return serializationError('Normattiva returned an unexpected response.', {
    reason: 'unexpected_upstream_response',
    retryable: false,
  });
}

/** Creates a stable unsafe export error without exposing the archive or redirect. */
export function unsafeExport() {
  return serializationError('Normattiva returned an unsafe export response.', {
    reason: 'unsafe_export',
    retryable: false,
  });
}

/** Collects a complete bounded response and cancels its stream on overflow. */
export async function readBytes(
  response: Response,
  signal: AbortSignal,
  maxBytes: number,
  boundFailure: () => McpError = invalidResponse,
): Promise<Uint8Array> {
  signal.throwIfAborted();
  if (Number(response.headers.get('Content-Length')) > maxBytes) throw boundFailure();
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  let cancellation: Promise<void> | undefined;
  const cancel = () => {
    cancellation = reader.cancel(signal.reason);
  };
  signal.addEventListener('abort', cancel, { once: true });
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw boundFailure();
      }
      chunks.push(value);
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    reader.releaseLock();
    if (cancellation) {
      try {
        await cancellation;
      } finally {
        signal.throwIfAborted();
      }
    }
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/** Parses complete JSON once under the exchange's body deadline. */
export async function readJson(
  response: Response,
  signal: AbortSignal,
  maxBytes = jsonLimitBytes,
): Promise<unknown> {
  const bytes = await readBytes(response, signal, maxBytes);
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw invalidResponse();
  }
}

/** Validates already decoded provider data and preserves the selected schema's inferred type. */
export function validate<T>(schema: ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw invalidResponse();
  return result.data;
}
