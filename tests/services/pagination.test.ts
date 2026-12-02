/** @fileoverview Normattiva pagination and feed completeness through the MCP response contract. */
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { z } from 'zod';
import { searchActsTool } from '@/mcp-server/tools/definitions/search-acts.tool.js';
import { trackChangesTool } from '@/mcp-server/tools/definitions/track-changes.tool.js';

const row = (number: number) => ({
  codiceRedazionale: `00G${String(number).padStart(5, '0')}`,
  dataGU: '2000-01-05',
  denominazioneAtto: 'LEGGE',
  descrizioneAtto: `LEGGE 1 gennaio 2000, n. ${number}`,
  dataEmanazione: '2000-01-01',
});
const range = { from: '2024-03-31', to: '2024-03-31' };
const change = {
  ...row(1),
  dataUltimaModifica: range.from,
  ultimiAttiModificanti: '24A10001 24G10001',
};
const feedPath = '/ricerca/aggiornati';
const advancedPath = '/ricerca/avanzata';
const simplePath = '/ricerca/semplice';
const exchanges: { path: string; response: Response; request?: object }[] = [];
const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
  const exchange = exchanges.shift();
  if (!exchange) throw new Error(`Unexpected upstream request ${String(url)}`);
  expect(new URL(String(url)).pathname.endsWith(exchange.path)).toBe(true);
  if (exchange.request) expect(JSON.parse(String(init?.body))).toMatchObject(exchange.request);
  return exchange.response;
});

beforeAll(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', fetch);
});
beforeEach(() => {
  fetch.mockClear();
});
afterEach(() => {
  exchanges.length = 0;
});
afterAll(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function page(path: string, rows: object[], total: number, pageNumber?: number, request?: object) {
  exchanges.push({
    path,
    response: Response.json({
      listaAtti: rows,
      numeroAttiTrovati: total,
      numeroElementiPerPagina: 0,
      paginaCorrente: pageNumber,
    }),
    ...(request && { request }),
  });
}

type Result = Awaited<ReturnType<typeof runToolContract>>;
async function run(call: Promise<Result>) {
  const [result] = await Promise.all([call, vi.advanceTimersByTimeAsync(10_000)]);
  return result;
}

function payloadText(result: Result) {
  const block = result.content[0];
  if (block?.type !== 'text') throw new Error('Expected text content');
  return block.text;
}

function success(result: Result, expected: object) {
  expect(result.isError, payloadText(result)).not.toBe(true);
  expect(result.structuredContent).toMatchObject(expected);
  expect(JSON.parse(payloadText(result))).toEqual(result.structuredContent);
  expect(exchanges).toHaveLength(0);
}

function failure(result: Result, code: number, reason: string, recovery: string) {
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toMatchObject({
    error: { code, data: { reason, recovery: { hint: expect.stringContaining(recovery) } } },
  });
  expect(payloadText(result)).toContain(recovery);
  expect(exchanges).toHaveLength(0);
}

function invalidSearchPage(result: Result) {
  failure(
    result,
    JsonRpcErrorCode.SerializationError,
    'unexpected_upstream_response',
    'Retry the search',
  );
}

it('keeps acts and facet counts when Normattiva omits category descriptions', async () => {
  exchanges.push({
    path: simplePath,
    request: { testoRicerca: 'legge', paginazione: { numeroElementiPerPagina: 25 } },
    response: Response.json({
      listaAtti: Array.from({ length: 25 }, (_, index) => row(index + 1)),
      numeroAttiTrovati: 900,
      paginaCorrente: 1,
      numeroElementiPerPagina: 0,
      facetMap: {
        codice_tipo_provvedimento: [
          { codice: 'PCM_DPC', descrizione: null, valore: 313 },
          { codice: 'UNKNOWN_TYPE', valore: 0 },
          { codice: 'PLE', descrizione: 'Legge', valore: 587 },
        ],
        anno_provvedimento: [{ codice: '2024', descrizione: null }],
        descrizione_emettitore: [{ codice: 'PCM', descrizione: null, valore: 8 }],
      },
    }),
  });
  const result = await run(
    runToolContract(searchActsTool, {
      query: 'legge',
      limit: 25,
      facets: ['type', 'year', 'issuer'],
    }),
  );
  success(result, {
    total: 900,
    next_offset: 25,
  });
  const output = searchActsTool.output.parse(result.structuredContent);
  expect(output.acts).toHaveLength(25);
  expect(output.facets).toEqual({
    type: [
      { code: 'PCM_DPC', label: 'DECRETO DEL PRESIDENTE DEL CONSIGLIO DEI MINISTRI', count: 313 },
      { code: 'UNKNOWN_TYPE', count: 0 },
      { code: 'PLE', label: 'Legge', count: 587 },
    ],
    year: [{ code: '2024' }],
    issuer: [{ code: 'PCM', count: 8 }],
  });
});

it('rejects a short aligned page instead of skipping into the next page', async () => {
  page(simplePath, [row(1)], 4, 1);
  invalidSearchPage(await run(runToolContract(searchActsTool, { query: 'legge', limit: 2 })));
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('rejects an in-range page when upstream echoes the wrong page number', async () => {
  page(simplePath, [row(1), row(2)], 4, 1);
  invalidSearchPage(
    await run(runToolContract(searchActsTool, { query: 'legge', limit: 2, offset: 2 })),
  );
});

it.each([
  ['total changed', 5, [row(3), row(4)]],
  ['identity repeated across pages', 4, [row(1), row(4)]],
] as const)('rejects a straddling page when %s', async (_label, total, second) => {
  page(simplePath, [row(1), row(2)], 4, 1);
  page(simplePath, [...second], total, 2);
  invalidSearchPage(
    await run(runToolContract(searchActsTool, { query: 'legge', limit: 2, offset: 1 })),
  );
});

it('returns a final partial page and an empty out-of-range page', async () => {
  page(simplePath, [row(3)], 3, 2);
  success(await run(runToolContract(searchActsTool, { query: 'legge', limit: 2, offset: 2 })), {
    acts: [{ codice_redazionale: '00G00003' }],
    total: 3,
    offset: 2,
  });
  page(simplePath, [], 3);
  const beyond = await run(
    runToolContract(searchActsTool, { query: 'legge', limit: 2, offset: 7 }),
  );
  success(beyond, { acts: [], total: 3, offset: 7 });
  expect(beyond.structuredContent).not.toHaveProperty('next_offset');
});

it('sends vigenza and the repeal class independently for metadata-only search', async () => {
  page(advancedPath, [row(1)], 1, 1, {
    denominazioneAtto: 'LEGGE',
    annoProvvedimento: 2000,
    classeProvvedimento: '3',
    vigenza: '2026-12-02',
  });
  const result = await run(
    runToolContract(searchActsTool, {
      type: 'PLE',
      year: 2000,
      status: 'repealed',
      in_force_on: '2026-12-02',
    }),
  );
  success(result, {
    acts: [{ codice_redazionale: '00G00001' }],
    filters: { status: 'repealed', in_force_on: '2026-12-02' },
    total: 1,
  });
  expect(fetch).toHaveBeenCalledOnce();
});

it.each([
  ['type', { type: 'L.' }, { codice_tipo_provvedimento: 'PLE' }],
  ['year', { year: 2000 }, { anno_provvedimento: '2000' }],
  [
    'type and year',
    { type: 'L.', year: 2000 },
    { codice_tipo_provvedimento: 'PLE', anno_provvedimento: '2000' },
  ],
] as const)(
  'keeps a quoted query on simple search with %s on both pages',
  async (_name, filters, filtriMap) => {
    const query = '"danno ingiusto"';
    page(simplePath, [row(1), row(2)], 4, 1, {
      testoRicerca: query,
      filtriMap,
      paginazione: { paginaCorrente: 1, numeroElementiPerPagina: 2 },
    });
    page(simplePath, [row(3), row(4)], 4, 2, {
      testoRicerca: query,
      filtriMap,
      paginazione: { paginaCorrente: 2, numeroElementiPerPagina: 2 },
    });
    const result = await run(
      runToolContract(searchActsTool, { query, ...filters, offset: 1, limit: 2 }),
    );
    success(result, {
      acts: [{ codice_redazionale: '00G00002' }, { codice_redazionale: '00G00003' }],
      next_offset: 3,
      filters: { query, ...filters },
      notices: [],
    });
  },
);

it('reports individual-word matching for advanced full-text and title searches', async () => {
  page(advancedPath, [row(1)], 1, 1, {
    testoRicerca: '"danno ingiusto"',
    titoloRicerca: '2019/1937',
    dataInizioPubProvvedimento: '2000-01-01',
  });
  const result = await run(
    runToolContract(searchActsTool, {
      query: '"danno ingiusto"',
      title_words: '2019/1937',
      published_from: '2000-01-01',
    }),
  );
  success(result, {
    notices: [expect.stringMatching(/match individual words.*quotes/i)],
  });
});

it('explains the commencement cutoff and points to dated provision lookup', async () => {
  expect(searchActsTool.input.shape.in_force_on.description).toMatch(
    /entered into force.*repealed/i,
  );
  expect(searchActsTool.input.shape.status.description).toMatch(/independently/i);
  page(advancedPath, [row(1)], 1, 1, { vigenza: '2026-12-02', classeProvvedimento: '3' });
  const result = await run(
    runToolContract(searchActsTool, { in_force_on: '2026-12-02', status: 'repealed' }),
  );
  success(result, {
    notices: [expect.stringMatching(/repealed.*italylaw_get_provision/i)],
  });
});

it.each<{ label: string; facets: z.input<typeof searchActsTool.input>['facets'] }>([
  { label: 'omitted selector', facets: undefined },
  { label: 'empty selector', facets: [] },
  { label: 'subset with a duplicate', facets: ['type', 'issuer', 'type'] },
])('returns only explicitly selected facets with $label', async ({ facets }) => {
  exchanges.push({
    path: simplePath,
    request: { testoRicerca: 'legge' },
    response: Response.json({
      listaAtti: [row(1)],
      numeroAttiTrovati: 1,
      facetMap: {
        codice_tipo_provvedimento: [{ codice: 'PLE', valore: 1 }],
        anno_provvedimento: [{ codice: '2000', valore: 1 }],
      },
    }),
  });
  const result = await run(
    runToolContract(searchActsTool, { query: 'legge', ...(facets && { facets }) }),
  );
  success(result, { filters: { query: 'legge' }, total: 1, notices: [] });
  const output = searchActsTool.output.parse(result.structuredContent);
  expect(output.filters).toEqual({ query: 'legge' });
  if (facets?.length) {
    expect(output.facets).toEqual({
      type: [{ code: 'PLE', label: 'LEGGE', count: 1 }],
      issuer: [],
    });
  } else {
    expect(result.structuredContent).not.toHaveProperty('facets');
  }
});

it('rejects an unknown facet before making an upstream request', async () => {
  const result = await runToolContract<Parameters<typeof runToolContract>[0]>(searchActsTool, {
    query: 'legge',
    facets: ['publisher'],
  });
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toMatchObject({
    error: { code: JsonRpcErrorCode.InvalidParams },
  });
  expect(payloadText(result)).toContain('facets');
  expect(fetch).not.toHaveBeenCalled();
});

it('rejects a feed page that returns fewer rows than reported', async () => {
  page(feedPath, [{ ...change, ultimiAttiModificanti: '' }], 2);
  failure(
    await run(runToolContract(trackChangesTool, range)),
    JsonRpcErrorCode.SerializationError,
    'unexpected_upstream_response',
    'Retry the change window',
  );
});

it('rejects a capped single-day feed and an invalid date window', async () => {
  page(feedPath, [], 7_000);
  failure(
    await run(runToolContract(trackChangesTool, range)),
    JsonRpcErrorCode.ValidationError,
    'change_window_overflow',
    'italylaw_list_versions',
  );
  failure(
    await run(runToolContract(trackChangesTool, { from: range.from })),
    JsonRpcErrorCode.ValidationError,
    'invalid_selection',
    'Check the dates',
  );
});

it('finds the exact modifier on a later title-search page and never searches notice codes', async () => {
  page(feedPath, [change], 1);
  page(
    advancedPath,
    Array.from({ length: 500 }, (_, index) => row(index + 1)),
    501,
    1,
    {
      titoloRicerca: '24G10001',
      paginazione: { paginaCorrente: 1, numeroElementiPerPagina: 500 },
    },
  );
  page(advancedPath, [{ ...row(501), codiceRedazionale: '24G10001' }], 501, 2, {
    titoloRicerca: '24G10001',
    paginazione: { paginaCorrente: 2, numeroElementiPerPagina: 500 },
  });
  success(await run(runToolContract(trackChangesTool, range)), {
    total: 1,
    changes: [
      {
        modifiers: [
          { codice_redazionale: '24A10001', resolution: 'notice_code' },
          {
            codice_redazionale: '24G10001',
            resolution: 'resolved',
            act: { codice_redazionale: '24G10001' },
          },
        ],
      },
    ],
  });
});
