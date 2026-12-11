/**
 * @fileoverview Scripted Normattiva upstream and clock helpers shared by the current-export tool tests.
 * @module tests/helpers/export-upstream
 */
import type { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { vi } from 'vitest';

export type Result = Awaited<ReturnType<typeof runToolContract>>;

export const providerToken = '00000000-0000-4000-8000-000000000099';
/** The `x-ipzs-location` of the redirect that serves the finished export. */
export const download = `/t/normattiva.api/bff-opendata/v1/api/v1/collections/download/collection-asincrona/${providerToken}`;

/** Upstream responses served in order; a test queues them and every one must be consumed. */
export const responses: Response[] = [];
export const fetch = vi.fn<typeof globalThis.fetch>(async () => {
  const response = responses.shift();
  if (!response) throw new Error('Unexpected upstream request');
  return response;
});

/** Run a call to completion while the fake clock covers the request pacer's spacing. */
export async function advance<T>(call: Promise<T>): Promise<T> {
  const [result] = await Promise.all([call, vi.advanceTimersByTimeAsync(15_000)]);
  return result;
}

export function text(result: Result): string {
  const block = result.content.find((candidate) => candidate.type === 'text');
  if (block?.type !== 'text') throw new Error('Expected tool text');
  return block.text;
}
