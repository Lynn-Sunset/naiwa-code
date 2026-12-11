import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, readlink, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { structuredPatch } from 'diff';
import { git, outside, walkFiles } from './files.mjs';
import { plain } from './terminal.mjs';

const maxFile = 512 * 1024, maxBytes = 16 * 1024 * 1024, maxFiles = 800;
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const hash = data => createHash('sha256').update(data).digest('hex');
const missing = { kind: 'missing', key: 'missing' };
const unknown = { kind: 'unknown' };
const budget = () => ({ bytes: 0, incomplete: false });
const parts = raw => raw.split('\0').filter(Boolean);
const slash = name => name.split(sep).join('/');

function fromBytes(data, space) {
  if (data.includes(0)) return { kind: 'binary', key: hash(data) };
  let text;
  try { text = utf8.decode(data); }
  catch { return { kind: 'binary', key: hash(data) }; }
  let key;
  if (data.includes(13)) {
    text = text.replaceAll('\r\n', '\n');
    key = hash(text);
  } else {
    const bom = data.length >= 3 && data[0] === 0xef && data[1] === 0xbb && data[2] === 0xbf;
    key = hash(bom ? data.subarray(3) : data);
  }
  if (space.bytes + data.length > maxBytes) { space.incomplete = true; return { kind: 'large', key }; }
  space.bytes += data.length;
  return { kind: 'text', text, key };
}

function isDirOutside(root, dir, cache) {
  let check = cache.get(dir);
  if (!check) {
    check = realpath(dir).then(real => outside(root, real));
    cache.set(dir, check);
  }
  return check;
}

async function readDisk(root, name, space, dirCache) {
  const path = resolve(root, name);
  if (outside(root, path)) return unknown;
  try {
    if (await isDirOutside(root, dirname(path), dirCache)) return unknown;
    const info = await lstat(path);
    if (info.isSymbolicLink()) return { kind: 'link', key: await readlink(path) };
    if (!info.isFile()) return unknown;
    const mode = process.platform === 'win32' ? 0 : info.mode & 0o111;
    if (info.size > maxFile) return { kind: 'large', key: [info.size, info.mtimeMs, mode].join('/'), mode };
    const file = await open(path, 'r');
    try {
      const data = Buffer.allocUnsafe(info.size);
      let used = 0;
      while (used < data.length) {
        const { bytesRead } = await file.read(data, used, data.length - used, used);
        if (!bytesRead) break;
        used += bytesRead;
      }
      return { ...fromBytes(data.subarray(0, used), space), mode };
    } finally { await file.close(); }
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes(error.code)) return missing;
    return unknown;
  }
}

// Resolve both sides of a review together. Read contents by immutable object ID, in bounded batches.
async function gitBlobs(root, references, space, signal) {
  const result = new Map([[null, missing]]), queries = new Map();
  for (const ref of new Set(references)) {
    if (ref == null) continue;
    let query = ref;
    if (/[\r\n]/u.test(ref)) {
      // A POSIX file name may contain a newline in Git's line-based batch protocol.
      try { query = (await git(root, ['rev-parse', '--verify', '-q', ref], { signal })).trim(); }
      catch (error) { if (error.code !== 1) throw error; result.set(ref, missing); continue; }
    }
    queries.set(ref, query);
  }
  if (!queries.size) return result;
  const metadata = await git(root, ['cat-file', '--batch-check'], { input: [...queries.values()].join('\n') + '\n', signal });
  const headers = metadata.trimEnd().split('\n');
  if (headers.length !== queries.size) throw new Error('Git 返回的对象数量不完整');
  const objects = new Map();
  let i = 0;
  for (const [ref, query] of queries) {
    const header = headers[i++];
    if (header === query + ' missing') { result.set(ref, missing); continue; }
    const match = /^([0-9a-f]+) (\w+) (\d+)$/u.exec(header);
    if (!match || match[2] !== 'blob') { result.set(ref, unknown); continue; }
    const [, id, , sizeText] = match, size = Number(sizeText);
    if (size > maxFile) { result.set(ref, { kind: 'large', key: 'git:' + id }); continue; }
    if (!objects.has(id)) objects.set(id, { id, size, refs: [] });
    objects.get(id).refs.push(ref);
  }
  async function readGroup(group) {
    const bytes = await git(root, ['cat-file', '--batch'], { encoding: 'buffer', signal,
      input: group.map(obj => obj.id).join('\n') + '\n' });
    let offset = 0;
    for (const { id, size, refs } of group) {
      const end = bytes.indexOf(10, offset), next = end + 1 + size;
      if (end < 0 || bytes.toString('ascii', offset, end) !== id + ' blob ' + size || bytes[next] !== 10) {
        throw new Error('Git 对象内容不完整');
      }
      const value = fromBytes(bytes.subarray(end + 1, next), space);
      for (const ref of refs) result.set(ref, value);
      offset = next + 1;
    }
  }
  let group = [], size = 0;
  for (const object of objects.values()) {
    if (size + object.size > 4 * 1024 * 1024) { await readGroup(group); group = []; size = 0; }
    group.push(object); size += object.size;
  }
  if (group.length) await readGroup(group);
  return result;
}

async function headAt(root, signal) {
  try { return (await git(root, ['rev-parse', '--verify', '-q', 'HEAD'], { signal })).trim(); }
  catch (error) { if (error.code === 1) return null; throw error; }
}

async function mapFiles(names, read, signal) {
  const result = new Map();
  if (!names.length) return result;
  let next = 0;
  const workers = Array.from({ length: Math.min(16, names.length) }, async () => {
    while (next < names.length) {
      signal?.throwIfAborted();
      const name = names[next++];
      result.set(name, await read(name));
    }
  });
  await Promise.all(workers);
  return result;
}

function existingDescriptors(names, status, head) {
  return names.map(name => {
    const xy = status.get(name);
    if (xy === '??') return { name, untracked: true };
    if (xy.includes('U') || xy === 'AA' || xy === 'DD') return { name, conflict: true };
    const [x, y] = xy;
    const base = x === 'A' || !head ? null : head + ':' + name;
    const index = x === ' ' ? base : x === 'D' ? null : ':' + name;
    return { name, x, y, base, index };
  });
}

async function snapshot(root, isGit, ignoredRoot, signal, withExisting = false) {
  const space = budget();
  const status = new Map();
  let names, head;
  if (isGit) {
    const [changes, revision] = await Promise.all([
      git(root, ['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all', '--ignore-submodules=all'], { signal }), headAt(root, signal)]);
    for (const row of parts(changes)) status.set(row.slice(3), row.slice(0, 2));
    names = [...status.keys()];
    head = revision;
  } else {
    const listing = await walkFiles(root, { limit: maxFiles * 3, ignoredRoot, signal });
    names = listing.names.map(slash);
    space.incomplete = listing.incomplete;
  }
  if (ignoredRoot) names = names.filter(name => outside(ignoredRoot, resolve(root, name)));
  names.sort();
  const truncated = names.length > maxFiles || space.incomplete;
  if (names.length > maxFiles) { space.incomplete = true; names = names.slice(0, maxFiles); }
  const dirCache = new Map();
  const entries = isGit && withExisting ? existingDescriptors(names, status, head) : null;
  const [files, versions] = entries
    ? await Promise.all([
        mapFiles(names, name => readDisk(root, name, space, dirCache), signal),
        gitBlobs(root, entries.flatMap(e => [e.base, e.index]), space, signal),
      ])
    : [await mapFiles(names, name => readDisk(root, name, space, dirCache), signal), null];
  if ([...files.values()].includes(unknown)) space.incomplete = true;
  return { files, status, head, space, truncated, entries, versions };
}

function difference(name, a, b, group) {
  if (a.kind === 'unknown' || b.kind === 'unknown')
    return { name, group, status: '待确认', lines: ['无法完整读取这个路径。'] };
  if (a.key !== undefined && a.key === b.key && (a.mode == null || b.mode == null || a.mode === b.mode)) return;
  const status = a.kind === 'missing' ? '新增' : b.kind === 'missing' ? '删除' : '修改';
  const entry = { name, group, status };
  if ([a, b].some(v => !['text', 'missing'].includes(v.kind))) {
    const kinds = [a.kind, b.kind];
    const message = kinds.includes('binary') ? '二进制文件' : kinds.includes('link') ? '符号链接' : '文件超过文本预览限额';
    return { ...entry, lines: [message + ' · ' + status] };
  }
  const patch = structuredPatch(name, name, a.text || '', b.text || '', '', '', { context: 3, timeout: 180 });
  if (!patch) return { ...entry, lines: ['文件差异较大，逐行比较超时。'] };
  let plus = 0, minus = 0, bytes = 0, clipped = false;
  const lines = [];
  function append(line) {
    bytes += line.length;
    if (lines.length < 1200 && bytes <= 48 * 1024) lines.push(plain(line));
    else clipped = true;
  }
  for (const hunk of patch.hunks) {
    append('@@ -' + hunk.oldStart + ',' + hunk.oldLines + ' +' + hunk.newStart + ',' + hunk.newLines + ' @@');
    for (const line of hunk.lines) {
      if (line.startsWith('+')) plus++;
      if (line.startsWith('-')) minus++;
      append(line);
    }
  }
  if (clipped) lines.push('… 其余差异超出预览限额');
  if (!lines.length) lines.push(status === '修改' ? '文件属性发生变化。' : '空文件 · ' + status);
  return { ...entry, plus, minus, lines };
}

function existingRows(snap) {
  const { entries, versions, files } = snap;
  const rows = [];
  for (const { name, untracked, conflict, x, y, base, index } of entries) {
    const file = files.get(name);
    if (untracked) rows.push(difference(name, missing, file, '轮前 · 未跟踪'));
    else if (conflict) rows.push({ name, group: '轮前 · 冲突', status: '待解决', lines: ['Git 索引包含未合并的版本。'] });
    else {
      if (x !== ' ') rows.push(difference(name, versions.get(base), versions.get(index), '轮前 · 已暂存') ?? { name, group: '轮前 · 已暂存', status: '修改', lines: ['文件属性发生变化。'] });
      if (y !== ' ') rows.push(difference(name, versions.get(index), file, '轮前 · 未暂存') ?? { name, group: '轮前 · 未暂存', status: '修改', lines: ['文件属性发生变化。'] });
    }
  }
  return rows.filter(Boolean);
}

export async function beginReview(cwd, ignoredRoot, signal) {
  signal?.throwIfAborted();
  let root;
  try { root = (await git(cwd, ['rev-parse', '--show-toplevel'], { signal })).trimEnd(); }
  catch (error) {
    if (error.code !== 'ENOENT' && !/not a git repository|not a git work tree/i.test(String(error.stderr))) throw error;
  }
  const isGit = Boolean(root);
  root = await realpath(root || cwd);
  if (ignoredRoot && !outside(ignoredRoot, root)) {
    const projects = join(ignoredRoot, 'projects');
    ignoredRoot = outside(projects, root) ? projects : undefined;
  }
  const before = await snapshot(root, isGit, ignoredRoot, signal, true);
  const previous = isGit ? existingRows(before) : [];
  before.entries = before.versions = null;
  return { root, isGit, ignoredRoot, before, previous };
}

function uncaptured(snap, name) { return snap.truncated || snap.status.has(name) ? unknown : missing; }

export async function finishReview(start) {
  const { root, isGit, ignoredRoot, before, previous } = start;
  const after = await snapshot(root, isGit, ignoredRoot);
  const names = new Set([...before.files.keys(), ...after.files.keys()]);
  if (isGit && before.head !== after.head) {
    const args = before.head && after.head ? ['diff-tree', '--no-commit-id', '-r', '--no-renames', '--name-only', '-z', before.head, after.head] :
      ['ls-tree', '-r', '--name-only', '-z', before.head || after.head];
    for (const name of parts(await git(root, args))) if (!ignoredRoot || outside(ignoredRoot, resolve(root, name))) names.add(name);
  }
  const candidates = [...names].sort().slice(0, maxFiles);
  async function versions(snap) {
    // A file that was clean at snapshot time is represented by its pinned commit, even after a new commit.
    const refs = new Map();
    const values = new Map(snap.files);
    for (const name of candidates) {
      if (values.has(name)) continue;
      if (!isGit || snap.status.has(name)) values.set(name, uncaptured(snap, name));
      else refs.set(name, snap.head ? snap.head + ':' + name : null);
    }
    const blobs = await gitBlobs(root, refs.values(), snap.space);
    for (const [name, ref] of refs) values.set(name, blobs.get(ref));
    return values;
  }
  const [original, current] = await Promise.all([versions(before), versions(after)]);
  const changes = candidates.map(name => difference(name, original.get(name), current.get(name), '本轮'));
  return { root, entries: changes.filter(Boolean).concat(previous),
    incomplete: before.space.incomplete || after.space.incomplete || names.size > maxFiles };
}

export function workingReview(start) {
  return { root: start.root, entries: start.previous.map(v => ({ ...v, group: v.group.replace('轮前', '当前') })),
    incomplete: start.before.space.incomplete };
}

function reviewFile(home, session) {
  return join(home, 'naiwa', 'reviews', hash(session) + '.json');
}

export async function saveReview(home, session, review) {
  const path = reviewFile(home, session);
  await mkdir(dirname(path), { recursive: true });
  const tmp = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(tmp, JSON.stringify(review), { flag: 'wx', mode: 0o600 });
    await rename(tmp, path);
  } finally { await unlink(tmp).catch(e => { if (e.code !== 'ENOENT') throw e; }); }
}

export async function loadReview(home, session) {
  try { return JSON.parse(await readFile(reviewFile(home, session), 'utf8')); }
  catch (e) { if (e.code !== 'ENOENT') throw e; return null; }
}

export const counts = entry => entry.plus === undefined ? '' : '+' + entry.plus + ' −' + entry.minus;
