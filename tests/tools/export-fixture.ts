/**
 * @fileoverview A minimal stored or raw-deflated ZIP containing an independently authored legal fixture.
 * @module tests/tools/export-fixture
 */
import { Buffer } from 'node:buffer';
import { crc32, deflateRawSync } from 'node:zlib';

const xml = `<akomaNtoso xmlns="http://docs.oasis-open.org/legaldocml/ns/akn/3.0"><act>
<meta><identification><FRBRWork><FRBRdate date="2000-01-01"/><FRBRalias name="eli" value="/eli/id/2000/01/05/000G0001/CONSOLIDATED/20240101"/></FRBRWork><FRBRExpression><FRBRdate date="2024-01-01"/></FRBRExpression></identification><publication date="2000-01-05"/>
<lifecycle><eventRef eId="first" date="2000-01-05" source="#original"/><eventRef eId="later" date="2024-01-01" source="#amendment #second" version="8"/></lifecycle>
<references><passiveRef eId="second" href="urn:nir:stato:legge:2023-12-01;9"/><original eId="original" href="/akn/it/act/legge/stato/2000-01-01/1"/><passiveRef eId="amendment" href="/akn/it/act/decreto_legislativo/stato/2023-12-01/7"/><TLCReference eId="bill" href="urn:nir:senato:ddl:1999;2" showAs="S. 2"/></references>
<workflow><step refersTo="#bill"/></workflow></meta>
<body><title><num>Titolo I</num><chapter><num>Capo I</num><article><num>Art. 1</num><heading>Regole</heading><paragraph><num>01.</num><content><p>Testo ((<b>nuovo</b>)) con <ref href="/fonte">fonte</ref>.</p></content></paragraph></article></chapter></title></body>
<attachments><attachment eId="att_1"><document><mainBody><article><num>Art. 1</num><p>Testo separato.</p></article></mainBody></document></attachment></attachments>
</act></akomaNtoso>`;

/** Build a single stored or raw-deflated ZIP entry with ordinary local and central directory metadata. */
export function exportZip(
  filename = '2000-01-05_000G0001_VIGENZA_2024-07-13_V0.xml',
  editXml: (value: string) => string = (value) => value,
  options?: { deflate?: boolean },
): Uint8Array<ArrayBuffer> {
  const name = Buffer.from(filename);
  const content = Buffer.from(editXml(xml));
  const method = options?.deflate ? 8 : 0;
  const payload = options?.deflate ? deflateRawSync(content, { level: 1 }) : content;
  const checksum = crc32(content);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(method, 8);
  local.writeUInt32LE(checksum, 14);
  local.writeUInt32LE(payload.length, 18);
  local.writeUInt32LE(content.length, 22);
  local.writeUInt16LE(name.length, 26);
  const directory = Buffer.alloc(46);
  directory.writeUInt32LE(0x02014b50, 0);
  directory.writeUInt16LE(20, 4);
  directory.writeUInt16LE(20, 6);
  directory.writeUInt16LE(method, 10);
  directory.writeUInt32LE(checksum, 16);
  directory.writeUInt32LE(payload.length, 20);
  directory.writeUInt32LE(content.length, 24);
  directory.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(directory.length + name.length, 12);
  end.writeUInt32LE(local.length + name.length + payload.length, 16);
  return new Uint8Array(Buffer.concat([local, name, payload, directory, name, end]));
}
