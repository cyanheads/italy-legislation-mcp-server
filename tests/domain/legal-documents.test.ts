/**
 * @fileoverview Legal selectors, source-order rendering, and AKN provenance.
 * @module tests/domain/legal-documents.test
 */
import { describe, expect, it } from 'vitest';
import { parseAkn } from '@/domain/akn.js';
import {
  isAttachmentIndex,
  isNoArticleHtmlError,
  parseArticleHtml,
  unarticledAnnexLabel,
} from '@/domain/article-html.js';
import { markupElement } from '@/domain/legal-markup.js';
import {
  type LegalNode,
  legalLabel,
  outlineCommi,
  outlineLegalText,
  printedAnnexNumber,
  renderLegalText,
  selectPart,
  selectProvision,
  splitAttachmentArticle,
} from '@/domain/legal-text.js';
import { ACT_TYPES } from '@/domain/reference.js';
import { readFixture } from '../helpers/fixtures.js';
import { assertLinearTime } from '../helpers/linear-time.js';

const xml = `<akomaNtoso xmlns="http://docs.oasis-open.org/legaldocml/ns/akn/3.0">
  <act><meta><identification>
    <FRBRWork><FRBRdate date="2000-01-01"/><FRBRalias name="eli" value="/eli/id/2000/01/05/000G0001/CONSOLIDATED/20240101"/></FRBRWork>
    <FRBRExpression><FRBRdate date="2024-01-01"/></FRBRExpression>
  </identification><publication date="2000-01-05" number="3"/>
    <lifecycle><eventRef eId="publication" date="2000-01-05" source="#original"/>
      <eventRef eId="change" date="2024-01-01" source="#amendment" versionNumber="7"/>
    </lifecycle>
    <references>
      <passiveRef eId="amendment" href="/akn/it/act/decreto_legislativo/stato/2023-11-01/8"/>
      <TLCReference eId="bill" href="urn:nir:senato:ddl:2023;4" showAs="S. 4"/>
      <original eId="original" href="/akn/it/act/legge/stato/2000-01-01/1"/>
      <passiveRef eId="circular" eventRef="#change" href="/akn/it/act/circolare/ente/2023-12-01/7"/>
    </references><workflow><step refersTo="#bill"/></workflow>
  </meta><preface><p><docTitle>Regole illustrative</docTitle></p></preface>
  <body><title><num>Titolo I</num><chapter><num>Capo I</num>
    <article eId="art_1"><num>Art. 1</num><heading>Il <i>testo</i></heading>
      <paragraph><num>01.</num><content><p>Prima ((<b>modifica</b>)) <ref href="/eli/id/2000/01/05/000G0001/ORIGINAL">fonte</ref> dopo.</p></content>
        <point><num>a)</num><content><p>Voce <i>interna</i>.</p></content></point>
      </paragraph>
      <paragraph><num>2.</num><content><p>Secondo comma.</p></content></paragraph>
    </article>
  </chapter></title></body>
  <attachments><attachment eId="att_1"><document><mainBody><article eId="art_1_annex"><num>Art. 1</num><p>Allegato separato.</p></article></mainBody></document></attachment></attachments>
  </act>
</akomaNtoso>`;

describe('Akoma Ntoso', () => {
  it('names placeholder chapters once and resolves both generations of nested paths', () => {
    const { tree } = parseAkn(
      xml
        .replace(
          '<chapter><num>Capo I</num>',
          `
      <chapter eId="a"><num>-</num><heading>Le norme</heading></chapter>
      <chapter eId="b"><num> - </num><heading>Le <i>norme</i></heading>
      <chapter eId="c"><num>-</num>`,
        )
        .replace('</title>', '</chapter></title>'),
    );
    const [first, second] = outlineLegalText(tree)[1]?.children ?? [];
    expect(first?.path).toBe('Titolo I / Le norme [a]');
    expect(second).toMatchObject({
      path: 'Titolo I / Le norme [b]',
      heading: 'Le norme',
      label: 'Le norme',
      children: [{ label: 'c', path: 'Titolo I / Le norme [b] / c' }],
    });
    const chapter = selectPart(tree, 'Titolo I / - [b]');
    expect(chapter).toMatchObject({ path: second?.path });
    if (!('node' in chapter)) throw new Error('Missing chapter');
    expect(selectPart(tree, chapter.path)).toEqual(chapter);
    expect(renderLegalText(chapter.node).split('\n')[0]).toBe('Le *norme*');
    const path = 'Titolo I / Le norme [b] / c / Art. 1';
    for (const selector of [path, 'Titolo I / - [b] / - / Art. 1']) {
      expect(selectPart(tree, selector)).toMatchObject({ path, node: { id: 'art_1' } });
    }
  });

  it.each(['Articolo unico.', 'ARTICOLO UNICO', 'Art. unico', 'Art. unico.'])(
    'matches the standalone label %s as 1 without rewriting paths or changing code scope',
    (label) => {
      const { tree } = parseAkn(xml.replace('Art. 1', label).replace('Art. 1', 'Codice-art. 1'));
      const path = `Titolo I / Capo I / ${label}`;
      expect(selectPart(tree, 'art. 1')).toMatchObject({ path });
      expect(selectPart(tree, path, { annex: 1 })).toMatchObject({ path });
      expect(selectPart(tree, 'art. 1', { annex: 1 })).toMatchObject({
        node: { id: 'art_1_annex' },
      });
      expect(selectProvision(tree, { article: '1' })).toMatchObject({ node: { label } });
      expect(selectProvision(tree, { article: '2' })).toEqual({ status: 'article_absent' });
    },
  );

  it.each(['Articolo unico della legge', 'Art. unico-bis', 'Articolo unico..', 'Art unico', ''])(
    'does not infer article 1 from %s or an ID alone',
    (label) => {
      const { tree } = parseAkn(xml.replace('Art. 1', label).replace('Art. 1', 'Art. 3'));
      expect(selectPart(tree, 'art. 1')).toEqual({ candidate_paths: [] });
      expect(selectProvision(tree, { article: '1' })).toEqual({ status: 'article_absent' });
    },
  );

  it('keeps grouped AKN attachment positions strict when repeated labels differ by n.', () => {
    const grouped = xml.replace(
      /<attachments>.*<\/attachments>/,
      `<attachments>
      <attachment><doc name="Allegato n. 1 Codice-art. 1"><p>Uno.</p></doc></attachment>
      <attachment><doc name="Allegato n. 1 Codice-art. 2"><p>Due.</p></doc></attachment>
      </attachments>`,
    );
    const address = { article: '2', annex: 1 };
    expect(selectProvision(parseAkn(grouped).tree, address).status).toBe('found');
    const shifted = grouped.replace('<attachments>', '<attachments><attachment name="Indice"/>');
    const repeated = grouped.replace(
      '</attachments>',
      '<attachment name="Allegato 1"/></attachments>',
    );
    expect(selectProvision(parseAkn(shifted).tree, address).status).toBe('article_absent');
    expect(selectProvision(parseAkn(repeated).tree, address).status).toBe('article_absent');
    const dotted = grouped.replaceAll('Allegato n. 1 Codice', 'Allegato n. 1.2');
    expect(printedAnnexNumber(parseAkn(dotted).tree)).toBeUndefined();
  });

  it.each(['Allegato n. 1', 'ALLEGATO N1', 'Allegato n.1', 'Allegato n 1.'])(
    'reads %s once as a printed Arabic attachment heading in HTML and AKN',
    (label) => {
      const detail = parseArticleHtml(
        `<span class="attachment-just-text">${label}<br>Art. 2<br>Corpo</span>`,
      );
      const { tree } = parseAkn(xml.replace('<document>', `<num>${label}</num><document>`));
      expect(printedAnnexNumber(tree)).toBe(1);
      expect(selectProvision(tree, { article: '1', annex: 1 }).status).toBe('found');
      expect(printedAnnexNumber(detail)).toBe(1);
      expect(renderLegalText(detail)).toBe(`${label}\n\nArt. 2\n\nCorpo`);
      expect(
        selectProvision(detail, { article: '2', annex: 2 }, { articleResponse: true }).status,
      ).toBe('found');
    },
  );

  it('keeps real hyphens, non-chapter dashes and the printed article separate from body references', () => {
    const { tree } = parseAkn(xml.replace('Titolo I', '-').replace('Capo I', 'Capo I-bis'));
    expect(selectPart(tree, '- / Capo I-bis')).toMatchObject({ node: { label: 'Capo I-bis' } });
    const detail = parseArticleHtml(
      '<h2 class="article-num-akn">Art. 1</h2><p>Articolo unico.</p>',
    );
    expect(selectProvision(detail, { article: '1' })).toMatchObject({ node: { label: 'Art. 1' } });
    expect(renderLegalText(detail)).toBe('Art. 1\n\nArticolo unico.');
    for (const line of ['Allegato n. 1.2', 'Allegato n. 1 citato', 'Testo<br>Allegato n. 1']) {
      const attachment = parseArticleHtml(`<span class="attachment-just-text">${line}</span>`);
      expect(printedAnnexNumber(attachment)).toBeUndefined();
    }
  });

  it('separates work identity, expression date, and ordered source-linked events', () => {
    const document = parseAkn(xml);
    expect(document.identity).toEqual({
      codice_redazionale: '000G0001',
      data_gu: '2000-01-05',
      numero_gu: '3',
      enacted_on: '2000-01-01',
      title: 'Regole illustrative',
      eli: 'https://www.normattiva.it/eli/id/2000/01/05/000G0001/CONSOLIDATED',
    });
    expect(document.expression_date).toBe('2024-01-01');
    expect(document.versions).toEqual([
      {
        event_id: 'publication',
        number: 0,
        valid_from: '2000-01-05',
        sources: [
          {
            uri: '/akn/it/act/legge/stato/2000-01-01/1',
            type: 'legge',
            issuer: 'stato',
            date: '2000-01-01',
            number: '1',
            urn: 'urn:nir:stato:legge:2000-01-01;1',
          },
        ],
      },
      {
        event_id: 'change',
        number: 7,
        valid_from: '2024-01-01',
        sources: [
          {
            uri: '/akn/it/act/decreto_legislativo/stato/2023-11-01/8',
            type: 'decreto_legislativo',
            issuer: 'stato',
            date: '2023-11-01',
            number: '8',
            urn: 'urn:nir:stato:decreto.legislativo:2023-11-01;8',
          },
          {
            uri: '/akn/it/act/circolare/ente/2023-12-01/7',
            type: 'circolare',
            issuer: 'ente',
            date: '2023-12-01',
            number: '7',
          },
        ],
      },
    ]);
    expect(document.bills).toEqual([{ label: 'S. 4', uri: 'urn:nir:senato:ddl:2023;4' }]);
  });

  it('round-trips an exact nested outline path and distinguishes duplicate article labels by scope', () => {
    const { tree } = parseAkn(xml);
    expect(outlineLegalText(tree, 'Titolo I / Capo I')).toEqual([
      {
        kind: 'chapter',
        path: 'Titolo I / Capo I',
        label: 'Capo I',
        first_article: 'Art. 1',
        last_article: 'Art. 1',
        children: [
          {
            kind: 'article',
            label: 'Art. 1',
            path: 'Titolo I / Capo I / Art. 1',
            heading: 'Il testo',
          },
        ],
      },
    ]);
    expect(selectPart(tree, 'articolo 1')).toEqual({
      candidate_paths: ['Titolo I / Capo I / Art. 1', 'Allegato 1 / Art. 1'],
    });
    expect(selectPart(tree, 'art_1_annex')).toMatchObject({ path: 'Allegato 1 / Art. 1' });
    const selection = selectProvision(tree, { article: '1', comma: '01..2' });
    expect(selection.status).toBe('found');
    if (selection.status !== 'found') throw new Error('Expected the article range.');
    expect(selection.nodes.map(renderLegalText)).toEqual([
      '01. Prima ((**modifica**)) [fonte](<https://www.normattiva.it/eli/id/2000/01/05/000G0001/ORIGINAL>) dopo.\n\na) Voce *interna*.',
      '2. Secondo comma.',
    ]);
    expect(selectProvision(tree, { article: '1', comma: '2..01' })).toEqual({
      status: 'selector_absent',
      cause: 'comma_absent',
    });
    expect(selectProvision(tree, { article: '1', annex: 2 })).toEqual({ status: 'article_absent' });
    const annex = selectProvision(tree, { article: '1', annex: 1 });
    expect(annex.status === 'found' && renderLegalText(annex.node)).toBe(
      'Art. 1\n\nAllegato separato.',
    );
  });

  it('trusts an annex number printed in an export only at that position', () => {
    const attachment = (label: string, text: string): LegalNode => ({
      kind: 'annex',
      label,
      children: [{ kind: 'article', label: 'Art. 1', children: [text] }],
    });
    const numbered = [attachment('Allegato 1', 'Codice.'), attachment('Allegato 2', 'Attuazione.')];
    const index: LegalNode = { kind: 'annex', label: 'Indice generale', children: ['Indice.'] };
    const read = (children: LegalNode[], annex: number) => {
      const choice = selectProvision(
        { kind: 'document', label: '', children },
        { article: '1', annex },
      );
      return choice.status === 'found' ? renderLegalText(choice.node) : choice.status;
    };
    expect(read(numbered, 2)).toBe('Art. 1\n\nAttuazione.');
    // Attachment 2 is Allegato 1 here, so serving Allegato 2 would quote the wrong annex.
    expect(read([index, ...numbered], 2)).toBe('article_absent');
  });

  it('returns a full outline in source order without omission metadata', () => {
    const { tree } = parseAkn(xml);
    const outline = outlineLegalText(tree);
    expect(outline.map(({ path }) => path)).toEqual(['Intestazione', 'Titolo I', 'Allegato 1']);
    expect(outline[1]?.children?.[0]?.children).toEqual([
      { kind: 'article', label: 'Art. 1', heading: 'Il testo', path: 'Titolo I / Capo I / Art. 1' },
    ]);
    expect(JSON.stringify(outline)).not.toContain('children_omitted');
  });

  it('counts direct children and preserves ranges across a cut with repeated labels', () => {
    const { tree } = parseAkn(
      xml.replace(
        '</chapter></title>',
        '</chapter><chapter eId="second"><num>Capo I</num><article><num>Art. 2</num></article></chapter></title>',
      ),
    );
    expect(outlineLegalText(tree, undefined, 1)[1]).toEqual({
      kind: 'title',
      label: 'Titolo I',
      path: 'Titolo I',
      first_article: 'Art. 1',
      last_article: 'Art. 2',
      children_omitted: 2,
    });
    const children = outlineLegalText(tree, 'Titolo I', 2)[0]?.children;
    expect(children?.map(({ path, children_omitted }) => [path, children_omitted])).toEqual([
      ['Titolo I / Capo I [1]', 1],
      ['Titolo I / Capo I [second]', 1],
    ]);
    const selected = selectPart(tree, 'Titolo I / Capo I [second]');
    expect(selected).toMatchObject({ node: { id: 'second' } });
    expect(outlineLegalText({ kind: 'document', label: '', children: [] }, undefined, 1)).toEqual(
      [],
    );
  });

  it('rejects unrelated namespaces and inconsistent expression identity', () => {
    expect(() =>
      parseAkn(
        xml.replace('http://docs.oasis-open.org/legaldocml/ns/akn/3.0', 'https://example.org/akn'),
      ),
    ).toThrow(
      expect.objectContaining({ data: expect.objectContaining({ reason: 'unsafe_export' }) }),
    );
    const conflictingExpression = xml.replace(
      '</FRBRExpression>',
      '<FRBRalias name="eli" value="/eli/id/2000/01/05/000G0001/CONSOLIDATED/20240201"/></FRBRExpression>',
    );
    expect(() => parseAkn(conflictingExpression)).toThrow(
      expect.objectContaining({ data: expect.objectContaining({ reason: 'unsafe_export' }) }),
    );
    const datedOriginalWork = xml.replace('/CONSOLIDATED/20240101', '/ORIGINAL/20240101');
    expect(() => parseAkn(datedOriginalWork)).toThrow(
      expect.objectContaining({ data: expect.objectContaining({ reason: 'unsafe_export' }) }),
    );
  });

  it.each([
    ['20260230', '2000-01-05'],
    ['19990101', '2000-01-05'],
    ['20261119', '2000-01-06'],
  ])(
    'rejects an invalid work-only ELI expression for %s and publication %s',
    (eliDate, publication) => {
      const edited = xml
        .replace('/CONSOLIDATED/20240101', `/CONSOLIDATED/${eliDate}`)
        .replace(
          '<FRBRExpression><FRBRdate date="2024-01-01"/>',
          '<FRBRExpression><FRBRdate date="2000-01-05"/>',
        )
        .replace('<publication date="2000-01-05"', `<publication date="${publication}"`);
      expect(() => parseAkn(edited)).toThrow(
        expect.objectContaining({ data: expect.objectContaining({ reason: 'unsafe_export' }) }),
      );
    },
  );

  it('derives lifecycle source URNs from all verified ACT_TYPES entries and omits invalid ones', () => {
    const costXml = readFixture('normattiva-047U0001.xml');
    const costDoc = parseAkn(costXml);
    const recentSources = costDoc.versions
      .filter((version) => version.valid_from >= '2020-01-01')
      .flatMap((version) => version.sources);
    expect(recentSources.length).toBeGreaterThan(0);
    for (const src of recentSources) {
      expect(src.type).toBe('LEGGE_COSTITUZIONALE');
      expect(src.urn).toBe(`urn:nir:stato:legge.costituzionale:${src.date};${src.number}`);
    }
    const originalSource = costDoc.versions[0]?.sources[0];
    expect(originalSource).toEqual({ uri: '/akn/it/act/COSTITUZIONE/stato/0000-00-00/0/!main' });

    const urnActTypes = ACT_TYPES.filter((entry) => entry.urn_token);
    expect(urnActTypes).toHaveLength(10);
    const positiveRefs = urnActTypes.map((entry, idx) => {
      const aknType = entry.label.replace(/\s+/g, '_');
      const num = entry.code === 'COS' ? '0' : String(idx + 1);
      return `<passiveRef eId="p${idx}" eventRef="#change" href="/akn/it/act/${aknType}/stato/2020-05-${String(idx + 1).padStart(2, '0')}/${num}/!main"/>`;
    });
    const extraRefs = [
      '<passiveRef eId="space" eventRef="#change" href="/akn/it/act/LEGGE COSTITUZIONALE/stato/2022-02-11/1/!main"/>',
      '<passiveRef eId="code" eventRef="#change" href="/akn/it/act/codice.civile/stato/1942-03-16/262/!main"/>',
      '<passiveRef eId="dpcm" eventRef="#change" href="/akn/it/act/decreto/presidente.consiglio/2023-10-30/186/!main"/>',
      '<passiveRef eId="nonstato" eventRef="#change" href="/akn/it/act/LEGGE/regione/2022-02-11/1/!main"/>',
      '<passiveRef eId="zero" eventRef="#change" href="/akn/it/act/LEGGE/stato/2022-02-11/0/!main"/>',
      '<passiveRef eId="nonnum" eventRef="#change" href="/akn/it/act/LEGGE/stato/2022-02-11/1-bis/!main"/>',
      '<passiveRef eId="unverified" eventRef="#change" href="/akn/it/act/DECRETO_MINISTERIALE/stato/2022-02-11/1/!main"/>',
      '<passiveRef eId="baddate" eventRef="#change" href="/akn/it/act/LEGGE/stato/2023-02-29/1/!main"/>',
      '<passiveRef eId="digitcorrupt" eventRef="#change" href="/akn/it/act/LEGGE2/stato/2022-02-11/1/!main"/>',
    ];
    const allTypesXml = xml.replace(
      '<passiveRef eId="circular" eventRef="#change" href="/akn/it/act/circolare/ente/2023-12-01/7"/>',
      [...positiveRefs, ...extraRefs].join('\n'),
    );
    const parsed = parseAkn(allTypesXml);
    const changeSources = parsed.versions.find((v) => v.event_id === 'change')?.sources ?? [];
    for (const [idx, entry] of urnActTypes.entries()) {
      const aknType = entry.label.replace(/\s+/g, '_');
      const num = entry.code === 'COS' ? '0' : String(idx + 1);
      const expectedDate = `2020-05-${String(idx + 1).padStart(2, '0')}`;
      const match = changeSources.find((item) => item.uri.includes(`/${aknType}/`));
      const expectedUrn =
        entry.code === 'COS'
          ? `urn:nir:stato:${entry.urn_token}:${expectedDate}`
          : `urn:nir:stato:${entry.urn_token}:${expectedDate};${num}`;
      expect(match?.urn).toBe(expectedUrn);
    }
    expect(changeSources.find((item) => item.uri.includes('/LEGGE COSTITUZIONALE/'))?.urn).toBe(
      'urn:nir:stato:legge.costituzionale:2022-02-11;1',
    );
    expect(changeSources.find((item) => item.uri.includes('/codice.civile/'))?.urn).toBe(
      'urn:nir:stato:regio.decreto:1942-03-16;262',
    );
    expect(changeSources.find((item) => item.uri.includes('/presidente.consiglio/'))?.urn).toBe(
      'urn:nir:stato:decreto.del.presidente.del.consiglio.dei.ministri:2023-10-30;186',
    );
    for (const fragment of [
      '/regione/',
      '/2022-02-11/0/',
      '/1-bis/',
      '/DECRETO_MINISTERIALE/',
      '/2023-02-29/',
      '/LEGGE2/',
    ]) {
      const match = changeSources.find((item) => item.uri.includes(fragment));
      expect(match).toBeDefined();
      expect(match?.urn).toBeUndefined();
    }
  });

  it('extracts AKN attachment labels with <num> -> eId -> <attachment>/<doc> name precedence', () => {
    const costDoc = parseAkn(readFixture('normattiva-047U0001.xml'));
    const topOutline = outlineLegalText(costDoc.tree, undefined, 1);
    const annexes = topOutline.filter((node) => node.kind === 'annex');
    const roman = [
      'I',
      'II',
      'III',
      'IV',
      'V',
      'VI',
      'VII',
      'VIII',
      'IX',
      'X',
      'XI',
      'XII',
      'XIII',
      'XIV',
      'XV',
      'XVI',
      'XVII',
      'XVIII',
    ];
    expect(annexes.map((node) => node.label)).toEqual(roman.map((num) => `Allegato ${num}`));
    expect(annexes.map((node) => node.path)).toEqual(roman.map((num) => `Allegato ${num}`));
    const allegatoI = selectPart(costDoc.tree, 'Allegato I');
    expect('node' in allegatoI).toBe(true);
    if ('node' in allegatoI) {
      expect(allegatoI.path).toBe('Allegato I');
      expect(renderLegalText(allegatoI.node)).toContain('DISPOSIZIONI TRANSITORIE E FINALI');
    }

    const annexCasesXml = xml.replace(
      '<attachments><attachment eId="att_1"><document><mainBody><article eId="art_1_annex"><num>Art. 1</num><p>Allegato separato.</p></article></mainBody></document></attachment></attachments>',
      `<attachments>
        <attachment eId="att_1"><doc name="Allegato-I"><mainBody><article eId="art_1_annex"><num>Art. 1</num><p>Allegato uno.</p></article></mainBody></doc></attachment>
        <attachment><doc name="Allegato-II"><mainBody><p>Testo II.</p></mainBody></doc></attachment>
        <attachment><doc name="Allegato I.1-art. 1"><mainBody><p>Composto.</p></mainBody></doc></attachment>
        <attachment><doc name="Allegati - Indice allegati"><mainBody><p>Indice.</p></mainBody></doc></attachment>
        <attachment><doc name="   "><mainBody><p>Spazi.</p></mainBody></doc></attachment>
        <attachment name="  "><doc name="Allegato-III"><mainBody><p>Spazi su attachment.</p></mainBody></doc></attachment>
        <attachment eId="att_9"><num>Allegato A</num><doc name="Allegato-IX"><mainBody><p>Con num.</p></mainBody></doc></attachment>
      </attachments>`,
    );
    const parsed = parseAkn(annexCasesXml);
    const annexOutline = outlineLegalText(parsed.tree, undefined, 2).filter(
      (node) => node.kind === 'annex',
    );
    expect(annexOutline.map((node) => node.label)).toEqual([
      'Allegato 1',
      'Allegato II',
      'Allegato I.1',
      'Allegati - Indice allegati',
      'Allegato',
      'Allegato III',
      'Allegato A',
    ]);
    expect(annexOutline[2]).toEqual({
      kind: 'annex',
      label: 'Allegato I.1',
      path: 'Allegato I.1',
      first_article: 'Allegato I.1-art. 1',
      last_article: 'Allegato I.1-art. 1',
      children: [
        {
          kind: 'article',
          label: 'Allegato I.1-art. 1',
          path: 'Allegato I.1 / Allegato I.1-art. 1',
        },
      ],
    });
    const annex1Art1 = selectProvision(parsed.tree, { article: '1', annex: 1 });
    expect(annex1Art1.status === 'found' && renderLegalText(annex1Art1.node)).toBe(
      'Art. 1\n\nAllegato uno.',
    );
  });

  it('groups per-article attachments across all seven separators, merges non-contiguous prefixes, and attaches longest-prefix hyphen continuations', () => {
    const groupedXml = xml
      .replace(
        /<body>.*<\/body>/s,
        '<body><article><num>Art. 1.</num><p>Decreto 1.</p></article><article><num>Art. 2.</num><p>Decreto 2.</p></article></body>',
      )
      .replace(
        /<attachments>.*<\/attachments>/s,
        `<attachments>
          <attachment><doc name="Indice generale"><mainBody><p>Indice.</p></mainBody></doc></attachment>
          <attachment><doc name="Regolamento-art. 1"><mainBody><p>Uno.</p></mainBody></doc></attachment>
          <attachment><doc name="Altro - art. 1"><mainBody><p>Altro.</p></mainBody></doc></attachment>
          <attachment><doc name="Regolamento-art.194-quater"><mainBody><p>Quater.</p></mainBody></doc></attachment>
          <attachment><doc name="Regolamento- art. 2"><mainBody><p>Due.</p></mainBody></doc></attachment>
          <attachment><doc name="Regolamento art. 3"><mainBody><p>Tre.</p></mainBody></doc></attachment>
          <attachment><doc name="Regolamento -art. 4"><mainBody><p>Quattro.</p></mainBody></doc></attachment>
          <attachment><doc name="Allegato I.4-art 1"><mainBody><p>I4-1.</p></mainBody></doc></attachment>
          <attachment><doc name="Allegato I.4-art 2"><mainBody><p>I4-2.</p></mainBody></doc></attachment>
          <attachment><doc name="Allegato I.4-Tabella A"><mainBody><p>Tabella.</p></mainBody></doc></attachment>
          <attachment><doc name="Parte I"><mainBody><p>Non articolo.</p></mainBody></doc></attachment>
          <attachment><doc name="Allegato II.2"><mainBody><p>Senza articoli.</p></mainBody></doc></attachment>
          <attachment><doc name="Allegato II.2-Allegato II.2 bis art. 1"><mainBody><p>Bis 1.</p></mainBody></doc></attachment>
          <attachment><doc name="Allegato II.2-Allegato II.2 bis Tabella A"><mainBody><p>Spazio solo.</p></mainBody></doc></attachment>
          <attachment><doc name="Base-art. 1"><mainBody><p>Base.</p></mainBody></doc></attachment>
          <attachment><doc name="Base-Sub-art. 1"><mainBody><p>Sub.</p></mainBody></doc></attachment>
          <attachment><doc name="Base-Sub - Appendice"><mainBody><p>App.</p></mainBody></doc></attachment>
          <attachment><doc name="Duplicato - art. 33"><mainBody><p>Prima 33.</p></mainBody></doc></attachment>
          <attachment><doc name="Duplicato - art. 33"><mainBody><p>Seconda 33.</p></mainBody></doc></attachment>
          <attachment><doc name="Pre-Tabella"><mainBody><p>Prima.</p></mainBody></doc></attachment>
          <attachment><doc name="Pre-art. 1"><mainBody><p>Pre 1.</p></mainBody></doc></attachment>
          <attachment><doc name="CODICE CIVILE-art. 314"><mainBody><p>314.</p></mainBody></doc></attachment>
          <attachment><doc name="CODICE CIVILE-art. 314/2"><mainBody><p>314/2.</p></mainBody></doc></attachment>
        </attachments>`,
      );
    const { tree } = parseAkn(groupedXml);
    const top = outlineLegalText(tree, undefined, 1);
    const annexes = top.filter((node) => node.kind === 'annex');
    expect(annexes.map((node) => node.label)).toEqual([
      'Indice generale',
      'Regolamento',
      'Altro',
      'Allegato I.4',
      'Parte I',
      'Allegato II.2',
      'Allegato II.2-Allegato II.2 bis',
      'Allegato II.2-Allegato II.2 bis Tabella A',
      'Base',
      'Base-Sub',
      'Duplicato',
      'Pre',
      'CODICE CIVILE',
    ]);
    expect(annexes[1]).toMatchObject({
      label: 'Regolamento',
      children_omitted: 5,
      first_article: 'Regolamento-art. 1',
      last_article: 'Regolamento -art. 4',
    });
    expect(annexes[3]).toEqual({
      kind: 'annex',
      label: 'Allegato I.4',
      path: 'Allegato I.4',
      first_article: 'Allegato I.4-art 1',
      last_article: 'Allegato I.4-art 2',
      children_omitted: 3,
    });
    const i4 = outlineLegalText(tree, 'Allegato I.4', 2)[0]?.children;
    expect(i4).toEqual([
      { kind: 'article', label: 'Allegato I.4-art 1', path: 'Allegato I.4 / Allegato I.4-art 1' },
      { kind: 'article', label: 'Allegato I.4-art 2', path: 'Allegato I.4 / Allegato I.4-art 2' },
      {
        kind: 'annex',
        label: 'Allegato I.4-Tabella A',
        path: 'Allegato I.4 / Allegato I.4-Tabella A',
      },
    ]);
    expect(outlineLegalText(tree, 'Base', 2)[0]?.children?.map((c) => c.label)).toEqual([
      'Base-art. 1',
    ]);
    expect(outlineLegalText(tree, 'Base-Sub', 2)[0]?.children?.map((c) => c.label)).toEqual([
      'Base-Sub-art. 1',
      'Base-Sub - Appendice',
    ]);
    expect(outlineLegalText(tree, 'Duplicato', 2)[0]?.children?.map((c) => c.path)).toEqual([
      'Duplicato / Duplicato - art. 33 [1]',
      'Duplicato / Duplicato - art. 33 [2]',
    ]);
    expect(outlineLegalText(tree, 'Pre', 2)[0]?.children?.map((c) => c.label)).toEqual([
      'Pre-Tabella',
      'Pre-art. 1',
    ]);
    expect(selectPart(tree, 'CODICE CIVILE / CODICE CIVILE-art. 314')).toMatchObject({
      path: 'CODICE CIVILE / CODICE CIVILE-art. 314',
    });
    expect(selectPart(tree, 'CODICE CIVILE-art. 314')).toMatchObject({
      path: 'CODICE CIVILE / CODICE CIVILE-art. 314',
    });
    expect(selectPart(tree, 'art. 1')).toMatchObject({ path: 'Art. 1.' });
    // Slash-numbered 314/2 must not collide with bare 314.
    expect(selectProvision(tree, { article: '314', annex: 13 }, { codeAnnex: true })).toMatchObject(
      {
        status: 'found',
        node: { label: 'CODICE CIVILE-art. 314' },
      },
    );
    expect(
      selectProvision(tree, { article: '314', annex: 13, comma: '1' }, { codeAnnex: true }),
    ).toEqual({ status: 'unsupported_address' });
  });

  it('scopes selectPart to a verified code annex, normalizes suffixes and Allegato prefixes, and returns near-match candidates on miss', () => {
    const codeXml = xml
      .replace(
        /<body>.*<\/body>/s,
        '<body><article><num>Art. 1.</num><p>Decreto 1.</p></article><article><num>Art. 2.</num><p>Decreto 2.</p></article></body>',
      )
      .replace(
        /<attachments>.*<\/attachments>/s,
        `<attachments>
          <attachment><doc name="Indice generale"><mainBody><p>Indice.</p></mainBody></doc></attachment>
          <attachment><doc name="Allegato 1 Codice del processo amministrativo-art. 1"><mainBody><p>Codice 1.</p></mainBody></doc></attachment>
          <attachment><doc name="Allegato 1 Codice del processo amministrativo-art. 518 undevicies"><mainBody><p>518.</p></mainBody></doc></attachment>
          <attachment><doc name="Allegato 1 Codice del processo amministrativo-art. 416 bis.1"><mainBody><p>416.</p></mainBody></doc></attachment>
          <attachment><doc name="Allegato 1 Codice del processo amministrativo-art.194-quater"><mainBody><p>194.</p></mainBody></doc></attachment>
          <attachment><doc name="Allegato 10"><mainBody><p>Dieci.</p></mainBody></doc></attachment>
          <attachment><doc name="Allegato 1-bis"><mainBody><p>Uno bis.</p></mainBody></doc></attachment>
          <attachment><doc name="Allegato 1.1"><mainBody><p>Uno punto uno.</p></mainBody></doc></attachment>
          <attachment><doc name="Allegato II septies"><mainBody><p>Septies.</p></mainBody></doc></attachment>
          <attachment><doc name="Parte II - Allegato I"><mainBody><p>P2.</p></mainBody></doc></attachment>
          <attachment><doc name="Parte II - Allegato I bis"><mainBody><p>P2 bis.</p></mainBody></doc></attachment>
          <attachment><doc name="Parte IV - Allegato I"><mainBody><p>P4.</p></mainBody></doc></attachment>
          <attachment><doc name="Parte V - Allegato I"><mainBody><p>P5.</p></mainBody></doc></attachment>
          <attachment><doc name="Parte V Bis - Allegato I"><mainBody><p>P5 bis.</p></mainBody></doc></attachment>
          <attachment><doc name="Allegati - Allegato I.01 art. 1"><mainBody><p>I01.</p></mainBody></doc></attachment>
        </attachments>`,
      );
    const { tree } = parseAkn(codeXml);
    const scoped = (selector: string, annex?: number) =>
      selectPart(tree, selector, annex === undefined ? undefined : { annex });

    expect(scoped('art. 1', 2)).toMatchObject({
      path: 'Allegato 1 Codice del processo amministrativo / Allegato 1 Codice del processo amministrativo-art. 1',
    });
    // Exact outline path on the full tree still wins.
    expect(scoped('Art. 1.', 2)).toMatchObject({ path: 'Art. 1.' });
    // Absent low number inside the code annex must NOT fall back to the decree's Art. 2.
    expect(scoped('art. 2', 2)).toEqual({ candidate_paths: [] });
    expect(scoped('art. 999', 2)).toEqual({ candidate_paths: [] });
    // Ordinal and decimal matching inside a scoped code annex.
    expect(scoped('art. 518-noviesdecies', 2)).toMatchObject({
      node: { label: 'Allegato 1 Codice del processo amministrativo-art. 518 undevicies' },
    });
    expect(scoped('art. 416-bis.1', 2)).toMatchObject({
      node: { label: 'Allegato 1 Codice del processo amministrativo-art. 416 bis.1' },
    });
    expect(scoped('art.194-quater', 2)).toMatchObject({
      node: { label: 'Allegato 1 Codice del processo amministrativo-art.194-quater' },
    });
    // Suffix space/hyphen normalization.
    expect(selectPart(tree, 'Allegato II-septies')).toMatchObject({ path: 'Allegato II septies' });
    // Unique Allegato <id> prefix match excludes 10, 1-bis, and 1.1.
    expect(selectPart(tree, 'Allegato 1')).toMatchObject({
      path: 'Allegato 1 Codice del processo amministrativo',
    });
    // Near-match candidates on unscoped misses.
    expect(selectPart(tree, 'art. 416-bis.1')).toEqual({
      candidate_paths: [
        'Allegato 1 Codice del processo amministrativo / Allegato 1 Codice del processo amministrativo-art. 416 bis.1',
      ],
    });
    expect(selectPart(tree, 'Allegato I')).toEqual({
      candidate_paths: [
        'Parte II - Allegato I',
        'Parte IV - Allegato I',
        'Parte V - Allegato I',
        'Parte V Bis - Allegato I',
      ],
    });
    expect(selectPart(tree, 'Allegato I.01')).toEqual({
      candidate_paths: ['Allegati - Allegato I.01'],
    });
    expect(selectPart(tree, 'art. 1.a')).toEqual({ candidate_paths: [] });
    expect(scoped('art. 1.a', 2)).toEqual({ candidate_paths: [] });
    expect(selectPart(tree, '   ')).toEqual({ candidate_paths: [] });
  });

  it('splits attachment article labels across all seven separators and keeps Unicode offsets and boundaries exact', () => {
    expect(splitAttachmentArticle('CODICE CIVILE-art. 1102')).toEqual({
      prefix: 'CODICE CIVILE',
      article: 'art. 1102',
    });
    expect(splitAttachmentArticle('Codice penale militare di pace - art. 1')).toEqual({
      prefix: 'Codice penale militare di pace',
      article: 'art. 1',
    });
    expect(splitAttachmentArticle('Regolamento- art. 2')).toEqual({
      prefix: 'Regolamento',
      article: 'art. 2',
    });
    expect(splitAttachmentArticle('Allegati - Allegato I.01 art. 1')).toEqual({
      prefix: 'Allegati - Allegato I.01',
      article: 'art. 1',
    });
    expect(splitAttachmentArticle('Allegato 4 -art. 1')).toEqual({
      prefix: 'Allegato 4',
      article: 'art. 1',
    });
    expect(splitAttachmentArticle('Allegato I.4-art 1')).toEqual({
      prefix: 'Allegato I.4',
      article: 'art. 1',
    });
    expect(splitAttachmentArticle('Regolamento-art.194-quater')).toEqual({
      prefix: 'Regolamento',
      article: 'art. 194-quater',
    });
    expect(splitAttachmentArticle('Codice Penale-art. 416 bis.1')).toEqual({
      prefix: 'Codice Penale',
      article: 'art. 416 bis.1',
    });
    expect(splitAttachmentArticle('CODICE CIVILE-art. 314/2')).toEqual({
      prefix: 'CODICE CIVILE',
      article: 'art. 314/2',
    });
    // Turkish dotted I expands in UTF-16 under toLowerCase(); slicing must stay aligned.
    expect(splitAttachmentArticle('İndice - art. 1')).toEqual({
      prefix: 'İndice',
      article: 'art. 1',
    });
    expect(splitAttachmentArticle('Allegato ex art. 5 - art. 2')).toEqual({
      prefix: 'Allegato ex art. 5',
      article: 'art. 2',
    });
    for (const nonArticle of [
      'Parte 1',
      'Part. 1',
      'Art. 1',
      '-art. 1',
      '  - art. 1',
      'Allegato I.4-art1',
      'Allegato I.4-art. ',
      'Allegato I.4-Tabella A',
      '__proto__',
    ]) {
      expect(splitAttachmentArticle(nonArticle), nonArticle).toBeUndefined();
    }
  });
});

describe('AKN reference links', () => {
  const n2ls = (urn: string) => `https://www.normattiva.it/uri-res/N2Ls?${urn}`;
  const eurLex = (celex: string) =>
    `https://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX:${celex}`;

  it('keeps rendering absolute, root-relative, unsafe and empty non-AKN hrefs as before', () => {
    expect(markupElement('ref', ' fonte ', { href: '/eli/id/2000/01/05/000G0001/ORIGINAL' })).toBe(
      ' [fonte](<https://www.normattiva.it/eli/id/2000/01/05/000G0001/ORIGINAL>) ',
    );
    expect(markupElement('ref', '', { href: '/fonte' })).toBe(
      '[/fonte](<https://www.normattiva.it/fonte>)',
    );
    expect(markupElement('ref', ' \n', { href: '/fonte' })).toBe(
      ' \n[/fonte](<https://www.normattiva.it/fonte>) \n',
    );
    expect(markupElement('b', '\n testo\t', {})).toBe('\n **testo**\t');
    expect(
      markupElement('a', 'D.LGS. 209', {
        href: 'http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legislativo:2024-12-31;209',
      }),
    ).toBe(
      '[D.LGS. 209](<http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legislativo:2024-12-31;209>)',
    );
    expect(
      markupElement('ref', 'ECLI', { href: 'https://e-justice.europa.eu/ecli/ECLI::::' }),
    ).toBe('[ECLI](<https://e-justice.europa.eu/ecli/ECLI::::>)');
    expect(markupElement('ref', 'nota', { href: 'javascript:void(0)' })).toBe(
      'nota (javascript:void(0))',
    );
    expect(markupElement('ref', 'nota', { href: '' })).toBe('nota');
  });

  it('links mapped AKN hrefs through the URN resolver and prints the label of the others', () => {
    const law = n2ls('urn:nir:stato:legge:1990-08-07;241');
    expect(
      markupElement('ref', ' articolo 240 ', {
        href: '/akn/it/act/regioDecreto/stato/1930-10-19/1398/!main#art_240-com3',
      }),
    ).toBe(` [articolo 240](<${n2ls('urn:nir:stato:regio.decreto:1930-10-19;1398:1~art240')}>) `);
    expect(
      markupElement('a', 'art. 2', {
        href: ' /akn/it/act/legge/stato/1990-08-07/241/!main#art_2 ',
      }),
    ).toBe(`[art. 2](<${n2ls('urn:nir:stato:legge:1990-08-07;241~art2')}>)`);
    expect(markupElement('ref', '', { href: '/akn/it/act/legge/stato/1990-08-07/241/!main' })).toBe(
      `[${law}](<${law}>)`,
    );
    expect(
      markupElement('ref', ' direttiva (UE) 2024/2853 ', {
        href: '/akn/it/act/direttivaUe/eu/2024/2853/!main',
      }),
    ).toBe(` [direttiva (UE) 2024/2853](<${eurLex('32024L2853')}>) `);
    expect(markupElement('ref', '', { href: '/akn/it/act/direttivaUe/eu/2024/2853/!main' })).toBe(
      '',
    );
    expect(markupElement('ref', 'progetto', { href: '/akn/it/bill/camera/2024/1/!main' })).toBe(
      'progetto',
    );
  });

  it('renders AKN references the same in act headings, act text and article HTML', () => {
    const { tree } = parseAkn(
      xml
        .replace(
          '<heading>Il <i>testo</i></heading>',
          `<heading>Attuazione dell'<ref href="/akn/it/act/costituzione/stato/1947-12-27/const/!main#art_9">articolo 9</ref></heading>`,
        )
        .replace(
          '<ref href="/eli/id/2000/01/05/000G0001/ORIGINAL">fonte</ref>',
          '<ref href="/akn/it/act/decretoLegislativo/stato/1993/385/!main#art_1-com2">articolo 1 del TUB</ref> e <ref href="/akn/it/act/regolamento//2022/2065/!main#art_6-par3">regolamento (UE) 2022/2065</ref>',
        ),
    );
    const article = selectProvision(tree, { article: '1' });
    expect(article.status === 'found' && renderLegalText(article.node)).toBe(
      `Art. 1 Attuazione dell'[articolo 9](<${n2ls('urn:nir:stato:costituzione:1947-12-27~art9')}>)\n\n01. Prima ((**modifica**)) [articolo 1 del TUB](<${n2ls('urn:nir:stato:decreto.legislativo:1993;385~art1')}>) e [regolamento (UE) 2022/2065](<${eurLex('32022R2065')}>) dopo.\n\na) Voce *interna*.\n\n2. Secondo comma.`,
    );

    const html = parseArticleHtml(
      '<div class="article-num-akn">Art. 1</div><div class="art-comma-div-akn"><span class="comma-num-akn">1.</span> Vedi <a href="/akn/it/act/legge/stato/1990-08-07/241/!main#art_2-com3">articolo 2 della legge n. 241 del 1990</a> e <a href="/akn/it/act/decreto/ministero.finanze/1999-05-31/164/!main">decreto n. 164</a>.</div>',
    );
    const comma = selectProvision(html, { article: '1', comma: '1' });
    expect(comma.status === 'found' && comma.nodes.map(renderLegalText)).toEqual([
      `1. Vedi [articolo 2 della legge n. 241 del 1990](<${n2ls('urn:nir:stato:legge:1990-08-07;241~art2')}>) e decreto n. 164.`,
    ]);
  });

  it.each([
    ['normattiva-047U0001.xml', 19, 5, 0],
    ['normattiva-26G00231.xml', 135, 55, 4],
    ['normattiva-26G00244.xml', 190, 84, 2],
  ])(
    'renders %s with %i resolver links, %i of them at an article and %i through a code annex, and no AKN path',
    (fixture, links, articles, annexed) => {
      const text = renderLegalText(parseAkn(readFixture(fixture)).tree);
      const urls = [
        ...text.matchAll(/\]\(<(https:\/\/www\.normattiva\.it\/uri-res\/N2Ls\?[^>]+)>\)/g),
      ].map((match) => match[1] ?? '');
      expect(urls).toHaveLength(links);
      expect(urls.filter((url) => url.includes('~art'))).toHaveLength(articles);
      expect(urls.filter((url) => /:\d+~art/.test(url))).toHaveLength(annexed);
      expect(text).not.toContain('/akn/');
    },
  );

  it('renders each 26G00231 reference form as a resolver link or its plain label', () => {
    const text = renderLegalText(parseAkn(readFixture('normattiva-26G00231.xml')).tree);
    for (const [label, urn] of [
      ['articoli 76', 'urn:nir:stato:costituzione:1947-12-27~art76'],
      ['articolo 240, terzo', 'urn:nir:stato:regio.decreto:1930-10-19;1398:1~art240'],
      ['articolo 1227 del codice civile', 'urn:nir:stato:regio.decreto:1942-03-16;262:2~art1227'],
      ['decreto legislativo n. 385 del 1993', 'urn:nir:stato:decreto.legislativo:1993;385'],
    ] as const) {
      expect(text).toContain(`[${label}](<${n2ls(urn)}>)`);
    }
    for (const [label, celex] of [
      ['regolamento (UE) 2017/745', '32017R0745'],
      [
        'direttiva (UE) 2024/2853 del Parlamento europeo e del Consiglio, del 23 ottobre 2024',
        '32024L2853',
      ],
      ['direttiva 95/46/CE (regolamento', '31995L0046'],
      ['direttiva 98/79/CE e la decisione', '31998L0079'],
      [
        "direttiva (UE) 2018/1972 del Parlamento europeo e del Consiglio, dell'11 dicembre 2018",
        '32018L1972',
      ],
    ] as const) {
      expect(text).toContain(`[${label}](<${eurLex(celex)}>)`);
    }
    for (const label of [
      'a 11-bis',
      '(UE) 2017/2394 e la direttiva',
      'regolamento (UE) 2017/2394 e la direttiva',
      '2010/227/UE della Commissione',
      '97/7/CE',
    ]) {
      expect(text).toContain(label);
      expect(text).not.toContain(`[${label}`);
    }
    expect(text).not.toContain('CELEX:32017L2394');
    expect(text).not.toContain('CELEX:32010L0227');
  });

  it('rewrites EU bare-year regolamento links, strips unmapped ones, and leaves full-date, EUR-Lex and img links intact', () => {
    for (const [href, label, celex] of [
      [
        'http://www.normattiva.it/uri-res/N2Ls?urn:nir::regolamento:2017;2394~art3-num6',
        ' regolamento (UE) 2017/2394 ',
        '32017R2394',
      ],
      [
        'https://normattiva.it/uri-res/N2Ls?urn:nir:ministero.sviluppo.economico:regolamento:2017;2394',
        'regolamento (UE) 2017/2394',
        '32017R2394',
      ],
      [
        '/uri-res/N2Ls?urn:nir::regolamento:2018;302~art7-par1',
        'regolamento (UE) 2018/302',
        '32018R0302',
      ],
      ['urn:nir::regolamento:2016;679', 'Regolamento (UE)2016/679', '32016R0679'],
      ['urn:nir::regolamento:1992;2407', 'regolamento (CEE) n. 2407/92', '31992R2407'],
      [
        'https://www.normattiva.it/uri-res/N2Ls?urn%3Anir%3A%3Aregolamento%3A2017%3B2394%7Eart3',
        'regolamento (UE) 2017/2394',
        '32017R2394',
      ],
      ['urn:nir::regolamento:2022;2065#art_6', 'regolamento (UE) 2022/2065', '32022R2065'],
      [
        'https://www.normattiva.it/uri-res/N2Ls?urn:nir::regolamento:2022;2065%23art_6',
        'regolamento (UE) 2022/2065',
        '32022R2065',
      ],
      [
        'https://www.normattiva.it/uri-res/N2Ls?urn:nir::regolamento:2022;2065!vig=2024-01-01',
        'regolamento (UE) 2022/2065',
        '32022R2065',
      ],
      [
        ' https://www.normattiva.it/uri-res/N2Ls?urn:nir:autorita.garante.concorrenza.mercato:regolamento:2004;0261 ',
        'regolamento (CE) 261/2004',
        '32004R0261',
      ],
    ] as const) {
      const trimmed = label.trim();
      expect(markupElement('a', label, { href })).toBe(
        label.replace(trimmed, `[${trimmed}](<${eurLex(celex)}>)`),
      );
    }

    for (const [href, label] of [
      [
        'http://www.normattiva.it/uri-res/N2Ls?urn:nir::regolamento:2020;1070',
        ' regolamento 2020/1070 ',
      ],
      [
        'http://www.normattiva.it/uri-res/N2Ls?urn:nir::regolamento:2008;1272',
        'regolamento 1272/2008',
      ],
      ['/uri-res/N2Ls?urn:nir::regolamento:1992;2407~art8', ' articoli 8\n'],
      ['urn:nir::regolamento:2021;23', 'regolamento 2021/23'],
      ['urn:nir::regolamento:1949;1', 'regolamento (CEE) 1/49'],
      ['urn:nir::regolamento:2022;0000', 'regolamento (UE) 2022/0'],
      ['urn:nir::regolamento:2022;12345', 'regolamento (UE) 2022/12345'],
      ['urn:nir::regolamento:2022;2065', '   '],
      ['urn:nir::regolamento:2022;2065#art_6', 'regolamento 2022/2065'],
      [
        'https://www.normattiva.it/uri-res/N2Ls?urn:nir::regolamento:2022;2065!vig=2024-01-01',
        'regolamento 2022/2065',
      ],
    ] as const) {
      expect(markupElement('a', label, { href })).toBe(label);
    }

    expect(
      markupElement('a', 'regolamento 19 ottobre 1998, n. 390', {
        href: 'http://www.normattiva.it/uri-res/N2Ls?urn:nir::regolamento:1998-10-19;390',
      }),
    ).toBe(
      '[regolamento 19 ottobre 1998, n. 390](<http://www.normattiva.it/uri-res/N2Ls?urn:nir::regolamento:1998-10-19;390>)',
    );
    expect(
      markupElement('a', 'regolamento 390/1998', {
        href: 'urn:nir::regolamento:1998-10-19;390',
      }),
    ).toBe('[regolamento 390/1998](<urn:nir::regolamento:1998-10-19;390>)');
    expect(
      markupElement('a', 'regolamento 390/1998', {
        href: '/uri-res/N2Ls?urn:nir::regolamento:1998-10-19;390',
      }),
    ).toBe(
      '[regolamento 390/1998](<https://www.normattiva.it/uri-res/N2Ls?urn:nir::regolamento:1998-10-19;390>)',
    );
    expect(
      markupElement('a', 'direttiva 2004/40/CE', {
        href: 'http://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX:32004L0040',
      }),
    ).toBe(
      '[direttiva 2004/40/CE](<http://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX:32004L0040>)',
    );
    expect(
      markupElement('img', '', {
        src: 'http://www.normattiva.it/uri-res/N2Ls?urn:nir::regolamento:2017;2394',
        alt: 'regolamento (UE) 2017/2394',
      }),
    ).toBe(
      '![regolamento (UE) 2017/2394](<http://www.normattiva.it/uri-res/N2Ls?urn:nir::regolamento:2017;2394>)',
    );
    expect(
      markupElement('img', '', {
        src: '/akn/it/act/direttivaUe/eu/2024/2853/!main',
        alt: 'direttiva (UE) 2024/2853',
      }),
    ).toBe(
      '![direttiva (UE) 2024/2853](<https://www.normattiva.it/akn/it/act/direttivaUe/eu/2024/2853/!main>)',
    );
    expect(
      markupElement('a', 'regolamento (UE) 2017/2394', {
        href: 'https://evil.normattiva.it/uri-res/N2Ls?urn:nir::regolamento:2017;2394',
      }),
    ).toBe(
      '[regolamento (UE) 2017/2394](<https://evil.normattiva.it/uri-res/N2Ls?urn:nir::regolamento:2017;2394>)',
    );
    expect(
      markupElement('a', 'regolamento (UE) 2017/2394', {
        href: 'https://user:pass@www.normattiva.it/uri-res/N2Ls?urn:nir::regolamento:2017;2394',
      }),
    ).toBe(
      'regolamento (UE) 2017/2394 (https://user:pass@www.normattiva.it/uri-res/N2Ls?urn:nir::regolamento:2017;2394)',
    );
    expect(
      markupElement('a', 'regolamento (UE) 2017/2394', {
        href: 'https://www.normattiva.it/uri-res/N2Ls?urn:nir::regolamento:2017;2394%ZZ',
      }),
    ).toBe(
      '[regolamento (UE) 2017/2394](<https://www.normattiva.it/uri-res/N2Ls?urn:nir::regolamento:2017;2394%ZZ>)',
    );
  });

  it('rewrites bare-year regolamento links in captured article HTML fixtures', () => {
    const tuir = renderLegalText(parseArticleHtml(readFixture('normattiva-tuir-art10.html')));
    expect(
      tuir.match(new RegExp(eurLex('32019R1238').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')),
    ).toHaveLength(2);
    expect(tuir).not.toMatch(/N2Ls\?[^>\s]*regolamento:/i);

    const dlgs211 = renderLegalText(parseArticleHtml(capturedDlgs211Art1Html));
    expect(dlgs211).toContain(
      `[articolo 6, paragrafo 3, del regolamento (UE) 2022/2065](<${eurLex('32022R2065')}>)`,
    );
    expect(dlgs211).not.toMatch(/N2Ls\?[^>\s]*regolamento:/i);

    const dlgs206 = renderLegalText(
      parseArticleHtml(readFixture('normattiva-dlgs206-2005-art144bis.html')),
    );
    expect(
      dlgs206.match(new RegExp(eurLex('32017R2394').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')),
    ).toHaveLength(7);
    expect(
      dlgs206.match(new RegExp(eurLex('32018R0302').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')),
    ).toHaveLength(4);
    expect(dlgs206).not.toMatch(/N2Ls\?[^>\s]*regolamento:/i);
    expect(dlgs206).toContain(
      '(<http://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX:32017R2394>)',
    );
    expect(dlgs206).toContain(
      '(<http://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX:32023L2225>)',
    );
  });

  it('renders link labels and inline formatting in linear time', () => {
    const shapes = [
      ['long interior run', (n: number) => `x${'\n'.repeat(n)}y`],
      ['one long line ending in a break', (n: number) => `${'§1 x'.repeat(n / 4)}\ny`],
      ['breaks throughout', (n: number) => `x${'  \r\n'.repeat(n / 4)}y`],
    ] as const;
    const akn = '/akn/it/act/legge/stato/2000-01-01/1/!main#art_2';
    const regHref = 'http://www.normattiva.it/uri-res/N2Ls?urn:nir::regolamento:2017;2394';
    expect(markupElement('ref', ' x ', { href: akn })).toBe(
      ` [x](<${n2ls('urn:nir:stato:legge:2000-01-01;1~art2')}>) `,
    );
    assertLinearTime((text) => markupElement('ref', text, { href: akn }), shapes);
    assertLinearTime((text) => markupElement('a', text, { href: '/fonte' }), shapes);
    assertLinearTime((text) => markupElement('b', text, {}), shapes);
    assertLinearTime(
      (text) => {
        if (markupElement('a', text, { href: regHref }) !== text) {
          throw new Error('Expected plain unmapped regolamento label');
        }
      },
      [...shapes, ['repeated open-paren space', (n) => '( '.repeat(n / 2)]],
    );
    assertLinearTime(
      (href) => {
        if (
          markupElement('a', 'regolamento (UE) 2017/2394', { href }) !==
          'regolamento (UE) 2017/2394'
        ) {
          throw new Error('Expected stripped bare-year regolamento label');
        }
      },
      [
        [
          'long N2Ls issuer with invalid number',
          (n) =>
            `http://www.normattiva.it/uri-res/N2Ls?urn:nir:${'a'.repeat(n)}:regolamento:2017;0`,
        ],
        [
          'long N2Ls number',
          (n) => `http://www.normattiva.it/uri-res/N2Ls?urn:nir::regolamento:2017;${'1'.repeat(n)}`,
        ],
        [
          'long N2Ls fragment ending in break',
          (n) => `urn:nir::regolamento:2017;0~${'a'.repeat(n)}\ny`,
        ],
        [
          'long N2Ls fragment with breaks throughout',
          (n) => `urn:nir::regolamento:2017;0~${'  \r\n'.repeat(n / 4)}`,
        ],
      ],
    );
  }, 0);
});

describe('article HTML', () => {
  const articleHeader = '<div class="article-num-akn">Art. 1</div>';
  const invalidArticle = expect.objectContaining({
    data: expect.objectContaining({ reason: 'unexpected_upstream_response' }),
  });

  it('preserves a complete article at the byte limit and refuses markup beyond it', () => {
    const limit = 4 * 1024 * 1024;
    const text = 'è'.repeat(Math.floor((limit - articleHeader.length) / 2));
    expect(renderLegalText(parseArticleHtml(articleHeader + text))).toBe(`Art. 1\n\n${text}`);
    expect(() => parseArticleHtml(`${articleHeader}${text}è`)).toThrow(invalidArticle);
  });

  it('bounds deeply nested article markup before converting it', () => {
    const nested = (depth: number) =>
      `${articleHeader}${'<span>'.repeat(depth)}Testo.${'</span>'.repeat(depth)}`;
    expect(renderLegalText(parseArticleHtml(nested(255)))).toBe('Art. 1\n\nTesto.');
    expect(() => parseArticleHtml(nested(256))).toThrow(invalidArticle);
  });

  it('bounds article tree size without clipping legal text', () => {
    const note = '<!-- nota editoriale -->';
    expect(renderLegalText(parseArticleHtml(`${articleHeader}${note.repeat(49_997)}Testo.`))).toBe(
      'Art. 1\n\nTesto.',
    );
    expect(() => parseArticleHtml(`${articleHeader}${note.repeat(49_998)}Testo.`)).toThrow(
      invalidArticle,
    );
  });

  it('keeps preamble, printed labels, and mixed inline text with nested letters', () => {
    const tree = parseArticleHtml(`<div class="bodyTesto">
      <div class="preamble-title-akn">Preambolo</div><p>Visto il testo.</p><span class="preamble-end-akn"></span>
      <div class="article-num-akn">Art. 01</div><div class="article-heading-akn">Una <i>prova</i></div>
      <div class="art-commi-div-akn"><div class="art-comma-div-akn"><span class="comma-num-akn">1.</span>
      <p>Testo ((<b>nuovo</b>)) con <a href="/fonte">fonte</a> dopo.</p>
      <div><div class="art-lettera-div-akn"><span class="lettera-num-akn">b)</span> Dettaglio.</div></div>
      </div></div></div>`);
    expect(renderLegalText(tree)).toBe(
      'Preambolo\n\nVisto il testo.\n\nArt. 01 Una *prova*\n\n1. Testo ((**nuovo**)) con [fonte](<https://www.normattiva.it/fonte>) dopo.\n\nb) Dettaglio.',
    );
    const letter = selectProvision(
      tree,
      { article: '01', annex: 1, comma: '1', letter: 'b' },
      { articleResponse: true },
    );
    expect(letter.status === 'found' && letter.nodes.map(renderLegalText)).toEqual([
      'b) Dettaglio.',
    ]);
    expect(selectProvision(tree, { article: '1' })).toEqual({ status: 'article_absent' });
    expect(selectProvision(tree, { article: '01', comma: '1', letter: 'c' })).toEqual({
      status: 'selector_absent',
      cause: 'letter_absent',
    });
  });

  it('finds plain-text attachment article and comma lines separated by line-break elements', () => {
    const tree = parseArticleHtml(
      '<div class="attachment-just-text">Art. 12<br>(Titolo)<br>01. Prima.<br>a) Lettera.<br>2. Seconda.</div>',
    );
    const choice = selectProvision(tree, { article: '12', comma: '01', letter: 'a' });
    expect(choice.status === 'found' && choice.nodes.map(renderLegalText)).toEqual(['a) Lettera.']);
    const unnumbered = parseArticleHtml(
      '<div class="article-num-akn">Art. 12</div><p>Testo unico.</p>',
    );
    expect(selectProvision(unnumbered, { article: '12', comma: '1' })).toEqual({
      status: 'unsupported_address',
    });
    expect(() => parseArticleHtml('<p>Risposta senza articolo.</p>')).toThrow(
      expect.objectContaining({
        data: expect.objectContaining({ reason: 'unexpected_upstream_response' }),
      }),
    );
  });

  it('preserves literal newlines used as selectors in plain-text attachments', () => {
    const tree = parseArticleHtml(
      '<div class="attachment-just-text">Art. 12\n(Titolo)\n01. Prima.\na) Lettera.</div>',
    );
    const choice = selectProvision(tree, { article: '12', comma: '01', letter: 'a' });
    expect(choice.status === 'found' && choice.nodes.map(renderLegalText)).toEqual(['a) Lettera.']);
  });

  it('preserves nested letters inside a list item alongside its text', () => {
    const tree = parseArticleHtml(`<div class="article-num-akn">Art. 12</div>
      <div class="art-comma-div-akn"><span class="comma-num-akn">1.</span>
      <ol><li>Prima della voce <div class="art-lettera-div-akn"><span class="lettera-num-akn">a)</span>Lettera.</div> Dopo la voce.</li></ol>
      </div>`);
    const choice = selectProvision(tree, { article: '12', comma: '1', letter: 'a' });
    expect(choice.status === 'found' && choice.nodes.map(renderLegalText)).toEqual(['a) Lettera.']);
    expect(renderLegalText(tree)).toMatch(
      /Prima della voce[\s\S]*a\) Lettera\.[\s\S]*Dopo la voce\./,
    );
  });

  it('keeps unnumbered art-just-text-akn articles and absence placeholders free of synthetic commi', () => {
    const costTree = parseArticleHtml(capturedCostArt117Html);
    const costArticle = selectProvision(costTree, { article: '117' }, { articleResponse: true });
    expect(costArticle.status).toBe('found');
    if (costArticle.status !== 'found') throw new Error('Expected Cost. art. 117.');
    expect(outlineCommi(costArticle.node)).toEqual([]);
    expect(
      selectProvision(costTree, { article: '117', comma: '1' }, { articleResponse: true }),
    ).toEqual({
      status: 'unsupported_address',
    });
    const costText = renderLegalText(costArticle.node);
    expect(costText).toContain('a) politica estera');
    expect(costText).toContain('((19))');
    expect(costText).toContain('AGGIORNAMENTO (19)');

    const absentTree = parseArticleHtml(capturedL222Art1AbsentHtml);
    const absentArticle = selectProvision(absentTree, { article: '1' }, { articleResponse: true });
    expect(absentArticle.status).toBe('found');
    if (absentArticle.status !== 'found') throw new Error('Expected L. 222/2026 art. 1.');
    expect(absentArticle.node.children.every((child) => typeof child === 'string')).toBe(true);
    expect(outlineCommi(absentArticle.node)).toEqual([]);
  });

  it('parses dotted commi, inline ins-akn wrappers, and nested letters in art-just-text-akn', () => {
    const tree = parseArticleHtml(capturedDlgs36Art50Html);
    const article = selectProvision(tree, { article: '50' }, { articleResponse: true });
    expect(article.status).toBe('found');
    if (article.status !== 'found') throw new Error('Expected D.Lgs. 36/2023 art. 50.');
    expect(outlineCommi(article.node).map((item) => item.label)).toEqual([
      '1',
      '2',
      '2-bis',
      '3',
      '4',
      '5',
      '6',
      '7',
      '8',
      '9',
    ]);
    const comma1 = selectProvision(tree, { article: '50', comma: '1' }, { articleResponse: true });
    expect(comma1.status).toBe('found');
    if (comma1.status !== 'found') throw new Error('Expected comma 1.');
    const comma1Text = comma1.nodes.map(renderLegalText).join('\n\n');
    expect(comma1Text).toContain('1. Salvo quanto previsto dagli articoli 62 e 63');
    expect(comma1Text).toContain('a) affidamento diretto per lavori');
    expect(comma1Text).toContain('e) procedura negoziata senza bando');

    const letterA = selectProvision(
      tree,
      { article: '50', comma: '1', letter: 'a' },
      { articleResponse: true },
    );
    expect(letterA.status).toBe('found');
    if (letterA.status !== 'found') throw new Error('Expected comma 1 letter a.');
    expect(letterA.nodes.map(renderLegalText)).toEqual([
      expect.stringMatching(
        /^a\) affidamento diretto per lavori di importo inferiore a 150\.000 euro/,
      ),
    ]);

    const comma2Bis = selectProvision(
      tree,
      { article: '50', comma: '2-bis' },
      { articleResponse: true },
    );
    expect(comma2Bis.status).toBe('found');
    if (comma2Bis.status !== 'found') throw new Error('Expected comma 2-bis.');
    expect(comma2Bis.nodes.map(renderLegalText)).toEqual([
      "2-bis. ((Le stazioni appaltanti pubblicano sul proprio sito l'avvio di una consultazione ai sensi del comma 1, lettere c), d) ed e).))",
    ]);

    const comma3 = selectProvision(tree, { article: '50', comma: '3' }, { articleResponse: true });
    expect(comma3.status).toBe('found');
    if (comma3.status !== 'found') throw new Error('Expected comma 3.');
    expect(comma3.nodes.map(renderLegalText)).toEqual([
      '3. ((COMMA ABROGATO DAL [D.LGS. 31 DICEMBRE 2024, N. 209](<http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legislativo:2024-12-31;209>))) .',
    ]);
  });

  it('does not spawn duplicate article nodes from preamble text inside art-just-text-akn', () => {
    const tree = parseArticleHtml(capturedDlgs36Art1Html);
    const article = selectProvision(tree, { article: '1' }, { articleResponse: true });
    expect(article.status).toBe('found');
    if (article.status !== 'found') throw new Error('Expected D.Lgs. 36/2023 art. 1.');
    expect(outlineCommi(article.node).map((item) => item.label)).toEqual(['1', '2', '3', '4']);
    const letterA = selectProvision(
      tree,
      { article: '1', comma: '4', letter: 'a' },
      { articleResponse: true },
    );
    expect(letterA.status).toBe('found');
    if (letterA.status !== 'found') throw new Error('Expected art. 1 comma 4 letter a.');
    expect(letterA.nodes.map(renderLegalText)).toEqual([
      expect.stringMatching(/^a\) valutare la responsabilità del personale/),
    ]);
  });

  it('ignores quoted articles, commi, and letters inside guillemets in art-just-text-akn', () => {
    const tree = parseArticleHtml(capturedDlgs211Art1Html);
    const article = selectProvision(tree, { article: '1' }, { articleResponse: true });
    expect(article.status).toBe('found');
    if (article.status !== 'found') throw new Error('Expected D.Lgs. 211/2026 art. 1.');
    expect(outlineCommi(article.node).map((item) => item.label)).toEqual(['1']);
    expect(selectProvision(tree, { article: '1', comma: '2' }, { articleResponse: true })).toEqual({
      status: 'selector_absent',
      cause: 'comma_absent',
    });
    const comma1 = selectProvision(tree, { article: '1', comma: '1' }, { articleResponse: true });
    expect(comma1.status).toBe('found');
    if (comma1.status !== 'found') throw new Error('Expected D.Lgs. 211/2026 art. 1 comma 1.');
    const text = comma1.nodes.map(renderLegalText).join('\n\n');
    expect(text).toContain('Art. 114 (Responsabilità');
    expect(text).toContain('Art. 127 (Responsabilità secondo altre disposizioni di legge).');
  });

  it('does not treat standalone ((...)) amendment markers as letter nodes in art-just-text-akn', () => {
    const html =
      '<h2 class="article-num-akn">Art. 11</h2><span class="art-just-text-akn">1. Testo introduttivo:<br>a) prima lettera;<br><div class="ins-akn">((SOPPRESSO))</div><br><div class="ins-akn">((a-bis) lettera inserita;))</div><br><div class="ins-akn">((ABROGATO))</div><br>b) seconda lettera.</span>';
    const tree = parseArticleHtml(html);
    expect(
      selectProvision(
        tree,
        { article: '11', comma: '1', letter: 'soppresso' },
        { articleResponse: true },
      ),
    ).toEqual({ status: 'selector_absent', cause: 'letter_absent' });
    expect(
      selectProvision(
        tree,
        { article: '11', comma: '1', letter: 'abrogato' },
        { articleResponse: true },
      ),
    ).toEqual({ status: 'selector_absent', cause: 'letter_absent' });
    const letterA = selectProvision(
      tree,
      { article: '11', comma: '1', letter: 'a' },
      { articleResponse: true },
    );
    expect(letterA.status).toBe('found');
    if (letterA.status !== 'found') throw new Error('Expected comma 1 letter a.');
    expect(letterA.nodes.map(renderLegalText)).toEqual(['a) prima lettera;\n((SOPPRESSO))']);
    const letterABis = selectProvision(
      tree,
      { article: '11', comma: '1', letter: 'a-bis' },
      { articleResponse: true },
    );
    expect(letterABis.status).toBe('found');
    if (letterABis.status !== 'found') throw new Error('Expected comma 1 letter a-bis.');
    expect(letterABis.nodes.map(renderLegalText)).toEqual([
      '((a-bis) lettera inserita;))\n((ABROGATO))',
    ]);
  });

  it('fails closed on L. 127/1997 art. 6 while keeping complete raw text', () => {
    const html = readFixture('normattiva-l127-1997-art6.html');
    const tree = parseArticleHtml(html);
    const whole = selectProvision(tree, { article: '6' }, { articleResponse: true });
    expect(whole.status).toBe('found');
    if (whole.status !== 'found') throw new Error('Expected L. 127/1997 art. 6.');
    expect(outlineCommi(whole.node)).toEqual([]);
    for (const comma of ['1', '2', '3']) {
      expect(selectProvision(tree, { article: '6', comma }, { articleResponse: true })).toEqual({
        status: 'unsupported_address',
      });
    }
    const text = renderLegalText(whole.node);
    expect(text).toContain('6. Sono ammessi a presentare domanda di riammissione in servizio');
    expect(text).toContain('17.Entro il 30 settembre 1998');
    expect(text).toContain('21. Per gli enti locali');
    expect(text).toContain('AGGIORNAMENTO (18)');
  });

  it('tracks ASCII and curly quotes in art-just-text-akn and validates contiguous comma numbering', () => {
    const quotedAscii =
      '<h2 class="article-num-akn">Art. 5</h2><span class="art-just-text-akn">1. Primo comma:<br>"1. Sostituzione uno.<br>2. Sostituzione due."<br>2. Secondo comma:<br>“3. Sostituzione tre.<br>a) Lettera citata.”<br>3. Terzo comma.</span>';
    const quotedTree = parseArticleHtml(quotedAscii);
    const quotedArt = selectProvision(quotedTree, { article: '5' }, { articleResponse: true });
    expect(quotedArt.status).toBe('found');
    if (quotedArt.status !== 'found') throw new Error('Expected Art. 5.');
    expect(outlineCommi(quotedArt.node).map((item) => item.label)).toEqual(['1', '2', '3']);
    const comma2 = selectProvision(
      quotedTree,
      { article: '5', comma: '2' },
      { articleResponse: true },
    );
    expect(comma2.status === 'found' && comma2.nodes.map(renderLegalText)).toEqual([
      '2. Secondo comma:\n“3. Sostituzione tre.\na) Lettera citata.”',
    ]);

    const leadingZero =
      '<h2 class="article-num-akn">Art. 6</h2><span class="art-just-text-akn">01. Zero uno.<br>01-bis. Zero uno bis.<br>02. Zero due.<br>1. Uno.<br>1-bis. Uno bis.<br>1-ter. Uno ter.<br>2. Due.</span>';
    const leadingTree = parseArticleHtml(leadingZero);
    const leadingArt = selectProvision(leadingTree, { article: '6' }, { articleResponse: true });
    expect(leadingArt.status).toBe('found');
    if (leadingArt.status !== 'found') throw new Error('Expected Art. 6.');
    expect(outlineCommi(leadingArt.node).map((item) => item.label)).toEqual([
      '01',
      '01-bis',
      '02',
      '1',
      '1-bis',
      '1-ter',
      '2',
    ]);

    const failClosedCases: ReadonlyArray<[string, string]> = [
      ['unclosed ASCII quote', '1. Testo "aperto.<br>2. Secondo.'],
      ['unclosed guillemet', '1. Testo «aperto.<br>2. Secondo.'],
      ['stray closing guillemet', '1. Testo chiuso».<br>2. Secondo.'],
      ['stray closing curly quote', '1. Testo chiuso”.<br>2. Secondo.'],
      ['gapped increasing sequence', '1. Uno.<br>3. Tre.'],
      ['starts at 2', '2. Due.<br>3. Tre.'],
      ['starts with suffix', '1-bis. Uno bis.<br>2. Due.'],
      ['duplicate comma', '1. Uno.<br>1. Uno ancora.'],
      ['reversed suffix', '1. Uno.<br>1-ter. Uno ter.<br>1-bis. Uno bis.'],
      ['unknown suffix', '1. Uno.<br>1-foo. Sconosciuto.<br>2. Due.'],
      ['leading zero after 1', '1. Uno.<br>02. Zero due.'],
      ['suffixed base jump', '1. Uno.<br>2-bis. Due bis.'],
    ];
    for (const [name, body] of failClosedCases) {
      const html = `<h2 class="article-num-akn">Art. 7</h2><span class="art-just-text-akn">${body}</span>`;
      const tree = parseArticleHtml(html);
      const art = selectProvision(tree, { article: '7' }, { articleResponse: true });
      expect(art.status, name).toBe('found');
      if (art.status !== 'found') throw new Error('Expected Art. 7.');
      expect(outlineCommi(art.node), name).toEqual([]);
      expect(
        selectProvision(tree, { article: '7', comma: '1' }, { articleResponse: true }),
        name,
      ).toEqual({
        status: 'unsupported_address',
      });
    }
  });

  it('parses pointedList-rest-akn letter items in captured TUIR art. 10 and leaves non-letter items unwrapped', () => {
    const html = readFixture('normattiva-tuir-art10.html');
    const tree = parseArticleHtml(html);
    const eBis = selectProvision(
      tree,
      { article: '10', comma: '1', letter: 'e-bis' },
      { articleResponse: true },
    );
    expect(eBis.status).toBe('found');
    if (eBis.status !== 'found') throw new Error('Expected TUIR art. 10 comma 1 lettera e-bis.');
    const eBisText = eBis.nodes.map(renderLegalText).join('\n\n');
    expect(eBisText).toMatch(
      /^e-bis\) i contributi versati alle forme pensionistiche complementari/,
    );
    expect(eBisText).toContain('decreto legislativo 5 dicembre 2005, n. 252');

    const eTer = selectProvision(
      tree,
      { article: '10', comma: '1', letter: 'e-ter' },
      { articleResponse: true },
    );
    expect(eTer.status).toBe('found');
    if (eTer.status !== 'found') throw new Error('Expected TUIR art. 10 comma 1 lettera e-ter.');
    expect(eTer.nodes.map(renderLegalText).join('\n\n')).toContain(
      "((iscritti all'Anagrafe dei fondi sanitari integrativi",
    );

    const comma1 = selectProvision(tree, { article: '10', comma: '1' }, { articleResponse: true });
    expect(comma1.status).toBe('found');
    if (comma1.status !== 'found') throw new Error('Expected TUIR art. 10 comma 1.');
    const comma1Text = comma1.nodes.map(renderLegalText).join('\n\n');
    expect(comma1Text).toMatch(/^1\. Dal reddito complessivo si deducono/);
    expect(comma1Text).not.toContain('e-bis) e-bis)');
    expect(comma1Text).toContain('l-quater) le erogazioni liberali in denaro');

    const nonLetterHtml =
      '<h2 class="article-num-akn">Art. 2</h2><div class="art-commi-div-akn"><div class="art-comma-div-akn"><span class="comma-num-akn">1.</span> Introduzione:<div class="pointedList-rest-akn">1) punto numerico;</div><div class="pointedList-rest-akn">Nota senza lettera.</div><div class="pointedList-rest-akn">a) lettera vera.</div></div></div>';
    const nonLetterTree = parseArticleHtml(nonLetterHtml);
    const letterA = selectProvision(
      nonLetterTree,
      { article: '2', comma: '1', letter: 'a' },
      { articleResponse: true },
    );
    expect(letterA.status === 'found' && letterA.nodes.map(renderLegalText)).toEqual([
      'a) lettera vera.',
    ]);
    expect(
      selectProvision(
        nonLetterTree,
        { article: '2', comma: '1', letter: 'nota' },
        { articleResponse: true },
      ),
    ).toEqual({ status: 'selector_absent', cause: 'letter_absent' });
    const wholeComma = selectProvision(
      nonLetterTree,
      { article: '2', comma: '1' },
      { articleResponse: true },
    );
    expect(
      wholeComma.status === 'found' && wholeComma.nodes.map(renderLegalText).join(''),
    ).toContain('1) punto numerico;');
    expect(
      wholeComma.status === 'found' && wholeComma.nodes.map(renderLegalText).join(''),
    ).toContain('Nota senza lettera.');
  });

  it('parses worst-case art-just-text-akn inputs in linear time', () => {
    const wrap = (body: string) =>
      `<h2 class="article-num-akn">Art. 1</h2><span class="art-just-text-akn">${body}</span>`;
    assertLinearTime(parseArticleHtml, [
      ['unclosed guillemets', (n) => wrap(`1. ${'«'.repeat(n)}`)],
      ['unclosed ASCII quotes', (n) => wrap(`1. ${'"'.repeat(n)}`)],
      ['unclosed curly quotes', (n) => wrap(`1. ${'“'.repeat(n)}`)],
      ['repeated double-parens', (n) => wrap(`1. Prima.<br>${'(( '.repeat(Math.floor(n / 3))}`)],
      ['long letter-candidate line', (n) => wrap(`1. Prima.<br>${'a'.repeat(n)}\n`)],
      ['repeated crlf whitespace', (n) => wrap(`1. ${'  \r\n'.repeat(Math.floor(n / 4))}`)],
      [
        'long dotted-comma backtrack shape',
        (n) =>
          wrap(`1. Prima.<br>1${' '.repeat(Math.floor(n / 2))}-${' '.repeat(Math.floor(n / 2))}`),
      ],
    ]);
  }, 0);

  it('parses unarticled attachment-just-text annexes, table-akn, art_aggiornamento-akn, and leading <br> without duplicating labels', () => {
    const dlgs81 = parseArticleHtml(readFixture('normattiva-dlgs81-2008-annex1-art1.html'));
    expect(isAttachmentIndex(dlgs81)).toBe(false);
    expect(unarticledAnnexLabel(dlgs81)).toBe('ALLEGATO I');
    const dlgs81Text = renderLegalText(dlgs81);
    expect(dlgs81Text.startsWith('ALLEGATO I\n\n')).toBe(true);
    expect(dlgs81Text).not.toMatch(/^ALLEGATO I\s+ALLEGATO I/);
    expect(dlgs81Text).toContain('FATTISPECIE');
    expect(dlgs81Text).toContain('Euro 3.000');

    const dlgs206 = parseArticleHtml(
      readFixture('normattiva-dlgs206-2005-annex2-art1septies-20261205.html'),
    );
    expect(isAttachmentIndex(dlgs206)).toBe(false);
    expect(unarticledAnnexLabel(dlgs206)).toBe('Allegato II-septies');
    const dlgs206Text = renderLegalText(dlgs206);
    expect(dlgs206Text.startsWith('Allegato II-septies\n\n')).toBe(true);
    expect(dlgs206Text).not.toMatch(/^Allegato II-septies\s+Allegato II-septies/);
    expect(dlgs206Text).toContain('19 giugno 2026');

    const dlgs81Bis = parseArticleHtml(readFixture('normattiva-dlgs81-2008-annex1-art2.html'));
    expect(isAttachmentIndex(dlgs81Bis)).toBe(false);
    expect(unarticledAnnexLabel(dlgs81Bis)).toBe('Allegato I-bis');
    const dlgs81BisText = renderLegalText(dlgs81Bis);
    expect(dlgs81BisText.startsWith('Allegato I-bis\n\n')).toBe(true);
    expect(dlgs81BisText).toContain('DECURTAZIONE DI CREDITI');

    const arabic = parseArticleHtml(
      '<div class="bodyTesto"><span class="attachment-just-text"><br>  <br>ALLEGATO 1<br>Tabella tecnica.</span><span class="table-akn"><table><tr><td>Riga 1</td></tr></table></span><div class="art_aggiornamento-akn">Nota finale.</div></div>',
    );
    expect(unarticledAnnexLabel(arabic)).toBe('ALLEGATO 1');
    expect(printedAnnexNumber(arabic)).toBe(1);
    const arabicText = renderLegalText(arabic);
    expect(arabicText.startsWith('ALLEGATO 1\nTabella tecnica.')).toBe(true);
    expect(arabicText).not.toMatch(/^ALLEGATO 1\s+ALLEGATO 1/);
    expect(arabicText).toContain('Tabella tecnica.');
    expect(arabicText).toContain('Riga 1');
    expect(arabicText).toContain('Nota finale.');

    const articulatedRoman = parseArticleHtml(
      '<span class="attachment-just-text">Allegato I.1<br>Art. 1<br>1. Definizioni.</span>',
    );
    expect(unarticledAnnexLabel(articulatedRoman)).toBeUndefined();
    expect(
      selectProvision(articulatedRoman, { article: '1', annex: 2 }, { articleResponse: true })
        .status,
    ).toBe('found');
  });

  it('detects INDICE ALLEGATI and rejects non-index attachment lists', () => {
    const dlgs36 = parseArticleHtml(readFixture('normattiva-dlgs36-2023-annex1-art1.html'));
    expect(isAttachmentIndex(dlgs36)).toBe(true);
    expect(unarticledAnnexLabel(dlgs36)).toBeUndefined();

    const mixedRefs = parseArticleHtml(
      '<span class="attachment-just-text">INDICE ALLEGATI<br>Allegato A<br>Titolo uno<br>Allegato II-bis.1<br>Riga 1<br>Riga 2<br>Riga 3<br>Allegato I 13<br>Allegato 1</span>',
    );
    expect(isAttachmentIndex(mixedRefs)).toBe(true);

    for (const [name, body] of [
      ['single entry', 'INDICE ALLEGATI<br>Allegato I.1<br>Solo uno'],
      ['prose before first entry', 'INDICE ALLEGATI<br>Premessa.<br>Allegato 1<br>Allegato 2'],
      ['four title lines', 'INDICE ALLEGATI<br>Allegato 1<br>1<br>2<br>3<br>4<br>Allegato 2'],
      ['contains article', 'INDICE ALLEGATI<br>Allegato 1<br>Allegato 2<br>Art. 1<br>Testo.'],
    ] as const) {
      const tree = parseArticleHtml(`<span class="attachment-just-text">${body}</span>`);
      expect(isAttachmentIndex(tree), name).toBe(false);
    }
  });

  it('distinguishes unrecognized-HTML throws from parser limit throws via isNoArticleHtmlError', () => {
    for (const html of [
      '<p>Risposta senza articolo.</p>',
      '<span class="attachment-just-text"><br>   <br></span>',
    ]) {
      let caught: unknown;
      try {
        parseArticleHtml(html);
      } catch (error) {
        caught = error;
      }
      expect(caught).toMatchObject(invalidArticle);
      expect(isNoArticleHtmlError(caught)).toBe(true);
      expect(Object.keys((caught as { data: Record<string, unknown> }).data)).toEqual(['reason']);
    }

    let limitError: unknown;
    try {
      parseArticleHtml(`${articleHeader}${'<span>'.repeat(256)}Testo.${'</span>'.repeat(256)}`);
    } catch (error) {
      limitError = error;
    }
    expect(limitError).toMatchObject(invalidArticle);
    expect(isNoArticleHtmlError(limitError)).toBe(false);
  });

  it('orders comma suffixes by shared ordinal rank and accepts multi-part hyphenated suffixes', () => {
    for (const [name, body] of [
      ['sexdecies/sexiesdecies', '1. Uno.<br>1-sexdecies. A.<br>1-sexiesdecies. B.'],
      ['novies/nonies', '1. Uno.<br>1-novies. A.<br>1-nonies. B.'],
      ['octiesdecies/duodevicies', '1. Uno.<br>1-octiesdecies. A.<br>1-duodevicies. B.'],
      ['noviesdecies/undevicies', '1. Uno.<br>1-noviesdecies. A.<br>1-undevicies. B.'],
    ] as const) {
      const tree = parseArticleHtml(
        `<h2 class="article-num-akn">Art. 8</h2><span class="art-just-text-akn">${body}</span>`,
      );
      const art = selectProvision(tree, { article: '8' }, { articleResponse: true });
      expect(art.status === 'found' ? outlineCommi(art.node) : undefined, name).toEqual([]);
    }

    const ordered = parseArticleHtml(
      '<h2 class="article-num-akn">Art. 8</h2><span class="art-just-text-akn">1. Uno.<br>1-quindecies. A.<br>1-sex-decies. B.<br>1-undevicies. C.<br>1-vicies-semel. D.<br>1-tricies. E.<br>2. Due.<br>2-vicies-semel. F.</span>',
    );
    const art = selectProvision(ordered, { article: '8' }, { articleResponse: true });
    expect(art.status === 'found' ? outlineCommi(art.node).map((c) => c.label) : []).toEqual([
      '1',
      '1-quindecies',
      '1-sex-decies',
      '1-undevicies',
      '1-vicies-semel',
      '1-tricies',
      '2',
      '2-vicies-semel',
    ]);
    const picked = selectProvision(
      ordered,
      { article: '8', comma: '2-vicies-semel' },
      { articleResponse: true },
    );
    expect(picked.status === 'found' && picked.nodes.map(renderLegalText)).toEqual([
      '2-vicies-semel. F.',
    ]);
  });

  it('parses worst-case INDICE ALLEGATI and hyphenated comma shapes in linear time', () => {
    assertLinearTime(
      (html) => {
        const tree = parseArticleHtml(html);
        expect(isAttachmentIndex(tree)).toBe(false);
      },
      [
        [
          'long Allegato line ending in newline',
          (n) =>
            `<span class="attachment-just-text">INDICE ALLEGATI\nAllegato ${'A'.repeat(n)}\ny</span>`,
        ],
        [
          'long Roman Allegato line ending in newline',
          (n) =>
            `<span class="attachment-just-text">INDICE ALLEGATI\nAllegato ${'I'.repeat(n)}\ny</span>`,
        ],
        [
          'repeated crlf in INDICE ALLEGATI',
          (n) =>
            `<span class="attachment-just-text">INDICE ALLEGATI\n${'  \r\n'.repeat(Math.floor(n / 4))}Allegato 1</span>`,
        ],
        [
          'long two-part comma suffix',
          (n) =>
            `<h2 class="article-num-akn">Art. 1</h2><span class="art-just-text-akn">1-${' '.repeat(Math.floor(n / 4))}${'a'.repeat(Math.floor(n / 4))}-${'b'.repeat(Math.floor(n / 4))}\ny</span>`,
        ],
      ],
    );
    assertLinearTime(
      (html) => {
        const tree = parseArticleHtml(html);
        expect(isAttachmentIndex(tree)).toBe(true);
      },
      [
        [
          'many INDICE ALLEGATI entries',
          (n) =>
            `<span class="attachment-just-text">INDICE ALLEGATI\n${'Allegato I.1\n'.repeat(Math.floor(n / 13))}</span>`,
        ],
      ],
    );
  }, 0);
});

describe('provision selectors', () => {
  const article = (body: string) => `<h2 class="article-num-akn">Art. 5</h2>${body}`;
  const comma = (label: string, body: string) =>
    `<div class="art-comma-div-akn"><span class="comma-num-akn">${label}</span> ${body}</div>`;
  const letter = (label: string) =>
    `<div class="art-lettera-div-akn"><span class="lettera-num-akn">${label}</span> Lettera.</div>`;
  const tree = parseArticleHtml(
    article(
      comma('1.', `Alinea:${letter('a)')}${letter('b)')}`) +
        comma('2.', 'Doppio.') +
        comma('2.', 'Ripetuto.') +
        comma('3.', 'Ultimo.'),
    ),
  );
  const absences = [
    [{ comma: '9' }, 'comma_absent'],
    [{ comma: '9', letter: 'a' }, 'comma_absent'],
    [{ comma: '1..9' }, 'comma_absent'],
    [{ comma: '9..3' }, 'comma_absent'],
    [{ comma: '3..1' }, 'comma_absent'],
    [{ comma: '1', letter: 'z' }, 'letter_absent'],
    [{ comma: '2' }, 'comma_repeated'],
    [{ comma: '2', letter: 'a' }, 'comma_repeated'],
    [{ comma: '1..2' }, 'comma_repeated'],
    [{ comma: '2..3' }, 'comma_repeated'],
    [{ comma: '3..2' }, 'comma_repeated'],
  ] as const;

  it('keeps every selector miss, letters, and ranges spanning a repeated label', () => {
    const whole = selectProvision(tree, { article: '5' });
    if (whole.status !== 'found') throw new Error('Expected art. 5.');
    expect(outlineCommi(whole.node).map((item) => item.label)).toEqual(['1', '2', '2', '3']);
    const spanning = selectProvision(tree, { article: '5', comma: '1..3' });
    expect(spanning.status === 'found' && spanning.nodes.map(renderLegalText)).toEqual([
      '1. Alinea:\n\na) Lettera.\n\nb) Lettera.',
      '2. Doppio.',
      '2. Ripetuto.',
      '3. Ultimo.',
    ]);
    const letterB = selectProvision(tree, { article: '5', comma: '1', letter: 'b' });
    expect(letterB.status === 'found' && letterB.nodes.map(renderLegalText)).toEqual([
      'b) Lettera.',
    ]);
    for (const [address] of absences) {
      expect(selectProvision(tree, { article: '5', ...address }).status).toBe('selector_absent');
    }
  });

  it.each(absences)('reports %j as %s', (address, cause) => {
    expect(selectProvision(tree, { article: '5', ...address })).toEqual({
      status: 'selector_absent',
      cause,
    });
  });

  it('distinguishes decimal articles and matches extended suffix synonyms by ordinal', () => {
    const doc: LegalNode = {
      kind: 'document',
      label: '',
      children: [
        { kind: 'article', label: 'Art. 35.', children: ['trentacinque'] },
        { kind: 'article', label: 'Art. 35.1.', children: ['trentacinque-uno'] },
        { kind: 'article', label: 'Art. 35.2.', children: ['trentacinque-due'] },
        { kind: 'article', label: 'Art. 90-bis.', children: ['novanta-bis'] },
        { kind: 'article', label: 'Art. 90-bis.1.', children: ['novanta-bis-uno'] },
        { kind: 'article', label: 'Art. 518-undevicies.', children: ['undevicies'] },
        { kind: 'article', label: 'Art. 609-nonies.', children: ['nonies'] },
        { kind: 'article', label: 'Art. 98-vicies-semel.', children: ['viciessemel'] },
        { kind: 'article', label: 'Art. 2-sex-decies.', children: ['sexdecies'] },
        { kind: 'article', label: 'Art. 98-tricies.', children: ['tricies'] },
      ],
    };
    const read = (address: Parameters<typeof selectProvision>[1]) => {
      const res = selectProvision(doc, address);
      return res.status === 'found' ? res.node.children[0] : res.status;
    };
    expect(read({ article: '35' })).toBe('trentacinque');
    expect(read({ article: '35.1' })).toBe('trentacinque-uno');
    expect(read({ article: '35.2' })).toBe('trentacinque-due');
    expect(read({ article: '90', suffix: 'bis' })).toBe('novanta-bis');
    expect(read({ article: '90', suffix: 'bis.1' })).toBe('novanta-bis-uno');
    expect(read({ article: '518', suffix: 'noviesdecies' })).toBe('undevicies');
    expect(read({ article: '518', suffix: 'undevicies' })).toBe('undevicies');
    expect(read({ article: '609', suffix: 'novies' })).toBe('nonies');
    expect(read({ article: '609', suffix: 'nonies' })).toBe('nonies');
    expect(read({ article: '98', suffix: 'viciessemel' })).toBe('viciessemel');
    expect(read({ article: '2', suffix: 'sexiesdecies' })).toBe('sexdecies');
    expect(read({ article: '98', suffix: 'tricies' })).toBe('tricies');
    expect(legalLabel('article', 'Art. 5.0')).toBeUndefined();
    expect(legalLabel('article', 'Art. 5.01')).toBeUndefined();
    expect(legalLabel('article', 'Art. 5.1.2')).toBeUndefined();
    expect(legalLabel('article', 'Art. 5-bis.0')).toBeUndefined();
    expect(legalLabel('article', 'Art. 5.1-bis')).toBeUndefined();
    expect(legalLabel('article', 'Art. 314/2')).toBeUndefined();
    expect(legalLabel('article', 'Art.1')).toBeUndefined();
  });

  it('keeps Roman-numeral annexes readable in article responses without relaxing export position checks', () => {
    const romanDoc: LegalNode = {
      kind: 'document',
      label: '',
      children: [
        {
          kind: 'annex',
          label: 'Allegato I.1',
          children: [{ kind: 'article', label: 'Art. 1', children: ['Testo I.1.'] }],
        },
      ],
    };
    expect(
      selectProvision(romanDoc, { article: '1', annex: 2 }, { articleResponse: true }),
    ).toMatchObject({
      status: 'found',
      node: { label: 'Art. 1' },
    });
    // Export mode still rejects an unnumbered/Roman annex unless codeAnnex is true.
    expect(selectProvision(romanDoc, { article: '1', annex: 1 })).toEqual({
      status: 'article_absent',
    });
    const higherArabic: LegalNode = {
      kind: 'document',
      label: '',
      children: [
        {
          kind: 'annex',
          label: 'ALLEGATO 3',
          children: [{ kind: 'article', label: 'Art. 1', children: ['Tre.'] }],
        },
      ],
    };
    expect(
      selectProvision(higherArabic, { article: '1', annex: 2 }, { articleResponse: true }),
    ).toEqual({ status: 'article_absent' });
    const overflowArabic: LegalNode = {
      kind: 'document',
      label: '',
      children: [
        {
          kind: 'annex',
          label: `ALLEGATO ${'9'.repeat(400)}`,
          children: [{ kind: 'article', label: 'Art. 1', children: ['Troppo.'] }],
        },
      ],
    };
    expect(
      selectProvision(overflowArabic, { article: '1', annex: 2 }, { articleResponse: true }),
    ).toEqual({ status: 'article_absent' });
    expect(printedAnnexNumber(overflowArabic)).toBeUndefined();
    expect(printedAnnexNumber(romanDoc)).toBeUndefined();
    expect(printedAnnexNumber(higherArabic)).toBe(3);
    expect(
      printedAnnexNumber({
        kind: 'document',
        label: '',
        children: [
          { kind: 'annex', label: 'ALLEGATO 1', children: [] },
          { kind: 'annex', label: 'ALLEGATO 2', children: [] },
        ],
      }),
    ).toBeUndefined();
    expect(printedAnnexNumber({ kind: 'document', label: '', children: [] })).toBeUndefined();
    expect(
      printedAnnexNumber({
        kind: 'document',
        label: '',
        children: [
          { kind: 'annex', label: 'Indice generale', children: [] },
          { kind: 'annex', label: 'ALLEGATO 2 Norme', children: [] },
        ],
      }),
    ).toBe(2);
  });

  it('accepts two-part hyphenated comma and letter suffixes and keeps range selection consistent', () => {
    expect(legalLabel('comma', '2-sex-decies.')).toBe('2-sex-decies');
    expect(legalLabel('comma', '2-vicies-semel.')).toBe('2-vicies-semel');
    expect(legalLabel('comma', '2-a-b-c.')).toBeUndefined();
    expect(legalLabel('letter', 'a-sex-decies)')).toBe('a-sex-decies');
    expect(legalLabel('letter', 'a-b-c-d)')).toBeUndefined();
    const doc: LegalNode = {
      kind: 'document',
      label: '',
      children: [
        {
          kind: 'article',
          label: 'Art. 1',
          children: [
            {
              kind: 'comma',
              label: '2-sex-decies.',
              children: [{ kind: 'letter', label: 'a-sex-decies)', children: ['Voce.'] }],
            },
            { kind: 'comma', label: '2-vicies-semel.', children: ['Altro.'] },
          ],
        },
      ],
    };
    expect(
      selectProvision(doc, { article: '1', comma: '2-sex-decies', letter: 'a-sex-decies' }),
    ).toMatchObject({ status: 'found', nodes: [{ label: 'a-sex-decies)' }] });
    expect(
      selectProvision(doc, { article: '1', comma: '2-sex-decies..2-vicies-semel' }),
    ).toMatchObject({
      status: 'found',
      nodes: [{ label: '2-sex-decies.' }, { label: '2-vicies-semel.' }],
    });
  });

  it('keeps attachment splitting, legalLabel, and selectPart linear on adversarial inputs', () => {
    const tinyTree: LegalNode = {
      kind: 'document',
      label: '',
      children: [{ kind: 'article', label: 'Art. 1.', children: ['Testo.'] }],
    };
    assertLinearTime(
      (input) => {
        expect(splitAttachmentArticle(input)).toBeUndefined();
      },
      [
        ['repeated - art', (n) => ' - art '.repeat(Math.ceil(n / 7))],
        ['repeated dashes', (n) => `${'-'.repeat(n)}art.`],
        ['long spaces before newline', (n) => `A${' '.repeat(n)}\ny`],
        ['repeated crlf', (n) => '  \r\n'.repeat(Math.ceil(n / 4))],
      ],
    );
    assertLinearTime(
      (input) => {
        expect(legalLabel('article', input)).toBe('1');
      },
      [
        ['spaces after art 1', (n) => `Art. 1${' '.repeat(n)}\ny`],
        ['repeated - after art 1', (n) => `Art. 1${' - '.repeat(Math.ceil(n / 3))}x`],
      ],
    );
    assertLinearTime(
      (input) => {
        expect(legalLabel('article', input)).toBe('1-vicies');
      },
      [['spaces after vicies', (n) => `Art. 1-vicies${' '.repeat(n)}x`]],
    );
    assertLinearTime(
      (input) => {
        expect(legalLabel('article', input)).toBeUndefined();
      },
      [['repeated crlf after art', (n) => `Art.${'  \r\n'.repeat(Math.ceil(n / 4))}`]],
    );
    assertLinearTime(
      (input) => {
        expect(selectPart(tinyTree, input)).toEqual({ candidate_paths: [] });
      },
      [
        ['dotted article tail', (n) => `art. 1${'.a'.repeat(Math.ceil(n / 2))} `],
        ['repeated vicies suffix', (n) => `Allegato ${'a vicies '.repeat(Math.ceil(n / 9))}x`],
        ['long line ending in newline', (n) => `Allegato ${' '.repeat(n)}\ny`],
        ['repeated crlf in selector', (n) => `Art.${'  \r\n'.repeat(Math.ceil(n / 4))}y`],
        ['repeated spaces around dashes', (n) => `Allegato ${' - '.repeat(Math.ceil(n / 3))}x`],
      ],
    );

    const attachmentPlaceholder =
      '<attachments><attachment eId="att_1"><document><mainBody><article eId="art_1_annex"><num>Art. 1</num><p>Allegato separato.</p></article></mainBody></document></attachment></attachments>';
    assertLinearTime(
      (input) => {
        const parsed = parseAkn(xml.replace(attachmentPlaceholder, input));
        expect(parsed.tree.children.length).toBeGreaterThan(0);
      },
      [
        [
          'long continuation label',
          (n) =>
            `<attachments><attachment><doc name="a-art. 1"><mainBody><p>x</p></mainBody></doc></attachment><attachment><doc name="${'a-'.repeat(Math.ceil(n / 2))}b"><mainBody><p>y</p></mainBody></doc></attachment></attachments>`,
        ],
        [
          'long matching prefix',
          (n) => {
            const prefix = `${'a-'.repeat(Math.ceil(n / 4))}a`;
            return `<attachments><attachment><doc name="${prefix}-art. 1"><mainBody><p>x</p></mainBody></doc></attachment><attachment><doc name="${prefix}-b"><mainBody><p>y</p></mainBody></doc></attachment></attachments>`;
          },
        ],
      ],
    );
  });
});

// Verbatim Normattiva articoloHtml captures from live API responses.
const capturedL222Art1AbsentHtml =
  '<div class="bodyTesto">\n        <h2 class="preamble-title-akn"></h2>\n        <h2 class="preamble-end-akn"></h2>\n        <h2 class="article-num-akn" id="art_1">Art. 1</h2>\n        <span class="art-just-text-akn"> NON ANCORA ESISTENTE O VIGENTE\n            <br>\n            \n        </span>\n    </div>';

const capturedDlgs36Art50Html =
  "<div class=\"bodyTesto\">\n        <h2 class=\"preamble-title-akn\"></h2>\n        <h2 class=\"preamble-end-akn\"></h2>\n        <h2 class=\"article-num-akn\" id=\"art_50\">Art. 50</h2>\n        <div class=\"article-heading-akn\"> Procedure per l'affidamento</div>\n        <span class=\"art-just-text-akn\">\n            <br>\n             \n            <br>\n             1. Salvo quanto previsto dagli articoli 62 e 63, le stazioni appaltanti procedono all'affidamento dei contratti di lavori, servizi e forniture di importo inferiore alle soglie di cui all'articolo 14 con le seguenti modalit&agrave;: \n            <br>\n             a) affidamento diretto per lavori di importo inferiore a 150.000 euro, anche senza consultazione di pi&ugrave; operatori economici, assicurando che siano scelti soggetti in possesso di documentate esperienze pregresse idonee all'esecuzione delle prestazioni contrattuali anche individuati tra gli iscritti in elenchi o albi istituiti dalla stazione appaltante; \n            <br>\n             b) affidamento diretto dei servizi e forniture, ivi compresi i servizi di ingegneria e architettura e l'attivit&agrave; di progettazione, di importo inferiore a 140.000 euro, anche senza consultazione di pi&ugrave; operatori economici, assicurando che siano scelti soggetti in possesso di documentate esperienze pregresse idonee all'esecuzione delle prestazioni contrattuali, anche individuati tra gli iscritti in elenchi o albi istituiti dalla stazione appaltante; \n            <br>\n             c) procedura negoziata senza bando, previa consultazione di almeno cinque operatori economici, ove esistenti, individuati in base a indagini di mercato o tramite elenchi di operatori economici, per i lavori di importo pari o superiore a 150.000 euro e inferiore a 1 milione di euro; \n            <br>\n             d) procedura negoziata senza bando, previa consultazione di almeno dieci operatori economici, ove esistenti, individuati in base a indagini di mercato o tramite elenchi di operatori economici, per lavori di importo pari o superiore a 1 milione di euro e fino alle soglie di cui all'articolo 14, salva la possibilit&agrave; di ricorrere alle procedure di scelta del contraente di cui alla Parte IV del presente Libro; \n            <br>\n             e) procedura negoziata senza bando, previa consultazione di almeno cinque operatori economici, ove esistenti, individuati in base ad indagini di mercato o tramite elenchi di operatori economici, per l'affidamento di servizi e forniture, ivi compresi i servizi di ingegneria e architettura e l'attivit&agrave; di progettazione, di importo pari o superiore a 140.000 euro e fino alle soglie di cui all'articolo 14. \n            <br>\n             2. Gli elenchi e le indagini di mercato sono gestiti con le modalit&agrave; previste nell'allegato II.1. Per la selezione degli operatori da invitare alle procedure negoziate, le stazioni appaltanti non possono utilizzare il sorteggio o altro metodo di estrazione casuale dei nominativi, se non in presenza di situazioni particolari e specificamente motivate, nei casi in cui non risulti praticabile nessun altro metodo di selezione degli operatori. Le stazioni appaltanti pubblicano sul proprio sito istituzionale i nominativi degli operatori consultati nell'ambito delle procedure di cui al comma 1. \n            <br>\n             2-bis. \n            <div class=\"ins-akn\" eId=\"ins_1\">((Le stazioni appaltanti pubblicano sul proprio sito l'avvio di una consultazione ai sensi del comma 1, lettere c), d) ed e).))</div>\n             \n            <br>\n             3. \n            <div class=\"ins-akn\" eId=\"ins_2\">((COMMA ABROGATO DAL <a href=\"http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legislativo:2024-12-31;209\" target=\"_blank\">D.LGS. 31 DICEMBRE 2024, N. 209</a>))</div>\n            . \n            <br>\n             4. Per gli affidamenti di cui al comma 1, lettere c), d) ed e), le stazioni appaltanti procedono all'aggiudicazione dei relativi appalti sulla base del criterio dell'offerta economicamente pi&ugrave; vantaggiosa oppure del prezzo pi&ugrave; basso ad eccezione delle ipotesi di cui all'articolo 108, comma 2. \n            <br>\n             5. Le imprese pubbliche, per i contratti di lavori, forniture e servizi di importo inferiore alle soglie europee di cui all'articolo 14, rientranti nell'ambito definito dagli articoli da 146 a 152, applicano la disciplina stabilita nei rispettivi regolamenti, la quale, se i contratti presentano un interesse transfrontaliero certo, deve essere conforme ai principi del Trattato sull'Unione europea a tutela della concorrenza. Gli altri soggetti di cui all'articolo 141, comma 1, secondo periodo, applicano la disciplina stabilita nei rispettivi regolamenti, la quale deve essere conforme ai predetti principi del Trattato sull'Unione europea. \n            <br>\n             6. Dopo la verifica dei requisiti dell'aggiudicatario la stazione appaltante pu&ograve; procedere all'esecuzione anticipata del contratto; nel caso di mancata stipulazione l'aggiudicatario ha diritto al rimborso delle spese sostenute per l'esecuzione dei lavori ordinati dal direttore dei lavori e, nel caso di servizi e forniture, per le prestazioni eseguite su ordine del direttore dell'esecuzione. \n            <br>\n             7. Per i contratti di cui alla presente Parte la stazione appaltante pu&ograve; sostituire il certificato di collaudo o il certificato di verifica di conformit&agrave; con il certificato di regolare esecuzione, rilasciato per i lavori dal direttore dei lavori e per le forniture e i servizi dal RUP o dal direttore dell'esecuzione, se nominato. Il certificato di regolare esecuzione &egrave; emesso non oltre tre mesi dalla data di ultimazione delle prestazioni oggetto del contratto. \n            <br>\n             8. I bandi e gli avvisi di pre-informazione relativi ai contratti di cui alla presente Parte sono pubblicati a livello nazionale con le modalit&agrave; di cui all'articolo 85, con esclusione della trasmissione del bando di gara all'Ufficio delle pubblicazioni dell'Unione europea. \n            <br>\n             9. Con le stesse modalit&agrave; di cui al comma 8 &egrave; pubblicato l'avviso sui risultati delle procedure di affidamento di cui al presente articolo. Nei casi di cui alle lettere c), d) ed e) del comma 1, tale avviso contiene anche l'indicazione dei soggetti invitati. \n            <br>\n            \n        </span>\n    </div>";

const capturedDlgs36Art1Html =
  '<div class="bodyTesto">\n        <h2 class="preamble-title-akn"></h2>\n        <h2 class="preamble-end-akn"></h2>\n        <h2 class="article-num-akn" id="art_1">Art. 1</h2>\n        <span class="art-just-text-akn"> IL PRESIDENTE DELLA REPUBBLICA \n            <br>\n             \n            <br>\n             Visti gli <a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:costituzione:1947-12-27~art76" target="_blank">articoli 76</a> e <a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:costituzione:1947-12-27~art87" target="_blank">87 della Costituzione</a>; \n            <br>\n             Visto l\'<a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:1988-08-23;400~art14" target="_blank">articolo 14 della legge 23 agosto 1988, n. 400</a>; \n            <br>\n             Vista la <a href="http://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX:32014L0023" target="_blank">direttiva 2014/23/UE del Parlamento europeo e del Consiglio, del 26 febbraio 2014</a>, sull\'aggiudicazione dei contratti di concessione; \n            <br>\n             Vista la <a href="http://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX:32014L0024" target="_blank">direttiva 2014/24/UE del Parlamento europeo e del Consiglio, del 26 febbraio 2014</a>, sugli appalti pubblici e che abroga la <a href="http://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX:32004L0018" target="_blank">direttiva 2004/18/CE</a>; \n            <br>\n             Vista la <a href="http://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX:32014L0025" target="_blank">direttiva 2014/25/UE del Parlamento europeo e del Consiglio, del 26 febbraio 2014</a>, sulle procedure d\'appalto degli enti erogatori nei settori dell\'acqua, dell\'energia, dei trasporti e dei servizi postali e che abroga la <a href="http://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX:32004L0017" target="_blank">direttiva 2004/17/CE</a>; \n            <br>\n             Vista la <a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:2012-12-24;234" target="_blank">legge 24 dicembre 2012, n. 234</a>, recante &laquo;Norme generali sulla partecipazione dell\'Italia alla formazione e all\'attuazione della normativa e delle politiche dell\'Unione europea&raquo;; \n            <br>\n             Visto il <a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legislativo:2016-04-18;50" target="_blank">decreto legislativo 18 aprile 2016, n. 50</a>, recante &laquo;<a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legislativo:2006-04-12;163" target="_blank">Codice dei contratti pubblici</a>&raquo;; \n            <br>\n             Vista la <a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:2022-06-21;78" target="_blank">legge 21 giugno 2022, n. 78</a>, recante &laquo;Delega al Governo in materia di contratti pubblici&raquo;; \n            <br>\n             Visto, in particolare, l\'articolo 1, comma 4, della citata <a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:2022-06-21;78" target="_blank">legge 21 giugno 2022, n. 78</a>, il quale prevede che il Governo pu&ograve; avvalersi della facolt&agrave; di cui all\'articolo 14, numero 2°, del testo unico delle leggi sul Consiglio di Stato, di cui al <a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:regio.decreto:1924-06-26;1054" target="_blank">regio decreto 26 giugno 1924, n. 1054</a>; \n            <br>\n             Vista la nota in data 28 giugno 2022 con la quale il Presidente del Consiglio dei ministri ha affidato la formulazione del progetto di decreto legislativo recante la disciplina dei contratti pubblici al Consiglio di Stato, ai sensi dell\'<a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:2022-06-21;78~art1-com4" target="_blank">articolo 1, comma 4, della legge 21 giugno 2022, n. 78</a>; \n            <br>\n             Visto il decreto del Presidente del <a href="https://e-justice.europa.eu/ecli/ECLI::::" target="_blank">Consiglio di Stato in data 4 luglio 2022</a>, con il quale la formulazione di detto progetto &egrave; stata deferita ad una commissione speciale e ne &egrave; stata stabilita la composizione; \n            <br>\n             Visto lo schema di "<a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legislativo:2006-04-12;163" target="_blank">Codice dei contratti pubblici</a> in attuazione dell\'<a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:2022-06-21;78~art1" target="_blank">articolo 1 della legge 21 giugno 2022, n. 78</a>, recante &laquo;Delega al Governo in materia di contratti pubblici&raquo;", redatto da detta commissione speciale e trasmesso al Governo dal <a href="https://e-justice.europa.eu/ecli/ECLI::::" target="_blank">Consiglio di Stato in data 27 ottobre 2022</a> -<a href="https://e-justice.europa.eu/ecli/ECLI::::" target="_blank">7 dicembre 2022</a>; \n            <br>\n             Vista la preliminare deliberazione del Consiglio dei ministri, adottata nella riunione del 16 dicembre 2022; \n            <br>\n             Acquisito il parere della Conferenza unificata di cui all\'<a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legislativo:2023-01-26;281~art8" target="_blank">articolo 8 del decreto legislativo 28 agosto 1997, n. 281, reso in data 26 gennaio 2023</a>; \n            <br>\n             Acquisiti i pareri delle competenti commissioni della Camera dei deputati e del Senato della Repubblica; \n            <br>\n             Vista la deliberazione del Consiglio dei ministri, adottata nella riunione del 28 marzo 2023; \n            <br>\n             Sulla proposta del Presidente del Consiglio dei ministri e del Ministro delle infrastrutture e dei trasporti, di concerto con i Ministri per gli affari europei, il Sud, le politiche di coesione e il PNRR, per le riforme istituzionali e la semplificazione normativa, per le disabilit&agrave;, degli affari esteri e della cooperazione internazionale, dell\'interno, della giustizia, della difesa, dell\'economia e delle finanze, delle imprese e del made in Italy, dell\'ambiente e della sicurezza energetica, del lavoro e delle politiche sociali, e della cultura; \n            <br>\n             \n            <br>\n             EMANA il seguente decreto legislativo: \n            <br>\n             \n            <br>\n             Articolo 1. \n            <br>\n             \n            <br>\n             Principio del risultato. \n            <br>\n             \n            <br>\n             1. Le stazioni appaltanti e gli enti concedenti perseguono il risultato dell\'affidamento del contratto e della sua esecuzione con la massima tempestivit&agrave; e il migliore rapporto possibile tra qualit&agrave; e prezzo, nel rispetto dei principi di legalit&agrave;, trasparenza e concorrenza. \n            <br>\n             2. La concorrenza tra gli operatori economici &egrave; funzionale a conseguire il miglior risultato possibile nell\'affidare ed eseguire i contratti. La trasparenza &egrave; funzionale alla massima semplicit&agrave; e celerit&agrave; nella corretta applicazione delle regole del presente decreto, di seguito denominato &laquo;codice&raquo; e ne assicura la piena verificabilit&agrave;. \n            <br>\n             3. Il principio del risultato costituisce attuazione, nel settore dei contratti pubblici, del principio del buon andamento e dei correlati principi di efficienza, efficacia ed economicit&agrave;. Esso &egrave; perseguito nell\'interesse della comunit&agrave; e per il raggiungimento degli obiettivi dell\'Unione europea. \n            <br>\n             4. Il principio del risultato costituisce criterio prioritario per l\'esercizio del potere discrezionale e per l\'individuazione della regola del caso concreto, nonch&egrave; per: \n            <br>\n             a) valutare la responsabilit&agrave; del personale che svolge funzioni amministrative o tecniche nelle fasi di programmazione, progettazione, affidamento ed esecuzione dei contratti; \n            <br>\n             b) attribuire gli incentivi secondo le modalit&agrave; previste dalla contrattazione collettiva. \n            <br>\n            \n        </span>\n    </div>';

const capturedCostArt117Html =
  '<div class="bodyTesto">\n        <h2 class="preamble-title-akn"></h2>\n        <h2 class="preamble-end-akn"></h2>\n        <h2 class="article-num-akn" id="art_117">Art. 117</h2>\n        <span class="art-just-text-akn">\n            <br>\n             \n            <br>\n             La potest&agrave; legislativa &egrave; esercitata dallo Stato e dalle Regioni nel rispetto della Costituzione, nonch&egrave; dei vincoli derivanti dall\'ordinamento comunitario e dagli obblighi internazionali. \n            <br>\n             Lo Stato ha legislazione esclusiva nelle seguenti materie: \n            <br>\n             a) politica estera e rapporti internazionali dello Stato; rapporti dello Stato con l\'Unione europea; diritto di asilo e condizione giuridica dei cittadini di Stati non appartenenti all\'Unione europea; \n            <br>\n             b) immigrazione; \n            <br>\n             c) rapporti tra la Repubblica e le confessioni religiose; \n            <br>\n             d) difesa e Forze armate; sicurezza dello Stato; armi, munizioni ed esplosivi; \n            <br>\n             e) moneta, tutela del risparmio e mercati finanziari; tutela della concorrenza; sistema valutario; sistema tributario e contabile dello Stato; \n            <div class="ins-akn" eId="ins_1">((armonizzazione dei bilanci pubblici;))</div>\n             perequazione delle risorse finanziarie; \n            <div class="ins-akn" eId="ins_2">((19))</div>\n             \n            <br>\n             f) organi dello Stato e relative leggi elettorali; referendum statali; elezione del Parlamento europeo; \n            <br>\n             g) ordinamento e organizzazione amministrativa dello Stato e degli enti pubblici nazionali; \n            <br>\n             h) ordine pubblico e sicurezza, ad esclusione della polizia amministrativa locale; \n            <br>\n             i) cittadinanza, stato civile e anagrafi; \n            <br>\n             l) giurisdizione e norme processuali; ordinamento civile e penale; giustizia amministrativa; \n            <br>\n             m) determinazione dei livelli essenziali delle prestazioni concernenti i diritti civili e sociali che devono essere garantiti su tutto il territorio nazionale; \n            <br>\n             n) norme generali sull\'istruzione; \n            <br>\n             o) previdenza sociale; \n            <br>\n             p) legislazione elettorale, organi di governo e funzioni fondamentali di Comuni, Province e Citt&agrave; metropolitane; \n            <br>\n             q) dogane, protezione dei confini nazionali e profilassi internazionale; \n            <br>\n             r) pesi, misure e determinazione del tempo; coordinamento informativo statistico e informatico dei dati dell\'amministrazione statale, regionale e locale; opere dell\'ingegno; \n            <br>\n             s) tutela dell\'ambiente, dell\'ecosistema e dei beni culturali. \n            <br>\n             Sono materie di legislazione concorrente quelle relative a: rapporti internazionali e con l\'Unione europea delle Regioni; commercio con l\'estero; tutela e sicurezza del lavoro; istruzione, salva l\'autonomia delle istituzioni scolastiche e con esclusione della istruzione e della formazione professionale; professioni; ricerca scientifica e tecnologica e sostegno all\'innovazione per i settori produttivi; tutela della salute; alimentazione; ordinamento sportivo; protezione civile; governo del territorio; porti e aeroporti civili; grandi reti di trasporto e di navigazione; ordinamento della comunicazione; produzione, trasporto e distribuzione nazionale dell\'energia; previdenza complementare e integrativa; \n            <div class="ins-akn" eId="ins_3">((. . .))</div>\n             coordinamento della finanza pubblica e del sistema tributario; valorizzazione dei beni culturali e ambientali e promozione e organizzazione di attivit&agrave; culturali; casse di risparmio, casse rurali, aziende di credito a carattere regionale; enti di credito fondiario e agrario a carattere regionale. Nelle materie di legislazione concorrente spetta alle Regioni la potest&agrave; legislativa, salvo che per la determinazione dei principi fondamentali, riservata alla legislazione dello Stato. \n            <div class="ins-akn" eId="ins_4">((19))</div>\n             \n            <br>\n             Spetta alle Regioni la potest&agrave; legislativa in riferimento ad ogni materia non espressamente riservata alla legislazione dello Stato. \n            <br>\n             Le Regioni e le Province autonome di Trento e di Bolzano, nelle materie di loro competenza, partecipano alle decisioni dirette alla formazione degli atti normativi comunitari e provvedono all\'attuazione e all\'esecuzione degli accordi internazionali e degli atti dell\'Unione europea, nel rispetto delle norme di procedura stabilite da legge dello Stato, che disciplina le modalit&agrave; di esercizio del potere sostitutivo in caso di inadempienza. \n            <br>\n             La potest&agrave; regolamentare spetta allo Stato nelle materie di legislazione esclusiva, salva delega alle Regioni. La potest&agrave; regolamentare spetta alle Regioni in ogni altra materia. I Comuni, le Province e le Citt&agrave; metropolitane hanno potest&agrave; regolamentare in ordine alla disciplina dell\'organizzazione e dello svolgimento delle funzioni loro attribuite. \n            <br>\n             Le leggi regionali rimuovono ogni ostacolo che impedisce la piena parit&agrave; degli uomini e delle donne nella vita sociale, culturale ed economica e promuovono la parit&agrave; di accesso tra donne e uomini alle cariche elettive. \n            <br>\n             La legge regionale ratifica le intese della Regione con altre Regioni per il migliore esercizio delle proprie funzioni, anche con individuazione di organi comuni. \n            <br>\n             Nelle materie di sua competenza la Regione pu&ograve; concludere accordi con Stati e intese con enti territoriali interni ad altro Stato, nei casi e con le forme disciplinati da leggi dello Stato. \n            <br>\n             \n            <br>\n            \n        </span>\n        <div class="art_aggiornamento-akn">\n            <div class="art_aggiornamento_separator-akn">-------------</div>\n            <div class="art_aggiornamento_title-akn">AGGIORNAMENTO (19)</div>\n            <div class="art_aggiornamento_testo-akn">\n                <br>\n                 La <a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge.costituzionale:2012-04-20;1" target="_blank">L. costituzionale 20 aprile 2012, n. 1</a> ha disposto (con l\'art. 6, comma 1) che le suddette modifiche si applicano a decorrere dall\'esercizio finanziario relativo all\'anno 2014. \n            </div>\n        </div>\n    </div>';

const capturedDlgs211Art1Html =
  '<div class="bodyTesto">\n        <h2 class="preamble-title-akn">IL PRESIDENTE DELLA REPUBBLICA</h2>\n        <div class="preamble-citations-akn">\n            <citations eId="cits_1">\n                <citation eId="cits_1__cit_1">\n                    <div class="preamble-citation-akn">Visti gli <a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:costituzione:1947-12-27~art76" target="_blank">articoli 76</a> e <a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:costituzione:1947-12-27~art87" target="_blank">87 della Costituzione</a>;</div>\n                </citation>\n            </citations>\n        </div>\n        <div class="preamble-citations-akn">\n            <citations eId="cits_2">\n                <citation eId="cits_2__cit_1">\n                    <div class="preamble-citation-akn">Vista la <a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:1988-08-23;400" target="_blank">legge 23 agosto 1988, n. 400</a>, recante &laquo;Disciplina dell\'attivit&agrave; di Governo e ordinamento della Presidenza del Consiglio dei ministri&raquo; e, in particolare, l\'articolo 14;</div>\n                </citation>\n            </citations>\n        </div>\n        <div class="preamble-citations-akn">\n            <citations eId="cits_3">\n                <citation eId="cits_3__cit_1">\n                    <div class="preamble-citation-akn">Vista la <a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:2012-12-24;234" target="_blank">legge 24 dicembre 2012, n. 234</a>, recante &laquo;Norme generali sulla partecipazione dell\'Italia alla formazione e all\'attuazione della normativa e delle politiche dell\'Unione europea&raquo; e, in particolare, gli articoli 31 e 32;</div>\n                </citation>\n            </citations>\n        </div>\n        <div class="preamble-citations-akn">\n            <citations eId="cits_4">\n                <citation eId="cits_4__cit_1">\n                    <div class="preamble-citation-akn">Vista la <a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:2026-03-17;36" target="_blank">legge 17 marzo 2026, n. 36</a>, recante &laquo;Delega al Governo per il recepimento delle direttive europee e l\'attuazione di altri atti dell\'Unione europea - Legge di delegazione europea 2025&raquo; e, in particolare, l\'articolo 1, comma 1, e l\'allegato A, numero 4);</div>\n                </citation>\n            </citations>\n        </div>\n        <div class="preamble-citations-akn">\n            <citations eId="cits_5">\n                <citation eId="cits_5__cit_1">\n                    <div class="preamble-citation-akn">Vista la <a href="http://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX:32024L2853" target="_blank">direttiva (UE) 2024/2853 del Parlamento europeo e del Consiglio, del 23 ottobre 2024</a>, sulla responsabilit&agrave; per danno da prodotti difettosi, che abroga la <a href="http://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX:31985L0374" target="_blank">direttiva 85/374/CEE del Consiglio</a>;</div>\n                </citation>\n            </citations>\n        </div>\n        <div class="preamble-citations-akn">\n            <citations eId="cits_6">\n                <citation eId="cits_6__cit_1">\n                    <div class="preamble-citation-akn">Visto il <a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legislativo:2005-09-06;206" target="_blank">decreto legislativo 6 settembre 2005, n. 206</a>, recante &laquo;<a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legislativo:2005-09-06;206" target="_blank">Codice del consumo</a>, a norma dell\'<a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:2003-07-29;229~art7" target="_blank">articolo 7 della legge 29 luglio 2003, n. 229</a>&raquo;;</div>\n                </citation>\n            </citations>\n        </div>\n        <div class="preamble-citations-akn">\n            <citations eId="cits_7">\n                <citation eId="cits_7__cit_1">\n                    <div class="preamble-citation-akn">Vista la preliminare deliberazione del Consiglio dei ministri, adottata nella riunione del 4 agosto 2026;</div>\n                </citation>\n            </citations>\n        </div>\n        <div>\n            <div class="preamble-text-akn">Acquisiti i pareri delle competenti Commissioni della Camera dei deputati e del Senato della Repubblica;</div>\n        </div>\n        <div class="preamble-citations-akn">\n            <citations eId="cits_8">\n                <citation eId="cits_8__cit_1">\n                    <div class="preamble-citation-akn">Vista la deliberazione del Consiglio dei ministri, adottata nella riunione del 28 ottobre 2026;</div>\n                </citation>\n            </citations>\n        </div>\n        <div>\n            <div class="preamble-text-akn">Sulla proposta del Ministro per gli affari europei, il PNRR e le politiche di coesione e del Ministro della giustizia, di concerto con i Ministri degli affari esteri e della cooperazione internazionale, dell\'economia e delle finanze, delle imprese e del made in Italy, della salute;</div>\n        </div>\n        <h2 class="preamble-end-akn">Emana</h2>\n        <p class="formula-introduttiva"> il seguente decreto legislativo:</p>\n        <h2 class="article-num-akn" id="art_1">Art. 1</h2>\n        <div class="article-heading-akn">\n             Modifiche al <a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legislativo:2005-09-06;206" target="_blank">codice del consumo</a>, di cui \n            <br>\n             al <a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legislativo:2005-09-06;206" target="_blank">decreto legislativo 6 settembre 2005, n. 206</a>\n        </div>\n        <span class="art-just-text-akn">\n            <br>\n             \n            <br>\n             1. Il titolo II della parte IV del <a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legislativo:2005-09-06;206" target="_blank">codice del consumo</a>, di cui al <a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legislativo:2005-09-06;206" target="_blank">decreto legislativo 6 settembre 2005, n. 206</a>, &egrave; sostituito dal seguente: \n            <br>\n             \n            <br>\n             &laquo;Titolo II \n            <br>\n             RESPONSABILIT&Agrave; PER DANNO \n            <br>\n             DA PRODOTTI DIFETTOSI \n            <br>\n             \n            <br>\n             Art. 114 (Responsabilit&agrave; dell\'operatore economico). - 1.\n            <br>\n            L\'operatore economico &egrave; responsabile del danno cagionato alla persona fisica da difetti del prodotto secondo le disposizioni del presente titolo. \n            <br>\n             Art. 115 (Definizioni). - 1. Ai fini del presente titolo, per prodotto si intende ogni bene mobile, anche se integrato in un altro bene mobile o in un bene immobile o interconnesso con questi. \n            <br>\n             2. Si considerano prodotti anche: a) l\'elettricit&agrave;; b) i file per la fabbricazione digitale; c) le materie prime; d) il software, a esclusione del software libero e dell\'open source sviluppato o fornito nel corso di un\'attivit&agrave; non commerciale. \n            <br>\n             3. Ai soli fini del presente titolo si intende, altres&igrave;, per: \n            <br>\n             a) &laquo;file per la fabbricazione digitale&raquo;: una versione digitale di un bene mobile o un modello digitale per un bene mobile contenente le istruzioni funzionali necessarie per produrre un bene tangibile consentendo il controllo automatizzato di macchine o strumenti; \n            <br>\n             b) &laquo;servizio correlato&raquo;: un servizio digitale integrato in un prodotto o interconnesso con questo in modo tale che la sua assenza impedisce al prodotto di svolgere una o pi&ugrave; delle sue funzioni; \n            <br>\n             c) &laquo;componente&raquo;: qualsiasi articolo, tangibile o intangibile, materia prima o servizio correlato integrati in un prodotto o interconnessi con questo; \n            <br>\n             d) &laquo;controllo del fabbricante&raquo;: la situazione in cui il fabbricante esegue o, per quanto riguarda le azioni di terzi, autorizza o consente l\'integrazione, l\'interconnessione o la fornitura di un componente, compresi aggiornamenti e migliorie del software, oppure la modifica del prodotto, incluse modifiche sostanziali, oppure &egrave; in grado di fornire aggiornamenti o migliorie del software direttamente o tramite terzi; \n            <br>\n             e) &laquo;dati&raquo;: i dati quali definiti dall\'articolo 2, punto 1), del <a href="http://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX:32022R0868" target="_blank">regolamento (UE) 2022/868 del Parlamento europeo e del Consiglio, del 30 maggio 2022</a>; \n            <br>\n             f) &laquo;messa a disposizione sul mercato&raquo;: la fornitura di un prodotto per la distribuzione, il consumo o l\'uso sul mercato dell\'Unione europea nel corso di un\'attivit&agrave; commerciale, a titolo oneroso o gratuito; \n            <br>\n             g) &laquo;immissione sul mercato&raquo;: la prima messa a disposizione di un prodotto sul mercato dell\'Unione europea; \n            <br>\n             h) &laquo;messa in servizio&raquo;: il primo utilizzo di un prodotto nell\'Unione europea nel corso di un\'attivit&agrave; commerciale, a titolo oneroso o gratuito, nei casi in cui il prodotto non &egrave; stato immesso sul mercato anteriormente al suo primo utilizzo; \n            <br>\n             i) &laquo;fabbricante&raquo;: qualsiasi persona fisica o giuridica che sviluppa, produce o fabbrica un prodotto, oppure fa progettare o fabbricare un prodotto o che, apponendo il proprio nome, marchio o altre caratteristiche distintive, si presenta come fabbricante, oppure sviluppa, produce o fabbrica un prodotto per uso proprio; \n            <br>\n             l) &laquo;rappresentante autorizzato&raquo;: una persona fisica o giuridica stabilita nell\'Unione europea che ha ricevuto da un fabbricante un mandato scritto che la autorizza ad agire per conto di tale fabbricante in relazione a determinati compiti; \n            <br>\n             m) &laquo;importatore&raquo;: una persona fisica o giuridica che immette sul mercato dell\'Unione europea un prodotto originario di un paese terzo; \n            <br>\n             n) &laquo;fornitore di servizi di logistica&raquo;: una persona fisica o giuridica che offre, nel corso di un\'attivit&agrave; commerciale, almeno due dei seguenti servizi: immagazzinamento, imballaggio, indirizzamento e spedizione di un prodotto, senza essere proprietario del prodotto, a esclusione dei servizi postali definiti all\'articolo 2, punto 1), della <a href="http://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX:31997L0067" target="_blank">direttiva 97/67/CE del Parlamento europeo e del Consiglio, del 15 dicembre 1997</a>, dei servizi di consegna dei pacchi quali definiti all\'articolo 2, punto 2), del <a href="http://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX:32018R0644" target="_blank">regolamento (UE) 2018/644 del Parlamento europeo e del Consiglio, del 18 aprile 2018</a>, nonch&egrave; di qualsiasi altro servizio postale o di trasporto merci; \n            <br>\n             o) &laquo;distributore&raquo;: una persona fisica o giuridica nella catena di fornitura che mette a disposizione sul mercato un prodotto, diversa dal fabbricante o dall\'importatore; \n            <br>\n             p) &laquo;operatore economico&raquo;: un fabbricante di un prodotto o componente, un fornitore di un servizio correlato, un rappresentante autorizzato, un importatore, un fornitore di servizi di logistica o un distributore; \n            <br>\n             q) &laquo;piattaforma online&raquo;: una piattaforma online quale definita all\'<a href="http://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX:32022R2065" target="_blank">articolo 3, lettera i), del regolamento (UE) 2022/2065 del Parlamento europeo e del Consiglio, del 19 ottobre 2022</a>; \n            <br>\n             r) &laquo;segreto commerciale&raquo;: un segreto commerciale quale definito all\'articolo 2, punto 1), della <a href="http://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX:32016L0943" target="_blank">direttiva (UE) 2016/943 del Parlamento europeo e del Consiglio, dell\'8 giugno 2016</a>; \n            <br>\n             s) &laquo;modifica sostanziale&raquo;: una modifica apportata a un prodotto dopo che &egrave; stato immesso sul mercato o messo in servizio che &egrave; considerata sostanziale in virt&ugrave; delle pertinenti norme dell\'Unione europea o italiane in materia di sicurezza dei prodotti e delle soglie dalle stesse stabilite, oppure, in assenza di tali norme, che muta le prestazioni, la finalit&agrave; o il tipo originari del prodotto, senza che tale modifica sia stata prevista nella valutazione del rischio iniziale del fabbricante e trasforma la natura del pericolo, genera un nuovo pericolo o aumenta il livello di rischio. \n            <br>\n             4. Restano ferme, per le finalit&agrave; proprie delle rispettive discipline, le definizioni, ivi compresa quella di &laquo;fabbricante&raquo;, previste dalla normativa dell\'Unione europea direttamente applicabile e dalle disposizioni nazionali di settore. \n            <br>\n             Art. 116 (Operatori economici responsabili). - 1. Sono responsabili del danno da prodotto difettoso, ai sensi del presente titolo: \n            <br>\n             a) il fabbricante di un prodotto difettoso; \n            <br>\n             b) il fabbricante di un componente difettoso, se tale componente &egrave; stato integrato in un prodotto o interconnesso con questo sotto il controllo del fabbricante e lo ha reso difettoso, ferma restando la responsabilit&agrave; del fabbricante di cui alla lettera a); \n            <br>\n             c) nel caso di un fabbricante di un prodotto o di un componente stabilito al di fuori dell\'Unione europea, ferma restando la responsabilit&agrave; di tale fabbricante: \n            <br>\n             1) l\'importatore del prodotto o componente difettoso; \n            <br>\n             2) il rappresentante autorizzato del fabbricante; \n            <br>\n             3) se non vi &egrave; un importatore stabilito nell\'Unione o un rappresentante autorizzato, il fornitore di servizi di logistica. \n            <br>\n             2. La responsabilit&agrave; del fabbricante di cui al comma 1, lettera a), comprende il danno causato da un componente difettoso integrato nel prodotto o interconnesso con questo sotto il controllo del medesimo fabbricante. \n            <br>\n             3. Chiunque apporti una modifica sostanziale a un prodotto al di fuori del controllo del fabbricante originario e lo metta successivamente a disposizione sul mercato o in servizio &egrave; considerato fabbricante del prodotto ai fini del comma 1. \n            <br>\n             4. Se non &egrave; possibile identificare un operatore economico tra quelli di cui al comma 1, stabilito nell\'Unione europea, ciascun distributore del prodotto difettoso &egrave; responsabile se il danneggiato gli chiede di identificare l\'operatore economico, o il distributore che gli ha fornito il prodotto, e tale distributore non fornisce le informazioni richieste entro un mese dal ricevimento della richiesta stessa. \n            <br>\n             5. Il comma 4 si applica altres&igrave; al fornitore di piattaforma online, diverso da un operatore economico, che consente ai consumatori di concludere contratti a distanza con operatori commerciali, purch&egrave; siano soddisfatte le condizioni di cui all\'<a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir::regolamento:2022;2065~art6-par3" target="_blank">articolo 6, paragrafo 3, del regolamento (UE) 2022/2065</a>. \n            <br>\n             6. La richiesta di cui al comma 4 &egrave; formulata per iscritto con l\'indicazione del prodotto, del luogo e della data approssimativa dell\'acquisto nonch&egrave; con offerta in visione del prodotto se ancora esistente. \n            <br>\n             7. Se la notificazione dell\'atto introduttivo del giudizio non &egrave; stata preceduta dalla richiesta prevista dal comma 6, il convenuto pu&ograve; effettuare la comunicazione entro il mese successivo. \n            <br>\n             Art. 117 (Prodotto difettoso). - 1. Un prodotto &egrave; considerato difettoso se non offre la sicurezza che un consumatore pu&ograve; legittimamente attendersi o che &egrave; prevista dalla normativa dell\'Unione europea o italiana. \n            <br>\n             2. Nel valutare il carattere difettoso di un prodotto sono prese in considerazione tutte le circostanze, tra cui: \n            <br>\n             a) la presentazione e le caratteristiche del prodotto, compresi l\'etichettatura, la progettazione, le caratteristiche tecniche, la composizione, l\'imballaggio e le istruzioni per l\'assemblaggio, l\'installazione, l\'uso e la manutenzione; \n            <br>\n             b) l\'uso ragionevolmente prevedibile del prodotto; \n            <br>\n             c) gli effetti sul prodotto della sua capacit&agrave; di continuare a imparare o acquisire nuove funzionalit&agrave; dopo la sua immissione sul mercato o messa in servizio; \n            <br>\n             d) gli effetti ragionevolmente prevedibili sul prodotto di altri prodotti che ci si pu&ograve; attendere siano utilizzati insieme al prodotto, anche mediante l\'interconnessione; \n            <br>\n             e) il momento in cui il prodotto &egrave; stato immesso sul mercato o messo in servizio oppure, se il fabbricante mantiene il controllo sul prodotto dopo tale momento, il momento in cui il prodotto &egrave; uscito dal controllo del fabbricante; \n            <br>\n             f) i pertinenti requisiti di sicurezza del prodotto, compresi i requisiti di cibersicurezza rilevanti per la sicurezza; \n            <br>\n             g) qualunque richiamo del prodotto o qualunque altro intervento pertinente di un\'autorit&agrave; competente o di un operatore economico di cui all\'articolo 116 in relazione alla sicurezza del prodotto; \n            <br>\n             h) le specifiche esigenze del gruppo di utenti cui &egrave; destinato il prodotto; \n            <br>\n             i) nel caso di un prodotto la cui finalit&agrave; &egrave; quella di prevenire danni, l\'eventuale mancato conseguimento di tale finalit&agrave; da parte del prodotto. \n            <br>\n             3. Un prodotto non &egrave; considerato difettoso per il solo motivo dell\'immissione sul mercato o in servizio, gi&agrave; avvenuta o futura, di un prodotto migliore, compresi aggiornamenti e migliorie dello stesso. \n            <br>\n             4. Si presume difettoso, salvo prova contraria, il prodotto appartenente alla medesima serie di produzione di altro prodotto del quale sia gi&agrave; stato accertato il carattere difettoso. \n            <br>\n             Art. 118 (Esclusione della responsabilit&agrave;). - 1. L\'operatore economico non &egrave; responsabile del danno causato da un prodotto difettoso se prova una delle seguenti situazioni: \n            <br>\n             a) nel caso del fabbricante o dell\'importatore, che non ha immesso il prodotto sul mercato n&egrave; lo ha messo in servizio; \n            <br>\n             b) nel caso di un distributore, che non ha messo il prodotto a disposizione sul mercato; \n            <br>\n             c) che &egrave; probabile che il difetto che ha causato il danno non esistesse al momento in cui il prodotto &egrave; stato immesso sul mercato, messo in servizio o, nel caso di un distributore, messo a disposizione sul mercato, o che tale difetto &egrave; sopravvenuto dopo tale momento; \n            <br>\n             d) che il carattere difettoso che ha causato il danno &egrave; dovuto alla conformit&agrave; del prodotto ai requisiti previsti dalla legge; \n            <br>\n             e) che lo stato oggettivo delle conoscenze scientifiche e tecniche al momento dell\'immissione del prodotto sul mercato o della sua messa in servizio oppure durante il periodo in cui il prodotto &egrave; stato sotto il controllo del fabbricante non permetteva di scoprire l\'esistenza del difetto; \n            <br>\n             f) nel caso del fabbricante di un componente difettoso, che il carattere difettoso del prodotto in cui &egrave; stato integrato il componente &egrave; dovuto alla concezione del prodotto o alle istruzioni date dal fabbricante del prodotto; \n            <br>\n             g) nel caso di una persona che abbia apportato una modifica sostanziale, che il difetto che ha causato il danno riguarda una parte del prodotto non interessata dalla modifica. \n            <br>\n             2. In deroga al comma 1, lettera c), l\'operatore economico non &egrave; esentato dalla responsabilit&agrave; se il carattere difettoso del prodotto &egrave; dovuto a uno dei seguenti elementi, a condizione che il prodotto sia sotto il controllo del fabbricante: \n            <br>\n             a) un servizio correlato; \n            <br>\n             b) software, compresi aggiornamenti o migliorie; \n            <br>\n             c) la mancanza degli aggiornamenti o delle migliorie del software necessari per mantenere la sicurezza; \n            <br>\n             d) una modifica sostanziale del prodotto. \n            <br>\n             3. La responsabilit&agrave; non &egrave; esclusa se l\'immissione sul mercato o in servizio dipende da una vendita forzata, salvo che il debitore abbia segnalato specificamente il difetto con dichiarazione resa all\'ufficiale giudiziario all\'atto del pignoramento o con atto notificato al creditore procedente e depositato presso la cancelleria del giudice dell\'esecuzione entro quindici giorni dal pignoramento stesso. \n            <br>\n             Art. 119 (Esibizione degli elementi di prova). - 1. Su richiesta del danneggiato, che ha presentato fatti e prove sufficienti a sostenere la plausibilit&agrave; della domanda di risarcimento, il giudice ordina al convenuto di esibire i pertinenti elementi di prova a sua disposizione, alle condizioni di cui al presente articolo. \n            <br>\n             2. Su richiesta del convenuto, che ha presentato fatti e prove sufficienti a dimostrare la necessit&agrave; di elementi di prova per contrastare la domanda, il giudice ordina all\'attore di esibire i pertinenti elementi di prova a sua disposizione. \n            <br>\n             3. L\'esibizione degli elementi di prova ai sensi dei commi 1 e 2 &egrave; limitata a quanto necessario e proporzionato. Nel determinare la necessit&agrave; e la proporzionalit&agrave; della esibizione il giudice tiene conto dei legittimi interessi di tutte le parti, compresi i terzi, in particolare con riguardo alla protezione delle informazioni riservate e dei segreti commerciali. \n            <br>\n             4. Se l\'esibizione ad opera del convenuto ha ad oggetto informazioni che costituiscono o si presumono costituire un segreto commerciale, il giudice adotta, d\'ufficio o su richiesta motivata di una parte, le misure specifiche necessarie per tutelarne la riservatezza nel corso del procedimento e successivamente a esso. \n            <br>\n             5. Su richiesta motivata di una parte o d\'ufficio, il giudice ordina che gli elementi di prova esibiti siano presentati in modo facilmente accessibile e comprensibile, se tale presentazione &egrave; proporzionata in termini di costo e di impegno. \n            <br>\n             Art. 120 (Onere della prova e presunzioni). - 1. Il danneggiato deve provare il carattere difettoso del prodotto, il danno subito e il nesso di causalit&agrave; tra il carattere difettoso e il danno.\n            <br>\n            L\'operatore economico deve provare i fatti che possono escludere la responsabilit&agrave; ai sensi dell\'articolo 118. \n            <br>\n             2. Si presume il carattere difettoso di un prodotto se ricorre una delle seguenti condizioni: \n            <br>\n             a) il convenuto omette di esibire i pertinenti elementi di prova ai sensi dell\'articolo 119; \n            <br>\n             b) l\'attore dimostra che il prodotto non rispetta i requisiti obbligatori di sicurezza, stabiliti dalla normativa dell\'Unione europea o italiana, intesi a proteggere dal rischio del danno subito dal danneggiato; \n            <br>\n             c) l\'attore dimostra che il danno &egrave; stato causato da un malfunzionamento evidente del prodotto durante l\'uso ragionevolmente prevedibile o in circostanze ordinarie. \n            <br>\n             3. Si presume l\'esistenza del nesso di causalit&agrave; tra il carattere difettoso del prodotto e il danno, se &egrave; provato che il prodotto &egrave; difettoso e che la natura del danno cagionato &egrave; compatibile con il difetto in questione. \n            <br>\n             4. Si presume altres&igrave; il carattere difettoso del prodotto, il nesso di causalit&agrave; tra il carattere difettoso e il danno, oppure entrambi, se, nonostante l\'esibizione di elementi di prova ai sensi dell\'articolo 119 e tenuto conto di tutte le circostanze pertinenti, concorrono entrambe le seguenti circostanze: \n            <br>\n             a) l\'attore incontra difficolt&agrave; eccessive, in particolare a causa della complessit&agrave; tecnica o scientifica, nel provare il carattere difettoso del prodotto o il nesso di causalit&agrave;, o entrambi; \n            <br>\n             b) l\'attore dimostra che &egrave; probabile che il prodotto sia difettoso o che esista un nesso di causalit&agrave; tra il carattere difettoso del prodotto e il danno, o entrambi. \n            <br>\n             5. Avverso le presunzioni di cui ai commi 2, 3 e 4 &egrave; ammessa la prova contraria. \n            <br>\n             Art. 121 (Pluralit&agrave; di responsabili). - 1. Se due o pi&ugrave; operatori economici sono responsabili dello stesso danno a norma del presente titolo, tutti sono obbligati in solido, fatto salvo il diritto di rivalsa. \n            <br>\n             2. Colui che ha risarcito il danno ha regresso contro gli altri nella misura determinata dalle dimensioni del rischio riferibile a ciascuno, dalla gravit&agrave; delle eventuali colpe e dall\'entit&agrave; delle conseguenze che ne sono derivate. Nel dubbio la ripartizione avviene in parti uguali. \n            <br>\n             3. Il fabbricante che integra un software quale componente in un prodotto pu&ograve; concordare con il fabbricante del componente software di rinunciare al diritto di rivalsa nei suoi confronti se tale fabbricante del componente era, al momento dell\'immissione sul mercato del software, una microimpresa o una piccola impresa. Ai fini del primo periodo, per microimpresa o piccola impresa si intende l\'impresa che, se valutata insieme a tutte le sue eventuali imprese associate ai sensi dell\'articolo 3, paragrafo 2, dell\'allegato della <a href="http://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX:32003H0361" target="_blank">raccomandazione 2003/361/CE della Commissione</a>, e alle sue eventuali imprese collegate ai sensi dell\'articolo 3, paragrafo 3, del medesimo allegato, appartiene, rispettivamente, alla categoria di cui all\'articolo 2, paragrafo 3, del medesimo allegato o alla categoria di cui all\'articolo 2, paragrafo 2, dello stesso allegato. \n            <br>\n             Art. 122 (Colpa del danneggiato e fatto del terzo). - 1. Nelle ipotesi di concorso del fatto colposo del danneggiato il risarcimento si valuta secondo le disposizioni dell\'<a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:codice.civile:1942-03-16;262~art1227" target="_blank">articolo 1227 del codice civile</a>. \n            <br>\n             2. Nell\'ipotesi di danno a cosa, la colpa del detentore di questa &egrave; parificata alla colpa del danneggiato. \n            <br>\n             3. La responsabilit&agrave; dell\'operatore economico non &egrave; ridotta o esclusa quando il danno &egrave; causato congiuntamente dal carattere difettoso di un prodotto e dall\'azione o dall\'omissione di un terzo, fatto salvo il diritto di rivalsa. \n            <br>\n             Art. 123 (Danno risarcibile). - 1. &Egrave; risarcibile in base alle disposizioni del presente titolo, fermo quanto previsto dall\'<a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:codice.civile:1942-03-16;262~art2059" target="_blank">articolo 2059 del codice civile</a>: \n            <br>\n             a) il danno cagionato dalla morte o dalla lesione all\'integrit&agrave; psico-fisica della persona, suscettibile di accertamento medico-legale; \n            <br>\n             b) il danneggiamento o la distruzione di qualsiasi bene, eccettuati: \n            <br>\n             1) il prodotto difettoso stesso; \n            <br>\n             2) un prodotto danneggiato da un componente difettoso integrato in tale prodotto o interconnesso con esso dal fabbricante o sotto il suo controllo; \n            <br>\n             3) i beni usati esclusivamente a fini professionali; \n            <br>\n             c) la distruzione o la corruzione di dati non utilizzati a fini professionali, compresi i costi per il loro recupero o ripristino. \n            <br>\n             2. &Egrave; fatta comunque salva la possibilit&agrave; per il danneggiato di chiedere il risarcimento secondo le disposizioni che regolano altri regimi di responsabilit&agrave;. \n            <br>\n             Art. 124 (Clausole di esonero della responsabilit&agrave;). - 1. &Egrave; nullo qualsiasi patto che escluda o limiti, nei confronti del danneggiato, la responsabilit&agrave; dell\'operatore economico prevista dal presente titolo. \n            <br>\n             Art. 125 (Prescrizione). - 1. Il diritto al risarcimento si prescrive in tre anni dal giorno in cui il danneggiato ha avuto o avrebbe ragionevolmente dovuto avere conoscenza del danno, del difetto e dell\'identit&agrave; dell\'operatore economico interessato che pu&ograve; essere ritenuto responsabile del danno a norma dell\'articolo 116. \n            <br>\n             Art. 126 (Decadenza). - 1. Il diritto al risarcimento si estingue alla scadenza di dieci anni dalla data in cui il prodotto difettoso &egrave; stato immesso sul mercato o messo in servizio, oppure, nel caso di prodotto modificato in maniera sostanziale, dalla data in cui il prodotto &egrave; stato messo a disposizione sul mercato o messo in servizio a seguito della modifica sostanziale, salvo che il danneggiato abbia nel frattempo avviato un procedimento nei confronti di un operatore economico che possa essere ritenuto responsabile ai sensi dell\'articolo 116. \n            <br>\n             2. In deroga al comma 1, se il danneggiato non ha potuto avviare un procedimento entro il termine di dieci anni dalla data di cui al comma 1 a causa del periodo di latenza delle lesioni personali, il diritto al risarcimento si estingue alla scadenza di venticinque anni dalla medesima data, salvo che il danneggiato abbia nel frattempo avviato un procedimento nei confronti di un operatore economico che possa essere ritenuto responsabile ai sensi dell\'articolo 116. \n            <br>\n             3. Ai fini dei commi 1 e 2, per avvio del procedimento si intende anche la domanda di ammissione del credito in una procedura concorsuale e l\'avvio di una delle procedure di risoluzione alternativa delle controversie. \n            <br>\n             4. La decadenza &egrave; impedita dal riconoscimento del diritto da parte del responsabile. \n            <br>\n             Art. 126-bis (Pubblicazione delle sentenze). - 1. Le sentenze e gli altri provvedimenti decisori pronunciati nei procedimenti avviati ai sensi del presente titolo sono pubblicati in conformit&agrave; al diritto vigente, in formato elettronico di facile accesso e nel rispetto delle disposizioni in materia di protezione dei dati personali di cui al <a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legislativo:2003-06-30;196" target="_blank">decreto legislativo 30 giugno 2003, n. 196</a>. \n            <br>\n             Art. 127 (Responsabilit&agrave; secondo altre disposizioni di legge).\n            <br>\n            - 1. Le disposizioni del presente titolo non pregiudicano l\'applicabilit&agrave; delle disposizioni vigenti sulla tutela dei dati personali e non escludono n&egrave; limitano i diritti attribuiti al danneggiato da altre leggi, ivi compresi i diritti basati su un regime speciale di responsabilit&agrave; in vigore il 30 luglio 1985. \n            <br>\n             2. Le disposizioni del presente titolo non si applicano ai danni cagionati dagli incidenti nucleari previsti dalla <a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:1962-12-31;1860" target="_blank">legge 31 dicembre 1962, n. 1860</a>, e successive modificazioni.&raquo; \n            <br>\n            \n        </span>\n        <div class="note-akn">\n             N O T E \n            <br>\n             \n            <br>\n             Avvertenza \n            <br>\n             Il testo delle note qui pubblicato &egrave; stato redatto dall\'amministrazione competente in materia, ai sensi dell\'art. 10, commi 2 e 3, del testo unico delle disposizioni sulla promulgazione delle leggi, sull\'emanazione dei decreti del Presidente della Repubblica e sulle pubblicazioni ufficiali della Repubblica italiana, approvato con <a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:presidente.repubblica:decreto:1985-12-28;1092" target="_blank">decreto del Presidente della Repubblica 28 dicembre 1985, n. 1092</a>, al solo fine di facilitare la lettura delle disposizioni di legge, alle quali &egrave; operato il rinvio. Restano invariati il valore e l\'efficacia degli atti legislativi qui trascritti. \n            <br>\n             Per le direttive CEE vengono forniti gli estremi di pubblicazione nella Gazzetta Ufficiale dell\'Unione europea (GUUE). \n            <br>\n             Note alle premesse \n            <br>\n             - L\'<a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:costituzione:1947-12-27~art76" target="_blank">art. 76 della Costituzione</a> stabilisce che l\'esercizio della funzione legislativa non pu&ograve; essere delegato al Governo se non con determinazione di principi e criteri direttivi e soltanto per tempo limitato e per oggetti definiti. \n            <br>\n             - L\'<a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:costituzione:1947-12-27~art87" target="_blank">art. 87 della Costituzione</a> conferisce, tra l\'altro, al Presidente della Repubblica &egrave; il capo dello Stato e rappresenta l\'unit&agrave; nazionale il potere di promulgare le leggi ed emanare i decreti aventi valore di legge e i regolamenti. \n            <br>\n             - Si riporta l\'<a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:1988-08-23;400~art14" target="_blank">articolo 14 della legge 23 agosto 1988, n. 400</a> (Disciplina dell\'attivit&agrave; di Governo e ordinamento della Presidenza del Consiglio dei Ministri) pubblicata nella Gazzetta Ufficiale 12 settembre 1988, n. 214, S.O.: \n            <br>\n             &laquo;Art. 14 (Decreti legislativi). - 1. I decreti legislativi adottati dal Governo ai sensi dell\'<a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:costituzione:1947-12-27~art76" target="_blank">articolo 76 della Costituzione</a> sono emanati dal Presidente della Repubblica con la denominazione di &laquo;decreto legislativo&raquo; e con l\'indicazione, nel preambolo, della legge di delegazione, della deliberazione del Consiglio dei ministri e degli altri adempimenti del procedimento prescritti dalla legge di delegazione. \n            <br>\n             2. L\'emanazione del decreto legislativo deve avvenire entro il termine fissato dalla legge di delegazione; il testo del decreto legislativo adottato dal Governo &egrave; trasmesso al Presidente della Repubblica, per la emanazione, almeno venti giorni prima della scadenza. \n            <br>\n             3. Se la delega legislativa si riferisce ad una pluralit&agrave; di oggetti distinti suscettibili di separata disciplina, il Governo pu&ograve; esercitarla mediante pi&ugrave; atti successivi per uno o pi&ugrave; degli oggetti predetti. In relazione al termine finale stabilito dalla legge di delegazione, il Governo informa periodicamente le Camere sui criteri che segue nell\'organizzazione dell\'esercizio della delega. \n            <br>\n             4. In ogni caso, qualora il termine previsto per l\'esercizio della delega ecceda i due anni, il Governo &egrave; tenuto a richiedere il parere delle Camere sugli schemi dei decreti delegati. Il parere &egrave; espresso dalle Commissioni permanenti delle due Camere competenti per materia entro sessanta giorni, indicando specificamente le eventuali disposizioni non ritenute corrispondenti alle direttive della legge di delegazione. Il Governo, nei trenta giorni successivi, esaminato il parere, ritrasmette, con le sue osservazioni e con eventuali modificazioni, i testi alle Commissioni per il parere definitivo che deve essere espresso entro trenta giorni.&raquo;. \n            <br>\n             - Si riportano gli <a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:2012-12-24;234~art31" target="_blank">articoli 31</a> e <a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:2012-12-24;234~art32" target="_blank">32 della legge 24 dicembre 2012, n. 234</a> (Norme generali sulla partecipazione dell\'Italia alla formazione e all\'attuazione della normativa e delle politiche dell\'Unione europea), pubblicata nella G.U. 4 gennaio 2013, n. 3: \n            <br>\n             &laquo;Art. 31 (Procedure per l\'esercizio delle deleghe legislative conferite al Governo con la legge di delegazione europea). - 1. In relazione alle deleghe legislative conferite con la legge di delegazione europea per il recepimento delle direttive, il Governo adotta i decreti legislativi entro il termine di quattro mesi antecedenti a quello di recepimento indicato in ciascuna delle direttive; per le direttive il cui termine cos&igrave; determinato sia gi&agrave; scaduto alla data di entrata in vigore della legge di delegazione europea, ovvero scada nei tre mesi successivi, il Governo adotta i decreti legislativi di recepimento entro tre mesi dalla data di entrata in vigore della medesima legge; per le direttive che non prevedono un termine di recepimento, il Governo adotta i relativi decreti legislativi entro dodici mesi dalla data di entrata in vigore della legge di delegazione europea. \n            <br>\n             2. I decreti legislativi sono adottati, nel rispetto dell\'<a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:1988-08-23;400~art14" target="_blank">articolo 14 della legge 23 agosto 1988, n. 400</a>, su proposta del Presidente del Consiglio dei Ministri o del Ministro per gli affari europei e del Ministro con competenza prevalente nella materia, di concerto con i Ministri degli affari esteri, della giustizia, dell\'economia e delle finanze e con gli altri Ministri interessati in relazione all\'oggetto della direttiva. I decreti legislativi sono accompagnati da una tabella di concordanza tra le disposizioni in essi previste e quelle della direttiva da recepire, predisposta dall\'amministrazione con competenza istituzionale prevalente nella materia. \n            <br>\n             3. La legge di delegazione europea indica le direttive in relazione alle quali sugli schemi dei decreti legislativi di recepimento &egrave; acquisito il parere delle competenti Commissioni parlamentari della Camera dei deputati e del Senato della Repubblica. In tal caso gli schemi dei decreti legislativi sono trasmessi, dopo l\'acquisizione degli altri pareri previsti dalla legge, alla Camera dei deputati e al Senato della Repubblica affinch&egrave; su di essi sia espresso il parere delle competenti Commissioni parlamentari. Decorsi quaranta giorni dalla data di trasmissione, i decreti sono emanati anche in mancanza del parere. Qualora il termine per l\'espressione del parere parlamentare di cui al presente comma ovvero i diversi termini previsti dai commi 4 e 9 scadano nei trenta giorni che precedono la scadenza dei termini di delega previsti ai commi 1 o 5 o successivamente, questi ultimi sono prorogati di tre mesi. \n            <br>\n             4. Gli schemi dei decreti legislativi recanti recepimento delle direttive che comportino conseguenze finanziarie sono corredati della relazione tecnica di cui all\'<a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:2009-12-31;196~art17-com3" target="_blank">articolo 17, comma 3, della legge 31 dicembre 2009, n. 196</a>. Su di essi &egrave; richiesto anche il parere delle Commissioni parlamentari competenti per i profili finanziari. Il Governo, ove non intenda conformarsi alle condizioni formulate con riferimento all\'esigenza di garantire il rispetto dell\'<a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:costituzione:1947-12-27~art81-com4" target="_blank">articolo 81, quarto comma, della Costituzione</a>, ritrasmette alle Camere i testi, corredati dei necessari elementi integrativi d\'informazione, per i pareri definitivi delle Commissioni parlamentari competenti per i profili finanziari, che devono essere espresso entro venti giorni. \n            <br>\n             5. Entro ventiquattro mesi dalla data di entrata in vigore di ciascuno dei decreti legislativi di cui al comma 1, nel rispetto dei principi e criteri direttivi fissati dalla legge di delegazione europea, il Governo pu&ograve; adottare, con la procedura indicata nei commi 2, 3 e 4, disposizioni integrative e correttive dei decreti legislativi emanati ai sensi del citato comma 1, fatto salvo il diverso termine previsto dal comma 6. \n            <br>\n             6. Con la procedura di cui ai commi 2, 3 e 4 il Governo pu&ograve; adottare disposizioni integrative e correttive di decreti legislativi emanati ai sensi del comma 1, al fine di recepire atti delegati dell\'Unione europea di cui all\'<a href="http://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX:12008E/TXT" target="_blank">articolo 290 del Trattato sul funzionamento dell\'Unione europea</a>, che modificano o integrano direttive recepite con tali decreti legislativi. Le disposizioni integrative e correttive di cui al primo periodo sono adottate nel termine di cui al comma 5 o nel diverso termine fissato dalla legge di delegazione europea. Resta ferma la disciplina di cui all\'articolo 36 per il recepimento degli atti delegati dell\'Unione europea che recano meri adeguamenti tecnici. \n            <br>\n             7. I decreti legislativi di recepimento delle direttive previste dalla legge di delegazione europea, adottati, ai sensi dell\'<a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:costituzione:1947-12-27~art117-com5" target="_blank">articolo 117, quinto comma, della Costituzione</a>, nelle materie di competenza legislativa delle regioni e delle province autonome, si applicano alle condizioni e secondo le procedure di cui all\'articolo 41, comma 1. \n            <br>\n             8. I decreti legislativi adottati ai sensi dell\'articolo 33 e attinenti a materie di competenza legislativa delle regioni e delle province autonome sono emanati alle condizioni e secondo le procedure di cui all\'articolo 41, comma 1. \n            <br>\n             9. Il Governo, quando non intende conformarsi ai pareri parlamentari di cui al comma 3, relativi a sanzioni penali contenute negli schemi di decreti legislativi recanti attuazione delle direttive, ritrasmette i testi, con le sue osservazioni e con eventuali modificazioni, alla Camera dei deputati e al Senato della Repubblica. Decorsi quaranta giorni dalla data di ritrasmissione, i decreti sono emanati anche in mancanza di nuovo parere.&raquo; \n            <br>\n             &laquo;Art. 32 (Principi e criteri direttivi generali di delega per l\'attuazione del diritto dell\'Unione europea). - 1. Salvi gli specifici principi e criteri direttivi stabiliti dalla legge di delegazione europea e in aggiunta a quelli contenuti nelle direttive da attuare, i decreti legislativi di cui all\'articolo 31 sono informati ai seguenti principi e criteri direttivi generali: \n            <br>\n             a) le amministrazioni direttamente interessate provvedono all\'attuazione dei decreti legislativi con le ordinarie strutture amministrative, secondo il principio della massima semplificazione dei procedimenti e delle modalit&agrave; di organizzazione e di esercizio delle funzioni e dei servizi; \n            <br>\n             b) ai fini di un migliore coordinamento con le discipline vigenti per i singoli settori interessati dalla normativa da attuare, sono introdotte le occorrenti modificazioni alle discipline stesse, anche attraverso il riassetto e la semplificazione normativi con l\'indicazione esplicita delle norme abrogate, fatti salvi i procedimenti oggetto di semplificazione amministrativa ovvero le materie oggetto di delegificazione; \n            <br>\n             c) gli atti di recepimento di direttive dell\'Unione europea non possono prevedere l\'introduzione o il mantenimento di livelli di regolazione superiori a quelli minimi richiesti dalle direttive stesse, ai sensi dell\'<a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:2005-11-28;246~art14-com24bis" target="_blank">articolo 14, commi 24-bis</a>, <a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:2005-11-28;246~art14-com24ter" target="_blank">24-ter</a> e <a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:2005-11-28;246~art14-com24quater" target="_blank">24-quater, della legge 28 novembre 2005, n. 246</a>; \n            <br>\n             d) al di fuori dei casi previsti dalle norme penali vigenti, ove necessario per assicurare l\'osservanza delle disposizioni contenute nei decreti legislativi, sono previste sanzioni amministrative e penali per le infrazioni alle disposizioni dei decreti stessi. Le sanzioni penali, nei limiti, rispettivamente, dell\'ammenda fino a 150.000 euro e dell\'arresto fino a tre anni, sono previste, in via alternativa o congiunta, solo nei casi in cui le infrazioni ledano o espongano a pericolo interessi costituzionalmente protetti. In tali casi sono previste: la pena dell\'ammenda alternativa all\'arresto per le infrazioni che espongano a pericolo o danneggino l\'interesse protetto; la pena dell\'arresto congiunta a quella dell\'ammenda per le infrazioni che rechino un danno di particolare gravit&agrave;.\n            <br>\n             Nelle predette ipotesi, in luogo dell\'arresto e dell\'ammenda, possono essere previste anche le sanzioni alternative di cui agli <a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legislativo:2000-08-28;274~art53" target="_blank">articoli 53 e seguenti del decreto legislativo 28 agosto 2000, n. 274</a>, e la relativa competenza del giudice di pace. La sanzione amministrativa del pagamento di una somma non inferiore a 150 euro e non superiore a 150.000 euro &egrave; prevista per le infrazioni che ledono o espongano a pericolo interessi diversi da quelli indicati dalla presente lettera. Nell\'ambito dei limiti minimi e massimi previsti, le sanzioni indicate dalla presente lettera sono determinate nella loro entit&agrave;, tenendo conto della diversa potenzialit&agrave; lesiva dell\'interesse protetto che ciascuna infrazione presenta in astratto, di specifiche qualit&agrave; personali del colpevole, comprese quelle che impongono particolari doveri di prevenzione, controllo o vigilanza, nonch&egrave; del vantaggio patrimoniale che l\'infrazione pu&ograve; recare al colpevole ovvero alla persona o all\'ente nel cui interesse egli agisce. Ove necessario per assicurare l\'osservanza delle disposizioni contenute nei decreti legislativi, sono previste inoltre le sanzioni amministrative accessorie della sospensione fino a sei mesi e, nei casi pi&ugrave; gravi, della privazione definitiva di facolt&agrave; e diritti derivanti da provvedimenti dell\'amministrazione, nonch&egrave; sanzioni penali accessorie nei limiti stabiliti dal <a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:codice.penale:1930-10-19;1398" target="_blank">codice penale</a>.\n            <br>\n             Al medesimo fine &egrave; prevista la confisca obbligatoria delle cose che servirono o furono destinate a commettere l\'illecito amministrativo o il reato previsti dai medesimi decreti legislativi, nel rispetto dei limiti stabiliti dall\'<a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:codice.penale:1930-10-19;1398~art240-com3" target="_blank">articolo 240, terzo</a> e <a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:codice.penale:1930-10-19;1398~art240-com4" target="_blank">quarto comma, del codice penale</a> e dall\'<a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:1981-11-24;689~art20" target="_blank">articolo 20 della legge 24 novembre 1981, n. 689</a>, e successive modificazioni. Entro i limiti di pena indicati nella presente lettera sono previste sanzioni anche accessorie identiche a quelle eventualmente gi&agrave; comminate dalle leggi vigenti per violazioni omogenee e di pari offensivit&agrave; rispetto alle infrazioni alle disposizioni dei decreti legislativi. Nelle materie di cui all\'<a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:costituzione:1947-12-27~art117-com4" target="_blank">articolo 117, quarto comma, della Costituzione</a>, le sanzioni amministrative sono determinate dalle regioni; \n            <br>\n             e) al recepimento di direttive o all\'attuazione di altri atti dell\'Unione europea che modificano precedenti direttive o atti gi&agrave; attuati con legge o con decreto legislativo si procede, se la modificazione non comporta ampliamento della materia regolata, apportando le corrispondenti modificazioni alla legge o al decreto legislativo di attuazione della direttiva o di altro atto modificato; \n            <br>\n             f) nella redazione dei decreti legislativi di cui all\'articolo 31 si tiene conto delle eventuali modificazioni delle direttive dell\'Unione europea comunque intervenute fino al momento dell\'esercizio della delega; \n            <br>\n             g) quando si verifichino sovrapposizioni di competenze tra amministrazioni diverse o comunque siano coinvolte le competenze di pi&ugrave; amministrazioni statali, i decreti legislativi individuano, attraverso le pi&ugrave; opportune forme di coordinamento, rispettando i principi di sussidiariet&agrave;, differenziazione, adeguatezza e leale collaborazione e le competenze delle regioni e degli altri enti territoriali, le procedure per salvaguardare l\'unitariet&agrave; dei processi decisionali, la trasparenza, la celerit&agrave;, l\'efficacia e l\'economicit&agrave; nell\'azione amministrativa e la chiara individuazione dei soggetti responsabili; \n            <br>\n             h) qualora non siano di ostacolo i diversi termini di recepimento, vengono attuate con un unico decreto legislativo le direttive che riguardano le stesse materie o che comunque comportano modifiche degli stessi atti normativi; \n            <br>\n             i) &egrave; assicurata la parit&agrave; di trattamento dei cittadini italiani rispetto ai cittadini degli altri Stati membri dell\'Unione europea e non pu&ograve; essere previsto in ogni caso un trattamento sfavorevole dei cittadini italiani.&raquo;. \n            <br>\n             - Si riporta l\'articolo 1, comma 1, e l\'allegato A, numero 4), della <a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:2026-03-17;36" target="_blank">legge 17 marzo 2026, n. 36</a> (Delega al Governo per il recepimento delle direttive europee e l\'attuazione di altri atti dell\'Unione europea - Legge di delegazione europea 2025), pubblicata nella Gazzetta Ufficiale 25 marzo 2026, n. 70: \n            <br>\n             &laquo;Art. 1 (Delega al Governo per l\'attuazione e il recepimento degli atti normativi dell\'Unione europea). - 1.\n            <br>\n             Il Governo &egrave; delegato ad adottare, secondo i termini, le procedure e i principi e criteri direttivi di cui agli <a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:2012-12-24;234~art31" target="_blank">articoli 31</a> e <a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:2012-12-24;234~art32" target="_blank">32 della legge 24 dicembre 2012, n. 234</a>, nonch&egrave; quelli specifici stabiliti dalla presente legge, i decreti legislativi per l\'attuazione e il recepimento degli atti dell\'Unione europea di cui agli articoli da 3 a 19 della presente legge e all\'annesso allegato A. \n            <br>\n             2. - 3. (Omissis).&raquo; \n            <br>\n             &laquo;Allegato A (articolo 1, comma 1) \n            <br>\n             1) - 3) (Omissis) \n            <br>\n             4) <a href="http://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX:32024L2853" target="_blank">direttiva (UE) 2024/2853 del Parlamento europeo e del Consiglio, del 23 ottobre 2024</a>, sulla responsabilit&agrave; per danno da prodotti difettosi, che abroga la <a href="http://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX:31985L0374" target="_blank">direttiva 85/374/CEE del Consiglio</a> (Testo rilevante ai fini del SEE); \n            <br>\n             5) - 18) (Omissis).&raquo;. \n            <br>\n             - La <a href="http://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX:32024L2853" target="_blank">direttiva (UE) 2024/2853 del Parlamento europeo e del Consiglio, del 23 ottobre 2024</a>, sulla responsabilit&agrave; per danno da prodotti difettosi, che abroga la <a href="http://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX:31985L0374" target="_blank">direttiva 85/374/CEE del Consiglio</a>, &egrave; pubblicata nella G.U.U.E. 18 novembre 2024, Serie L. \n            <br>\n             - Il <a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legislativo:2005-09-06;206" target="_blank">decreto legislativo 6 settembre 2005, n. 206</a>, recante: &laquo;<a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legislativo:2005-09-06;206" target="_blank">Codice del consumo</a>, a norma dell\'<a href="http://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:2003-07-29;229~art7" target="_blank">articolo 7 della legge 29 luglio 2003, n. 229</a>&raquo;, &egrave; pubblicato nella Gazzetta Ufficiale 8 ottobre 2005, n. 235, S.O. \n            <br>\n             \n            <br>\n            \n        </div>\n    </div>';
