/**
 * @fileoverview The official provision link get_provision returns, per act and annex.
 * @module tests/services/normattiva/provision-detail.test
 */
import { describe, expect, it } from 'vitest';
import type { DateSelection, VerifiedActIdentity } from '@/domain/contracts.js';
import { provisionUrl } from '@/services/normattiva/provision-detail.js';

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
      { article: '31', annex: 1 },
      today,
      'urn:nir:stato:decreto.legislativo:2010-07-02;104!vig=2026-12-11',
    ],
    [
      'c.p.a. art. 31 original',
      cpa,
      { article: '31', annex: 1 },
      original,
      'urn:nir:stato:decreto.legislativo:2010-07-02;104@originale',
    ],
    [
      'c.p.a. art. 119-bis',
      cpa,
      { article: '119', suffix: 'bis' as const, annex: 1 },
      today,
      'urn:nir:stato:decreto.legislativo:2010-07-02;104!vig=2026-12-11',
    ],
  ])(
    'links the act for %s, an annex the resolver cannot open',
    (_case, target, address, date, urn) => {
      expect(provisionUrl(target, address, date)).toBe(n2ls(urn));
    },
  );

  it.each([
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
      'D.Lgs. 104/2010 annex 2 (no code alias)',
      cpa,
      { article: '1', annex: 2 },
      today,
      'urn:nir:stato:decreto.legislativo:2010-07-02;104:2~art1!vig=2026-12-11',
    ],
    [
      'an annex of an act outside the code aliases',
      law,
      { article: '95', annex: 2 },
      original,
      'urn:nir:stato:legge:2000-01-01;1:2~art95@originale',
    ],
  ])('keeps the article link for %s', (_case, target, address, date, urn) => {
    expect(provisionUrl(target, address, date)).toBe(n2ls(urn));
  });

  it('returns no link without a URN', () => {
    expect(
      provisionUrl(act('DCT', '2026-10-14', '223', undefined), { article: '1' }, today),
    ).toBeUndefined();
  });
});
