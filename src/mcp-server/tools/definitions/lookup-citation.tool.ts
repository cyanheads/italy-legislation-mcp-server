/** @fileoverview Resolve Italian statutory citations to exact act and provision selectors. */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { citationResolutionSchema, sourceSchema } from '../../../domain/contracts.js';
import { lookupCitations } from '../../../services/normattiva/discovery-service.js';

/** Resolve citations into identifiers accepted by act, provision and version tools. */
export const lookupCitationTool = tool('italylaw_lookup_citation', {
  title: 'Resolve Italian legislation citations',
  description:
    'Resolve Italian statutory citations, code abbreviations, URN:NIR, ELI, and Normattiva links to publication coordinates. For italylaw_get_provision, pass act_ref as act, provision as an item in provisions, and the returned date selection as as_of or original. For the current act or its lifecycle, pass act_ref to italylaw_get_act or italylaw_list_versions. Resubmit any unprocessed citations.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.strictObject({
    citations: z
      .array(
        z.string().refine((value) => value.trim().length > 0, {
          message: 'Each citation must contain text.',
        }),
      )
      .min(1)
      .max(25)
      .describe(
        'From 1 to 25 citations, for example art. 3-bis della L. 241/1990 or art. 2043 c.c.',
      ),
  }),
  output: z.strictObject({
    results: z
      .array(citationResolutionSchema)
      .describe('One resolution per processed citation, in input order.'),
    unprocessed: z
      .array(z.string())
      .describe(
        'Original citations remaining when the lookup budget expired. Resubmit these citations.',
      ),
    notices: z.array(z.string()).describe('Notes about availability and continuing the lookup.'),
    source: sourceSchema.describe('Normattiva Open Data attribution and legal notice.'),
  }),
  errors: [
    {
      reason: 'upstream_rate_limited',
      code: JsonRpcErrorCode.RateLimited,
      when: 'Normattiva declined the lookup because its rate limit was reached.',
      recovery: 'Wait for the retry interval before repeating the same call.',
      thrownBy: 'service',
      retryable: true,
    },
    {
      reason: 'upstream_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'Normattiva could not provide the necessary publication metadata within its retry budget.',
      recovery: 'Wait briefly and repeat the lookup with the same citations.',
      thrownBy: 'service',
      retryable: true,
    },
    {
      reason: 'upstream_rejected',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'Normattiva rejected a request for publication metadata.',
      recovery: 'Check italylaw_list_reference for supported identifiers and retry.',
      thrownBy: 'service',
    },
    {
      reason: 'unexpected_upstream_response',
      code: JsonRpcErrorCode.SerializationError,
      when: 'Normattiva returned invalid or inconsistent publication metadata.',
      recovery: 'Retry the lookup or try italylaw_search_acts for the official act link.',
      thrownBy: 'service',
    },
  ],
  handler: ({ citations }, ctx) => lookupCitations(citations, ctx.signal),
});
