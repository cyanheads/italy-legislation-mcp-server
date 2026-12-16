/**
 * @fileoverview Citation normalization, verified vocabulary, and legal dates.
 * @module tests/domain/citations.test
 */
import { describe, expect, it, vi } from 'vitest';
import { extractEuReferences } from '@/domain/celex.js';
import {
  parseCitation,
  parseProvisionAddress,
  parseProvisionSelector,
} from '@/domain/citations.js';
import {
  citationMissReasonSchema,
  dateSelectionSchema,
  LEGAL_SUFFIX_ORDINAL,
  legalSuffixPattern,
  legalSuffixSchema,
  parseArticleNumber,
  parseArticleSuffix,
  provisionAddressSchema,
  resolveDateSelection,
  romeToday,
} from '@/domain/contracts.js';
import {
  ACT_TYPES,
  articleUrn,
  findActType,
  normattivaEli,
  printedAnnexOffset,
  resolvePrintedAnnex,
} from '@/domain/reference.js';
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
    expect(parseProvisionAddress('1, commi 1-bis-3')).toMatchObject({
      article: '1',
      comma: '1-bis-3',
    });
    expect(parseProvisionAddress('art. 1, commi 1..3, lettera a')).toBeUndefined();
    expect(parseProvisionAddress({ article: '1', annex: 0 })).toBeUndefined();
    expect(parseProvisionAddress('art. 1 extra')).toBeUndefined();
  });

  it('tracks printedAnnex only when annex came from allegato/all. text (#61)', () => {
    expect(parseCitation('art. 13, allegato 2, D.Lgs. 2 luglio 2010, n. 104')).toMatchObject({
      kind: 'citation',
      annex: 2,
      printedAnnex: true,
      provision: { article: '13', annex: 2 },
    });
    expect(parseCitation('art. 13, allegato 2 c.p.a.')).toMatchObject({
      kind: 'citation',
      annex: 2,
      printedAnnex: true,
      provision: { article: '13', annex: 2 },
    });
    expect(parseCitation('allegato 2, D.Lgs. 104/2010')).toMatchObject({
      kind: 'citation',
      annex: 2,
      printedAnnex: true,
    });
    expect(parseCitation('art. 13, all. n. 2, D.Lgs. 104/2010')).toMatchObject({
      kind: 'citation',
      annex: 2,
      printedAnnex: true,
      provision: { article: '13', annex: 2 },
    });
    const bareCpa = parseCitation('art. 13 c.p.a.');
    expect(bareCpa).toMatchObject({
      kind: 'citation',
      annex: 2,
      provision: { article: '13', annex: 2 },
    });
    expect(bareCpa).not.toHaveProperty('printedAnnex');
    const urnAnnex = parseCitation('urn:nir:stato:decreto.legislativo:2010-07-02;104:2~art13');
    expect(urnAnnex).toMatchObject({
      kind: 'citation',
      annex: 2,
      provision: { article: '13', annex: 2 },
    });
    expect(urnAnnex).not.toHaveProperty('printedAnnex');
    expect(parseCitation('art. 13, allegato 0, D.Lgs. 104/2010')).toEqual({
      kind: 'unrecognized_citation',
    });
    expect(parseCitation('allegato 0, D.Lgs. 104/2010')).toEqual({
      kind: 'unrecognized_citation',
    });
  });

  it('parses decimal articles and extended or variant Latin suffixes (#65)', () => {
    expect(parseCitation('art. 5.2 L. 241/1990')).toMatchObject({
      kind: 'citation',
      number: '241',
      year: 1990,
      provision: { article: '5.2' },
    });
    expect(parseCitation('art. 416-bis.1 c.p.')).toMatchObject({
      kind: 'citation',
      provision: { article: '416', suffix: 'bis.1', annex: 1 },
    });
    expect(parseCitation('art. 416 bis.1 c.p.')).toMatchObject({
      kind: 'citation',
      provision: { article: '416', suffix: 'bis.1', annex: 1 },
    });
    expect(parseCitation('art. 518.1 c.p.')).toMatchObject({
      kind: 'citation',
      provision: { article: '518.1', annex: 1 },
    });
    expect(parseCitation('art. 518-undevicies c.p.')).toMatchObject({
      kind: 'citation',
      provision: { article: '518', suffix: 'undevicies', annex: 1 },
    });
    expect(parseCitation('art. 609-nonies c.p.')).toMatchObject({
      kind: 'citation',
      provision: { article: '609', suffix: 'nonies', annex: 1 },
    });
    expect(parseCitation('art. 2-sex-decies D.Lgs. 196/2003')).toMatchObject({
      kind: 'citation',
      provision: { article: '2', suffix: 'sexdecies' },
    });
    for (const form of ['98-vicies semel', '98-vicies-semel', '98-viciessemel']) {
      expect(parseCitation(`art. ${form} D.Lgs. 259/2003`)).toMatchObject({
        kind: 'citation',
        provision: { article: '98', suffix: 'viciessemel' },
      });
    }
    expect(
      parseCitation('urn:nir:stato:regio.decreto:1930-10-19;1398:1~art416bis.1'),
    ).toMatchObject({
      kind: 'citation',
      provision: { article: '416', suffix: 'bis.1', annex: 1 },
    });
    expect(parseCitation('urn:nir:stato:regio.decreto:1930-10-19;1398:1~art518.1')).toMatchObject({
      kind: 'citation',
      provision: { article: '518.1', annex: 1 },
    });
    expect(
      parseCitation('urn:nir:stato:regio.decreto:1930-10-19;1398:1~art518undevicies'),
    ).toMatchObject({
      kind: 'citation',
      provision: { article: '518', suffix: 'undevicies', annex: 1 },
    });
    expect(parseProvisionAddress('art. 416-bis.1')).toEqual({ article: '416', suffix: 'bis.1' });
    expect(parseProvisionAddress('518.1')).toEqual({ article: '518.1' });
    expect(parseProvisionAddress({ article: '416', suffix: 'bis.1' })).toEqual({
      article: '416',
      suffix: 'bis.1',
    });
    expect(parseProvisionAddress({ article: '98', suffix: 'Vicies Semel' })).toEqual({
      article: '98',
      suffix: 'viciessemel',
    });
    expect(
      parseProvisionAddress({ article: '1', comma: '2-nonies', letter: 'eee-nonies' }),
    ).toEqual({
      article: '1',
      comma: '2-nonies',
      letter: 'eee-nonies',
    });
    expect(
      parseProvisionAddress({ article: '1', comma: '2-sex-decies', letter: 'a-vicies-semel' }),
    ).toEqual({
      article: '1',
      comma: '2-sex-decies',
      letter: 'a-vicies-semel',
    });
    expect(parseProvisionAddress('art. 1, comma 1-vicies semel, lett. h-duodevicies')).toEqual({
      article: '1',
      comma: '1-vicies-semel',
      letter: 'h-duodevicies',
    });
    expect(parseCitation('art. 10-quater decies L. 241/1990')).toMatchObject({
      kind: 'citation',
      provision: { article: '10', suffix: 'quaterdecies' },
    });
    expect(parseCitation('art. 10-octies decies L. 241/1990')).toMatchObject({
      kind: 'citation',
      provision: { article: '10', suffix: 'octiesdecies' },
    });
    expect(
      parseCitation('urn:nir:stato:legge:1990-08-07;241~art10-com1-vicies-semel-leta-sex-decies'),
    ).toMatchObject({
      kind: 'citation',
      provision: { article: '10', comma: '1-vicies-semel', letter: 'a-sex-decies' },
    });
    // URNs reject spaces inside compound suffixes on ~art and -com just as on -let.
    expect(
      parseCitation('urn:nir:stato:decreto.legislativo:2003-08-01;259~art98vicies semel'),
    ).toEqual({ kind: 'unsupported_identifier' });
    expect(
      parseCitation('urn:nir:stato:legge:1990-08-07;241~art10-com1-vicies semel-leta'),
    ).toEqual({ kind: 'unsupported_identifier' });
    expect(
      articleUrn('urn:nir:stato:regio.decreto:1930-10-19;1398', {
        article: '518',
        suffix: 'undevicies',
        annex: 1,
      }),
    ).toBe('urn:nir:stato:regio.decreto:1930-10-19;1398:1~art518undevicies');
    expect(
      articleUrn('urn:nir:stato:regio.decreto:1930-10-19;1398', {
        article: '416',
        suffix: 'bis.1',
        annex: 1,
      }),
    ).toBe('urn:nir:stato:regio.decreto:1930-10-19;1398:1~art416bis.1');
    for (const bad of [
      'art. 5.0 L. 241/1990',
      'art. 5.01 L. 241/1990',
      'art. 416-bis.0 c.p.',
      'art. 416-bis.1.2 c.p.',
      'art. 416.1-bis c.p.',
      'art. 314/2 c.c.',
    ]) {
      expect(parseCitation(bad), bad).toEqual({ kind: 'unrecognized_citation' });
    }
    for (const badUrn of [
      'urn:nir:stato:legge:1990-08-07;241~art5.0',
      'urn:nir:stato:legge:1990-08-07;241~art5.01',
      'urn:nir:stato:legge:1990-08-07;241~art416bis.0',
      'urn:nir:stato:legge:1990-08-07;241~art416bis.1.2',
      'urn:nir:stato:legge:1990-08-07;241~art416.1bis',
    ]) {
      expect(parseCitation(badUrn), badUrn).toEqual({ kind: 'unsupported_identifier' });
    }
    expect(parseProvisionAddress({ article: '416.1', suffix: 'bis' })).toBeUndefined();
    expect(parseProvisionAddress({ article: '416', suffix: '-bis' })).toBeUndefined();
    expect(parseProvisionAddress({ article: '416', suffix: 'bis-' })).toBeUndefined();
    expect(parseProvisionAddress({ article: '416', suffix: 'bis .1' })).toBeUndefined();
    expect(parseProvisionAddress('314/2')).toBeUndefined();
    expect(parseProvisionAddress('art. 5.0')).toBeUndefined();
    expect(parseProvisionAddress('art. 416-bis.1.2')).toBeUndefined();
    expect(provisionAddressSchema.safeParse({ article: '1', extra: true }).success).toBe(false);
    expect(parseCitation('urn:nir:stato:legge:1990-08-07;241~art10-com1-leta sex-decies')).toEqual({
      kind: 'unsupported_identifier',
    });
  });

  it('exposes canonical suffix ordinals, parsers, and printed-annex helpers', () => {
    expect(legalSuffixSchema.options).toHaveLength(34);
    expect(LEGAL_SUFFIX_ORDINAL.size).toBe(34);
    for (const option of legalSuffixSchema.options) {
      expect(option).toMatch(/^[a-z]+$/);
      const ordinal = LEGAL_SUFFIX_ORDINAL.get(option);
      expect(ordinal).toBeGreaterThanOrEqual(2);
      expect(ordinal).toBeLessThanOrEqual(30);
    }
    expect(LEGAL_SUFFIX_ORDINAL.get('nonies')).toBe(LEGAL_SUFFIX_ORDINAL.get('novies'));
    expect(LEGAL_SUFFIX_ORDINAL.get('quindecies')).toBe(
      LEGAL_SUFFIX_ORDINAL.get('quinquiesdecies'),
    );
    expect(LEGAL_SUFFIX_ORDINAL.get('sexdecies')).toBe(LEGAL_SUFFIX_ORDINAL.get('sexiesdecies'));
    expect(LEGAL_SUFFIX_ORDINAL.get('duodevicies')).toBe(LEGAL_SUFFIX_ORDINAL.get('octiesdecies'));
    expect(LEGAL_SUFFIX_ORDINAL.get('undevicies')).toBe(LEGAL_SUFFIX_ORDINAL.get('noviesdecies'));
    expect(LEGAL_SUFFIX_ORDINAL.get('viciessemel')).toBe(21);
    expect(LEGAL_SUFFIX_ORDINAL.get('tricies')).toBe(30);
    expect(LEGAL_SUFFIX_ORDINAL.get('constructor')).toBeUndefined();
    expect(LEGAL_SUFFIX_ORDINAL.get('__proto__')).toBeUndefined();

    const pat = legalSuffixPattern();
    expect(pat.indexOf('vicies[- ]?semel')).toBeLessThan(pat.indexOf('|vicies|'));
    expect(new RegExp(`^(?:${legalSuffixPattern('')})$`).test('viciessemel')).toBe(true);
    expect(new RegExp(`^(?:${legalSuffixPattern('')})$`).test('vicies-semel')).toBe(false);

    expect(parseArticleNumber('05')).toEqual({ base: '05' });
    expect(parseArticleNumber('05.1')).toEqual({ base: '05', decimal: 1 });
    expect(parseArticleNumber('473.72')).toEqual({ base: '473', decimal: 72 });
    expect(parseArticleNumber('5.999999999999999999999')?.decimal).toBeGreaterThan(214_748_363);
    for (const bad of ['', '5.0', '5.01', '5.1.2', '5.', '.1', '1e5', '5 ', ' 5']) {
      expect(parseArticleNumber(bad), bad).toBeUndefined();
    }

    expect(parseArticleSuffix('  Vicies-Semel.12  ')).toEqual({
      base: 'viciessemel',
      ordinal: 21,
      suffix: 'viciessemel.12',
      decimal: 12,
    });
    expect(parseArticleSuffix('undevicies')).toEqual({
      base: 'undevicies',
      ordinal: 19,
      suffix: 'undevicies',
    });
    expect(parseArticleSuffix('nonies')).toEqual({
      base: 'nonies',
      ordinal: 9,
      suffix: 'nonies',
    });
    expect(parseArticleSuffix('bis.999999999999999999999')).toMatchObject({
      base: 'bis',
      ordinal: 2,
      suffix: 'bis.999999999999999999999',
    });
    expect(parseArticleSuffix('bis.999999999999999999999')?.decimal).toBeGreaterThan(214_748_363);
    for (const bad of [
      '',
      'foo',
      '-bis',
      'bis-',
      'bis .1',
      'bis. 1',
      'bis.0',
      'bis.01',
      'bis.1.2',
      'bis.1e5',
      'bis.',
      '.1',
      'bis-1',
      'b i s',
      'b---i---s',
      'vicies  semel',
      'vicies--semel',
      'constructor',
      '__proto__',
    ]) {
      expect(parseArticleSuffix(bad), bad).toBeUndefined();
    }

    expect(citationMissReasonSchema.options).toEqual([
      'unrecognized_citation',
      'unknown_act',
      'cited_type_mismatch',
      'unsupported_identifier',
    ]);

    const dlgs104 = { type_code: 'PLL', number: '104', enacted_on: '2010-07-02' };
    const cc = { type_code: 'PRD', number: '262', enacted_on: '1942-03-16' };
    const dlgs36 = { type_code: 'PLL', number: '36', enacted_on: '2023-03-31' };
    expect(printedAnnexOffset(dlgs104)).toBe(1);
    expect(printedAnnexOffset(cc)).toBeUndefined();
    expect(printedAnnexOffset(dlgs36)).toBeUndefined();
    expect(printedAnnexOffset({})).toBeUndefined();
    expect(resolvePrintedAnnex(dlgs104, 2, true)).toEqual({ annex: 3, shifted: true });
    expect(resolvePrintedAnnex(dlgs104, 2, false)).toEqual({ annex: 2, shifted: false });
    expect(resolvePrintedAnnex(dlgs104, undefined, true)).toEqual({ shifted: false });
    expect(resolvePrintedAnnex(dlgs104, undefined, false)).toEqual({ shifted: false });
    expect(resolvePrintedAnnex(cc, 2, true)).toEqual({ annex: 2, shifted: false });
    expect(resolvePrintedAnnex(dlgs104, Number.MAX_SAFE_INTEGER, true)).toEqual({
      annex: Number.MAX_SAFE_INTEGER,
      shifted: false,
    });

    expect(parseProvisionSelector('art. 13, allegato 2')).toEqual({
      address: { article: '13', annex: 2 },
      printedAnnex: true,
    });
    expect(parseProvisionSelector('13, all. 2')).toEqual({
      address: { article: '13', annex: 2 },
      printedAnnex: true,
    });
    expect(parseProvisionSelector('art. 13')).toEqual({
      address: { article: '13' },
      printedAnnex: false,
    });
    expect(parseProvisionSelector('416-bis.1')).toEqual({
      address: { article: '416', suffix: 'bis.1' },
      printedAnnex: false,
    });
    expect(parseProvisionSelector('art. 13, allegato 0')).toBeUndefined();
    expect(parseProvisionSelector('art. 13, allegato 2 extra')).toBeUndefined();
  });

  it('accepts Gazzetta Ufficiale links, Normattiva detail links, and empty !vig= (#72)', () => {
    for (const scheme of ['http', 'https']) {
      for (const prefix of ['', 'www.']) {
        const n2ls = parseCitation(
          `${scheme}://${prefix}normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:1990-08-07;241!vig=`,
        );
        expect(n2ls).toMatchObject({
          kind: 'citation',
          urn: 'urn:nir:stato:legge:1990-08-07;241',
        });
        expect(n2ls).not.toHaveProperty('date_selection');

        expect(
          parseCitation(
            `${scheme}://${prefix}normattiva.it/atto/caricaDettaglioAtto?atto.dataPubblicazioneGazzetta=1990-08-18&atto.codiceRedazionale=090g0294`,
          ),
        ).toEqual({
          kind: 'coordinates',
          coordinates: { data_gu: '1990-08-18', codice_redazionale: '090G0294' },
        });

        expect(
          parseCitation(`${scheme}://${prefix}gazzettaufficiale.it/eli/id/2022/12/29/22g00211/sg`),
        ).toEqual({
          kind: 'coordinates',
          coordinates: { data_gu: '2022-12-29', codice_redazionale: '22G00211' },
        });

        expect(
          parseCitation(
            `${scheme}://${prefix}gazzettaufficiale.it/atto/serie_generale/caricaDettaglioAtto/originario?atto.dataPubblicazioneGazzetta=2023-03-31&atto.codiceRedazionale=23G00044&elenco30giorni=false&tipoDettaglio=originario&dataVigenza=not-a-date`,
          ),
        ).toEqual({
          kind: 'coordinates',
          coordinates: { data_gu: '2023-03-31', codice_redazionale: '23G00044' },
        });
      }
    }

    const base =
      'https://www.normattiva.it/atto/caricaDettaglioAtto?atto.dataPubblicazioneGazzetta=1990-08-18&atto.codiceRedazionale=090G0294';
    const coords = { data_gu: '1990-08-18', codice_redazionale: '090G0294' };
    expect(parseCitation(`${base}&tipoDettaglio=ORIGINARIO`)).toEqual({
      kind: 'coordinates',
      coordinates: coords,
      date_selection: { kind: 'original' },
    });
    expect(parseCitation(`${base}&dataVigenza=16/12/2026`)).toEqual({
      kind: 'coordinates',
      coordinates: coords,
      date_selection: { kind: 'date', as_of: '2026-12-16' },
    });
    expect(parseCitation(`${base}&dataVigenza=29%2F02%2F2024`)).toEqual({
      kind: 'coordinates',
      coordinates: coords,
      date_selection: { kind: 'date', as_of: '2024-02-29' },
    });
    expect(parseCitation(`${base}&tipoDettaglio=originario&dataVigenza=16/12/2026`)).toEqual({
      kind: 'coordinates',
      coordinates: coords,
      date_selection: { kind: 'original' },
    });
    expect(parseCitation(`${base}&tipoDettaglio=vigente&dataVigenza=`)).toEqual({
      kind: 'coordinates',
      coordinates: coords,
    });
    expect(parseCitation(`${base}&tipoDettaglio=multivigenza&qId=&classica=true`)).toEqual({
      kind: 'coordinates',
      coordinates: coords,
    });
    expect(
      parseCitation('https://www.gazzettaufficiale.it/eli/id/2022/12/29/22G00211/SG/'),
    ).toEqual({
      kind: 'coordinates',
      coordinates: { data_gu: '2022-12-29', codice_redazionale: '22G00211' },
    });

    for (const emptyVig of [
      'urn:nir:stato:legge:1990-08-07;241!vig=',
      'urn:nir:stato:legge:1990-08-07;241!VIG=',
      'urn:nir:stato:legge:1990-08-07;241~art3!vig=',
      'urn:nir:stato:legge:1990-08-07;241~art3-com1-leta!vig=',
      'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:1990-08-07;241%21vig%3D',
    ]) {
      const parsed = parseCitation(emptyVig);
      expect(parsed.kind, emptyVig).toBe('citation');
      expect(parsed, emptyVig).not.toHaveProperty('date_selection');
    }

    for (const rejected of [
      `${base}&dataVigenza=31/02/2026`,
      `${base}&dataVigenza=29/02/2023`,
      `${base}&dataVigenza=2026-12-16`,
      `${base}&dataVigenza=01/01/0000`,
      `${base}&dataVigenza=1/2/2026`,
      `${base}&dataVigenza=%20`,
      `${base}&tipoDettaglio=originario&dataVigenza=31/02/2026`,
      `${base}&tipoDettaglio=originario&tipoDettaglio=vigente`,
      `${base}&dataVigenza=&dataVigenza=`,
      `${base}&atto.codiceRedazionale=090G0294`,
      `${base}&atto.dataPubblicazioneGazzetta=1990-08-18`,
      'https://www.normattiva.it/atto/caricaDettaglioAtto?atto.dataPubblicazioneGazzetta=1990-08-18',
      'https://www.normattiva.it/atto/caricaDettaglioAtto?atto.codiceRedazionale=090G0294',
      'https://www.normattiva.it/eli/id/2022/12/29/22G00211/sg',
      '/eli/id/2022/12/29/22G00211/sg',
      'https://www.normattiva.it/eli/id/1990/08/18/090G0294/ORIGINAL?atto.dataPubblicazioneGazzetta=1990-08-18&atto.codiceRedazionale=090G0294',
      'https://www.normattiva.it/uri-res/N2Ls?atto.dataPubblicazioneGazzetta=1990-08-18&atto.codiceRedazionale=090G0294',
      'https://www.normattiva.it/%ZZ/caricaDettaglioAtto?atto.dataPubblicazioneGazzetta=1990-08-18&atto.codiceRedazionale=090G0294',
      'https://www.gazzettaufficiale.it/eli/id/2022/12/29/22G00211/s1',
      'https://www.gazzettaufficiale.it/eli/id/2022/12/29/22G00211/s5',
      'https://www.gazzettaufficiale.it/eli/id/2022/12/29/22G00211/ORIGINAL',
      'https://www.gazzettaufficiale.it/eli/id/2022/12/29/22G00211/CONSOLIDATED',
      'https://www.gazzettaufficiale.it/eli/gu/1930/10/26/251/sg/pdf',
      'https://www.gazzettaufficiale.it/eli/id/2023/02/29/23G00001/sg',
      'https://www.gazzettaufficiale.it/eli/id/2022/12/29/22G00211/sg?foo=1',
      'https://www.gazzettaufficiale.it:8443/eli/id/2022/12/29/22G00211/sg',
      'https://user:pass@www.gazzettaufficiale.it/eli/id/2022/12/29/22G00211/sg',
      'https://www.gazzettaufficiale.it/eli/id/2022/12/29/22G00211/sg#top',
      'https://www.gazzettaufficiale.it/atto/serie_generale/caricaDettaglioAtto/originario?atto.dataPubblicazioneGazzetta=2023-03-31&atto.codiceRedazionale=23G00044&atto.codiceRedazionale=23G00045',
      'urn:nir:stato:legge:1990-08-07;241!vig=2026',
      'urn:nir:stato:legge:1990-08-07;241!vig=abc',
      'urn:nir:stato:legge:1990-08-07;241!vig=%20',
      'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:1990-08-07;241!vig=%20',
      'urn:nir:stato:legge:1990-08-07;241!vig=2023-02-29',
      'urn:nir:stato:legge:1990-08-07;241@originale!vig=',
    ]) {
      expect(parseCitation(rejected), rejected).toEqual({ kind: 'unsupported_identifier' });
    }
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
    const expectUnrecognized = (input: string) => {
      expect(parseCitation(input).kind).toBe('unrecognized_citation');
    };
    assertLinearTime(expectUnrecognized, [
      ['long decimal article with .0 tail', (n) => `art. ${'1'.repeat(n)}.0`],
      ['long decimal fraction with .0 tail', (n) => `art. 1.${'1'.repeat(n)}.0`],
      ['long decimal line ending in newline y', (n) => `art. 1.${'1'.repeat(n)}.0\ny`],
      ['compound suffix with long tail', (n) => `art. 1-vicies ${'a'.repeat(n)}`],
      ['repeated sex- prefix', (n) => `art. 1-${'sex-'.repeat(Math.floor(n / 4))}x`],
      ['repeated vicies- prefix', (n) => `art. 1-${'vicies-'.repeat(Math.floor(n / 7))}x`],
      [
        'compound suffix with repeated crlf',
        (n) => `art. 1-vicies${'  \r\n'.repeat(Math.floor(n / 4))}!`,
      ],
    ]);
    const expectUnsupported = (input: string) => {
      expect(parseCitation(input).kind).toBe('unsupported_identifier');
    };
    assertLinearTime(expectUnsupported, [
      [
        'normattiva query url with many params',
        (n) =>
          `https://www.normattiva.it/atto/caricaDettaglioAtto?${'x=1&'.repeat(Math.floor(n / 4))}`,
      ],
      [
        'gazzetta eli with long code and rejected series',
        (n) => `https://www.gazzettaufficiale.it/eli/id/2022/12/29/${'A'.repeat(n)}/s1`,
      ],
      [
        'n2ls url with long tail before empty !vig=',
        (n) =>
          `https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:1990-08-07;241${'a'.repeat(n)}!vig=`,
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
