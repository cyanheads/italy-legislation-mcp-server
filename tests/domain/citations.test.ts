/**
 * @fileoverview Citation normalization, verified vocabulary, and legal dates.
 * @module tests/domain/citations.test
 */
import { describe, expect, it, vi } from 'vitest';
import { extractEuReferences } from '@/domain/celex.js';
import { parseCitation, parseProvisionAddress } from '@/domain/citations.js';
import { dateSelectionSchema, resolveDateSelection, romeToday } from '@/domain/contracts.js';
import { ACT_TYPES, articleUrn, findActType, normattivaEli } from '@/domain/reference.js';
import { assertLinearTime } from '../helpers/linear-time.js';

describe('Italian citations', () => {
  it.each(['°', 'º'])('recognizes first-day ordinal %s in a written citation', (mark) => {
    expect(parseCitation(`art. 5 della legge 1${mark} dicembre 1970, n. 898`)).toMatchObject({
      kind: 'citation',
      number: '898',
      enacted_on: '1970-12-01',
      provision: { article: '5' },
    });
  });

  it('verifies a written enactment date and preserves the requested article', () => {
    expect(parseCitation('art. 5 della legge 1 dicembre 1970, n. 898')).toMatchObject({
      kind: 'citation',
      number: '898',
      enacted_on: '1970-12-01',
      provision: { article: '5' },
    });
    expect(parseCitation('legge 31 febbraio 1970, n. 898')).toEqual({
      kind: 'unrecognized_citation',
    });
    expect(parseCitation('legge 21° dicembre 1970, n. 898')).toEqual({
      kind: 'unrecognized_citation',
    });
  });

  it('preserves the bare RDL vocabulary code in statutory citations', () => {
    expect(parseCitation('RDL 1796/1925')).toMatchObject({
      kind: 'citation',
      year: 1925,
      number: '1796',
      type: { code: 'RDL', label: 'REGIO DECRETO LEGISLATIVO' },
    });
  });

  it.each([
    ['art. 12 cod. civ.', 2],
    ['art. 12 cod. pen.', 1],
    ['art. 12 cod. proc. civ.', 1],
    ['art. 12 cod. proc. pen.', undefined],
    ['art. 12 disp. prel.', 1],
    ['art. 12 disp. prel. c.c.', 1],
    ['art. 12 preleggi', 1],
  ])('accepts %s and preserves its annex', (input, annex) => {
    expect(parseCitation(input)).toMatchObject({ kind: 'citation', provision: { article: '12' } });
    const parsed = parseCitation(input);
    expect(parsed.kind === 'citation' && parsed.provision?.annex).toBe(annex);
  });

  it('excludes future second centuries using the calendar year in Rome', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2025-12-31T23:30:00Z'));
      expect(parseCitation('L. 241/90')).not.toHaveProperty('alternate_year');
      expect(parseCitation('1/03')).toMatchObject({ year: 1903, alternate_year: 2003 });
      expect(parseCitation('1/26')).toMatchObject({ year: 1926, alternate_year: 2026 });
      expect(parseCitation('1/27')).not.toHaveProperty('alternate_year');
      expect(parseCitation('1/2027')).toEqual({ kind: 'citation', number: '1', year: 2027 });
      expect(parseCitation('L. 241/9')).toEqual({ kind: 'unrecognized_citation' });
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['legge n. 241 del 1990', 'L. 241/1990'],
    ['D.Lgs. n. 196 del 2003', 'D.Lgs. 196/2003'],
    ['art. 02-bis, comma 3 della legge numero 0241 del 1990', 'art. 02-bis, comma 3 L. 241/1990'],
    ['R.D.L. 1796/1925', 'REGIO DECRETO-LEGGE 1796/1925'],
  ])('resolves %s with the same criteria as %s', (citation, canonical) => {
    expect(parseCitation(canonical).kind).toBe('citation');
    expect(parseCitation(citation)).toEqual(parseCitation(canonical));
  });

  it.each([
    'legge n. 241 del 90',
    'legge 241 del 90',
    'legge n. 0 del 1990',
    'legge 0 del 1990',
    'legge n. 241 del 0000',
    'legge n. 241 del 31 febbraio 1990',
    'legge n. 241 del 21° dicembre 1990',
    '241 del 1990',
    'n. 241 del 1990',
    'L. 7 agosto 1990.241',
    'legge241 del 1990',
  ])('rejects malformed year or date citations such as %s', (citation) => {
    expect(parseCitation(citation)).toEqual({ kind: 'unrecognized_citation' });
  });

  it.each([
    ['L. n. 241 del 7 agosto 1990', 'L. 7 agosto 1990, n. 241'],
    ['D.Lgs. n. 36 del 31 marzo 2023', 'D.Lgs. 31 marzo 2023, n. 36'],
    ['L. n. 898 del 1° dicembre 1970', 'L. 1° dicembre 1970, n. 898'],
    ['L. n. 898 del 1º dicembre 1970', 'L. 1º dicembre 1970, n. 898'],
    ['L. 241 del 7 agosto 1990', 'L. 7 agosto 1990, n. 241'],
    ['legge numero 0241 del 7 agosto 1990', 'L. 7 agosto 1990, n. 241'],
    ['L. n.241 del 7 agosto 1990', 'L. 7 agosto 1990, n. 241'],
    ['legge 241 del 1990', 'L. 241/1990'],
    ['D.Lgs. 36 del 2023', 'D.Lgs. 36/2023'],
    ['D.Lgs.36 del 2023', 'D.Lgs. 36/2023'],
    ['L.241 del 1990', 'L. 241/1990'],
    ['D.Lgs.36 del 31 marzo 2023', 'D.Lgs. 31 marzo 2023, n. 36'],
    ['L.241 del 7 agosto 1990', 'L. 7 agosto 1990, n. 241'],
    ['D.Lgs. n.196 del 2003', 'D.Lgs. 196/2003'],
    ['D10 5 del 1990', 'D10 5/1990'],
    ['3NA 5 del 1990', '3NA 5/1990'],
    ['RDL 1796 del 1925', 'RDL 1796/1925'],
    ['R.D.L. 1796 del 1925', 'R.D.L. 1796/1925'],
  ])(
    'parses number-before-date and omitted-n. form %s identically to %s',
    (citation, canonical) => {
      expect(parseCitation(canonical).kind).toBe('citation');
      expect(parseCitation(citation)).toEqual(parseCitation(canonical));
    },
  );

  it('resolves Costituzione della Repubblica Italiana alongside Cost. and Costituzione', () => {
    const expected = {
      kind: 'citation',
      year: 1947,
      enacted_on: '1947-12-27',
      type: { code: 'COS', label: 'COSTITUZIONE', urn_token: 'costituzione' },
      urn: 'urn:nir:stato:costituzione:1947-12-27',
    };
    expect(parseCitation('Cost.')).toEqual(expected);
    expect(parseCitation('Costituzione')).toEqual(expected);
    expect(parseCitation('Costituzione della Repubblica Italiana')).toEqual(expected);
    expect(parseCitation('art. 117 della Costituzione della Repubblica Italiana')).toEqual({
      ...expected,
      provision: { article: '117' },
    });
    expect(parseCitation('Costituzione 27 dicembre 1947')).toMatchObject({
      kind: 'citation',
      year: 1947,
      enacted_on: '1947-12-27',
      type: { code: 'COS' },
    });
  });

  it('accepts suffixed letters in structured addresses, prose selectors, citations, and URNs without eating connectors', () => {
    expect(parseProvisionAddress({ article: '10', comma: '1', letter: 'e-bis' })).toEqual({
      article: '10',
      comma: '1',
      letter: 'e-bis',
    });
    expect(parseProvisionAddress('art. 10, comma 1, lettera e-bis')).toEqual({
      article: '10',
      comma: '1',
      letter: 'e-bis',
    });
    expect(parseProvisionAddress('art. 10, comma 1, lett. l quater)')).toEqual({
      article: '10',
      comma: '1',
      letter: 'l-quater',
    });
    expect(parseCitation('art. 50, comma 1, lettera a-bis, D.Lgs. 36/2023')).toMatchObject({
      kind: 'citation',
      type: { code: 'PLL' },
      number: '36',
      year: 2023,
      provision: { article: '50', comma: '1', letter: 'a-bis' },
    });
    expect(parseCitation('art. 10, comma 1, lettera e-bis del TUIR')).toMatchObject({
      kind: 'citation',
      type: { code: 'PPR' },
      number: '917',
      enacted_on: '1986-12-22',
      provision: { article: '10', comma: '1', letter: 'e-bis' },
    });
    expect(parseCitation('art. 10, comma 1, lettera a della legge 241/1990')).toMatchObject({
      kind: 'citation',
      type: { code: 'PLE' },
      number: '241',
      year: 1990,
      provision: { article: '10', comma: '1', letter: 'a' },
    });
    expect(
      parseCitation(
        'urn:nir:stato:decreto.del.presidente.della.repubblica:1986-12-22;917~art10-com1-lete-bis',
      ),
    ).toMatchObject({
      kind: 'citation',
      urn: 'urn:nir:stato:decreto.del.presidente.della.repubblica:1986-12-22;917',
      provision: { article: '10', comma: '1', letter: 'e-bis' },
    });
    expect(
      parseCitation(
        'urn:nir:stato:decreto.del.presidente.della.repubblica:1986-12-22;917~art10-com1-lete-foo',
      ),
    ).toEqual({ kind: 'unsupported_identifier' });
  });

  it.each([
    ['C.d.S.', '1992-04-30', '285', undefined],
    ['cod. strada', '1992-04-30', '285', undefined],
    ['TUIR', '1986-12-22', '917', undefined],
    ['TUF', '1998-02-24', '58', undefined],
    ['TUB', '1993-09-01', '385', undefined],
    ['cod. cons.', '2005-09-06', '206', undefined],
    ['c.nav.', '1942-03-30', '327', 1],
    ['cod. nav.', '1942-03-30', '327', 1],
    ['c.p.a.', '2010-07-02', '104', 2],
  ])(
    'locates %s at the correct edition and article location',
    (alias, enactedOn, number, annex) => {
      const parsed = parseCitation(`art. 1 ${alias}`);
      expect(parsed).toMatchObject({
        kind: 'citation',
        enacted_on: enactedOn,
        number,
        provision: { article: '1' },
      });
      expect(parsed.kind === 'citation' && parsed.provision?.annex).toBe(annex);
    },
  );

  it.each([
    'legge.costituzionale:2001-10-18;3',
    'decreto.legislativo.luogotenenziale:1944-09-14;288',
  ])('parses the verified %s URN', (identifier) => {
    expect(parseCitation(`urn:nir:stato:${identifier}~art1@originale`)).toMatchObject({
      kind: 'citation',
      urn: `urn:nir:stato:${identifier}`,
      provision: { article: '1' },
      date_selection: { kind: 'original' },
    });
  });

  it.each([
    [
      'presidente.repubblica:decreto:1986-12-22;917~art10',
      'decreto.del.presidente.della.repubblica:1986-12-22;917',
      'PPR',
      { article: '10' },
    ],
    [
      'presidente.consiglio:decreto:2013-12-05;159~art2-com1',
      'decreto.del.presidente.del.consiglio.dei.ministri:2013-12-05;159',
      'PCM_DPC',
      { article: '2', comma: '1' },
    ],
    [
      'stato:codice.civile:1942-03-16;262~art2135',
      'regio.decreto:1942-03-16;262',
      'PRD',
      { article: '2135', annex: 2 },
    ],
    [
      'stato:codice.penale:1930-10-19;1398~art133ter',
      'regio.decreto:1930-10-19;1398',
      'PRD',
      { article: '133', suffix: 'ter', annex: 1 },
    ],
    [
      'stato:codice.procedura.civile:1940-10-28;1443~art281decies',
      'regio.decreto:1940-10-28;1443',
      'PRD',
      { article: '281', suffix: 'decies', annex: 1 },
    ],
    [
      'presidente.repubblica:codice.procedura.penale:1988-09-22;447~art60',
      'decreto.del.presidente.della.repubblica:1988-09-22;447',
      'PPR',
      { article: '60' },
    ],
  ])('reads the URN %s that Normattiva prints in its own links', (token, act, code, provision) => {
    const parsed = parseCitation(`https://www.normattiva.it/uri-res/N2Ls?urn:nir:${token}`);
    expect(parsed).toMatchObject({ kind: 'citation', urn: `urn:nir:stato:${act}`, type: { code } });
    expect(parsed.kind === 'citation' && parsed.provision).toEqual(provision);
  });

  it('locates a code named by its own URN without an article, as its abbreviation does', () => {
    expect(parseCitation('urn:nir:stato:codice.civile:1942-03-16;262')).toEqual(
      parseCitation('c.c.'),
    );
  });

  it.each([
    ['stato:codice.civile:1865-06-25;2358~art1', 'the repealed civil code'],
    ['stato:codice.civile:1942-03-16;263', 'another number'],
    ['stato:codice.civile:1942-03-16', 'a code without its act number'],
    ['stato:codice.antimafia:2011-09-06;159', 'a code outside the aliases'],
    ['presidente.consiglio:legge:2013-12-05;159', 'a law by the prime minister'],
    ['ministero.finanze:decreto:1998-01-02;28~art3', 'a ministry'],
    ['stato:decreto:2013-12-05;159', 'a decree without its issuer'],
    ['presidente.consiglio:decreto:2013-12-05', 'a DPCM without a number'],
  ])('rejects the URN %s (%s)', (token) => {
    expect(parseCitation(`urn:nir:${token}`)).toEqual({ kind: 'unsupported_identifier' });
  });

  it('normalizes exact act criteria and keeps printed article identity', () => {
    expect(
      parseCitation('art. 01-bis, comma 2, lett. b) della legge 7 agosto 1990, n. 0241'),
    ).toMatchObject({
      kind: 'citation',
      enacted_on: '1990-08-07',
      number: '241',
      type: { code: 'PLE' },
      provision: { article: '01', suffix: 'bis', comma: '2', letter: 'b' },
    });
    expect(parseCitation('art. 2043 c.c.')).toMatchObject({
      kind: 'citation',
      annex: 2,
      provision: { article: '2043', annex: 2 },
      urn: 'urn:nir:stato:regio.decreto:1942-03-16;262',
    });
    expect(parseCitation('241/1990')).toEqual({ kind: 'citation', number: '241', year: 1990 });
    expect(parseCitation('L.n. 241 del 1990')).toMatchObject({
      kind: 'citation',
      type: { code: 'PLE' },
      number: '241',
      year: 1990,
    });
    expect(parseCitation('L.n.241/1990')).toMatchObject({
      kind: 'citation',
      type: { code: 'PLE' },
      number: '241',
      year: 1990,
    });
  });

  it('preserves the annex, article and date in a percent-encoded resolver URL', () => {
    expect(
      parseCitation(
        'https://www.normattiva.it/uri-res/N2Ls?urn%3Anir%3Apresidente.repubblica%3Adecreto%3A1988-09-22%3B447%3A1~art01bis-com2-letb%21vig%3D2024-02-29',
      ),
    ).toMatchObject({
      kind: 'citation',
      urn: 'urn:nir:stato:decreto.del.presidente.della.repubblica:1988-09-22;447',
      provision: { article: '01', suffix: 'bis', annex: 1, comma: '2', letter: 'b' },
      date_selection: { kind: 'date', as_of: '2024-02-29' },
    });
  });

  it('round-trips GU coordinates through canonical original and dated ELI', () => {
    const coordinates = { codice_redazionale: '090G0294', data_gu: '1990-08-18' };
    expect(normattivaEli(coordinates, true)).toBe(
      'https://www.normattiva.it/eli/id/1990/08/18/090G0294/ORIGINAL',
    );
    expect(parseCitation('/eli/id/1990/08/18/090g0294/ORIGINAL')).toEqual({
      kind: 'coordinates',
      coordinates,
      date_selection: { kind: 'original' },
    });
    expect(parseCitation('/eli/id/1990/08/18/090G0294/CONSOLIDATED/20240229')).toEqual({
      kind: 'coordinates',
      coordinates,
      date_selection: { kind: 'date', as_of: '2024-02-29' },
    });
    expect(
      articleUrn(
        'urn:nir:stato:regio.decreto:1942-03-16;262',
        { article: '01', suffix: 'bis', annex: 2, comma: '2' },
        { kind: 'original' },
      ),
    ).toBe('urn:nir:stato:regio.decreto:1942-03-16;262:2~art01bis@originale');
  });

  it.each([
    'https://example.com/eli/id/1990/08/18/090G0294/ORIGINAL',
    'https://www.normattiva.it/eli/id/1990/08/18/090G0294/ORIGINAL#art1',
    '/eli/id/1990/08/18/090G0294/CONSOLIDATED/20230229',
    '/eli/id/1990/08/18/090G0294/ORIGINAL/20240229',
    'urn:nir:stato:legge:2023-02-29;1',
  ])('rejects unsupported official identifiers %s', (input) => {
    expect(parseCitation(input)).toEqual({ kind: 'unsupported_identifier' });
  });

  it('requires an exact comma before a letter', () => {
    expect(parseProvisionAddress('01, commi 1 bis..3')).toMatchObject({
      article: '01',
      comma: '1-bis..3',
    });
    expect(parseProvisionAddress('art. 1, commi 1..3, lettera a')).toBeUndefined();
    expect(parseProvisionAddress({ article: '1', annex: 0 })).toBeUndefined();
    expect(parseProvisionAddress('art. 1 extra')).toBeUndefined();
  });

  it('parses worst-case citation and selector inputs in linear time', () => {
    assertLinearTime(parseCitation, [
      [
        'repeated openers with no closer',
        (n) => `${'legge n. '.repeat(Math.floor(n / 9))}del 1990!`,
      ],
      ['long digit run', (n) => `L. ${'1'.repeat(n)} del 1990`],
      ['long letter run on letterToken', (n) => `art. 10, comma 1, lettera ${'a'.repeat(n)}1`],
      [
        'long issuer run on urnGrammar',
        (n) => `urn:nir:${'a.'.repeat(n / 2)}:decreto:2013-12-05;159`,
      ],
      [
        'long letter run on urnGrammar',
        (n) => `urn:nir:stato:legge:1990-08-07;241~art10-com1-let${'a'.repeat(n)}-bis!`,
      ],
      ['long line ending in newline', (n) => `L. n. 241 del 7 agosto 1990 ${'a'.repeat(n)}\n`],
      [
        'repeated crlf whitespace',
        (n) => `legge 7 agosto 1990${'  \r\n'.repeat(Math.floor(n / 4))}!`,
      ],
    ]);
  }, 0);
});

describe('act reference', () => {
  it('keeps all 30 published codes distinct and resolves abbreviations without guessing URNs', () => {
    expect(ACT_TYPES).toHaveLength(30);
    expect(new Set(ACT_TYPES.map(({ code }) => code)).size).toBe(30);
    expect(findActType(' d.l. ')).toMatchObject({ code: 'PDL', urn_token: 'decreto.legge' });
    expect(findActType('l. cost.')).toEqual({
      code: 'PLC',
      label: 'LEGGE COSTITUZIONALE',
      urn_token: 'legge.costituzionale',
    });
    expect(findActType('DECRETO LEGISLATIVO')).toMatchObject({ code: 'PLL' });
    expect(findActType('PCM_DPC')).toEqual({
      code: 'PCM_DPC',
      label: 'DECRETO DEL PRESIDENTE DEL CONSIGLIO DEI MINISTRI',
      urn_token: 'decreto.del.presidente.del.consiglio.dei.ministri',
    });
    expect(findActType('D.M.')).toEqual({ code: 'PDM', label: 'DECRETO MINISTERIALE' });
    expect(findActType('Legge regionale')).toBeUndefined();
  });

  it('extracts explicit EU instruments in source order and preserves unverified numbering', () => {
    expect(
      extractEuReferences(
        'Attuazione della direttiva 2011/24/UE, del regolamento (UE) 2016/679, del regolamento (CE) n. 1907/2006 e della direttiva 12/34/UE; regolamento 1/2023.',
      ),
    ).toEqual([
      { kind: 'directive', label: 'direttiva 2011/24/UE', number: '2011/24', celex: '32011L0024' },
      {
        kind: 'regulation',
        label: 'regolamento (UE) 2016/679',
        number: '2016/679',
        celex: '32016R0679',
      },
      {
        kind: 'regulation',
        label: 'regolamento (CE) n. 1907/2006',
        number: '1907/2006',
        celex: '32006R1907',
      },
      { kind: 'directive', label: 'direttiva 12/34/UE', number: '12/34' },
    ]);
  });

  it('reads the two-digit year of a legacy EEC or EC regulation as twentieth-century', () => {
    expect(
      extractEuReferences(
        'Applicazione del regolamento (CEE) n. 1408/71, del regolamento (CE) n. 1103/97 e del regolamento (UE) n. 1/12.',
      ),
    ).toEqual([
      {
        kind: 'regulation',
        label: 'regolamento (CEE) n. 1408/71',
        number: '1408/71',
        celex: '31971R1408',
      },
      {
        kind: 'regulation',
        label: 'regolamento (CE) n. 1103/97',
        number: '1103/97',
        celex: '31997R1103',
      },
      { kind: 'regulation', label: 'regolamento (UE) n. 1/12', number: '1/12' },
    ]);
  });

  it.each([
    ['direttiva n. 85/611/CEE', '31985L0611'],
    ['direttiva 85/611/CEE', '31985L0611'],
    ['direttiva n. 12/34/CEE', undefined],
    ['direttiva n. 96/29/Euratom', '31996L0029'],
    ['regolamento (Euratom) n. 3954/87', '31987R3954'],
    ['regolamento (CE, Euratom) n. 2988/95', '31995R2988'],
    ['regolamento (CEEA) n. 3954/87', '31987R3954'],
    ['regolamento (UE, Euratom) 2020/2093', '32020R2093'],
    ['regolamento (UE, Euratom) n. 1311/2013', '32013R1311'],
    ['direttiva 96/29/Euratom', '31996L0029'],
    ['direttiva 12/34/Euratom', undefined],
    ['regolamento (UE) n. 2016/679', '32016R0679'],
    ['regolamento (UE) n. 2016/2017', undefined],
  ])('extracts %s with CELEX %s', (title, celex) => {
    const references = extractEuReferences(title);
    expect(references).toHaveLength(1);
    expect(references[0]?.celex).toBe(celex);
  });

  it('assigns CELEX to every marked directive in a plural list', () => {
    expect(
      extractEuReferences('direttive n. 88/180/CEE e n. 88/181/CEE').map(({ celex }) => celex),
    ).toEqual(['31988L0180', '31988L0181']);
  });

  it('walks a plural list through its subject clauses and stops at national citations', () => {
    expect(
      extractEuReferences(
        'Attuazione delle direttive 89/618/Euratom, 90/641/Euratom, 96/29/Euratom, 2006/117/Euratom in materia di radiazioni ionizzanti, 2009/71/Euratom in materia di sicurezza nucleare degli impianti nucleari e 2011/70/Euratom in materia di gestione sicura, e della legge n. 241/1990.',
      ).map(({ celex }) => celex),
    ).toEqual(['31989L0618', '31990L0641', '31996L0029', '32006L0117', '32009L0071', '32011L0070']);
  });

  it('deduplicates normalized instruments without merging different kinds or ambiguous forms', () => {
    expect(
      extractEuReferences(
        'Regolamenti delegati (UE) 2022/1644, e 2022/1645, regolamento di esecuzione (UE) 2022/1646, direttiva delegata (UE) 2022/1644, regolamento (UE) n. 1644/2022 e decisione quadro 2003/568/GAI; regolamento (UE) n. 2016/2017, regolamento (CE) n. 2016/2017.',
      ).map(({ kind, number, celex }) => [kind, number, celex]),
    ).toEqual([
      ['regulation', '2022/1644', '32022R1644'],
      ['regulation', '2022/1645', '32022R1645'],
      ['regulation', '2022/1646', '32022R1646'],
      ['directive', '2022/1644', '32022L1644'],
      ['framework_decision', '2003/568', '32003F0568'],
      ['regulation', '2016/2017', undefined],
      ['regulation', '2016/2017', '32017R2016'],
    ]);
  });

  it('leaves unrelated domestic numbers and unqualified EU-like strings out of the result', () => {
    expect(
      extractEuReferences('Modifiche alle leggi 241/1990, 1907/2006 e al regolamento 4/2024.'),
    ).toEqual([]);
  });
});

describe('version dates', () => {
  it('defaults to the Rome day even before midnight UTC', () => {
    const today = romeToday(new Date('2024-07-12T22:30:00.000Z'));
    expect(today).toBe('2024-07-13');
    expect(resolveDateSelection({}, undefined, today)).toEqual({
      kind: 'date',
      as_of: '2024-07-13',
    });
  });

  it('accepts matching explicit and embedded dates and rejects conflicts', () => {
    const embedded = dateSelectionSchema.parse({ kind: 'date', as_of: '2024-02-29' });
    expect(resolveDateSelection({ as_of: '2024-02-29' }, embedded)).toEqual({
      kind: 'date',
      as_of: '2024-02-29',
    });
    expect(resolveDateSelection({}, { kind: 'original' })).toEqual({ kind: 'original' });
    expect(() => resolveDateSelection({ original: true }, embedded)).toThrow(
      expect.objectContaining({ data: { reason: 'invalid_selection' } }),
    );
    expect(() => resolveDateSelection({ as_of: '2024-02-29', original: true })).toThrow(
      expect.objectContaining({ data: { reason: 'invalid_selection' } }),
    );
    expect(dateSelectionSchema.safeParse({ kind: 'date', as_of: '2023-02-29' }).success).toBe(
      false,
    );
  });
});
