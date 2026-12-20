/**
 * @fileoverview Wire contracts for all seven Italian legislation tools with fake upstream I/O.
 * @module tests/tools/italylaw-contract.test
 */
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getActTool } from '@/mcp-server/tools/definitions/get-act.tool.js';
import { getProvisionTool } from '@/mcp-server/tools/definitions/get-provision.tool.js';
import { listReferenceTool } from '@/mcp-server/tools/definitions/list-reference.tool.js';
import { listVersionsTool } from '@/mcp-server/tools/definitions/list-versions.tool.js';
import { lookupCitationTool } from '@/mcp-server/tools/definitions/lookup-citation.tool.js';
import { searchActsTool } from '@/mcp-server/tools/definitions/search-acts.tool.js';
import { trackChangesTool } from '@/mcp-server/tools/definitions/track-changes.tool.js';
import { readFixture } from '../helpers/fixtures.js';
import { exportZip } from './export-fixture.js';

const coordinates = { codice_redazionale: '000G0001', data_gu: '2000-01-05' };
const row = {
  codiceRedazionale: '000G0001',
  dataGU: '2000-01-05',
  denominazioneAtto: 'LEGGE',
  descrizioneAtto: 'LEGGE 1 gennaio 2000, n. 1',
  dataEmanazione: '2000-01-01',
  titoloAtto: '[Attuazione della direttiva 1999/44/CE\n(000G0001)]',
};
const row2 = {
  ...row,
  codiceRedazionale: '000G0002',
  dataGU: '2000-01-06',
  descrizioneAtto: 'LEGGE 1 gennaio 2000, n. 2',
};
const row3 = {
  ...row,
  codiceRedazionale: '00G0003',
  dataGU: '2000-01-07',
  descrizioneAtto: 'LEGGE 1 gennaio 2000, n. 3',
};
const providerToken = '00000000-0000-4000-8000-000000000099';
const apiPrefix = '/t/normattiva.api/bff-opendata/v1/api/v1';
const downloadPath = `/collections/download/collection-asincrona/${providerToken}`;
type Result = Awaited<ReturnType<typeof runToolContract>>;
type Exchange = [path: string, response: Response, expectedBody?: Record<string, unknown>];
const exchanges: Exchange[] = [];
const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
  const exchange = exchanges.shift();
  if (!exchange) throw new Error(`Unexpected fetch: ${String(url)}`);
  expect(url).toBe(`https://api.normattiva.it${apiPrefix}${exchange[0]}`);
  expect(init?.redirect).toBe('manual');
  if (exchange[2]) {
    expect(init?.method).toMatch(/^(POST|PUT)$/);
    expect(JSON.parse(String(init?.body))).toMatchObject(exchange[2]);
  }
  return exchange[1];
});

beforeAll(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2024-07-12T22:30:00Z'));
  vi.stubGlobal('fetch', fetch);
});
beforeEach(() => {
  fetch.mockClear();
});
afterEach(() => {
  vi.restoreAllMocks();
  const pending = exchanges.splice(0);
  expect(pending.map(([path]) => path)).toEqual([]);
});
afterAll(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function page(rows: unknown[], total = rows.length, extra = {}) {
  return Response.json({
    listaAtti: rows,
    numeroAttiTrovati: total,
    numeroElementiPerPagina: 0,
    ...extra,
  });
}

function advance(call: Promise<Result>): Promise<Result> {
  return Promise.all([call, vi.advanceTimersByTimeAsync(15_000)]).then(([result]) => result);
}

function text(result: Result): string {
  const block = result.content.find((candidate) => candidate.type === 'text');
  if (block?.type !== 'text') throw new Error('Expected a text block.');
  return block.text;
}

function success(result: Result) {
  expect(result.isError, text(result)).not.toBe(true);
  const data = result.structuredContent;
  expect(JSON.parse(text(result))).toEqual(data);
  if (!data || typeof data !== 'object') throw new Error('Expected structured content.');
  return data;
}

function failure(result: Result, code: number, reason?: string, recovery?: string) {
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toMatchObject({
    error: {
      code,
      ...(reason && {
        data: {
          reason,
          ...(recovery && { recovery: { hint: expect.stringContaining(recovery) } }),
        },
      }),
    },
  });
  if (recovery) expect(text(result)).toContain(recovery);
}

function discovery() {
  exchanges.push([
    '/ricerca/avanzata',
    page([row]),
    {
      testoRicerca: '000G0001',
      dataInizioPubProvvedimento: '2000-01-05',
      dataFinePubProvvedimento: '2000-01-05',
    },
  ]);
}

function controlledDeadline() {
  const deadline = new AbortController();
  const originalTimeout = AbortSignal.timeout;
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((milliseconds) =>
    milliseconds === 50_000 ? deadline.signal : originalTimeout(milliseconds),
  );
  const bodyStarted = Promise.withResolvers<void>();
  const cancel = vi.fn();
  const response = new Response(
    new ReadableStream<Uint8Array>({
      pull() {
        bodyStarted.resolve();
      },
      cancel,
    }),
  );
  return {
    response,
    cancel,
    async expire() {
      await vi.advanceTimersByTimeAsync(10_000);
      await bodyStarted.promise;
      deadline.abort(new DOMException('Call deadline elapsed.', 'TimeoutError'));
    },
  };
}

describe('MCP discovery contracts', () => {
  it('reads an offset-straddling search window and retains title, EU provenance, and facets', async () => {
    exchanges.push(
      [
        '/ricerca/avanzata',
        page([row, row2], 4, {
          facetMap: {
            codice_tipo_provvedimento: [{ codice: 'PLE', descrizione: 'LEGGE', valore: 4 }],
          },
        }),
        {
          titoloRicerca: 'direttiva',
          denominazioneAtto: 'LEGGE',
          meseProvvedimento: 1,
          giornoProvvedimento: 1,
          orderType: 'vecchio',
          paginazione: { paginaCorrente: 1, numeroElementiPerPagina: 2 },
        },
      ],
      [
        '/ricerca/avanzata',
        page([row3, { ...row3, codiceRedazionale: '00G0004', dataGU: '2000-01-08' }], 4),
        { paginazione: { paginaCorrente: 2, numeroElementiPerPagina: 2 } },
      ],
    );
    const result = success(
      await advance(
        runToolContract(searchActsTool, {
          title_words: 'direttiva',
          type: 'L.',
          month: 1,
          day: 1,
          facets: ['type'],
          sort: 'oldest',
          offset: 1,
          limit: 2,
        }),
      ),
    );
    expect(result).toMatchObject({
      acts: [
        { codice_redazionale: '000G0002', number: '2' },
        { codice_redazionale: '00G0003', number: '3' },
      ],
      total: 4,
      offset: 1,
      limit: 2,
      next_offset: 3,
      sort: 'oldest',
    });
    expect(searchActsTool.output.parse(result).facets).toEqual({
      type: [{ code: 'PLE', label: 'LEGGE', count: 4 }],
    });
  });

  it('uses a text-only search and discloses a clamped limit on an empty response', async () => {
    exchanges.push([
      '/ricerca/semplice',
      page([]),
      {
        testoRicerca: 'impossibile',
        paginazione: { paginaCorrente: 1, numeroElementiPerPagina: 150 },
      },
    ]);
    const result = success(
      await advance(runToolContract(searchActsTool, { query: 'impossibile', limit: 501 })),
    );
    expect(result).toMatchObject({
      acts: [],
      total: 0,
      offset: 0,
      limit: 500,
      notices: [expect.stringContaining('500'), expect.stringContaining('Italian')],
    });
    expect(result).not.toHaveProperty('next_offset');
  });

  it('keeps empty out-of-range results distinct from invalid filters and malformed pages', async () => {
    exchanges.push(['/ricerca/avanzata', page([], 1), { paginazione: { paginaCorrente: 2 } }]);
    expect(success(await advance(runToolContract(searchActsTool, { offset: 25 })))).toMatchObject({
      acts: [],
      total: 1,
      offset: 25,
      notices: [],
    });
    failure(
      await runToolContract(searchActsTool, { type: 'REGIONE' }),
      JsonRpcErrorCode.ValidationError,
      'unknown_act_type',
      'topic act_types',
    );
    failure(
      await runToolContract(searchActsTool, { year: 2023, month: 2, day: 29 }),
      JsonRpcErrorCode.ValidationError,
      'invalid_selection',
      'Check the dates',
    );
    const invalid = await runToolContract(searchActsTool, { offset: -1 });
    failure(invalid, JsonRpcErrorCode.InvalidParams);
    expect(text(invalid)).toContain('offset');
    exchanges.push(['/ricerca/avanzata', page([{}])]);
    failure(
      await advance(runToolContract(searchActsTool, {})),
      JsonRpcErrorCode.SerializationError,
      'unexpected_upstream_response',
      'Retry the search',
    );
  });

  it('deduplicates act discovery while preserving citation-specific selectors and order', async () => {
    const citations = [
      'art. 01, comma 2 della L. 1/2000',
      'art. 3 della L. 1/2000',
      'testo libero',
      'https://example.org/legge',
    ];
    exchanges.push([
      '/ricerca/avanzata',
      page([row]),
      { denominazioneAtto: 'LEGGE', numeroProvvedimento: 1 },
    ]);
    const result = success(await advance(runToolContract(lookupCitationTool, { citations })));
    expect(result).toMatchObject({
      results: [
        {
          citation: citations[0],
          status: 'found',
          act_ref: coordinates,
          provision: { article: '01', comma: '2' },
          act: {
            title: 'Attuazione della direttiva 1999/44/CE',
            eu_references: [{ kind: 'directive', number: '1999/44', celex: '31999L0044' }],
            eli: 'https://www.normattiva.it/eli/id/2000/01/05/000G0001/CONSOLIDATED',
          },
        },
        {
          citation: citations[1],
          status: 'found',
          act_ref: coordinates,
          provision: { article: '3' },
        },
        {
          citation: citations[2],
          status: 'not_found',
          reason: 'unrecognized_citation',
          guidance: expect.stringContaining('italylaw_list_reference'),
        },
        { citation: citations[3], status: 'not_found', reason: 'unsupported_identifier' },
      ],
      unprocessed: [],
    });
    expect(fetch).toHaveBeenCalledOnce();
    const rejected = await runToolContract(lookupCitationTool, {
      citations: Array.from({ length: 101 }, () => 'L. 1/2000'),
    });
    failure(rejected, JsonRpcErrorCode.InvalidParams);
    expect(text(rejected)).toContain('citations');
  });

  it('returns distinct candidate publications for an ambiguous number and explains type mismatch', async () => {
    const duplicate = { ...row, codiceRedazionale: '000G0011', dataGU: '2000-01-11' };
    exchanges.push(
      ['/ricerca/avanzata', page([row, duplicate])],
      ['/ricerca/avanzata', page([]), { denominazioneAtto: 'DECRETO LEGISLATIVO' }],
      ['/ricerca/avanzata', page([row]), { numeroProvvedimento: 1 }],
    );
    expect(
      success(
        await advance(
          runToolContract(lookupCitationTool, { citations: ['1/2000', 'D.Lgs. 1/2000'] }),
        ),
      ),
    ).toMatchObject({
      results: [
        {
          status: 'ambiguous',
          candidates: [coordinates, { codice_redazionale: '000G0011', data_gu: '2000-01-11' }],
        },
        {
          status: 'not_found',
          reason: 'cited_type_mismatch',
          candidates: [coordinates],
          guidance: expect.stringContaining('correct publication'),
        },
      ],
    });
  });

  it('reports a canceled lookup on both response surfaces', async () => {
    const controller = new AbortController();
    controller.abort(new DOMException('Citation lookup canceled.', 'AbortError'));
    const result = await runToolContract(
      lookupCitationTool,
      { citations: ['L. 1/2000'] },
      {
        context: { signal: controller.signal },
      },
    );
    failure(result, JsonRpcErrorCode.RequestCancelled);
    expect(text(result)).toContain('Citation lookup canceled.');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('preserves the completed citation prefix and exact unprocessed inputs at its deadline', async () => {
    const stalled = controlledDeadline();
    exchanges.push(
      ['/ricerca/avanzata', page([row]), { numeroProvvedimento: 1 }],
      ['/ricerca/avanzata', stalled.response, { numeroProvvedimento: 2 }],
    );
    const call = runToolContract(lookupCitationTool, {
      citations: ['L. 1/2000', '  L. 2/2000  ', 'L. 3/2000'],
    });
    await stalled.expire();
    expect(success(await call)).toMatchObject({
      results: [{ citation: 'L. 1/2000', status: 'found', act_ref: coordinates }],
      unprocessed: ['  L. 2/2000  ', 'L. 3/2000'],
      notices: [expect.stringContaining('italylaw_lookup_citation')],
    });
    expect(stalled.cancel).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

describe('MCP provision contract', () => {
  const html = `<div class="article-num-akn">Art. 01</div><div class="article-heading-akn">Regole</div>
    <div class="art-comma-div-akn"><span class="comma-num-akn">01.</span> Prima.
    <div class="art-lettera-div-akn"><span class="lettera-num-akn">a)</span> ((Nuovo)) <a href="/fonte">rinvio</a>.</div></div>
    <div class="art-comma-div-akn"><span class="comma-num-akn">2.</span> Seconda.</div>`;

  function article(date: string, sparse = false, label = '01', markup = html) {
    const identity = sparse
      ? {}
      : {
          tipoProvvedimentoCodice: 'PLE',
          annoProvvedimento: 2000,
          meseProvvedimento: 1,
          giornoProvvedimento: 1,
          numeroProvvedimento: 1,
        };
    exchanges.push([
      '/atto/dettaglio-atto-urn',
      Response.json({
        data: {
          atto: {
            ...identity,
            titolo: 'Testo',
            articoloHtml: markup.replace('Art. 01', `Art. ${label}`),
            codiceRedazionale: '000G0001',
            dataGU: '2000-01-05',
            articoloDataInizioVigenza: '20240101',
            articoloDataFineVigenza: '99999999',
          },
        },
      }),
      { urn: `urn:nir:stato:legge:2000-01-01;1~art${label}!vig=${date}` },
    ]);
  }

  it('uses the Rome calendar date and selects nested legal text locally', async () => {
    exchanges.push([
      '/ricerca/avanzata',
      page([row]),
      { denominazioneAtto: 'LEGGE', numeroProvvedimento: 1 },
    ]);
    article('2024-07-13');
    const provisionResult = success(
      await advance(
        runToolContract(getProvisionTool, {
          act: 'L. 1/2000',
          provisions: ['art. 01, comma 01, lettera a', { article: '01', comma: '9' }],
        }),
      ),
    );
    expect(provisionResult).not.toHaveProperty('reason');
    expect(provisionResult).toMatchObject({
      act: coordinates,
      date_selection: { kind: 'date', as_of: '2024-07-13' },
      results: [
        {
          address: { article: '01', comma: '01', letter: 'a' },
          status: 'found',
          label: 'Art. 01',
          heading: 'Regole',
          text_markdown: 'a) ((Nuovo)) [rinvio](<https://www.normattiva.it/fonte>).',
          valid_from: '2024-01-01',
          valid_to: null,
          scheduled: false,
          text_source: 'article',
        },
        {
          address: { article: '01', comma: '9' },
          status: 'not_found',
          reason: 'selector_absent',
          guidance: expect.stringContaining('set outline to true, and omit comma and letter'),
        },
      ],
      unprocessed: [],
    });
  });

  it('returns the article recovery contract when markup exceeds structural limits', async () => {
    discovery();
    article(
      '2024-07-10',
      false,
      '01',
      '<div class="article-num-akn">Art. 01</div>' +
        '<span>'.repeat(256) +
        'Testo.' +
        '</span>'.repeat(256),
    );
    const result = await advance(
      runToolContract(getProvisionTool, {
        act: coordinates,
        as_of: '2024-07-10',
        provisions: ['01'],
      }),
    );
    failure(
      result,
      JsonRpcErrorCode.SerializationError,
      'unexpected_upstream_response',
      'official act link',
    );
    expect(text(result)).toContain('supported structure limits');
  });

  it('returns a local outline and preserves exact selectors beyond the call cap', async () => {
    discovery();
    article('2024-07-12');
    const remaining = ['art. 55', { article: '56', comma: '2' }];
    const result = success(
      await advance(
        runToolContract(getProvisionTool, {
          act: coordinates,
          as_of: '2024-07-12',
          outline: true,
          provisions: [...Array<string>(10).fill('art. 01'), ...remaining],
        }),
      ),
    );
    expect(result).toMatchObject({
      results: Array.from({ length: 10 }, () =>
        expect.objectContaining({
          status: 'outline',
          label: 'Art. 01',
          commi: [
            {
              label: '01',
              characters: '01. Prima.\n\na) ((Nuovo)) [rinvio](<https://www.normattiva.it/fonte>).'
                .length,
            },
            { label: '2', characters: 11 },
          ],
        }),
      ),
      unprocessed: remaining,
      notices: [expect.stringContaining('Resubmit')],
    });
  });

  it('accepts detail metadata omitting act fields already verified against the same GU coordinates', async () => {
    exchanges.push([
      '/ricerca/avanzata',
      page([row]),
      { denominazioneAtto: 'LEGGE', numeroProvvedimento: 1 },
    ]);
    article('2024-06-01', true);
    expect(
      success(
        await advance(
          runToolContract(getProvisionTool, {
            act: 'L. 1/2000',
            provisions: ['01'],
            as_of: '2024-06-01',
          }),
        ),
      ),
    ).toMatchObject({
      act: coordinates,
      results: [{ status: 'found', label: 'Art. 01' }],
    });
  });

  it('keeps a leading-zero article label when the publication is selected by coordinates', async () => {
    discovery();
    article('2024-07-13', false, '001');
    const result = await advance(
      runToolContract(getProvisionTool, { act: coordinates, provisions: ['001'] }),
    );
    expect(fetch.mock.calls[1]?.[0]).toBe(
      `https://api.normattiva.it${apiPrefix}/atto/dettaglio-atto-urn`,
    );
    expect(success(result)).toMatchObject({
      results: [{ status: 'found', label: 'Art. 001', address: { article: '001' } }],
    });
  });

  it('does not attribute an uncoded URN response to one of two same-day publications', async () => {
    discovery();
    const second = { ...row, codiceRedazionale: '000G0011' };
    exchanges.push(
      [
        '/atto/dettaglio-atto-urn',
        Response.json({
          data: {
            atto: {
              titolo: row.descrizioneAtto,
              tipoProvvedimentoCodice: 'PLE',
              annoProvvedimento: 2000,
              meseProvvedimento: 1,
              giornoProvvedimento: 1,
              numeroProvvedimento: 1,
              dataGU: row.dataGU,
              articoloHtml: html.replace('Art. 01', 'Art. 0011'),
              articoloDataInizioVigenza: '20240101',
              articoloDataFineVigenza: '99999999',
            },
          },
        }),
        { urn: 'urn:nir:stato:legge:2000-01-01;1~art0011!vig=2024-06-01' },
      ],
      [
        '/ricerca/avanzata',
        page([row, second]),
        {
          numeroProvvedimento: 1,
          dataInizioPubProvvedimento: row.dataGU,
          dataFinePubProvvedimento: row.dataGU,
        },
      ],
    );
    expect(
      success(
        await advance(
          runToolContract(getProvisionTool, {
            act: coordinates,
            provisions: ['0011'],
            as_of: '2024-06-01',
          }),
        ),
      ),
    ).toMatchObject({
      results: [
        {
          status: 'ambiguous',
          candidates: [coordinates, { ...coordinates, codice_redazionale: '000G0011' }],
        },
      ],
    });
  });

  it('reports the printed n. heading once across cache hits and structured selectors', async () => {
    discovery();
    exchanges.push([
      '/atto/dettaglio-atto-urn',
      Response.json({
        data: {
          atto: {
            titolo: row.descrizioneAtto,
            codiceRedazionale: row.codiceRedazionale,
            dataGU: row.dataGU,
            articoloHtml: '<span class="attachment-just-text">Allegato n. 1<br>Testo.</span>',
            articoloDataInizioVigenza: '20240101',
            articoloDataFineVigenza: '99999999',
          },
        },
      }),
      { urn: 'urn:nir:stato:legge:2000-01-01;1:1~art1!vig=2024-06-02' },
    ]);
    const selector = 'art. 1, allegato n. 1';
    const result = success(
      await advance(
        runToolContract(getProvisionTool, {
          act: coordinates,
          provisions: [{ article: '1', annex: 1 }, selector, selector],
          as_of: '2024-06-02',
        }),
      ),
    );
    const found = { status: 'found', label: 'Allegato n. 1' };
    expect(result).toMatchObject({
      notices: [expect.stringContaining('the returned attachment prints ALLEGATO 1.')],
      results: [found, found, found],
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['Allegato 2<br>Art. 37', '37'],
    ['Allegato n.2<br>Art. 37', '37'],
    ['Allegato n 2', '1'],
  ])(
    'rejects an attachment explicitly labeled as a different annex with %s',
    async (heading, number) => {
      discovery();
      exchanges.push([
        '/atto/dettaglio-atto-urn',
        Response.json({
          data: {
            atto: {
              titolo: row.descrizioneAtto,
              tipoProvvedimentoCodice: 'PLE',
              annoProvvedimento: 2000,
              meseProvvedimento: 1,
              giornoProvvedimento: 1,
              numeroProvvedimento: 1,
              codiceRedazionale: row.codiceRedazionale,
              dataGU: row.dataGU,
              articoloHtml: `<span class="attachment-just-text">${heading}<br>Testo diverso.</span>`,
              articoloDataInizioVigenza: '20240101',
              articoloDataFineVigenza: '99999999',
            },
          },
        }),
        { urn: `urn:nir:stato:legge:2000-01-01;1:1~art${number}!vig=2024-06-01` },
      ]);
      failure(
        await advance(
          runToolContract(getProvisionTool, {
            act: coordinates,
            provisions: [{ article: number, annex: 1 }],
            as_of: '2024-06-01',
          }),
        ),
        JsonRpcErrorCode.SerializationError,
        'unexpected_upstream_response',
        'official act link',
      );
    },
  );

  it('rejects incompatible date fields and returns a miss before publication', async () => {
    failure(
      await runToolContract(getProvisionTool, {
        act: coordinates,
        provisions: ['1'],
        original: true,
        as_of: '2024-01-01',
      }),
      JsonRpcErrorCode.ValidationError,
      'invalid_selection',
      'italylaw_list_reference',
    );
    discovery();
    expect(
      success(
        await advance(
          runToolContract(getProvisionTool, {
            act: coordinates,
            provisions: ['1'],
            as_of: '1999-12-31',
          }),
        ),
      ),
    ).toMatchObject({
      results: [
        {
          status: 'not_found',
          reason: 'date_before_publication',
          guidance: expect.stringMatching(
            /published on 2000-01-05\b.*as_of on or after 2000-01-05/,
          ),
        },
      ],
    });
  });

  it('selects suffixed letter e-bis from captured TUIR art. 10 via both structured and string selectors', async () => {
    const tuirRow = {
      codiceRedazionale: '086G0917',
      dataGU: '1986-12-31',
      denominazioneAtto: 'DECRETO DEL PRESIDENTE DELLA REPUBBLICA',
      descrizioneAtto: 'DECRETO DEL PRESIDENTE DELLA REPUBBLICA 22 dicembre 1986, n. 917',
      dataEmanazione: '1986-12-22',
    };
    const tuirHtml = readFixture('normattiva-tuir-art10.html');
    exchanges.push(
      [
        '/ricerca/avanzata',
        page([tuirRow]),
        {
          denominazioneAtto: 'DECRETO DEL PRESIDENTE DELLA REPUBBLICA',
          numeroProvvedimento: 917,
          annoProvvedimento: 1986,
        },
      ],
      [
        '/atto/dettaglio-atto',
        Response.json({
          data: {
            atto: {
              titolo: tuirRow.descrizioneAtto,
              tipoProvvedimentoCodice: 'PPR',
              annoProvvedimento: 1986,
              meseProvvedimento: 12,
              giornoProvvedimento: 22,
              numeroProvvedimento: 917,
              codiceRedazionale: tuirRow.codiceRedazionale,
              dataGU: tuirRow.dataGU,
              articoloHtml: tuirHtml,
              articoloDataInizioVigenza: '20240101',
              articoloDataFineVigenza: '99999999',
            },
          },
        }),
        { codiceRedazionale: '086G0917', dataGU: '1986-12-31', idArticolo: 10 },
      ],
    );
    const result = success(
      await advance(
        runToolContract(getProvisionTool, {
          act: 'TUIR',
          provisions: [
            { article: '10', comma: '1', letter: 'e-bis' },
            'art. 10, comma 1, lettera e-bis',
          ],
        }),
      ),
    );
    expect(result).toMatchObject({
      act: { codice_redazionale: '086G0917', data_gu: '1986-12-31' },
      results: [
        {
          address: { article: '10', comma: '1', letter: 'e-bis' },
          status: 'found',
          label: 'Art. 10',
          text_markdown: expect.stringMatching(
            /^e-bis\) i contributi versati alle forme pensionistiche complementari/,
          ),
        },
        {
          address: { article: '10', comma: '1', letter: 'e-bis' },
          status: 'found',
          label: 'Art. 10',
          text_markdown: expect.stringMatching(
            /^e-bis\) i contributi versati alle forme pensionistiche complementari/,
          ),
        },
      ],
      unprocessed: [],
    });
  });
});

describe('MCP change and reference contracts', () => {
  it('bisects the feed, deduplicates change rows, and enriches only the selected page', async () => {
    const change = { ...row, numeroAtto: '999', dataUltimaModifica: '2024-03-31' };
    exchanges.push(
      ['/ricerca/aggiornati', Response.json({ code: 1502 }, { status: 422 })],
      [
        '/ricerca/aggiornati',
        page([{ ...row2, dataUltimaModifica: '2024-03-30', ultimiAttiModificanti: '24G0008' }]),
        {
          dataInizioAggiornamento: '2024-03-29T23:00:00.000Z',
          dataFineAggiornamento: '2024-03-30T22:59:59.999Z',
        },
      ],
      [
        '/ricerca/aggiornati',
        page([
          { ...change, ultimiAttiModificanti: '24A0001 00G0003' },
          { ...change, ultimiAttiModificanti: '00G0003 X' },
        ]),
        {
          dataInizioAggiornamento: '2024-03-30T23:00:00.000Z',
          dataFineAggiornamento: '2024-03-31T21:59:59.999Z',
        },
      ],
      ['/ricerca/avanzata', page([row3]), { titoloRicerca: '00G0003' }],
    );
    expect(
      success(
        await advance(
          runToolContract(trackChangesTool, {
            from: '2024-03-30',
            to: '2024-03-31',
            limit: 1,
          }),
        ),
      ),
    ).toMatchObject({
      total: 2,
      limit: 1,
      offset: 0,
      next_offset: 1,
      changes: [
        {
          act: { ...coordinates, number: '1' },
          last_modified: '2024-03-31',
          modifiers: [
            { codice_redazionale: '24A0001', resolution: 'notice_code' },
            { codice_redazionale: '00G0003', resolution: 'resolved', act: { number: '3' } },
            { codice_redazionale: 'X', resolution: 'unresolved' },
          ],
        },
      ],
    });
  });

  it('uses Rome dates by default and returns a typed error when one day is too large', async () => {
    exchanges.push(['/ricerca/aggiornati', page([])]);
    expect(success(await advance(runToolContract(trackChangesTool, { offset: 25 })))).toMatchObject(
      {
        from: '2024-07-07',
        to: '2024-07-13',
        changes: [],
        total: 0,
        offset: 25,
        notices: [expect.stringContaining('No consolidated-text changes')],
      },
    );
    failure(
      await runToolContract(trackChangesTool, { from: '2024-03-31' }),
      JsonRpcErrorCode.ValidationError,
      'invalid_selection',
      'Check the dates',
    );
    exchanges.push(['/ricerca/aggiornati', page([], 7000)]);
    const overflow = await advance(
      runToolContract(trackChangesTool, { from: '2024-03-31', to: '2024-03-31' }),
    );
    failure(
      overflow,
      JsonRpcErrorCode.ValidationError,
      'change_window_overflow',
      'italylaw_list_versions',
    );
    expect(overflow.structuredContent).toMatchObject({ error: { data: { day: '2024-03-31' } } });
    expect(text(overflow)).toContain('2024-03-31');
  });

  it('returns a typed deadline error when the change feed cannot be read completely', async () => {
    const stalled = controlledDeadline();
    exchanges.push(['/ricerca/aggiornati', stalled.response]);
    const call = runToolContract(trackChangesTool, { from: '2024-03-31', to: '2024-04-02' });
    await stalled.expire();
    failure(await call, JsonRpcErrorCode.Timeout, 'change_window_too_expensive', 'smaller windows');
    expect(stalled.cancel).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('scans earlier change dates when all_changes is true without echoing the flag', async () => {
    const day2 = { ...row, dataUltimaModifica: '2024-04-02', ultimiAttiModificanti: 'T-240012' };
    const day1 = { ...row, dataUltimaModifica: '2024-04-01', ultimiAttiModificanti: '24A0001' };
    exchanges.push(['/ricerca/aggiornati', page([day2])]);
    const defaultResult = success(
      await advance(runToolContract(trackChangesTool, { from: '2024-04-01', to: '2024-04-02' })),
    );
    expect(defaultResult).not.toHaveProperty('all_changes');
    expect(defaultResult).toMatchObject({
      total: 1,
      changes: [
        {
          last_modified: '2024-04-02',
          modifiers: [
            {
              codice_redazionale: 'T-240012',
              resolution: 'constitutional_court',
              ruling: { number: '12', year: 2024, label: 'Corte costituzionale, n. 12/2024' },
            },
          ],
        },
      ],
      notices: [expect.stringContaining('Each act appears only at its latest change')],
    });

    exchanges.push(
      ['/ricerca/aggiornati', page([day2])],
      [
        '/ricerca/aggiornati',
        page([day1]),
        {
          dataInizioAggiornamento: '2024-03-31T22:00:00.000Z',
          dataFineAggiornamento: '2024-04-01T21:59:59.999Z',
        },
      ],
    );
    const fullResult = success(
      await advance(
        runToolContract(trackChangesTool, {
          from: '2024-04-01',
          to: '2024-04-02',
          all_changes: true,
        }),
      ),
    );
    expect(fullResult).not.toHaveProperty('all_changes');
    expect(fullResult).toMatchObject({
      total: 2,
      changes: [{ last_modified: '2024-04-02' }, { last_modified: '2024-04-01' }],
      notices: [],
    });
  });

  it('answers offline topics without fetch and keeps the act registry intact', async () => {
    const types = success(await runToolContract(listReferenceTool, { topic: 'act_types' }));
    expect('act_types' in types && types.act_types).toHaveLength(30);
    expect(types).toMatchObject({
      topic: 'act_types',
      act_types: expect.arrayContaining([{ code: 'PLE', label: 'LEGGE', urn_token: 'legge' }]),
      status_classes: ['1: unamended', '2: amended', '3: repealed'],
    });
    const identifiers = success(await runToolContract(listReferenceTool, { topic: 'identifiers' }));
    const identifierLines = (identifiers as { identifiers: string[] }).identifiers.join('\n');
    expect(identifierLines).toContain('((…))');
    expect(identifierLines).toContain('!vig=');
    expect(identifierLines).toContain('/sg');
    expect(identifierLines).toContain('caricaDettaglioAtto');
    expect(identifierLines).toContain('tricies');
    expect(identifierLines).toContain('allegato N');
    expect(identifierLines).toContain('article "1"');
    const errors = success(await runToolContract(listReferenceTool, { topic: 'errors' }));
    const feedLimit = (errors as { errors: string[] }).errors.find((line) => line.includes('1502'));
    expect(feedLimit).toMatch(/single day .*cannot be narrowed/);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('reports transient collection degradation while preserving the independent reference sections', async () => {
    exchanges.push(
      ['/collections/collection-predefinite', new Response(null, { status: 503 })],
      ['/collections/collection-predefinite', new Response(null, { status: 503 })],
    );
    const fallback = success(await advance(runToolContract(listReferenceTool, {})));
    expect(fallback).toMatchObject({
      topic: 'all',
      codes: expect.arrayContaining([expect.objectContaining({ alias: 'c.c.', annex: 2 })]),
      notices: [expect.stringContaining('Retry topic collections')],
    });
    expect(fallback).not.toHaveProperty('collections');
  });

  it('groups distinct collection variants and caches the sparse result', async () => {
    exchanges.push([
      '/collections/collection-predefinite',
      Response.json([
        {
          nomeCollezione: 'Codici',
          formatoCollezione: 'AKN',
          numeroAtti: 0,
          dataCreazione: '2024-07-13',
        },
        {
          nomeCollezione: 'Codici',
          formatoCollezione: 'HTML',
          descrizioneFormatoCollezione: 'Pagina web',
        },
        { nomeCollezione: 'Raccolta', formatoCollezione: 'AKN' },
      ]),
    ]);
    const collections = await advance(runToolContract(listReferenceTool, { topic: 'collections' }));
    expect(success(collections)).toMatchObject({
      collections: [
        {
          name: 'Codici',
          variants: [
            { mode: 'AKN', act_count: 0, snapshot_date: '2024-07-13' },
            { mode: 'HTML', label: 'Pagina web' },
          ],
        },
        { name: 'Raccolta', variants: [{ mode: 'AKN' }] },
      ],
    });
    expect(success(await runToolContract(listReferenceTool, { topic: 'collections' }))).toEqual(
      collections.structuredContent,
    );
    expect(fetch).toHaveBeenCalledOnce();
  });
});

describe('MCP act and lifecycle contracts', () => {
  it('returns a retryable busy outcome when there is no export token yet', async () => {
    discovery();
    exchanges.push([
      '/ricerca-asincrona/nuova-ricerca',
      new Response(null, {
        status: 529,
        headers: { 'Retry-After': '12' },
      }),
    ]);
    const result = success(
      await advance(runToolContract(getActTool, { act: coordinates, wait_seconds: 0 })),
    );
    expect(result).toMatchObject({ status: 'busy', act: coordinates, retry_after_seconds: 12 });
    expect(result).not.toHaveProperty('job_token');
  });

  it('renders a terminal provider failure with its reason and recovery', async () => {
    discovery();
    const diagnostic = 'Tentativo terminato durante la preparazione';
    exchanges.push(
      ['/ricerca-asincrona/nuova-ricerca', new Response(providerToken, { status: 202 })],
      [
        '/ricerca-asincrona/conferma-ricerca',
        Response.json({ stato: 4, descrizioneErrore: diagnostic }),
      ],
    );
    const result = await advance(runToolContract(listVersionsTool, { act: coordinates }));
    failure(result, JsonRpcErrorCode.ServiceUnavailable, 'export_failed', 'italylaw_get_act');
    expect(result.structuredContent).toMatchObject({
      error: { data: { retryable: true, retryAfter: 3 } },
    });
    expect(text(result)).toContain('italylaw_get_provision');
    expect(text(result)).not.toContain(providerToken);
    expect(text(result)).not.toContain(diagnostic);
    expect(JSON.stringify(result.structuredContent)).not.toContain(diagnostic);
  });

  it('retires a failed export token and recommends starting a fresh job by act', async () => {
    discovery();
    exchanges.push(
      ['/ricerca-asincrona/nuova-ricerca', new Response(providerToken, { status: 202 })],
      ['/ricerca-asincrona/conferma-ricerca', Response.json({ stato: 2 })],
    );
    const pending = success(
      await advance(runToolContract(getActTool, { act: coordinates, wait_seconds: 0 })),
    );
    if (!('job_token' in pending) || typeof pending.job_token !== 'string') {
      throw new Error('Expected a continuation token.');
    }
    const resume = { job_token: pending.job_token };
    exchanges.push([
      `/ricerca-asincrona/check-status/${providerToken}`,
      Response.json({ stato: 4 }),
    ]);
    const failed = await advance(runToolContract(getActTool, resume));
    failure(failed, JsonRpcErrorCode.ServiceUnavailable, 'export_failed', 'act identifier');
    expect(failed.structuredContent).toMatchObject({
      error: { data: { retryable: true, retryAfter: 3 } },
    });
    expect(text(failed)).toContain('italylaw_get_provision');
    failure(
      await runToolContract(getActTool, resume),
      JsonRpcErrorCode.NotFound,
      'expired_export_job',
    );
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it('requires archive membership for the exact publication', async () => {
    const expectedHint =
      'Read articles directly with italylaw_get_provision (pass original: true if the act is not yet in force), or open the official Normattiva act link.';
    for (const targetTool of [getActTool, listVersionsTool]) {
      discovery();
      exchanges.push(
        ['/ricerca-asincrona/nuova-ricerca', new Response(providerToken, { status: 202 })],
        [
          '/ricerca-asincrona/conferma-ricerca',
          Response.json({ stato: 2 }, { headers: { 'Retry-After': '0' } }),
        ],
        [
          `/ricerca-asincrona/check-status/${providerToken}`,
          new Response(null, {
            status: 303,
            headers: { 'x-ipzs-location': apiPrefix + downloadPath },
          }),
        ],
        [downloadPath, new Response(exportZip('2000-01-05_000G9999_VIGENZA_2024-07-13_V0.xml'))],
      );
      const result = await advance(runToolContract(targetTool, { act: coordinates }));
      failure(
        result,
        JsonRpcErrorCode.SerializationError,
        'export_identity_mismatch',
        expectedHint,
      );
      expect(text(result)).not.toContain('italylaw_lookup_citation');
    }
  });

  it('returns the named chapter and printed sole article through get_act', async () => {
    exchanges.push(
      ['/ricerca/avanzata', page([row2])],
      ['/ricerca-asincrona/nuova-ricerca', new Response(providerToken, { status: 202 })],
      [
        '/ricerca-asincrona/conferma-ricerca',
        Response.json({ stato: 2 }, { headers: { 'Retry-After': '0' } }),
      ],
      [
        `/ricerca-asincrona/check-status/${providerToken}`,
        new Response(null, {
          status: 303,
          headers: { 'x-ipzs-location': apiPrefix + downloadPath },
        }),
      ],
      [
        downloadPath,
        new Response(
          exportZip('2000-01-06_000G0002_VIGENZA_2024-07-13_V0.xml', (raw) =>
            raw
              .replace('2000/01/05/000G0001', '2000/01/06/000G0002')
              .replaceAll('2000-01-05', '2000-01-06')
              .replace('/legge/stato/2000-01-01/1', '/legge/stato/2000-01-01/2')
              .replace('<num>Capo I</num>', '<num>-</num><heading>Le <b>norme</b></heading>')
              .replace(
                '</title>',
                '<chapter eId="chp_II"><num>-</num><p>Due.</p></chapter><chapter><num>-</num><p>Tre.</p></chapter></title>',
              )
              .replace('Art. 1', 'Articolo unico.')
              .replace('Art. 1', 'Art. 2'),
          ),
        ),
      ],
    );
    const result = success(
      await advance(runToolContract(getActTool, { act: 'L. 2/2000', part: 'art. 1' })),
    );
    expect(result).toMatchObject({
      status: 'ready',
      part: { label: 'Articolo unico.', path: 'Titolo I / Le norme / Articolo unico.' },
    });
    for (const [label, text_markdown] of [
      ['chp_II', '-\n\nDue.'],
      ['chapter', '-\n\nTre.'],
    ]) {
      exchanges.push(['/ricerca/avanzata', page([row2])]);
      const path = `Titolo I / ${label}`;
      const chapter = success(
        await advance(runToolContract(getActTool, { act: 'L. 2/2000', part: path })),
      );
      expect(chapter).toMatchObject({ status: 'ready', part: { label, path, text_markdown } });
    }
  });

  it('resumes a pending act through the versions tool and uses the same verified ZIP for nested text', async () => {
    discovery();
    exchanges.push(
      [
        '/ricerca-asincrona/nuova-ricerca',
        new Response(providerToken, { status: 202 }),
        {
          formato: 'AKN',
          richiestaExport: 'V',
          parametriRicerca: {
            filtriMap: { codice_tipo_provvedimento: 'PLE' },
            numeroProvvedimento: 1,
            annoProvvedimento: 2000,
          },
        },
      ],
      [
        '/ricerca-asincrona/conferma-ricerca',
        Response.json(
          { stato: 6, percentuale: 0 },
          {
            status: 202,
            headers: { 'Retry-After': '0' },
          },
        ),
        { token: providerToken },
      ],
    );
    const auth = { clientId: 'fixtures', sub: 'reader', scopes: [], tenantId: 'archive-reader' };
    const context = { tenantId: 'archive-reader', auth };
    const first = success(
      await advance(
        runToolContract(getActTool, { act: coordinates, wait_seconds: 0 }, { context }),
      ),
    );
    expect(first).toMatchObject({
      status: 'pending',
      act: coordinates,
      percent: 0,
      guidance: expect.stringContaining('italylaw_list_versions'),
    });
    const job = 'job_token' in first ? first.job_token : undefined;
    if (typeof job !== 'string') throw new Error('Expected a continuation token.');
    expect(job).not.toBe(providerToken);
    const wrongTenant = await runToolContract(
      listVersionsTool,
      { job_token: job },
      { context: { tenantId: 'other-reader', auth: { ...auth, tenantId: 'other-reader' } } },
    );
    failure(
      wrongTenant,
      JsonRpcErrorCode.NotFound,
      'expired_export_job',
      'Restart italylaw_get_act',
    );

    exchanges.push(
      [
        `/ricerca-asincrona/check-status/${providerToken}`,
        new Response(null, {
          status: 303,
          headers: { 'x-ipzs-location': apiPrefix + downloadPath },
        }),
      ],
      [downloadPath, new Response(exportZip())],
    );
    const versions = success(
      await advance(runToolContract(listVersionsTool, { job_token: job, limit: 1 }, { context })),
    );
    expect(versions).toMatchObject({
      status: 'ready',
      act: coordinates,
      expression_date: '2024-01-01',
      extracted_on: '2024-07-13',
      coverage_from: '2000-01-05',
      limit: 1,
      offset: 0,
      next_offset: 1,
      total: 2,
      versions: [
        {
          number: 8,
          valid_from: '2024-01-01',
          published_on: '2024-01-01',
          event_id: 'later',
          sources: [
            { uri: 'urn:nir:stato:legge:2023-12-01;9' },
            {
              uri: '/akn/it/act/decreto_legislativo/stato/2023-12-01/7',
              urn: 'urn:nir:stato:decreto.legislativo:2023-12-01;7',
            },
          ],
        },
      ],
      notices: [expect.stringContaining('Gazzetta Ufficiale publication dates')],
      bills: [{ label: 'S. 2', uri: 'urn:nir:senato:ddl:1999;2' }],
    });
    expect((versions as { notices: string[] }).notices).toHaveLength(1);
    const secondPage = success(
      await runToolContract(listVersionsTool, { job_token: job, offset: 1, limit: 1 }, { context }),
    );
    expect(secondPage).toMatchObject({
      total: 2,
      versions: [
        { number: 0, event_id: 'first', valid_from: '2000-01-05', published_on: '2000-01-05' },
      ],
      notices: [expect.stringContaining('Gazzetta Ufficiale publication dates')],
    });
    expect((secondPage as { notices: string[] }).notices).toHaveLength(1);
    const pastEnd = success(
      await runToolContract(listVersionsTool, { job_token: job, offset: 10 }, { context }),
    );
    expect(pastEnd).toMatchObject({
      total: 2,
      versions: [],
      offset: 10,
      notices: [expect.stringContaining('Gazzetta Ufficiale publication dates')],
    });
    expect((pastEnd as { notices: string[] }).notices).toHaveLength(1);
    expect(pastEnd).not.toHaveProperty('next_offset');
    const between = success(
      await runToolContract(
        listVersionsTool,
        { job_token: job, from: '2000-01-06', to: '2023-12-31' },
        { context },
      ),
    );
    expect(between).toMatchObject({
      total: 0,
      versions: [],
      notices: [expect.stringContaining('Gazzetta Ufficiale publication dates')],
    });
    expect((between as { notices: string[] }).notices).toHaveLength(1);
    expect(
      success(
        await runToolContract(
          getActTool,
          { job_token: job, part: 'Capo I', outline: true },
          { context },
        ),
      ),
    ).toMatchObject({
      status: 'ready',
      version_count: 2,
      outline: [
        {
          label: 'Capo I',
          path: 'Titolo I / Capo I',
          children: [{ label: 'Art. 1', path: 'Titolo I / Capo I / Art. 1' }],
        },
      ],
    });
    const ambiguousPart = success(
      await runToolContract(getActTool, { job_token: job, part: 'Art. 1' }, { context }),
    );
    expect(ambiguousPart).toMatchObject({
      status: 'part_not_found',
      candidate_paths: ['Titolo I / Capo I / Art. 1', 'Allegato 1 / Art. 1'],
    });
    expect(ambiguousPart).not.toHaveProperty('reason');
    expect(
      success(
        await runToolContract(
          getActTool,
          { job_token: job, part: 'Titolo I / Capo I / Art. 1' },
          { context },
        ),
      ),
    ).toMatchObject({
      status: 'ready',
      part: {
        path: 'Titolo I / Capo I / Art. 1',
        heading: 'Regole',
        text_markdown:
          'Art. 1 Regole\n\n01. Testo ((**nuovo**)) con [fonte](<https://www.normattiva.it/fonte>).',
      },
    });
    expect(fetch).toHaveBeenCalledTimes(5);
  });

  it('validates export selectors and lifecycle dates before sending any request', async () => {
    failure(
      await runToolContract(getActTool, { act: coordinates, job_token: 'wrong' }),
      JsonRpcErrorCode.ValidationError,
      'invalid_selection',
      'Pass either job_token or act',
    );
    failure(
      await runToolContract(listVersionsTool, {
        act: coordinates,
        from: '2000-01-02',
        to: '2000-01-01',
      }),
      JsonRpcErrorCode.ValidationError,
      'invalid_selection',
      'put from on or before to',
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it('preserves verified candidates on cited-type mismatch in both export tools', async () => {
    const emptyTypeSearch = {
      listaAtti: [],
      facetMap: {
        anno_provvedimento: [],
        codice_tipo_provvedimento: [],
        descrizione_emettitore: [],
      },
      numeroPagine: 0,
      numeroAttiTrovati: 0,
      paginaCorrente: 1,
      numeroElementiPerPagina: 0,
      message: null,
      numeroFileRicerca: 0,
    };
    const dl220Search = {
      listaAtti: [
        {
          numeroAtto: '220',
          numeroAttoAlfanumerico: '220',
          dataGU: '2026-11-30',
          numeroGU: '279',
          codiceRedazionale: '26G00244',
          titoloAtto:
            "[Disposizioni urgenti per garantire la  continuita'  di  interventi  e attivita' amministrative  nel  settore  delle  infrastrutture  e  dei trasporti nonche' in materia di societa' pubbliche. (26G00244)  ]",
          giornoProvvedimento: '30',
          meseProvvedimento: '11',
          meseProvvedimentoIta: 'novembre',
          meseProvvedimentoEng: 'November',
          annoProvvedimento: '2026',
          numeroProvvedimento: '220',
          denominazioneAtto: 'DECRETO-LEGGE',
          numeroSupplemento: '0',
          tipoSupplemento: 'NO',
          suffissoArticoloSelezionato: 1,
          subArt1ArticoloSelezionato: 0,
          hlTitoli: null,
          hlArticoli: null,
          annoDataGU: '2026',
          dataGUStr: '30-11-2026',
          tipoSupplementoIt: '',
          tipoSupplementoEn: '',
          dataEmanazione: '2026-11-30T00:00:00Z',
          descrizioneAtto: 'DECRETO-LEGGE 30 novembre 2026, n. 220',
          dataUltimaModifica: null,
          ultimiAttiModificanti: null,
        },
      ],
      facetMap: {
        anno_provvedimento: [{ codice: '2026', valore: 1, descrizione: '2026' }],
        codice_tipo_provvedimento: [{ codice: 'PDL', valore: 1, descrizione: 'DECRETO-LEGGE' }],
        descrizione_emettitore: [{ codice: '---', valore: 1, descrizione: 'STATO' }],
      },
      numeroPagine: 1,
      numeroAttiTrovati: 1,
      paginaCorrente: 1,
      numeroElementiPerPagina: 0,
      message: null,
      numeroFileRicerca: 0,
    };
    const expectedCandidate = {
      codice_redazionale: '26G00244',
      data_gu: '2026-11-30',
      label: 'DECRETO-LEGGE 30 novembre 2026, n. 220',
    };

    for (const targetTool of [getActTool, listVersionsTool]) {
      exchanges.push(
        [
          '/ricerca/avanzata',
          Response.json(emptyTypeSearch),
          { denominazioneAtto: 'LEGGE', numeroProvvedimento: 220, annoProvvedimento: 2026 },
        ],
        [
          '/ricerca/avanzata',
          Response.json(dl220Search),
          { numeroProvvedimento: 220, annoProvvedimento: 2026 },
        ],
      );
      const outcome = success(await advance(runToolContract(targetTool, { act: 'L. 220/2026' })));
      expect(outcome).toMatchObject({
        status: 'not_found',
        found: false,
        reason: 'cited_type_mismatch',
        candidates: [expect.objectContaining(expectedCandidate)],
        guidance: expect.stringContaining('correct publication'),
      });
    }

    exchanges.push(
      ['/ricerca/avanzata', Response.json(emptyTypeSearch)],
      ['/ricerca/avanzata', Response.json(emptyTypeSearch)],
    );
    const missing = success(await advance(runToolContract(getActTool, { act: 'L. 220/2026' })));
    expect(missing).toMatchObject({ status: 'not_found', found: false, reason: 'unknown_act' });
    expect(missing).not.toHaveProperty('candidates');
    expect(fetch).toHaveBeenCalledTimes(6);
  });

  it('emits list_versions published_on and empty-source notice per page and omits notices when not ready', async () => {
    const act40 = { codice_redazionale: '000G0040', data_gu: '2000-01-10' };
    const row40 = {
      ...row,
      codiceRedazionale: '000G0040',
      dataGU: '2000-01-10',
      descrizioneAtto: 'LEGGE 1 gennaio 2000, n. 40',
    };
    const token40 = '00000000-0000-4000-8000-000000000040';
    const download40 = `/collections/download/collection-asincrona/${token40}`;
    const zip40 = exportZip('2000-01-10_000G0040_VIGENZA_2024-07-13_V0.xml', (raw) =>
      raw
        .replace('2000/01/05/000G0001', '2000/01/10/000G0040')
        .replaceAll('2000-01-05', '2000-01-10')
        .replace('/legge/stato/2000-01-01/1', '/legge/stato/2000-01-01/40')
        .replace(
          /<lifecycle>.*<\/lifecycle>/s,
          '<lifecycle><eventRef eId="e0" date="2000-01-10" source="#original"/><eventRef eId="e1" date="2024-02-01" source="#empty1"/><eventRef eId="e2" date="2024-03-01" source="#empty2"/></lifecycle>',
        )
        .replace(
          /<references>.*<\/references>/s,
          '<references><original eId="original" href="/akn/it/act/legge/stato/2000-01-01/40"/><passiveRef eId="empty1" href=""/><passiveRef eId="empty2" href=""/></references>',
        ),
    );

    const notFound = success(await runToolContract(listVersionsTool, { act: 'testo libero' }));
    expect(notFound).toMatchObject({ status: 'not_found', reason: 'unrecognized_citation' });
    expect(notFound).not.toHaveProperty('notices');

    exchanges.push([
      '/ricerca/avanzata',
      page([row40, { ...row40, codiceRedazionale: '000G0049' }]),
    ]);
    const ambiguous = success(await advance(runToolContract(listVersionsTool, { act: '40/2000' })));
    expect(ambiguous).toMatchObject({ status: 'ambiguous' });
    expect(ambiguous).not.toHaveProperty('notices');
    expect(ambiguous).not.toHaveProperty('reason');

    exchanges.push(
      ['/ricerca/avanzata', page([row40])],
      ['/ricerca-asincrona/nuova-ricerca', new Response(null, { status: 529 })],
    );
    const busy = success(
      await advance(runToolContract(listVersionsTool, { act: act40, wait_seconds: 0 })),
    );
    expect(busy).toMatchObject({ status: 'busy' });
    expect(busy).not.toHaveProperty('notices');
    expect(busy).not.toHaveProperty('reason');

    exchanges.push(
      ['/ricerca/avanzata', page([row40])],
      ['/ricerca-asincrona/nuova-ricerca', new Response(token40, { status: 202 })],
      [
        '/ricerca-asincrona/conferma-ricerca',
        Response.json({ stato: 6 }, { status: 202, headers: { 'Retry-After': '0' } }),
      ],
    );
    const pending = success(
      await advance(runToolContract(listVersionsTool, { act: act40, wait_seconds: 0 })),
    );
    expect(pending).toMatchObject({ status: 'pending' });
    expect(pending).not.toHaveProperty('notices');
    expect(pending).not.toHaveProperty('reason');
    const job40 = (pending as { job_token: string }).job_token;

    exchanges.push(
      [
        `/ricerca-asincrona/check-status/${token40}`,
        new Response(null, {
          status: 303,
          headers: { 'x-ipzs-location': apiPrefix + download40 },
        }),
      ],
      [download40, new Response(zip40)],
    );
    const withEmpty = success(
      await advance(runToolContract(listVersionsTool, { job_token: job40, limit: 2 })),
    );
    expect(withEmpty).toMatchObject({
      status: 'ready',
      total: 3,
      versions: [
        { event_id: 'e2', valid_from: '2024-03-01', published_on: '2024-03-01', sources: [] },
        { event_id: 'e1', valid_from: '2024-02-01', published_on: '2024-02-01', sources: [] },
      ],
      notices: [
        expect.stringContaining('Gazzetta Ufficiale publication dates'),
        expect.stringContaining('no source act'),
      ],
    });
    expect((withEmpty as { notices: string[] }).notices).toHaveLength(2);

    const sourcedOnly = success(
      await runToolContract(listVersionsTool, { job_token: job40, offset: 2, limit: 2 }),
    );
    expect(sourcedOnly).toMatchObject({
      status: 'ready',
      versions: [{ event_id: 'e0', valid_from: '2000-01-10', published_on: '2000-01-10' }],
      notices: [expect.stringContaining('Gazzetta Ufficiale publication dates')],
    });
    expect((sourcedOnly as { notices: string[] }).notices).toHaveLength(1);

    const pastEnd = success(
      await runToolContract(listVersionsTool, { job_token: job40, offset: 9 }),
    );
    expect(pastEnd).toMatchObject({
      status: 'ready',
      total: 3,
      versions: [],
      notices: [expect.stringContaining('Gazzetta Ufficiale publication dates')],
    });
    expect((pastEnd as { notices: string[] }).notices).toHaveLength(1);

    const filteredEmpty = success(
      await runToolContract(listVersionsTool, {
        job_token: job40,
        from: '2010-01-01',
        to: '2010-12-31',
      }),
    );
    expect(filteredEmpty).toMatchObject({
      status: 'ready',
      total: 0,
      versions: [],
      notices: [expect.stringContaining('Gazzetta Ufficiale publication dates')],
    });
    expect((filteredEmpty as { notices: string[] }).notices).toHaveLength(1);
  });

  it('defaults get_act part from an embedded article and reports distinct act-level not_found reasons', async () => {
    const row41 = {
      ...row,
      codiceRedazionale: '000G0041',
      dataGU: '2000-01-11',
      descrizioneAtto: 'LEGGE 1 gennaio 2000, n. 41',
    };
    const token41 = '00000000-0000-4000-8000-000000000041';
    const download41 = `/collections/download/collection-asincrona/${token41}`;
    const zip41 = exportZip('2000-01-11_000G0041_VIGENZA_2024-07-13_V0.xml', (raw) =>
      raw
        .replace('2000/01/05/000G0001', '2000/01/11/000G0041')
        .replaceAll('2000-01-05', '2000-01-11')
        .replace('/legge/stato/2000-01-01/1', '/legge/stato/2000-01-01/41')
        .replace(/<attachments>.*<\/attachments>/s, ''),
    );
    exchanges.push(
      ['/ricerca/avanzata', page([row41]), { denominazioneAtto: 'LEGGE', numeroProvvedimento: 41 }],
      ['/ricerca-asincrona/nuova-ricerca', new Response(token41, { status: 202 })],
      [
        '/ricerca-asincrona/conferma-ricerca',
        Response.json({ stato: 2 }, { headers: { 'Retry-After': '0' } }),
      ],
      [
        `/ricerca-asincrona/check-status/${token41}`,
        new Response(null, {
          status: 303,
          headers: { 'x-ipzs-location': apiPrefix + download41 },
        }),
      ],
      [download41, new Response(zip41)],
    );
    const embeddedPart = success(
      await advance(runToolContract(getActTool, { act: 'art. 1 della L. 41/2000' })),
    );
    expect(embeddedPart).toMatchObject({
      status: 'ready',
      part: { path: 'Titolo I / Capo I / Art. 1', label: 'Art. 1' },
    });
    expect(embeddedPart).not.toHaveProperty('reason');
    expect(embeddedPart).not.toHaveProperty('defaultPart');

    const callers: Array<(act: string) => Promise<Result>> = [
      (act) => advance(runToolContract(getProvisionTool, { act, provisions: ['1'] })),
      (act) => advance(runToolContract(getActTool, { act })),
      (act) => advance(runToolContract(listVersionsTool, { act })),
    ];
    for (const invoke of callers) {
      const unrecognized = success(await invoke('testo libero')) as {
        found: boolean;
        reason: string;
        guidance: string;
      };
      expect(unrecognized).toMatchObject({ found: false, reason: 'unrecognized_citation' });

      const unsupported = success(await invoke('https://example.org/legge')) as {
        found: boolean;
        reason: string;
        guidance: string;
      };
      expect(unsupported).toMatchObject({ found: false, reason: 'unsupported_identifier' });

      exchanges.push(['/ricerca/avanzata', page([])], ['/ricerca/avanzata', page([])]);
      const unknown = success(await invoke('L. 999/2026')) as {
        found: boolean;
        reason: string;
        guidance: string;
      };
      expect(unknown).toMatchObject({ found: false, reason: 'unknown_act' });
      expect(new Set([unrecognized.guidance, unsupported.guidance, unknown.guidance]).size).toBe(3);

      exchanges.push([
        '/ricerca/avanzata',
        page([row, { ...row, codiceRedazionale: '000G0011', dataGU: '2000-01-11' }]),
      ]);
      const ambiguous = success(await invoke('1/2000'));
      expect(ambiguous).toMatchObject({ candidates: expect.any(Array) });
      expect((ambiguous as { candidates: unknown[] }).candidates).toHaveLength(2);
      expect(ambiguous).not.toHaveProperty('reason');
    }
  });
});
