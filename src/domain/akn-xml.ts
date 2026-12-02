/**
 * @fileoverview Strict ordered XML reader for Akoma Ntoso documents.
 * @module domain/akn-xml
 */

import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { SaxesParser, type SaxesTagNS } from 'saxes';

/** Akoma Ntoso 3.0 core vocabulary namespace. */
export const AKN_NAMESPACE = 'http://docs.oasis-open.org/legaldocml/ns/akn/3.0';

/** XML nodes retain namespace-local names, qualified attributes, and mixed-content order. */
export interface XmlElement {
  children: (XmlElement | string)[];
  tag: SaxesTagNS;
}

/** Classify invalid or unsafe XML without exposing the source in the error. */
export function unsafeXml(): McpError {
  return new McpError(
    JsonRpcErrorCode.SerializationError,
    'Normattiva returned an invalid or unsafe Akoma Ntoso document.',
    {
      reason: 'unsafe_export',
    },
  );
}

/** Parse only well-formed UTF-8 XML without DTDs or custom entities. */
export function readAknXml(xml: string): XmlElement {
  const parser = new SaxesParser({ xmlns: true });
  const stack: XmlElement[] = [];
  let root: XmlElement | undefined;
  parser.on('error', () => {
    throw unsafeXml();
  });
  parser.on('doctype', () => {
    throw unsafeXml();
  });
  parser.on('xmldecl', (declaration) => {
    if (declaration.encoding && !/^utf-8$/i.test(declaration.encoding)) throw unsafeXml();
  });
  parser.on('opentag', (tag) => {
    // The parsed tree is also traversed recursively. Bound depth before building it.
    if (stack.length >= 256) throw unsafeXml();
    const element: XmlElement = { tag, children: [] };
    const parent = stack.at(-1);
    if (parent) parent.children.push(element);
    else root = element;
    stack.push(element);
  });
  parser.on('closetag', () => {
    stack.pop();
  });
  const addText = (text: string) => {
    stack.at(-1)?.children.push(text);
  };
  parser.on('text', addText);
  parser.on('cdata', addText);
  parser.write(xml).close();
  if (root?.tag.local !== 'akomaNtoso' || root.tag.uri !== AKN_NAMESPACE) throw unsafeXml();
  return root;
}

/** Read an unqualified attribute. */
export function attr(node: XmlElement | undefined, key: string): string | undefined {
  return node?.tag.attributes[key]?.value;
}

/** Direct children in the core vocabulary, optionally filtered by local name. */
export function children(node: XmlElement | undefined, name?: string): XmlElement[] {
  return (
    node?.children.filter(
      (child): child is XmlElement =>
        typeof child !== 'string' &&
        child.tag.uri === AKN_NAMESPACE &&
        (!name || child.tag.local === name),
    ) ?? []
  );
}

/** First matching direct child in the core vocabulary. */
export function child(node: XmlElement | undefined, name: string): XmlElement | undefined {
  return children(node, name)[0];
}

/** Collapse source indentation in a displayed label or heading. */
export function plainText(node: XmlElement | undefined): string {
  return (
    node?.children
      .map((child) => (typeof child === 'string' ? child : plainText(child)))
      .join('') ?? ''
  );
}
