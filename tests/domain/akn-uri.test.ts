/**
 * @fileoverview AKN act URI tokens and their Normattiva resolver links.
 * @module tests/domain/akn-uri.test
 */
import { describe, expect, it } from 'vitest';
import { aknActUrn, aknReferenceUrl, parseAknActUri } from '@/domain/akn-uri.js';
import { markupElement } from '@/domain/legal-markup.js';
import { assertLinearTime } from '../helpers/linear-time.js';

const n2ls = (urn: string) => `https://www.normattiva.it/uri-res/N2Ls?${urn}`;

describe('parseAknActUri', () => {
  it('splits the published type, issuer, date, number and fragment tokens', () => {
    expect(parseAknActUri('/akn/it/act/regolamento//2022/2065/!main#art_6-par3')).toEqual({
      type: 'regolamento',
      issuer: '',
      date: '2022',
      number: '2065',
      fragment: 'art_6-par3',
    });
    expect(parseAknActUri('/akn/it/act/LEGGE COSTITUZIONALE/stato/2022-02-11/1')).toEqual({
      type: 'LEGGE COSTITUZIONALE',
      issuer: 'stato',
      date: '2022-02-11',
      number: '1',
    });
    expect(parseAknActUri('/akn/it/act/legge/stato/1990-08-07/241#art_2')).toMatchObject({
      number: '241',
      fragment: 'art_2',
    });
  });

  it.each([
    '/akn/it/act/legge/stato/1990-08-07',
    '/akn/eu/act/regolamento/eu/2016/679/!main',
    '/akn/it/bill/camera/2024/1/!main',
    '/eli/id/1990/08/18/090G0294/ORIGINAL',
    'urn:nir:stato:legge:1990-08-07;241',
  ])('rejects %s as an Italian act URI', (uri) => {
    expect(parseAknActUri(uri)).toBeUndefined();
  });
});

describe('aknReferenceUrl', () => {
  it.each([
    [
      '/akn/it/act/costituzione/stato/1947-12-27/const/!main#art_9',
      'urn:nir:stato:costituzione:1947-12-27~art9',
    ],
    [
      '/akn/it/act/costituzione/stato/1947-12-27/const/!main',
      'urn:nir:stato:costituzione:1947-12-27',
    ],
    ['/akn/it/act/legge/stato/1988-08-23/400/!main', 'urn:nir:stato:legge:1988-08-23;400'],
    [
      '/akn/it/act/decretoLegge/stato/2018-09-28/109/!main',
      'urn:nir:stato:decreto.legge:2018-09-28;109',
    ],
    [
      '/akn/it/act/decretoLegislativo/stato/2000-08-28/274/!main',
      'urn:nir:stato:decreto.legislativo:2000-08-28;274',
    ],
    [
      '/akn/it/act/decretoDelPresidenteDellaRepubblica/stato/1985-12-28/1092/!main',
      'urn:nir:stato:decreto.del.presidente.della.repubblica:1985-12-28;1092',
    ],
    [
      '/akn/it/act/regioDecreto/stato/1938-06-16/954/!main',
      'urn:nir:stato:regio.decreto:1938-06-16;954',
    ],
    [
      '/akn/it/act/regio.decreto/stato/1934-07-27/1265/!main',
      'urn:nir:stato:regio.decreto:1934-07-27;1265',
    ],
    [
      '/akn/it/act/legge.costituzionale/stato/1967-06-21/1/!main',
      'urn:nir:stato:legge.costituzionale:1967-06-21;1',
    ],
    [
      '/akn/it/act/decreto.legislativo.luogotenenziale/stato/1945-04-05/141/!main',
      'urn:nir:stato:decreto.legislativo.luogotenenziale:1945-04-05;141',
    ],
    [
      '/akn/it/act/LEGGE_COSTITUZIONALE/stato/2022-02-11/1/!main',
      'urn:nir:stato:legge.costituzionale:2022-02-11;1',
    ],
    [
      '/akn/it/act/DECRETO-LEGGE/stato/2020-03-17/18/!main',
      'urn:nir:stato:decreto.legge:2020-03-17;18',
    ],
    [
      '/akn/it/act/decretoLegislativo/stato/1993/385/!main',
      'urn:nir:stato:decreto.legislativo:1993;385',
    ],
    [
      '/akn/it/act/decretoLegislativo/stato/2023/36/!main#art_193-leta',
      'urn:nir:stato:decreto.legislativo:2023;36~art193',
    ],
    [
      '/akn/it/act/decretoLegge/stato/2018-09-28/109/!main#art_9bis',
      'urn:nir:stato:decreto.legge:2018-09-28;109~art9bis',
    ],
    [
      '/akn/it/act/legge/stato/2019-12-27/160/!main#art_3-com133-letq',
      'urn:nir:stato:legge:2019-12-27;160~art3',
    ],
    [
      '/akn/it/act/decretoLegislativo/stato/2005-09-06/206/!main#art_59terdecies',
      'urn:nir:stato:decreto.legislativo:2005-09-06;206~art59terdecies',
    ],
    [
      '/akn/it/act/decretoLegislativo/stato/2005-09-06/206/!main#art_135septies-com1',
      'urn:nir:stato:decreto.legislativo:2005-09-06;206~art135septies',
    ],
    ['/akn/it/act/legge/stato/2000-01-01/1/!main#art_01', 'urn:nir:stato:legge:2000-01-01;1~art01'],
    ['/akn/it/act/legge/stato/1990-08-07/241#art_2', 'urn:nir:stato:legge:1990-08-07;241~art2'],
    ['/akn/it/act/legge/stato/1990-08-07/241', 'urn:nir:stato:legge:1990-08-07;241'],
  ])('links %s to %s', (uri, urn) => {
    expect(aknReferenceUrl(uri)).toBe(n2ls(urn));
  });

  it.each([
    ['#art_com2', 'no leading article number'],
    ['#art_N', 'no article digits'],
    ['#art_5.1', 'a dotted article label'],
    ['#art_70foo', 'an article suffix outside the legal suffix vocabulary'],
    ['#art_9BIS', 'an upper-case suffix'],
    ['#preambolo', 'a non-article fragment'],
  ])('links the act when the fragment %s carries %s', (fragment) => {
    expect(aknReferenceUrl(`/akn/it/act/legge/stato/2019-12-27/160/!main${fragment}`)).toBe(
      n2ls('urn:nir:stato:legge:2019-12-27;160'),
    );
  });

  it.each([
    [
      '/akn/it/act/regioDecreto/stato/1930-10-19/1398/!main#art_240-com3',
      'urn:nir:stato:regio.decreto:1930-10-19;1398:1~art240',
    ],
    [
      '/akn/it/act/regioDecreto/stato/1930-10-19/1398/!main',
      'urn:nir:stato:regio.decreto:1930-10-19;1398',
    ],
    [
      '/akn/it/act/regioDecreto/stato/1930/1398/!main#art_240',
      'urn:nir:stato:regio.decreto:1930;1398:1~art240',
    ],
    [
      '/akn/it/act/regioDecreto/stato/1940-10-28/1443/!main#art_670',
      'urn:nir:stato:regio.decreto:1940-10-28;1443:1~art670',
    ],
    [
      '/akn/it/act/regio.decreto/stato/1942-03-30/327/!main#art_200-com2',
      'urn:nir:stato:regio.decreto:1942-03-30;327:1~art200',
    ],
    [
      '/akn/it/act/decretoLegislativo/stato/2010-07-02/104/!main#art_31-com3',
      'urn:nir:stato:decreto.legislativo:2010-07-02;104:2~art31',
    ],
    [
      '/akn/it/act/decretoLegislativo/stato/2010/104/!main#art_31',
      'urn:nir:stato:decreto.legislativo:2010;104:2~art31',
    ],
    [
      '/akn/it/act/decretoLegislativo/stato/2017-06-16/104/!main#art_5',
      'urn:nir:stato:decreto.legislativo:2017-06-16;104~art5',
    ],
    [
      '/akn/it/act/decretoDelPresidenteDellaRepubblica/stato/1988-09-22/447/!main#art_405',
      'urn:nir:stato:decreto.del.presidente.della.repubblica:1988-09-22;447~art405',
    ],
    [
      '/akn/it/act/decretoLegislativo/stato/1993/385/!main#art_1-com2',
      'urn:nir:stato:decreto.legislativo:1993;385~art1',
    ],
    [
      '/akn/it/act/regioDecreto/stato/1942-03-16/262/!main#art_2043',
      'urn:nir:stato:regio.decreto:1942-03-16;262',
    ],
    [
      '/akn/it/act/regioDecreto/stato/1942/262/!main#art_12',
      'urn:nir:stato:regio.decreto:1942;262',
    ],
  ])('places the code annex for %s', (uri, urn) => {
    expect(aknReferenceUrl(uri)).toBe(n2ls(urn));
  });

  it.each([
    [
      '/akn/it/act/codice.civile/stato/1942-03-16/262/!main#art_1227',
      'urn:nir:stato:regio.decreto:1942-03-16;262:2~art1227',
    ],
    [
      '/akn/it/act/codice.civile/stato/1942-03-16/262/!main#art_2497bis-com1',
      'urn:nir:stato:regio.decreto:1942-03-16;262:2~art2497bis',
    ],
    [
      '/akn/it/act/codice.civile/stato/1942/262/!main#art_2043',
      'urn:nir:stato:regio.decreto:1942;262:2~art2043',
    ],
    [
      '/akn/it/act/codice.civile/stato/1942-03-16/262/!main',
      'urn:nir:stato:regio.decreto:1942-03-16;262',
    ],
    [
      '/akn/it/act/codice.procedura.civile/stato/1940-10-28/1443/!main#art_281decies',
      'urn:nir:stato:regio.decreto:1940-10-28;1443:1~art281decies',
    ],
    [
      '/akn/it/act/codice.procedura.penale/presidente.repubblica/1988-09-22/447/!main#art_335bis-com2',
      'urn:nir:stato:decreto.del.presidente.della.repubblica:1988-09-22;447~art335bis',
    ],
    [
      '/akn/it/act/codiceProceduraPenale/presidente.repubblica/1988-09-22/447/!main#art_660',
      'urn:nir:stato:decreto.del.presidente.della.repubblica:1988-09-22;447~art660',
    ],
    [
      '/akn/it/act/codice.processo.amministrativo/stato/2010-07-02/104/!main#art_31',
      'urn:nir:stato:decreto.legislativo:2010-07-02;104:2~art31',
    ],
    [
      '/akn/it/act/codice.penale/stato/1930-10-19/1398/!main#art_640',
      'urn:nir:stato:regio.decreto:1930-10-19;1398:1~art640',
    ],
  ])('links the code token %s through the act that enacts the code', (uri, urn) => {
    expect(aknReferenceUrl(uri)).toBe(n2ls(urn));
  });

  it.each([
    [
      '/akn/it/act/decreto/presidente.consiglio/2023-10-30/186/!main',
      'urn:nir:stato:decreto.del.presidente.del.consiglio.dei.ministri:2023-10-30;186',
    ],
    [
      '/akn/it/act/decreto/presidente.consiglio/2013-12-05/159/!main#art_2-com1',
      'urn:nir:stato:decreto.del.presidente.del.consiglio.dei.ministri:2013-12-05;159~art2',
    ],
    [
      '/akn/it/act/DECRETO_DEL_PRESIDENTE_DEL_CONSIGLIO_DEI_MINISTRI/stato/2013-12-05/159/!main',
      'urn:nir:stato:decreto.del.presidente.del.consiglio.dei.ministri:2013-12-05;159',
    ],
    [
      '/akn/it/act/regio.decreto.legge/stato/1938-10-17/1578/!main#art_17',
      'urn:nir:stato:regio.decreto.legge:1938-10-17;1578~art17',
    ],
    [
      '/akn/it/act/REGIO_DECRETO-LEGGE/stato/1935-09-26/1952/!main',
      'urn:nir:stato:regio.decreto.legge:1935-09-26;1952',
    ],
  ])('links the DPCM or regio decreto-legge %s', (uri, urn) => {
    expect(aknReferenceUrl(uri)).toBe(n2ls(urn));
  });

  it.each([
    ['/akn/it/act/direttivaUe/eu/2024/2853/!main', 'issuer eu'],
    ['/akn/it/act/regolamento//2022/2065/!main#art_6-par3', 'empty issuer'],
    ['/akn/it/act///2006/32/!main#art_11bis', 'empty type and issuer'],
    ['/akn/it/act/decreto/ministero.finanze/1999-05-31/164/!main#art_8-com1-leta', 'a ministry'],
    ['/akn/it/act/decreto/presidente.consiglio/2023-10-30//!main', 'a DPCM without a number'],
    ['/akn/it/act/legge/presidente.consiglio/2023-10-30/186/!main', 'a law by that issuer'],
    ['/akn/it/act/decreto/presidente.repubblica/2023-10-30/186/!main', 'an unverified issuer'],
    ['/akn/it/act/legge/provincia./1998/13/!main', 'a province'],
    [
      '/akn/it/act/decreto.legislativo/capo.provvisorio.stato/1947-01-03/1/!main',
      'capo.provvisorio.stato',
    ],
    ['/akn/it/act/legge/regione/2022-02-11/1/!main', 'a region'],
    ['/akn/it/act/codice.civile/stato/1942-03-16/263/!main#art_1227', 'another number'],
    ['/akn/it/act/codice.civile/stato/1942-03-17/262/!main#art_1227', 'another day'],
    ['/akn/it/act/codice.civile/stato/1942-03/262/!main#art_1227', 'a year and month'],
    ['/akn/it/act/codice.civile/stato/1865-06-25/2358/!main#art_1', 'the repealed civil code'],
    [
      '/akn/it/act/codice.procedura.penale/stato/1930-10-19/1399/!main#art_1',
      'the repealed code of criminal procedure',
    ],
    ['/akn/it/act/codice/stato/1942-03-16/262/!main#art_1', 'a bare code token'],
    ['/akn/it/act/codice.antimafia/stato/2011-09-06/159/!main#art_1', 'a code outside the aliases'],
    ['/akn/it/act/direttivaUe/stato/2024/2853/!main', 'type direttivaUe'],
    ['/akn/it/act/regolamento/stato/2022/2065/!main', 'type regolamento'],
    ['/akn/it/act/decreto/stato/2022-01-01/1/!main', 'type decreto'],
    [
      '/akn/it/act/determina/autorita.vigilanza.contratti.pubblici.lavori.servizi.forniture/2011-07-07/4/!main',
      'type determina',
    ],
    [
      '/akn/it/act/delibera/comitato.interministeriale.programmazione.economica/2010-05-13/32/!main',
      'type delibera',
    ],
    ['/akn/it/act/DECRETO_MINISTERIALE/stato/2022-02-11/1/!main', 'type decreto ministeriale'],
    ['/akn/it/act/LEGGE2/stato/2022-02-11/1/!main', 'a corrupted type'],
    ['/akn/it/act/legge/stato/2023-02-29/1/!main', 'an impossible date'],
    ['/akn/it/act/COSTITUZIONE/stato/0000-00-00/0/!main', 'a zero date'],
    ['/akn/it/act/legge/stato/0000/1/!main', 'year zero'],
    ['/akn/it/act/legge/stato/19900807/241/!main', 'a compact date'],
    ['/akn/it/act/legge/stato/90/241/!main', 'a two-digit year'],
    ['/akn/it/act/legge/stato/2000-01-01/0/!main', 'number zero'],
    ['/akn/it/act/legge/stato/2000-01-01/1-bis/!main', 'a suffixed number'],
    ['/akn/it/act/legge/stato/2000-01-01//!main', 'an empty number'],
    ['/akn/it/act/legge/stato/1990-08-07', 'no number segment'],
    ['/akn/eu/act/regolamento/eu/2016/679/!main', 'a non-Italian AKN URI'],
    ['/akn/it/bill/camera/2024/1/!main', 'a bill'],
  ])('leaves %s (%s) unmapped', (uri) => {
    expect(aknReferenceUrl(uri)).toBeUndefined();
  });

  it('resolves worst-case AKN hrefs in linear time', () => {
    const run = (href: string) => markupElement('ref', 'rinvio', { href });
    expect(run('/akn/it/act/legge/stato/2000-01-01/1/!main#art_1')).toContain('~art1');
    assertLinearTime(run, [
      ['long separator-heavy type', (n) => `/akn/it/act/${'a.'.repeat(n / 2)}/stato/2000-01-01/1`],
      [
        'long separator-heavy issuer',
        (n) => `/akn/it/act/decreto/${'a.'.repeat(n / 2)}/2000-01-01/1`,
      ],
      ['long number', (n) => `/akn/it/act/legge/stato/2000-01-01/${'1'.repeat(n)}/!main#art_1`],
      [
        'long article digits, no closer',
        (n) => `/akn/it/act/legge/stato/2000-01-01/1#art_${'1'.repeat(n)}!`,
      ],
      [
        'article digits then letters, no closer',
        (n) => `/akn/it/act/legge/stato/2000-01-01/1#art_${'1'.repeat(n / 2)}${'a'.repeat(n / 2)}!`,
      ],
      ['repeated slashes', (n) => `/akn/it/act/${'/'.repeat(n)}`],
      ['repeated hashes', (n) => `/akn/it/act/legge/stato/2000-01-01/1${'#'.repeat(n)}`],
      ['leading whitespace', (n) => `${' '.repeat(n)}/akn/it/act/legge/stato/2000-01-01/1`],
      [
        'one long line ending in a break',
        (n) => `/akn/it/act/${'§1 x'.repeat(n / 4)}\ny/stato/2000/1`,
      ],
      ['breaks throughout', (n) => `/akn/it/act/legge/stato/2000/1#art_1${'  \r\n'.repeat(n / 4)}`],
    ]);
  }, 0);

  it.each([
    ['/akn/it/act/direttivaUe/eu/1989/391/!main', 'direttiva 89/391/CEE', '31989L0391'],
    ['/akn/it/act/direttivaUe/eu/1989/0391/!main', 'direttiva 89/391/CEE', '31989L0391'],
    ['/akn/it/act/direttivaUe/eu/1950/1/!main', 'direttiva 50/1/CEE', '31950L0001'],
    ['/akn/it/act/direttivaUe/eu/2099/9999/!main', 'direttiva (UE) 2099/9999', '32099L9999'],
    ['/akn/it/act/direttivaUe/eu/2014/1949/!main', 'direttiva 2014/1949/UE', '32014L1949'],
    ['/akn/it/act/direttivaUe/eu/2015/1950/!main', 'direttiva (UE) 2015/1950', '32015L1950'],
    ['/akn/it/act/direttivaUe/eu/2018/1972/!main', 'direttiva (UE) 2018/1972', '32018L1972'],
    [
      '/akn/it/act/direttivaUe/eu/2024/2853/!main#art_3-num6',
      'direttiva (UE) 2024/2853',
      '32024L2853',
    ],
    ['/akn/it/act/direttivaUe/eu/1984/156/!main', 'direttiva 84/ 156/CEE', '31984L0156'],
    ['/akn/it/act/direttivaUe/eu/1998/71/!main', 'direttiva 13 ottobre 1998, n. 71', '31998L0071'],
    ['/akn/it/act/direttivaUe/eu/2002/19/!main', 'direttive 2002/19/CE', '32002L0019'],
    [
      '/akn/it/act/direttivaUe/eu/2006/123/!main',
      'articolo 12 della Direttiva 2006/123/CE',
      '32006L0123',
    ],
    ['/akn/it/act/direttivaUe/eu/1995/46/!main', 'direttiva 95/46/CE (regolamento', '31995L0046'],
    ['/akn/it/act/direttivaUe/eu/1998/79/!main', 'direttiva 98/79/CE e la decisione', '31998L0079'],
    ['/akn/it/act/DIRETTIVAUE/EU/2024/2853', '*direttiva* (UE) 2024/2853', '32024L2853'],
  ])('links directive %s (%s) to EUR-Lex CELEX %s', (uri, label, celex) => {
    expect(aknReferenceUrl(uri, label)).toBe(
      `https://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX:${celex}`,
    );
  });

  it.each<[string, string | undefined, string]>([
    ['/akn/it/act/direttivaUe/eu/1989/391/!main', undefined, 'missing label'],
    ['/akn/it/act/direttivaUe/eu/1989/391/!main', '', 'empty label'],
    ['/akn/it/act/direttivaUe/eu/1989/391/!main', '   ', 'whitespace label'],
    ['/akn/it/act/direttivaUe/stato/2024/2853/!main', 'direttiva (UE) 2024/2853', 'non-eu issuer'],
    ['/akn/it/act/direttivaUe//2024/2853/!main', 'direttiva (UE) 2024/2853', 'empty issuer'],
    ['/akn/it/act/direttivaUe/e.u./2024/2853/!main', 'direttiva (UE) 2024/2853', 'dotted issuer'],
    ['/akn/it/act/direttivaUe/eu/1949/1/!main', 'direttiva 49/1/CEE', 'year before 1950'],
    ['/akn/it/act/direttivaUe/eu/2100/1/!main', 'direttiva (UE) 2100/1', 'year after 2099'],
    ['/akn/it/act/direttivaUe/eu/1989-06-12/391/!main', 'direttiva 89/391/CEE', 'full date'],
    ['/akn/it/act/direttivaUe/eu/1989/0/!main', 'direttiva 89/0/CEE', 'number zero'],
    ['/akn/it/act/direttivaUe/eu/1989/0000/!main', 'direttiva 89/0/CEE', 'all-zero number'],
    ['/akn/it/act/direttivaUe/eu/1989/10000/!main', 'direttiva 89/10000/CEE', 'five-digit number'],
    ['/akn/it/act/direttivaUe/eu/1989/00391/!main', 'direttiva 89/391/CEE', 'padded five digits'],
    ['/akn/it/act/direttivaUe/eu/1989/12a/!main', 'direttiva 89/12/CEE', 'non-numeric number'],
    ['/akn/it/act/direttivaUe/eu/1960/2000/!main', 'direttiva 2000/60/CE', 'swapped 1960/2000'],
    ['/akn/it/act/direttivaUe/eu/1924/2014/!main', 'direttiva 2014/24/UE', 'swapped 1924/2014'],
    ['/akn/it/act/direttivaUe/eu/1923/2014/!main', 'direttiva 2014/23/UE', 'swapped 1923/2014'],
    ['/akn/it/act/direttivaUe/eu/1997/2016/!main', 'direttiva (UE) 2016/97', 'swapped 1997/2016'],
    [
      '/akn/it/act/direttivaUe/eu/2014/1950/!main',
      'direttiva 2014/1950/UE',
      'swapped boundary 2014/1950',
    ],
    [
      '/akn/it/act/direttivaUe/eu/2017/2394/!main',
      'regolamento (UE) 2017/2394 e la direttiva',
      'regolamento before number',
    ],
    [
      '/akn/it/act/direttivaUe/eu/2010/227/!main',
      'decisione 2010/227/UE e la direttiva',
      'decisione before number',
    ],
    ['/akn/it/act/direttivaUe/eu/2021/23/!main', '(UE) 2021/23', 'missing direttiva'],
    [
      '/akn/it/act/direttivaUe/eu/2017/2394/!main',
      '(UE) 2017/2394 e la direttiva',
      'direttiva only after number',
    ],
    [
      '/akn/it/act/direttivaUe/eu/2010/227/!main',
      '2010/227/UE della Commissione',
      'mistagged decision',
    ],
    ['/akn/it/act/direttivaUe/eu/1997/7/!main', '97/7/CE', 'bare list continuation'],
    ['/akn/it/act/direttivaUe/eu/2024/1/!main', 'predirettiva (UE) 2024/1', 'partial word match'],
    ['/akn/it/act///2000/54/!main', 'direttiva 2000/54/CE', 'empty type'],
  ])('leaves directive %s unmapped when %s (%s)', (uri, label) => {
    expect(aknReferenceUrl(uri, label)).toBeUndefined();
  });

  it.each([
    [
      '/akn/it/act/regolamento//2022/2065/!main#art_6-par3',
      'regolamento (UE) 2022/2065',
      '32022R2065',
    ],
    ['/akn/it/act/regolamento/eu/2016/679/!main', 'Regolamento (UE)2016/679', '32016R0679'],
    ['/akn/it/act/regolamento/stato/2016/0679', 'regolamento (ue) 2016/679', '32016R0679'],
    [
      '/akn/it/act/regolamento/ministero.sviluppo.economico/2017/2394/!main',
      'regolamento (UE) 2017/2394',
      '32017R2394',
    ],
    [
      '/akn/it/act/regolamento/autorita.garante.concorrenza.mercato/2018/302/!main',
      'regolamento (UE) 2018/302',
      '32018R0302',
    ],
    ['/akn/it/act/regolamento//2004/261/!main', 'Regolamento (CE) 2004/261', '32004R0261'],
    ['/akn/it/act/regolamento//1992/2407/!main', 'regolamento (CEE) n. 2407/92', '31992R2407'],
    ['/akn/it/act/regolamento//1950/1/!main', 'regolamento ( cee ) 1/50', '31950R0001'],
    ['/akn/it/act/Regolamento//2099/9999/!main', 'regolamento ( ce ) 2099/9999', '32099R9999'],
  ])('links regulation %s (%s) to EUR-Lex CELEX %s', (uri, label, celex) => {
    expect(aknReferenceUrl(uri, label)).toBe(
      `https://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX:${celex}`,
    );
  });

  it.each<[string, string | undefined, string]>([
    ['/akn/it/act/regolamento//2022/2065/!main', undefined, 'missing label'],
    ['/akn/it/act/regolamento//2022/2065/!main', '', 'empty label'],
    ['/akn/it/act/regolamento//2020/1070/!main', 'regolamento 2020/1070', 'no EU marker'],
    ['/akn/it/act/regolamento//2008/1272/!main', 'regolamento 1272/2008', 'no EU marker'],
    ['/akn/it/act/regolamento//1992/2407/!main#art_8', 'articoli 8', 'article-only label'],
    [
      '/akn/it/act/regolamento//2020/2093/!main',
      'regolamento (Euratom) 2020/2093',
      'Euratom out of scope',
    ],
    [
      '/akn/it/act/regolamento//1987/3954/!main',
      'regolamento (CEEA) n. 3954/87',
      'CEEA out of scope',
    ],
    [
      '/akn/it/act/regolamento//2020/2093/!main',
      'regolamento (UE, Euratom) 2020/2093',
      'composite marker',
    ],
    ['/akn/it/act/regolamento//2015-11-25/2120/!main', 'regolamento (UE) 2015/2120', 'full date'],
    ['/akn/it/act/regolamento//1949/1/!main', 'regolamento (CEE) 1/49', 'year before 1950'],
    ['/akn/it/act/regolamento//2100/1/!main', 'regolamento (UE) 2100/1', 'year after 2099'],
    ['/akn/it/act/regolamento//2022/0/!main', 'regolamento (UE) 2022/0', 'number zero'],
    ['/akn/it/act/regolamento//2022/0000/!main', 'regolamento (UE) 2022/0', 'all-zero number'],
    [
      '/akn/it/act/regolamento//2022/10000/!main',
      'regolamento (UE) 2022/10000',
      'five-digit number',
    ],
    [
      '/akn/it/act/regolamento//2022/00679/!main',
      'regolamento (UE) 2022/679',
      'padded five digits',
    ],
    ['/akn/it/act/regolamento//2022/1a/!main', 'regolamento (UE) 2022/1', 'non-numeric number'],
  ])('leaves regulation %s unmapped when %s (%s)', (uri, label) => {
    expect(aknReferenceUrl(uri, label)).toBeUndefined();
  });

  it('keeps aknActUrn unmapped for EU directives and regulations', () => {
    for (const uri of [
      '/akn/it/act/direttivaUe/eu/2024/2853/!main',
      '/akn/it/act/regolamento//2022/2065/!main',
    ]) {
      const ref = parseAknActUri(uri);
      expect(ref).toBeDefined();
      if (ref) expect(aknActUrn(ref)).toBeUndefined();
    }
  });

  it('evaluates worst-case EU reference labels and URIs in linear time', () => {
    const dirUri = '/akn/it/act/direttivaUe/eu/2024/2853/!main';
    const regUri = '/akn/it/act/regolamento//2022/2065/!main';
    const expectUndefined = (fn: (value: string) => string | undefined) => (value: string) => {
      if (fn(value) !== undefined) throw new Error('Expected unmapped reference');
    };
    const expectDir = (value: string) => {
      if (
        aknReferenceUrl(dirUri, value) !==
        'https://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX:32024L2853'
      ) {
        throw new Error('Expected mapped directive');
      }
    };
    assertLinearTime(
      expectUndefined((label) => aknReferenceUrl(dirUri, label)),
      [
        ['long digits without slash', (n) => `1${'1'.repeat(n)}`],
        [
          'digits spaces slash non-digit',
          (n) => `${'1'.repeat(n / 4)}${' '.repeat(n / 4)}/${' '.repeat(n / 4)}x`,
        ],
        [
          'non-digit spaces slash digits',
          (n) => `a${' '.repeat(n / 4)}/${' '.repeat(n / 4)}${'1'.repeat(n / 4)}`,
        ],
        ['alternating non-matching slashes', (n) => 'a / 1 / '.repeat(n / 8)],
        ['repeated slashes', (n) => '/'.repeat(n)],
        ['one long line ending in a break', (n) => `${'x1 y'.repeat(n / 4)}\ny`],
        ['breaks throughout', (n) => `1${'  \r\n'.repeat(n / 4)}/`],
      ],
    );
    assertLinearTime(expectDir, [
      ['directive with trailing digit run', (n) => `direttiva ${'9'.repeat(n)}`],
      ['directive long line ending in break', (n) => `direttiva ${'§1 x'.repeat(n / 4)}\ny`],
      ['directive breaks throughout', (n) => `direttiva${'  \r\n'.repeat(n / 4)}1/2`],
    ]);
    assertLinearTime(
      expectUndefined((label) => aknReferenceUrl(regUri, label)),
      [
        ['repeated open-paren space', (n) => '( '.repeat(n / 2)],
        ['unclosed (UE with spaces', (n) => `(UE${' '.repeat(n)}x`],
        ['one long line ending in a break', (n) => `${'(x) '.repeat(n / 4)}\ny`],
        ['breaks throughout', (n) => `(${'  \r\n'.repeat(n / 4)}`],
      ],
    );
    assertLinearTime(
      expectUndefined((uri) => aknReferenceUrl(uri, 'regolamento (UE) 2022/2065')),
      [
        ['long regolamento issuer', (n) => `/akn/it/act/regolamento/${'a'.repeat(n)}/2022/0`],
        ['long regolamento number', (n) => `/akn/it/act/regolamento//2022/${'1'.repeat(n)}`],
      ],
    );
  }, 0);
});
