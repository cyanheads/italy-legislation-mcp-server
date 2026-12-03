/** @fileoverview Provision recovery and comma boundaries at the MCP and HTTP seams. */

import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { getProvisionTool } from '@/mcp-server/tools/definitions/get-provision.tool.js';
import { cacheCurrentExport } from '@/services/normattiva/current-export-cache.js';

const act = { codice_redazionale: '000G0001', data_gu: '2000-01-05' };
const attachmentIndex =
  '<div class="bodyTesto"><div class="article-div-akn"><span class="attachment-just-text"><br>INDICE GENERALE<br>Allegato 1 - <a href="https://www.normattiva.it/">Codice</a><br>Allegato 2 - Norme<br>INDICE SOMMARIO<br>ALLEGATO 1<br>Art. 1 - Primo articolo<br>Art. 2 - Secondo articolo<br>ALLEGATO 2<br>Art. 1 - Altro articolo</span></div></div>';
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

function detail(
  html: string,
  start = '20240101',
  end = '99999999',
  publication = act.codice_redazionale,
) {
  return Response.json({
    data: {
      atto: {
        titolo: 'Testo',
        articoloHtml: html,
        codiceRedazionale: publication,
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

it('retains the successful item when verified URN article and annex selectors return blank 404s', async () => {
  discover();
  const blankMiss = () => Response.json({ message: '', code: null }, { status: 404 });
  requests.push(
    ['/atto/dettaglio-atto-urn', detail(article('31-ter', comma('1.')))],
    ['/atto/dettaglio-atto-urn', blankMiss()],
    ['/atto/dettaglio-atto-urn', blankMiss()],
  );
  expect(
    (
      await provision({
        provisions: ['art. 31-ter', 'art. 9999', { article: '9999', annex: 1 }],
        as_of: '2024-07-01',
      })
    ).data,
  ).toMatchObject({
    results: [
      { address: { article: '31', suffix: 'ter' }, status: 'found' },
      { address: { article: '9999' }, status: 'not_found', reason: 'article_absent' },
      { address: { article: '9999', annex: 1 }, status: 'not_found', reason: 'article_absent' },
    ],
    unprocessed: [],
    notices: [],
  });
});

it('keeps a verified article when Normattiva rejects another article URN in the batch', async () => {
  discover();
  requests.push(
    ['/atto/dettaglio-atto-urn', detail(article('93-ter', comma('1.', 'Testo valido.')))],
    [
      '/atto/dettaglio-atto-urn',
      Response.json({ code: '1003', message: 'urn assente o non valido' }, { status: 400 }),
    ],
  );
  expect(
    (await provision({ provisions: ['art. 93-ter', 'art. 99999'], original: true })).data,
  ).toMatchObject({
    results: [
      { status: 'found', text_markdown: expect.stringContaining('Testo valido.') },
      {
        status: 'unsupported_address',
        address: { article: '99999' },
        guidance: expect.stringContaining('italylaw_get_act'),
      },
    ],
    unprocessed: [],
  });
});

it('keeps an unrelated blank 404 envelope with extra data as an upstream rejection', async () => {
  discover();
  requests.push([
    '/atto/dettaglio-atto-urn',
    Response.json({ message: '', code: null, other: 'route unavailable' }, { status: 404 }),
  ]);
  expect(await provision({ provisions: ['art. 89'], original: true })).toMatchObject({
    isError: true,
    data: { error: { data: { reason: 'upstream_rejected' } } },
    text: expect.stringContaining('upstream_rejected'),
  });
});

it('returns a versioned annex reference for the index and keeps the neighboring result', async () => {
  discover();
  requests.push(
    ['/atto/dettaglio-atto-urn', detail(article('94', comma('1.')))],
    ['/atto/dettaglio-atto-urn', detail(attachmentIndex)],
  );
  expect(
    (
      await provision({
        provisions: ['art. 94', { article: '1', annex: 1 }],
        as_of: '2024-07-01',
      })
    ).data,
  ).toMatchObject({
    results: [
      { address: { article: '94' }, status: 'found' },
      {
        address: { article: '1', annex: 1 },
        status: 'unsupported_address',
        guidance: expect.stringContaining('attachment index'),
        normattiva_url: expect.stringContaining(';1:1~art1!vig=2024-07-01'),
      },
    ],
    unprocessed: [],
  });
});

it('does not label unnumbered legal prose after an index heading as an attachment index', async () => {
  discover();
  requests.push([
    '/atto/dettaglio-atto-urn',
    detail(
      attachmentIndex.replace(
        'Art. 1 - Primo articolo',
        'Art. 996 - Primo articolo<br>Il giudice provvede entro trenta giorni.',
      ),
    ),
  ]);
  const result = await provision({
    provisions: [{ article: '998', annex: 1 }],
    as_of: '2024-07-01',
  });
  expect(result.isError).toBe(true);
  expect(result.data).toMatchObject({
    error: { data: { reason: 'unexpected_upstream_response' } },
  });
});

it('rejects an index whose validity interval excludes the requested date', async () => {
  discover();
  requests.push(['/atto/dettaglio-atto-urn', detail(attachmentIndex, '20250101')]);
  const result = await provision({
    provisions: [{ article: '997', annex: 1 }],
    as_of: '2024-07-01',
  });
  expect(result.isError).toBe(true);
  expect(result.data).toMatchObject({
    error: { data: { reason: 'unexpected_upstream_response' } },
  });
});

it.each([
  [{ original: true }, '@originale'],
  [{ as_of: '2024-07-01' }, '!vig=2024-07-01'],
] as const)(
  'links unnumbered annex articles to the selected version %j and supports whole-article retry',
  async (version, suffix) => {
    discover();
    requests.push([
      '/atto/dettaglio-atto-urn',
      detail('<span class="attachment-just-text">Allegato 2<br>Art. 95<br>Testo integrale.</span>'),
    ]);
    const narrower = { article: '95', annex: 2, comma: '1', letter: 'a' };
    const url = `https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:2000-01-01;1:2~art95${suffix}`;
    expect((await provision({ ...version, provisions: [narrower] })).data).toMatchObject({
      results: [
        {
          address: narrower,
          status: 'unsupported_address',
          guidance: expect.stringContaining('omit the comma and letter selectors'),
          normattiva_url: url,
        },
      ],
    });
    discover();
    expect(
      (await provision({ ...version, provisions: [{ article: '95', annex: 2 }] })).data,
    ).toMatchObject({
      results: [
        { status: 'found', text_markdown: 'Art. 95\n\nTesto integrale.', normattiva_url: url },
      ],
    });
  },
);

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

it.each([
  ['wrong publication', detail(article('90', comma('1.')), '20240101', '99999999', '000G0099')],
  ['wrong article', detail(article('91', comma('1.')))],
  [
    'wrong annex',
    detail('<span class="attachment-just-text">Allegato 2<br>Art. 90<br>1. Testo.</span>'),
  ],
  ['malformed HTML', detail('<p>Risposta senza articolo.</p>')],
  ['malformed index validity', detail(attachmentIndex, '20241301')],
  [
    'partial index fingerprint',
    detail(
      '<span class="attachment-just-text">INDICE GENERALE<br>Allegato 1 - Testo<br>Art. 91 - Testo</span>',
    ),
  ],
] as const)('rejects a %s for an annex article request', async (_case, response) => {
  discover();
  requests.push(['/atto/dettaglio-atto-urn', response]);
  expect(await provision({ provisions: [{ article: '90', annex: 1 }] })).toMatchObject({
    isError: true,
    data: { error: { data: { reason: 'unexpected_upstream_response' } } },
    text: expect.stringContaining('unexpected_upstream_response'),
  });
});

it('returns an ordered prefix at the provision cap and leaves the remaining selector intact', async () => {
  discover();
  requests.push(['/atto/dettaglio-atto', detail(article('92', comma('1.')))]);
  const selectors = [...Array<string>(10).fill('art. 92'), 'art. 93'];
  const result = await provision({ provisions: selectors });
  expect(result.data).toMatchObject({
    results: Array(10).fill({ address: { article: '92' }, status: 'found' }),
    unprocessed: ['art. 93'],
    notices: [expect.stringContaining('Resubmit')],
  });
});

it('rejects an invalid selector before any upstream request', async () => {
  expect(await provision({ provisions: ['comma 2'] })).toMatchObject({
    isError: true,
    data: { error: { data: { reason: 'invalid_selection' } } },
    text: expect.stringContaining('invalid_selection'),
  });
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
