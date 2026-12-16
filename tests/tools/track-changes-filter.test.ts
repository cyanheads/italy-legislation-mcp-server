/** @fileoverview Change-feed filter contracts with a paced Normattiva transport. */
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { trackChangesTool } from '@/mcp-server/tools/definitions/track-changes.tool.js';
import { getNormattivaClient } from '@/services/normattiva/normattiva-client.js';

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

async function call(input: Record<string, unknown>, advanceMs = 20_000) {
  const [result] = await Promise.all([
    runToolContract(trackChangesTool, input),
    vi.advanceTimersByTimeAsync(advanceMs),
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

const incompleteWindowNotice =
  'Each act appears only at its latest change in each window read, so earlier changes may be omitted. Pass all_changes: true or query single-day windows to show the rest.';

function modifierNotFound(
  result: Result,
  lookupReason: 'unrecognized_citation' | 'unknown_act' | 'unsupported_identifier',
  expectedHint: string,
  forbiddenHint?: string,
) {
  failure(result, JsonRpcErrorCode.NotFound, 'modifier_not_found', expectedHint);
  expect(result.structuredContent).toMatchObject({
    error: {
      message: expect.stringContaining(lookupReason),
      data: { reason: 'modifier_not_found', lookup_reason: lookupReason },
    },
  });
  expect(text(result)).toContain(lookupReason);
  const { hint } = (result.structuredContent as { error: { data: { recovery: { hint: string } } } })
    .error.data.recovery;
  if (forbiddenHint) {
    expect(hint).not.toContain(forbiddenHint);
    expect(text(result)).not.toContain(forbiddenHint);
  }
  return hint;
}

it('keeps original ordering, paging, and modifier enrichment without a filter', async () => {
  exchanges.push([
    feed,
    page([row('24G90001', '2024-03-30', '24G90000'), row('24G90002', '2024-03-31', '24A90000')]),
  ]);
  const result = success(await call({ ...window, limit: 1 }));
  expect(result).not.toHaveProperty('modified_by');
  expect(result).not.toHaveProperty('all_changes');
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
    notices: [incompleteWindowNotice],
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
    [feed, page([])],
  );
  expect(success(await call({ ...window, modified_by }))).toMatchObject({
    changes: [],
    total: 0,
    notices: [expect.stringContaining('24G94044')],
  });
  expect(fetch).toHaveBeenCalledTimes(3);
  splitFeed();
  const result = success(await call({ ...splitWindow, modified_by, offset: 2 }));
  expect(result).toMatchObject({ changes: [], total: 2, offset: 2, notices: [] });
  expect(result).not.toHaveProperty('next_offset');
  expect(fetch).toHaveBeenCalledTimes(9);
});

it('refuses ambiguous and unresolved selectors before starting the change feed', async () => {
  exchanges.push([
    search,
    page([
      {
        codiceRedazionale: '22G00019',
        dataGU: '2022-02-22',
        denominazioneAtto: 'LEGGE COSTITUZIONALE',
        descrizioneAtto: 'LEGGE COSTITUZIONALE 11 febbraio 2022, n. 1',
        dataEmanazione: '2022-02-11',
      },
      {
        codiceRedazionale: '22G00002',
        dataGU: '2022-01-07',
        denominazioneAtto: 'DECRETO-LEGGE',
        descrizioneAtto: 'DECRETO-LEGGE 7 gennaio 2022, n. 1',
        dataEmanazione: '2022-01-07',
      },
    ]),
  ]);
  const ambiguous = await call({ from: '2022-01-01', to: '2022-01-31', modified_by: '1/2022' });
  failure(ambiguous, JsonRpcErrorCode.ValidationError, 'ambiguous_modifier', 'codice_redazionale');
  const message =
    'Several publications match the modifying act. Candidates: LEGGE COSTITUZIONALE 11 febbraio 2022, n. 1 (22G00019, 2022-02-22); DECRETO-LEGGE 7 gennaio 2022, n. 1 (22G00002, 2022-01-07).';
  expect(ambiguous.structuredContent).toMatchObject({ error: { message } });
  expect(
    (ambiguous.structuredContent as { error: { data: { candidates: unknown } } }).error.data
      .candidates,
  ).toEqual([
    {
      codice_redazionale: '22G00019',
      data_gu: '2022-02-22',
      label: 'LEGGE COSTITUZIONALE 11 febbraio 2022, n. 1',
    },
    {
      codice_redazionale: '22G00002',
      data_gu: '2022-01-07',
      label: 'DECRETO-LEGGE 7 gennaio 2022, n. 1',
    },
  ]);
  expect(text(ambiguous)).toContain(message);
  expect(feedBodies()).toEqual([]);
  modifierNotFound(
    await call({ ...window, modified_by: 'not an act' }),
    'unrecognized_citation',
    'italylaw_list_reference',
    'italylaw_search_acts',
  );
  const unsupportedHint = modifierNotFound(
    await call({ ...window, modified_by: 'https://example.com/act' }),
    'unsupported_identifier',
    'italylaw_list_reference',
  );
  expect(unsupportedHint).toContain('URN:NIR');
  expect(unsupportedHint).toContain('ELI');
  expect(unsupportedHint).toContain('Normattiva');
  expect(unsupportedHint).toContain('Gazzetta Ufficiale');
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
    { ...window, all_changes: false, limit: 1, offset: 0, modified_by },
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

const liveResolveL206 = {
  listaAtti: [
    {
      numeroAtto: '206',
      numeroAttoAlfanumerico: '206',
      dataGU: '2026-11-12',
      numeroGU: '264',
      codiceRedazionale: '26G00221',
      titoloAtto:
        '[Disposizioni in materia di giovani e  servizio  civile  universale  e deleghe al Governo per il riordino della materia. (26G00221)  ]',
      giornoProvvedimento: '29',
      meseProvvedimento: '10',
      meseProvvedimentoIta: 'ottobre',
      meseProvvedimentoEng: 'October',
      annoProvvedimento: '2026',
      numeroProvvedimento: '206',
      denominazioneAtto: 'LEGGE',
      numeroSupplemento: '0',
      tipoSupplemento: 'NO',
      suffissoArticoloSelezionato: 1,
      subArt1ArticoloSelezionato: 0,
      hlTitoli: null,
      hlArticoli: null,
      annoDataGU: '2026',
      dataGUStr: '12-11-2026',
      tipoSupplementoIt: '',
      tipoSupplementoEn: '',
      dataEmanazione: '2026-10-29T00:00:00Z',
      descrizioneAtto: 'LEGGE 29 ottobre 2026, n. 206',
      dataUltimaModifica: null,
      ultimiAttiModificanti: null,
    },
  ],
  facetMap: {
    anno_provvedimento: [{ codice: '2026', valore: 1, descrizione: '2026' }],
    codice_tipo_provvedimento: [{ codice: 'PLE', valore: 1, descrizione: 'LEGGE' }],
    descrizione_emettitore: [{ codice: '---', valore: 1, descrizione: 'STATO' }],
  },
  numeroPagine: 1,
  numeroAttiTrovati: 1,
  paginaCorrente: 1,
  numeroElementiPerPagina: 0,
  message: null,
  numeroFileRicerca: 0,
};

const liveRow19G00165Nov18 = {
  numeroAtto: '19',
  numeroAttoAlfanumerico: '160',
  dataGU: '2019-12-30',
  numeroGU: '304',
  codiceRedazionale: '19G00165',
  titoloAtto:
    "Bilancio di previsione dello Stato  per  l'anno  finanziario  2020  e bilancio pluriennale per il triennio 2020-2022. (19G00165)  ",
  giornoProvvedimento: '27',
  meseProvvedimento: '12',
  meseProvvedimentoIta: null,
  meseProvvedimentoEng: null,
  annoProvvedimento: '2019',
  numeroProvvedimento: '160',
  denominazioneAtto: 'LEGGE',
  numeroSupplemento: '45',
  tipoSupplemento: 'SO',
  suffissoArticoloSelezionato: 1,
  subArt1ArticoloSelezionato: 0,
  hlTitoli: null,
  hlArticoli: null,
  annoDataGU: '2019',
  dataGUStr: '30-12-2019',
  tipoSupplementoIt: ' - Suppl. Ordinario n. 45',
  tipoSupplementoEn: ' - Ordinary Suppl. n. 45',
  dataEmanazione: null,
  descrizioneAtto: 'LEGGE 27 dicembre 2019, n. 160',
  dataUltimaModifica: '2026-11-18',
  ultimiAttiModificanti: 'T-260202',
};

const liveAggiornatiNov12 = {
  listaAtti: [
    {
      ...liveRow19G00165Nov18,
      numeroAtto: '1',
      dataUltimaModifica: '2026-11-12',
      ultimiAttiModificanti: '26G00221',
    },
  ],
  facetMap: {},
  numeroPagine: 1,
  numeroAttiTrovati: 1,
  paginaCorrente: 1,
  numeroElementiPerPagina: 0,
  message: null,
  numeroFileRicerca: 0,
};

const liveRow26G00041Nov13 = {
  numeroAtto: '1',
  numeroAttoAlfanumerico: '21',
  dataGU: '2026-02-20',
  numeroGU: '42',
  codiceRedazionale: '26G00041',
  titoloAtto:
    "Misure urgenti per la riduzione del costo  dell'energia  elettrica  e del  gas  in  favore  delle  famiglie  e  delle   imprese,   per   la competitivita'  delle  imprese  e  per  la  decarbonizzazione   delle industrie, nonche' disposizioni urgenti  in  materia  di  risoluzione della saturazione virtuale delle reti elettriche  e  di  integrazione dei centri di elaborazione dati nel sistema elettrico. (26G00041)  ",
  giornoProvvedimento: '20',
  meseProvvedimento: '2',
  meseProvvedimentoIta: null,
  meseProvvedimentoEng: null,
  annoProvvedimento: '2026',
  numeroProvvedimento: '21',
  denominazioneAtto: 'DECRETO-LEGGE',
  numeroSupplemento: '0',
  tipoSupplemento: 'NO',
  suffissoArticoloSelezionato: 1,
  subArt1ArticoloSelezionato: 0,
  hlTitoli: null,
  hlArticoli: null,
  annoDataGU: '2026',
  dataGUStr: '20-02-2026',
  tipoSupplementoIt: '',
  tipoSupplementoEn: '',
  dataEmanazione: null,
  descrizioneAtto: 'DECRETO-LEGGE 20 febbraio 2026, n. 21',
  dataUltimaModifica: '2026-11-13',
  ultimiAttiModificanti: '26G00227',
};

const liveAggiornatiNov12To15 = {
  listaAtti: [
    liveRow26G00041Nov13,
    {
      ...liveAggiornatiNov12.listaAtti[0],
      numeroAtto: '2',
    },
    {
      numeroAtto: '3',
      numeroAttoAlfanumerico: '81',
      dataGU: '2015-06-24',
      numeroGU: '144',
      codiceRedazionale: '15G00095',
      titoloAtto:
        "Disciplina  organica  dei  contratti  di  lavoro  e  revisione  della normativa in tema di mansioni, a  norma  dell'articolo  1,  comma  7, della legge 10 dicembre 2014, n. 183. (15G00095)  ",
      giornoProvvedimento: '15',
      meseProvvedimento: '6',
      meseProvvedimentoIta: null,
      meseProvvedimentoEng: null,
      annoProvvedimento: '2015',
      numeroProvvedimento: '81',
      denominazioneAtto: 'DECRETO LEGISLATIVO',
      numeroSupplemento: '34',
      tipoSupplemento: 'SO',
      suffissoArticoloSelezionato: 1,
      subArt1ArticoloSelezionato: 0,
      hlTitoli: null,
      hlArticoli: null,
      annoDataGU: '2015',
      dataGUStr: '24-06-2015',
      tipoSupplementoIt: ' - Suppl. Ordinario n. 34',
      tipoSupplementoEn: ' - Ordinary Suppl. n. 34',
      dataEmanazione: null,
      descrizioneAtto: 'DECRETO LEGISLATIVO 15 giugno 2015, n. 81',
      dataUltimaModifica: '2026-11-14',
      ultimiAttiModificanti: '26G00224',
    },
  ],
  facetMap: {},
  numeroPagine: 1,
  numeroAttiTrovati: 3,
  paginaCorrente: 1,
  numeroElementiPerPagina: 0,
  message: null,
  numeroFileRicerca: 0,
};

const liveSearchL220Empty = {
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

const liveSearch220Dl = {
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

function feedBodies() {
  return fetch.mock.calls
    .filter(([url]) => String(url).endsWith(feed))
    .map(([, init]) => JSON.parse(String(init?.body)) as Record<string, string>);
}

it('uncovers earlier amendments hidden by later changes and skips quiet days', async () => {
  exchanges.push(
    [search, Response.json(liveResolveL206)],
    // [2026-11-12, 2026-11-18]: 19G00165 is masked by 2026-11-18 | T-260202
    [feed, page([liveRow19G00165Nov18])],
    // [2026-11-12, 2026-11-17]: 11-17..11-15 are quiet, maxDate jumps back to 2026-11-14
    [feed, Response.json(liveAggiornatiNov12To15)],
    // [2026-11-12, 2026-11-13]: maxDate is 2026-11-13
    [feed, page([liveRow26G00041Nov13])],
    // [2026-11-12, 2026-11-12]: single day terminates
    [feed, Response.json(liveAggiornatiNov12)],
  );
  const result = success(
    await call({ from: '2026-11-12', to: '2026-11-18', modified_by: 'L. 206/2026' }, 30_000),
  );
  expect(result).toMatchObject({
    from: '2026-11-12',
    to: '2026-11-18',
    modified_by: { codice_redazionale: '26G00221', data_gu: '2026-11-12' },
    total: 1,
    changes: [
      {
        act: { codice_redazionale: '19G00165', data_gu: '2019-12-30' },
        last_modified: '2026-11-12',
        modifiers: [
          {
            codice_redazionale: '26G00221',
            resolution: 'resolved',
            act: { codice_redazionale: '26G00221', data_gu: '2026-11-12' },
          },
        ],
      },
    ],
    notices: [],
  });
  expect(feedBodies()).toEqual([
    {
      dataInizioAggiornamento: '2026-11-11T23:00:00.000Z',
      dataFineAggiornamento: '2026-11-18T22:59:59.999Z',
    },
    {
      dataInizioAggiornamento: '2026-11-11T23:00:00.000Z',
      dataFineAggiornamento: '2026-11-17T22:59:59.999Z',
    },
    {
      dataInizioAggiornamento: '2026-11-11T23:00:00.000Z',
      dataFineAggiornamento: '2026-11-13T22:59:59.999Z',
    },
    {
      dataInizioAggiornamento: '2026-11-11T23:00:00.000Z',
      dataFineAggiornamento: '2026-11-12T22:59:59.999Z',
    },
  ]);
});

it('keeps multiple change dates for one act and decrements past out-of-range dates', async () => {
  exchanges.push(
    [search, Response.json(liveResolveL206)],
    // Out-of-range date 2026-11-25 (> end 2026-11-18) plus same act amended on 2026-11-18 by 26G00221
    [
      feed,
      page([
        { ...liveRow26G00041Nov13, dataUltimaModifica: '2026-11-25' },
        { ...liveRow19G00165Nov18, ultimiAttiModificanti: '26G00221' },
      ]),
    ],
    // Strictly decremented to 2026-11-17; returns 2026-11-12 match and terminates because maxDate === start
    [feed, Response.json(liveAggiornatiNov12)],
  );
  const result = success(
    await call({ from: '2026-11-12', to: '2026-11-18', modified_by: 'L. 206/2026' }),
  );
  expect(result).toMatchObject({
    total: 2,
    changes: [
      { act: { codice_redazionale: '19G00165' }, last_modified: '2026-11-18' },
      { act: { codice_redazionale: '19G00165' }, last_modified: '2026-11-12' },
    ],
  });
  expect(feedBodies()).toEqual([
    {
      dataInizioAggiornamento: '2026-11-11T23:00:00.000Z',
      dataFineAggiornamento: '2026-11-18T22:59:59.999Z',
    },
    {
      dataInizioAggiornamento: '2026-11-11T23:00:00.000Z',
      dataFineAggiornamento: '2026-11-17T22:59:59.999Z',
    },
  ]);
});

it('clamps filtered reads to the modifier GU date and short-circuits windows ending earlier', async () => {
  exchanges.push(
    [search, Response.json(liveResolveL206)],
    [feed, Response.json(liveAggiornatiNov12)],
  );
  const clamped = success(
    await call({ from: '2026-11-01', to: '2026-11-12', modified_by: 'L. 206/2026' }),
  );
  expect(clamped).toMatchObject({
    from: '2026-11-01',
    to: '2026-11-12',
    total: 1,
    changes: [{ act: { codice_redazionale: '19G00165' }, last_modified: '2026-11-12' }],
  });
  expect(feedBodies()).toEqual([
    {
      dataInizioAggiornamento: '2026-11-11T23:00:00.000Z',
      dataFineAggiornamento: '2026-11-12T22:59:59.999Z',
    },
  ]);

  fetch.mockClear();
  exchanges.push([search, Response.json(liveResolveL206)]);
  const beforeGu = success(
    await call({ from: '2026-11-01', to: '2026-11-11', modified_by: 'L. 206/2026' }),
  );
  expect(beforeGu).toMatchObject({
    from: '2026-11-01',
    to: '2026-11-11',
    modified_by: { codice_redazionale: '26G00221', data_gu: '2026-11-12' },
    changes: [],
    total: 0,
    notices: [expect.stringContaining('2026-11-12')],
  });
  expect(String((beforeGu as { notices: string[] }).notices[0])).toMatch(/ends before/i);
  expect(feedBodies()).toEqual([]);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('tailors filtered zero-hit notices when the window already covers the modifier GU date', async () => {
  exchanges.push(
    [search, Response.json(liveResolveL206)],
    [feed, page([liveRow26G00041Nov13])],
    [feed, page([])],
  );
  const covered = success(
    await call({ from: '2026-11-12', to: '2026-11-15', modified_by: 'L. 206/2026' }),
  );
  expect(covered).toMatchObject({
    changes: [],
    total: 0,
    notices: [expect.stringContaining('26G00221')],
  });
  const notice = String((covered as { notices: string[] }).notices[0]);
  expect(notice).not.toContain('Start the window at its Gazzetta Ufficiale publication date');
  expect(notice).toContain('italylaw_list_versions');
});

it('bisects overflowing sub-ranges inside the active-date scan', async () => {
  exchanges.push(
    [search, Response.json(liveResolveL206)],
    // [2026-11-12, 2026-11-16] overflows -> bisects into [11-12, 11-14] and [11-15, 11-16]
    [feed, Response.json({ code: 1502 }, { status: 422 })],
    // [2026-11-12, 2026-11-14]: 19G00165 hidden by 2026-11-14
    [feed, page([{ ...liveRow19G00165Nov18, dataUltimaModifica: '2026-11-14' }])],
    // backward step [2026-11-12, 2026-11-13]: quiet 11-13, reveals 19G00165 on 2026-11-12
    [feed, Response.json(liveAggiornatiNov12)],
    // right half [2026-11-15, 2026-11-16]: empty
    [feed, page([])],
  );
  const result = success(
    await call({ from: '2026-11-12', to: '2026-11-16', modified_by: 'L. 206/2026' }, 30_000),
  );
  expect(result).toMatchObject({
    total: 1,
    changes: [{ act: { codice_redazionale: '19G00165' }, last_modified: '2026-11-12' }],
  });
});

const romeDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' });

/** Answers each feed read by its Rome-day window: one covering an overflowing day gets the live 1502 refusal. */
function overflowFeed(days: string[]) {
  fetch.mockImplementation(async (url, init) => {
    if (String(url).endsWith(search)) return Response.json(liveResolveL206);
    const body = JSON.parse(String(init?.body)) as Record<string, string>;
    const start = romeDay.format(new Date(String(body.dataInizioAggiornamento)));
    const end = romeDay.format(new Date(String(body.dataFineAggiornamento)));
    return days.some((day) => start <= day && day <= end)
      ? Response.json(
          { message: 'Numero di atti superiore al limite', code: '1502' },
          { status: 400 },
        )
      : page([]);
  });
}

it.each([
  {
    name: 'the whole window is the day',
    input: { from: '2025-04-24', to: '2025-04-24' },
    overflowing: ['2025-04-24'],
    day: '2025-04-24',
    offers: [],
    never: ['from 2025-04-25', 'to 2025-04-23'],
  },
  {
    name: 'the day starts the window',
    input: { from: '2025-04-24', to: '2025-04-27' },
    overflowing: ['2025-04-24'],
    day: '2025-04-24',
    offers: ['from 2025-04-25 and to 2025-04-27'],
    never: ['to 2025-04-23'],
  },
  {
    name: 'the day ends the window',
    input: { from: '2025-04-21', to: '2025-04-24' },
    overflowing: ['2025-04-24'],
    day: '2025-04-24',
    offers: ['from 2025-04-21 and to 2025-04-23'],
    never: ['from 2025-04-25'],
  },
  {
    name: 'the day sits inside a multi-year window',
    input: { from: '2024-09-25', to: '2026-12-06' },
    overflowing: ['2025-04-24'],
    day: '2025-04-24',
    offers: ['from 2024-09-25 and to 2025-04-23', 'from 2025-04-25 and to 2026-12-06'],
    never: [],
  },
  {
    name: 'the day opens a later calendar year of the window',
    input: { from: '2024-12-30', to: '2025-01-02' },
    overflowing: ['2025-01-01'],
    day: '2025-01-01',
    offers: ['from 2024-12-30 and to 2024-12-31', 'from 2025-01-02 and to 2025-01-02'],
    never: [],
  },
  {
    name: 'two days overflow',
    input: { from: '2025-04-20', to: '2025-04-28' },
    overflowing: ['2025-04-26', '2025-04-22'],
    day: '2025-04-22',
    offers: ['from 2025-04-20 and to 2025-04-21', 'from 2025-04-23 and to 2025-04-28'],
    never: [],
  },
  {
    name: 'the modifier publication day starts the read',
    input: { from: '2026-11-01', to: '2026-11-14', modified_by: 'L. 206/2026' },
    overflowing: ['2026-11-12'],
    day: '2026-11-12',
    offers: ['from 2026-11-13 and to 2026-11-14'],
    never: ['to 2026-11-11'],
  },
  {
    name: 'the day sits inside a modifier window',
    input: { from: '2026-11-12', to: '2026-11-16', modified_by: 'L. 206/2026' },
    overflowing: ['2026-11-14'],
    day: '2026-11-14',
    offers: ['from 2026-11-12 and to 2026-11-13', 'from 2026-11-15 and to 2026-11-16'],
    never: [],
  },
])(
  'names the overflowing day and the windows that skip it when $name',
  async ({ input, overflowing, day, offers, never }) => {
    overflowFeed(overflowing);
    try {
      const result = await call(input, 60_000);
      expect(result.isError).toBe(true);
      const { error } = result.structuredContent as {
        error: { message: string; data: { recovery: { hint: string } } };
      };
      expect(error).toMatchObject({
        code: JsonRpcErrorCode.ValidationError,
        data: { reason: 'change_window_overflow', day },
      });
      expect(error.message).toContain(day);
      const { hint } = error.data.recovery;
      expect(hint).toContain('italylaw_list_versions');
      for (const window of offers) expect(hint).toContain(window);
      for (const window of never) expect(hint).not.toContain(window);
      if (!offers.length) expect(hint).not.toMatch(/\bfrom \d/);
      for (const part of [day, 'change_window_overflow', ...offers])
        expect(text(result)).toContain(part);
      expect(text(result)).toContain(error.message);
      expect(text(result)).toContain(hint);
    } finally {
      fetch.mockReset();
    }
  },
);

it('fails with change_window_too_expensive when the deadline expires mid-backward-scan', async () => {
  const deadline = new AbortController();
  const originalTimeout = AbortSignal.timeout;
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) =>
    ms === 50_000 ? deadline.signal : originalTimeout(ms),
  );
  fetch
    .mockImplementationOnce(async () => Response.json(liveResolveL206))
    .mockImplementationOnce(async () => page([liveRow19G00165Nov18]))
    .mockImplementationOnce(async () => {
      deadline.abort(new DOMException('Deadline reached.', 'TimeoutError'));
      return Response.json(liveAggiornatiNov12);
    });
  failure(
    await call({ from: '2026-11-12', to: '2026-11-18', modified_by: 'L. 206/2026' }),
    JsonRpcErrorCode.Timeout,
    'change_window_too_expensive',
    'smaller windows',
  );
  expect(fetch).toHaveBeenCalledTimes(3);
});

it('returns modifier_type_mismatch with verified candidates on a cited-type mismatch', async () => {
  exchanges.push(
    [search, Response.json(liveSearchL220Empty)],
    [search, Response.json(liveSearch220Dl)],
  );
  const single = await call({ from: '2026-11-30', to: '2026-12-03', modified_by: 'L. 220/2026' });
  failure(single, JsonRpcErrorCode.ValidationError, 'modifier_type_mismatch', 'codice_redazionale');
  expect(single.structuredContent).toMatchObject({
    error: {
      data: {
        reason: 'modifier_type_mismatch',
        candidates: [
          {
            codice_redazionale: '26G00244',
            data_gu: '2026-11-30',
            label: 'DECRETO-LEGGE 30 novembre 2026, n. 220',
          },
        ],
      },
    },
  });
  expect(text(single)).toContain('26G00244');
  expect(text(single)).toContain('2026-11-30');
  expect(text(single)).toContain('DECRETO-LEGGE 30 novembre 2026, n. 220');
  expect(text(single)).toContain('data_gu');
  expect(feedBodies()).toEqual([]);
  expect(fetch).toHaveBeenCalledTimes(2);

  fetch.mockClear();
  const secondCandidate = {
    ...liveSearch220Dl.listaAtti[0],
    codiceRedazionale: '26G00245',
    dataGU: '2026-12-01',
    denominazioneAtto: 'DECRETO LEGISLATIVO',
    descrizioneAtto: 'DECRETO LEGISLATIVO 30 novembre 2026, n. 220',
  };
  exchanges.push(
    [search, Response.json(liveSearchL220Empty)],
    [search, page([liveSearch220Dl.listaAtti[0], secondCandidate])],
  );
  const multiple = await call({
    from: '2026-11-30',
    to: '2026-12-03',
    modified_by: 'L. 220/2026',
  });
  failure(
    multiple,
    JsonRpcErrorCode.ValidationError,
    'modifier_type_mismatch',
    'codice_redazionale',
  );
  expect(multiple.structuredContent).toMatchObject({
    error: {
      data: {
        reason: 'modifier_type_mismatch',
        candidates: [
          {
            codice_redazionale: '26G00244',
            data_gu: '2026-11-30',
            label: 'DECRETO-LEGGE 30 novembre 2026, n. 220',
          },
          {
            codice_redazionale: '26G00245',
            data_gu: '2026-12-01',
            label: 'DECRETO LEGISLATIVO 30 novembre 2026, n. 220',
          },
        ],
      },
    },
  });
  expect(text(multiple)).toContain('26G00244');
  expect(text(multiple)).toContain('26G00245');
  expect(text(multiple)).toContain('DECRETO LEGISLATIVO 30 novembre 2026, n. 220');
  expect(multiple.structuredContent).toMatchObject({
    error: {
      message:
        'The modifying act type does not match the verified number and year. Candidates: DECRETO-LEGGE 30 novembre 2026, n. 220 (26G00244, 2026-11-30); DECRETO LEGISLATIVO 30 novembre 2026, n. 220 (26G00245, 2026-12-01).',
    },
  });
  expect(feedBodies()).toEqual([]);

  fetch.mockClear();
  exchanges.push(
    [search, Response.json(liveSearchL220Empty)],
    [search, Response.json(liveSearchL220Empty)],
  );
  modifierNotFound(
    await call({ from: '2026-11-30', to: '2026-12-03', modified_by: 'L. 220/2026' }),
    'unknown_act',
    'italylaw_search_acts',
    'italylaw_list_reference',
  );
  expect(feedBodies()).toEqual([]);
});

const liveRow22G00211Dec09 = {
  numeroAtto: '10',
  numeroAttoAlfanumerico: '197',
  dataGU: '2022-12-29',
  numeroGU: '303',
  codiceRedazionale: '22G00211',
  titoloAtto:
    "Bilancio di previsione dello Stato  per  l'anno  finanziario  2023  e bilancio pluriennale per il triennio 2023-2025. (22G00211)  ",
  giornoProvvedimento: '29',
  meseProvvedimento: '12',
  meseProvvedimentoIta: null,
  meseProvvedimentoEng: null,
  annoProvvedimento: '2022',
  numeroProvvedimento: '197',
  denominazioneAtto: 'LEGGE',
  numeroSupplemento: '43',
  tipoSupplemento: 'SO',
  suffissoArticoloSelezionato: 1,
  subArt1ArticoloSelezionato: 0,
  hlTitoli: null,
  hlArticoli: null,
  annoDataGU: '2022',
  dataGUStr: '29-12-2022',
  tipoSupplementoIt: ' - Suppl. Ordinario n. 43',
  tipoSupplementoEn: ' - Ordinary Suppl. n. 43',
  dataEmanazione: null,
  descrizioneAtto: 'LEGGE 29 dicembre 2022, n. 197',
  dataUltimaModifica: '2026-12-09',
  ultimiAttiModificanti: '26G00246',
};

const liveRow22G00211Dec01 = {
  ...liveRow22G00211Dec09,
  numeroAtto: '7',
  dataUltimaModifica: '2026-12-01',
  ultimiAttiModificanti: '26G00243',
};

const liveRow16G00010Nov18 = {
  numeroAtto: '2',
  numeroAttoAlfanumerico: '7',
  dataGU: '2016-01-22',
  numeroGU: '17',
  codiceRedazionale: '16G00010',
  titoloAtto:
    "Disposizioni in materia di abrogazione di  reati  e  introduzione  di illeciti con sanzioni pecuniarie civili,  a  norma  dell'articolo  2, comma 3, della legge 28 aprile 2014, n. 67. (16G00010)  ",
  giornoProvvedimento: '15',
  meseProvvedimento: '1',
  meseProvvedimentoIta: null,
  meseProvvedimentoEng: null,
  annoProvvedimento: '2016',
  numeroProvvedimento: '7',
  denominazioneAtto: 'DECRETO LEGISLATIVO',
  numeroSupplemento: '0',
  tipoSupplemento: 'NO',
  suffissoArticoloSelezionato: 1,
  subArt1ArticoloSelezionato: 0,
  hlTitoli: null,
  hlArticoli: null,
  annoDataGU: '2016',
  dataGUStr: '22-01-2016',
  tipoSupplementoIt: '',
  tipoSupplementoEn: '',
  dataEmanazione: null,
  descrizioneAtto: 'DECRETO LEGISLATIVO 15 gennaio 2016, n. 7',
  dataUltimaModifica: '2026-11-18',
  ultimiAttiModificanti: 'T-260196',
};

const liveRow030U1398Nov29 = {
  numeroAtto: '7',
  numeroAttoAlfanumerico: '1398',
  dataGU: '1930-10-26',
  numeroGU: '251',
  codiceRedazionale: '030U1398',
  titoloAtto: 'Approvazione del testo definitivo del Codice Penale. (030U1398) ',
  giornoProvvedimento: '19',
  meseProvvedimento: '10',
  meseProvvedimentoIta: null,
  meseProvvedimentoEng: null,
  annoProvvedimento: '1930',
  numeroProvvedimento: '1398',
  denominazioneAtto: 'REGIO DECRETO',
  numeroSupplemento: '0',
  tipoSupplemento: 'NO',
  suffissoArticoloSelezionato: 1,
  subArt1ArticoloSelezionato: 0,
  hlTitoli: null,
  hlArticoli: null,
  annoDataGU: '1930',
  dataGUStr: '26-10-1930',
  tipoSupplementoIt: '',
  tipoSupplementoEn: '',
  dataEmanazione: null,
  descrizioneAtto: 'REGIO DECRETO 19 ottobre 1930, n. 1398',
  dataUltimaModifica: '2000-11-29',
  ultimiAttiModificanti: '00C13230',
};

const nativeTimeout = AbortSignal.timeout.bind(AbortSignal);
function stubDeadline() {
  const deadline = new AbortController();
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) =>
    ms === 50_000 ? deadline.signal : nativeTimeout(ms),
  );
  return deadline;
}

it('documents all_changes cost and latest-change behavior in tool descriptions', () => {
  expect(trackChangesTool.input.shape.all_changes.description).toBe(
    'Return every change date of each act, not only its latest one in the window. Costs one upstream request per date with changes (plus one trailing check per calendar year whose earliest change is after its start), at least 2.5 seconds apart, and every page repeats the scan, so raise limit rather than paging. At most about 20 active dates fit the 50-second budget (shared with modifier lookups); beyond that the call fails with change_window_too_expensive and the window must be split.',
  );
  expect(trackChangesTool.description).toContain('all_changes: true');
  expect(trackChangesTool.description).toContain('latest change in each window read');
  expect(trackChangesTool.description).toContain('Constitutional Court');
  expect(trackChangesTool.description).toContain('Gazzetta notice codes');
  expect(trackChangesTool.description).toContain('italylaw_list_versions');
  expect(trackChangesTool.output.shape.total.description).toContain('latest change per act');
  expect(trackChangesTool.output.shape.changes.element.shape.last_modified.description).toContain(
    'latest change in each window read',
  );
  expect(trackChangesTool.output.shape).not.toHaveProperty('all_changes');
});

it('scans backward by active date when all_changes is true, deduplicates, and uncovers earlier rows', async () => {
  const otherDec01 = row('24G92001', '2026-12-01', '26A90001');
  exchanges.push(
    // [2026-12-01, 2026-12-14]: maxDate 2026-12-09 hides 22G00211's 2026-12-01 change
    [feed, page([liveRow22G00211Dec09, otherDec01])],
    // [2026-12-01, 2026-12-08]: skips quiet 12-02..12-08, returns 12-01 and terminates (maxDate === start)
    [feed, page([liveRow22G00211Dec01, { ...otherDec01, ultimiAttiModificanti: '26A90002' }])],
    [search, page([row('26G00246', '2026-12-09', '', 246)])],
    [search, page([row('26G00243', '2026-12-01', '', 243)])],
  );
  const result = success(
    await call({ from: '2026-12-01', to: '2026-12-14', all_changes: true, limit: 10 }, 25_000),
  );
  expect(result).not.toHaveProperty('all_changes');
  expect(result).toMatchObject({
    from: '2026-12-01',
    to: '2026-12-14',
    total: 3,
    notices: [],
    changes: [
      {
        act: { codice_redazionale: '22G00211' },
        last_modified: '2026-12-09',
        modifiers: [{ codice_redazionale: '26G00246', resolution: 'resolved' }],
      },
      {
        act: { codice_redazionale: '24G92001' },
        last_modified: '2026-12-01',
        modifiers: [
          { codice_redazionale: '26A90001', resolution: 'notice_code' },
          { codice_redazionale: '26A90002', resolution: 'notice_code' },
        ],
      },
      {
        act: { codice_redazionale: '22G00211' },
        last_modified: '2026-12-01',
        modifiers: [{ codice_redazionale: '26G00243', resolution: 'resolved' }],
      },
    ],
  });
  expect(feedBodies()).toEqual([
    {
      dataInizioAggiornamento: '2026-11-30T23:00:00.000Z',
      dataFineAggiornamento: '2026-12-14T22:59:59.999Z',
    },
    {
      dataInizioAggiornamento: '2026-11-30T23:00:00.000Z',
      dataFineAggiornamento: '2026-12-08T22:59:59.999Z',
    },
  ]);
});

it('handles all_changes with quiet start, calendar-year split, 1502 bisection, and invalid type', async () => {
  exchanges.push(
    // 2025 year chunk [2025-12-30, 2025-12-31]: earliest change is 12-31, needs 1 trailing check [12-30, 12-30]
    [feed, page([row('24G92010', '2025-12-31', '25A90001')])],
    [feed, page([])],
    // 2026 year chunk [2026-01-01, 2026-01-02]: 1502 bisects into [01-01, 01-01] and [01-02, 01-02]
    [feed, Response.json({ code: 1502 }, { status: 422 })],
    [feed, page([row('24G92010', '2026-01-01', '26A90003')])],
    [feed, page([row('24G92010', '2026-01-02', '26A90004')])],
  );
  const result = success(
    await call({ from: '2025-12-30', to: '2026-01-02', all_changes: true }, 25_000),
  );
  expect(result).toMatchObject({
    total: 3,
    notices: [],
    changes: [
      { last_modified: '2026-01-02' },
      { last_modified: '2026-01-01' },
      { last_modified: '2025-12-31' },
    ],
  });
  expect(feedBodies()).toHaveLength(5);

  failure(
    await call({ ...window, all_changes: 'maybe' }),
    JsonRpcErrorCode.InvalidParams,
    'invalid_arguments',
    'all_changes',
  );
  expect(trackChangesTool.input.safeParse({ ...window, all_changes: 'false' }).success).toBe(false);
  expect(fetch).toHaveBeenCalledTimes(5);
});

it('emits or omits the incomplete-window notice across single-day, default 7-day, past-end, empty, and filtered calls', async () => {
  // Single-day with all_changes: true and false -> 1 pass each, no notice
  for (const all_changes of [true, false]) {
    fetch.mockClear();
    exchanges.push([feed, page([row('24G92020', '2026-12-01', '26A90010')])]);
    const single = success(await call({ from: '2026-12-01', to: '2026-12-01', all_changes }));
    expect(single).toMatchObject({ total: 1, notices: [] });
    expect(fetch).toHaveBeenCalledTimes(1);
  }

  // Default 7-day window (from/to omitted) with total > 0 -> emits incomplete-window notice
  fetch.mockClear();
  const today = romeDay.format(new Date());
  exchanges.push([feed, page([row('24G92021', today, '27A90001')])]);
  const defaultWindow = success(await call({}));
  expect(defaultWindow).toMatchObject({ to: today, total: 1, notices: [incompleteWindowNotice] });
  expect((defaultWindow as { from: string }).from < today).toBe(true);

  // Past-end page (offset >= total) with all_changes: false -> still emits incomplete-window notice
  fetch.mockClear();
  exchanges.push([feed, page([row('24G92022', '2026-12-01', '26A90011')])]);
  const pastEnd = success(
    await call({ from: '2026-12-01', to: '2026-12-02', all_changes: false, offset: 5 }),
  );
  expect(pastEnd).toMatchObject({
    changes: [],
    total: 1,
    offset: 5,
    notices: [incompleteWindowNotice],
  });

  // Multi-day zero-hit window -> only zero-change notice, never incomplete-window notice
  for (const all_changes of [false, true]) {
    fetch.mockClear();
    exchanges.push([feed, page([])]);
    const empty = success(await call({ from: '2026-12-01', to: '2026-12-05', all_changes }));
    expect(empty).toMatchObject({
      changes: [],
      total: 0,
      notices: [expect.stringContaining('No consolidated-text changes')],
    });
    expect((empty as { notices: string[] }).notices).toHaveLength(1);
  }

  // all_changes: true with modified_by -> identical feed requests (no extra pass), no notice
  fetch.mockClear();
  exchanges.push(
    [search, Response.json(liveResolveL206)],
    [feed, page([liveRow19G00165Nov18])],
    [feed, Response.json(liveAggiornatiNov12)],
  );
  const filtered = success(
    await call(
      { from: '2026-11-12', to: '2026-11-18', modified_by: 'L. 206/2026', all_changes: true },
      20_000,
    ),
  );
  expect(filtered).toMatchObject({ total: 1, notices: [] });
  expect(feedBodies()).toEqual([
    {
      dataInizioAggiornamento: '2026-11-11T23:00:00.000Z',
      dataFineAggiornamento: '2026-11-18T22:59:59.999Z',
    },
    {
      dataInizioAggiornamento: '2026-11-11T23:00:00.000Z',
      dataFineAggiornamento: '2026-11-17T22:59:59.999Z',
    },
  ]);
});

it('fails with change_window_too_expensive when the deadline expires mid-scan under all_changes', async () => {
  const deadline = stubDeadline();
  fetch
    .mockImplementationOnce(async () => page([liveRow22G00211Dec09]))
    .mockImplementationOnce(async () => {
      deadline.abort(new DOMException('Deadline reached.', 'TimeoutError'));
      return page([liveRow22G00211Dec01]);
    });
  failure(
    await call({ from: '2026-12-01', to: '2026-12-14', all_changes: true }),
    JsonRpcErrorCode.Timeout,
    'change_window_too_expensive',
    'smaller windows',
  );
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('parses valid T-YYNNNN Constitutional Court rulings without searches and leaves invalid/legacy codes unresolved', async () => {
  exchanges.push([
    feed,
    page([
      {
        ...liveRow16G00010Nov18,
        ultimiAttiModificanti:
          'T-260196 T-260001 t-260196 T-260000 T-26196 T-2601960 T260196 T-990123 00C13230 099C0340 000C1340',
      },
      { ...liveRow030U1398Nov29, dataUltimaModifica: '2026-11-18' },
    ]),
  ]);
  const result = success(await call({ from: '2026-11-18', to: '2026-11-18' }));
  expect(fetch).toHaveBeenCalledTimes(1);
  const { changes } = trackChangesTool.output.parse(result);
  expect(changes[0]?.modifiers).toEqual([
    {
      codice_redazionale: 'T-260196',
      resolution: 'constitutional_court',
      ruling: { number: '196', year: 2026, label: 'Corte costituzionale, n. 196/2026' },
    },
    {
      codice_redazionale: 'T-260001',
      resolution: 'constitutional_court',
      ruling: { number: '1', year: 2026, label: 'Corte costituzionale, n. 1/2026' },
    },
    {
      codice_redazionale: 't-260196',
      resolution: 'constitutional_court',
      ruling: { number: '196', year: 2026, label: 'Corte costituzionale, n. 196/2026' },
    },
    { codice_redazionale: 'T-260000', resolution: 'unresolved' },
    { codice_redazionale: 'T-26196', resolution: 'unresolved' },
    { codice_redazionale: 'T-2601960', resolution: 'unresolved' },
    { codice_redazionale: 'T260196', resolution: 'unresolved' },
    { codice_redazionale: 'T-990123', resolution: 'unresolved' },
    { codice_redazionale: '00C13230', resolution: 'unresolved' },
    { codice_redazionale: '099C0340', resolution: 'unresolved' },
    { codice_redazionale: '000C1340', resolution: 'unresolved' },
  ]);
  for (const mod of changes[0]?.modifiers ?? []) {
    if (mod.resolution !== 'constitutional_court') expect(mod).not.toHaveProperty('ruling');
  }
  expect(changes[1]?.modifiers).toEqual([
    { codice_redazionale: '00C13230', resolution: 'unresolved' },
  ]);

  // Prior-year ruling on a later change date and 2000/1999 boundary (T-230120 on 2023-06-21, T-000001)
  exchanges.push([feed, page([row('030U1398', '2023-06-21', 'T-230120 T-000001')])]);
  const hist = trackChangesTool.output.parse(
    success(await call({ from: '2023-06-21', to: '2023-06-21' })),
  );
  expect(hist.changes[0]?.modifiers).toEqual([
    {
      codice_redazionale: 'T-230120',
      resolution: 'constitutional_court',
      ruling: { number: '120', year: 2023, label: 'Corte costituzionale, n. 120/2023' },
    },
    {
      codice_redazionale: 'T-000001',
      resolution: 'constitutional_court',
      ruling: { number: '1', year: 2000, label: 'Corte costituzionale, n. 1/2000' },
    },
  ]);
  exchanges.push([feed, page([row('030U1398', '1999-12-31', 'T-000001')])]);
  const pre2000 = trackChangesTool.output.parse(
    success(await call({ from: '1999-12-31', to: '1999-12-31' })),
  );
  expect(pre2000.changes[0]?.modifiers).toEqual([
    { codice_redazionale: 'T-000001', resolution: 'unresolved' },
  ]);
  expect(fetch).toHaveBeenCalledTimes(3);
});

it('evaluates T- codes per row year without caching across rows or calls', async () => {
  // Same call spanning 2025-12-31 and 2026-01-07 (2026-01-07 is enriched first due to descending sort)
  exchanges.push(
    [feed, page([row('24G92030', '2025-12-31', 'T-260196')])],
    [feed, page([row('24G92031', '2026-01-07', 'T-260196')])],
  );
  const crossYear = trackChangesTool.output.parse(
    success(await call({ from: '2025-12-31', to: '2026-01-07', all_changes: false })),
  );
  expect(crossYear.changes[0]?.modifiers).toEqual([
    {
      codice_redazionale: 'T-260196',
      resolution: 'constitutional_court',
      ruling: { number: '196', year: 2026, label: 'Corte costituzionale, n. 196/2026' },
    },
  ]);
  expect(crossYear.changes[1]?.modifiers).toEqual([
    { codice_redazionale: 'T-260196', resolution: 'unresolved' },
  ]);
  expect(crossYear.changes[1]?.modifiers[0]).not.toHaveProperty('ruling');

  // Reverse order across calls: 2025-12-31 unresolved must not mask 2026-01-07 constitutional_court
  exchanges.push([feed, page([row('24G92032', '2025-12-31', 'T-260195')])]);
  const earlier = trackChangesTool.output.parse(
    success(await call({ from: '2025-12-31', to: '2025-12-31' })),
  );
  expect(earlier.changes[0]?.modifiers).toEqual([
    { codice_redazionale: 'T-260195', resolution: 'unresolved' },
  ]);
  exchanges.push([feed, page([row('24G92033', '2026-01-07', 'T-260195')])]);
  const later = trackChangesTool.output.parse(
    success(await call({ from: '2026-01-07', to: '2026-01-07' })),
  );
  expect(later.changes[0]?.modifiers).toEqual([
    {
      codice_redazionale: 'T-260195',
      resolution: 'constitutional_court',
      ruling: { number: '195', year: 2026, label: 'Corte costituzionale, n. 195/2026' },
    },
  ]);
});

it('parses T- codes sharing a row with modified_by and rejects T- codes as modified_by', async () => {
  exchanges.push(
    [search, Response.json(liveResolveL206)],
    [feed, page([{ ...liveRow16G00010Nov18, ultimiAttiModificanti: '26G00221 T-260196' }])],
  );
  const result = trackChangesTool.output.parse(
    success(await call({ from: '2026-11-18', to: '2026-11-18', modified_by: 'L. 206/2026' })),
  );
  expect(result.changes[0]?.modifiers).toEqual([
    expect.objectContaining({ codice_redazionale: '26G00221', resolution: 'resolved' }),
    {
      codice_redazionale: 'T-260196',
      resolution: 'constitutional_court',
      ruling: { number: '196', year: 2026, label: 'Corte costituzionale, n. 196/2026' },
    },
  ]);
  expect(result.changes[0]?.modifiers[0]).not.toHaveProperty('ruling');
  expect(fetch).toHaveBeenCalledTimes(2);

  fetch.mockClear();
  modifierNotFound(
    await call({ from: '2026-11-18', to: '2026-11-18', modified_by: 'T-260196' }),
    'unrecognized_citation',
    'italylaw_list_reference',
    'italylaw_search_acts',
  );
  expect(fetch).not.toHaveBeenCalled();
});

it('classifies non-network and cached G modifiers after deadline expiry, degrades uncached G, and honors caller abort', async () => {
  // Warm cache for 26G91001
  exchanges.push(
    [feed, page([row('24G92040', '2026-11-18', '26G91001')])],
    [search, page([row('26G91001', '2026-11-18', '', 91001)])],
  );
  const warmed = trackChangesTool.output.parse(
    success(await call({ from: '2026-11-18', to: '2026-11-18' })),
  );
  expect(warmed.changes[0]?.modifiers[0]?.resolution).toBe('resolved');

  // Deadline expires immediately after feed read: only non-network + cached G codes -> no unavailability notice
  fetch.mockClear();
  const deadlineNoNotice = stubDeadline();
  const client = getNormattivaClient();
  const realChanges = client.changes.bind(client);
  vi.spyOn(client, 'changes').mockImplementationOnce(async (range, sig) => {
    const data = await realChanges(range, sig);
    deadlineNoNotice.abort(new DOMException('Deadline reached.', 'TimeoutError'));
    return data;
  });
  exchanges.push([
    feed,
    page([row('24G92041', '2026-11-18', 'T-260196 26A91001 00C13230 26g91001')]),
  ]);
  const allLocal = trackChangesTool.output.parse(
    success(await call({ from: '2026-11-18', to: '2026-11-18' })),
  );
  expect(allLocal.changes[0]?.modifiers).toEqual([
    {
      codice_redazionale: 'T-260196',
      resolution: 'constitutional_court',
      ruling: { number: '196', year: 2026, label: 'Corte costituzionale, n. 196/2026' },
    },
    { codice_redazionale: '26A91001', resolution: 'notice_code' },
    { codice_redazionale: '00C13230', resolution: 'unresolved' },
    expect.objectContaining({ codice_redazionale: '26g91001', resolution: 'resolved' }),
  ]);
  expect(allLocal.notices).toEqual([]);
  expect(fetch).toHaveBeenCalledTimes(1);

  // Deadline expires mid-search on uncached 26G91002 -> uncached codes degrade, non-network + cached survive
  fetch.mockClear();
  const deadlineWithMiss = stubDeadline();
  fetch
    .mockImplementationOnce(async () =>
      page([
        row('24G92042', '2026-11-18', '26G91002 T-260196 26A91001 00C13230 26G91001 26G91003'),
      ]),
    )
    .mockImplementationOnce(async () => {
      deadlineWithMiss.abort(new DOMException('Deadline reached.', 'TimeoutError'));
      return page([]);
    });
  const mixed = trackChangesTool.output.parse(
    success(await call({ from: '2026-11-18', to: '2026-11-18' })),
  );
  expect(mixed.changes[0]?.modifiers).toEqual([
    { codice_redazionale: '26G91002', resolution: 'temporarily_unavailable' },
    {
      codice_redazionale: 'T-260196',
      resolution: 'constitutional_court',
      ruling: { number: '196', year: 2026, label: 'Corte costituzionale, n. 196/2026' },
    },
    { codice_redazionale: '26A91001', resolution: 'notice_code' },
    { codice_redazionale: '00C13230', resolution: 'unresolved' },
    expect.objectContaining({ codice_redazionale: '26G91001', resolution: 'resolved' }),
    { codice_redazionale: '26G91003', resolution: 'temporarily_unavailable' },
  ]);
  expect(mixed.changes[0]?.modifiers[0]).not.toHaveProperty('ruling');
  expect(mixed.notices).toEqual([
    'Some modifier lookups were unavailable. The reported codes are preserved.',
  ]);
  expect(fetch).toHaveBeenCalledTimes(2);

  // Caller abort still rejects during modifier enrichment (even when deadline is also aborted)
  fetch.mockClear();
  const deadlineBoth = stubDeadline();
  const caller = new AbortController();
  const abortReason = new DOMException('Caller cancelled.', 'AbortError');
  fetch
    .mockImplementationOnce(async () => page([row('24G92043', '2026-11-18', '26G91004 T-260196')]))
    .mockImplementationOnce(async () => {
      deadlineBoth.abort(new DOMException('Deadline reached.', 'TimeoutError'));
      caller.abort(abortReason);
      return page([]);
    });
  const cancelled = trackChangesTool.handler(
    { from: '2026-11-18', to: '2026-11-18', all_changes: false, limit: 25, offset: 0 },
    createMockContext({ signal: caller.signal, errors: trackChangesTool.errors }),
  );
  await Promise.all([
    expect(cancelled).rejects.toBe(abortReason),
    vi.advanceTimersByTimeAsync(20_000),
  ]);
});

it('keys the G-code modifier cache case-insensitively while preserving verbatim row casing', async () => {
  // Advance past the 24h modifier cache TTL so 26G00246 is uncached even after earlier tests
  vi.setSystemTime(Date.now() + 86_401_000);
  exchanges.push(
    [
      feed,
      page([
        row('24G92050', '2026-12-09', '26g00246 26g91047'),
        row('24G92051', '2026-12-09', '26G00246 26G91047'),
      ]),
    ],
    [search, page([row('26G00246', '2026-12-09', '', 246)])],
    [search, page([])],
  );
  const result = trackChangesTool.output.parse(
    success(await call({ from: '2026-12-09', to: '2026-12-09' })),
  );
  expect(result.changes[0]?.modifiers).toEqual([
    expect.objectContaining({
      codice_redazionale: '26g00246',
      resolution: 'resolved',
      act: expect.objectContaining({ codice_redazionale: '26G00246' }),
    }),
    { codice_redazionale: '26g91047', resolution: 'unresolved' },
  ]);
  expect(result.changes[1]?.modifiers).toEqual([
    expect.objectContaining({
      codice_redazionale: '26G00246',
      resolution: 'resolved',
      act: expect.objectContaining({ codice_redazionale: '26G00246' }),
    }),
    { codice_redazionale: '26G91047', resolution: 'unresolved' },
  ]);
  const searches = fetch.mock.calls.filter(([url]) => String(url).endsWith(search));
  expect(searches).toHaveLength(2);
});
