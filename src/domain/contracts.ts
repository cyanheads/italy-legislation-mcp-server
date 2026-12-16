/** src/domain/contracts.ts — Public identifiers, dates and provenance shared across the tools. */
import { validationError } from '@cyanheads/mcp-ts-core/errors';
import { z } from 'zod';

/** A real day in the Gregorian calendar, with a four-digit year. */
export const isoDateSchema = z.iso.date().refine((value) => !value.startsWith('0000-'), {
  message: 'Use a Gregorian year from 0001 onward.',
});

/** ISO calendar day without a timezone component. */
export type ISODate = z.infer<typeof isoDateSchema>;

/** Validate URLs at runtime and advertise plain strings in MCP output schemas. */
export const absoluteUrlSchema = z.url().pipe(z.string());

/** A GU publication identity as accepted by the detail API. */
export const actCoordinatesSchema = z
  .strictObject({
    codice_redazionale: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9]+$/)
      .toUpperCase()
      .describe('Publication code assigned by the Gazzetta Ufficiale, such as 090G0294.'),
    data_gu: isoDateSchema.describe('Gazzetta Ufficiale publication date.'),
  })
  .describe('Exact Gazzetta Ufficiale publication coordinates.');
export type ActCoordinates = z.infer<typeof actCoordinatesSchema>;

/** An exact publication identity, Italian citation, URN:NIR, ELI, Normattiva or Gazzetta Ufficiale URL. */
export const actRefSchema = z
  .union([
    actCoordinatesSchema,
    z
      .string()
      .trim()
      .min(1)
      .describe('Italian citation, URN:NIR, ELI, Normattiva or Gazzetta Ufficiale URL.'),
  ])
  .describe('Gazzetta publication coordinates or an identifier for the act.');
export type ActRef = z.infer<typeof actRefSchema>;

/** An EU instrument as named by an Italian act title. */
export const euReferenceSchema = z
  .strictObject({
    kind: z
      .enum(['directive', 'regulation', 'framework_decision'])
      .describe('Type of EU instrument cited in the title.'),
    number: z.string().describe('Instrument number as cited.'),
    label: z.string().describe('Italian title excerpt identifying the instrument.'),
    celex: z
      .string()
      .optional()
      .describe('EUR-Lex CELEX identifier when the citation supports deriving it.'),
  })
  .describe('One EU instrument referenced in the Italian act title.');
export type EuReference = z.infer<typeof euReferenceSchema>;

/** Metadata verified from official act results. A detail result may lack publication coordinates. */
export const actIdentitySchema = z
  .strictObject({
    codice_redazionale: actCoordinatesSchema.shape.codice_redazionale
      .optional()
      .describe('Gazzetta Ufficiale publication code when supplied.'),
    data_gu: isoDateSchema
      .optional()
      .describe('Gazzetta Ufficiale publication date when supplied.'),
    numero_gu: z.string().optional().describe('Gazzetta Ufficiale issue number when supplied.'),
    type: z.string().describe('Italian name of the act type.'),
    type_code: z.string().optional().describe('Normattiva act type code when recognized.'),
    number: z.string().optional().describe('Annual act number when available.'),
    enacted_on: isoDateSchema.optional().describe('Enactment date when available.'),
    label: z.string().describe('Official display label for the act.'),
    title: z.string().optional().describe('Italian title when supplied.'),
    urn: z.string().optional().describe('URN:NIR when it can be established.'),
    eli: absoluteUrlSchema
      .optional()
      .describe('European Legislation Identifier URL when publication coordinates are available.'),
    normattiva_url: absoluteUrlSchema
      .optional()
      .describe('Official Normattiva URL when available.'),
    eu_references: z
      .array(euReferenceSchema)
      .describe('EU instruments identified in the Italian title.'),
  })
  .describe('Metadata from the official Italian act result.');
export type ActIdentity = z.infer<typeof actIdentitySchema>;

/** Act metadata with a verified publication identity. */
export const verifiedActIdentitySchema = actIdentitySchema
  .extend(actCoordinatesSchema.shape)
  .describe('Italian act with exact Gazzetta Ufficiale publication coordinates.');
export type VerifiedActIdentity = z.infer<typeof verifiedActIdentitySchema>;

/** Named additions used in Italian article and comma numbering (ordinals 2–30, including variants). */
export const legalSuffixSchema = z.enum([
  'bis',
  'ter',
  'quater',
  'quinquies',
  'sexies',
  'septies',
  'octies',
  'novies',
  'nonies',
  'decies',
  'undecies',
  'duodecies',
  'terdecies',
  'quaterdecies',
  'quinquiesdecies',
  'quindecies',
  'sexiesdecies',
  'sexdecies',
  'septiesdecies',
  'octiesdecies',
  'duodevicies',
  'noviesdecies',
  'undevicies',
  'vicies',
  'viciessemel',
  'viciesbis',
  'viciester',
  'viciesquater',
  'viciesquinquies',
  'viciessexies',
  'viciessepties',
  'duodetricies',
  'undetricies',
  'tricies',
]);
export type LegalSuffix = z.infer<typeof legalSuffixSchema>;

const legalSuffixOrdinalRecord = {
  bis: 2,
  ter: 3,
  quater: 4,
  quinquies: 5,
  sexies: 6,
  septies: 7,
  octies: 8,
  novies: 9,
  nonies: 9,
  decies: 10,
  undecies: 11,
  duodecies: 12,
  terdecies: 13,
  quaterdecies: 14,
  quinquiesdecies: 15,
  quindecies: 15,
  sexiesdecies: 16,
  sexdecies: 16,
  septiesdecies: 17,
  octiesdecies: 18,
  duodevicies: 18,
  noviesdecies: 19,
  undevicies: 19,
  vicies: 20,
  viciessemel: 21,
  viciesbis: 22,
  viciester: 23,
  viciesquater: 24,
  viciesquinquies: 25,
  viciessexies: 26,
  viciessepties: 27,
  duodetricies: 28,
  undetricies: 29,
  tricies: 30,
} as const satisfies Record<LegalSuffix, number>;

/** Explicit ordinal (2–30) for each canonical or variant Latin suffix spelling. */
export const LEGAL_SUFFIX_ORDINAL: ReadonlyMap<string, number> = new Map(
  Object.entries(legalSuffixOrdinalRecord),
);

const legalSuffixParts = {
  bis: ['bis'],
  ter: ['ter'],
  quater: ['quater'],
  quinquies: ['quinquies'],
  sexies: ['sexies'],
  septies: ['septies'],
  octies: ['octies'],
  novies: ['novies'],
  nonies: ['nonies'],
  decies: ['decies'],
  undecies: ['un', 'decies'],
  duodecies: ['duo', 'decies'],
  terdecies: ['ter', 'decies'],
  quaterdecies: ['quater', 'decies'],
  quinquiesdecies: ['quinquies', 'decies'],
  quindecies: ['quin', 'decies'],
  sexiesdecies: ['sexies', 'decies'],
  sexdecies: ['sex', 'decies'],
  septiesdecies: ['septies', 'decies'],
  octiesdecies: ['octies', 'decies'],
  duodevicies: ['duode', 'vicies'],
  noviesdecies: ['novies', 'decies'],
  undevicies: ['unde', 'vicies'],
  vicies: ['vicies'],
  viciessemel: ['vicies', 'semel'],
  viciesbis: ['vicies', 'bis'],
  viciester: ['vicies', 'ter'],
  viciesquater: ['vicies', 'quater'],
  viciesquinquies: ['vicies', 'quinquies'],
  viciessexies: ['vicies', 'sexies'],
  viciessepties: ['vicies', 'septies'],
  duodetricies: ['duode', 'tricies'],
  undetricies: ['unde', 'tricies'],
  tricies: ['tricies'],
} as const satisfies Record<LegalSuffix, readonly string[]>;

const suffixesLongestFirst = legalSuffixSchema.options.toSorted((a, b) => b.length - a.length);

/** Build a longest-first regex alternation matching every Latin suffix, with an optional compound separator. */
export function legalSuffixPattern(separator = '[- ]?'): string {
  return suffixesLongestFirst.map((name) => legalSuffixParts[name].join(separator)).join('|');
}

/** Parsed article label split into its base digits (keeping leading zeroes) and optional positive decimal. */
export interface ParsedArticleNumber {
  base: string;
  decimal?: number;
}

/** Parsed Italian article suffix preserving the caller's spelling (normalized to lowercase without separators). */
export interface ParsedArticleSuffix {
  base: string;
  decimal?: number;
  ordinal: number;
  suffix: string;
}

const articleNumberPattern = /^(\d+)(?:\.([1-9]\d*))?$/;
const suffixHeadPattern = new RegExp(`^(?:${legalSuffixPattern('[- ]?')})$`);
const positiveDecimalPattern = /^[1-9]\d*$/;
const canonicalArticleSuffix = new RegExp(`^(?:${legalSuffixPattern('')})(?:\\.[1-9]\\d*)?$`);

/** Parse a numeric article label, keeping leading zeroes in `base` and rejecting `.0`, `.01`, and multi-dot forms. */
export function parseArticleNumber(raw: string): ParsedArticleNumber | undefined {
  const match = articleNumberPattern.exec(raw);
  if (!match?.[1]) return undefined;
  const rawDecimal = match[2];
  return rawDecimal === undefined
    ? { base: match[1] }
    : { base: match[1], decimal: Number(rawDecimal) };
}

/**
 * Parse and normalize an Italian article suffix (with optional positive `.[1-9]\d*` decimal).
 * Preserves the caller's spelling (`nonies`, `undevicies`, etc.) rather than rewriting synonyms.
 */
export function parseArticleSuffix(raw: string): ParsedArticleSuffix | undefined {
  const trimmed = raw.trim().toLowerCase();
  const dot = trimmed.indexOf('.');
  const rawHead = dot < 0 ? trimmed : trimmed.slice(0, dot);
  const rawDecimal = dot < 0 ? undefined : trimmed.slice(dot + 1);
  if (!suffixHeadPattern.test(rawHead)) return undefined;
  if (rawDecimal !== undefined && !positiveDecimalPattern.test(rawDecimal)) return undefined;
  const base = rawHead.replace(/[- ]/g, '');
  const ordinal = LEGAL_SUFFIX_ORDINAL.get(base);
  if (ordinal === undefined) return undefined;
  return {
    base,
    ordinal,
    suffix: rawDecimal === undefined ? base : `${base}.${rawDecimal}`,
    ...(rawDecimal === undefined ? {} : { decimal: Number(rawDecimal) }),
  };
}

const commaLabel = /^\d+(?:-[a-z]+(?:-[a-z]+)?)?$/;

/** Labels refer to source numbering, including leading zeroes, decimal articles, and suffixed commas. */
export const provisionAddressSchema = z
  .strictObject({
    article: z
      .string()
      .trim()
      .regex(/^\d+(?:\.[1-9]\d*)?$/)
      .describe('Numeric article label with any leading zeroes or positive decimal suffix.'),
    suffix: z
      .string()
      .trim()
      .toLowerCase()
      .overwrite((raw) => parseArticleSuffix(raw)?.suffix ?? raw)
      .regex(canonicalArticleSuffix)
      .optional()
      .describe('Italian article suffix such as bis, bis.1, or viciessemel, if present.'),
    annex: z
      .int()
      .positive()
      .optional()
      .describe(
        'Annex containing the article, if applicable, counted in the order Normattiva publishes the attachments. An unnumbered attachment such as an index makes it higher than the printed number.',
      ),
    comma: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^\d+(?:-[a-z]+(?:-[a-z]+)?)?(?:(?:-|\.\.)\d+(?:-[a-z]+(?:-[a-z]+)?)?)?$/)
      .optional()
      .describe('Comma label or inclusive range, such as 1-bis or 1-bis..3.'),
    letter: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z]+(?:-[a-z]+(?:-[a-z]+)?)?$/)
      .optional()
      .describe('Letter within the selected single comma, such as a or e-bis, if specified.'),
  })
  .refine(({ comma, letter }) => !letter || (comma !== undefined && commaLabel.test(comma)), {
    path: ['letter'],
    message: 'A letter requires a single comma label.',
  })
  .refine(({ article, suffix }) => !(article.includes('.') && suffix !== undefined), {
    path: ['suffix'],
    message: 'A decimal article label cannot also carry a suffix.',
  })
  .describe('Normalized article, annex, comma, and letter address.');
export type ProvisionAddress = z.infer<typeof provisionAddressSchema>;

/** Original publication or the text in force at an explicit Rome calendar date. */
export const dateSelectionSchema = z
  .discriminatedUnion('kind', [
    z
      .strictObject({ kind: z.literal('original').describe('The text as originally published.') })
      .describe('Original publication selection.'),
    z
      .strictObject({
        kind: z.literal('date').describe('The text in force on a designated date.'),
        as_of: isoDateSchema.describe('Effective calendar date in Rome.'),
      })
      .describe('Selection by effective date.'),
  ])
  .describe('Original publication or effective-date selection.');
export type DateSelection = z.infer<typeof dateSelectionSchema>;

const romeDateFormat = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Rome',
  calendar: 'gregory',
  numberingSystem: 'latn',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Compute one calendar date for all Rome-local decisions in a call. */
export function romeToday(now = new Date()): ISODate {
  return romeDateFormat.format(now);
}

/** Honor embedded date selection and reject conflicts with explicit fields. */
export function resolveDateSelection(
  fields: { as_of?: ISODate | undefined; original?: true | undefined },
  embedded?: DateSelection,
  today?: ISODate,
): DateSelection {
  const { as_of, original } = fields;
  if (as_of && original) {
    throw validationError('Choose either as_of or original.', { reason: 'invalid_selection' });
  }
  const explicit: DateSelection | undefined = original
    ? { kind: 'original' }
    : as_of
      ? { kind: 'date', as_of }
      : undefined;
  if (
    explicit &&
    embedded &&
    (explicit.kind !== embedded.kind ||
      (explicit.kind === 'date' && embedded.kind === 'date' && explicit.as_of !== embedded.as_of))
  ) {
    throw validationError(
      'The act reference and the explicit version fields select different versions.',
      {
        reason: 'invalid_selection',
      },
    );
  }
  return explicit ?? embedded ?? { kind: 'date', as_of: today ?? romeToday() };
}

/** Attribution carried by every result derived from Normattiva. */
export const sourceSchema = z.strictObject({
  name: z.string().describe('Name of the public legal information service.'),
  url: absoluteUrlSchema.describe('Official source homepage URL.'),
  publisher: z.string().describe('Organization publishing the open data.'),
  license: z.string().describe('Open data license designation.'),
  license_url: absoluteUrlSchema.describe('URL of the open data license.'),
  notice: z.string().describe('Source attribution and statement of legal precedence.'),
});
export type Source = z.infer<typeof sourceSchema>;

/** Normattiva Open Data attribution and precedence statement. */
export const SOURCE: Source = Object.freeze({
  name: 'Normattiva',
  url: 'https://www.normattiva.it/',
  publisher: 'Istituto Poligrafico e Zecca dello Stato',
  license: 'CC BY 4.0',
  license_url: 'https://creativecommons.org/licenses/by/4.0/',
  notice:
    'Fonte: Normattiva (www.normattiva.it), Istituto Poligrafico e Zecca dello Stato, CC BY 4.0. The data are free, non-authentic, and reformatted. The printed Gazzetta Ufficiale prevails.',
});

/** Typed reason why an act lookup did not resolve to a publication. */
export const citationMissReasonSchema = z
  .enum(['unrecognized_citation', 'unknown_act', 'cited_type_mismatch', 'unsupported_identifier'])
  .describe(
    'Whether the citation was unrecognized, unknown, mismatched by act type, or uses an unsupported identifier.',
  );
export type CitationMissReason = z.infer<typeof citationMissReasonSchema>;

/** Per-citation outcome. Locators and normalized selectors can be reused as tool input. */
export const citationResolutionSchema = z
  .discriminatedUnion('status', [
    z
      .strictObject({
        citation: z.string().describe('Citation as supplied.'),
        status: z.literal('found').describe('The citation resolves to one publication.'),
        act: verifiedActIdentitySchema,
        act_ref: actRefSchema.describe(
          'Pass this reference as act to read the resolved publication.',
        ),
        provision: provisionAddressSchema
          .optional()
          .describe('Provision address when the citation identifies one.'),
        date_selection: dateSelectionSchema
          .optional()
          .describe('Version selection if embedded in the citation.'),
      })
      .describe('A citation resolved to a unique publication.'),
    z
      .strictObject({
        citation: z.string().describe('Citation as supplied.'),
        status: z.literal('ambiguous').describe('Several distinct publications match.'),
        candidates: z
          .array(verifiedActIdentitySchema)
          .describe('Matching publications to distinguish by their Gazzetta coordinates.'),
        guidance: z.string().describe('How to select the intended publication.'),
      })
      .describe('A citation with multiple publication matches.'),
    z
      .strictObject({
        citation: z.string().describe('Citation as supplied.'),
        status: z.literal('not_found').describe('No publication matches the supplied citation.'),
        found: z.literal(false).describe('The cited publication was not found.'),
        reason: citationMissReasonSchema,
        guidance: z.string().describe('How to reformulate or verify the citation.'),
        candidates: z
          .array(verifiedActIdentitySchema)
          .optional()
          .describe('Publications explicitly identified as alternatives, when available.'),
      })
      .describe('A citation that could not be matched to a publication.'),
  ])
  .describe('Resolution outcome for one input citation.');
export type CitationResolution = z.infer<typeof citationResolutionSchema>;
