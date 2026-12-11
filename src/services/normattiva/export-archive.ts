/**
 * @fileoverview Read one verified current expression from a Normattiva archive.
 * @module services/normattiva/export-archive
 */

import { Buffer } from 'node:buffer';
import { addAbortSignal } from 'node:stream';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { type Entry, fromBufferPromise } from 'yauzl';
import { type AknDocument, parseAkn } from '../../domain/akn.js';
import { type ActCoordinates, isoDateSchema } from '../../domain/contracts.js';
import { unsafeExport } from './normattiva-transport.js';

const maxXmlBytes = 16 * 1024 * 1024;
const maxEntries = 4096;
const entryPattern =
  /(?:^|\/)(\d{4}-\d{2}-\d{2})_([a-z\d]+)_VIGENZA_(\d{4}-\d{2}-\d{2})_V\d+\.xml$/i;

/** A validated current expression and the export's evidenced extraction day. */
export interface ExportArchive {
  document: AknDocument;
  extracted_on: string;
  sizeBytes: number;
}

function mismatch(): McpError {
  return new McpError(
    JsonRpcErrorCode.SerializationError,
    'The export did not contain one expression for the requested Gazzetta Ufficiale publication.',
    {
      reason: 'export_identity_mismatch',
    },
  );
}

/** Inspect archive names without extracting files. Read only the exact GU publication entry. */
export async function readExportArchive(
  bytes: Uint8Array,
  coordinates: ActCoordinates,
  today: string,
  signal: AbortSignal,
): Promise<ExportArchive> {
  try {
    signal.throwIfAborted();
    const zip = await fromBufferPromise(
      Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength),
      {
        autoClose: false,
        lazyEntries: true,
        validateEntrySizes: true,
        strictFileNames: true,
      },
    );
    try {
      if (zip.entryCount > maxEntries) throw unsafeExport();
      let selected: { entry: Entry; extracted_on: string } | undefined;
      for await (const entry of zip.eachEntry()) {
        signal.throwIfAborted();
        if (
          entry.isEncrypted() ||
          [...entry.fileName].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
        )
          throw unsafeExport();
        const unixFileType = (entry.externalFileAttributes >>> 28) & 0xf;
        if (unixFileType && unixFileType !== 4 && unixFileType !== 8) throw unsafeExport();
        const match = entryPattern.exec(entry.fileName);
        if (
          match?.[1] !== coordinates.data_gu ||
          match[2]?.toUpperCase() !== coordinates.codice_redazionale
        )
          continue;
        if (selected) throw mismatch();
        const day = isoDateSchema.safeParse(match[3]);
        if (
          !day.success ||
          day.data > today ||
          entry.uncompressedSize > maxXmlBytes ||
          !entry.canDecodeFileData()
        )
          throw unsafeExport();
        selected = { entry, extracted_on: day.data };
      }
      if (!selected) throw mismatch();
      const local = await zip.readLocalFileHeaderPromise(selected.entry);
      if (!local.fileName.equals(selected.entry.fileNameRaw)) throw unsafeExport();
      const decoder = new TextDecoder('utf-8', { fatal: true });
      const stream = addAbortSignal(signal, await zip.openReadStreamPromise(selected.entry));
      const chunks: string[] = [];
      let sizeBytes = 0;
      for await (const chunk of stream) {
        const part: unknown = chunk;
        if (!Buffer.isBuffer(part)) throw unsafeExport();
        sizeBytes += part.byteLength;
        if (sizeBytes > maxXmlBytes) throw unsafeExport();
        chunks.push(decoder.decode(part, { stream: true }));
      }
      chunks.push(decoder.decode());
      signal.throwIfAborted();
      const document = parseAkn(chunks.join(''));
      if (
        document.identity.codice_redazionale !== coordinates.codice_redazionale ||
        document.identity.data_gu !== coordinates.data_gu ||
        document.expression_mode === 'original'
      )
        throw mismatch();
      /**
       * An unamended original published in vacatio legis carries its entry into force as the
       * expression date. Any other export dated after its extraction is not the current text.
       */
      if (document.expression_date > selected.extracted_on && !document.unamended_original)
        throw unsafeExport();
      return { document, extracted_on: selected.extracted_on, sizeBytes };
    } finally {
      zip.close();
    }
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof McpError) throw error;
    throw unsafeExport();
  }
}
