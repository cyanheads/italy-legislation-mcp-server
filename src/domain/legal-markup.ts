/**
 * @fileoverview Shared rendering of inline legal markup and source links.
 * @module domain/legal-markup
 */

import { aknReferenceUrl } from './akn-uri.js';

const normattiva = 'https://www.normattiva.it';

/** Render source whitespace without interpreting legal text as Markdown syntax. */
export function markupText(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .replace(/[\\[\]*_`]/g, '\\$&')
    .replace(/</g, '&lt;');
}

/**
 * Preserve link destinations and formatting across AKN and HTML. An `/akn/` href is an Akoma Ntoso
 * identifier rather than a Normattiva web route: a verified state act links through the URN
 * resolver, and every other AKN reference renders its label alone.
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
    if (tag !== 'img' && uri.startsWith('/akn/')) {
      const resolver = aknReferenceUrl(uri);
      return resolver ? preserveEdges(text, `[${text.trim() || resolver}](<${resolver}>)`) : text;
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
