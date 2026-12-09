// Box 6: save report.md, report.html, report.docx into reports/.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Marked } from 'marked';
import { Document, Packer, Paragraph, TextRun, HeadingLevel } from 'docx';

const here = path.dirname(fileURLToPath(import.meta.url));
// Vercel's disk is read-only except /tmp.
export const REPORTS_DIR = process.env.VERCEL ? '/tmp/reports' : path.join(here, '..', 'reports');

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Report text can be influenced by web pages, so raw HTML is escaped and only http(s) links are kept.
const marked = new Marked({
  renderer: {
    html: (token) => esc(token.text),
    link(token) {
      const inner = this.parser.parseInline(token.tokens);
      return /^https?:\/\//i.test(token.href) ? `<a href="${esc(token.href)}" target="_blank" rel="noopener noreferrer">${inner}</a>` : inner;
    },
    image: (token) => esc(token.text ?? ''),
  },
});

export const renderMarkdown = (md) => marked.parse(md);

const PAGE_CSS = `body{font:16px/1.6 system-ui,sans-serif;max-width:800px;margin:2rem auto;padding:0 1rem;color:#222}
h1,h2,h3{line-height:1.25}a{color:#0b5fff}blockquote{border-left:4px solid #ddd;margin:0;padding:.2rem 1rem;color:#555}`;

function slugify(s) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'report';
}

function runs(text) {
  // Minimal inline support for **bold**, with link syntax flattened to "text (url)".
  const flat = text.replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '$1 ($2)');
  return flat.split(/(\*\*[^*]+\*\*)/).filter(Boolean).map((part) =>
    part.startsWith('**') ? new TextRun({ text: part.slice(2, -2), bold: true }) : new TextRun(part.replace(/[*_`]/g, '')),
  );
}

function markdownToDocx(md) {
  const heading = [null, HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3];
  const children = [];
  for (const line of md.split('\n')) {
    const h = /^(#{1,3})\s+(.*)/.exec(line);
    const b = /^[-*]\s+(.*)/.exec(line);
    const n = /^\d+\.\s+(.*)/.exec(line);
    if (h) children.push(new Paragraph({ heading: heading[h[1].length], children: runs(h[2]) }));
    else if (b) children.push(new Paragraph({ bullet: { level: 0 }, children: runs(b[1]) }));
    else if (n) children.push(new Paragraph({ children: runs(line) }));
    else if (line.trim()) children.push(new Paragraph({ children: runs(line.replace(/^>\s?/, '')) }));
  }
  return new Document({ sections: [{ children }] });
}

export async function exportReport({ question, markdown }) {
  await fs.mkdir(REPORTS_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const base = `${slugify(question)}-${stamp}`;
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(question)}</title><style>${PAGE_CSS}</style></head><body>${renderMarkdown(markdown)}</body></html>`;
  const docx = await Packer.toBuffer(markdownToDocx(markdown));
  await Promise.all([
    fs.writeFile(path.join(REPORTS_DIR, `${base}.md`), markdown),
    fs.writeFile(path.join(REPORTS_DIR, `${base}.html`), html),
    fs.writeFile(path.join(REPORTS_DIR, `${base}.docx`), docx),
  ]);
  return { md: `${base}.md`, html: `${base}.html`, docx: `${base}.docx` };
}
