/** src/domain/celex.ts — Extract EU instrument citations from official Italian titles. */
import type { EuReference } from './contracts.js';

const instrument =
  /\b(direttiv[ae]|regolament[oi]|decision[ei]\s+quadro)(?:\s+(?:delegat[aoei]|di esecuzione))?\s+/gi;
const issuer = 'UE|CE|CEE|CEEA|Euratom';
const citation = String.raw`(?:\((?<prefix>(?:UE|CE),\s*Euratom|Euratom,\s*(?:CE|UE)|${issuer})\)\s*)?(?<marker>n(?:umero)?\.?[ \t]*)?(?<first>\d{1,8})\s*/\s*(?<second>\d{1,8})(?:\s*/\s*(?<postfix>${issuer}|GAI))?(?![\w/]|[ \t]*/)`;
const initialCitation = new RegExp(`^${citation}`, 'i');
const listContinuation = new RegExp(
  String.raw`(?:,\s*(?:e\s+)?|\be\s+)(?<label>${citation})|[;.!?]|\b(?:legg[ei]|decret[oi]|ordinanz[ae])\b`,
  'gi',
);

const celexType = {
  directive: 'L',
  regulation: 'R',
  framework_decision: 'F',
} satisfies Record<EuReference['kind'], string>;
const fullYear = /^(19[5-9]\d|20\d\d)$/;
const twentiethCenturySuffix = /^(?:5[89]|[6-9]\d)$/;
const modernIssuer = /^(?:UE|UE, Euratom|Euratom, UE)$/i;
const legacyIssuer = /^(?:CE|CEE|CEEA|Euratom|CE, Euratom|Euratom, CE)$/i;

function reference(
  kind: EuReference['kind'],
  groups: Record<string, string | undefined>,
  label: string,
  sharedPrefix?: string,
): EuReference | undefined {
  const { marker, first, second, postfix } = groups;
  const prefix = (groups.prefix ?? sharedPrefix)?.replace(/,\s*/g, ', ');
  if (!first || !second) return undefined;
  const gai = /^GAI$/i.test(postfix ?? '');
  if (kind === 'framework_decision' ? !gai || prefix : gai || (!prefix && !postfix))
    return undefined;

  const modern = modernIssuer.test(prefix ?? '') && !postfix;
  const firstIsYear = fullYear.test(first);
  const ambiguousOrder =
    kind === 'regulation' && modern && marker && firstIsYear && fullYear.test(second);
  const yearFirst = kind !== 'regulation' || (modern && (!marker || firstIsYear));
  const [citedYear, serial] = yearFirst ? [first, second] : [second, first];
  // Pre-harmonization directives and regulations use opposite orders for abbreviated years.
  const legacy =
    kind === 'directive'
      ? !prefix && !marker && /^(?:CE|CEE|Euratom)$/i.test(postfix ?? '')
      : kind === 'regulation' && legacyIssuer.test(prefix ?? '');
  const year = legacy && twentiethCenturySuffix.test(citedYear) ? `19${citedYear}` : citedYear;
  const celex =
    !ambiguousOrder && fullYear.test(year) && /^\d{1,4}$/.test(serial) && Number(serial) !== 0
      ? `3${year}${celexType[kind]}${serial.padStart(4, '0')}`
      : undefined;
  return { kind, label, number: `${first}/${second}`, ...(celex ? { celex } : {}) };
}

/** Preserve title order and deduplicate instruments with a shared CELEX identity. */
export function extractEuReferences(title: string): EuReference[] {
  const references: EuReference[] = [];
  const seen = new Set<string>();
  const append = (entry: EuReference | undefined) => {
    if (!entry || (entry.celex && seen.has(entry.celex))) return;
    references.push(entry);
    if (entry.celex) seen.add(entry.celex);
  };

  const heads = [...title.matchAll(instrument)];
  for (const [index, head] of heads.entries()) {
    const name = head[1]?.toLowerCase() ?? '';
    const kind = name.startsWith('direttiv')
      ? 'directive'
      : name.startsWith('regolament')
        ? 'regulation'
        : 'framework_decision';
    const rest = title.slice(head.index + head[0].length, heads[index + 1]?.index);
    const first = initialCitation.exec(rest);
    if (!first?.groups) continue;
    const entry = reference(kind, first.groups, head[0] + first[0]);
    append(entry);
    if (!entry || !/^(?:direttive|regolamenti|decisioni\b)/.test(name)) continue;

    // Further list items can follow a subject clause, but must then carry their own EU marker.
    const remaining = rest.slice(first[0].length);
    let previousEnd = 0;
    let sharedPrefix = first.groups.prefix;
    for (const item of remaining.matchAll(listContinuation)) {
      const groups = item.groups;
      if (!groups?.label) break;
      const contiguous = remaining.slice(previousEnd, item.index).trim() === '';
      const inherited = contiguous && !groups.postfix ? sharedPrefix : undefined;
      const itemReference = reference(kind, groups, groups.label, inherited);
      append(itemReference);
      previousEnd = item.index + item[0].length;
      sharedPrefix = itemReference ? (groups.prefix ?? inherited) : undefined;
    }
  }
  return references;
}
