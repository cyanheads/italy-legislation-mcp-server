/** @fileoverview Build the search filters that select one act for a Normattiva AKN export. */

import type { VerifiedActIdentity } from '../../domain/contracts.js';
import { ACT_TYPES, isConstitution } from '../../domain/reference.js';
import type { NormattivaExportFilters } from './normattiva-dto.js';

/**
 * Filters naming exactly this act by type, enactment date and number, or undefined when it lacks one
 * of them and no export can be requested. The Constitution is the only act its type alone selects.
 */
export function exportFilters(act: VerifiedActIdentity): NormattivaExportFilters | undefined {
  const typeCode =
    act.type_code ??
    ACT_TYPES.find((kind) => kind.label.toLowerCase() === act.type.toLowerCase())?.code;
  if (!typeCode) return undefined;
  const filtriMap = { codice_tipo_provvedimento: typeCode };
  if (isConstitution(typeCode, act)) return { filtriMap };
  const number = act.number && /^\d+$/.test(act.number) ? Number(act.number) : undefined;
  if (!act.enacted_on || !number || !Number.isSafeInteger(number)) return undefined;
  const [year = 0, month = 0, day = 0] = act.enacted_on.split('-').map(Number);
  return {
    filtriMap,
    annoProvvedimento: year,
    meseProvvedimento: month,
    giornoProvvedimento: day,
    numeroProvvedimento: number,
  };
}
