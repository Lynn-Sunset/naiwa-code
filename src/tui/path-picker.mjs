import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { activeAtToken, formatFileMention } from '@deepseek-ai/dsh-file-reference/grammar';
import { git, outside, walkFiles } from '../files.mjs';
import { plain } from '../terminal.mjs';

export function unquotePath(input) {
  return (input.startsWith('"') || input.startsWith("'")) && input.at(-1) === input[0] ? input.slice(1, -1) : input;
}

export function expandHome(input) {
  if (input === '~') return homedir();
  return /^~[\\/]/u.test(input) ? join(homedir(), input.slice(2)) : input;
}

export function mentionAt(editor) {
  const before = editor.text.slice(0, editor.caret);
  let token = activeAtToken(before, before.length);
  if (!token) {
    const at = before.lastIndexOf('@');
    if (at > 0 && /[\p{Script=Han}，。！？：、（「]/u.test(before[at - 1]))
      token = activeAtToken(before.slice(at), before.length - at);
  }
  if (!token || (!token.quoted && /["@]/u.test(token.query))) return null;
  const tail = editor.text.slice(editor.caret);
  const throughQuote = token.quoted && /^[^"\n]*"/u.exec(tail);
  const after = throughQuote ? throughQuote[0] : /^[^\s@"]*/u.exec(tail)[0];
  return { query: token.query, quoted: token.quoted, start: editor.caret - token.prefix.length, end: editor.caret + after.length };
}

export function insertMention(editor, token, path) {
  const name = path.split(sep).join('/');
  const reference = formatFileMention({ kind: 'file', path: name }, token.quoted);
  if (!reference) return;
  const tail = editor.text.slice(token.end);
  const lead = token.start && !/\s/u.test(editor.text[token.start - 1]) ? ' ' : '';
  const insertion = lead + reference + (!tail || !/^\s/u.test(tail) ? ' ' : '');
  editor.text = editor.text.slice(0, token.start) + insertion + tail;
  editor.caret = token.start + insertion.length + (tail.startsWith(' ') ? 1 : 0);
}

const unsafeFileName = /[\u0000-\u001f\u007f-\u009f"]/u;

function indexFiles(names) {
  const entries = [];
  for (const name of names) {
    if (unsafeFileName.test(name)) continue;
    const lower = name.replaceAll('\\', '/').toLowerCase();
    const slash = lower.lastIndexOf('/');
    entries.push({ name, lower, leaf: slash < 0 ? lower : lower.slice(slash + 1) });
  }
  return entries;
}

function fileMatches(entries, query) {
  const q = query.toLowerCase().replaceAll('\\', '/');
  const scored = [];
  for (let idx = 0; idx < entries.length; idx++) {
    const entry = entries[idx];
    const { lower, leaf } = entry;
    let rank = leaf === q || lower === q ? 0 : leaf.startsWith(q) ? 1 : lower.includes(q) ? 2 : 3;
    if (rank === 3) {
      if (!q) continue;
      let i = 0;
      for (let j = 0; j < lower.length && i < q.length; j++) if (lower.charCodeAt(j) === q.charCodeAt(i)) i++;
      if (i !== q.length) continue;
    }
    scored.push({ name: entry.name, rank });
  }
  return scored.sort((a, b) => a.rank - b.rank || a.name.length - b.name.length || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

async function previewFile(cwd, name) {
  const path = resolve(cwd, name);
  if (outside(cwd, await realpath(dirname(path)))) return '链接目录指向当前工作目录以外的位置';
  if (!(await lstat(path)).isFile()) return '此条目无法预览';
  const file = await open(path, 'r');
  try {
    const bytes = Buffer.alloc(4096);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    const content = bytes.subarray(0, bytesRead);
    if (content.includes(0)) return '二进制文件';
    if (!bytesRead) return '空文件';
    return plain(content.toString('utf8')).split('\n').slice(0, 5).map((line, i) => (i + 1) + '  ' + line).join('\n');
  } finally { await file.close(); }
}

export class PathBrowser {
  constructor(kind, cwd, recent, changed) {
    Object.assign(this, { kind, cwd, recent, changed });
    this.controller = new AbortController();
    this.items = [];
    this.index = 0;
    this.editor = { text: '', caret: 0 };
    this.revision = 0;
  }

  close() { this.controller.abort(); this.revision++; }

  async directoryItems(query) {
    const raw = expandHome(unquotePath(query.trim()).replace(/^["']/u, ''));
    const full = resolve(this.cwd, raw || '.');
    const listing = !raw || /[\\/]$/u.test(raw);
    const parent = listing ? full : dirname(full);
    const prefix = listing ? '' : basename(full).toLowerCase();
    const entries = await readdir(parent, { withFileTypes: true });
    const child = entries.filter(e => e.isDirectory() && e.name.toLowerCase().startsWith(prefix))
      .sort((a, b) => a.name.localeCompare(b.name)).map(e => ({ value: join(parent, e.name), label: e.name, kind: 'child', detail: '子目录' }));
    const recent = this.recent.filter(path => path !== this.cwd && (!raw || path.toLowerCase().includes(raw.toLowerCase())))
      .map(value => ({ value, label: value, detail: '最近访问' }));
    const seen = new Set();
    const candidates = raw ? [...child, ...recent] : [...recent, ...child];
    const rows = candidates.filter(item => {
      if (seen.has(item.value)) return false;
      seen.add(item.value);
      return true;
    });
    if (listing) {
      if (raw) rows.unshift({ value: full, label: '.', kind: 'self', detail: '进入此目录' });
      if (dirname(parent) !== parent && !seen.has(dirname(parent))) rows.push({ value: dirname(parent), label: '..', detail: '上一级' });
    }
    return rows;
  }

  async fileItems(query) {
    const signal = this.controller.signal;
    this.files ??= git(this.cwd, ['ls-files', '-t', '--cached', '--others', '--deleted', '--exclude-standard', '-z', '--', '.'], { signal })
      .then(output => {
        const rows = output.split('\0').filter(Boolean);
        const deleted = new Set(rows.filter(s => s.startsWith('R ')).map(s => s.slice(2)));
        return { entries: indexFiles([...new Set(rows.map(s => s.slice(2)).filter(name => !deleted.has(name)))]) };
      })
      .catch(() => { signal.throwIfAborted(); return walkFiles(this.cwd, { signal }).then(({ names, incomplete }) => ({ entries: indexFiles(names), incomplete })); });
    const { entries, incomplete } = await this.files;
    const rows = fileMatches(entries, query);
    this.more = (rows.length > 120 ? '显示前 120 项' : '') + (incomplete ? ' · 目录扫描受限' : '');
    return rows.slice(0, 120).map(({ name }) => ({ value: name, label: name, detail: '' }));
  }

  update(query) {
    if (this.query === query) return;
    this.query = query;
    const revision = ++this.revision;
    this.index = 0;
    this.moved = false;
    this.items = [];
    this.preview = '';
    this.message = '正在读取…';
    const work = this.kind === 'directory' ? this.directoryItems(query) : this.fileItems(query);
    this.ready = work.then(items => {
      if (revision !== this.revision) return;
      this.items = items;
      this.message = items.length ? '' : '没有匹配项';
      this.select(0, false);
    }, error => {
      if (revision !== this.revision) return;
      this.message = '无法读取 · ' + plain(error.message);
      this.changed();
    });
    this.changed();
  }

  select(index, moved = true) {
    this.index = Math.max(0, Math.min(this.items.length - 1, index));
    this.moved = moved;
    const item = this.items[this.index], revision = this.revision;
    this.preview = this.kind === 'directory' ? item?.value || '' : '';
    if (item && this.kind === 'file') {
      this.previewReady = previewFile(this.cwd, item.value).catch(() => '暂时无法预览').then(text => {
        if (this.revision === revision && this.items[this.index] === item) { this.preview = text; this.changed(); }
      });
    }
    this.changed();
  }

  view() {
    return { title: this.kind === 'directory' ? '切换工作目录' : '引用文件', items: this.items, index: this.index,
      path: this.kind, picker: this.kind === 'directory', preview: this.preview, more: this.more, message: this.message };
  }
}
