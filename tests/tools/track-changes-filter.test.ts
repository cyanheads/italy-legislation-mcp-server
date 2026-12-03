/** @fileoverview Change-feed filter contracts with a paced Normattiva transport. */
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { trackChangesTool } from '@/mcp-server/tools/definitions/track-changes.tool.js';

const feed = '/ricerca/aggiornati';
const search = '/ricerca/avanzata';
const window = { from: '2024-03-30', to: '2024-03-31' };
const splitWindow = { ...window, from: '2024-03-29' };
const modified_by = 'L. 44/2024';
const modifierRow = () => row('24G94044', '2024-03-31', '', 44);
const exchanges: [path: string, response: Response][] = [];
const fetch = vi.fn<typeof globalThis.fetch>(async (url) => {
  const exchange = exchanges.shift();
  if (!exchange) throw new Error(`Unexpected Normattiva request ${String(url)}`);
  expect(new URL(String(url)).pathname.endsWith(exchange[0])).toBe(true);
  return exchange[1];
});

beforeAll(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_800_000_000_000);
  vi.stubGlobal('fetch', fetch);
});

beforeEach(() => {
  fetch.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
  expect(exchanges.splice(0)).toEqual([]);
});

afterAll(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function row(code: string, changed: string, modifiers: string, number = 1) {
  return {
    codiceRedazionale: code,
    dataGU: '2024-01-04',
    denominazioneAtto: 'LEGGE',
    descrizioneAtto: `LEGGE 4 gennaio 2024, n. ${number}`,
    dataEmanazione: '2024-01-04',
    titoloAtto: 'Titolo',
    dataUltimaModifica: changed,
    ultimiAttiModificanti: modifiers,
  };
}

function page(rows: unknown[], total = rows.length) {
  return Response.json({
    listaAtti: rows,
    numeroAttiTrovati: total,
    numeroElementiPerPagina: 0,
  });
}

type Result = Awaited<ReturnType<typeof runToolContract>>;

function text(result: Result) {
  const block = result.content.find((candidate) => candidate.type === 'text');
  if (block?.type !== 'text') throw new Error('Expected tool text.');
  return block.text;
}

async function call(input: Record<string, unknown>) {
  const [result] = await Promise.all([
    runToolContract(trackChangesTool, input),
    vi.advanceTimersByTimeAsync(20_000),
  ]);
  return result;
}

function success(result: Result) {
  expect(result.isError, text(result)).not.toBe(true);
  expect(JSON.parse(text(result))).toEqual(result.structuredContent);
  return result.structuredContent;
}

function failure(result: Result, code: number, reason: string, recovery: string) {
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toMatchObject({
    error: { code, data: { reason, recovery: { hint: expect.stringContaining(recovery) } } },
  });
  expect(text(result)).toContain(reason);
  expect(text(result)).toContain(recovery);
}

function splitFeed() {
  exchanges.push(
    [search, page([modifierRow()])],
    [feed, page([], 7000)],
    [feed, page([], 7000)],
    [feed, page([])],
    [feed, page([row('24G90003', '2024-03-30', '24G94044 24G94039')])],
    [
      feed,
      page([
        row('24G90001', '2024-03-31', '24G940440 24G94041'),
        row('24G90002', '2024-03-31', '24A90000\t24G94038'),
        row('24G90002', '2024-03-31', '24g94044 24G94038'),
      ]),
    ],
  );
}

it('keeps original ordering, paging, and modifier enrichment without a filter', async () => {
  exchanges.push([
    feed,
    page([row('24G90001', '2024-03-30', '24G90000'), row('24G90002', '2024-03-31', '24A90000')]),
  ]);
  const result = success(await call({ ...window, limit: 1 }));
  expect(result).not.toHaveProperty('modified_by');
  expect(result).toMatchObject({
    ...window,
    changes: [
      {
        act: { codice_redazionale: '24G90002' },
        last_modified: '2024-03-31',
        modifiers: [{ codice_redazionale: '24A90000', resolution: 'notice_code' }],
      },
    ],
    total: 2,
    limit: 1,
    offset: 0,
    next_offset: 1,
    notices: [],
  });
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('merges split feed rows and enriches only the selected match', async () => {
  splitFeed();
  exchanges.push([search, page([row('24G94038', '2024-03-31', '', 38)])]);
  expect(success(await call({ ...splitWindow, modified_by, limit: 1 }))).toMatchObject({
    ...splitWindow,
    modified_by: { codice_redazionale: '24G94044', data_gu: '2024-01-04' },
    changes: [
      {
        act: { codice_redazionale: '24G90002' },
        last_modified: '2024-03-31',
        modifiers: [
          { codice_redazionale: '24A90000', resolution: 'notice_code' },
          { codice_redazionale: '24G94038', resolution: 'resolved' },
          { codice_redazionale: '24g94044', resolution: 'resolved', act: { number: '44' } },
        ],
      },
    ],
    total: 2,
    limit: 1,
    offset: 0,
    next_offset: 1,
  });
  const searches = fetch.mock.calls.filter(([url]) => String(url).endsWith(search));
  expect(searches.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
    expect.objectContaining({ numeroProvvedimento: 44 }),
    expect.objectContaining({ titoloRicerca: '24G94038' }),
  ]);

  splitFeed();
  exchanges.push([search, page([])]);
  const second = success(await call({ ...splitWindow, modified_by, limit: 1, offset: 1 }));
  expect(second).toMatchObject({
    total: 2,
    offset: 1,
    changes: [
      {
        act: { codice_redazionale: '24G90003' },
        modifiers: [
          { codice_redazionale: '24G94044', resolution: 'resolved' },
          { codice_redazionale: '24G94039', resolution: 'unresolved' },
        ],
      },
    ],
  });
  expect(second).not.toHaveProperty('next_offset');
});

it('distinguishes a verified zero-match window from an out-of-range page', async () => {
  exchanges.push(
    [search, page([modifierRow()])],
    [feed, page([row('24G90001', '2024-03-31', '24G940440')])],
  );
  expect(success(await call({ ...window, modified_by }))).toMatchObject({
    changes: [],
    total: 0,
    notices: [expect.stringContaining('24G94044')],
  });
  expect(fetch).toHaveBeenCalledTimes(2);
  splitFeed();
  const result = success(await call({ ...splitWindow, modified_by, offset: 2 }));
  expect(result).toMatchObject({ changes: [], total: 2, offset: 2, notices: [] });
  expect(result).not.toHaveProperty('next_offset');
  expect(fetch).toHaveBeenCalledTimes(8);
});

it('refuses ambiguous and unresolved selectors before starting the change feed', async () => {
  exchanges.push([search, page([modifierRow(), row('24G94045', '2024-03-31', '', 44)])]);
  const ambiguous = await call({ ...window, modified_by });
  failure(ambiguous, JsonRpcErrorCode.ValidationError, 'ambiguous_modifier', 'codice_redazionale');
  expect(text(ambiguous)).toContain('24G94044');
  expect(text(ambiguous)).toContain('24G94045');
  failure(
    await call({ ...window, modified_by: 'not an act' }),
    JsonRpcErrorCode.NotFound,
    'modifier_not_found',
    'italylaw_lookup_citation',
  );
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('rejects invalid modifier input and preserves single-day overflow', async () => {
  failure(
    await call({ ...window, modified_by: '' }),
    JsonRpcErrorCode.InvalidParams,
    'invalid_arguments',
    'modified_by',
  );
  exchanges.push([search, page([modifierRow()])], [feed, page([], 7000)]);
  failure(
    await call({ from: window.from, to: window.from, modified_by }),
    JsonRpcErrorCode.ValidationError,
    'change_window_overflow',
    'italylaw_list_versions',
  );
});

it('propagates caller cancellation during modifier resolution', async () => {
  const controller = new AbortController();
  const reason = new DOMException('Caller stopped the request.', 'AbortError');
  fetch.mockImplementationOnce(async () => {
    controller.abort(reason);
    return page([modifierRow()]);
  });
  const result = trackChangesTool.handler(
    { ...window, limit: 1, offset: 0, modified_by },
    createMockContext({ signal: controller.signal, errors: trackChangesTool.errors }),
  );
  await Promise.all([expect(result).rejects.toBe(reason), vi.advanceTimersByTimeAsync(20_000)]);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it.each([
  ['resolution', 'modifier_resolution_too_expensive', 'GU coordinates'],
  ['feed read', 'change_window_too_expensive', 'smaller windows'],
])('propagates one shared deadline during the %s', async (phase, reason, recovery) => {
  const deadline = new AbortController();
  const timeout = AbortSignal.timeout;
  const timeoutSpy = vi
    .spyOn(AbortSignal, 'timeout')
    .mockImplementation((ms) => (ms === 50_000 ? deadline.signal : timeout(ms)));
  if (phase === 'feed read') {
    fetch.mockImplementationOnce(async () => page([modifierRow()]));
  }
  fetch.mockImplementationOnce(async () => {
    deadline.abort(new DOMException('Deadline reached.', 'TimeoutError'));
    return page([modifierRow()]);
  });
  failure(await call({ ...window, modified_by }), JsonRpcErrorCode.Timeout, reason, recovery);
  expect(timeoutSpy.mock.calls.filter(([ms]) => ms === 50_000)).toHaveLength(1);
  expect(fetch).toHaveBeenCalledTimes(phase === 'feed read' ? 2 : 1);
});
