/** src/domain/celex.ts — Extract EU directive and regulation citations from official Italian titles. */
import type { EuReference } from './contracts.js';

const euCitation =
  /\b(direttiva|regolamento)\s+(?:\((UE|CE|CEE|CEEA|Euratom|UE,\s*Euratom|CE,\s*Euratom)\)\s*)?(?:(n(?:umero)?\.?)[ \t]*)?(\d{1,8})\s*\/\s*(\d{1,8})(?:\s*\/\s*(UE|CE|CEE|CEEA|Euratom))?\b/gi;

function celexNumber(
  kind: EuReference['kind'],
  first: string,
  second: string,
  marker: string | undefined,
  prefix: string | undefined,
  postfix: string | undefined,
): string | undefined {
  const yearFirst = kind === 'directive' || (prefix?.toUpperCase() === 'UE' && !marker && !postfix);
  const [citedYear, number] = yearFirst ? [first, second] : [second, first];
  // Legacy forms carry a twentieth-century two-digit year: directive YY/serial/CE or CEE, and regulation (CEE|CE|CEEA) n. serial/YY.
  const legacy =
    kind === 'directive'
      ? !prefix && !marker && /^(?:CE|CEE)$/i.test(postfix ?? '')
      : /^(?:CE|CEE|CEEA)$/i.test(prefix ?? '');
  const year = legacy && /^(?:5[89]|[6-9]\d)$/.test(citedYear) ? `19${citedYear}` : citedYear;
  if (!/^(19[5-9]\d|20\d\d)$/.test(year) || !/^\d{1,4}$/.test(number) || Number(number) === 0)
    return undefined;
  return `3${year}${kind === 'directive' ? 'L' : 'R'}${number.padStart(4, '0')}`;
}

/** Preserve explicit EU references in title order and derive CELEX only for clear numbering. */
export function extractEuReferences(title: string): EuReference[] {
  const references: EuReference[] = [];
  for (const match of title.matchAll(euCitation)) {
    const [label, instrument, prefix, marker, first, second, postfix] = match;
    if ((!prefix && !postfix) || !first || !second) continue;
    const kind = instrument?.toLowerCase() === 'direttiva' ? 'directive' : 'regulation';
    const celex = celexNumber(kind, first, second, marker, prefix, postfix);
    references.push({ kind, number: `${first}/${second}`, label, ...(celex ? { celex } : {}) });
  }
  return references;
}
