/**
 * @fileoverview Shared rendering of inline legal markup and source links.
 * @module domain/legal-markup
 */

import { aknReferenceUrl, euRegulationUrl } from './akn-uri.js';

const normattiva = 'https://www.normattiva.it';
const normattivaHosts = new Set(['normattiva.it', 'www.normattiva.it']);
const bareYearRegulationUrn = /^urn:nir:[^:;\s]*:regolamento:(\d{4});(\d+)$/i;

/** Render source whitespace without interpreting legal text as Markdown syntax. */
export function markupText(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .replace(/[\\[\]*_`]/g, '\\$&')
    .replace(/</g, '&lt;');
}

/**
 * Preserve link destinations and formatting across AKN and HTML. An `/akn/` href links verified
 * state acts through the Normattiva URN resolver and confirmed EU directives or regulations to
 * EUR-Lex; other AKN references render their label alone. Bare-year `regolamento` links targeting
 * Normattiva `N2Ls` or bare `urn:nir:` are rewritten to EUR-Lex when confirmed by label and
 * otherwise stripped to plain text; full-date `regolamento` links stay untouched.
 */
export function markupElement(
  tag: string,
  text: string,
  attributes: { href?: string; src?: string; alt?: string; colspan?: string; rowspan?: string },
): string {
  if (tag === 'br' || tag === 'eol') return '\n';
  if (tag === 'a' || tag === 'ref' || tag === 'img') {
    const source = tag === 'img' ? attributes.src : attributes.href;
    if (!source) return text;
    const uri = source.trim();
    if (tag !== 'img') {
      const isAkn = uri.startsWith('/akn/');
      const regulation = isAkn ? undefined : bareYearRegulation(uri);
      if (isAkn || regulation) {
        const resolver = regulation
          ? euRegulationUrl(regulation.year, regulation.number, text)
          : aknReferenceUrl(uri, text);
        return resolver ? preserveEdges(text, `[${text.trim() || resolver}](<${resolver}>)`) : text;
      }
    }
    const url = safeLink(source);
    const label = tag === 'img' ? markupText(attributes.alt ?? source) : text.trim() || source;
    const link = url
      ? `${tag === 'img' ? '!' : ''}[${label}](<${url}>)`
      : `${label} (${markupText(source)})`;
    return tag === 'img' ? link : preserveEdges(text, link);
  }
  if (!text.trim() && tag !== 'td' && tag !== 'th') return text;
  switch (tag) {
    case 'em':
    case 'i':
      return preserveEdges(text, `*${text.trim()}*`);
    case 'b':
    case 'strong':
      return preserveEdges(text, `**${text.trim()}**`);
    case 'sup':
    case 'sub':
    case 'u':
    case 'del':
      return preserveEdges(text, `<${tag}>${text.trim()}</${tag}>`);
    case 'table':
    case 'caption':
    case 'li':
    case 'p':
    case 'formula':
    case 'authorialNote':
      return `\n\n${text.trim()}\n\n`;
    case 'tr':
      return `\n\n- ${text.trim()}\n\n`;
    case 'td':
    case 'th': {
      const spans = [
        attributes.colspan && `colspan=${markupText(attributes.colspan)}`,
        attributes.rowspan && `rowspan=${markupText(attributes.rowspan)}`,
      ]
        .filter(Boolean)
        .join(', ');
      return `${tag === 'th' ? ' **Header**' : ' Cell'}${spans ? ` (${spans})` : ''}: ${text.trim()} |`;
    }
    default:
      return text;
  }
}

function decodeOnce(value: string): string | undefined {
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
}

function extractRegulationUrn(uri: string): string | undefined {
  if (/^urn:nir:/i.test(uri)) return uri;
  if (!uri.startsWith('/') && !/^https?:\/\//i.test(uri)) return undefined;
  const url = URL.parse(uri, normattiva);
  if (
    !url ||
    (url.protocol !== 'http:' && url.protocol !== 'https:') ||
    !normattivaHosts.has(url.hostname) ||
    url.port ||
    url.username ||
    url.password ||
    !url.search
  ) {
    return undefined;
  }
  return decodeOnce(url.pathname)?.toLowerCase() === '/uri-res/n2ls'
    ? decodeOnce(url.search.slice(1))
    : undefined;
}

function bareYearRegulation(uri: string): { year: string; number: string } | undefined {
  const urn = extractRegulationUrn(uri);
  if (!urn) return undefined;
  const cut = urn.search(/[~#!]/);
  const match = bareYearRegulationUrn.exec(cut === -1 ? urn : urn.slice(0, cut));
  return match?.[1] && match[2] ? { year: match[1], number: match[2] } : undefined;
}

/** Keep the source's leading and trailing whitespace; trim uses the same set as `\s`. */
function preserveEdges(source: string, replacement: string): string {
  const leading = source.length - source.trimStart().length;
  return source.slice(0, leading) + replacement + source.slice(source.trimEnd().length);
}

function safeLink(source: string): string | undefined {
  const url = URL.parse(source, normattiva);
  if (!url || !['http:', 'https:', 'urn:'].includes(url.protocol) || url.username || url.password) {
    return undefined;
  }
  if (/^[a-z][a-z\d+.-]*:/i.test(source)) {
    return source.replace(/[<>\s]/g, encodeURIComponent);
  }
  return url.href;
}
