import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const README_PATH = path.join(__dirname, 'README.md');
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

const ALLOWED_TAGS = new Set([
  'div', 'p', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'a', 'img', 'strong', 'b', 'em', 'i', 'code', 'pre', 'sub', 'sup',
  'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tr', 'th', 'td',
  'blockquote', 'details', 'summary',
]);

const ALLOWED_ATTRS = new Set([
  'href', 'src', 'alt', 'align', 'width', 'height', 'title',
]);

function escapeHtml(text) {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function sanitizeUrl(rawUrl) {
  const trimmed = rawUrl.trim();
  if (/^(https?:\/\/|mailto:|#)/i.test(trimmed)) {
    return trimmed;
  }
  return '';
}

function sanitizeTag(rawTag) {
  const closeMatch = rawTag.match(/^<\/\s*([a-zA-Z0-9]+)\s*>$/);
  if (closeMatch) {
    const tag = closeMatch[1].toLowerCase();
    return ALLOWED_TAGS.has(tag) ? `</${tag}>` : '';
  }

  const openMatch = rawTag.match(/^<\s*([a-zA-Z0-9]+)([\s\S]*?)(\/?)>$/);
  if (!openMatch) return escapeHtml(rawTag);

  const tag = openMatch[1].toLowerCase();
  if (!ALLOWED_TAGS.has(tag)) return '';

  const attrSource = openMatch[2] || '';
  const selfClosing = tag === 'br' || tag === 'hr' || tag === 'img';
  const attrs = [];
  const attrRegex = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let match;
  while ((match = attrRegex.exec(attrSource)) !== null) {
    const name = match[1].toLowerCase();
    if (!ALLOWED_ATTRS.has(name)) continue;
    const rawVal = match[2] ?? match[3] ?? match[4] ?? '';
    if (name === 'href' || name === 'src') {
      const safeUrl = sanitizeUrl(rawVal);
      if (!safeUrl) continue;
      attrs.push(`${name}="${escapeHtml(safeUrl)}"`);
    } else {
      attrs.push(`${name}="${escapeHtml(rawVal)}"`);
    }
  }

  if (tag === 'a' && attrs.some((a) => a.startsWith('href="http'))) {
    attrs.push('target="_blank" rel="noopener noreferrer"');
  }
  if (tag === 'img') {
    attrs.push('referrerpolicy="no-referrer"');
  }

  const attrStr = attrs.length ? ` ${attrs.join(' ')}` : '';
  return selfClosing ? `<${tag}${attrStr}>` : `<${tag}${attrStr}>`;
}

function renderInline(line) {
  const placeholders = [];
  const stash = (html) => {
    const token = `\u0000${placeholders.length}\u0000`;
    placeholders.push(html);
    return token;
  };

  let out = line.replace(/`([^`]+)`/g, (_, code) => stash(`<code>${escapeHtml(code)}</code>`));
  out = out.replace(/<\/?[a-zA-Z][a-zA-Z0-9]*(?:\s[^<>]*)?\/?>/g, (tag) => stash(sanitizeTag(tag)));
  out = out.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_, alt, url) => {
    const safe = sanitizeUrl(url);
    return safe ? stash(`<img src="${escapeHtml(safe)}" alt="${escapeHtml(alt)}" referrerpolicy="no-referrer">`) : '';
  });
  out = out.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, url) => {
    const safe = sanitizeUrl(url);
    if (!safe) return escapeHtml(label);
    const renderedLabel = label
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\*([^*]+)\*/g, '<em>$1</em>');
    const ext = /^https?:\/\//i.test(safe) ? ' target="_blank" rel="noopener noreferrer"' : '';
    return stash(`<a href="${escapeHtml(safe)}"${ext}>${renderedLabel}</a>`);
  });

  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/(^|[\s(])\*([^*]+)\*(?=[\s).,!?]|$)/g, '$1<em>$2</em>');
  out = out.replace(/\u0000(\d+)\u0000/g, (_, idx) => placeholders[Number(idx)] ?? '');
  return out;
}

function splitTableRow(line) {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

function isTableSeparator(line) {
  return /^\|?[\s:]*-{3,}[\s:]*(\|[\s:]*-{3,}[\s:]*)+\|?$/.test(line.trim());
}

function renderMarkdown(md) {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const html = [];
  let inCode = false;
  let codeLines = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (trimmed.startsWith('```')) {
      if (inCode) {
        html.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
        codeLines = [];
        inCode = false;
      } else {
        inCode = true;
      }
      i += 1;
      continue;
    }

    if (inCode) {
      codeLines.push(line);
      i += 1;
      continue;
    }

    if (!trimmed) {
      i += 1;
      continue;
    }

    if (/^---+$/.test(trimmed)) {
      html.push('<hr>');
      i += 1;
      continue;
    }

    if (trimmed.startsWith('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableRow(line);
      const alignments = splitTableRow(lines[i + 1]).map((cell) => {
        if (cell.startsWith(':') && cell.endsWith(':')) return 'center';
        if (cell.endsWith(':')) return 'right';
        return 'left';
      });
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      const thead = headers
        .map((h, idx) => `<th style="text-align:${alignments[idx] || 'left'}">${renderInline(h)}</th>`)
        .join('');
      const tbody = rows
        .map(
          (row) =>
            `<tr>${row
              .map((cell, idx) => `<td style="text-align:${alignments[idx] || 'left'}">${renderInline(cell)}</td>`)
              .join('')}</tr>`
        )
        .join('');
      html.push(`<div class="table-wrap"><table><thead><tr>${thead}</tr></thead><tbody>${tbody}</tbody></table></div>`);
      continue;
    }

    if (/^-\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^-\s+/.test(lines[i].trim())) {
        items.push(`<li>${renderInline(lines[i].trim().replace(/^-\s+/, ''))}</li>`);
        i += 1;
      }
      html.push(`<ul>${items.join('')}</ul>`);
      continue;
    }

    const heading = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      const level = heading[1].length;
      html.push(`<h${level}>${renderInline(heading[2])}</h${level}>`);
      i += 1;
      continue;
    }

    if (/^<p\b/i.test(trimmed) && !/<\/p>\s*$/i.test(trimmed)) {
      const block = [renderInline(line)];
      i += 1;
      while (i < lines.length) {
        block.push(renderInline(lines[i]));
        if (/<\/p>\s*$/i.test(lines[i].trim())) {
          i += 1;
          break;
        }
        i += 1;
      }
      html.push(block.join('\n'));
      continue;
    }

    if (/^<\/?(div|table|thead|tbody|tr|th|td|br|ul|ol|li|blockquote|details|summary|p|a|img)\b/i.test(trimmed)) {
      html.push(renderInline(line));
      i += 1;
      continue;
    }

    const paraLines = [renderInline(line.replace(/\s{2}$/, '<br>'))];
    i += 1;
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trim().startsWith('#') &&
      !lines[i].trim().startsWith('|') &&
      !lines[i].trim().startsWith('```') &&
      !/^---+$/.test(lines[i].trim()) &&
      !/^-\s+/.test(lines[i].trim()) &&
      !/^<\/?(div|table|details|summary|p|br)\b/i.test(lines[i].trim())
    ) {
      paraLines.push(renderInline(lines[i].replace(/\s{2}$/, '<br>')));
      i += 1;
    }
    html.push(`<p>${paraLines.join('\n')}</p>`);
  }

  if (inCode) {
    html.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
  }

  return html.join('\n');
}

function buildPage(readmeRaw, view, theme) {
  const rendered = renderMarkdown(readmeRaw);
  const rawEscaped = escapeHtml(readmeRaw);
  const isRaw = view === 'raw';
  const isLight = theme === 'light';
  const viewParam = isRaw ? '&view=raw' : '';
  const themeParam = isLight ? '&theme=light' : '';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>himanshuchandelkar / README.md</title>
  <style>
    :root { color-scheme: ${isLight ? 'light' : 'dark'}; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 28px 16px 48px;
      background: ${isLight ? '#f6f8fa' : '#0d1117'};
      color: ${isLight ? '#1f2328' : '#e6edf3'};
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", Helvetica, Arial, sans-serif;
      line-height: 1.6;
    }
    .shell {
      max-width: 920px;
      margin: 0 auto;
      background: ${isLight ? '#ffffff' : '#0d1117'};
      border: 1px solid ${isLight ? '#d0d7de' : '#30363d'};
      border-radius: 8px;
      overflow: hidden;
    }
    .bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 10px 16px;
      background: ${isLight ? '#f6f8fa' : '#161b22'};
      border-bottom: 1px solid ${isLight ? '#d0d7de' : '#30363d'};
      font-size: 13px;
    }
    .repo { font-weight: 600; color: ${isLight ? '#1f2328' : '#e6edf3'}; }
    .repo span { color: ${isLight ? '#59636e' : '#8b949e'}; font-weight: 400; }
    .tabs { display: flex; align-items: center; gap: 6px; }
    .tab {
      text-decoration: none;
      color: ${isLight ? '#1f2328' : '#c9d1d9'};
      padding: 4px 10px;
      border-radius: 6px;
      border: 1px solid transparent;
      font-weight: 500;
    }
    .tab:hover { background: ${isLight ? '#eaeef2' : '#21262d'}; }
    .tab.active {
      background: ${isLight ? '#ffffff' : '#0d1117'};
      border-color: ${isLight ? '#d0d7de' : '#30363d'};
    }
    .readme { padding: 32px; }
    .readme [align="center"] { text-align: center; }
    .readme p[align="center"] {
      text-align: center;
      margin-top: 16px;
      line-height: 2.2;
    }
    .readme h1 {
      margin: 8px 0 12px;
      padding-bottom: 0.3em;
      font-size: 2em;
      font-weight: 600;
      border-bottom: 1px solid ${isLight ? '#d1d9e0b3' : '#21262d'};
    }
    .readme h2 {
      margin: 28px 0 14px;
      padding-bottom: 0.3em;
      font-size: 1.4em;
      font-weight: 600;
      border-bottom: 1px solid ${isLight ? '#d1d9e0b3' : '#21262d'};
    }
    .readme p { margin: 0 0 12px; }
    .readme ul { margin: 0 0 14px; padding-left: 1.5em; }
    .readme li { margin-bottom: 6px; }
    .readme hr {
      height: 1px;
      padding: 0;
      margin: 26px 0;
      background-color: ${isLight ? '#d1d9e0' : '#21262d'};
      border: 0;
    }
    .readme a { color: ${isLight ? '#0969da' : '#58a6ff'}; text-decoration: none; }
    .readme a:hover { text-decoration: underline; }
    .readme img { max-width: 100%; vertical-align: middle; }
    .readme sub { color: ${isLight ? '#59636e' : '#8b949e'}; font-size: 0.85em; }
    .table-wrap { overflow-x: auto; margin: 12px 0 16px; }
    .readme table { width: 100%; border-collapse: collapse; }
    .readme td, .readme th {
      padding: 9px 13px;
      border: 1px solid ${isLight ? '#d0d7de' : '#30363d'};
      vertical-align: top;
      font-size: 14px;
    }
    .readme thead th { background: ${isLight ? '#f6f8fa' : '#161b22'}; font-weight: 600; }
    .readme tbody tr:nth-child(even) { background: ${isLight ? '#f6f8fa' : '#161b2280'}; }
    .readme code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 0.88em;
      background: ${isLight ? '#eff1f3' : '#6e768133'};
      padding: 0.15em 0.4em;
      border-radius: 4px;
    }
    .readme details {
      margin-top: 12px;
      border: 1px solid ${isLight ? '#d0d7de' : '#30363d'};
      border-radius: 6px;
      padding: 10px 14px;
    }
    .readme summary { cursor: pointer; font-weight: 600; }
    .raw {
      margin: 0;
      padding: 20px 24px;
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 13px;
      line-height: 1.55;
      white-space: pre-wrap;
      word-break: break-word;
      color: ${isLight ? '#1f2328' : '#c9d1d9'};
      background: ${isLight ? '#ffffff' : '#0d1117'};
    }
    @media (max-width: 600px) {
      .readme { padding: 20px 16px; }
    }
  </style>
</head>
<body>
  <div class="shell">
    <div class="bar">
      <div class="repo">himanshuchandelkar <span>/ README.md</span></div>
      <nav class="tabs" aria-label="README view">
        <a class="tab${isRaw ? '' : ' active'}" href="/?view=preview${themeParam}">Preview</a>
        <a class="tab${isRaw ? ' active' : ''}" href="/?view=raw${themeParam}">Raw</a>
        <a class="tab" href="/?theme=${isLight ? 'dark' : 'light'}${viewParam}">${isLight ? 'Dark' : 'Light'}</a>
      </nav>
    </div>
    ${isRaw ? `<pre class="raw">${rawEscaped}</pre>` : `<article class="readme">${rendered}</article>`}
  </div>
</body>
</html>`;
}

const server = http.createServer(async (req, res) => {
  try {
    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (reqUrl.pathname === '/README.md') {
      const raw = await fs.readFile(README_PATH, 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8' });
      res.end(raw);
      return;
    }
    const raw = await fs.readFile(README_PATH, 'utf8');
    const view = reqUrl.searchParams.get('view') === 'raw' ? 'raw' : 'preview';
    const theme = reqUrl.searchParams.get('theme') === 'light' ? 'light' : 'dark';
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(buildPage(raw, view, theme));
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(`Failed to load README.md: ${err instanceof Error ? err.message : 'Unknown error'}`);
  }
});

server.listen(PORT, HOST, () => {
  console.log(`README preview listening on http://${HOST}:${PORT}`);
});
