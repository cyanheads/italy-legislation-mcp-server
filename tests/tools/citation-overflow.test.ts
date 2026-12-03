/** @fileoverview Citation continuation and request bounds on both MCP result surfaces. */
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { lookupCitationTool } from '@/mcp-server/tools/definitions/lookup-citation.tool.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const prefix = Array.from({ length: 25 }, (_, index) => `unrecognized ${index}`);
const suffix = ['  L. 1/2000  ', 'L. 2/2000', '  L. 1/2000  '] as const;

function success(result: Awaited<ReturnType<typeof runToolContract>>) {
  expect(result.isError).not.toBe(true);
  const block = result.content[0];
  if (block?.type !== 'text') throw new Error('Expected JSON text content.');
  expect(JSON.parse(block.text)).toEqual(result.structuredContent);
  return result.structuredContent;
}

it('returns the exact cap suffix without looking up any of its citations', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal('fetch', fetch);
  const result = success(
    await runToolContract(lookupCitationTool, { citations: [...prefix, ...suffix] }),
  );
  expect(result).toMatchObject({
    results: prefix.map((citation) => ({
      citation,
      status: 'not_found',
      reason: 'unrecognized_citation',
    })),
    unprocessed: suffix,
    notices: [expect.stringMatching(/deferred.*: 3\. Resubmit/)],
  });
  expect(fetch).not.toHaveBeenCalled();
});

it('places deadline-interrupted inputs before the cap suffix and preserves their exact text', async () => {
  const deadline = new AbortController();
  const timeout = AbortSignal.timeout;
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) =>
    ms === 50_000 ? deadline.signal : timeout(ms),
  );
  const started = Promise.withResolvers<void>();
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
    const signal = init?.signal;
    if (!signal) throw new Error('Expected the combined request signal.');
    return await new Promise<Response>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      started.resolve();
    });
  });
  vi.stubGlobal('fetch', fetch);
  const unfinished = ['  L. 4/2000  ', ...prefix.slice(2)];
  const call = runToolContract(lookupCitationTool, {
    citations: ['unrecognized first', ...unfinished, ...suffix],
  });
  await Promise.race([started.promise, call]);
  deadline.abort(new DOMException('Call deadline elapsed.', 'TimeoutError'));
  expect(success(await call)).toMatchObject({
    results: [{ citation: 'unrecognized first', status: 'not_found' }],
    unprocessed: [...unfinished, ...suffix],
    notices: [expect.stringMatching(/deferred.*: 3\. Resubmit/)],
  });
  expect(fetch).toHaveBeenCalledOnce();
});

it('accepts the advertised ceiling and returns the entire cap suffix', async () => {
  const advertised = z.toJSONSchema(lookupCitationTool.input, { io: 'input' });
  expect(advertised.properties?.citations).toMatchObject({ minItems: 1, maxItems: 100 });
  const citations = [...prefix, ...Array.from({ length: 75 }, () => suffix[0])];
  const result = success(await runToolContract(lookupCitationTool, { citations }));
  expect(result).toMatchObject({
    unprocessed: citations.slice(25),
    notices: [expect.stringMatching(/deferred.*: 75\. Resubmit/)],
  });
});

it('advertises and enforces the original ceiling when continuation is disabled', async () => {
  vi.stubEnv('ITALYLAW_CLAMP_LIMITS', 'false');
  vi.resetModules();
  const { lookupCitationTool: disabled } = await import(
    '@/mcp-server/tools/definitions/lookup-citation.tool.js'
  );
  const advertised = z.toJSONSchema(disabled.input, { io: 'input' });
  expect(advertised.properties?.citations).toMatchObject({ minItems: 1, maxItems: 25 });
  expect(success(await runToolContract(disabled, { citations: prefix }))).toMatchObject({
    unprocessed: [],
    notices: [],
  });
  const rejected = await runToolContract(disabled, { citations: [...prefix, ...suffix] });
  expect(rejected.isError).toBe(true);
  expect(rejected.structuredContent).toMatchObject({
    error: { code: -32602, data: { reason: 'invalid_arguments' } },
  });
  expect(rejected.content[0]).toMatchObject({ text: expect.stringContaining('<=25 items') });
});
