/**
 * @fileoverview Read dated AKN lifecycle events, their linked acts, and bills.
 * @module domain/akn-lifecycle
 */

import { attr, child, children, unsafeXml, type XmlElement } from './akn-xml.js';
import { isoDateSchema } from './contracts.js';

interface VersionSource {
  date?: string;
  issuer?: string;
  number?: string;
  type?: string;
  uri: string;
  urn?: string;
}

/** A whole-act lifecycle event, in the source sequence for numbering. */
export interface AknVersion {
  event_id: string;
  number: number;
  sources: VersionSource[];
  valid_from: string;
}

/** One parliamentary bill as identified by the export. */
export interface AknBill {
  label: string;
  uri?: string;
}

const urnTypes = new Map([
  ['legge', 'legge'],
  ['decreto-legge', 'decreto.legge'],
  ['decretolegge', 'decreto.legge'],
  ['decreto_legislativo', 'decreto.legislativo'],
  ['decretolegislativo', 'decreto.legislativo'],
  ['decreto_del_presidente_della_repubblica', 'decreto.del.presidente.della.repubblica'],
  ['decretodelpresidentedellarepubblica', 'decreto.del.presidente.della.repubblica'],
  ['regio_decreto', 'regio.decreto'],
]);

function source(uri: string): VersionSource {
  const matched = /^\/akn\/it\/act\/([^/]+)\/([^/]+)\/(\d{4}-\d{2}-\d{2})\/([^/]+)(?:\/|$)/.exec(
    uri,
  );
  const [, type, issuer, date, number] = matched ?? [];
  if (!type || !issuer || !date || !number || !isoDateSchema.safeParse(date).success)
    return { uri };
  const urnType = urnTypes.get(type.toLowerCase());
  const urn =
    issuer.toLowerCase() === 'stato' && urnType && /^\d+$/.test(number)
      ? `urn:nir:stato:${urnType}:${date};${number}`
      : undefined;
  return { uri, type, issuer, date, number, ...(urn && { urn }) };
}

function links(value: string | undefined): string[] {
  return (
    value
      ?.trim()
      .split(/\s+/)
      .filter(Boolean)
      .map((link) => link.replace(/^#/, '')) ?? []
  );
}

/** Join lifecycle events to their explicit source references and retain workflow bill labels. */
export function readLifecycle(meta: XmlElement): { versions: AknVersion[]; bills: AknBill[] } {
  const references = children(child(meta, 'references'));
  const referenceById = new Map(
    references.flatMap((ref) => {
      const id = attr(ref, 'eId');
      return id ? [[id, ref] as const] : [];
    }),
  );
  const versions = children(child(meta, 'lifecycle'), 'eventRef').map(
    (event, index): AknVersion => {
      const date = isoDateSchema.safeParse(attr(event, 'date'));
      const event_id = attr(event, 'eId');
      if (!date.success || !event_id) throw unsafeXml();
      const targets = new Set([...links(attr(event, 'source')), ...links(attr(event, 'refersTo'))]);
      const directUris = [...targets].filter((target) => /^(?:\/|https?:|urn:)/i.test(target));
      const sources = references.flatMap((ref) => {
        if (ref.tag.local !== 'passiveRef' && ref.tag.local !== 'original') return [];
        const id = attr(ref, 'eId');
        const connected =
          (id && targets.has(id)) ||
          [...links(attr(ref, 'eventRef')), ...links(attr(ref, 'refersTo'))].includes(event_id);
        const uri = connected && attr(ref, 'href')?.trim();
        return uri ? [source(uri)] : [];
      });
      for (const uri of directUris) {
        if (!sources.some((item) => item.uri === uri)) sources.push(source(uri));
      }
      const declared = attr(event, 'versionNumber') ?? attr(event, 'version');
      const number =
        declared && /^\d+$/.test(declared) && Number.isSafeInteger(Number(declared))
          ? Number(declared)
          : index;
      return { number, valid_from: date.data, event_id, sources };
    },
  );

  const bills = new Map<string, AknBill>();
  for (const step of children(child(meta, 'workflow'), 'step')) {
    for (const id of links(attr(step, 'refersTo'))) {
      const reference = referenceById.get(id);
      const uri = attr(reference, 'href') || attr(step, 'href');
      if (!/^[SC]\.\s*\d+$/i.test(id) && !/(?::ddl:|scheda\.progetto\.legge)/i.test(uri ?? ''))
        continue;
      bills.set(id, {
        label: attr(reference, 'showAs') || attr(step, 'showAs') || id,
        ...(uri && { uri }),
      });
    }
  }
  for (const ref of references) {
    const uri = attr(ref, 'href');
    const id = attr(ref, 'eId');
    if (id && uri && !bills.has(id) && /(?::ddl:|scheda\.progetto\.legge)/i.test(uri)) {
      bills.set(id, { label: attr(ref, 'showAs') || id, uri });
    }
  }
  return { versions, bills: [...bills.values()] };
}
