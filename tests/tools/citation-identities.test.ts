/** @fileoverview Wire regressions for Italian statutory identities and citation selectors. */

import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { getActTool } from '@/mcp-server/tools/definitions/get-act.tool.js';
import { getProvisionTool } from '@/mcp-server/tools/definitions/get-provision.tool.js';
import { lookupCitationTool } from '@/mcp-server/tools/definitions/lookup-citation.tool.js';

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
