import { Fragment, createElement, type ReactNode } from 'react';
import { OPERATING_RULE_DOCUMENTS, type OperatingRuleDocument } from '../lib/operating-rule-documents';

type Heading = { level: number; text: string; id: string };
type Block =
  | { kind: 'heading'; heading: Heading }
  | { kind: 'paragraph' | 'quote'; text: string }
  | { kind: 'list'; ordered: boolean; start: number; items: string[] }
  | { kind: 'table'; headers: string[]; rows: string[][]; align: Array<'left' | 'center' | 'right'> };

const tableCells = (line: string) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim());
const listItem = (line: string) => line.match(/^(?:([-+*])\s+|(\d+)\.\s+)(.*)$/);
const isTableDivider = (line: string) => /^\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?$/.test(line.trim());

/** Small renderer for the fixed, trusted source documents; no raw HTML is executed. */
function parseDocument(document: OperatingRuleDocument): Block[] {
  const lines = document.markdown.replace(/\r\n/g, '\n').split('\n');
  const blocks: Block[] = [];
  let headingNumber = 0;
  let i = 0;
  const startsBlock = (index: number) =>
    /^(?:#{1,6}\s|>\s?)/.test(lines[index] || '') ||
    !!listItem(lines[index] || '') ||
    (index + 1 < lines.length && lines[index].includes('|') && isTableDivider(lines[index + 1]));

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const heading = line.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      headingNumber++;
      blocks.push({ kind: 'heading', heading: { level: heading[1].length, text: heading[2], id: document.id + '-heading-' + headingNumber } });
      i++;
      continue;
    }
    if (i + 1 < lines.length && line.includes('|') && isTableDivider(lines[i + 1])) {
      const headers = tableCells(line);
      const align = tableCells(lines[i + 1]).map(cell => cell.startsWith(':') && cell.endsWith(':') ? 'center' as const : cell.endsWith(':') ? 'right' as const : 'left' as const);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) { rows.push(tableCells(lines[i])); i++; }
      blocks.push({ kind: 'table', headers, rows, align });
      continue;
    }
    if (/^>\s?/.test(line)) {
      const quote: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) { quote.push(lines[i].replace(/^>\s?/, '')); i++; }
      blocks.push({ kind: 'quote', text: quote.join('\n') });
      continue;
    }
    const firstItem = listItem(line);
    if (firstItem) {
      const ordered = !!firstItem[2];
      const start = ordered ? Number(firstItem[2]) : 1;
      const items: string[] = [];
      while (i < lines.length) {
        const item = listItem(lines[i]);
        if (!item || !!item[2] !== ordered) break;
        items.push(item[3]);
        i++;
      }
      blocks.push({ kind: 'list', ordered, start, items });
      continue;
    }
    const paragraph: string[] = [line];
    i++;
    while (i < lines.length && lines[i].trim() && !startsBlock(i)) { paragraph.push(lines[i]); i++; }
    blocks.push({ kind: 'paragraph', text: paragraph.join('\n') });
  }
  return blocks;
}

function resolveLink(href: string, document: OperatingRuleDocument): { href: string; external: boolean } | null {
  const other = OPERATING_RULE_DOCUMENTS.find(item => href === item.filename || href === './' + item.filename || href === item.sourceUrl);
  if (other) return { href: '#' + other.id, external: false };
  if (href.startsWith('#')) return { href, external: false };
  try {
    const url = new URL(href, document.sourceUrl);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return { href: url.href, external: true };
  } catch { return null; }
}

function inline(text: string, document: OperatingRuleDocument): ReactNode[] {
  const nodes: ReactNode[] = [];
  const token = /\[([^\]]+)\]\(([^\s)]+)\)|\*\*([^*]+)\*\*|`([^`]+)`| {2,}\n/g;
  let offset = 0;
  let match: RegExpExecArray | null;
  while ((match = token.exec(text))) {
    if (match.index > offset) nodes.push(text.slice(offset, match.index));
    const key = match.index;
    if (match[1] !== undefined) {
      const link = resolveLink(match[2], document);
      nodes.push(link ? <a key={key} href={link.href} target={link.external ? '_self' : undefined} title={link.external ? link.href : undefined}>{inline(match[1], document)}</a> : <Fragment key={key}>{match[1]}</Fragment>);
    } else if (match[3] !== undefined) {
      nodes.push(<strong key={key}>{inline(match[3], document)}</strong>);
    } else if (match[4] !== undefined) {
      nodes.push(<code key={key}>{match[4]}</code>);
    } else {
      nodes.push(<br key={key}/>);
    }
    offset = token.lastIndex;
  }
  if (offset < text.length) nodes.push(text.slice(offset));
  return nodes;
}

function renderBlock(block: Exclude<Block, { kind: 'heading' }>, document: OperatingRuleDocument, key: number): ReactNode {
  if (block.kind === 'paragraph') return <p key={key}>{inline(block.text, document)}</p>;
  if (block.kind === 'quote') return <blockquote key={key}><p>{inline(block.text, document)}</p></blockquote>;
  if (block.kind === 'list') {
    const items = block.items.map((item, index) => <li key={index}>{inline(item, document)}</li>);
    return block.ordered ? <ol key={key} start={block.start}>{items}</ol> : <ul key={key}>{items}</ul>;
  }
  if (block.kind === 'table') return (
    <div className="rules-document-table" role="region" aria-label={block.headers.join('・') + 'の表'} tabIndex={0} key={key}>
      <table>
        <thead><tr>{block.headers.map((cell, index) => <th key={index} scope="col" style={{ textAlign: block.align[index] }}>{inline(cell, document)}</th>)}</tr></thead>
        <tbody>{block.rows.map((row, rowIndex) => <tr key={rowIndex}>{row.map((cell, index) => <td key={index} style={{ textAlign: block.align[index] }}>{inline(cell, document)}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
  return null;
}

const documents = OPERATING_RULE_DOCUMENTS.map(document => ({ document, blocks: parseDocument(document) }));

function DocumentBody({ document, blocks }: { document: OperatingRuleDocument; blocks: Block[] }) {
  const sections: Array<{ heading: Heading | null; blocks: Array<Exclude<Block, { kind: 'heading' }>> }> = [];
  for (const block of blocks) {
    if (block.kind === 'heading') sections.push({ heading: block.heading, blocks: [] });
    else {
      if (!sections.length) sections.push({ heading: null, blocks: [] });
      sections[sections.length - 1].blocks.push(block);
    }
  }
  return <article className="full-rules-document" id={document.id} aria-labelledby={document.id + '-heading-1'}>
    <p className="eyebrow">{document.label} · {document.date}</p>
    <p>取得元：GitHub（ギットハブ）公開資料</p>
    <p><a href={document.sourceUrl} target="_self">{document.sourceUrl}</a></p>
    {sections.map((section, index) => <section className="rules-document-section" key={index} aria-labelledby={section.heading?.id}>
      {section.heading && createElement('h' + Math.min(section.heading.level + 1, 6), { id: section.heading.id }, inline(section.heading.text, document))}
      {section.blocks.map((block, blockIndex) => renderBlock(block, document, blockIndex))}
    </section>)}
    <p><a href="#full-rules-toc">運営ルールの目次へ戻る</a></p>
  </article>;
}

export default function FullRules() {
  return <div>
    <div className="notice"><p><strong>2026年11月30日版の運営ルール全文です。</strong><br/>参加・紹介・貢献付与の統一仕様を先に掲載しています。参加方法・付与額・配布上限・費用について記載が異なる場合は、この統一仕様を優先します。初期運営・配分の統一仕様は、投票や創設者の権限などを確認する参照資料として続けて掲載しています。本文は取得元の文章を省略せず掲載しています。</p></div>
    <nav className="rules-toc" id="full-rules-toc" aria-label="運営ルール全文の目次">
      <h2>読みたい項目を選ぶ</h2>
      {documents.map(({ document, blocks }) => <div key={document.id}>
        <h3><a href={'#' + document.id}>{document.label}</a></h3>
        <ul>{blocks.flatMap(block => block.kind === 'heading' && block.heading.level > 1 ? [
          <li key={block.heading.id}><a href={'#' + block.heading.id}>{inline(block.heading.text, document)}</a></li>
        ] : [])}</ul>
      </div>)}
    </nav>
    {documents.map(({ document, blocks }) => <DocumentBody key={document.id} document={document} blocks={blocks}/>)}
  </div>;
}

