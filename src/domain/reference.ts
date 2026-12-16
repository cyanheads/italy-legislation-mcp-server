/** src/domain/reference.ts — Verified Normattiva vocabulary, code aliases and locator builders. */
import type {
  ActCoordinates,
  ActIdentity,
  DateSelection,
  ISODate,
  ProvisionAddress,
} from './contracts.js';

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
  {
    code: 'PCM_DPC',
    label: 'DECRETO DEL PRESIDENTE DEL CONSIGLIO DEI MINISTRI',
    urn_token: 'decreto.del.presidente.del.consiglio.dei.ministri',
  },
  {
    code: 'PPR',
    label: 'DECRETO DEL PRESIDENTE DELLA REPUBBLICA',
    urn_token: 'decreto.del.presidente.della.repubblica',
  },
  { code: 'PDL', label: 'DECRETO-LEGGE', urn_token: 'decreto.legge' },
  { code: 'DLL', label: 'DECRETO-LEGGE LUOGOTENENZIALE' },
  { code: 'PLL', label: 'DECRETO LEGISLATIVO', urn_token: 'decreto.legislativo' },
  { code: 'DCS', label: 'DECRETO LEGISLATIVO DEL CAPO PROVVISORIO DELLO STATO' },
  {
    code: 'PLG',
    label: 'DECRETO LEGISLATIVO LUOGOTENENZIALE',
    urn_token: 'decreto.legislativo.luogotenenziale',
  },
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
  { code: 'PLC', label: 'LEGGE COSTITUZIONALE', urn_token: 'legge.costituzionale' },
  { code: 'POR', label: 'ORDINANZA' },
  { code: 'PRD', label: 'REGIO DECRETO', urn_token: 'regio.decreto' },
  { code: 'PRL', label: 'REGIO DECRETO-LEGGE', urn_token: 'regio.decreto.legge' },
  { code: 'RDL', label: 'REGIO DECRETO LEGISLATIVO' },
  { code: 'D10', label: 'REGOLAMENTO' },
];

const abbreviations = new Map([
  ['dl', 'PDL'],
  ['dlgs', 'PLL'],
  ['dpr', 'PPR'],
  ['rd', 'PRD'],
  ['rdl', 'PRL'],
  ['l', 'PLE'],
  ['lcost', 'PLC'],
  ['dpcm', 'PCM_DPC'],
  ['dm', 'PDM'],
]);

/** Match a vocabulary entry or one-to-one common abbreviation. */
export function findActType(value: string): ActType | undefined {
  const exactCode = value.trim().toUpperCase();
  const label = value
    .trim()
    .toUpperCase()
    .replace(/[.\s-]+/g, ' ');
  // The provider's bare RDL code means Regio decreto legislativo, while R.D.L. means Regio decreto-legge.
  const abbreviation = abbreviations.get(value.toLowerCase().replace(/[.\s-]+/g, ''));
  return (
    ACT_TYPES.find((entry) => entry.code === exactCode) ??
    ACT_TYPES.find(
      (entry) => entry.code === abbreviation || entry.label.replace(/-/g, ' ') === label,
    )
  );
}

/** A code name with the date and article location of its enacting act. */
export interface CodeAlias {
  alias: string;
  /** Position of the code among the act's attachments on Normattiva, which can differ from the printed Allegato number. */
  annex?: number;
  enacted_on: ISODate;
  label: string;
  number?: string;
  type_code: string;
}

/** The Constitution has a single, unnumbered publication with sparse Normattiva metadata. */
export const CONSTITUTION = {
  type_code: 'COS',
  enacted_on: '1947-12-27',
  coordinates: { codice_redazionale: '047U0001', data_gu: '1947-12-27' },
} as const satisfies { type_code: string; enacted_on: ISODate; coordinates: ActCoordinates };

/** Match the verified constitutional publication, never a date or type alone. */
export function isConstitution(typeCode: string | undefined, coordinates: ActCoordinates) {
  return (
    typeCode === CONSTITUTION.type_code &&
    coordinates.codice_redazionale === CONSTITUTION.coordinates.codice_redazionale &&
    coordinates.data_gu === CONSTITUTION.coordinates.data_gu
  );
}

function codeAliases(spellings: string[], identity: Omit<CodeAlias, 'alias'>): CodeAlias[] {
  return spellings.map((alias) => ({ alias, ...identity }));
}

/** Code names refer to the enacting acts and verified article locations. */
export const CODE_ALIASES: readonly CodeAlias[] = [
  ...codeAliases(['Cost.', 'Costituzione della Repubblica Italiana'], {
    label: 'Costituzione',
    type_code: CONSTITUTION.type_code,
    enacted_on: CONSTITUTION.enacted_on,
  }),
  ...codeAliases(['c.c.', 'cod. civ.'], {
    label: 'Codice civile',
    type_code: 'PRD',
    number: '262',
    enacted_on: '1942-03-16',
    annex: 2,
  }),
  ...codeAliases(['c.p.', 'cod. pen.'], {
    label: 'Codice penale',
    type_code: 'PRD',
    number: '1398',
    enacted_on: '1930-10-19',
    annex: 1,
  }),
  ...codeAliases(['c.p.c.', 'cod. proc. civ.'], {
    label: 'Codice di procedura civile',
    type_code: 'PRD',
    number: '1443',
    enacted_on: '1940-10-28',
    annex: 1,
  }),
  ...codeAliases(['c.p.p.', 'cod. proc. pen.'], {
    label: 'Codice di procedura penale',
    type_code: 'PPR',
    number: '447',
    enacted_on: '1988-09-22',
  }),
  ...codeAliases(['disp. prel.', 'disp. prel. c.c.', 'preleggi'], {
    label: 'Disposizioni sulla legge in generale',
    type_code: 'PRD',
    number: '262',
    enacted_on: '1942-03-16',
    annex: 1,
  }),
  ...codeAliases(['C.d.S.', 'cod. strada'], {
    label: 'Codice della strada',
    type_code: 'PLL',
    number: '285',
    enacted_on: '1992-04-30',
  }),
  {
    alias: 'TUIR',
    label: 'Testo unico delle imposte sui redditi',
    type_code: 'PPR',
    number: '917',
    enacted_on: '1986-12-22',
  },
  {
    alias: 'TUF',
    label: 'Testo unico della finanza',
    type_code: 'PLL',
    number: '58',
    enacted_on: '1998-02-24',
  },
  {
    alias: 'TUB',
    label: 'Testo unico bancario',
    type_code: 'PLL',
    number: '385',
    enacted_on: '1993-09-01',
  },
  {
    alias: 'cod. cons.',
    label: 'Codice del consumo',
    type_code: 'PLL',
    number: '206',
    enacted_on: '2005-09-06',
  },
  ...codeAliases(['c.nav.', 'cod. nav.'], {
    label: 'Codice della navigazione',
    type_code: 'PRD',
    number: '327',
    enacted_on: '1942-03-30',
    annex: 1,
  }),
  // Normattiva publishes the decree's index as attachment 1, so the code printed as Allegato 1 is attachment 2.
  {
    alias: 'c.p.a.',
    label: 'Codice del processo amministrativo',
    type_code: 'PLL',
    number: '104',
    enacted_on: '2010-07-02',
    annex: 2,
  },
];

/** Compare type tokens whatever separators or casing a source spells them with. */
export function typeTokenKey(value: string): string {
  return value.toLowerCase().replace(/[\s._-]+/g, '');
}

/** Codes by the token official references name them with: the code's name without `di`, `del` or `della`. */
const codesByToken = new Map<string, CodeAlias>(
  CODE_ALIASES.filter((code) => code.number).map((code) => [
    typeTokenKey(code.label.replace(/\b(?:di|del|della)\s/g, '')),
    code,
  ]),
);

/** The code a type token such as `codice.procedura.penale` names. */
export function findCodeByToken(token: string): CodeAlias | undefined {
  return codesByToken.get(typeTokenKey(token));
}

/** Whether the cited date, in full or as a year alone, and number are those of the act enacting this code. */
export function isCodeAct(code: CodeAlias, enactedOn: string, number: string): boolean {
  return (
    code.number === number &&
    (code.enacted_on === enactedOn || code.enacted_on.slice(0, 4) === enactedOn)
  );
}

/**
 * Annex holding the articles of an enacting act, from the codes it enacts: `{ annex }` for a code
 * published as an attachment, `{}` for the main text (every act outside CODE_ALIASES included), or
 * undefined when the act carries several codes (R.D. 262/1942), so a bare article is in neither for sure.
 */
export function codeArticleAnnex(
  typeCode: string,
  enactedOn: string,
  number: string,
): { annex?: number } | undefined {
  const annexes = new Set(
    CODE_ALIASES.filter(
      (code) => code.type_code === typeCode && isCodeAct(code, enactedOn, number),
    ).map((code) => code.annex),
  );
  if (annexes.size > 1) return undefined;
  const [annex] = annexes;
  return annex === undefined ? {} : { annex };
}

/** Whether this annex of the act is a code verified in CODE_ALIASES. */
export function isCodeAnnex(
  { type_code, number, enacted_on }: Pick<ActIdentity, 'type_code' | 'number' | 'enacted_on'>,
  annex: number,
): boolean {
  return CODE_ALIASES.some(
    (code) =>
      code.type_code === type_code &&
      code.number === number &&
      code.enacted_on === enacted_on &&
      code.annex === annex,
  );
}

/**
 * Explicit fixed offsets from a printed Arabic `Allegato N` number to Normattiva's 1-based attachment
 * position. Never derived from `CODE_ALIASES` (`c.c.` sits at 2 because `preleggi` precedes it).
 */
const printedAnnexOffsets: ReadonlyArray<{
  enacted_on: ISODate;
  number: string;
  offset: number;
  type_code: string;
}> = [
  // D.Lgs. 104/2010 starts with an unnumbered INDICE GENERALE at attachment 1; ALLEGATO 1–4 sit at 2–5.
  { type_code: 'PLL', number: '104', enacted_on: '2010-07-02', offset: 1 },
];

/** Recorded fixed offset to add to a printed `allegato N` number for this verified act, if known. */
export function printedAnnexOffset({
  type_code,
  number,
  enacted_on,
}: Pick<ActIdentity, 'type_code' | 'number' | 'enacted_on'>): number | undefined {
  return printedAnnexOffsets.find(
    (entry) =>
      entry.type_code === type_code && entry.number === number && entry.enacted_on === enacted_on,
  )?.offset;
}

/** Outcome of resolving an annex number against recorded printed-annex offsets. */
export interface ResolvedAnnex {
  annex?: number;
  shifted: boolean;
}

/** Translate a printed `allegato N` number to Normattiva's attachment position when an offset is recorded. */
export function resolvePrintedAnnex(
  act: Pick<ActIdentity, 'type_code' | 'number' | 'enacted_on'>,
  annex: number | undefined,
  printed: boolean,
): ResolvedAnnex {
  if (annex === undefined) return { shifted: false };
  if (printed) {
    const offset = printedAnnexOffset(act);
    if (offset !== undefined && Number.isSafeInteger(annex + offset)) {
      return { annex: annex + offset, shifted: true };
    }
  }
  return { annex, shifted: false };
}

/** Act number printed in an official label such as "LEGGE 7 agosto 1990, n. 241". */
export function labelNumber(label: string): string | undefined {
  return /,\s*n\.\s*(\d+)/i.exec(label)?.[1];
}

/**
 * Act-level URN:NIR for a type with a verified URN token. Only the Constitution has no number.
 * The date is the enactment date, or its year alone when the citing source gives only the year;
 * the annual act number keeps a year-only URN unique.
 */
export function actUrn(
  type: ActType | undefined,
  enactedOn: ISODate | undefined,
  number: string | undefined,
): string | undefined {
  if (!type?.urn_token || !enactedOn) return undefined;
  if (type.code === 'COS') return `urn:nir:stato:${type.urn_token}:${enactedOn}`;
  return number ? `urn:nir:stato:${type.urn_token}:${enactedOn};${number}` : undefined;
}

/**
 * Types whose URN the resolver opens but the article API answers with "atto non trovato" for every
 * article and version.
 */
const linkOnlyTypes = new Set(['PRL']);

/** The act-level URN the article API reads by, used for historical `as_of` dates and URN-first original reads (coordinates also read original text via `tipoDettaglio: 'originario'`). */
export function articleApiUrn({
  type_code,
  urn,
}: Pick<ActIdentity, 'type_code' | 'urn'>): string | undefined {
  return type_code && linkOnlyTypes.has(type_code) ? undefined : urn;
}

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

function versionSelector(selection: DateSelection | undefined): string {
  if (!selection) return '';
  return selection.kind === 'original' ? '@originale' : `!vig=${selection.as_of}`;
}

/** Build an article URN from an act-level URN, with an explicit version when one is selected. */
export function articleUrn(
  urn: string,
  address: ProvisionAddress,
  selection?: DateSelection,
): string {
  const annex = address.annex === undefined ? '' : `:${address.annex}`;
  return `${urn}${annex}~art${address.article}${address.suffix ?? ''}${versionSelector(selection)}`;
}

/** Canonical resolver URL. The URN is a query value without a parameter name. */
export function normattivaUrnUrl(urn: string): string {
  const url = new URL('https://www.normattiva.it/uri-res/N2Ls');
  url.search = urn;
  return url.href;
}
