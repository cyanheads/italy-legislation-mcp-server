/**
 * @fileoverview Read the outline or text of one current state act.
 * @module mcp-server/tools/definitions/get-act
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { outlineLegalText, renderLegalText, selectPart } from '../../../domain/legal-text.js';
import { getExport } from '../../../services/normattiva/export-service.js';
import {
  exportDates,
  exportInputFields,
  exportOutputFields,
  exportOwner,
} from '../export-schemas.js';

const legalLabel = z
  .string()
  .describe(
    'Printed label. For a chapter numbered with a dash, use the heading, then the source ID, then "chapter".',
  );

const outlineNode = z
  .strictObject({
    kind: z.string().describe('Structural level of the act or attachment.'),
    label: legalLabel,
    heading: z.string().optional().describe('Printed heading where present.'),
    path: z.string().describe('Exact path to pass as part.'),
    first_article: z.string().optional().describe('First article label within this section.'),
    last_article: z.string().optional().describe('Last article label within this section.'),
    children_omitted: z
      .int()
      .positive()
      .optional()
      .describe(
        'Direct outline children hidden by depth. Pass this path as part with outline: true to expand it.',
      ),
    get children(): z.ZodOptional<z.ZodArray<typeof outlineNode>> {
      return z
        .array(outlineNode)
        .optional()
        .describe('Nested sections and articles in publication order.');
    },
  })
  .describe('One section, article, or attachment in the act outline.');

/** Return an outline or select complete current legal text from a verified export. */
export const getActTool = tool('italylaw_get_act', {
  title: 'Read current Italian acts',
  description:
    'Read the current consolidated act as an outline or as complete text for a selected part. Omit part for the whole outline. Use an exact outline path, an unambiguous article or section, Preambolo, or an allegato as part. For a historical article use italylaw_get_provision. Pending export tokens also work with italylaw_list_versions.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.strictObject({
    ...exportInputFields,
    part: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe(
        'Exact outline path or unambiguous Italian section, article, preamble, or annex label. Defaults to the article embedded in act when present (comma and letter are not narrowed). When act names a verified code annex, article selectors scope to that code rather than the approving decree. Omit to outline the act.',
      ),
    outline: z
      .boolean()
      .optional()
      .describe('Return the selected part as an outline instead of legal text.'),
    depth: z
      .int()
      .positive()
      .optional()
      .describe(
        'Maximum outline levels, starting at 1 for the returned top level or selected part. Omit for the full outline. Ignored when returning text.',
      ),
  }),
  output: z.strictObject({
    ...exportOutputFields,
    status: z
      .enum(['ready', 'pending', 'busy', 'part_not_found', 'not_found', 'ambiguous'])
      .describe(
        'Ready for an outline or text, pending or busy for export continuation, part_not_found for a missing or ambiguous part, or not_found or ambiguous for act resolution.',
      ),
    version_count: z
      .int()
      .nonnegative()
      .optional()
      .describe('Number of dated lifecycle events in the export.'),
    requested_part: z
      .string()
      .optional()
      .describe('Part selector that could not be resolved uniquely.'),
    candidate_paths: z
      .array(z.string())
      .optional()
      .describe(
        'Exact outline paths for an ambiguous part selector, or near-matching attachment articles and annex labels on part_not_found.',
      ),
    outline: z
      .array(outlineNode)
      .optional()
      .describe('Recursive act outline in publication order.'),
    part: z
      .strictObject({
        path: z.string().describe('Exact outline path for this selection.'),
        label: legalLabel,
        heading: z.string().optional().describe('Printed heading where present.'),
        text_markdown: z
          .string()
          .describe('Complete selected legal text with formatting and citations.'),
      })
      .optional()
      .describe('Text and address of the selected section.'),
  }),
  errors: [
    {
      reason: 'invalid_selection',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Both selectors were supplied, neither was supplied, or the act cannot identify a single export.',
      recovery:
        'Pass either job_token or act. Use italylaw_lookup_citation to verify the act identifier.',
      thrownBy: 'service',
    },
    {
      reason: 'upstream_rate_limited',
      code: JsonRpcErrorCode.RateLimited,
      when: 'Normattiva asks the client to slow down.',
      recovery: 'Wait for the indicated retry interval before calling the same tool again.',
      retryable: true,
      thrownBy: 'service',
    },
    {
      reason: 'upstream_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'Normattiva could not complete the operation within the call budget.',
      recovery: 'Wait briefly and retry the same tool with the same inputs.',
      retryable: true,
      thrownBy: 'service',
    },
    {
      reason: 'upstream_rejected',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'Normattiva rejected the request without a recognized corrective action.',
      recovery:
        'Check italylaw_list_reference for supported inputs and retry with a verified identifier.',
      thrownBy: 'service',
    },
    {
      reason: 'unexpected_upstream_response',
      code: JsonRpcErrorCode.SerializationError,
      when: 'Normattiva returned an invalid response shape.',
      recovery: 'Retry the same tool or open the official act link from italylaw_search_acts.',
      thrownBy: 'service',
    },
    {
      reason: 'expired_export_job',
      code: JsonRpcErrorCode.NotFound,
      when: 'The continuation expired or is unavailable to this caller.',
      recovery: 'Restart italylaw_get_act or italylaw_list_versions with the act identifier.',
      thrownBy: 'service',
    },
    {
      reason: 'export_failed',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'Normattiva could not prepare or confirm the export.',
      recovery:
        'Wait for the suggested delay, then restart italylaw_get_act or italylaw_list_versions with the act identifier. Use italylaw_get_provision to read specific articles.',
      thrownBy: 'service',
      retryable: true,
    },
    {
      reason: 'export_identity_mismatch',
      code: JsonRpcErrorCode.SerializationError,
      when: 'There is no unique current expression for the exact GU identity.',
      recovery:
        'Read articles directly with italylaw_get_provision (pass original: true if the act is not yet in force), or open the official Normattiva act link.',
      thrownBy: 'service',
    },
    {
      reason: 'unsafe_export',
      code: JsonRpcErrorCode.SerializationError,
      when: 'The download location, archive or XML is unsafe or unsupported.',
      recovery:
        'Read the required articles with italylaw_get_provision or open the official Normattiva act link.',
      thrownBy: 'service',
    },
  ],
  async handler(input, ctx) {
    const result = await getExport({ ...input, owner: exportOwner(ctx.auth) }, ctx.signal);
    if (result.status !== 'ready') return result;
    const { act, annex, archive, defaultPart, source } = result;
    const { document } = archive;
    const ready = {
      status: 'ready' as const,
      act,
      source,
      ...exportDates(archive),
      version_count: document.versions.length,
    };
    const requestedPart = input.part ?? defaultPart;
    if (!requestedPart)
      return { ...ready, outline: outlineLegalText(document.tree, undefined, input.depth) };
    const selected = selectPart(
      document.tree,
      requestedPart,
      annex === undefined ? undefined : { annex },
    );
    if ('candidate_paths' in selected) {
      return {
        status: 'part_not_found' as const,
        act,
        source,
        requested_part: requestedPart,
        ...(selected.candidate_paths.length > 0 && { candidate_paths: selected.candidate_paths }),
        guidance:
          input.part === undefined && defaultPart !== undefined
            ? 'Pass an exact path from the outline. To view the full outline, repeat with the act without the embedded article and omit part.'
            : 'Pass an exact path from the outline. Omit part to view the full outline.',
      };
    }
    if (input.outline)
      return { ...ready, outline: outlineLegalText(document.tree, selected.path, input.depth) };
    const { node, path } = selected;
    return {
      ...ready,
      part: {
        path,
        label: node.label,
        ...(node.heading && { heading: node.heading }),
        text_markdown: renderLegalText(node),
      },
    };
  },
});
