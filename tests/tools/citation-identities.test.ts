/** @fileoverview Wire regressions for Italian statutory identities and citation selectors. */

import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { getActTool } from '@/mcp-server/tools/definitions/get-act.tool.js';
import { getProvisionTool } from '@/mcp-server/tools/definitions/get-provision.tool.js';
import { listReferenceTool } from '@/mcp-server/tools/definitions/list-reference.tool.js';
import { lookupCitationTool } from '@/mcp-server/tools/definitions/lookup-citation.tool.js';
import { resolveAct } from '@/services/normattiva/discovery-service.js';

beforeAll(() => {
  vi.useFakeTimers();
});
afterEach(() => vi.unstubAllGlobals());
afterAll(() => vi.useRealTimers());

async function advance<T>(call: Promise<T>): Promise<T> {
  const [result] = await Promise.all([call, vi.advanceTimersByTimeAsync(15_000)]);
  return result;
}

function page(listaAtti: object[]) {
  return Response.json({ numeroAttiTrovati: listaAtti.length, listaAtti });
}

const constitution = {
  codiceRedazionale: '047U0001',
  dataGU: '1947-12-27',
  denominazioneAtto: 'COSTITUZIONE',
  descrizioneAtto: 'COSTITUZIONE',
  annoProvvedimento: '0',
  meseProvvedimento: '0',
  giornoProvvedimento: '0',
  numeroAttoAlfanumerico: '0',
};

function assertWire(result: Awaited<ReturnType<typeof runToolContract>>) {
  const content = result.content[0];
  if (content?.type !== 'text') throw new Error('Missing JSON text result.');
  expect(JSON.parse(content.text)).toEqual(result.structuredContent);
  return result.structuredContent;
}

it('advertises publication code patterns that accept the codes sent on the wire', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async () => page([constitution])),
  );
  const result = assertWire(
    await advance(runToolContract(lookupCitationTool, { citations: ['Cost.'] })),
  );
  expect(result).toMatchObject({
    results: [
      {
        status: 'found',
        act: { codice_redazionale: '047U0001' },
        act_ref: { codice_redazionale: '047U0001' },
      },
    ],
  });
  const input = z.toJSONSchema(getProvisionTool.input, { io: 'input', unrepresentable: 'any' });
  const output = z.toJSONSchema(lookupCitationTool.output, { unrepresentable: 'any' });
  const coordinates = z.object({
    properties: z.object({ codice_redazionale: z.object({ pattern: z.string() }) }),
  });
  const inputAct = z.object({ anyOf: z.tuple([coordinates]).rest(z.unknown()) });
  const found = z.object({
    items: z.object({
      oneOf: z
        .tuple([z.object({ properties: z.object({ act: coordinates, act_ref: inputAct }) })])
        .rest(z.unknown()),
    }),
  });
  const inputPattern = inputAct.parse(input.properties?.act).anyOf[0].properties.codice_redazionale
    .pattern;
  const foundProperties = found.parse(output.properties?.results).items.oneOf[0].properties;
  const actPattern = foundProperties.act.properties.codice_redazionale.pattern;
  const refPattern = foundProperties.act_ref.anyOf[0].properties.codice_redazionale.pattern;
  for (const pattern of [inputPattern, actPattern, refPattern]) {
    const matches = new RegExp(pattern);
    expect(matches.test('047U0001')).toBe(true);
    expect(matches.test('09gABC')).toBe(true);
    expect(matches.test('047-U0001')).toBe(false);
  }
});

it('resolves both written ordinal marks using one exact enactment lookup', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
    expect(JSON.parse(String(init?.body))).toMatchObject({
      annoProvvedimento: 1970,
      meseProvvedimento: 12,
      giornoProvvedimento: 1,
      numeroProvvedimento: 898,
    });
    return page([
      {
        codiceRedazionale: '070U0898',
        dataGU: '1970-12-03',
        dataEmanazione: '1970-12-01',
        denominazioneAtto: 'LEGGE',
        descrizioneAtto: 'LEGGE 1 dicembre 1970, n. 898',
      },
    ]);
  });
  vi.stubGlobal('fetch', fetch);
  expect(
    assertWire(
      await advance(
        runToolContract(lookupCitationTool, {
          citations: [
            'legge 1° dicembre 1970, n. 898',
            'legge 1º dicembre 1970, n. 898',
            'art. 5 della legge 1° dicembre 1970, n. 898',
          ],
        }),
      ),
    ),
  ).toMatchObject({
    results: [
      { status: 'found', act_ref: { codice_redazionale: '070U0898', data_gu: '1970-12-03' } },
      { status: 'found', act_ref: { codice_redazionale: '070U0898', data_gu: '1970-12-03' } },
      {
        status: 'found',
        act_ref: { codice_redazionale: '070U0898', data_gu: '1970-12-03' },
        provision: { article: '5' },
      },
    ],
  });
  expect(fetch).toHaveBeenCalledOnce();
});

it('preserves a verified type mismatch on an exact four-digit citation', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      return page(
        body.denominazioneAtto
          ? []
          : [
              {
                codiceRedazionale: '25G00006',
                dataGU: '2025-01-16',
                dataEmanazione: '2025-01-10',
                denominazioneAtto: 'LEGGE',
                descrizioneAtto: 'LEGGE 10 gennaio 2025, n. 1',
              },
            ],
      );
    }),
  );
  expect(
    assertWire(await advance(runToolContract(lookupCitationTool, { citations: ['R.D. 1/2025'] }))),
  ).toMatchObject({
    results: [{ reason: 'cited_type_mismatch', candidates: [{ codice_redazionale: '25G00006' }] }],
  });
});

it('resolves the Constitution despite zero-valued upstream enactment metadata', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    return page(body.annoProvvedimento ? [] : [constitution]);
  });
  vi.stubGlobal('fetch', fetch);
  expect(
    assertWire(
      await advance(
        runToolContract(lookupCitationTool, {
          citations: ['art. 3 Cost.', 'urn:nir:stato:costituzione:1947-12-27~art117@originale'],
        }),
      ),
    ),
  ).toMatchObject({
    results: [
      {
        status: 'found',
        act: { enacted_on: '1947-12-27', urn: 'urn:nir:stato:costituzione:1947-12-27' },
        provision: { article: '3' },
      },
      { status: 'found', date_selection: { kind: 'original' }, provision: { article: '117' } },
    ],
  });
  expect(fetch).toHaveBeenCalledOnce();
});

it('verifies both centuries before returning an ambiguous two-digit citation', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
    const { annoProvvedimento: year, numeroProvvedimento: number } = JSON.parse(String(init?.body));
    expect(number).toBe(1);
    return page(
      year === 1925
        ? [
            {
              codiceRedazionale: '025U0001',
              dataGU: '1925-01-02',
              dataEmanazione: '1925-01-02',
              denominazioneAtto: 'REGIO DECRETO-LEGGE',
              descrizioneAtto: 'REGIO DECRETO-LEGGE 2 gennaio 1925, n. 1',
            },
          ]
        : [
            {
              codiceRedazionale: '25G00006',
              dataGU: '2025-01-16',
              dataEmanazione: '2025-01-10',
              denominazioneAtto: 'LEGGE',
              descrizioneAtto: 'LEGGE 10 gennaio 2025, n. 1',
            },
          ],
    );
  });
  vi.stubGlobal('fetch', fetch);
  expect(
    assertWire(await advance(runToolContract(lookupCitationTool, { citations: ['1/25'] }))),
  ).toMatchObject({
    results: [
      {
        status: 'ambiguous',
        candidates: [{ codice_redazionale: '025U0001' }, { codice_redazionale: '25G00006' }],
      },
    ],
    unprocessed: [],
  });
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('queries 1990 alone for a two-digit year in typed and type-mismatch searches', async () => {
  const calls: unknown[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof globalThis.fetch>(async (_url, init) => {
      const { annoProvvedimento: year, denominazioneAtto: type } = JSON.parse(String(init?.body));
      calls.push([year, type]);
      return page(
        year === 1990 && type !== 'DECRETO-LEGGE'
          ? [
              {
                codiceRedazionale: '090G0294',
                dataGU: '1990-08-18',
                dataEmanazione: '1990-08-07',
                denominazioneAtto: 'LEGGE',
                descrizioneAtto: 'LEGGE 7 agosto 1990, n. 241',
              },
            ]
          : [],
      );
    }),
  );
  const result = await advance(
    runToolContract(lookupCitationTool, {
      citations: ['L. 241/90', 'legge n. 241 del 1990', 'D.L. 241/90'],
    }),
  );
  expect(assertWire(result)).toMatchObject({
    results: [
      { status: 'found', act_ref: { codice_redazionale: '090G0294' } },
      { status: 'found', act_ref: { codice_redazionale: '090G0294' } },
      { reason: 'cited_type_mismatch', candidates: [{ codice_redazionale: '090G0294' }] },
    ],
    unprocessed: [],
  });
  expect(calls).toEqual([
    [1990, 'LEGGE'],
    [1990, 'DECRETO-LEGGE'],
    [1990, undefined],
  ]);
});

it('lists annexed code aliases and preserves their annex through lookup and a separate article read', async () => {
  const row = {
    codiceRedazionale: '042U0327',
    dataGU: '1942-04-18',
    dataEmanazione: '1942-03-30',
    denominazioneAtto: 'REGIO DECRETO',
    descrizioneAtto: 'REGIO DECRETO 30 marzo 1942, n. 327',
  };
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
    const body = JSON.parse(String(init?.body));
    if (String(url).endsWith('/ricerca/avanzata')) {
      expect(body).toMatchObject({ annoProvvedimento: 1942, numeroProvvedimento: 327 });
      return page([row]);
    }
    expect(String(url)).toMatch(/\/dettaglio-atto-urn$/);
    expect(body.urn).toBe('urn:nir:stato:regio.decreto:1942-03-30;327:1~art1!vig=2026-01-01');
    return Response.json({
      data: {
        atto: {
          titolo: row.descrizioneAtto,
          tipoProvvedimentoCodice: 'PRD',
          codiceRedazionale: row.codiceRedazionale,
          dataGU: row.dataGU,
          articoloHtml:
            '<h2 class="article-num-akn" id="art_1">Art. 1</h2><div class="art-comma-div-akn">Fonti del diritto della navigazione.</div>',
          articoloDataInizioVigenza: '19420421',
        },
      },
    });
  });
  vi.stubGlobal('fetch', fetch);
  expect(assertWire(await runToolContract(listReferenceTool, { topic: 'codes' }))).toMatchObject({
    codes: expect.arrayContaining([
      expect.objectContaining({ alias: 'c.nav.', annex: 1 }),
      expect.objectContaining({ alias: 'c.p.a.', annex: 2 }),
      expect.objectContaining({ alias: 'TUB', number: '385' }),
    ]),
  });
  expect(
    assertWire(
      await advance(runToolContract(lookupCitationTool, { citations: ['art. 1 c.nav.'] })),
    ),
  ).toMatchObject({
    results: [
      {
        status: 'found',
        act_ref: { codice_redazionale: '042U0327', data_gu: '1942-04-18' },
        provision: { article: '1', annex: 1 },
      },
    ],
  });
  expect(
    assertWire(
      await advance(
        runToolContract(getProvisionTool, {
          act: 'c.nav.',
          provisions: ['1'],
          as_of: '2026-01-01',
        }),
      ),
    ),
  ).toMatchObject({
    results: [
      {
        status: 'found',
        address: { article: '1', annex: 1 },
        text_markdown: expect.stringContaining('Fonti del diritto della navigazione.'),
      },
    ],
  });
});

it('returns ordered misses at the citation cap and rejects empty or oversized batches', async () => {
  const citations = Array.from({ length: 25 }, (_, index) => `alias sconosciuto ${index}`);
  const result = await runToolContract(lookupCitationTool, { citations });
  expect(assertWire(result)).toMatchObject({
    results: citations.map((citation) => ({ citation, reason: 'unrecognized_citation' })),
    unprocessed: [],
  });
  for (const invalid of [[], [' '], Array.from({ length: 101 }, () => 'L. 241/90')]) {
    const rejected = await runToolContract(lookupCitationTool, { citations: invalid });
    expect(rejected.isError).toBe(true);
    expect(rejected.structuredContent).toHaveProperty('error.code');
  }
});

it('renders an upstream refusal with its declared reason and recovery after parsing an alias', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof globalThis.fetch>(async () => new Response('', { status: 403 })),
  );
  const result = await advance(runToolContract(lookupCitationTool, { citations: ['cod. strada'] }));
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toMatchObject({
    error: {
      data: {
        reason: 'upstream_rejected',
        recovery: { hint: expect.stringContaining('italylaw_list_reference') },
      },
    },
  });
  expect(result.content[0]).toMatchObject({
    type: 'text',
    text: expect.stringContaining('italylaw_list_reference'),
  });
});

it('verifies an exact constitutional article using the type and GU date when REST omits the code', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
    if (!String(url).endsWith('/dettaglio-atto-urn')) return page([constitution]);
    expect(JSON.parse(String(init?.body)).urn).toBe(
      'urn:nir:stato:costituzione:1947-12-27~art117!vig=2000-01-01',
    );
    return Response.json({
      data: {
        atto: {
          titolo: 'COSTITUZIONE.',
          tipoProvvedimentoCodice: 'COS',
          tipoProvvedimentoDescrizione: 'COSTITUZIONE',
          annoGU: 1947,
          meseGU: 12,
          giornoGU: 27,
          annoProvvedimento: 0,
          meseProvvedimento: 0,
          giornoProvvedimento: 0,
          numeroProvvedimento: 0,
          articoloDataInizioVigenza: '19480101',
          articoloDataFineVigenza: '20011107',
          articoloHtml:
            '<h2 class="article-num-akn" id="art_117">Art. 117</h2><div class="art-comma-div-akn">La Regione emana</div>',
        },
      },
    });
  });
  vi.stubGlobal('fetch', fetch);
  expect(
    assertWire(
      await advance(
        runToolContract(getProvisionTool, {
          act: 'Cost.',
          provisions: ['art. 117'],
          as_of: '2000-01-01',
        }),
      ),
    ),
  ).toMatchObject({
    results: [{ status: 'found', valid_from: '1948-01-01', valid_to: '2001-11-07' }],
  });
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('starts an unnumbered Constitution export with the provider’s type-only filter', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
    const path = String(url);
    if (path.endsWith('/ricerca/avanzata')) return page([constitution]);
    if (path.endsWith('/ricerca-asincrona/nuova-ricerca')) {
      expect(JSON.parse(String(init?.body)).parametriRicerca).toEqual({
        filtriMap: { codice_tipo_provvedimento: 'COS' },
        limitaAnniVigenza: false,
      });
      return new Response('00000000-0000-4000-8000-000000000099', { status: 202 });
    }
    expect(path.endsWith('/ricerca-asincrona/conferma-ricerca')).toBe(true);
    return Response.json({ stato: 6 }, { status: 202 });
  });
  vi.stubGlobal('fetch', fetch);
  expect(
    assertWire(await advance(runToolContract(getActTool, { act: 'Cost.', wait_seconds: 0 }))),
  ).toMatchObject({
    status: 'pending',
    job_token: expect.any(String),
    act: { codice_redazionale: '047U0001' },
  });
  expect(fetch).toHaveBeenCalledTimes(3);
});

it('shifts recorded printed allegato offsets and emits deduplicated notices otherwise (#61)', async () => {
  const dlgs104 = {
    codiceRedazionale: '010G0127',
    dataGU: '2010-07-07',
    dataEmanazione: '2010-07-02',
    denominazioneAtto: 'DECRETO LEGISLATIVO',
    descrizioneAtto: 'DECRETO LEGISLATIVO 2 luglio 2010, n. 104',
  };
  const dlgs174 = {
    codiceRedazionale: '16G00187',
    dataGU: '2016-09-07',
    dataEmanazione: '2016-08-26',
    denominazioneAtto: 'DECRETO LEGISLATIVO',
    descrizioneAtto: 'DECRETO LEGISLATIVO 26 agosto 2016, n. 174',
  };
  const cc = {
    codiceRedazionale: '042U0262',
    dataGU: '1942-04-04',
    dataEmanazione: '1942-03-16',
    denominazioneAtto: 'REGIO DECRETO',
    descrizioneAtto: 'REGIO DECRETO 16 marzo 1942, n. 262',
  };
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
    const parsed = new URL(String(url));
    if (!parsed.pathname.endsWith('/ricerca/avanzata')) {
      throw new Error(`Unexpected URL: ${url}`);
    }
    const body = JSON.parse(String(init?.body));
    if (body.annoProvvedimento === 2010 && body.numeroProvvedimento === 104) return page([dlgs104]);
    if (body.annoProvvedimento === 2016 && body.numeroProvvedimento === 174) return page([dlgs174]);
    if (body.annoProvvedimento === 1942 && body.numeroProvvedimento === 262) return page([cc]);
    return page([]);
  });
  vi.stubGlobal('fetch', fetch);

  const cpa = assertWire(
    await advance(
      runToolContract(lookupCitationTool, {
        citations: [
          'art. 13, allegato 1, D.Lgs. 2 luglio 2010, n. 104',
          'art. 13, allegato 2, D.Lgs. 2 luglio 2010, n. 104',
          'art. 1, allegato 3, D.Lgs. 2 luglio 2010, n. 104',
          'art. 1, all. 4, D.Lgs. 2 luglio 2010, n. 104',
          'art. 13, allegato 2 c.p.a.',
          'art. 13 c.p.a.',
          'urn:nir:stato:decreto.legislativo:2010-07-02;104:2~art13',
          'allegato 2, D.Lgs. 2 luglio 2010, n. 104',
        ],
      }),
    ),
  ) as { results: Array<Record<string, unknown>>; notices: string[] };
  expect(cpa.results.map((r) => r.provision)).toEqual([
    { article: '13', annex: 2 },
    { article: '13', annex: 3 },
    { article: '1', annex: 4 },
    { article: '1', annex: 5 },
    { article: '13', annex: 3 },
    { article: '13', annex: 2 },
    { article: '13', annex: 2 },
    undefined,
  ]);
  for (const row of cpa.results) {
    if (row.provision && typeof row.provision === 'object') {
      expect(row.provision).not.toHaveProperty('printedAnnex');
    }
  }
  expect(cpa.notices).toEqual([]);
  expect(fetch).toHaveBeenCalledOnce();

  const direct = await advance(
    resolveAct('art. 13, allegato 2, D.Lgs. 104/2010', new AbortController().signal),
  );
  expect(direct).toMatchObject({ status: 'found', provision: { article: '13', annex: 3 } });

  const unknown = assertWire(
    await advance(
      runToolContract(lookupCitationTool, {
        citations: [
          'art. 1, allegato 2, D.Lgs. 174/2016',
          'art. 5, all. 2, D.Lgs. 174/2016',
          'art. 1, allegato 3, D.Lgs. 174/2016',
          'art. 1, allegato 2, R.D. 262/1942',
          'art. 1, allegato 2, L. 99999/2023',
        ],
      }),
    ),
  ) as { results: Array<Record<string, unknown>>; notices: string[] };
  expect(unknown.results.slice(0, 4).map((r) => r.provision)).toEqual([
    { article: '1', annex: 2 },
    { article: '5', annex: 2 },
    { article: '1', annex: 3 },
    { article: '1', annex: 2 },
  ]);
  expect(unknown.results[4]).toMatchObject({ status: 'not_found', reason: 'unknown_act' });
  expect(unknown.notices).toHaveLength(3);
  expect(unknown.notices[0]).toContain('allegato 2');
  expect(unknown.notices[1]).toContain('allegato 3');
  expect(unknown.notices[2]).toContain('allegato 2');
});

it('returns distinct per-reason guidance on lookup misses (#74)', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof globalThis.fetch>(async () => page([])),
  );
  const result = assertWire(
    await advance(
      runToolContract(lookupCitationTool, {
        citations: ['D.Lgs. 99999/2023', 'foo bar', 'https://example.com/act'],
      }),
    ),
  ) as { results: Array<{ reason: string; guidance: string }> };
  const [unknownAct, unrecognized, unsupported] = result.results;
  expect(unknownAct?.reason).toBe('unknown_act');
  expect(unknownAct?.guidance).toContain('italylaw_search_acts');
  expect(unknownAct?.guidance).not.toContain('italylaw_list_reference');

  expect(unrecognized?.reason).toBe('unrecognized_citation');
  expect(unrecognized?.guidance).toContain('italylaw_list_reference');
  expect(unrecognized?.guidance).not.toContain('italylaw_search_acts');

  expect(unsupported?.reason).toBe('unsupported_identifier');
  expect(unsupported?.guidance).toContain('URN:NIR');
  expect(unsupported?.guidance).toContain('ELI');
  expect(unsupported?.guidance).toContain('Normattiva');
  expect(unsupported?.guidance).toContain('Gazzetta Ufficiale');
  expect(unsupported?.guidance).toContain('italylaw_list_reference');
});

it('scopes the Codice penale annex 1 notice to dated and original detail reads (#63)', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof globalThis.fetch>(async () =>
      page([
        {
          codiceRedazionale: '030U1398',
          dataGU: '1930-10-26',
          dataEmanazione: '1930-10-19',
          denominazioneAtto: 'REGIO DECRETO',
          descrizioneAtto: 'REGIO DECRETO 19 ottobre 1930, n. 1398',
        },
      ]),
    ),
  );
  const result = assertWire(
    await advance(runToolContract(lookupCitationTool, { citations: ['art. 575 c.p.'] })),
  ) as { notices: string[] };
  expect(result.notices).toHaveLength(1);
  expect(result.notices[0]).toContain('dated and original');
});

it('serializes lookupCitationTool output and getProvisionTool input JSON Schemas cleanly', () => {
  const input = z.toJSONSchema(getProvisionTool.input, { io: 'input', unrepresentable: 'any' });
  const output = z.toJSONSchema(lookupCitationTool.output, { unrepresentable: 'any' });
  const actUnion = z
    .object({ anyOf: z.tuple([z.unknown(), z.object({ description: z.string() })]) })
    .parse(input.properties?.act);
  expect(actUnion.anyOf[1].description).toContain('Gazzetta Ufficiale');

  const rawAddress = z
    .object({
      items: z.object({
        anyOf: z.tuple([
          z.object({ type: z.literal('string') }),
          z.object({
            additionalProperties: z.literal(false),
            properties: z.object({
              article: z.object({ type: z.literal('string') }),
              suffix: z.object({ type: z.literal('string') }),
              comma: z.object({ type: z.literal('string') }),
              letter: z.object({ type: z.literal('string') }),
            }),
          }),
        ]),
      }),
    })
    .parse(input.properties?.provisions);
  expect(rawAddress.items.anyOf[1].properties.suffix).not.toHaveProperty('pattern');

  const resultsItems = z
    .object({
      items: z.object({
        oneOf: z.tuple([
          z.object({
            properties: z.object({
              provision: z.object({
                additionalProperties: z.literal(false),
                properties: z.object({
                  article: z.object({ pattern: z.string() }),
                  suffix: z.object({ type: z.literal('string'), pattern: z.string() }),
                }),
              }),
            }),
          }),
          z.unknown(),
          z.object({
            properties: z.object({
              reason: z.object({ enum: z.array(z.string()) }),
            }),
          }),
        ]),
      }),
    })
    .parse(output.properties?.results);
  const suffixRe = new RegExp(
    resultsItems.items.oneOf[0].properties.provision.properties.suffix.pattern,
  );
  for (const ok of ['bis', 'bis.1', 'nonies', 'undevicies', 'viciessemel', 'tricies.2']) {
    expect(suffixRe.test(ok), ok).toBe(true);
  }
  for (const bad of ['bis.0', 'bis.1.2', 'vicies-semel', 'foo']) {
    expect(suffixRe.test(bad), bad).toBe(false);
  }
  expect(resultsItems.items.oneOf[2].properties.reason.enum).toEqual([
    'unrecognized_citation',
    'unknown_act',
    'cited_type_mismatch',
    'unsupported_identifier',
  ]);
});

it('resolves decimal/extended suffixes and official Normattiva/Gazzetta URLs on both surfaces (#65, #72)', async () => {
  const cp = {
    codiceRedazionale: '030U1398',
    dataGU: '1930-10-26',
    dataEmanazione: '1930-10-19',
    denominazioneAtto: 'REGIO DECRETO',
    descrizioneAtto: 'REGIO DECRETO 19 ottobre 1930, n. 1398',
  };
  const l241 = {
    codiceRedazionale: '090G0294',
    dataGU: '1990-08-18',
    dataEmanazione: '1990-08-07',
    denominazioneAtto: 'LEGGE',
    descrizioneAtto: 'LEGGE 7 agosto 1990, n. 241',
  };
  const guAct = {
    codiceRedazionale: '22G00211',
    dataGU: '2022-12-29',
    dataEmanazione: '2022-12-29',
    denominazioneAtto: 'LEGGE',
    descrizioneAtto: 'LEGGE 29 dicembre 2022, n. 197',
  };
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof globalThis.fetch>(async (url, init) => {
      const parsed = new URL(String(url));
      if (!parsed.pathname.endsWith('/ricerca/avanzata')) {
        throw new Error(`Unexpected URL: ${url}`);
      }
      const body = JSON.parse(String(init?.body));
      if (body.annoProvvedimento === 1930 && body.numeroProvvedimento === 1398) return page([cp]);
      if (body.testoRicerca === '090G0294' || body.numeroProvvedimento === 241) return page([l241]);
      if (body.testoRicerca === '22G00211') return page([guAct]);
      return page([]);
    }),
  );

  const result = assertWire(
    await advance(
      runToolContract(lookupCitationTool, {
        citations: [
          'art. 416-bis.1 c.p.',
          'art. 518.1 c.p.',
          'art. 518-undevicies c.p.',
          'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:1990-08-07;241!vig=',
          'https://www.normattiva.it/atto/caricaDettaglioAtto?atto.dataPubblicazioneGazzetta=1990-08-18&atto.codiceRedazionale=090G0294&dataVigenza=16/12/2026',
          'https://www.gazzettaufficiale.it/eli/id/2022/12/29/22G00211/sg',
        ],
      }),
    ),
  );
  expect(result).toMatchObject({
    results: [
      { status: 'found', provision: { article: '416', suffix: 'bis.1', annex: 1 } },
      { status: 'found', provision: { article: '518.1', annex: 1 } },
      { status: 'found', provision: { article: '518', suffix: 'undevicies', annex: 1 } },
      { status: 'found', act_ref: { codice_redazionale: '090G0294', data_gu: '1990-08-18' } },
      {
        status: 'found',
        act_ref: { codice_redazionale: '090G0294', data_gu: '1990-08-18' },
        date_selection: { kind: 'date', as_of: '2026-12-16' },
      },
      { status: 'found', act_ref: { codice_redazionale: '22G00211', data_gu: '2022-12-29' } },
    ],
    unprocessed: [],
  });
});
