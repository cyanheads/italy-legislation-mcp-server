/** @fileoverview Map verified upstream detail metadata to the shared act identity. */

import { serializationError } from '@cyanheads/mcp-ts-core/errors';
import { extractEuReferences } from '../../domain/celex.js';
import {
  type ActCoordinates,
  type ActIdentity,
  type ISODate,
  isoDateSchema,
} from '../../domain/contracts.js';
import {
  actUrn,
  CONSTITUTION,
  findActType,
  isConstitution,
  labelNumber,
  normattivaEli,
  normattivaUrnUrl,
} from '../../domain/reference.js';
import type { NormattivaDetailAct } from './normattiva-dto.js';

function dateFromParts(
  year: number | null | undefined,
  month: number | null | undefined,
  day: number | null | undefined,
): ISODate | undefined {
  if (year == null || month == null || day == null) return undefined;
  const parsed = isoDateSchema.safeParse(
    `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
  );
  return parsed.success ? parsed.data : undefined;
}

/** Publication day directly evidenced by detail metadata. */
export function detailPublicationDate(detail: NormattivaDetailAct): ISODate | undefined {
  const published = isoDateSchema.safeParse(detail.dataGU ?? detail.dataPubblicazioneInGazzetta);
  return (
    dateFromParts(detail.annoGU, detail.meseGU, detail.giornoGU) ??
    (published.success ? published.data : undefined)
  );
}

/** The detail API can omit the code on a request pinned to exact GU coordinates. */
export function actFromDetail(
  detail: NormattivaDetailAct,
  requested?: ActCoordinates,
): ActIdentity {
  const label = detail.titolo.trim();
  const entry =
    findActType(detail.tipoProvvedimentoCodice ?? '') ??
    findActType(detail.tipoProvvedimentoDescrizione ?? '');
  const type = detail.tipoProvvedimentoDescrizione?.trim() || entry?.label;
  if (!label || !type) {
    throw serializationError('Normattiva detail lacks its act type or label.', {
      reason: 'unexpected_upstream_response',
    });
  }
  const data_gu = detailPublicationDate(detail);
  const code = detail.codiceRedazionale?.toUpperCase();
  if (
    requested &&
    (data_gu !== requested.data_gu || (code && code !== requested.codice_redazionale))
  ) {
    throw serializationError('Normattiva detail does not match the requested GU identity.', {
      reason: 'unexpected_upstream_response',
    });
  }
  const codice_redazionale = code ?? requested?.codice_redazionale;
  const constitution =
    codice_redazionale && data_gu && isConstitution(entry?.code, { codice_redazionale, data_gu });
  const enacted_on =
    dateFromParts(detail.annoProvvedimento, detail.meseProvvedimento, detail.giornoProvvedimento) ??
    (constitution ? CONSTITUTION.enacted_on : undefined);
  const number = constitution
    ? undefined
    : detail.numeroProvvedimento && detail.numeroProvvedimento > 0
      ? String(detail.numeroProvvedimento)
      : labelNumber(label);
  const urn = actUrn(entry, enacted_on, number);
  const title = detail.sottoTitolo?.replace(/\s+/g, ' ').trim();
  const eli =
    codice_redazionale && data_gu ? normattivaEli({ codice_redazionale, data_gu }) : undefined;
  const normattiva_url = eli ?? (urn ? normattivaUrnUrl(urn) : undefined);
  return {
    type,
    label,
    ...(entry && { type_code: entry.code }),
    ...(codice_redazionale && { codice_redazionale }),
    ...(data_gu && { data_gu }),
    ...(detail.numeroGU != null && detail.numeroGU > 0 && { numero_gu: String(detail.numeroGU) }),
    ...(enacted_on && { enacted_on }),
    ...(number && { number }),
    ...(title && { title }),
    ...(urn && { urn }),
    ...(eli && { eli }),
    ...(normattiva_url && { normattiva_url }),
    eu_references: extractEuReferences(title ?? ''),
  };
}
