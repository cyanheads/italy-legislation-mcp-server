/**
 * @fileoverview Current-export identity and completed continuation integrity over MCP.
 * @module tests/tools/export-integrity.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { getActTool } from '@/mcp-server/tools/definitions/get-act.tool.js';
import { listVersionsTool } from '@/mcp-server/tools/definitions/list-versions.tool.js';
import {
  cacheCurrentExport,
  getValidatedExport,
} from '@/services/normattiva/current-export-cache.js';
import { reclaimableExportJob } from '@/services/normattiva/export-admission.js';
import { readExportArchive } from '@/services/normattiva/export-archive.js';
import { getCachedCurrentAct, observeChange } from '@/services/normattiva/export-service.js';
import { exportZip } from './export-fixture.js';

const act = { codice_redazionale: '000G0001', data_gu: '2000-01-05' };
const today = '2024-07-13';
const providerToken = '00000000-0000-4000-8000-000000000099';
const prefix = '/t/normattiva.api/bff-opendata/v1/api/v1';
const download = `${prefix}/collections/download/collection-asincrona/${providerToken}`;
const responses: Response[] = [];
const fetch = vi.fn<typeof globalThis.fetch>(async () => {
  const response = responses.shift();
  if (!response) throw new Error('Unexpected upstream request');
  return response;
});

beforeAll(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2024-07-12T22:30:00Z'));
  vi.stubGlobal('fetch', fetch);
});

beforeEach(() => {
  fetch.mockClear();
  observeChange(act, today);
});

afterEach(() => {
  expect(responses.splice(0)).toEqual([]);
});

afterAll(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

type Result = Awaited<ReturnType<typeof runToolContract>>;

async function advance<T>(call: Promise<T>): Promise<T> {
  const [result] = await Promise.all([call, vi.advanceTimersByTimeAsync(15_000)]);
  return result;
}

function text(result: Result): string {
  const block = result.content.find((candidate) => candidate.type === 'text');
  if (block?.type !== 'text') throw new Error('Expected tool text');
  return block.text;
}

function ready(result: Result) {
  expect(result.isError).not.toBe(true);
  expect(JSON.parse(text(result))).toEqual(result.structuredContent);
  expect(result.structuredContent).toMatchObject({ status: 'ready', act });
}

function error(result: Result, code: number, reason: string, recovery: string) {
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toMatchObject({
    error: { code, data: { reason, recovery: { hint: expect.stringContaining(recovery) } } },
  });
  expect(text(result)).toContain(recovery);
}

function pendingToken(result: Result): string {
  expect(result.isError).not.toBe(true);
  const payload = result.structuredContent;
  expect(JSON.parse(text(result))).toEqual(payload);
  expect(payload).toMatchObject({ status: 'pending' });
  const token =
    payload && typeof payload === 'object' && 'job_token' in payload
      ? payload.job_token
      : undefined;
  if (typeof token !== 'string') throw new Error('Expected pending export token');
  return token;
}

function queueStart() {
  responses.push(
    Response.json({
      numeroAttiTrovati: 1,
      listaAtti: [
        {
          codiceRedazionale: act.codice_redazionale,
          dataGU: act.data_gu,
          denominazioneAtto: 'LEGGE',
          descrizioneAtto: 'LEGGE 1 gennaio 2000, n. 1',
          dataEmanazione: '2000-01-01',
        },
      ],
    }),
    new Response(providerToken, { status: 202 }),
    Response.json({ stato: 6 }, { status: 202, headers: { 'Retry-After': '0' } }),
  );
}

function queueDownload(zip: Uint8Array<ArrayBuffer>) {
  responses.push(
    new Response(null, {
      status: 303,
      headers: { 'x-ipzs-location': download },
    }),
    new Response(zip),
  );
}

it('rejects an explicitly original expression under a V filename', async () => {
  queueStart();
  queueDownload(
    exportZip(undefined, (xml) =>
      xml.replace(
        '</FRBRExpression>',
        '<FRBRalias name="eli" value="/eli/id/2000/01/05/000G0001/ORIGINAL"/></FRBRExpression>',
      ),
    ),
  );
  const result = await advance(runToolContract(getActTool, { act }));
  error(
    result,
    JsonRpcErrorCode.SerializationError,
    'export_identity_mismatch',
    'Resolve the exact publication',
  );
});

it('accepts an unamended V expression dated to the original publication', async () => {
  queueStart();
  queueDownload(
    exportZip(undefined, (xml) =>
      xml
        .replace('/CONSOLIDATED/20240101', '/CONSOLIDATED/20000105')
        .replace('date="2024-01-01"', 'date="2000-01-05"')
        .replace(/<eventRef eId="later"[^>]+\/>/, ''),
    ),
  );
  const context = { tenantId: 'eviction-reader' };
  const pending = await advance(runToolContract(getActTool, { act, wait_seconds: 0 }, { context }));
  expect(JSON.parse(text(pending))).toEqual(pending.structuredContent);
  const payload = pending.structuredContent;
  const token =
    typeof payload === 'object' && payload !== null && 'job_token' in payload
      ? payload.job_token
      : undefined;
  if (typeof token !== 'string') throw new Error('Expected pending export token');
  const finished = await advance(
    runToolContract(listVersionsTool, { job_token: token }, { context }),
  );
  ready(finished);
  expect(finished.structuredContent).toMatchObject({
    expression_date: '2000-01-05',
    total: 1,
    versions: [{ number: 0 }],
  });
  ready(await runToolContract(getActTool, { job_token: token }, { context }));
  const archive = await advance(
    readExportArchive(exportZip(), act, today, new AbortController().signal),
  );
  for (let index = 0; index < 48; index++) {
    cacheCurrentExport({ ...act, codice_redazionale: `EX${index}` }, archive, Date.now());
  }
  expect(getCachedCurrentAct(act, today)).toBeUndefined();
  const before = fetch.mock.calls.length;
  const evicted = await advance(
    runToolContract(getActTool, { job_token: token, wait_seconds: 0 }, { context }),
  );
  error(evicted, JsonRpcErrorCode.NotFound, 'expired_export_job', 'Restart italylaw_get_act');
  expect(fetch).toHaveBeenCalledTimes(before);

  queueStart();
  const restart = await advance(runToolContract(getActTool, { act, wait_seconds: 0 }, { context }));
  expect(JSON.parse(text(restart))).toEqual(restart.structuredContent);
  expect(restart.structuredContent).toMatchObject({
    status: 'pending',
    job_token: expect.any(String),
  });
  expect(restart.structuredContent).not.toMatchObject({ job_token: token });
});

it('reclaims a pending idle record under capacity pressure and leaves active operations alone', () => {
  const active = { active: true, validating: 0, state: { phase: 'ready' } };
  const validating = { active: false, validating: 1, state: { phase: 'ready' } };
  const oldestIdle = { active: false, validating: 0, state: { phase: 'poll' } };
  const newestIdle = { active: false, validating: 0, state: { phase: 'download' } };
  expect(reclaimableExportJob([active, validating, oldestIdle, newestIdle])).toBe(oldestIdle);
  expect(reclaimableExportJob([active, validating])).toBeUndefined();
});

it('keeps anonymous continuations bearer-only and coalesces authenticated calls by tenant', async () => {
  const start = { act, wait_seconds: 0 };
  const anonymous = { tenantId: 'default' };
  queueStart();
  const first = pendingToken(
    await advance(runToolContract(getActTool, start, { context: anonymous })),
  );
  queueStart();
  const second = pendingToken(
    await advance(runToolContract(listVersionsTool, start, { context: anonymous })),
  );
  expect(second).not.toBe(first);
  expect(
    pendingToken(
      await runToolContract(
        listVersionsTool,
        { job_token: first, wait_seconds: 0 },
        { context: anonymous },
      ),
    ),
  ).toBe(first);

  const auth = { clientId: 'app', sub: 'reader', scopes: [], tenantId: 'tenant-a' };
  const tenant = { tenantId: 'tenant-a', auth };
  queueStart();
  const original = pendingToken(
    await advance(runToolContract(getActTool, start, { context: tenant })),
  );
  queueStart();
  responses.splice(-2);
  expect(
    pendingToken(await advance(runToolContract(listVersionsTool, start, { context: tenant }))),
  ).toBe(original);
  const wrong = await runToolContract(
    getActTool,
    { job_token: original, wait_seconds: 0 },
    {
      context: { tenantId: 'tenant-a', auth: { ...auth, tenantId: 'tenant-b' } },
    },
  );
  error(wrong, JsonRpcErrorCode.NotFound, 'expired_export_job', 'Restart italylaw_get_act');
});

it('lets a live cache waiter revalidate after the request owning the first check is canceled', async () => {
  const archive = await advance(
    readExportArchive(exportZip(), act, today, new AbortController().signal),
  );
  cacheCurrentExport(act, archive, Date.now() - 600_001);
  const started = Promise.withResolvers<void>();
  fetch.mockImplementationOnce(async (_url, init) => {
    const signal = init?.signal;
    if (!signal) throw new Error('Expected upstream cancellation signal');
    started.resolve();
    return new Promise<Response>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  });
  const leader = new AbortController();
  const first = getValidatedExport(act, today, leader.signal);
  const rejected = expect(first).rejects.toMatchObject({ name: 'AbortError' });
  await advance(started.promise);
  const waiting = getValidatedExport(act, today, new AbortController().signal);
  responses.push(Response.json({ listaAtti: [], numeroAttiTrovati: 0 }));
  leader.abort();
  await rejected;
  expect(await advance(waiting)).toMatchObject({
    document: { identity: act },
    extracted_on: today,
  });
});
