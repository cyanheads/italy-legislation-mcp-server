/**
 * @fileoverview Provision URLs, article HTML parsing, coordinates/URN routing, and contract schema.
 * @module tests/services/normattiva/provision-detail.test
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  isAttachmentIndex,
  isNoArticleHtmlError,
  parseArticleHtml,
  unarticledAnnexLabel,
} from '@/domain/article-html.js';
import type { DateSelection, ProvisionAddress, VerifiedActIdentity } from '@/domain/contracts.js';
import { outlineCommi, renderLegalText, selectProvision } from '@/domain/legal-text.js';
import { provisionInput, provisionOutput } from '@/services/normattiva/provision-contract.js';
import { createArticleReader, provisionUrl } from '@/services/normattiva/provision-detail.js';
import { readFixture } from '../../helpers/fixtures.js';
import { assertLinearTime } from '../../helpers/linear-time.js';

const n2ls = (urn: string) => `https://www.normattiva.it/uri-res/N2Ls?${urn}`;
const today: DateSelection = { kind: 'date', as_of: '2026-12-11' };
const original: DateSelection = { kind: 'original' };

function act(
  type_code: string,
  enacted_on: string,
  number: string,
  urn: string | undefined,
): VerifiedActIdentity {
  return {
    codice_redazionale: '000G0001',
    data_gu: '2000-01-05',
    type: 'ATTO',
    type_code,
    number,
    enacted_on,
    label: 'Atto',
    ...(urn && { urn }),
    eu_references: [],
  };
}

const cpa = act('PLL', '2010-07-02', '104', 'urn:nir:stato:decreto.legislativo:2010-07-02;104');
const rd262 = act('PRD', '1942-03-16', '262', 'urn:nir:stato:regio.decreto:1942-03-16;262');
const cp = act('PRD', '1930-10-19', '1398', 'urn:nir:stato:regio.decreto:1930-10-19;1398');
const cpc = act('PRD', '1940-10-28', '1443', 'urn:nir:stato:regio.decreto:1940-10-28;1443');
const cnav = act('PRD', '1942-03-30', '327', 'urn:nir:stato:regio.decreto:1942-03-30;327');
const law = act('PLE', '2000-01-01', '1', 'urn:nir:stato:legge:2000-01-01;1');

describe('provisionUrl', () => {
  it.each([
    [
      'c.p.a. art. 31 today',
      cpa,
      { article: '31', annex: 2 },
      today,
      'urn:nir:stato:decreto.legislativo:2010-07-02;104:2~art31!vig=2026-12-11',
    ],
    [
      'c.p.a. art. 31 original',
      cpa,
      { article: '31', annex: 2 },
      original,
      'urn:nir:stato:decreto.legislativo:2010-07-02;104:2~art31@originale',
    ],
    [
      'c.p.a. art. 119-bis',
      cpa,
      { article: '119', suffix: 'bis' as const, annex: 2 },
      today,
      'urn:nir:stato:decreto.legislativo:2010-07-02;104:2~art119bis!vig=2026-12-11',
    ],
    [
      'c.c. art. 2043',
      rd262,
      { article: '2043', annex: 2 },
      today,
      'urn:nir:stato:regio.decreto:1942-03-16;262:2~art2043!vig=2026-12-11',
    ],
    [
      'preleggi art. 12',
      rd262,
      { article: '12', annex: 1 },
      today,
      'urn:nir:stato:regio.decreto:1942-03-16;262:1~art12!vig=2026-12-11',
    ],
    [
      'c.c. art. 2043 original',
      rd262,
      { article: '2043', annex: 2 },
      original,
      'urn:nir:stato:regio.decreto:1942-03-16;262:2~art2043@originale',
    ],
    [
      'c.p. art. 575',
      cp,
      { article: '575', annex: 1 },
      today,
      'urn:nir:stato:regio.decreto:1930-10-19;1398:1~art575!vig=2026-12-11',
    ],
    [
      'c.p.c. art. 670',
      cpc,
      { article: '670', annex: 1 },
      today,
      'urn:nir:stato:regio.decreto:1940-10-28;1443:1~art670!vig=2026-12-11',
    ],
    [
      'c.nav. art. 1',
      cnav,
      { article: '1', annex: 1 },
      today,
      'urn:nir:stato:regio.decreto:1942-03-30;327:1~art1!vig=2026-12-11',
    ],
    [
      'D.Lgs. 104/2010 art. 1 (main text)',
      cpa,
      { article: '1' },
      today,
      'urn:nir:stato:decreto.legislativo:2010-07-02;104~art1!vig=2026-12-11',
    ],
    [
      'D.Lgs. 104/2010 annex 3 (no code alias)',
      cpa,
      { article: '1', annex: 3 },
      today,
      'urn:nir:stato:decreto.legislativo:2010-07-02;104:3~art1!vig=2026-12-11',
    ],
    [
      'an annex of an act outside the code aliases',
      law,
      { article: '95', annex: 2 },
      original,
      'urn:nir:stato:legge:2000-01-01;1:2~art95@originale',
    ],
  ])('links the article for %s', (_case, target, address, date, urn) => {
    expect(provisionUrl(target, address, date)).toBe(n2ls(urn));
  });

  it('returns no link without a URN', () => {
    expect(
      provisionUrl(act('DCT', '2026-10-14', '223', undefined), { article: '1' }, today),
    ).toBeUndefined();
    expect(
      provisionUrl(act('DCT', '2026-10-14', '223', undefined), { article: '518.1' }, today),
    ).toBeUndefined();
  });

  it('links bare decimals to the act while preserving suffixed decimals and caller spellings', () => {
    const cpActUrn = 'urn:nir:stato:regio.decreto:1930-10-19;1398';
    expect(provisionUrl(cp, { article: '518.1', annex: 1 }, today)).toBe(n2ls(cpActUrn));
    expect(provisionUrl(cp, { article: '518.1', annex: 1 }, original)).toBe(n2ls(cpActUrn));
    expect(provisionUrl(cp, { article: '416', suffix: 'bis.1', annex: 1 }, today)).toBe(
      n2ls(`${cpActUrn}:1~art416bis.1!vig=2026-12-11`),
    );
    expect(provisionUrl(cp, { article: '518', suffix: 'undevicies', annex: 1 }, today)).toBe(
      n2ls(`${cpActUrn}:1~art518undevicies!vig=2026-12-11`),
    );
    expect(provisionUrl(cp, { article: '609', suffix: 'nonies', annex: 1 }, today)).toBe(
      n2ls(`${cpActUrn}:1~art609nonies!vig=2026-12-11`),
    );
  });
});

describe('article HTML unarticled annexes, INDICE ALLEGATI, and suffix ordinals', () => {
  const indiceGenerale =
    '<div class="bodyTesto"><span class="attachment-just-text"><br>INDICE GENERALE<br>Allegato 1 - Codice<br>Allegato 2 - Norme<br>INDICE SOMMARIO<br>ALLEGATO 1<br>Art. 1 - Primo<br>ALLEGATO 2<br>Art. 1 - Secondo</span></div>';

  it('parses captured unarticled annexes with tables and update notes without duplicating headings', () => {
    const dlgs81 = parseArticleHtml(readFixture('normattiva-dlgs81-2008-annex1-art1.html'));
    expect(isAttachmentIndex(dlgs81)).toBe(false);
    expect(unarticledAnnexLabel(dlgs81)).toBe('ALLEGATO I');
    const dlgs81Text = renderLegalText(dlgs81);
    expect(dlgs81Text.startsWith('ALLEGATO I\n')).toBe(true);
    expect(dlgs81Text.match(/ALLEGATO I\b/g)).toHaveLength(1);
    expect(dlgs81Text).toContain('FATTISPECIE');
    expect(dlgs81Text).toContain('Euro 2.500');
    expect(dlgs81Text).toContain('((Mancanza di protezione))');
    expect(dlgs81Text).toContain('((bis))');

    const dlgs206 = parseArticleHtml(
      readFixture('normattiva-dlgs206-2005-annex2-art1septies-20261205.html'),
    );
    expect(isAttachmentIndex(dlgs206)).toBe(false);
    expect(unarticledAnnexLabel(dlgs206)).toBe('Allegato II-septies');
    const dlgs206Text = renderLegalText(dlgs206);
    expect(dlgs206Text.startsWith('Allegato II-septies\n')).toBe(true);
    expect(dlgs206Text.match(/Allegato II-septies/g)).toHaveLength(1);
    expect(dlgs206Text).toContain('AGGIORNAMENTO (47)');
    expect(dlgs206Text).toContain('AGGIORNAMENTO (55)');

    const arabic = parseArticleHtml(
      '<span class="attachment-just-text"><br>ALLEGATO 1<br>Testo senza articoli.</span>',
    );
    expect(isAttachmentIndex(arabic)).toBe(false);
    expect(unarticledAnnexLabel(arabic)).toBe('ALLEGATO 1');
    expect(renderLegalText(arabic)).toBe('ALLEGATO 1\nTesto senza articoli.');
  });

  it('recognizes INDICE ALLEGATI and INDICE GENERALE while rejecting partial or non-index pages', () => {
    const dlgs36Index = parseArticleHtml(readFixture('normattiva-dlgs36-2023-annex1-art1.html'));
    expect(isAttachmentIndex(dlgs36Index)).toBe(true);
    expect(unarticledAnnexLabel(dlgs36Index)).toBeUndefined();
    expect(
      isAttachmentIndex(parseArticleHtml(readFixture('normattiva-dlgs104-2010-annex2-art1.html'))),
    ).toBe(false);
    expect(isAttachmentIndex(parseArticleHtml(indiceGenerale))).toBe(true);
    expect(
      isAttachmentIndex(
        parseArticleHtml(
          '<span class="attachment-just-text">INDICE GENERALE<br>Allegato 1 - Testo<br>Art. 91 - Testo</span>',
        ),
      ),
    ).toBe(false);

    for (const html of [
      '<span class="attachment-just-text">INDICE ALLEGATI<br>Allegato I.1<br>Solo uno</span>',
      '<span class="attachment-just-text">INDICE ALLEGATI<br>Testo introduttivo<br>Allegato I.1<br>Uno<br>Allegato I.2<br>Due</span>',
      '<span class="attachment-just-text">INDICE ALLEGATI<br>Allegato I.1<br>Uno<br>Due<br>Tre<br>Quattro<br>Allegato I.2<br>Cinque</span>',
      '<span class="attachment-just-text">INDICE ALLEGATI<br>Allegato I.1<br>Uno<br>Art. 1<br>Testo</span>',
      '<span class="attachment-just-text">INDICE ALLEGATI<br>Allegato di<br>Uno<br>Allegato I.2<br>Due</span>',
    ]) {
      expect(isAttachmentIndex(parseArticleHtml(html)), html).toBe(false);
    }
  });

  it('keeps direct parseArticleHtml throws on unrecognized or empty attachment markup', () => {
    for (const html of [
      '<p>Risposta senza articolo.</p>',
      '<span class="attachment-just-text"> <br> </span>',
    ]) {
      let caught: unknown;
      try {
        parseArticleHtml(html);
      } catch (error) {
        caught = error;
      }
      expect(caught, html).toMatchObject({
        message: 'Normattiva returned unrecognized article HTML.',
        data: { reason: 'unexpected_upstream_response' },
      });
      expect(isNoArticleHtmlError(caught), html).toBe(true);
    }
    let limitError: unknown;
    try {
      parseArticleHtml(
        `<h2 class="article-num-akn">Art. 1</h2>${'<span>'.repeat(256)}x${'</span>'.repeat(256)}`,
      );
    } catch (error) {
      limitError = error;
    }
    expect(limitError).toMatchObject({ data: { reason: 'unexpected_upstream_response' } });
    expect(isNoArticleHtmlError(limitError)).toBe(false);
  });

  it('ranks comma suffix variants by shared ordinal in art-just-text-akn', () => {
    const commiOf = (body: string) => {
      const tree = parseArticleHtml(
        `<h2 class="article-num-akn">Art. 1</h2><span class="art-just-text-akn">${body}</span>`,
      );
      const selected = selectProvision(tree, { article: '1' }, { articleResponse: true });
      if (selected.status !== 'found') throw new Error('Expected Art. 1.');
      return outlineCommi(selected.node).map((entry) => entry.label);
    };
    expect(commiOf('1. Uno.<br>1-sexdecies. Sedici.<br>1-sexiesdecies. Sedici bis.')).toEqual([]);
    expect(commiOf('1. Uno.<br>1-sexiesdecies. Sedici.<br>1-sexdecies. Sedici bis.')).toEqual([]);
    expect(commiOf('1. Uno.<br>1-novies. Nove.<br>1-nonies. Nove bis.')).toEqual([]);
    expect(commiOf('1. Uno.<br>1-nonies. Nove.<br>1-decies. Dieci.')).toEqual([
      '1',
      '1-nonies',
      '1-decies',
    ]);
    expect(commiOf('1. Uno.<br>1-sexdecies. Sedici.<br>1-septiesdecies. Diciassette.')).toEqual([
      '1',
      '1-sexdecies',
      '1-septiesdecies',
    ]);
  });

  it('parses attachment-just-text, multi-part dotted commas, and INDICE ALLEGATI in linear time', () => {
    const shapes: ReadonlyArray<readonly [string, (n: number) => string]> = [
      ['one long line ending in a break', (n) => `${'x'.repeat(n)}\ny`],
      ['repeated crlf whitespace', (n) => '  \r\n'.repeat(Math.floor(n / 4))],
    ];
    assertLinearTime(
      (body) => {
        const tree = parseArticleHtml(`<span class="attachment-just-text">${body}</span>`);
        if (isAttachmentIndex(tree)) throw new Error('Expected non-index attachment.');
      },
      [
        ['long unarticled line ending in break', (n) => `ALLEGATO I\n${'x'.repeat(n)}\ny`],
        ['leading repeated crlf', (n) => `${'  \r\n'.repeat(Math.floor(n / 4))}ALLEGATO I`],
        [
          'long index-like heading',
          (n) => `INDICE ALLEGATI\nAllegato ${'I'.repeat(n)}!\nAllegato I.2`,
        ],
        [
          'long index spaces ending in break',
          (n) => `INDICE ALLEGATI\nAllegato I${' '.repeat(n)}!\ny`,
        ],
        [
          'long index trailing crlf',
          (n) => `INDICE ALLEGATI\nAllegato I.1\n${'  \r\n'.repeat(Math.floor(n / 4))}`,
        ],
      ],
    );
    assertLinearTime((body) => {
      const tree = parseArticleHtml(
        `<span class="attachment-just-text">INDICE ALLEGATI\nAllegato I.1\n${body}\nAllegato I.2\nFine</span>`,
      );
      if (!isAttachmentIndex(tree)) throw new Error('Expected INDICE ALLEGATI index.');
    }, shapes);
    assertLinearTime(
      (body) => {
        const tree = parseArticleHtml(
          `<h2 class="article-num-akn">Art. 1</h2><span class="art-just-text-akn">1. Uno.<br>1${body}</span>`,
        );
        const selected = selectProvision(tree, { article: '1' }, { articleResponse: true });
        if (selected.status !== 'found') throw new Error('Expected Art. 1.');
      },
      [
        [
          'multi-part comma spaces and hyphens',
          (n) =>
            `${' '.repeat(Math.floor(n / 3))}-${'a'.repeat(Math.floor(n / 3))}-${' '.repeat(Math.floor(n / 3))}!`,
        ],
        ['long comma line ending in break', (n) => `-${'a'.repeat(n)}\ny`],
        ['comma repeated crlf', (n) => ` ${'  \r\n'.repeat(Math.floor(n / 4))}`],
      ],
    );
  }, 0);
});

describe('createArticleReader routing and interpretation', () => {
  const apiOrigin = 'https://api.normattiva.it';
  const apiPrefix = '/t/normattiva.api/bff-opendata/v1/api/v1';
  const runDay = '2026-12-16';
  const signal = new AbortController().signal;
  type Exchange = [path: string, response: Response | Error | (() => Response | Error)];
  const queue: Exchange[] = [];
  const recorded: Array<{ body: unknown; path: string }> = [];

  const fetchStub = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const parsed = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
    );
    if (parsed.origin !== apiOrigin || !parsed.pathname.startsWith(apiPrefix)) {
      throw new Error(`Unexpected origin/path: ${parsed.href}`);
    }
    const path = parsed.pathname.slice(apiPrefix.length);
    const next = queue.shift();
    if (!next) throw new Error(`Unexpected request to ${path}`);
    if (next[0] !== path) throw new Error(`Expected ${next[0]}, got ${path}`);
    recorded.push({ path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const answer = typeof next[1] === 'function' ? next[1]() : next[1];
    if (answer instanceof Error) throw answer;
    return answer.clone();
  });

  const dlgs36: VerifiedActIdentity = {
    codice_redazionale: '23G00044',
    data_gu: '2023-03-31',
    type: 'DECRETO LEGISLATIVO',
    type_code: 'PLL',
    number: '36',
    enacted_on: '2023-03-31',
    label: 'D.Lgs. 36/2023',
    urn: 'urn:nir:stato:decreto.legislativo:2023-03-31;36',
    eu_references: [],
  };
  const rdl1578: VerifiedActIdentity = {
    codice_redazionale: '033U1578',
    data_gu: '1933-12-05',
    type: 'REGIO DECRETO-LEGGE',
    type_code: 'PRL',
    number: '1578',
    enacted_on: '1933-11-27',
    label: 'R.D.L. 1578/1933',
    urn: 'urn:nir:stato:regio.decreto.legge:1933-11-27;1578',
    eu_references: [],
  };
  const dm224: VerifiedActIdentity = {
    codice_redazionale: '26G00234',
    data_gu: '2026-12-03',
    type: 'DECRETO',
    type_code: 'DCT',
    number: '224',
    enacted_on: '2026-10-21',
    label: 'Decreto 21 ottobre 2026, n. 224',
    eu_references: [],
  };
  const l241: VerifiedActIdentity = {
    codice_redazionale: '090G0294',
    data_gu: '1990-08-18',
    type: 'LEGGE',
    type_code: 'PLE',
    number: '241',
    enacted_on: '1990-08-07',
    label: 'L. 241/1990',
    urn: 'urn:nir:stato:legge:1990-08-07;241',
    eu_references: [],
  };
  const dlgs81: VerifiedActIdentity = {
    codice_redazionale: '008G0104',
    data_gu: '2008-04-30',
    type: 'DECRETO LEGISLATIVO',
    type_code: 'PLL',
    number: '81',
    enacted_on: '2008-04-09',
    label: 'D.Lgs. 81/2008',
    urn: 'urn:nir:stato:decreto.legislativo:2008-04-09;81',
    eu_references: [],
  };
  const dlgs206: VerifiedActIdentity = {
    codice_redazionale: '005G0232',
    data_gu: '2005-10-08',
    type: 'DECRETO LEGISLATIVO',
    type_code: 'PLL',
    number: '206',
    enacted_on: '2005-09-06',
    label: 'D.Lgs. 206/2005',
    urn: 'urn:nir:stato:decreto.legislativo:2005-09-06;206',
    eu_references: [],
  };

  function detailResponse(
    target: VerifiedActIdentity,
    html: string,
    start = '20240101',
    end = '99999999',
  ): Response {
    return Response.json({
      data: {
        atto: {
          titolo: target.label,
          codiceRedazionale: target.codice_redazionale,
          dataGU: target.data_gu,
          articoloHtml: html,
          articoloDataInizioVigenza: start,
          articoloDataFineVigenza: end,
        },
      },
    });
  }

  const blank404 = () => Response.json({ message: '', code: null }, { status: 404 });
  const none404 = () =>
    Response.json({ message: 'Nessun articolo trovato', code: null }, { status: 404 });
  const diag404 = (code: string) =>
    Response.json(
      {
        message: `dataPubblicazioneGazzetta:2023-03-31 codiceRedazionale:${code} idArticolo:1 idSottoArticolo:1 idSottoArticolo1:null`,
        code: null,
      },
      { status: 404 },
    );
  const resetError = () => Object.assign(new Error('socket reset'), { code: 'ECONNRESET' });

  async function run<T>(promise: Promise<T>, advanceMs = 15_000): Promise<T> {
    promise.catch(() => {});
    await vi.advanceTimersByTimeAsync(advanceMs);
    return promise;
  }

  beforeAll(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-16T12:00:00Z'));
    vi.stubGlobal('fetch', fetchStub);
  });

  afterEach(async () => {
    const leftover = queue.splice(0).map(([path]) => path);
    recorded.length = 0;
    await vi.advanceTimersByTimeAsync(200_000);
    expect(leftover).toEqual([]);
  });

  afterAll(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('reads current-date annexes via coordinates with flagTipoArticolo', async () => {
    const reader = createArticleReader(dlgs36, { kind: 'date', as_of: runDay }, runDay, signal);
    queue.push([
      '/atto/dettaglio-atto',
      detailResponse(
        dlgs36,
        '<span class="attachment-just-text">Allegato I.1<br>Articolo 1.<br>1. Definizioni.</span>',
        '20241231',
      ),
    ]);
    const read = await run(reader({ article: '1', annex: 2 }));
    expect(read).toMatchObject({
      status: 'article',
      validity: { valid_from: '2024-12-31', valid_to: null },
    });
    expect(recorded).toEqual([
      {
        path: '/atto/dettaglio-atto',
        body: {
          dataGU: '2023-03-31',
          codiceRedazionale: '23G00044',
          idArticolo: 1,
          sottoArticolo: 1,
          sottoArticolo1: 0,
          flagTipoArticolo: 2,
          dataVigenza: runDay,
        },
      },
    ]);
  });

  it('tracks ownPublication and performs one coordinates fallback on unconfirmed annex URN misses', async () => {
    const dated = createArticleReader(
      dlgs36,
      { kind: 'date', as_of: '2026-12-01' },
      runDay,
      signal,
    );
    queue.push(['/atto/dettaglio-atto-urn', diag404('23g00044')]);
    expect(await run(dated({ article: '1', annex: 3 }))).toEqual({
      status: 'article_absent',
      ownPublication: true,
    });
    expect(recorded).toHaveLength(1);
    recorded.length = 0;

    queue.push(
      ['/atto/dettaglio-atto-urn', diag404('23A02179')],
      [
        '/atto/dettaglio-atto',
        detailResponse(
          dlgs36,
          '<span class="attachment-just-text">Allegato I.1<br>Articolo 1.<br>1. Testo.</span>',
          '20241231',
        ),
      ],
    );
    expect(await run(dated({ article: '1', annex: 2 }))).toMatchObject({ status: 'article' });
    expect(recorded.map((call) => call.path)).toEqual([
      '/atto/dettaglio-atto-urn',
      '/atto/dettaglio-atto',
    ]);
    recorded.length = 0;

    queue.push(
      ['/atto/dettaglio-atto-urn', blank404()],
      ['/atto/dettaglio-atto', diag404('23G00044')],
    );
    expect(await run(dated({ article: '1', annex: 99 }))).toEqual({
      status: 'article_absent',
      ownPublication: true,
    });
    recorded.length = 0;

    // Main-text blank 404 never triggers the annex coordinates fallback.
    queue.push(['/atto/dettaglio-atto-urn', blank404()]);
    expect(await run(dated({ article: '999' }))).toEqual({
      status: 'article_absent',
      ownPublication: false,
    });
    expect(recorded).toHaveLength(1);
    recorded.length = 0;

    // Coordinates returning text outside as_of maps to unsupported_address.
    const earlier = createArticleReader(
      dlgs36,
      { kind: 'date', as_of: '2024-01-01' },
      runDay,
      signal,
    );
    queue.push(
      ['/atto/dettaglio-atto-urn', blank404()],
      [
        '/atto/dettaglio-atto',
        detailResponse(
          dlgs36,
          '<span class="attachment-just-text">Allegato I.1<br>Articolo 1.<br>1. Testo.</span>',
          '20241231',
        ),
      ],
    );
    expect(await run(earlier({ article: '1', annex: 2 }))).toEqual({
      status: 'unsupported_address',
    });
    recorded.length = 0;

    // Coordinates fallback failure sets currentFormFailed and keeps ownPublication false.
    const failing = createArticleReader(
      dlgs36,
      { kind: 'date', as_of: '2026-11-01' },
      runDay,
      signal,
    );
    queue.push(
      ['/atto/dettaglio-atto-urn', blank404()],
      ['/atto/dettaglio-atto', new Response(null, { status: 502 })],
      ['/atto/dettaglio-atto', new Response(null, { status: 502 })],
      ['/atto/dettaglio-atto-urn', blank404()],
    );
    expect(await run(failing({ article: '1', annex: 4 }))).toEqual({
      status: 'article_absent',
      ownPublication: false,
    });
    expect(await run(failing({ article: '1', annex: 5 }))).toEqual({
      status: 'article_absent',
      ownPublication: false,
    });
    expect(recorded.map((call) => call.path)).toEqual([
      '/atto/dettaglio-atto-urn',
      '/atto/dettaglio-atto',
      '/atto/dettaglio-atto',
      '/atto/dettaglio-atto-urn',
    ]);
  });

  it('does not loop back to coordinates after reset, and flags differing coordinates 404 codes', async () => {
    const current = createArticleReader(dlgs36, { kind: 'date', as_of: runDay }, runDay, signal);
    queue.push(
      ['/atto/dettaglio-atto', resetError()],
      ['/atto/dettaglio-atto', resetError()],
      ['/atto/dettaglio-atto-urn', blank404()],
    );
    expect(await run(current({ article: '1', annex: 6 }))).toEqual({
      status: 'article_absent',
      ownPublication: false,
    });
    expect(recorded.map((call) => call.path)).toEqual([
      '/atto/dettaglio-atto',
      '/atto/dettaglio-atto',
      '/atto/dettaglio-atto-urn',
    ]);
    recorded.length = 0;

    const fresh = createArticleReader(dlgs36, { kind: 'date', as_of: runDay }, runDay, signal);
    queue.push(['/atto/dettaglio-atto', diag404('23A02179')], ['/atto/dettaglio-atto', none404()]);
    expect(await run(fresh({ article: '1', annex: 7 }))).toEqual({
      status: 'article_absent',
      ownPublication: false,
    });
    expect(await run(fresh({ article: '1', annex: 8 }))).toEqual({
      status: 'article_absent',
      ownPublication: true,
    });
  });

  it('bounds flagTipoArticolo to int32 and routes no-URN/R.D.L. annexes and originals via coordinates', async () => {
    const noUrnToday = createArticleReader(dm224, { kind: 'date', as_of: runDay }, runDay, signal);
    expect(await run(noUrnToday({ article: '1', annex: 2_147_483_648 }))).toEqual({
      status: 'unsupported_address',
    });
    expect(await run(noUrnToday({ article: '01' }))).toEqual({ status: 'unsupported_address' });
    expect(recorded).toHaveLength(0);

    queue.push([
      '/atto/dettaglio-atto',
      detailResponse(dm224, '<h2 class="article-num-akn">Art. 1</h2><p>Allegato.</p>', '20261203'),
    ]);
    expect(await run(noUrnToday({ article: '1', annex: 1 }))).toMatchObject({ status: 'article' });
    recorded.length = 0;

    // 26G00234 original: true returns scheduled text without dataVigenza; today returns not_yet_in_force.
    const dmOrig = createArticleReader(dm224, original, runDay, signal);
    queue.push([
      '/atto/dettaglio-atto',
      detailResponse(dm224, '<h2 class="article-num-akn">Art. 1</h2><p>Originale.</p>', '20261218'),
    ]);
    expect(await run(dmOrig({ article: '1' }))).toMatchObject({
      status: 'article',
      validity: { valid_from: '2026-12-18', valid_to: null },
    });
    expect(recorded[0]).toEqual({
      path: '/atto/dettaglio-atto',
      body: {
        dataGU: '2026-12-03',
        codiceRedazionale: '26G00234',
        idArticolo: 1,
        sottoArticolo: 1,
        sottoArticolo1: 0,
        tipoDettaglio: 'originario',
      },
    });
    expect(recorded[0]?.body).not.toHaveProperty('dataVigenza');
    recorded.length = 0;

    queue.push([
      '/atto/dettaglio-atto',
      detailResponse(
        dm224,
        '<h2 class="article-num-akn">Art. 1</h2><span class="art-just-text-akn">NON ANCORA ESISTENTE O VIGENTE</span>',
        '0',
        '20261217',
      ),
    ]);
    expect(await run(noUrnToday({ article: '1' }))).toEqual({
      status: 'not_yet_in_force',
      valid_from: '2026-12-18',
    });
    recorded.length = 0;

    // R.D.L. 1578/1933 today annex and original: true both go directly to coordinates.
    const rdlToday = createArticleReader(rdl1578, { kind: 'date', as_of: runDay }, runDay, signal);
    queue.push([
      '/atto/dettaglio-atto',
      detailResponse(
        rdl1578,
        '<h2 class="article-num-akn">Art. 1</h2><p>Allegato.</p>',
        '19340201',
      ),
    ]);
    expect(await run(rdlToday({ article: '1', annex: 1 }))).toMatchObject({ status: 'article' });
    expect(recorded[0]).toEqual({
      path: '/atto/dettaglio-atto',
      body: {
        dataGU: '1933-12-05',
        codiceRedazionale: '033U1578',
        idArticolo: 1,
        sottoArticolo: 1,
        sottoArticolo1: 0,
        flagTipoArticolo: 1,
        dataVigenza: runDay,
      },
    });
    recorded.length = 0;

    // R.D.L. 1578/1933 original: true goes directly to coordinates with tipoDettaglio: originario.
    const rdlOrig = createArticleReader(rdl1578, original, runDay, signal);
    queue.push([
      '/atto/dettaglio-atto',
      detailResponse(
        rdl1578,
        '<h2 class="article-num-akn">Art. 17</h2><p>Testo 1933.</p>',
        '19340201',
        '19400507',
      ),
    ]);
    expect(await run(rdlOrig({ article: '17' }))).toMatchObject({
      status: 'article',
      validity: { valid_from: '1934-02-01', valid_to: '1940-05-07' },
    });
    expect(recorded[0]?.path).toBe('/atto/dettaglio-atto');
    recorded.length = 0;

    // D.Lgs. 36/2023 annex 2 original: URN-first, then originario fallback on Nessun articolo trovato.
    const dlgs36Orig = createArticleReader(dlgs36, original, runDay, signal);
    queue.push(
      ['/atto/dettaglio-atto-urn', none404()],
      [
        '/atto/dettaglio-atto',
        detailResponse(
          dlgs36,
          '<span class="attachment-just-text">Allegato I.1<br>Articolo 1.<br>1. Originale.</span>',
          '20230401',
          '20241230',
        ),
      ],
    );
    expect(await run(dlgs36Orig({ article: '1', annex: 2 }))).toMatchObject({
      status: 'article',
      validity: { valid_from: '2023-04-01', valid_to: '2024-12-30' },
    });
    expect(recorded[0]?.path).toBe('/atto/dettaglio-atto-urn');
    expect(recorded[1]?.body).toMatchObject({
      flagTipoArticolo: 2,
      tipoDettaglio: 'originario',
    });
    expect(recorded[1]?.body).not.toHaveProperty('dataVigenza');
    recorded.length = 0;

    // L. 241/1990 21-octies today -> sottoArticolo 8; original -> URN first (no fallback without annex).
    const l241Today = createArticleReader(l241, { kind: 'date', as_of: runDay }, runDay, signal);
    queue.push([
      '/atto/dettaglio-atto',
      detailResponse(
        l241,
        '<h2 class="article-num-akn">Art. 21-octies</h2><p>Annullabilità.</p>',
        '20200717',
      ),
    ]);
    expect(await run(l241Today({ article: '21', suffix: 'octies' }))).toMatchObject({
      status: 'article',
      validity: { valid_from: '2020-07-17', valid_to: null },
    });
    expect(recorded[0]?.body).toMatchObject({
      idArticolo: 21,
      sottoArticolo: 8,
      sottoArticolo1: 0,
    });
    recorded.length = 0;

    const l241Orig = createArticleReader(l241, original, runDay, signal);
    queue.push(['/atto/dettaglio-atto-urn', none404()]);
    expect(await run(l241Orig({ article: '21', suffix: 'octies' }))).toEqual({
      status: 'article_absent',
      ownPublication: false,
    });
    expect(recorded).toHaveLength(1);
    recorded.length = 0;

    // URN refusal on original: true recovers via originario when found, keeps upstream_refused on 404.
    queue.push(
      ['/atto/dettaglio-atto-urn', resetError()],
      ['/atto/dettaglio-atto-urn', resetError()],
      [
        '/atto/dettaglio-atto',
        detailResponse(l241, '<h2 class="article-num-akn">Art. 1</h2><p>1990.</p>', '19900902'),
      ],
    );
    expect(await run(l241Orig({ article: '1' }))).toMatchObject({
      status: 'article',
      validity: { valid_from: '1990-09-02', valid_to: null },
    });
    expect(recorded[2]?.body).toMatchObject({ tipoDettaglio: 'originario' });
    recorded.length = 0;

    queue.push(['/atto/dettaglio-atto', none404()]);
    expect(await run(l241Orig({ article: '21', suffix: 'octies' }))).toMatchObject({
      status: 'upstream_refused',
    });
  });

  it('propagates caller abort during the annex coordinates fallback', async () => {
    const controller = new AbortController();
    const reader = createArticleReader(
      dlgs36,
      { kind: 'date', as_of: '2026-10-01' },
      runDay,
      controller.signal,
    );
    const reason = new DOMException('cancelled', 'AbortError');
    queue.push(
      ['/atto/dettaglio-atto-urn', blank404()],
      [
        '/atto/dettaglio-atto',
        () => {
          controller.abort(reason);
          throw reason;
        },
      ],
    );
    await expect(run(reader({ article: '1', annex: 12 }))).rejects.toBe(reason);
  });

  it('never calls detailUrn for bare decimals, encodes sottoArticolo1, and shares cache keys by ordinal', async () => {
    const cpToday = createArticleReader(cp, { kind: 'date', as_of: runDay }, runDay, signal);
    const cpPast = createArticleReader(cp, { kind: 'date', as_of: '2026-05-01' }, runDay, signal);
    const cpOrig = createArticleReader(cp, original, runDay, signal);

    for (const bad of [
      { article: '518.214748364', annex: 1 },
      { article: `518.${'9'.repeat(400)}`, annex: 1 },
      { article: '0518.1', annex: 1 },
      { article: '416.1', suffix: 'bis', annex: 1 },
    ] satisfies ProvisionAddress[]) {
      expect(await run(cpToday(bad)), JSON.stringify(bad)).toEqual({
        status: 'unsupported_address',
      });
    }
    expect(recorded).toHaveLength(0);

    queue.push(
      ['/atto/dettaglio-atto', none404()],
      ['/atto/dettaglio-atto', none404()],
      ['/atto/dettaglio-atto', none404()],
      ['/atto/dettaglio-atto', none404()],
    );
    await run(cpToday({ article: '518.1', annex: 1 }));
    await run(cpPast({ article: '518.1', annex: 1 }));
    await run(cpOrig({ article: '518.1', annex: 1 }));
    await run(cpToday({ article: '518.214748363', annex: 1 }));
    expect(recorded.every((call) => call.path === '/atto/dettaglio-atto')).toBe(true);
    expect(recorded[0]?.body).toMatchObject({
      idArticolo: 518,
      sottoArticolo: 1,
      sottoArticolo1: 20,
      flagTipoArticolo: 1,
      dataVigenza: runDay,
    });
    expect(recorded[2]?.body).toMatchObject({
      idArticolo: 518,
      sottoArticolo: 1,
      sottoArticolo1: 20,
      tipoDettaglio: 'originario',
    });
    expect(recorded[2]?.body).not.toHaveProperty('dataVigenza');
    expect(recorded[3]?.body).toMatchObject({ sottoArticolo1: 2_147_483_640 });
    recorded.length = 0;

    // Even on ConnectionReset, bare decimals throw without touching detailUrn.
    queue.push(['/atto/dettaglio-atto', resetError()], ['/atto/dettaglio-atto', resetError()]);
    await expect(run(cpToday({ article: '518.2', annex: 1 }))).rejects.toMatchObject({
      data: { reason: 'upstream_unavailable' },
    });
    expect(recorded.map((call) => call.path)).toEqual([
      '/atto/dettaglio-atto',
      '/atto/dettaglio-atto',
    ]);
    recorded.length = 0;

    // Suffixed decimals and extended suffixes encode ordinals + sottoArticolo1 on today's read.
    const freshCp = createArticleReader(cp, { kind: 'date', as_of: runDay }, runDay, signal);
    const wireCases: Array<[ProvisionAddress, number, number, number]> = [
      [{ article: '416', suffix: 'bis.1', annex: 1 }, 416, 2, 20],
      [{ article: '473', suffix: 'bis.12', annex: 1 }, 473, 2, 130],
      [{ article: '518', suffix: 'undevicies', annex: 1 }, 518, 19, 0],
      [{ article: '98', suffix: 'vicies-semel' }, 98, 21, 0],
      [{ article: '98', suffix: 'tricies' }, 98, 30, 0],
    ];
    for (const [address, idArticolo, sottoArticolo, sottoArticolo1] of wireCases) {
      queue.push(['/atto/dettaglio-atto', none404()]);
      await run(freshCp(address));
      expect(recorded.at(-1)?.body).toMatchObject({ idArticolo, sottoArticolo, sottoArticolo1 });
    }
    recorded.length = 0;

    // Suffixed decimal on past as_of and original goes URN-first.
    queue.push(['/atto/dettaglio-atto-urn', diag404('000G0001')]);
    await run(cpPast({ article: '416', suffix: 'bis.1', annex: 1 }));
    queue.push(['/atto/dettaglio-atto-urn', diag404('000G0001')]);
    await run(cpOrig({ article: '416', suffix: 'bis.1', annex: 1 }));
    expect(recorded).toEqual([
      {
        path: '/atto/dettaglio-atto-urn',
        body: { urn: 'urn:nir:stato:regio.decreto:1930-10-19;1398:1~art416bis.1!vig=2026-05-01' },
      },
      {
        path: '/atto/dettaglio-atto-urn',
        body: { urn: 'urn:nir:stato:regio.decreto:1930-10-19;1398:1~art416bis.1@originale' },
      },
    ]);
    recorded.length = 0;

    // Variant spellings of one ordinal share a single cache entry.
    const cacheAct = { ...rd262, codice_redazionale: '042U0262', data_gu: '1942-04-04' };
    const ccToday = createArticleReader(cacheAct, { kind: 'date', as_of: runDay }, runDay, signal);
    queue.push([
      '/atto/dettaglio-atto',
      detailResponse(
        cacheAct,
        '<h2 class="article-num-akn">Art. 2545-sexiesdecies</h2><p>Testo.</p>',
        '20220715',
      ),
    ]);
    expect(await run(ccToday({ article: '2545', suffix: 'sexiesdecies', annex: 2 }))).toMatchObject(
      { status: 'article' },
    );
    expect(await run(ccToday({ article: '2545', suffix: 'sexdecies', annex: 2 }))).toMatchObject({
      status: 'article',
    });
    expect(await run(ccToday({ article: '2545', suffix: 'sex-decies', annex: 2 }))).toMatchObject({
      status: 'article',
    });
    expect(recorded).toHaveLength(1);
    expect(recorded[0]?.body).toMatchObject({ sottoArticolo: 16 });
    recorded.length = 0;

    const cpCache = { ...cp, codice_redazionale: '030U1398', data_gu: '1930-10-26' };
    const cpCacheToday = createArticleReader(
      cpCache,
      { kind: 'date', as_of: runDay },
      runDay,
      signal,
    );
    queue.push([
      '/atto/dettaglio-atto',
      detailResponse(
        cpCache,
        '<h2 class="article-num-akn">Art. 609-novies</h2><p>Pene accessorie.</p>',
        '20140207',
      ),
    ]);
    expect(await run(cpCacheToday({ article: '609', suffix: 'novies', annex: 1 }))).toMatchObject({
      status: 'article',
    });
    expect(await run(cpCacheToday({ article: '609', suffix: 'nonies', annex: 1 }))).toMatchObject({
      status: 'article',
    });
    expect(recorded).toHaveLength(1);
    expect(recorded[0]?.body).toMatchObject({ sottoArticolo: 9 });
  });

  it('serves unarticled annexes for article 1, detects INDICE ALLEGATI, and preserves call-level errors', async () => {
    const reader81 = createArticleReader(dlgs81, { kind: 'date', as_of: runDay }, runDay, signal);
    queue.push([
      '/atto/dettaglio-atto',
      detailResponse(dlgs81, readFixture('normattiva-dlgs81-2008-annex1-art1.html'), '20211221'),
    ]);
    expect(await run(reader81({ article: '1', annex: 1 }))).toMatchObject({
      status: 'article',
      possiblyPartial: false,
      unarticledAnnex: { label: 'ALLEGATO I' },
      validity: { valid_from: '2021-12-21', valid_to: null },
    });

    // article !== '1' (Allegato I-bis at idArticolo 2) returns unsupported_address.
    queue.push([
      '/atto/dettaglio-atto',
      detailResponse(dlgs81, readFixture('normattiva-dlgs81-2008-annex1-art2.html'), '20251031'),
    ]);
    expect(await run(reader81({ article: '2', annex: 1 }))).toEqual({
      status: 'unsupported_address',
    });

    // Main-text unarticled annex returns unsupported_address.
    queue.push([
      '/atto/dettaglio-atto',
      detailResponse(dlgs81, readFixture('normattiva-dlgs81-2008-annex1-art1.html'), '20211221'),
    ]);
    expect(await run(reader81({ article: '1' }))).toEqual({ status: 'unsupported_address' });

    // Dated unarticled annex with suffix (Allegato II-septies) respects validity window.
    const reader206In = createArticleReader(
      dlgs206,
      { kind: 'date', as_of: '2026-12-05' },
      runDay,
      signal,
    );
    const dlgs206Html = readFixture('normattiva-dlgs206-2005-annex2-art1septies-20261205.html');
    queue.push([
      '/atto/dettaglio-atto-urn',
      detailResponse(dlgs206, dlgs206Html, '20261022', '20261205'),
    ]);
    expect(await run(reader206In({ article: '1', suffix: 'septies', annex: 2 }))).toMatchObject({
      status: 'article',
      unarticledAnnex: { label: 'Allegato II-septies' },
      validity: { valid_from: '2026-10-22', valid_to: '2026-12-05' },
    });

    const reader206Out = createArticleReader(
      dlgs206,
      { kind: 'date', as_of: '2026-12-06' },
      runDay,
      signal,
    );
    queue.push([
      '/atto/dettaglio-atto-urn',
      detailResponse(dlgs206, dlgs206Html, '20261022', '20261205'),
    ]);
    expect(await run(reader206Out({ article: '1', suffix: 'septies', annex: 2 }))).toEqual({
      status: 'unsupported_address',
    });

    // INDICE ALLEGATI returns attachment_index, and rejects when validity excludes as_of.
    const reader36 = createArticleReader(dlgs36, { kind: 'date', as_of: runDay }, runDay, signal);
    const indiceHtml = readFixture('normattiva-dlgs36-2023-annex1-art1.html');
    queue.push(['/atto/dettaglio-atto', detailResponse(dlgs36, indiceHtml, '20230401')]);
    expect(await run(reader36({ article: '1', annex: 1 }))).toEqual({
      status: 'attachment_index',
    });

    const reader36Past = createArticleReader(
      dlgs36,
      { kind: 'date', as_of: '2023-03-31' },
      runDay,
      signal,
    );
    queue.push(['/atto/dettaglio-atto-urn', detailResponse(dlgs36, indiceHtml, '20230401')]);
    await expect(run(reader36Past({ article: '1', annex: 1 }))).rejects.toMatchObject({
      data: { reason: 'unexpected_upstream_response' },
    });

    // Unrecognized HTML, empty attachment-just-text, and preamble-only become unsupported_address.
    for (const [annex, html] of [
      [10, '<p>Risposta senza articolo.</p>'],
      [11, '<span class="attachment-just-text"> <br> </span>'],
      [
        12,
        '<h2 class="preamble-title-akn">Preambolo</h2><p>Visto.</p><span class="preamble-end-akn"></span>',
      ],
    ] as const) {
      queue.push(['/atto/dettaglio-atto', detailResponse(dlgs81, html)]);
      expect(await run(reader81({ article: '1', annex })), html).toEqual({
        status: 'unsupported_address',
      });
    }

    // Lower Arabic unarticled annex is allowed; higher Arabic unarticled annex throws.
    queue.push([
      '/atto/dettaglio-atto',
      detailResponse(dlgs81, '<span class="attachment-just-text">ALLEGATO 1<br>Testo.</span>'),
    ]);
    expect(await run(reader81({ article: '1', annex: 2 }))).toMatchObject({
      status: 'article',
      unarticledAnnex: { label: 'ALLEGATO 1' },
    });

    const dlgs81Err = { ...dlgs81, codice_redazionale: '008G0199' };
    const reader81Err = createArticleReader(
      dlgs81Err,
      { kind: 'date', as_of: runDay },
      runDay,
      signal,
    );
    for (const [label, html] of [
      ['higher unarticled annex', '<span class="attachment-just-text">ALLEGATO 2<br>Testo.</span>'],
      [
        'higher articulated annex',
        '<span class="attachment-just-text">ALLEGATO 2<br>Art. 1<br>Testo.</span>',
      ],
      ['wrong article', '<h2 class="article-num-akn">Art. 91</h2><p>Altro.</p>'],
      [
        'depth limit',
        `<h2 class="article-num-akn">Art. 1</h2>${'<span>'.repeat(256)}x${'</span>'.repeat(256)}`,
      ],
    ] as const) {
      queue.push(['/atto/dettaglio-atto', detailResponse(dlgs81Err, html)]);
      await expect(run(reader81Err({ article: '1', annex: 1 })), label).rejects.toMatchObject({
        data: { reason: 'unexpected_upstream_response' },
      });
    }

    // Zero-start unarticled annex: recognized marker maps to not_yet_in_force; prose throws.
    queue.push([
      '/atto/dettaglio-atto',
      detailResponse(
        dlgs81,
        '<span class="attachment-just-text">ALLEGATO I<br>NON ANCORA ESISTENTE O VIGENTE</span>',
        '0',
        '20261220',
      ),
    ]);
    expect(await run(reader81({ article: '1', annex: 15 }))).toEqual({
      status: 'not_yet_in_force',
      valid_from: '2026-12-21',
    });

    queue.push([
      '/atto/dettaglio-atto',
      detailResponse(
        dlgs81,
        '<span class="attachment-just-text">ALLEGATO I<br>Testo non riconosciuto.</span>',
        '0',
        '20261220',
      ),
    ]);
    await expect(run(reader81({ article: '1', annex: 16 }))).rejects.toMatchObject({
      data: { reason: 'unexpected_upstream_response' },
    });

    // Zero-start articulated historical absence is ownPublication: true with no coordinates fallback.
    queue.push([
      '/atto/dettaglio-atto-urn',
      detailResponse(
        dlgs36,
        '<h2 class="article-num-akn">Art. 1</h2><span class="art-just-text-akn">NON ANCORA ESISTENTE O VIGENTE</span>',
        '0',
        '20230331',
      ),
    ]);
    recorded.length = 0;
    expect(await run(reader36Past({ article: '1', annex: 17 }))).toEqual({
      status: 'article_absent',
      ownPublication: true,
    });
    expect(recorded).toHaveLength(1);
  });
});

describe('provision-contract schema', () => {
  it('accepts optional top-level lookup reason and preserves loose rawAddress string types', () => {
    const source = {
      name: 'Normattiva',
      url: 'https://www.normattiva.it/',
      publisher: 'IPZS',
      license: 'CC BY 4.0',
      license_url: 'https://creativecommons.org/licenses/by/4.0/',
      notice: 'Notice.',
    };
    for (const reason of [
      'unrecognized_citation',
      'unknown_act',
      'cited_type_mismatch',
      'unsupported_identifier',
    ] as const) {
      expect(
        provisionOutput.parse({ found: false, reason, guidance: 'Retry.', source }),
      ).toMatchObject({ found: false, reason });
    }
    expect(provisionOutput.parse({ found: false, guidance: 'Retry.', source })).not.toHaveProperty(
      'reason',
    );
    expect(provisionOutput.shape.notices.description).toMatch(/annex/i);
    expect(provisionInput.shape.act.description).toContain('Gazzetta Ufficiale');

    const schema = z
      .object({
        properties: z.object({
          provisions: z.object({
            items: z.object({
              anyOf: z.tuple([
                z.unknown(),
                z.object({
                  properties: z.record(z.string(), z.record(z.string(), z.unknown())),
                }),
              ]),
            }),
          }),
        }),
      })
      .parse(z.toJSONSchema(provisionInput, { io: 'input' }));
    const rawProps = schema.properties.provisions.items.anyOf[1].properties;
    for (const key of ['article', 'suffix', 'comma', 'letter']) {
      expect(rawProps?.[key]).toHaveProperty('type', 'string');
      expect(rawProps?.[key]).not.toHaveProperty('pattern');
    }
    expect(rawProps?.article?.description).toMatch(/518\.1.*without articles/i);
    expect(rawProps?.suffix?.description).toMatch(/bis.*tricies.*bis\.1/i);
  });
});
