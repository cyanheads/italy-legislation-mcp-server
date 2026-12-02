/** @fileoverview Follow changes in the consolidated text of Italian state acts. */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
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
    'List observed changes to consolidated Italian state acts within an inclusive Rome-date window, newest first. Omit both dates for today and the six preceding days. Each row gives one act and change date with reported modifiers and Gazzetta notice codes. Use italylaw_list_versions for the lifecycle of a particular act.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.strictObject({
    from: isoDateSchema
      .optional()
      .describe('First change date, inclusive. Supply together with to.'),
    to: isoDateSchema
      .optional()
      .describe('Last change date, inclusive. Supply together with from.'),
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
    changes: z.array(change).describe('Observed act and change-date pairs on this page.'),
    total: z.int().describe('Number of distinct act and change-date pairs.'),
    limit: z.int().describe('Requested page size.'),
    offset: z.int().describe('Starting offset.'),
    next_offset: z.int().optional().describe('Offset for the next page, if any.'),
    notices: z.array(z.string()).describe('Change and modifier availability.'),
    source: sourceSchema.describe('Source attribution and usage notice.'),
  }),
  errors: [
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
      when: 'One day reaches the upstream change-feed capacity.',
      recovery: 'Consult italylaw_list_versions for a specific act on this day.',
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
