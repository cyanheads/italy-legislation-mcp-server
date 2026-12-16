/** @fileoverview Provision recovery and comma boundaries at the MCP and HTTP seams. */

import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { getProvisionTool } from '@/mcp-server/tools/definitions/get-provision.tool.js';
import { actFromDetail } from '@/services/normattiva/act-from-detail.js';
import { cacheCurrentExport } from '@/services/normattiva/current-export-cache.js';
import { getProvision } from '@/services/normattiva/provision-service.js';
import { readFixture } from '../helpers/fixtures.js';

const act = { codice_redazionale: '000G0001', data_gu: '2000-01-05' };
const attachmentIndex =
  '<div class="bodyTesto"><div class="article-div-akn"><span class="attachment-just-text"><br>INDICE GENERALE<br>Allegato 1 - <a href="https://www.normattiva.it/">Codice</a><br>Allegato 2 - Norme<br>INDICE SOMMARIO<br>ALLEGATO 1<br>Art. 1 - Primo articolo<br>Art. 2 - Secondo articolo<br>ALLEGATO 2<br>Art. 1 - Altro articolo</span></div></div>';
type Answer = Response | Error;
const requests: Array<
  [path: string, response: Answer | (() => Answer), body?: Record<string, unknown>]
> = [];
const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
  const exchange = requests.shift();
  if (!exchange) throw new Error('Unexpected provision request.');
  expect(String(url)).toBe(
    `https://api.normattiva.it/t/normattiva.api/bff-opendata/v1/api/v1${exchange[0]}`,
  );
  if (exchange[2]) expect(JSON.parse(String(init?.body))).toMatchObject(exchange[2]);
  const answer = typeof exchange[1] === 'function' ? exchange[1]() : exchange[1];
  if (answer instanceof Error) throw answer;
  return answer;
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

/** The guidance of each item in a provision call's `results`, in input order. */
function guidances(data: unknown): string[] {
  return (data as { results: Array<{ guidance: string }> }).results.map(({ guidance }) => guidance);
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
      {
        status: 'not_found',
        reason: 'selector_absent',
        guidance: expect.stringContaining('set outline to true, and omit comma and letter'),
      },
    ],
  });
});

it('gives each selector miss its own recovery, and each recovery reads the article', async () => {
  const letters =
    '<div class="point-akn"><b class="point-num-akn">a)</b>Prima.</div><div class="point-akn"><b class="point-num-akn">b)</b>Seconda.</div>';
  discover();
  requests.push([
    '/atto/dettaglio-atto',
    detail(
      article(
        '40',
        comma('1.', `Alinea:<div>${letters}</div>`) +
          comma('2.', 'Doppio.') +
          comma('2.', 'Ripetuto.') +
          comma('3.', 'Ultimo.'),
      ),
    ),
  ]);
  const misses = await provision({
    provisions: ['art. 40, comma 9', 'art. 40, comma 1, lettera z', 'art. 40, comma 2'],
  });
  expect(misses.data).toMatchObject({
    results: [
      {
        address: { article: '40', comma: '9' },
        status: 'not_found',
        reason: 'selector_absent',
        guidance: expect.stringContaining('set outline to true, and omit comma and letter'),
      },
      {
        address: { article: '40', comma: '1', letter: 'z' },
        status: 'not_found',
        reason: 'selector_absent',
        guidance: expect.stringContaining('omit letter: the comma text shows its lettere'),
      },
      {
        address: { article: '40', comma: '2' },
        status: 'not_found',
        reason: 'selector_absent',
        guidance: expect.stringContaining('spans the repeated label'),
      },
    ],
  });
  expect(misses.text).not.toContain('italylaw_get_act');

  discover();
  expect((await provision({ provisions: ['art. 40'], outline: true })).data).toMatchObject({
    results: [
      {
        status: 'outline',
        commi: [{ label: '1' }, { label: '2' }, { label: '2' }, { label: '3' }],
      },
    ],
  });
  discover();
  expect(
    (await provision({ provisions: ['art. 40, comma 1', 'art. 40', 'art. 40, comma 1..3'] })).data,
  ).toMatchObject({
    results: [
      { status: 'found', text_markdown: '1. Alinea:\n\na) Prima.\n\nb) Seconda.' },
      { status: 'found', text_markdown: expect.stringContaining('2. Doppio.\n\n2. Ripetuto.') },
      { status: 'found', text_markdown: expect.stringContaining('2. Doppio.\n\n2. Ripetuto.') },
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
        normattiva_url: expect.stringContaining(';1~art99999@originale'),
        guidance: expect.not.stringContaining('italylaw_get_act'),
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

const cpa = { codice_redazionale: '010G0127', data_gu: '2010-07-07' };

function discoverCpa() {
  requests.push([
    '/ricerca/avanzata',
    Response.json({
      listaAtti: [
        {
          codiceRedazionale: cpa.codice_redazionale,
          dataGU: cpa.data_gu,
          denominazioneAtto: 'DECRETO LEGISLATIVO',
          descrizioneAtto: 'DECRETO LEGISLATIVO 2 luglio 2010, n. 104',
          dataEmanazione: '2010-07-02',
          titoloAtto: 'Testo',
        },
      ],
      numeroAttiTrovati: 1,
    }),
  ]);
}

function cpaArticle(urnSuffix: string, articoloHtml: string): (typeof requests)[number] {
  return [
    '/atto/dettaglio-atto-urn',
    Response.json({
      data: {
        atto: {
          titolo: 'DECRETO LEGISLATIVO 2 luglio 2010, n. 104',
          articoloHtml,
          codiceRedazionale: cpa.codice_redazionale,
          dataGU: cpa.data_gu,
          articoloDataInizioVigenza: '20111208',
          articoloDataFineVigenza: '99999999',
        },
      },
    }),
    { urn: `urn:nir:stato:decreto.legislativo:2010-07-02;104${urnSuffix}` },
  ];
}

const absentArticle = (): Response => Response.json({ message: '', code: null }, { status: 404 });

it('reads c.p.a. articles at the second attachment, after the index, and links each one', async () => {
  discoverCpa();
  requests.push(
    cpaArticle(
      ':2~art31!vig=2024-07-01',
      '<span class="attachment-just-text">Art. 31<br>(Azione avverso il silenzio)<br>1. Testo integrale.</span>',
    ),
  );
  const result = await provision({ act: 'art. 31 c.p.a.', as_of: '2024-07-01' });
  expect(result.data).toMatchObject({
    results: [
      {
        status: 'found',
        address: { article: '31', annex: 2 },
        text_markdown: expect.stringContaining('Testo integrale.'),
        normattiva_url:
          'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legislativo:2010-07-02;104:2~art31!vig=2024-07-01',
      },
    ],
  });
});

it('reads the first article of an attachment printed under a lower number than its position', async () => {
  discoverCpa();
  requests.push(
    cpaArticle(':2~art1!vig=2024-07-01', readFixture('normattiva-dlgs104-2010-annex2-art1.html')),
    cpaArticle(
      ':3~art1!vig=2024-07-01',
      '<span class="attachment-just-text">ALLEGATO 2<br>Norme di attuazione<br>Art. 1<br>1. Presso ciascun ufficio.</span>',
    ),
  );
  const result = await provision({
    act: cpa,
    provisions: [
      { article: '1', annex: 2 },
      { article: '1', annex: 3 },
    ],
    as_of: '2024-07-01',
  });
  expect(result.isError).not.toBe(true);
  expect(result.data).toMatchObject({
    results: [
      {
        status: 'found',
        address: { article: '1', annex: 2 },
        label: 'Art. 1',
        text_markdown: expect.stringContaining(
          'La giurisdizione amministrativa assicura una tutela piena ed effettiva',
        ),
      },
      {
        status: 'found',
        address: { article: '1', annex: 3 },
        text_markdown: expect.stringContaining('Presso ciascun ufficio.'),
      },
    ],
  });
});

it('explains attachment numbering when an annex the caller chose lacks the article', async () => {
  discoverCpa();
  requests.push(
    ['/atto/dettaglio-atto-urn', absentArticle()],
    ['/atto/dettaglio-atto-urn', absentArticle()],
    ['/atto/dettaglio-atto-urn', absentArticle()],
  );
  const result = await provision({
    act: cpa,
    provisions: [{ article: '31', annex: 1 }, { article: '999', annex: 2 }, { article: '999' }],
    as_of: '2024-07-01',
  });
  expect(result.data).toMatchObject({
    results: Array(3).fill({ status: 'not_found', reason: 'article_absent' }),
  });
  const [chosen, codeAnnex, mainText] = guidances(result.data);
  expect(chosen).toMatch(/order of the act's attachments/);
  expect(chosen).toContain('retry with annex 2');
  expect(chosen).toContain('italylaw_get_act');
  for (const guidance of [codeAnnex, mainText]) {
    expect(guidance).toBe(
      'Call italylaw_get_act for the article outline or italylaw_list_versions for validity dates.',
    );
  }
});

it.each([1, 3])(
  'names the annex after an attachment index published as annex %i',
  async (annex) => {
    discoverCpa();
    requests.push(cpaArticle(`:${annex}~art31!vig=2024-07-01`, attachmentIndex));
    const result = await provision({
      act: cpa,
      provisions: [{ article: '31', annex }],
      as_of: '2024-07-01',
    });
    expect(result.data).toMatchObject({
      results: [
        {
          status: 'unsupported_address',
          normattiva_url: expect.stringContaining(`;104:${annex}~art31!vig=2024-07-01`),
        },
      ],
    });
    const [guidance] = guidances(result.data);
    expect(guidance).toContain('attachment index');
    expect(guidance).toContain(`annex ${annex + 1}`);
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
      {
        status: 'not_found',
        reason: 'selector_absent',
        guidance: expect.stringContaining('set outline to true, and omit comma and letter'),
      },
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

const dlgs36 = { codice_redazionale: '23G00044', data_gu: '2023-03-31' };
const l222 = { codice_redazionale: '26G00236', data_gu: '2026-12-02' };
const rdl = { codice_redazionale: '038U1578', data_gu: '1938-10-27' };
const rdlRow = {
  codiceRedazionale: rdl.codice_redazionale,
  dataGU: rdl.data_gu,
  denominazioneAtto: 'REGIO DECRETO-LEGGE',
  descrizioneAtto: 'REGIO DECRETO-LEGGE 17 ottobre 1938, n. 1578',
  dataEmanazione: '1938-10-17',
  numeroProvvedimento: '1578',
  titoloAtto: 'Testo',
};

const dpcm = { codice_redazionale: '26G00238', data_gu: '2026-12-03' };

function verbatimJson(body: string, status = 200) {
  return new Response(body, { status, headers: { 'content-type': 'application/json' } });
}

function searchRow(row: Record<string, unknown>) {
  return Response.json({ listaAtti: [row], numeroAttiTrovati: 1 });
}

function patchDetailAtto(raw: string, patch: Record<string, unknown>) {
  const parsed = JSON.parse(raw) as { data: { atto: Record<string, unknown> } };
  return Response.json({ ...parsed, data: { atto: { ...parsed.data.atto, ...patch } } });
}

function setClockAtLeast(iso: string) {
  const target = Date.parse(iso);
  if (Date.now() < target) vi.setSystemTime(target);
}

it('outlines and selects numbered commi and nested letters from captured art-just-text-akn markup', async () => {
  setClockAtLeast('2026-12-06T12:00:00Z');
  requests.push(
    ['/ricerca/avanzata', verbatimJson(capturedSearchDlgs36)],
    ['/atto/dettaglio-atto', verbatimJson(capturedDlgs36Art50Coords)],
  );
  const outlined = await provision({ act: dlgs36, provisions: [{ article: '50' }], outline: true });
  expect(outlined.isError).not.toBe(true);
  expect(outlined.data).toMatchObject({
    results: [
      {
        status: 'outline',
        label: 'Art. 50',
        commi: [
          { label: '1' },
          { label: '2' },
          { label: '2-bis' },
          { label: '3' },
          { label: '4' },
          { label: '5' },
          { label: '6' },
          { label: '7' },
          { label: '8' },
          { label: '9' },
        ],
      },
    ],
  });

  requests.push(['/ricerca/avanzata', verbatimJson(capturedSearchDlgs36)]);
  const selected = await provision({
    act: dlgs36,
    provisions: [
      { article: '50', comma: '1' },
      { article: '50', comma: '1', letter: 'a' },
      { article: '50', comma: '2-bis' },
      { article: '50', comma: '3' },
      { article: '50', comma: '99' },
      { article: '50', comma: '1', letter: 'z' },
    ],
  });
  expect(selected.isError).not.toBe(true);
  expect(selected.data).toMatchObject({
    results: [
      {
        status: 'found',
        text_markdown: expect.stringContaining('a) affidamento diretto per lavori'),
      },
      {
        status: 'found',
        text_markdown: expect.stringMatching(/^a\) affidamento diretto per lavori/),
      },
      {
        status: 'found',
        text_markdown: expect.stringContaining('2-bis. ((Le stazioni appaltanti'),
      },
      {
        status: 'found',
        text_markdown: expect.stringContaining('3. ((COMMA ABROGATO DAL'),
      },
      {
        status: 'not_found',
        reason: 'selector_absent',
        guidance: expect.stringContaining('set outline to true, and omit comma and letter'),
      },
      {
        status: 'not_found',
        reason: 'selector_absent',
        guidance: expect.stringContaining('omit letter: the comma text shows its lettere'),
      },
    ],
  });
});

it('resolves an uncoded data.lista entry matching the requested GU publication and checks same-day uniqueness', async () => {
  requests.push(
    ['/ricerca/avanzata', verbatimJson(capturedSearchDlgs36)],
    ['/atto/dettaglio-atto-urn', verbatimJson(capturedDlgs36Art50Urn20241230)],
    ['/ricerca/avanzata', verbatimJson(capturedSearchDlgs36)],
  );
  const result = await provision({
    act: dlgs36,
    provisions: [{ article: '50', comma: '1', letter: 'a' }],
    as_of: '2024-12-30',
  });
  expect(result.isError).not.toBe(true);
  expect(result.data).toMatchObject({
    act: { codice_redazionale: '23G00044', data_gu: '2023-03-31', numero_gu: '77' },
    results: [
      {
        status: 'found',
        label: 'Art. 50',
        valid_from: '2023-04-01',
        valid_to: '2024-12-30',
        scheduled: false,
        text_markdown: expect.stringMatching(/^a\) affidamento diretto/),
      },
    ],
  });
});

it('surfaces ambiguity when sameDayPublications finds multiple publications on the uncoded candidate GU date', async () => {
  const parsedSearch = JSON.parse(capturedSearchDlgs36) as {
    listaAtti: Array<Record<string, unknown>>;
    numeroAttiTrovati: number;
  };
  const sameDayPair = Response.json({
    ...parsedSearch,
    listaAtti: [
      parsedSearch.listaAtti[0],
      { ...parsedSearch.listaAtti[0], codiceRedazionale: '23G00999' },
    ],
    numeroAttiTrovati: 2,
  });
  requests.push(
    ['/ricerca/avanzata', verbatimJson(capturedSearchDlgs36)],
    ['/atto/dettaglio-atto-urn', verbatimJson(capturedDlgs36Art50Urn20241230)],
    ['/ricerca/avanzata', sameDayPair],
  );
  const result = await provision({
    act: dlgs36,
    provisions: [{ article: '50' }],
    as_of: '2024-12-29',
  });
  expect(result.isError).not.toBe(true);
  expect(result.data).toMatchObject({
    results: [
      {
        status: 'ambiguous',
        candidates: [
          { codice_redazionale: '23G00044', data_gu: '2023-03-31' },
          { codice_redazionale: '23G00999', data_gu: '2023-03-31' },
        ],
      },
    ],
  });
});

it('fails closed when uncoded data.lista candidates do not uniquely match the verified publication', async () => {
  discover();
  requests.push(['/atto/dettaglio-atto-urn', verbatimJson(capturedDlgs36Art50Urn20241230)]);
  const unmatched = await provision({ provisions: ['art. 50'], as_of: '2024-12-30' });
  expect(unmatched.isError).toBe(true);
  expect(unmatched.data).toMatchObject({
    error: { data: { reason: 'unexpected_upstream_response' } },
  });

  const parsedLista = JSON.parse(capturedDlgs36Art50Urn20241230) as {
    data: { atto: null; lista: Array<Record<string, unknown>> };
  };
  const duplicated = Response.json({
    ...parsedLista,
    data: { atto: null, lista: [parsedLista.data.lista[0], parsedLista.data.lista[0]] },
  });
  requests.push(
    ['/ricerca/avanzata', verbatimJson(capturedSearchDlgs36)],
    ['/atto/dettaglio-atto-urn', duplicated],
  );
  const dupResult = await provision({
    act: dlgs36,
    provisions: [{ article: '50' }],
    as_of: '2024-12-28',
  });
  expect(dupResult.isError).toBe(true);
  expect(dupResult.data).toMatchObject({
    error: { data: { reason: 'unexpected_upstream_response' } },
  });
});

it('resolves an uncoded data.lista candidate without relying on sottoTitolo', async () => {
  const parsedLista = JSON.parse(capturedDlgs36Art50Urn20241230) as {
    data: { atto: null; lista: Array<Record<string, unknown>> };
  };
  const noSubtitle = Response.json({
    ...parsedLista,
    data: {
      atto: null,
      lista: parsedLista.data.lista.map((entry) => ({ ...entry, sottoTitolo: null })),
    },
  });
  requests.push(
    ['/ricerca/avanzata', verbatimJson(capturedSearchDlgs36)],
    ['/atto/dettaglio-atto-urn', noSubtitle],
    ['/ricerca/avanzata', verbatimJson(capturedSearchDlgs36)],
  );
  const result = await provision({
    act: dlgs36,
    provisions: [{ article: '50', comma: '1' }],
    as_of: '2024-12-27',
  });
  expect(result.isError).not.toBe(true);
  expect(result.data).toMatchObject({
    results: [{ status: 'found', valid_from: '2023-04-01', valid_to: '2024-12-30' }],
  });
});

it('reports vacatio legis as not_yet_in_force with valid_from, scheduled: true, and URN guidance in one upstream call', async () => {
  setClockAtLeast('2026-12-06T12:00:00Z');
  requests.push(
    ['/ricerca/avanzata', searchRow(capturedRow26G00236)],
    ['/atto/dettaglio-atto', verbatimJson(capturedL222Art1CoordsToday)],
  );
  const result = await provision({ act: l222, provisions: [{ article: '1' }] });
  expect(result.isError).not.toBe(true);
  expect(result.data).toMatchObject({
    results: [
      {
        address: { article: '1' },
        status: 'not_found',
        reason: 'not_yet_in_force',
        valid_from: '2026-12-17',
        scheduled: true,
        guidance: expect.stringMatching(/2026-12-17[\s\S]*as_of[\s\S]*original/i),
      },
    ],
  });
});

it('accepts DPC detail type code for PCM_DPC acts and offers their dated and original versions', async () => {
  setClockAtLeast('2026-12-06T12:00:00Z');
  const parsedDetail = JSON.parse(capturedDpcmArt1CoordsToday) as {
    data: { atto: Parameters<typeof actFromDetail>[0] };
  };
  expect(actFromDetail(parsedDetail.data.atto, dpcm)).toMatchObject({
    type_code: 'PCM_DPC',
    type: 'DECRETO DEL PRESIDENTE DEL CONSIGLIO DEI MINISTRI',
    codice_redazionale: '26G00238',
    data_gu: '2026-12-03',
  });

  requests.push(
    ['/ricerca/avanzata', searchRow(capturedRow26G00238)],
    ['/atto/dettaglio-atto', verbatimJson(capturedDpcmArt1CoordsToday)],
  );
  const result = await provision({ act: dpcm, provisions: [{ article: '1' }] });
  expect(result.isError).not.toBe(true);
  expect(result.data).toMatchObject({
    act: { type_code: 'PCM_DPC', codice_redazionale: '26G00238', data_gu: '2026-12-03' },
    results: [
      {
        address: { article: '1' },
        status: 'not_found',
        reason: 'not_yet_in_force',
        valid_from: '2026-12-18',
        scheduled: true,
        guidance: expect.stringContaining('2026-12-18'),
      },
    ],
  });
  const [guidance] = guidances(result.data);
  expect(guidance).toMatch(/as_of set to 2026-12-18 or later, or set original to true/);
});

it('still rejects known type-code mismatches and unverified unknown type codes without a matching description', async () => {
  setClockAtLeast('2026-12-06T12:00:00Z');
  requests.push(
    ['/ricerca/avanzata', searchRow(capturedRow26G00238)],
    [
      '/atto/dettaglio-atto',
      patchDetailAtto(capturedDpcmArt1CoordsToday, { tipoProvvedimentoCodice: 'PLE' }),
    ],
  );
  const knownMismatch = await provision({ act: dpcm, provisions: [{ article: '2' }] });
  expect(knownMismatch.isError).toBe(true);
  expect(knownMismatch.data).toMatchObject({
    error: { data: { reason: 'unexpected_upstream_response' } },
  });

  requests.push(
    ['/ricerca/avanzata', searchRow(capturedRow26G00238)],
    [
      '/atto/dettaglio-atto',
      patchDetailAtto(capturedDpcmArt1CoordsToday, { tipoProvvedimentoDescrizione: null }),
    ],
  );
  const unknownWithoutDesc = await provision({ act: dpcm, provisions: [{ article: '3' }] });
  expect(unknownWithoutDesc.isError).toBe(true);
  expect(unknownWithoutDesc.data).toMatchObject({
    error: { data: { reason: 'unexpected_upstream_response' } },
  });
});

it('keeps historical vacatio legis placeholders and genuine 404 misses as article_absent without valid_from', async () => {
  setClockAtLeast('2026-12-06T12:00:00Z');
  const dlgs211 = { codice_redazionale: '26G00231', data_gu: '2026-11-21' };
  const row26G00231 = {
    codiceRedazionale: '26G00231',
    dataGU: '2026-11-21',
    numeroGU: '272',
    denominazioneAtto: 'DECRETO LEGISLATIVO',
    descrizioneAtto: 'DECRETO LEGISLATIVO 6 novembre 2026, n. 211',
    dataEmanazione: '2026-11-06T00:00:00Z',
    numeroProvvedimento: '211',
    titoloAtto: '[Attuazione della direttiva (UE) 2024/2853 (26G00231)]',
  };
  requests.push(
    ['/ricerca/avanzata', searchRow(row26G00231)],
    ['/atto/dettaglio-atto-urn', verbatimJson(capturedDlgs211Art1Urn20261205)],
    ['/ricerca/avanzata', searchRow(row26G00231)],
  );
  const historical = await provision({
    act: dlgs211,
    provisions: [{ article: '1' }],
    as_of: '2026-12-05',
  });
  expect(historical.isError).not.toBe(true);
  expect(historical.data).toMatchObject({
    results: [{ status: 'not_found', reason: 'article_absent' }],
  });
  const histItem = (historical.data as { results: Array<Record<string, unknown>> }).results[0];
  expect(histItem).not.toHaveProperty('valid_from');
  expect(histItem).not.toHaveProperty('scheduled');

  requests.push(
    ['/ricerca/avanzata', searchRow(capturedRow26G00236)],
    ['/atto/dettaglio-atto-urn', verbatimJson('{"message":"","code":null}', 404)],
  );
  const miss404 = await provision({
    act: l222,
    provisions: [{ article: '9999' }],
    as_of: '2026-12-05',
  });
  expect(miss404.isError).not.toBe(true);
  expect(miss404.data).toMatchObject({
    results: [{ status: 'not_found', reason: 'article_absent' }],
  });
  const missItem = (miss404.data as { results: Array<Record<string, unknown>> }).results[0];
  expect(missItem).not.toHaveProperty('valid_from');
  expect(missItem).not.toHaveProperty('scheduled');

  requests.push(
    ['/ricerca/avanzata', searchRow(capturedRow26G00236)],
    [
      '/atto/dettaglio-atto',
      patchDetailAtto(capturedL222Art1CoordsToday, { articoloDataFineVigenza: '99999999' }),
    ],
  );
  const openZero = await provision({ act: l222, provisions: [{ article: '1' }] });
  expect(openZero.isError).toBe(true);
  expect(openZero.data).toMatchObject({
    error: { data: { reason: 'unexpected_upstream_response' } },
  });

  requests.push(
    ['/ricerca/avanzata', searchRow(capturedRow26G00236)],
    [
      '/atto/dettaglio-atto',
      patchDetailAtto(capturedL222Art1CoordsToday, { articoloDataFineVigenza: '99991231' }),
    ],
  );
  const maxYearEnd = await provision({ act: l222, provisions: [{ article: '1' }] });
  expect(maxYearEnd.isError).not.toBe(true);
  expect(maxYearEnd.data).toMatchObject({
    results: [{ status: 'not_found', reason: 'article_absent' }],
  });
});

/**
 * The captured DPCM restated as a plain decree, a type without a URN token, whose articles are
 * therefore read by publication coordinates alone.
 */
const decree = { codice_redazionale: '26G00238', data_gu: '2026-12-03' };

function decreeDetail(patch: Record<string, unknown> = {}) {
  return patchDetailAtto(capturedDpcmArt1CoordsToday, {
    titolo: 'DECRETO 14 ottobre 2026, n. 223',
    tipoProvvedimentoCodice: 'DCT',
    tipoProvvedimentoDescrizione: 'DECRETO',
    ...patch,
  });
}

const decreeActUrl = 'https://www.normattiva.it/eli/id/2026/12/03/26G00238/CONSOLIDATED';
const decreeVacatioSelectors = [
  'art. 1',
  'art. 1, comma 1',
  'art. 1, comma 1, lettera a',
  'art. 999',
];

/** The decree's search row, one captured placeholder per vacatio selector, then the captured 404 miss. */
function queueDecreeVacatioBatch() {
  requests.push(
    ['/ricerca/avanzata', searchRow(decreeRow)],
    ['/atto/dettaglio-atto', decreeDetail()],
    ['/atto/dettaglio-atto', decreeDetail()],
    ['/atto/dettaglio-atto', decreeDetail()],
    ['/atto/dettaglio-atto', verbatimJson(capturedDpcmArt999Coords404, 404)],
  );
}

function queueDecreeOutline() {
  requests.push(
    ['/ricerca/avanzata', searchRow(decreeRow)],
    ['/atto/dettaglio-atto', decreeDetail()],
    ['/atto/dettaglio-atto', decreeDetail()],
  );
}

it('keeps no-URN vacatio reads on or before the placeholder end as not_yet_in_force for every selector shape', async () => {
  setClockAtLeast('2026-12-06T12:00:00Z');
  const notYet = {
    status: 'not_found',
    reason: 'not_yet_in_force',
    valid_from: '2026-12-18',
    scheduled: true,
  };
  queueDecreeVacatioBatch();
  const batch = await provision({
    act: decree,
    provisions: decreeVacatioSelectors,
    as_of: '2026-12-17',
  });
  expect(batch.isError).not.toBe(true);
  expect(batch.data).toMatchObject({
    results: [
      { address: { article: '1' }, ...notYet },
      { address: { article: '1', comma: '1' }, ...notYet },
      { address: { article: '1', comma: '1', letter: 'a' }, ...notYet },
      { address: { article: '999' }, status: 'not_found', reason: 'article_absent' },
    ],
    unprocessed: [],
  });

  queueDecreeOutline();
  const outlined = await provision({
    act: decree,
    provisions: ['art. 1', 'art. 1, comma 1'],
    as_of: '2026-12-17',
    outline: true,
  });
  expect(outlined.data).toMatchObject({ results: [notYet, notYet] });
});

it('tells no-URN callers to wait for entry into force rather than request a later date', async () => {
  setClockAtLeast('2026-12-06T12:00:00Z');
  requests.push(
    ['/ricerca/avanzata', searchRow(decreeRow)],
    ['/atto/dettaglio-atto', decreeDetail()],
  );
  const result = await provision({ act: decree, provisions: ['art. 1'] });
  expect(result.data).toMatchObject({
    act: { normattiva_url: decreeActUrl },
    results: [{ status: 'not_found', reason: 'not_yet_in_force', valid_from: '2026-12-18' }],
  });
  const [guidance] = guidances(result.data);
  expect(guidance).toMatch(/Repeat the call without a date on or after 2026-12-18 \(Rome date\)/);
  expect(guidance).toContain(decreeActUrl);
  expect(guidance).not.toMatch(/as_of|original|italylaw_get_act/);
});

it('tells no-URN callers who ask before publication to read the current text without as_of', async () => {
  setClockAtLeast('2026-12-06T12:00:00Z');
  requests.push(['/ricerca/avanzata', searchRow(decreeRow)]);
  const result = await provision({ act: decree, provisions: ['art. 1'], as_of: '2026-12-01' });
  expect(result.data).toMatchObject({
    results: [{ status: 'not_found', reason: 'date_before_publication' }],
  });
  const [guidance] = guidances(result.data);
  expect(guidance).toMatch(/published on 2026-12-03\b.*without a date/);
  expect(guidance).not.toContain('as_of');
  expect(requests).toHaveLength(0);
});

it.each(['2026-12-18', '2026-12-25'])(
  'returns item-level unsupported_address naming the entry date for a no-URN vacatio read at %s',
  async (as_of) => {
    setClockAtLeast('2026-12-06T12:00:00Z');
    const unreadable = {
      status: 'unsupported_address',
      guidance: expect.stringContaining('can be read from 2026-12-18 (Rome date)'),
    };
    queueDecreeVacatioBatch();
    const batch = await provision({ act: decree, provisions: decreeVacatioSelectors, as_of });
    expect(batch.isError).not.toBe(true);
    expect(batch.data).toMatchObject({
      act: { normattiva_url: decreeActUrl },
      date_selection: { kind: 'date', as_of },
      results: [
        { address: { article: '1' }, ...unreadable },
        { address: { article: '1', comma: '1' }, ...unreadable },
        { address: { article: '1', comma: '1', letter: 'a' }, ...unreadable },
        { address: { article: '999' }, status: 'not_found', reason: 'article_absent' },
      ],
      unprocessed: [],
    });
    for (const guidance of guidances(batch.data).slice(0, 3)) {
      expect(guidance).toContain('enters into force on 2026-12-18');
      expect(guidance).toContain(decreeActUrl);
      expect(guidance).not.toMatch(/as_of|original|italylaw_get_act/);
    }

    queueDecreeOutline();
    const outlined = await provision({
      act: decree,
      provisions: ['art. 1', 'art. 1, comma 1'],
      as_of,
      outline: true,
    });
    expect(outlined.isError).not.toBe(true);
    expect(outlined.data).toMatchObject({ results: [unreadable, unreadable] });
  },
);

it.each([
  [
    'label-line',
    { article: '1' },
    '<h2 class="article-num-akn" id="art_1">Art. 1</h2><span class="art-just-text-akn">Art. 1<br> NON ANCORA ESISTENTE O VIGENTE.<br></span>',
  ],
  [
    'bis article',
    { article: '1', suffix: 'bis' },
    '<h2 class="article-num-akn" id="art_1-bis">Art. 1-bis</h2><span class="art-just-text-akn"> NON ANCORA ESISTENTE O VIGENTE<br></span>',
  ],
] as const)(
  'reads the %s placeholder after its end like the captured form',
  async (_case, address, articoloHtml) => {
    setClockAtLeast('2026-12-06T12:00:00Z');
    requests.push(
      ['/ricerca/avanzata', searchRow(decreeRow)],
      ['/atto/dettaglio-atto', decreeDetail({ articoloHtml })],
    );
    const result = await provision({ act: decree, provisions: [address], as_of: '2026-12-25' });
    expect(result.isError).not.toBe(true);
    expect(result.data).toMatchObject({
      results: [
        {
          address,
          status: 'unsupported_address',
          guidance: expect.stringContaining('can be read from 2026-12-18 (Rome date)'),
        },
      ],
    });
  },
);

it.each<[string, () => Array<[string, Response]>, typeof decree, string]>([
  [
    'a coordinates placeholder that ended before today',
    () => [
      ['/ricerca/avanzata', searchRow(decreeRow)],
      ['/atto/dettaglio-atto', decreeDetail({ articoloDataFineVigenza: '20261205' })],
    ],
    decree,
    '2026-12-25',
  ],
  [
    'a coordinates zero start without the placeholder marker',
    () => [
      ['/ricerca/avanzata', searchRow(decreeRow)],
      [
        '/atto/dettaglio-atto',
        decreeDetail({
          articoloHtml:
            '<h2 class="article-num-akn" id="art_1">Art. 1</h2><span class="art-just-text-akn"> 1. Testo vigente.<br></span>',
        }),
      ],
    ],
    decree,
    '2026-12-25',
  ],
  [
    'a URN placeholder',
    () => [
      ['/ricerca/avanzata', searchRow(capturedRow26G00236)],
      ['/atto/dettaglio-atto-urn', verbatimJson(capturedL222Art1CoordsToday)],
      ['/ricerca/avanzata', searchRow(capturedRow26G00236)],
    ],
    l222,
    '2026-12-20',
  ],
])(
  'keeps %s read after its end as unexpected_upstream_response',
  async (_case, exchanges, target, as_of) => {
    setClockAtLeast('2026-12-06T12:00:00Z');
    requests.push(...exchanges());
    const result = await provision({ act: target, provisions: [{ article: '1' }], as_of });
    expect(result.isError).toBe(true);
    expect(result.data).toMatchObject({
      error: { data: { reason: 'unexpected_upstream_response' } },
    });
  },
);

it.each<
  [
    string,
    () => Array<[string, Response]>,
    Record<string, unknown>,
    Record<string, unknown>,
    boolean,
  ]
>([
  [
    'the original text of an act without a URN',
    () => [['/ricerca/avanzata', searchRow(decreeRow)]],
    { act: decree, provisions: ['art. 1'], original: true },
    { guidance: expect.stringContaining('original text cannot be read') },
    false,
  ],
  [
    'a dated version of an act without a URN',
    () => [
      ['/ricerca/avanzata', searchRow(decreeRow)],
      [
        '/atto/dettaglio-atto',
        decreeDetail({
          articoloHtml:
            '<h2 class="article-num-akn" id="art_1">Art. 1</h2><span class="art-just-text-akn"> 1. Testo vigente.<br></span>',
          articoloDataInizioVigenza: '20261205',
          articoloDataFineVigenza: '99999999',
        }),
      ],
    ],
    { act: decree, provisions: ['art. 1'], as_of: '2026-12-04' },
    { guidance: expect.stringContaining('text in force on the requested date cannot be read') },
    false,
  ],
  [
    "today's annex article of an act without a URN",
    () => [['/ricerca/avanzata', searchRow(decreeRow)]],
    { act: decree, provisions: [{ article: '1', annex: 1 }] },
    { guidance: expect.stringContaining('pass the path that holds the provision as part') },
    true,
  ],
  [
    "today's annex article of an act no export can be requested for",
    () => [
      [
        '/ricerca/avanzata',
        searchRow({
          ...decreeRow,
          numeroAtto: null,
          numeroAttoAlfanumerico: null,
          numeroProvvedimento: null,
          descrizioneAtto: 'DECRETO 14 ottobre 2026',
        }),
      ],
    ],
    { act: decree, provisions: [{ article: '1', annex: 1 }] },
    { guidance: expect.stringContaining('could not return this address') },
    false,
  ],
  [
    'the original text of a regio decreto-legge, whose URN only links',
    () => [['/ricerca/avanzata', searchRow(rdlRow)]],
    { act: rdl, provisions: ['art. 17'], original: true },
    {
      normattiva_url:
        'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:regio.decreto.legge:1938-10-17;1578~art17@originale',
      guidance: expect.stringMatching(
        /original text cannot be read .* normattiva_url, which keeps the requested version/,
      ),
    },
    false,
  ],
  [
    "today's annex article of a regio decreto-legge",
    () => [['/ricerca/avanzata', searchRow(rdlRow)]],
    { act: rdl, provisions: [{ article: '1', annex: 1 }] },
    { normattiva_url: expect.stringContaining(';1578:1~art1!vig=') },
    true,
  ],
  [
    'a dated version of a URN act',
    () => {
      discover();
      return [['/atto/dettaglio-atto-urn', detail(article('42', comma('1.')), '20250101')]];
    },
    { provisions: ['art. 42'], as_of: '2024-07-01' },
    {
      normattiva_url: expect.stringContaining(';1~art42!vig=2024-07-01'),
      guidance: expect.stringContaining('keeps the requested version'),
    },
    false,
  ],
  [
    "today's version of a URN act",
    () => {
      discover();
      return [['/atto/dettaglio-atto', detail(article('43', comma('1.')), '20270101')]];
    },
    { provisions: ['art. 43'] },
    {
      normattiva_url: expect.stringContaining(';1~art43!vig=2026-12-06'),
      guidance: expect.stringContaining('italylaw_get_act for the current outline'),
    },
    true,
  ],
])(
  'names only routes that serve %s in unsupported_address guidance',
  async (_case, exchanges, input, expected, offersCurrentOutline) => {
    setClockAtLeast('2026-12-06T12:00:00Z');
    requests.push(...exchanges());
    const result = await provision(input);
    expect(result.isError).not.toBe(true);
    expect(result.data).toMatchObject({
      results: [{ status: 'unsupported_address', ...expected }],
    });
    const [guidance] = guidances(result.data);
    expect(guidance).toContain(input.act === decree ? decreeActUrl : 'normattiva_url');
    expect(guidance?.includes('italylaw_get_act')).toBe(offersCurrentOutline);
  },
);

const dpcm2013 = { codice_redazionale: '14G00008', data_gu: '2014-01-20' };
const dpcm2013Row = {
  codiceRedazionale: dpcm2013.codice_redazionale,
  dataGU: dpcm2013.data_gu,
  denominazioneAtto: 'DECRETO DEL PRESIDENTE DEL CONSIGLIO DEI MINISTRI',
  descrizioneAtto: 'DECRETO DEL PRESIDENTE DEL CONSIGLIO DEI MINISTRI 5 dicembre 2013, n. 159',
  dataEmanazione: '2013-12-05',
  numeroProvvedimento: '159',
  titoloAtto: 'Testo',
};

/** A DPCM article as both routes return it: type code DPC and no publication code. */
function dpcm2013Detail(articleNumber: string, start?: string, end = '99999999') {
  return Response.json({
    data: {
      atto: {
        titolo: dpcm2013Row.descrizioneAtto,
        tipoProvvedimentoDescrizione: dpcm2013Row.denominazioneAtto,
        tipoProvvedimentoCodice: 'DPC',
        annoProvvedimento: 2013,
        meseProvvedimento: 12,
        giornoProvvedimento: 5,
        numeroProvvedimento: 159,
        annoGU: 2014,
        meseGU: 1,
        giornoGU: 20,
        codiceRedazionale: null,
        articoloHtml: article(articleNumber, comma('1.', `Testo ${articleNumber}.`)),
        ...(start && { articoloDataInizioVigenza: start, articoloDataFineVigenza: end }),
      },
    },
  });
}

const dpcm2013Urn = (suffix: string) => ({
  urn: `urn:nir:stato:decreto.del.presidente.del.consiglio.dei.ministri:2013-12-05;159${suffix}`,
});
const connectionReset = () => Object.assign(new Error('socket closed'), { code: 'ECONNRESET' });

it('reads dated and original DPCM articles by URN and searches their publication once per call', async () => {
  const dated = ['2', '3', '4'];
  requests.push(['/ricerca/avanzata', searchRow(dpcm2013Row)]);
  for (const [index, number] of dated.entries()) {
    requests.push([
      '/atto/dettaglio-atto-urn',
      dpcm2013Detail(number, '20140204', '20230101'),
      dpcm2013Urn(`~art${number}!vig=2020-01-01`),
    ]);
    if (index === 0) requests.push(['/ricerca/avanzata', searchRow(dpcm2013Row)]);
  }
  const result = await provision({
    act: 'DPCM 159/2013',
    provisions: dated,
    as_of: '2020-01-01',
  });
  expect(result.data).toMatchObject({
    act: dpcm2013Urn(''),
    results: dated.map((number) => ({
      status: 'found',
      text_markdown: expect.stringContaining(`Testo ${number}.`),
      valid_from: '2014-02-04',
      valid_to: '2023-01-01',
      normattiva_url: expect.stringContaining(`;159~art${number}!vig=2020-01-01`),
    })),
  });

  requests.push(
    ['/ricerca/avanzata', searchRow(dpcm2013Row)],
    ['/atto/dettaglio-atto-urn', dpcm2013Detail('2'), dpcm2013Urn('~art2@originale')],
    ['/ricerca/avanzata', searchRow(dpcm2013Row)],
  );
  const original = await provision({ act: dpcm2013, provisions: ['2'], original: true });
  expect(original.data).toMatchObject({ results: [{ status: 'found' }] });
});

it('reads today by publication coordinates even when the act was cited, with or without validity dates', async () => {
  requests.push(
    ['/ricerca/avanzata', searchRow(dpcm2013Row)],
    [
      '/atto/dettaglio-atto',
      dpcm2013Detail('5', '20140204'),
      { codiceRedazionale: '14G00008', dataGU: '2014-01-20', idArticolo: 5, sottoArticolo: 1 },
    ],
    ['/atto/dettaglio-atto', dpcm2013Detail('6'), { idArticolo: 6 }],
  );
  const result = await provision({ act: 'DPCM 159/2013', provisions: ['5', '6'] });
  expect(result.data).toMatchObject({
    results: [
      { status: 'found', valid_from: '2014-02-04', valid_to: null },
      { status: 'found', text_markdown: expect.stringContaining('Testo 6.') },
    ],
  });
  expect((result.data as { results: object[] }).results[1]).not.toHaveProperty('valid_from');
});

it('answers a refused dated read from the current form only when its validity covers the date', async () => {
  requests.push(
    ['/ricerca/avanzata', searchRow(dpcm2013Row)],
    ['/atto/dettaglio-atto-urn', connectionReset()],
    ['/atto/dettaglio-atto-urn', connectionReset()],
    ['/atto/dettaglio-atto', dpcm2013Detail('7', '20140204'), { idArticolo: 7 }],
    ['/atto/dettaglio-atto', dpcm2013Detail('8', '20230102'), { idArticolo: 8 }],
    ['/atto/dettaglio-atto', dpcm2013Detail('9'), { idArticolo: 9 }],
    ['/atto/dettaglio-atto', new Response('', { status: 403 }), { idArticolo: 10 }],
  );
  const result = await provision({
    act: dpcm2013,
    provisions: ['7', '8', '9', '10', '11'],
    as_of: '2020-01-01',
  });
  expect(result.isError).not.toBe(true);
  const refused = {
    status: 'upstream_refused',
    retry_after_seconds: expect.any(Number),
    normattiva_url: expect.stringContaining('!vig=2020-01-01'),
  };
  expect(result.data).toMatchObject({
    results: [
      { status: 'found', valid_from: '2014-02-04', text_markdown: expect.stringContaining('7.') },
      refused,
      refused,
      refused,
      refused,
    ],
    unprocessed: [],
  });
  await vi.advanceTimersByTimeAsync(200_000);
});

it('ends with the caller when they cancel while a refused read is being recovered', async () => {
  const caller = new AbortController();
  requests.push(
    ['/ricerca/avanzata', searchRow(dpcm2013Row)],
    ['/atto/dettaglio-atto-urn', connectionReset()],
    ['/atto/dettaglio-atto-urn', connectionReset()],
    [
      '/atto/dettaglio-atto',
      () => {
        caller.abort(new Error('The caller left.'));
        return connectionReset();
      },
    ],
  );
  const call = getProvision(
    { act: dpcm2013, provisions: ['7', '8'], as_of: '2020-01-01' },
    caller.signal,
  );
  await Promise.all([
    expect(call).rejects.toThrow('The caller left.'),
    vi.advanceTimersByTimeAsync(25_000),
  ]);
  await vi.advanceTimersByTimeAsync(200_000);
});

it("reads today's articles by URN once the coordinates route resets", async () => {
  requests.push(
    ['/ricerca/avanzata', searchRow(dpcm2013Row)],
    ['/atto/dettaglio-atto', connectionReset(), { idArticolo: 13 }],
    ['/atto/dettaglio-atto', connectionReset(), { idArticolo: 13 }],
    ['/atto/dettaglio-atto-urn', dpcm2013Detail('13', '20140204')],
    ['/ricerca/avanzata', searchRow(dpcm2013Row)],
    ['/atto/dettaglio-atto-urn', dpcm2013Detail('14', '20140204')],
  );
  const result = await provision({ act: 'DPCM 159/2013', provisions: ['13', '14'] });
  expect(result.data).toMatchObject({
    results: [
      { status: 'found', text_markdown: expect.stringContaining('Testo 13.') },
      { status: 'found', text_markdown: expect.stringContaining('Testo 14.') },
    ],
  });
});

it("keeps the rest of today's batch when the connection resets on both routes", async () => {
  requests.push(
    ['/ricerca/avanzata', searchRow(dpcm2013Row)],
    ['/atto/dettaglio-atto', dpcm2013Detail('12', '20140204'), { idArticolo: 12 }],
    ['/atto/dettaglio-atto', connectionReset(), { idArticolo: 15 }],
    ['/atto/dettaglio-atto', connectionReset(), { idArticolo: 15 }],
    ['/atto/dettaglio-atto-urn', connectionReset()],
    ['/atto/dettaglio-atto-urn', connectionReset()],
  );
  const result = await provision({ act: 'DPCM 159/2013', provisions: ['12', '15', '16'] });
  expect(result.isError).not.toBe(true);
  const refused = { status: 'upstream_refused', retry_after_seconds: expect.any(Number) };
  expect(result.data).toMatchObject({
    results: [
      { status: 'found', text_markdown: expect.stringContaining('Testo 12.') },
      { address: { article: '15' }, ...refused },
      { address: { article: '16' }, ...refused },
    ],
    unprocessed: [],
  });
  await vi.advanceTimersByTimeAsync(200_000);
});

it.each([
  ['2026-12-06T13:00:00Z', '20261231', '2027-01-01'],
  ['2026-12-16T12:00:00Z', '20261216', '2026-12-17'],
  ['2027-02-20T12:00:00Z', '20270228', '2027-03-01'],
  ['2028-02-20T12:00:00Z', '20280228', '2028-02-29'],
  ['2028-02-21T12:00:00Z', '20280229', '2028-03-01'],
] as const)(
  'rolls vacatio legis end %s -> %s cleanly across calendar boundaries',
  async (nowIso, endCompact, expectedValidFrom) => {
    vi.setSystemTime(new Date(nowIso));
    requests.push(
      ['/ricerca/avanzata', searchRow(capturedRow26G00236)],
      [
        '/atto/dettaglio-atto',
        patchDetailAtto(capturedL222Art1CoordsToday, { articoloDataFineVigenza: endCompact }),
      ],
    );
    const result = await provision({ act: l222, provisions: [{ article: '1' }] });
    expect(result.isError).not.toBe(true);
    expect(result.data).toMatchObject({
      results: [
        {
          status: 'not_found',
          reason: 'not_yet_in_force',
          valid_from: expectedValidFrom,
          scheduled: true,
        },
      ],
    });
  },
);

// Verbatim live Normattiva JSON captures.
const capturedSearchDlgs36 =
  '{"listaAtti":[{"numeroAtto":"36","numeroAttoAlfanumerico":"36","dataGU":"2023-03-31","numeroGU":"77","codiceRedazionale":"23G00044","titoloAtto":"[Codice dei contratti pubblici in  attuazione  dell\'articolo  1  della legge 21 giugno 2022, n. 78, recante delega al Governo in materia  di contratti pubblici. (23G00044)  ]","giornoProvvedimento":"31","meseProvvedimento":"3","meseProvvedimentoIta":"marzo","meseProvvedimentoEng":"March","annoProvvedimento":"2023","numeroProvvedimento":"36","denominazioneAtto":"DECRETO LEGISLATIVO","numeroSupplemento":"12","tipoSupplemento":"SO","suffissoArticoloSelezionato":1,"subArt1ArticoloSelezionato":0,"hlTitoli":null,"hlArticoli":null,"annoDataGU":"2023","dataGUStr":"31-03-2023","tipoSupplementoIt":" - Suppl. Ordinario n. 12","tipoSupplementoEn":" - Ordinary Suppl. n. 12","dataEmanazione":"2023-03-31T00:00:00Z","descrizioneAtto":"DECRETO LEGISLATIVO 31 marzo 2023, n. 36","dataUltimaModifica":null,"ultimiAttiModificanti":null}],"facetMap":{"anno_provvedimento":[{"codice":"2023","valore":1,"descrizione":"2023"}],"codice_tipo_provvedimento":[{"codice":"PLL","valore":1,"descrizione":"DECRETO LEGISLATIVO"}],"descrizione_emettitore":[{"codice":"---","valore":1,"descrizione":"STATO"}]},"numeroPagine":1,"numeroAttiTrovati":1,"paginaCorrente":1,"numeroElementiPerPagina":0,"message":null,"numeroFileRicerca":0}';

const capturedDlgs36Art50Coords =
  '{"code":null,"message":null,"data":{"atto":{"titolo":"DECRETO LEGISLATIVO 31 marzo 2023, n. 36","sottoTitolo":"Codice dei contratti pubblici in  attuazione  dell\'articolo  1  della\\nlegge 21 giugno 2022, n. 78, recante delega al Governo in materia  di\\ncontratti pubblici. (23G00044) \\n","articoloHtml":"<div class=\\"bodyTesto\\">\\n        <h2 class=\\"preamble-title-akn\\"></h2>\\n        <h2 class=\\"preamble-end-akn\\"></h2>\\n        <h2 class=\\"article-num-akn\\" id=\\"art_50\\">Art. 50</h2>\\n        <div class=\\"article-heading-akn\\"> Procedure per l\'affidamento</div>\\n        <span class=\\"art-just-text-akn\\">\\n            <br>\\n             \\n            <br>\\n             1. Salvo quanto previsto dagli articoli 62 e 63, le stazioni appaltanti procedono all\'affidamento dei contratti di lavori, servizi e forniture di importo inferiore alle soglie di cui all\'articolo 14 con le seguenti modalit&agrave;: \\n            <br>\\n             a) affidamento diretto per lavori di importo inferiore a 150.000 euro, anche senza consultazione di pi&ugrave; operatori economici, assicurando che siano scelti soggetti in possesso di documentate esperienze pregresse idonee all\'esecuzione delle prestazioni contrattuali anche individuati tra gli iscritti in elenchi o albi istituiti dalla stazione appaltante; \\n            <br>\\n             b) affidamento diretto dei servizi e forniture, ivi compresi i servizi di ingegneria e architettura e l\'attivit&agrave; di progettazione, di importo inferiore a 140.000 euro, anche senza consultazione di pi&ugrave; operatori economici, assicurando che siano scelti soggetti in possesso di documentate esperienze pregresse idonee all\'esecuzione delle prestazioni contrattuali, anche individuati tra gli iscritti in elenchi o albi istituiti dalla stazione appaltante; \\n            <br>\\n             c) procedura negoziata senza bando, previa consultazione di almeno cinque operatori economici, ove esistenti, individuati in base a indagini di mercato o tramite elenchi di operatori economici, per i lavori di importo pari o superiore a 150.000 euro e inferiore a 1 milione di euro; \\n            <br>\\n             d) procedura negoziata senza bando, previa consultazione di almeno dieci operatori economici, ove esistenti, individuati in base a indagini di mercato o tramite elenchi di operatori economici, per lavori di importo pari o superiore a 1 milione di euro e fino alle soglie di cui all\'articolo 14, salva la possibilit&agrave; di ricorrere alle procedure di scelta del contraente di cui alla Parte IV del presente Libro; \\n            <br>\\n             e) procedura negoziata senza bando, previa consultazione di almeno cinque operatori economici, ove esistenti, individuati in base ad indagini di mercato o tramite elenchi di operatori economici, per l\'affidamento di servizi e forniture, ivi compresi i servizi di ingegneria e architettura e l\'attivit&agrave; di progettazione, di importo pari o superiore a 140.000 euro e fino alle soglie di cui all\'articolo 14. \\n            <br>\\n             2. Gli elenchi e le indagini di mercato sono gestiti con le modalit&agrave; previste nell\'allegato II.1. Per la selezione degli operatori da invitare alle procedure negoziate, le stazioni appaltanti non possono utilizzare il sorteggio o altro metodo di estrazione casuale dei nominativi, se non in presenza di situazioni particolari e specificamente motivate, nei casi in cui non risulti praticabile nessun altro metodo di selezione degli operatori. Le stazioni appaltanti pubblicano sul proprio sito istituzionale i nominativi degli operatori consultati nell\'ambito delle procedure di cui al comma 1. \\n            <br>\\n             2-bis. \\n            <div class=\\"ins-akn\\" eId=\\"ins_1\\">((Le stazioni appaltanti pubblicano sul proprio sito l\'avvio di una consultazione ai sensi del comma 1, lettere c), d) ed e).))</div>\\n             \\n            <br>\\n             3. \\n            <div class=\\"ins-akn\\" eId=\\"ins_2\\">((COMMA ABROGATO DAL <a href=\\"http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legislativo:2024-12-31;209\\" target=\\"_blank\\">D.LGS. 31 DICEMBRE 2024, N. 209</a>))</div>\\n            . \\n            <br>\\n             4. Per gli affidamenti di cui al comma 1, lettere c), d) ed e), le stazioni appaltanti procedono all\'aggiudicazione dei relativi appalti sulla base del criterio dell\'offerta economicamente pi&ugrave; vantaggiosa oppure del prezzo pi&ugrave; basso ad eccezione delle ipotesi di cui all\'articolo 108, comma 2. \\n            <br>\\n             5. Le imprese pubbliche, per i contratti di lavori, forniture e servizi di importo inferiore alle soglie europee di cui all\'articolo 14, rientranti nell\'ambito definito dagli articoli da 146 a 152, applicano la disciplina stabilita nei rispettivi regolamenti, la quale, se i contratti presentano un interesse transfrontaliero certo, deve essere conforme ai principi del Trattato sull\'Unione europea a tutela della concorrenza. Gli altri soggetti di cui all\'articolo 141, comma 1, secondo periodo, applicano la disciplina stabilita nei rispettivi regolamenti, la quale deve essere conforme ai predetti principi del Trattato sull\'Unione europea. \\n            <br>\\n             6. Dopo la verifica dei requisiti dell\'aggiudicatario la stazione appaltante pu&ograve; procedere all\'esecuzione anticipata del contratto; nel caso di mancata stipulazione l\'aggiudicatario ha diritto al rimborso delle spese sostenute per l\'esecuzione dei lavori ordinati dal direttore dei lavori e, nel caso di servizi e forniture, per le prestazioni eseguite su ordine del direttore dell\'esecuzione. \\n            <br>\\n             7. Per i contratti di cui alla presente Parte la stazione appaltante pu&ograve; sostituire il certificato di collaudo o il certificato di verifica di conformit&agrave; con il certificato di regolare esecuzione, rilasciato per i lavori dal direttore dei lavori e per le forniture e i servizi dal RUP o dal direttore dell\'esecuzione, se nominato. Il certificato di regolare esecuzione &egrave; emesso non oltre tre mesi dalla data di ultimazione delle prestazioni oggetto del contratto. \\n            <br>\\n             8. I bandi e gli avvisi di pre-informazione relativi ai contratti di cui alla presente Parte sono pubblicati a livello nazionale con le modalit&agrave; di cui all\'articolo 85, con esclusione della trasmissione del bando di gara all\'Ufficio delle pubblicazioni dell\'Unione europea. \\n            <br>\\n             9. Con le stesse modalit&agrave; di cui al comma 8 &egrave; pubblicato l\'avviso sui risultati delle procedure di affidamento di cui al presente articolo. Nei casi di cui alle lettere c), d) ed e) del comma 1, tale avviso contiene anche l\'indicazione dei soggetti invitati. \\n            <br>\\n            \\n        </span>\\n    </div>","tipoProvvedimentoDescrizione":"DECRETO LEGISLATIVO","tipoProvvedimentoCodice":"PLL","annoProvvedimento":2023,"meseProvvedimento":3,"giornoProvvedimento":31,"numeroProvvedimento":36,"tipoSupplementoCode":"SO","numeroSupplemento":12,"annoGU":2023,"meseGU":3,"giornoGU":31,"numeroGU":77,"dataPubblicazioneInGazzetta":null,"articoloDataInizioVigenza":"20241231","articoloDataFineVigenza":"99999999","testoInVigore":null},"message":null},"success":true}';

const capturedDlgs36Art50Urn20241230 =
  '{"code":null,"message":null,"data":{"atto":null,"lista":[{"titolo":"DECRETO LEGISLATIVO 31 marzo 2023, n. 36","sottoTitolo":"Codice dei contratti pubblici in  attuazione  dell\'articolo  1  della\\nlegge 21 giugno 2022, n. 78, recante delega al Governo in materia  di\\ncontratti pubblici. (23G00044) \\n","articoloHtml":"<div class=\\"bodyTesto\\">\\n        <h2 class=\\"preamble-title-akn\\"></h2>\\n        <h2 class=\\"preamble-end-akn\\"></h2>\\n        <h2 class=\\"article-num-akn\\" id=\\"art_50\\">Art. 50</h2>\\n        <div class=\\"article-heading-akn\\"> Procedure per l\'affidamento</div>\\n        <span class=\\"art-just-text-akn\\">\\n            <br>\\n             \\n            <br>\\n             1. Salvo quanto previsto dagli articoli 62 e 63, le stazioni appaltanti procedono all\'affidamento dei contratti di lavori, servizi e forniture di importo inferiore alle soglie di cui all\'articolo 14 con le seguenti modalit&agrave;: \\n            <br>\\n             a) affidamento diretto per lavori di importo inferiore a 150.000 euro, anche senza consultazione di pi&ugrave; operatori economici, assicurando che siano scelti soggetti in possesso di documentate esperienze pregresse idonee all\'esecuzione delle prestazioni contrattuali anche individuati tra gli iscritti in elenchi o albi istituiti dalla stazione appaltante; \\n            <br>\\n             b) affidamento diretto dei servizi e forniture, ivi compresi i servizi di ingegneria e architettura e l\'attivit&agrave; di progettazione, di importo inferiore a 140.000 euro, anche senza consultazione di pi&ugrave; operatori economici, assicurando che siano scelti soggetti in possesso di documentate esperienze pregresse idonee all\'esecuzione delle prestazioni contrattuali, anche individuati tra gli iscritti in elenchi o albi istituiti dalla stazione appaltante; \\n            <br>\\n             c) procedura negoziata senza bando, previa consultazione di almeno cinque operatori economici, ove esistenti, individuati in base a indagini di mercato o tramite elenchi di operatori economici, per i lavori di importo pari o superiore a 150.000 euro e inferiore a 1 milione di euro; \\n            <br>\\n             d) procedura negoziata senza bando, previa consultazione di almeno dieci operatori economici, ove esistenti, individuati in base a indagini di mercato o tramite elenchi di operatori economici, per lavori di importo pari o superiore a 1 milione di euro e fino alle soglie di cui all\'articolo 14, salva la possibilit&agrave; di ricorrere alle procedure di scelta del contraente di cui alla Parte IV del presente Libro; \\n            <br>\\n             e) procedura negoziata senza bando, previa consultazione di almeno cinque operatori economici, ove esistenti, individuati in base ad indagini di mercato o tramite elenchi di operatori economici, per l\'affidamento di servizi e forniture, ivi compresi i servizi di ingegneria e architettura e l\'attivit&agrave; di progettazione, di importo pari o superiore a 140.000 euro e fino alle soglie di cui all\'articolo 14. \\n            <br>\\n             2. Gli elenchi e le indagini di mercato sono gestiti con le modalit&agrave; previste nell\'allegato II.1. Per la selezione degli operatori da invitare alle procedure negoziate, le stazioni appaltanti non possono utilizzare il sorteggio o altro metodo di estrazione casuale dei nominativi, se non in presenza di situazioni particolari e specificamente motivate, nei casi in cui non risulti praticabile nessun altro metodo di selezione degli operatori. Le stazioni appaltanti pubblicano sul proprio sito istituzionale i nominativi degli operatori consultati nell\'ambito delle procedure di cui al comma 1. \\n            <br>\\n             3. In sede di prima applicazione del codice, l\'allegato II.1 &egrave; abrogato a decorrere dalla data di entrata in vigore di un corrispondente regolamento adottato ai sensi dell\'<a href=\\"http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:1988-08-23;400~art17-com3\\" target=\\"_blank\\">articolo 17, comma 3, della legge 23 agosto 1988, n. 400</a>, con decreto del Ministro delle infrastrutture e dei trasporti, previo parere dell\'ANAC, che lo sostituisce integralmente anche in qualit&agrave; di allegato al codice. \\n            <br>\\n             4. Per gli affidamenti di cui al comma 1, lettere c), d) ed e), le stazioni appaltanti procedono all\'aggiudicazione dei relativi appalti sulla base del criterio dell\'offerta economicamente pi&ugrave; vantaggiosa oppure del prezzo pi&ugrave; basso ad eccezione delle ipotesi di cui all\'articolo 108, comma 2. \\n            <br>\\n             5. Le imprese pubbliche, per i contratti di lavori, forniture e servizi di importo inferiore alle soglie europee di cui all\'articolo 14, rientranti nell\'ambito definito dagli articoli da 146 a 152, applicano la disciplina stabilita nei rispettivi regolamenti, la quale, se i contratti presentano un interesse transfrontaliero certo, deve essere conforme ai principi del Trattato sull\'Unione europea a tutela della concorrenza. Gli altri soggetti di cui all\'articolo 141, comma 1, secondo periodo, applicano la disciplina stabilita nei rispettivi regolamenti, la quale deve essere conforme ai predetti principi del Trattato sull\'Unione europea. \\n            <br>\\n             6. Dopo la verifica dei requisiti dell\'aggiudicatario la stazione appaltante pu&ograve; procedere all\'esecuzione anticipata del contratto; nel caso di mancata stipulazione l\'aggiudicatario ha diritto al rimborso delle spese sostenute per l\'esecuzione dei lavori ordinati dal direttore dei lavori e, nel caso di servizi e forniture, per le prestazioni eseguite su ordine del direttore dell\'esecuzione. \\n            <br>\\n             7. Per i contratti di cui alla presente Parte la stazione appaltante pu&ograve; sostituire il certificato di collaudo o il certificato di verifica di conformit&agrave; con il certificato di regolare esecuzione, rilasciato per i lavori dal direttore dei lavori e per le forniture e i servizi dal RUP o dal direttore dell\'esecuzione, se nominato. Il certificato di regolare esecuzione &egrave; emesso non oltre tre mesi dalla data di ultimazione delle prestazioni oggetto del contratto. \\n            <br>\\n             8. I bandi e gli avvisi di pre-informazione relativi ai contratti di cui alla presente Parte sono pubblicati a livello nazionale con le modalit&agrave; di cui all\'articolo 85, con esclusione della trasmissione del bando di gara all\'Ufficio delle pubblicazioni dell\'Unione europea. \\n            <br>\\n             9. Con le stesse modalit&agrave; di cui al comma 8 &egrave; pubblicato l\'avviso sui risultati delle procedure di affidamento di cui al presente articolo. Nei casi di cui alle lettere c), d) ed e) del comma 1, tale avviso contiene anche l\'indicazione dei soggetti invitati. \\n            <br>\\n            \\n        </span>\\n    </div>","tipoProvvedimentoDescrizione":"DECRETO LEGISLATIVO","tipoProvvedimentoCodice":"PLL","annoProvvedimento":2023,"meseProvvedimento":3,"giornoProvvedimento":31,"numeroProvvedimento":36,"tipoSupplementoCode":"SO","numeroSupplemento":12,"annoGU":2023,"meseGU":3,"giornoGU":31,"numeroGU":77,"dataPubblicazioneInGazzetta":null,"articoloDataInizioVigenza":"20230401","articoloDataFineVigenza":"20241230","testoInVigore":null},{"titolo":"DECRETO LEGISLATIVO 31 marzo 2023, n. 36","sottoTitolo":"Ripubblicazione del testo del decreto legislativo 31 marzo  2023,  n.\\n36,  recante:  «Codice   dei   contratti   pubblici   in   attuazione\\ndell\'articolo 1 della legge 21 giugno 2022, n. 78, recante delega  al\\nGoverno in materia di contratti pubblici.», corredato delle  relative\\nnote. (Decreto legislativo pubblicato nel  Supplemento  ordinario  n.\\n12/L alla Gazzetta Ufficiale - Serie generale - n. 77  del  31  marzo\\n2023). (23A02179) \\n","articoloHtml":"<div class=\\"bodyTesto\\">\\n        <h2 class=\\"preamble-title-akn\\"></h2>\\n        <h2 class=\\"preamble-end-akn\\"></h2>\\n        <h2 class=\\"article-num-akn\\" id=\\"art_50\\">Art. 50</h2>\\n        <div class=\\"article-heading-akn\\"> Procedure per l\'affidamento</div>\\n        <span class=\\"art-just-text-akn\\">\\n            <br>\\n             \\n            <br>\\n             1. Salvo quanto previsto dagli articoli 62 e 63, le stazioni appaltanti procedono all\'affidamento dei contratti di lavori, servizi e forniture di importo inferiore alle soglie di cui all\'articolo 14 con le seguenti modalit&agrave;: \\n            <br>\\n             a) affidamento diretto per lavori di importo inferiore a 150.000 euro, anche senza consultazione di pi&ugrave; operatori economici, assicurando che siano scelti soggetti in possesso di documentate esperienze pregresse idonee all\'esecuzione delle prestazioni contrattuali anche individuati tra gli iscritti in elenchi o albi istituiti dalla stazione appaltante; \\n            <br>\\n             b) affidamento diretto dei servizi e forniture, ivi compresi i servizi di ingegneria e architettura e l\'attivit&agrave; di progettazione, di importo inferiore a 140.000 euro, anche senza consultazione di pi&ugrave; operatori economici, assicurando che siano scelti soggetti in possesso di documentate esperienze pregresse idonee all\'esecuzione delle prestazioni contrattuali, anche individuati tra gli iscritti in elenchi o albi istituiti dalla stazione appaltante; \\n            <br>\\n             c) procedura negoziata senza bando, previa consultazione di almeno cinque operatori economici, ove esistenti, individuati in base a indagini di mercato o tramite elenchi di operatori economici, per i lavori di importo pari o superiore a 150.000 euro e inferiore a 1 milione di euro; \\n            <br>\\n             d) procedura negoziata senza bando, previa consultazione di almeno dieci operatori economici, ove esistenti, individuati in base a indagini di mercato o tramite elenchi di operatori economici, per lavori di importo pari o superiore a 1 milione di euro e fino alle soglie di cui all\'articolo 14, salva la possibilit&agrave; di ricorrere alle procedure di scelta del contraente di cui alla Parte IV del presente Libro; \\n            <br>\\n             e) procedura negoziata senza bando, previa consultazione di almeno cinque operatori economici, ove esistenti, individuati in base ad indagini di mercato o tramite elenchi di operatori economici, per l\'affidamento di servizi e forniture, ivi compresi i servizi di ingegneria e architettura e l\'attivit&agrave; di progettazione, di importo pari o superiore a 140.000 euro e fino alle soglie di cui all\'articolo 14. \\n            <br>\\n             2. Gli elenchi e le indagini di mercato sono gestiti con le modalit&agrave; previste nell\'allegato II.1. Per la selezione degli operatori da invitare alle procedure negoziate, le stazioni appaltanti non possono utilizzare il sorteggio o altro metodo di estrazione casuale dei nominativi, se non in presenza di situazioni particolari e specificamente motivate, nei casi in cui non risulti praticabile nessun altro metodo di selezione degli operatori. Le stazioni appaltanti pubblicano sul proprio sito istituzionale i nominativi degli operatori consultati nell\'ambito delle procedure di cui al comma 1. \\n            <br>\\n             3. In sede di prima applicazione del codice, l\'allegato II.1 &egrave; abrogato a decorrere dalla data di entrata in vigore di un corrispondente regolamento adottato ai sensi dell\'<a href=\\"http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:1988-08-23;400~art17-com3\\" target=\\"_blank\\">articolo 17, comma 3, della legge 23 agosto 1988, n. 400</a>, con decreto del Ministro delle infrastrutture e dei trasporti, previo parere dell\'ANAC, che lo sostituisce integralmente anche in qualit&agrave; di allegato al codice. \\n            <br>\\n             4. Per gli affidamenti di cui al comma 1, lettere c), d) ed e), le stazioni appaltanti procedono all\'aggiudicazione dei relativi appalti sulla base del criterio dell\'offerta economicamente pi&ugrave; vantaggiosa oppure del prezzo pi&ugrave; basso ad eccezione delle ipotesi di cui all\'articolo 108, comma 2. \\n            <br>\\n             5. Le imprese pubbliche, per i contratti di lavori, forniture e servizi di importo inferiore alle soglie europee di cui all\'articolo 14, rientranti nell\'ambito definito dagli articoli da 146 a 152, applicano la disciplina stabilita nei rispettivi regolamenti, la quale, se i contratti presentano un interesse transfrontaliero certo, deve essere conforme ai principi del Trattato sull\'Unione europea a tutela della concorrenza. Gli altri soggetti di cui all\'articolo 141, comma 1, secondo periodo, applicano la disciplina stabilita nei rispettivi regolamenti, la quale deve essere conforme ai predetti principi del Trattato sull\'Unione europea. \\n            <br>\\n             6. Dopo la verifica dei requisiti dell\'aggiudicatario la stazione appaltante pu&ograve; procedere all\'esecuzione anticipata del contratto; nel caso di mancata stipulazione l\'aggiudicatario ha diritto al rimborso delle spese sostenute per l\'esecuzione dei lavori ordinati dal direttore dei lavori e, nel caso di servizi e forniture, per le prestazioni eseguite su ordine del direttore dell\'esecuzione. \\n            <br>\\n             7. Per i contratti di cui alla presente Parte la stazione appaltante pu&ograve; sostituire il certificato di collaudo o il certificato di verifica di conformit&agrave; con il certificato di regolare esecuzione, rilasciato per i lavori dal direttore dei lavori e per le forniture e i servizi dal RUP o dal direttore dell\'esecuzione, se nominato. Il certificato di regolare esecuzione &egrave; emesso non oltre tre mesi dalla data di ultimazione delle prestazioni oggetto del contratto. \\n            <br>\\n             8. I bandi e gli avvisi di pre-informazione relativi ai contratti di cui alla presente Parte sono pubblicati a livello nazionale con le modalit&agrave; di cui all\'articolo 85, con esclusione della trasmissione del bando di gara all\'Ufficio delle pubblicazioni dell\'Unione europea. \\n            <br>\\n             9. Con le stesse modalit&agrave; di cui al comma 8 &egrave; pubblicato l\'avviso sui risultati delle procedure di affidamento di cui al presente articolo. Nei casi di cui alle lettere c), d) ed e) del comma 1, tale avviso contiene anche l\'indicazione dei soggetti invitati. \\n            <br>\\n            \\n        </span>\\n        <div class=\\"note-akn\\">\\n             Note all\'articolo 50 \\n            <br>\\n             - Per il testo dell\'<a href=\\"http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:1988-08-23;400~art17-com3\\" target=\\"_blank\\">articolo 17, comma 3, della legge 23 agosto 1988, n. 400</a>, si veda nelle note all\'art. 13. \\n            <br>\\n            \\n        </div>\\n    </div>","tipoProvvedimentoDescrizione":"DECRETO LEGISLATIVO","tipoProvvedimentoCodice":"PLL","annoProvvedimento":2023,"meseProvvedimento":3,"giornoProvvedimento":31,"numeroProvvedimento":36,"tipoSupplementoCode":"SO","numeroSupplemento":14,"annoGU":2023,"meseGU":4,"giornoGU":13,"numeroGU":87,"dataPubblicazioneInGazzetta":null,"articoloDataInizioVigenza":"0","articoloDataFineVigenza":"99999999","testoInVigore":null}],"message":"ricerca effettuata con successo"},"success":true}';

const capturedRow26G00236 = {
  numeroAtto: '222',
  numeroAttoAlfanumerico: '222',
  dataGU: '2026-12-02',
  numeroGU: '281',
  codiceRedazionale: '26G00236',
  titoloAtto:
    "[Disposizioni per l'istituzione di spazi  adibiti  all'allattamento  e alla cura  dei  neonati  presso  istituti  e  luoghi  della  cultura. (26G00236)  ]",
  giornoProvvedimento: '18',
  meseProvvedimento: '11',
  annoProvvedimento: '2026',
  numeroProvvedimento: '222',
  denominazioneAtto: 'LEGGE',
  dataEmanazione: '2026-11-18T00:00:00Z',
  descrizioneAtto: 'LEGGE 18 novembre 2026, n. 222',
};

const capturedRow26G00238 = {
  numeroAtto: '223',
  numeroAttoAlfanumerico: '223',
  dataGU: '2026-12-03',
  numeroGU: '282',
  codiceRedazionale: '26G00238',
  titoloAtto:
    "[Regolamento concernente  modifiche  al  decreto  del  Presidente  del Consiglio  dei  ministri  15  settembre  2017,  n.  169,  recante  la disciplina sull'analisi d'impatto della regolamentazione, la verifica dell'impatto della regolamentazione e la consultazione. (26G00238)  ]",
  giornoProvvedimento: '14',
  meseProvvedimento: '10',
  annoProvvedimento: '2026',
  numeroProvvedimento: '223',
  denominazioneAtto: 'DECRETO DEL PRESIDENTE DEL CONSIGLIO DEI MINISTRI',
  dataEmanazione: '2026-10-14T00:00:00Z',
  descrizioneAtto: 'DECRETO DEL PRESIDENTE DEL CONSIGLIO DEI MINISTRI 14 ottobre 2026, n. 223',
};

const decreeRow = {
  ...capturedRow26G00238,
  denominazioneAtto: 'DECRETO',
  descrizioneAtto: 'DECRETO 14 ottobre 2026, n. 223',
};

const capturedL222Art1CoordsToday =
  '{"code":null,"message":null,"data":{"atto":{"titolo":"LEGGE 18 novembre 2026, n. 222","sottoTitolo":"Disposizioni per l\'istituzione di spazi  adibiti  all\'allattamento  e\\nalla cura  dei  neonati  presso  istituti  e  luoghi  della  cultura.\\n(26G00236) \\n","articoloHtml":"<div class=\\"bodyTesto\\">\\n        <h2 class=\\"preamble-title-akn\\"></h2>\\n        <h2 class=\\"preamble-end-akn\\"></h2>\\n        <h2 class=\\"article-num-akn\\" id=\\"art_1\\">Art. 1</h2>\\n        <span class=\\"art-just-text-akn\\"> NON ANCORA ESISTENTE O VIGENTE\\n            <br>\\n            \\n        </span>\\n    </div>","tipoProvvedimentoDescrizione":"LEGGE","tipoProvvedimentoCodice":"PLE","annoProvvedimento":2026,"meseProvvedimento":11,"giornoProvvedimento":18,"numeroProvvedimento":222,"tipoSupplementoCode":"NO","numeroSupplemento":0,"annoGU":2026,"meseGU":12,"giornoGU":2,"numeroGU":281,"dataPubblicazioneInGazzetta":null,"articoloDataInizioVigenza":"0","articoloDataFineVigenza":"20261216","testoInVigore":null},"message":null},"success":true}';

const capturedDpcmArt1CoordsToday =
  '{"code":null,"message":null,"data":{"atto":{"titolo":"DECRETO DEL PRESIDENTE DEL CONSIGLIO DEI MINISTRI 14 ottobre 2026, n. 223","sottoTitolo":"Regolamento concernente  modifiche  al  decreto  del  Presidente  del\\nConsiglio  dei  ministri  15  settembre  2017,  n.  169,  recante  la\\ndisciplina sull\'analisi d\'impatto della regolamentazione, la verifica\\ndell\'impatto della regolamentazione e la consultazione. (26G00238) \\n","articoloHtml":"<div class=\\"bodyTesto\\">\\n        <h2 class=\\"preamble-title-akn\\"></h2>\\n        <h2 class=\\"preamble-end-akn\\"></h2>\\n        <h2 class=\\"article-num-akn\\" id=\\"art_1\\">Art. 1</h2>\\n        <span class=\\"art-just-text-akn\\"> NON ANCORA ESISTENTE O VIGENTE\\n            <br>\\n            \\n        </span>\\n    </div>","tipoProvvedimentoDescrizione":"DECRETO DEL PRESIDENTE DEL CONSIGLIO DEI MINISTRI","tipoProvvedimentoCodice":"DPC","annoProvvedimento":2026,"meseProvvedimento":10,"giornoProvvedimento":14,"numeroProvvedimento":223,"tipoSupplementoCode":"NO","numeroSupplemento":0,"annoGU":2026,"meseGU":12,"giornoGU":3,"numeroGU":282,"dataPubblicazioneInGazzetta":null,"articoloDataInizioVigenza":"0","articoloDataFineVigenza":"20261217","testoInVigore":null},"message":null},"success":true}';

const capturedDpcmArt999Coords404 =
  '{"message":"dataPubblicazioneGazzetta:Thu Dec 03 00:00:00 CET 2026 codiceRedazionale:26G00238 idArticolo:999 idSottoArticolo:1 idSottoArticolo1:null flagTipoArticolo:0","code":null}';

const capturedDlgs211Art1Urn20261205 =
  '{"code":null,"message":null,"data":{"atto":{"titolo":"DECRETO LEGISLATIVO 6 novembre 2026, n. 211","sottoTitolo":"Attuazione della direttiva (UE) 2024/2853 del  Parlamento  europeo  e\\ndel Consiglio, del 23 ottobre 2024, sulla responsabilita\'  per  danno\\nda  prodotti  difettosi,  che  abroga  la  direttiva  85/374/CEE  del\\nConsiglio. (26G00231) \\n","articoloHtml":"<div class=\\"bodyTesto\\">\\n        <h2 class=\\"preamble-title-akn\\"></h2>\\n        <h2 class=\\"preamble-end-akn\\"></h2>\\n        <h2 class=\\"article-num-akn\\" id=\\"art_1\\">Art. 1</h2>\\n        <span class=\\"art-just-text-akn\\"> NON ANCORA ESISTENTE O VIGENTE\\n            <br>\\n            \\n        </span>\\n    </div>","tipoProvvedimentoDescrizione":"DECRETO LEGISLATIVO","tipoProvvedimentoCodice":"PLL","annoProvvedimento":2026,"meseProvvedimento":11,"giornoProvvedimento":6,"numeroProvvedimento":211,"tipoSupplementoCode":"NO","numeroSupplemento":0,"annoGU":2026,"meseGU":11,"giornoGU":21,"numeroGU":272,"dataPubblicazioneInGazzetta":null,"articoloDataInizioVigenza":"0","articoloDataFineVigenza":"20261205","testoInVigore":null},"lista":null,"message":"ricerca effettuata con successo"},"success":true}';
