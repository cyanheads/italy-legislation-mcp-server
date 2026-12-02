/** @fileoverview Provision recovery and comma boundaries at the MCP and HTTP seams. */

import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { getProvisionTool } from '@/mcp-server/tools/definitions/get-provision.tool.js';
import { cacheCurrentExport } from '@/services/normattiva/current-export-cache.js';

const act = { codice_redazionale: '000G0001', data_gu: '2000-01-05' };
const requests: Array<[string, Response]> = [];
const fetch = vi.fn<typeof globalThis.fetch>(async (url) => {
  const exchange = requests.shift();
  if (!exchange) throw new Error('Unexpected provision request.');
  expect(String(url)).toBe(
    `https://api.normattiva.it/t/normattiva.api/bff-opendata/v1/api/v1${exchange[0]}`,
  );
  return exchange[1];
});

beforeAll(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2024-07-12T12:00:00Z'));
  vi.stubGlobal('fetch', fetch);
});

afterEach(() => {
  expect(requests.splice(0).map(([path]) => path)).toEqual([]);
});

afterAll(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function discover() {
  requests.push([
    '/ricerca/avanzata',
    Response.json({
      listaAtti: [
        {
          codiceRedazionale: '000G0001',
          dataGU: '2000-01-05',
          denominazioneAtto: 'LEGGE',
          descrizioneAtto: 'LEGGE 1 gennaio 2000, n. 1',
          dataEmanazione: '2000-01-01',
          titoloAtto: 'Testo',
        },
      ],
      numeroAttiTrovati: 1,
    }),
  ]);
}

function detail(html: string, start = '20240101', end = '99999999') {
  return Response.json({
    data: {
      atto: {
        titolo: 'Testo',
        articoloHtml: html,
        codiceRedazionale: '000G0001',
        dataGU: '2000-01-05',
        articoloDataInizioVigenza: start,
        articoloDataFineVigenza: end,
      },
    },
  });
}

function article(label: string, body: string) {
  return `<h2 class="article-num-akn">Art. ${label}</h2>${body}`;
}

function comma(label: string, body = 'Testo.') {
  return `<div class="art-comma-div-akn"><span class="comma-num-akn">${label}</span>${body}</div>`;
}

async function provision(input: Record<string, unknown>) {
  const [result] = await Promise.all([
    runToolContract(getProvisionTool, { act, ...input }),
    vi.advanceTimersByTimeAsync(25_000),
  ]);
  const block = result.content[0];
  if (block?.type !== 'text') throw new Error('Expected text content.');
  if (!result.isError) expect(JSON.parse(block.text)).toEqual(result.structuredContent);
  return { data: result.structuredContent, isError: result.isError, text: block.text };
}

it('preserves structured comma labels, nested letters and genuinely absent selectors', async () => {
  discover();
  requests.push([
    '/atto/dettaglio-atto',
    detail(
      article(
        '20',
        comma(
          '1)',
          '<div><div class="point-akn"><b class="point-num-akn">a)</b>Lettera.</div></div>',
        ),
      ),
    ),
  ]);
  expect(
    (await provision({ provisions: ['art. 20, comma 1, lettera a', 'art. 20, comma 101'] })).data,
  ).toMatchObject({
    results: [
      { status: 'found', text_markdown: 'a) Lettera.' },
      { status: 'not_found', reason: 'selector_absent' },
    ],
  });
});

it('keeps the original-version batch when an article is explicitly absent', async () => {
  discover();
  requests.push(
    ['/atto/dettaglio-atto-urn', detail(article('21', comma('1.')))],
    [
      '/atto/dettaglio-atto-urn',
      Response.json({ message: 'Nessun articolo trovato', code: null }, { status: 404 }),
    ],
  );
  expect(
    (await provision({ provisions: ['art. 21', 'art. 22'], original: true })).data,
  ).toMatchObject({
    results: [{ status: 'found' }, { status: 'not_found', reason: 'article_absent' }],
  });
});

it('recognizes the dated absence placeholder on the requested article', async () => {
  discover();
  requests.push([
    '/atto/dettaglio-atto-urn',
    detail(
      article(
        '23-ter',
        '<span class="art-just-text-akn">Art. 23 ter<br> NON ANCORA ESISTENTE O VIGENTE</span>',
      ),
      '0',
      '20180918',
    ),
  ]);
  expect(
    (await provision({ provisions: ['art. 23-ter'], as_of: '2010-01-01' })).data,
  ).toMatchObject({
    results: [{ status: 'not_found', reason: 'article_absent' }],
  });
});

it('uses a positive coordinate diagnostic when the outer 404 message is empty', async () => {
  discover();
  requests.push([
    '/atto/dettaglio-atto',
    Response.json(
      {
        message: '',
        data: {
          message:
            'Articolo non trovato. dataPubblicazioneGazzetta:2000-01-05 codiceRedazionale:000G0001 idArticolo:30',
        },
      },
      { status: 404 },
    ),
  ]);
  expect((await provision({ provisions: ['art. 30'] })).data).toMatchObject({
    results: [{ status: 'not_found', reason: 'article_absent' }],
  });
});

it('reports uncertain fragment coverage while preserving reads within the fragment', async () => {
  discover();
  requests.push([
    '/atto/dettaglio-atto',
    detail(
      article(
        '24',
        Array.from({ length: 100 }, (_, index) =>
          index === 2
            ? '<div class="art-comma-div-akn">((3. Testo modificato.))</div>'
            : comma(`${index + 1}.`),
        ).join(''),
      ),
    ),
  ]);
  expect(
    (
      await provision({
        provisions: [
          'art. 24',
          'art. 24, comma 100',
          'art. 24, comma 101',
          'art. 24, comma 99..101',
        ],
      })
    ).data,
  ).toMatchObject({
    results: [
      { status: 'outline', partial: true, guidance: expect.stringContaining('italylaw_get_act') },
      { status: 'found', text_markdown: '100. Testo.' },
      { status: 'unsupported_address', guidance: expect.stringContaining('italylaw_get_act') },
      { status: 'unsupported_address', guidance: expect.stringContaining('italylaw_get_act') },
    ],
  });
});

it('guides historical fragment misses to the dated article', async () => {
  discover();
  requests.push([
    '/atto/dettaglio-atto-urn',
    detail(
      article('25', Array.from({ length: 100 }, (_, index) => comma(`${index + 1}.`)).join('')),
      '20150101',
      '20151231',
    ),
  ]);
  expect(
    (await provision({ provisions: ['art. 25, comma 735'], as_of: '2015-06-01' })).data,
  ).toMatchObject({
    results: [
      {
        status: 'unsupported_address',
        normattiva_url: expect.stringContaining('!vig=2015-06-01'),
        guidance: expect.stringContaining('official'),
      },
    ],
  });
});

it('does not infer absence beyond a split boundary when a comma label is missing', async () => {
  discover();
  requests.push([
    '/atto/dettaglio-atto',
    detail(
      article(
        '32',
        Array.from({ length: 100 }, (_, index) =>
          index === 49 ? '' : comma(`${index + 1}.`),
        ).join(''),
      ),
    ),
  ]);
  expect(
    (
      await provision({
        provisions: ['art. 32', 'art. 32, comma 101', 'art. 32, comma 98..101'],
      })
    ).data,
  ).toMatchObject({
    results: [
      { status: 'outline', partial: true },
      { status: 'unsupported_address' },
      { status: 'unsupported_address' },
    ],
  });
});

it('treats plain-text items and bare amendment notes as text', async () => {
  discover();
  requests.push([
    '/atto/dettaglio-atto',
    detail(
      '<span class="attachment-just-text">Art. 26.\nInitial text.\n((178))\n3-bis) Item.\n7) Item.</span>',
    ),
  ]);
  expect((await provision({ provisions: ['art. 26'], outline: true })).data).toMatchObject({
    results: [
      {
        status: 'outline',
        commi: [],
        guidance: expect.stringContaining('omit outline'),
      },
    ],
  });
  discover();
  expect(
    (await provision({ provisions: ['art. 26', 'art. 26, comma 178', 'art. 26, comma 1'] })).data,
  ).toMatchObject({
    results: [
      {
        status: 'found',
        text_markdown: expect.stringContaining('((178))\n3-bis) Item.\n7) Item.'),
      },
      { status: 'unsupported_address' },
      { status: 'unsupported_address' },
    ],
  });
});

it('preserves dotted amendment commi in plain text', async () => {
  discover();
  requests.push([
    '/atto/dettaglio-atto',
    detail(
      '<span class="attachment-just-text">Art. 27.\n1. Primo comma.\n((2-bis. Nuovo comma.))\n7) Voce numerata.</span>',
    ),
  ]);
  expect((await provision({ provisions: ['art. 27'], outline: true })).data).toMatchObject({
    results: [{ status: 'outline', commi: [{ label: '1' }, { label: '2-bis' }] }],
  });
  discover();
  expect((await provision({ provisions: ['art. 27, comma 2-bis'] })).data).toMatchObject({
    results: [
      { status: 'found', text_markdown: expect.stringContaining('((2-bis. Nuovo comma.))') },
    ],
  });
});

it.each([
  ['', 'upstream_rejected'],
  ['Unexpected resource miss', 'upstream_rejected'],
])('preserves an unclassified upstream 404 with message %j', async (message, reason) => {
  discover();
  requests.push(['/atto/dettaglio-atto-urn', Response.json({ message }, { status: 404 })]);
  const result = await provision({ provisions: ['art. 31'], original: true });
  expect(result.isError).toBe(true);
  expect(result.data).toMatchObject({
    error: {
      data: { reason, recovery: { hint: expect.stringContaining('italylaw_list_reference') } },
    },
  });
  expect(result.text).toContain('italylaw_list_reference');
});

it('rejects a zero validity date without the article absence placeholder', async () => {
  discover();
  requests.push(['/atto/dettaglio-atto-urn', detail(article('28', comma('1.')), '0', '20180918')]);
  const result = await provision({ provisions: ['art. 28'], as_of: '2010-01-01' });
  expect(result.isError).toBe(true);
  expect(result.data).toMatchObject({
    error: {
      data: {
        reason: 'unexpected_upstream_response',
        recovery: { hint: expect.stringContaining('italylaw_search_acts') },
      },
    },
  });
  expect(result.text).toContain('italylaw_search_acts');
});

it('recovers current ranges from a fresh export but rejects mismatched historical text', async () => {
  cacheCurrentExport(
    act,
    {
      extracted_on: '2024-07-12',
      sizeBytes: 100,
      document: {
        identity: act,
        expression_date: '2024-07-12',
        bills: [],
        versions: [],
        tree: {
          kind: 'article',
          label: 'Art. 29',
          children: [
            { kind: 'comma', label: '100.', children: ['Testo precedente.'] },
            { kind: 'comma', label: '101.', children: ['Testo successivo.'] },
          ],
        },
      },
    },
    Date.now(),
  );
  const html = article(
    '29',
    Array.from({ length: 100 }, (_, index) => comma(`${index + 1}.`)).join(''),
  );
  discover();
  requests.push(['/atto/dettaglio-atto', detail(html)]);
  expect(
    (await provision({ provisions: ['art. 29, comma 100..101', 'art. 29, comma 102'] })).data,
  ).toMatchObject({
    results: [
      {
        status: 'found',
        text_source: 'current_export',
        text_markdown: '100. Testo precedente.\n\n101. Testo successivo.',
      },
      { status: 'not_found', reason: 'selector_absent' },
    ],
  });
  discover();
  requests.push(['/atto/dettaglio-atto-urn', detail(html)]);
  expect(
    (await provision({ provisions: ['art. 29, comma 101'], as_of: '2015-06-01' })).data,
  ).toMatchObject({
    results: [
      { status: 'unsupported_address', normattiva_url: expect.stringContaining('!vig=2015-06-01') },
    ],
  });
});
