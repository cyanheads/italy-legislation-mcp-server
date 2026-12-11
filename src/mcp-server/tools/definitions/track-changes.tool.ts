/** @fileoverview Follow changes in the consolidated text of Italian state acts. */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  actRefSchema,
  isoDateSchema,
  sourceSchema,
  verifiedActIdentitySchema,
} from '../../../domain/contracts.js';
import { trackChanges } from '../../../services/normattiva/track-changes.js';

const modifier = z
  .object({
    codice_redazionale: z
      .string()
      .describe('Raw Gazzetta act or notice code reported by Normattiva.'),
    resolution: z
      .enum(['resolved', 'unresolved', 'notice_code', 'temporarily_unavailable'])
      .describe(
        'Whether the code identifies a resolved act, has no verified match, identifies a notice, or could not be checked this time.',
      ),
    act: verifiedActIdentitySchema
      .optional()
      .describe('Publication identity for a resolved modifying act.'),
  })
  .describe('One modifying act or notice code.');
const change = z
  .object({
    act: verifiedActIdentitySchema,
    last_modified: isoDateSchema.describe('Consolidated-text change date reported by Normattiva.'),
    modifiers: z.array(modifier).describe('Modifier codes reported for this act and change date.'),
  })
  .describe('One act and its observed consolidated-text change date.');
export const trackChangesTool = tool('italylaw_track_changes', {
  title: 'Track changes to Italian acts',
  description:
    'List observed changes to consolidated Italian state acts within an inclusive Rome-date window, newest first. Omit both dates for today and the six preceding days. Each row gives one act and change date with reported modifiers and Gazzetta notice codes. To find changes reported for one modifier, pass modified_by and start the window at its Gazzetta Ufficiale publication date; filtered calls scan active change dates so later amendments do not hide earlier ones, and wide windows that hit change_window_too_expensive can be split into smaller ranges. Use italylaw_list_versions for the lifecycle of a particular act.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.strictObject({
    from: isoDateSchema
      .optional()
      .describe('First change date, inclusive. Supply together with to.'),
    to: isoDateSchema
      .optional()
      .describe('Last change date, inclusive. Supply together with from.'),
    modified_by: actRefSchema
      .optional()
      .describe(
        'Act reference for the modifying publication reported by Normattiva. Filtered windows scan each active change date from its Gazzetta Ufficiale publication date onward; split wide windows if change_window_too_expensive occurs.',
      ),
    limit: z
      .int()
      .positive()
      .default(25)
      .describe('Maximum number of act and change-date pairs per page.'),
    offset: z.int().nonnegative().default(0).describe('Zero-based starting offset.'),
  }),
  output: z.object({
    from: isoDateSchema.describe('Inclusive first day.'),
    to: isoDateSchema.describe('Inclusive last day.'),
    modified_by: verifiedActIdentitySchema
      .optional()
      .describe('Verified modifying publication used to filter this window, when requested.'),
    changes: z.array(change).describe('Observed act and change-date pairs on this page.'),
    total: z.int().describe('Number of matching act and change-date pairs before pagination.'),
    limit: z.int().describe('Requested page size.'),
    offset: z.int().describe('Starting offset.'),
    next_offset: z.int().optional().describe('Offset for the next page, if any.'),
    notices: z.array(z.string()).describe('Change and modifier availability.'),
    source: sourceSchema.describe('Source attribution and usage notice.'),
  }),
  errors: [
    {
      reason: 'ambiguous_modifier',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Several publications match the modifying act reference.',
      recovery: 'Retry with the codice_redazionale and data_gu of one candidate.',
      thrownBy: 'service',
    },
    {
      reason: 'modifier_type_mismatch',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The modifying act cited a different act type than the verified publication for that number and year.',
      recovery:
        'Verify the cited act type against the returned candidates and retry with the matching codice_redazionale and data_gu.',
      thrownBy: 'service',
    },
    {
      reason: 'modifier_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'The modifying act reference could not be verified.',
      recovery:
        'Use italylaw_lookup_citation to verify the modifying publication and retry with its GU coordinates.',
      thrownBy: 'service',
    },
    {
      reason: 'modifier_resolution_too_expensive',
      code: JsonRpcErrorCode.Timeout,
      when: 'Resolving the modifying act used the call deadline.',
      recovery: 'Retry with exact GU coordinates for the modifying act.',
      thrownBy: 'service',
    },
    {
      reason: 'upstream_rate_limited',
      code: JsonRpcErrorCode.RateLimited,
      when: 'Normattiva has asked the client to slow down.',
      recovery: 'Wait for the retry interval before repeating the same call.',
      thrownBy: 'service',
      retryable: true,
    },
    {
      reason: 'upstream_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'Normattiva could not complete a request within its retry budget.',
      recovery: 'Wait briefly and repeat the same call.',
      thrownBy: 'service',
      retryable: true,
    },
    {
      reason: 'unexpected_upstream_response',
      code: JsonRpcErrorCode.SerializationError,
      when: 'Normattiva returned invalid change or modifier data.',
      recovery: 'Retry the change window or use italylaw_list_versions for a known act.',
      thrownBy: 'service',
    },
    {
      reason: 'upstream_rejected',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'Normattiva rejected a change or modifier request.',
      recovery: 'Try a shorter change window or use italylaw_list_versions for a known act.',
      thrownBy: 'service',
    },
    {
      reason: 'invalid_selection',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Dates or selectors conflict or form an impossible calendar date.',
      recovery: 'Check the dates and selectors and repeat the call.',
      thrownBy: 'service',
    },
    {
      reason: 'change_window_overflow',
      code: JsonRpcErrorCode.ValidationError,
      when: 'One day in the window, named in the error, reaches the change-feed capacity, and a single day cannot be read in parts.',
      recovery:
        'Rerun with windows that skip the named day, or use italylaw_list_versions for the lifecycle of a known act.',
      thrownBy: 'service',
    },
    {
      reason: 'change_window_too_expensive',
      code: JsonRpcErrorCode.Timeout,
      when: 'The entire date range could not be read within the call deadline.',
      recovery: 'Split the dates into smaller windows and repeat each call.',
      thrownBy: 'service',
    },
  ],
  handler: (input, ctx) => trackChanges(input, ctx.signal),
});
