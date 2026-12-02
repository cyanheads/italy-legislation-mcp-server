/** src/domain/reference.ts — Verified Normattiva vocabulary, code aliases and locator builders. */
import type { ActCoordinates, DateSelection, ISODate, ProvisionAddress } from './contracts.js';

/** A published act type, optionally with an independently verified URN token. */
export interface ActType {
  code: string;
  label: string;
  urn_token?: string;
}

/** Normattiva act types from the tipologiche/denominazione-atto vocabulary. */
export const ACT_TYPES: readonly ActType[] = [
  { code: 'COS', label: 'COSTITUZIONE', urn_token: 'costituzione' },
  { code: 'DCT', label: 'DECRETO' },
  { code: 'PCG', label: 'DECRETO DEL CAPO DEL GOVERNO' },
  { code: '3NA', label: 'DECRETO DEL CAPO DEL GOVERNO, PRIMO MINISTRO SEGRETARIO DI STATO' },
  { code: 'PCS', label: 'DECRETO DEL CAPO PROVVISORIO DELLO STATO' },
  { code: 'DDD', label: 'DECRETO DEL DUCE' },
  { code: 'FAC', label: 'DECRETO DEL DUCE DEL FASCISMO, CAPO DEL GOVERNO' },
  { code: 'PCM_DPC', label: 'DECRETO DEL PRESIDENTE DEL CONSIGLIO DEI MINISTRI' },
  {
    code: 'PPR',
    label: 'DECRETO DEL PRESIDENTE DELLA REPUBBLICA',
    urn_token: 'decreto.del.presidente.della.repubblica',
  },
  { code: 'PDL', label: 'DECRETO-LEGGE', urn_token: 'decreto.legge' },
  { code: 'DLL', label: 'DECRETO-LEGGE LUOGOTENENZIALE' },
  { code: 'PLL', label: 'DECRETO LEGISLATIVO', urn_token: 'decreto.legislativo' },
  { code: 'DCS', label: 'DECRETO LEGISLATIVO DEL CAPO PROVVISORIO DELLO STATO' },
  { code: 'PLG', label: 'DECRETO LEGISLATIVO LUOGOTENENZIALE' },
  { code: 'PZP', label: 'DECRETO LEGISLATIVO PRESIDENZIALE' },
  { code: 'PLU', label: 'DECRETO LUOGOTENENZIALE' },
  { code: 'PDM', label: 'DECRETO MINISTERIALE' },
  { code: 'DPP', label: 'DECRETO PRESIDENZIALE' },
  { code: 'SNI', label: 'DECRETO REALE' },
  { code: 'DEL', label: 'DELIBERAZIONE' },
  { code: 'GRC', label: 'DETERMINAZIONE DEL COMMISSARIO PER LE FINANZE' },
  { code: 'DPB', label: 'DETERMINAZIONE DEL COMMISSARIO PER LA PRODUZIONE BELLICA' },
  { code: '8ZL', label: 'DETERMINAZIONE INTERCOMMISSARIALE' },
  { code: 'PLE', label: 'LEGGE', urn_token: 'legge' },
  { code: 'PLC', label: 'LEGGE COSTITUZIONALE' },
  { code: 'POR', label: 'ORDINANZA' },
  { code: 'PRD', label: 'REGIO DECRETO', urn_token: 'regio.decreto' },
  { code: 'PRL', label: 'REGIO DECRETO-LEGGE' },
  { code: 'RDL', label: 'REGIO DECRETO LEGISLATIVO' },
  { code: 'D10', label: 'REGOLAMENTO' },
];

const abbreviations = new Map([
  ['dl', 'PDL'],
  ['dlgs', 'PLL'],
  ['dpr', 'PPR'],
  ['rd', 'PRD'],
  ['l', 'PLE'],
  ['lcost', 'PLC'],
  ['dpcm', 'PCM_DPC'],
  ['dm', 'PDM'],
]);

/** Match a vocabulary entry or one-to-one common abbreviation. */
export function findActType(value: string): ActType | undefined {
  const label = value
    .trim()
    .toUpperCase()
    .replace(/[.\s-]+/g, ' ');
  const code =
    abbreviations.get(value.toLowerCase().replace(/[.\s-]+/g, '')) ?? value.trim().toUpperCase();
  return ACT_TYPES.find((entry) => entry.code === code || entry.label.replace(/-/g, ' ') === label);
}

/** A code name with the date and article location of its enacting act. */
export interface CodeAlias {
  alias: string;
  annex?: number;
  enacted_on: ISODate;
  label: string;
  number?: string;
  type_code: string;
}

/** Code names refer to the enacting acts and verified article locations. */
export const CODE_ALIASES: readonly CodeAlias[] = [
  { alias: 'Cost.', label: 'Costituzione', type_code: 'COS', enacted_on: '1947-12-27' },
  {
    alias: 'c.c.',
    label: 'Codice civile',
    type_code: 'PRD',
    number: '262',
    enacted_on: '1942-03-16',
    annex: 2,
  },
  {
    alias: 'c.p.',
    label: 'Codice penale',
    type_code: 'PRD',
    number: '1398',
    enacted_on: '1930-10-19',
    annex: 1,
  },
  {
    alias: 'c.p.c.',
    label: 'Codice di procedura civile',
    type_code: 'PRD',
    number: '1443',
    enacted_on: '1940-10-28',
    annex: 1,
  },
  {
    alias: 'c.p.p.',
    label: 'Codice di procedura penale',
    type_code: 'PPR',
    number: '447',
    enacted_on: '1988-09-22',
  },
];

/** A stable cache key with both GU coordinates. */
export function actCoordinatesKey({ codice_redazionale, data_gu }: ActCoordinates): string {
  return `${data_gu}/${codice_redazionale.toUpperCase()}`;
}

/** Canonical publisher ELI from a verified GU identity. */
export function normattivaEli(
  { codice_redazionale, data_gu }: ActCoordinates,
  original = false,
): string {
  return `https://www.normattiva.it/eli/id/${data_gu.replaceAll('-', '/')}/${encodeURIComponent(codice_redazionale.toUpperCase())}/${original ? 'ORIGINAL' : 'CONSOLIDATED'}`;
}

/** Build the request URN from an act-level URN and an explicit article and version. */
export function articleUrn(
  urn: string,
  address: ProvisionAddress,
  selection: DateSelection,
): string {
  const annex = address.annex === undefined ? '' : `:${address.annex}`;
  const version = selection.kind === 'original' ? '@originale' : `!vig=${selection.as_of}`;
  return `${urn}${annex}~art${address.article}${address.suffix ?? ''}${version}`;
}

/** Canonical resolver URL. The URN is a query value without a parameter name. */
export function normattivaUrnUrl(urn: string): string {
  const url = new URL('https://www.normattiva.it/uri-res/N2Ls');
  url.search = urn;
  return url.href;
}
