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
  observeChange,
  readFreshExport,
} from '@/services/normattiva/current-export-cache.js';
import { reclaimableExportJob } from '@/services/normattiva/export-admission.js';
import { readExportArchive } from '@/services/normattiva/export-archive.js';
import { readFixture } from '../helpers/fixtures.js';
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

it.each([
  ['042U0262', '1942-04-04', '1944-11-10', '2026-11-19', '2026-11-18'],
  ['030U1398', '1930-10-26', '1931-07-01', '2026-10-31', '2026-10-22'],
])(
  'reads the work-only consolidation date in the export for %s',
  async (code, gu, original, consolidation, latestEvent) => {
    const zip = (extraction: string) =>
      exportZip(`${gu}_${code}_VIGENZA_${extraction}_V0.xml`, (xml) =>
        xml
          .replace(
            '/2000/01/05/000G0001/CONSOLIDATED/20240101',
            `/${gu.replaceAll('-', '/')}/${code}/CONSOLIDATED/${consolidation.replaceAll('-', '')}`,
          )
          .replace(
            '<FRBRExpression><FRBRdate date="2024-01-01"/>',
            `<FRBRExpression><FRBRdate date="${original}"/>`,
          )
          .replace('<publication date="2000-01-05"', `<publication date="${gu}"`)
          .replace('eId="later" date="2024-01-01"', `eId="later" date="${latestEvent}"`),
      );
    const coordinates = { codice_redazionale: code, data_gu: gu };
    const signal = new AbortController().signal;
    const extraction = '2026-12-03';
    await expect(
      advance(readExportArchive(zip(extraction), coordinates, extraction, signal)),
    ).resolves.toMatchObject({
      extracted_on: extraction,
      document: {
        identity: coordinates,
        expression_date: consolidation,
        versions: [{ event_id: 'first' }, { event_id: 'later', valid_from: latestEvent }],
      },
    });
    await expect(
      advance(readExportArchive(zip(latestEvent), coordinates, extraction, signal)),
    ).rejects.toMatchObject({
      data: { reason: 'unsafe_export' },
    });
  },
);

it('keeps consolidation and lifecycle dates distinct on both export tools', async () => {
  queueStart();
  queueDownload(
    exportZip(undefined, (xml) =>
      xml
        .replace(
          '<FRBRExpression><FRBRdate date="2024-01-01"/>',
          '<FRBRExpression><FRBRdate date="2000-01-05"/>',
        )
        .replace('eId="later" date="2024-01-01"', 'eId="later" date="2023-12-31"'),
    ),
  );
  const token = pendingToken(await advance(runToolContract(getActTool, { act, wait_seconds: 0 })));
  const versions = await advance(runToolContract(listVersionsTool, { job_token: token, limit: 1 }));
  ready(versions);
  expect(versions.structuredContent).toMatchObject({
    expression_date: '2024-01-01',
    versions: [{ valid_from: '2023-12-31' }],
  });
  const outline = await runToolContract(getActTool, { job_token: token });
  ready(outline);
  expect(outline.structuredContent).toMatchObject({ expression_date: '2024-01-01' });
});

it('retains unsafe-export recovery when the work ELI date follows extraction', async () => {
  queueStart();
  queueDownload(
    exportZip(undefined, (xml) => xml.replace('/CONSOLIDATED/20240101', '/CONSOLIDATED/20240714')),
  );
  const result = await advance(runToolContract(getActTool, { act }));
  error(
    result,
    JsonRpcErrorCode.SerializationError,
    'unsafe_export',
    'Read the required articles with italylaw_get_provision',
  );
});

it('expands a cut outline path on a resumed export and preserves complete text', async () => {
  queueStart();
  queueDownload(exportZip());
  const token = pendingToken(await advance(runToolContract(getActTool, { act, wait_seconds: 0 })));
  const shallow = await advance(runToolContract(getActTool, { job_token: token, depth: 1 }));
  ready(shallow);
  expect(shallow.structuredContent).toMatchObject({
    outline: [
      {
        kind: 'title',
        path: 'Titolo I',
        first_article: 'Art. 1',
        last_article: 'Art. 1',
        children_omitted: 1,
      },
      { kind: 'annex', path: 'Allegato 1', children_omitted: 1 },
    ],
  });
  const rootOutline = getActTool.output.parse(shallow.structuredContent).outline;
  expect(rootOutline?.[0]).not.toHaveProperty('children');
  const part = rootOutline?.[0]?.path;
  expect(part).toBe('Titolo I');

  const expanded = await runToolContract(getActTool, {
    job_token: token,
    part,
    outline: true,
    depth: 2,
  });
  ready(expanded);
  expect(expanded.structuredContent).toMatchObject({
    outline: [
      {
        path: 'Titolo I',
        children: [
          {
            path: 'Titolo I / Capo I',
            first_article: 'Art. 1',
            last_article: 'Art. 1',
            children_omitted: 1,
          },
        ],
      },
    ],
  });
  const chapter = getActTool.output.parse(expanded.structuredContent).outline?.[0]?.children?.[0];
  expect(chapter).not.toHaveProperty('children');
  const leaf = await runToolContract(getActTool, {
    job_token: token,
    part: chapter?.path,
    outline: true,
    depth: 2,
  });
  ready(leaf);
  expect(getActTool.output.parse(leaf.structuredContent).outline?.[0]?.children).toEqual([
    { kind: 'article', label: 'Art. 1', heading: 'Regole', path: 'Titolo I / Capo I / Art. 1' },
  ]);

  const completeText = await runToolContract(getActTool, {
    job_token: token,
    part: chapter?.path,
    depth: 1,
  });
  ready(completeText);
  expect(getActTool.output.parse(completeText.structuredContent).part).toEqual({
    path: 'Titolo I / Capo I',
    label: 'Capo I',
    text_markdown:
      'Capo I\n\nArt. 1 Regole\n\n01. Testo ((**nuovo**)) con [fonte](<https://www.normattiva.it/fonte>).',
  });
});

it.each([0, -1, 1.5])('rejects invalid outline depth %s at the tool boundary', async (depth) => {
  const result = await runToolContract(getActTool, { act, depth });
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toMatchObject({
    error: { data: { reason: 'invalid_arguments' } },
  });
  expect(text(result)).toContain('depth');
  expect(fetch).not.toHaveBeenCalled();
});

it.each([
  ['italylaw_get_act', getActTool],
  ['italylaw_list_versions', listVersionsTool],
])(
  'rejects an explicitly original expression under a V filename on %s',
  async (_name, targetTool) => {
    queueStart();
    queueDownload(
      exportZip(undefined, (xml) =>
        xml.replace(
          '</FRBRExpression>',
          '<FRBRalias name="eli" value="/eli/id/2000/01/05/000G0001/ORIGINAL"/></FRBRExpression>',
        ),
      ),
    );
    const result = await advance(runToolContract(targetTool, { act }));
    error(
      result,
      JsonRpcErrorCode.SerializationError,
      'export_identity_mismatch',
      'Resolve the exact publication',
    );
    expect(text(result)).toContain('italylaw_get_provision');
    expect(text(result)).toContain('official Normattiva act link');
  },
);

it('accepts work-only /ORIGINAL ELI aliases in captured live V exports for unamended acts', async () => {
  const xml26G00244 = readFixture('normattiva-26G00244.xml');
  const xml26G00231 = readFixture('normattiva-26G00231.xml');
  const act244 = { codice_redazionale: '26G00244', data_gu: '2026-11-30' };
  const act231 = { codice_redazionale: '26G00231', data_gu: '2026-11-21' };
  const signal = new AbortController().signal;

  const archive244 = await advance(
    readExportArchive(
      exportZip(
        'DECRETO-LEGGE_20261130_220/2026-11-30_26G00244_VIGENZA_2026-12-06_V0.xml',
        () => xml26G00244,
      ),
      act244,
      '2026-12-06',
      signal,
    ),
  );
  expect(archive244.document.identity).toMatchObject({
    ...act244,
    eli: 'https://www.normattiva.it/eli/id/2026/11/30/26G00244/ORIGINAL',
  });
  expect(archive244.document.expression_mode).toBeUndefined();
  expect(archive244.document.expression_date).toBe('2026-12-01');

  const archive231 = await advance(
    readExportArchive(
      exportZip(
        'DECRETO_LEGISLATIVO_20261106_211/2026-11-21_26G00231_VIGENZA_2026-12-06_V0.xml',
        () => xml26G00231,
      ),
      act231,
      '2026-12-06',
      signal,
    ),
  );
  expect(archive231.document.identity).toMatchObject({
    ...act231,
    eli: 'https://www.normattiva.it/eli/id/2026/11/21/26G00231/ORIGINAL',
  });
  expect(archive231.document.expression_mode).toBeUndefined();
  expect(archive231.document.expression_date).toBe('2026-12-06');
  expect(archive231.document.versions).toHaveLength(1);
  expect(archive231.document.versions[0]?.sources[0]?.urn).toBe(
    'urn:nir:stato:decreto.legislativo:2026-11-06;211',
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
  expect(readFreshExport(act, today)).toBeUndefined();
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
