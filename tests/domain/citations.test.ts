/**
 * @fileoverview Citation normalization, verified vocabulary, and legal dates.
 * @module tests/domain/citations.test
 */
import { describe, expect, it } from 'vitest';
import { extractEuReferences } from '@/domain/celex.js';
import { parseCitation, parseProvisionAddress } from '@/domain/citations.js';
import { dateSelectionSchema, resolveDateSelection, romeToday } from '@/domain/contracts.js';
import { ACT_TYPES, articleUrn, findActType, normattivaEli } from '@/domain/reference.js';

describe('Italian citations', () => {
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

  it('recognizes both centuries of a short year without changing four-digit citations', () => {
    expect(parseCitation('L. 241/90')).toMatchObject({
      kind: 'citation',
      year: 1990,
      alternate_year: 2090,
      number: '241',
    });
    expect(parseCitation('L. 241/9')).toEqual({ kind: 'unrecognized_citation' });
  });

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
    });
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
