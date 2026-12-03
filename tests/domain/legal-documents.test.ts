/**
 * @fileoverview Legal selectors, source-order rendering, and AKN provenance.
 * @module tests/domain/legal-documents.test
 */
import { describe, expect, it } from 'vitest';
import { parseAkn } from '@/domain/akn.js';
import { parseArticleHtml } from '@/domain/article-html.js';
import {
  outlineLegalText,
  renderLegalText,
  selectPart,
  selectProvision,
} from '@/domain/legal-text.js';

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
    });
    expect(selectProvision(tree, { article: '1', annex: 2 })).toEqual({ status: 'article_absent' });
    const annex = selectProvision(tree, { article: '1', annex: 1 });
    expect(annex.status === 'found' && renderLegalText(annex.node)).toBe(
      'Art. 1\n\nAllegato separato.',
    );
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
});
