/** @fileoverview Explain legal identifiers, act types, coverage and available collections. */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { SOURCE, sourceSchema } from '../../../domain/contracts.js';
import { ACT_TYPES, CODE_ALIASES } from '../../../domain/reference.js';
import { getNormattivaClient } from '../../../services/normattiva/normattiva-client.js';

const topics = z.enum([
  'all',
  'act_types',
  'identifiers',
  'codes',
  'collections',
  'coverage',
  'errors',
]);
const variant = z
  .object({
    mode: z.string().describe('Normattiva collection format code.'),
    label: z.string().optional().describe('Display label for the format when supplied.'),
    act_count: z.int().optional().describe('Number of acts in this variant when supplied.'),
    snapshot_date: z
      .string()
      .optional()
      .describe('Collection creation date as supplied by Normattiva.'),
  })
  .describe('One format of the named collection.');
const collection = z
  .object({
    name: z.string().describe('Official collection name.'),
    variants: z.array(variant).describe('Available formats for this collection.'),
  })
  .describe('One named Normattiva bulk collection.');
const actType = z
  .object({
    code: z.string().describe('Normattiva type code accepted as type by italylaw_search_acts.'),
    label: z.string().describe('Italian name of the act type.'),
    urn_token: z.string().optional().describe('URN:NIR type segment where verified.'),
  })
  .describe('One official act type.');
const codeAlias = z
  .object({
    alias: z.string().describe('Abbreviation accepted by italylaw_lookup_citation.'),
    label: z.string().describe('Italian name of the code.'),
    type_code: z.string().describe('Normattiva type code of the enacting act.'),
    enacted_on: z.string().describe('Enactment date of the act establishing the code.'),
    number: z.string().optional().describe('Annual number of the enacting act, if any.'),
    annex: z
      .int()
      .optional()
      .describe(
        'Position of the code among the act attachments, to pass as annex. It can differ from the printed number.',
      ),
  })
  .describe('One code abbreviation and its enacting act locator.');
let cache: { expires: number; collections: z.infer<typeof collection>[] } | undefined;
async function collections(signal: AbortSignal) {
  if (cache && Date.now() < cache.expires) return cache.collections;
  const rows = await getNormattivaClient().collections(signal);
  const groups = new Map<string, z.infer<typeof variant>[]>();
  for (const row of rows) {
    const variants = groups.get(row.nomeCollezione) ?? [];
    variants.push({
      mode: row.formatoCollezione,
      ...(row.descrizioneFormatoCollezione ? { label: row.descrizioneFormatoCollezione } : {}),
      ...(row.numeroAtti != null ? { act_count: row.numeroAtti } : {}),
      ...(row.dataCreazione ? { snapshot_date: row.dataCreazione } : {}),
    });
    groups.set(row.nomeCollezione, variants);
  }
  const grouped = Array.from(groups, ([name, variants]) => ({ name, variants }));
  cache = { expires: Date.now() + 86_400_000, collections: grouped };
  return grouped;
}
export const listReferenceTool = tool('italylaw_list_reference', {
  title: 'Look up Italian legislation reference data',
  description:
    'Look up Italian act types and code abbreviations, Normattiva identifier and date syntax, coverage, error codes, and bulk collections. Only the collections section requires a network read.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.strictObject({
    topic: topics
      .default('all')
      .describe(
        'Use act_types for type and status filters, identifiers for selector syntax, codes for abbreviations, collections for bulk data, coverage for scope and numbering, errors for recovery, or all for every section.',
      ),
  }),
  output: z.object({
    topic: topics.describe('Selected section.'),
    act_types: z.array(actType).optional().describe('Official type codes and verified URN tokens.'),
    status_classes: z.array(z.string()).optional().describe('Normattiva status codes and labels.'),
    codes: z
      .array(codeAlias)
      .optional()
      .describe('Code abbreviations and their publication locators.'),
    identifiers: z.array(z.string()).optional().describe('URN, ELI and legal-text syntax.'),
    coverage: z.string().optional().describe('Source coverage and numbering.'),
    errors: z.array(z.string()).optional().describe('Upstream statuses and recovery.'),
    collections: z
      .array(collection)
      .optional()
      .describe('Named bulk collections when requested and available.'),
    notices: z.array(z.string()).describe('Availability of requested sections.'),
    source: sourceSchema.describe('Normattiva attribution and usage notice.'),
  }),
  errors: [
    {
      reason: 'unexpected_upstream_response',
      code: JsonRpcErrorCode.SerializationError,
      when: 'Normattiva returned invalid bulk collection data.',
      recovery: 'Retry topic collections or choose an offline reference topic.',
      thrownBy: 'service',
    },
    {
      reason: 'upstream_rejected',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'Normattiva rejected the bulk collection request.',
      recovery: 'Choose an offline topic such as act_types or identifiers for reference data.',
      thrownBy: 'service',
    },
  ],
  async handler({ topic }, ctx) {
    const wants = (section: z.infer<typeof topics>) => topic === 'all' || topic === section;
    const notices: string[] = [];
    let collectionRows: z.infer<typeof collection>[] | undefined;
    if (wants('collections')) {
      try {
        collectionRows = await collections(ctx.signal);
      } catch (error) {
        ctx.signal.throwIfAborted();
        if (
          !(error instanceof McpError) ||
          ![
            JsonRpcErrorCode.RateLimited,
            JsonRpcErrorCode.ServiceUnavailable,
            JsonRpcErrorCode.Timeout,
          ].includes(error.code) ||
          error.data?.reason === 'upstream_rejected'
        )
          throw error;
        notices.push(
          'Normattiva collections are temporarily unavailable. Retry topic collections.',
        );
      }
    }
    return {
      topic,
      ...(wants('act_types')
        ? {
            act_types: [...ACT_TYPES],
            status_classes: ['1: unamended', '2: amended', '3: repealed'],
          }
        : {}),
      ...(wants('codes') ? { codes: [...CODE_ALIASES] } : {}),
      ...(wants('identifiers')
        ? {
            identifiers: [
              'URN example: urn:nir:stato:legge:1990-08-07;241~art3bis!vig=2005-01-01. Insert :2 before ~art for annex 2, counting annexes in the order Normattiva publishes the attachments; @originale selects the original version, and an empty !vig= leaves the version unselected.',
              'ELI /eli/id/YYYY/MM/DD/CODICE/CONSOLIDATED (or /ORIGINAL) on Normattiva and /eli/id/YYYY/MM/DD/CODICE/sg on Gazzetta Ufficiale combine the GU publication date with the codice redazionale. The same two fields identify a publication even when its URN is ambiguous.',
              'Normattiva and Gazzetta Ufficiale detail URLs (such as caricaDettaglioAtto) carrying atto.dataPubblicazioneGazzetta and atto.codiceRedazionale are parsed without fetching. On Normattiva links, tipoDettaglio=originario selects the original text and dataVigenza=DD/MM/YYYY selects a date (originario wins when both appear); Gazzetta Ufficiale links select no version.',
              'Article (articolo), paragraph (comma) and letter (lettera) selectors preserve Italian numbering, including Latin suffixes from bis through tricies (including nonies, quindecies, sexdecies, duodevicies, undevicies, and vicies-semel), and positive decimals on article and suffix selectors (such as 518.1 or 416-bis.1). Double parentheses ((…)) mark amended text.',
              'In structured selectors, annex is the 1-based attachment position published by Normattiva. In text citations, allegato N translates where a printed-annex offset is recorded (D.Lgs. 104/2010 shifts by +1) and otherwise stays position N with a notice. For an annex without numbered articles, pass article "1" (with an optional suffix, such as septies for Allegato II-septies) and omit comma and letter.',
            ],
          }
        : {}),
      ...(wants('coverage')
        ? {
            coverage:
              'Numbered Italian state acts, including codes and the Constitution. Regional law and case law are outside Normattiva. Ordinary acts share an annual number series across act types; constitutional laws have a separate series.',
          }
        : {}),
      ...(wants('errors')
        ? {
            errors: [
              '1003: check the URN syntax.',
              '1204: restart the export with the act identifier.',
              '1501: shorten the change window. 1502: narrow the window to reduce the number of acts; a single day over the limit cannot be narrowed, so leave that day out of the window. 1503: check the start and end dates.',
              '503 or 529: Normattiva is busy. Retry the export after the indicated interval.',
            ],
          }
        : {}),
      ...(collectionRows ? { collections: collectionRows } : {}),
      notices,
      source: SOURCE,
    };
  },
});
