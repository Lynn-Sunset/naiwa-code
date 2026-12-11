import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';

const files = new Map([
  ['/', ['./page.html', 'text/html; charset=utf-8']], ['/pet.js', ['./page.js', 'text/javascript; charset=utf-8']],
  ['/pet.css', ['./page.css', 'text/css; charset=utf-8']], ['/laugh.wav', ['../../assets/clip_laugh_short.wav', 'audio/wav']],
]);
for (const pose of ['cycle', 'hop', 'laugh', 'cycle-still', 'hop-still', 'laugh-still', 'celebrate']) {
  files.set('/art/' + pose + '.webp', ['../../assets/pet/' + pose + '.webp', 'image/webp']);
}
const assetCache = new Map();
function readAsset(pathname, file) {
  let pending = assetCache.get(pathname);
  if (!pending) {
    pending = readFile(new URL(file[0], import.meta.url)).catch(error => {
      assetCache.delete(pathname);
      throw error;
    });
    assetCache.set(pathname, pending);
  }
  return pending;
}
const policy = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; "
  + "media-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";

function fail(message, status) { return Object.assign(new Error(message), { status }); }

async function jsonBody(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw fail('请发送 JSON。', 415);
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 6 * 1024 * 1024) throw fail('附件过大，最多支持 4 MB 图片。', 413);
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw Error();
    return body;
  } catch { throw fail('无法读取请求。', 400); }
}

export function openPetPage(url) {
  const [command, args] = process.platform === 'win32' ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  return new Promise((ok, reject) => {
    const child = spawn(command, args, { stdio: 'ignore', windowsHide: true });
    // xdg-open may remain attached to the browser for the lifetime of its window.
    const opened = setTimeout(() => { child.unref(); ok(); }, 1100);
    child.once('error', reject);
    child.once('close', code => { clearTimeout(opened); if (code === 0) ok(); else reject(new Error('浏览器未启动。')); });
  });
}

export async function servePet(pet) {
  const token = randomBytes(32).toString('hex');
  let host;
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', policy);
    const abort = new AbortController();
    res.once('close', () => { if (!res.writableEnded) abort.abort(); });
    const json = (data, status = 200) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(data));
    };
    try {
      if (req.headers.host !== host) throw fail('地址无效。', 403);
      const origin = 'http://' + host;
      const { pathname, searchParams } = new URL(req.url, origin);
      const file = files.get(pathname);
      if (req.method === 'GET' && file) {
        const data = await readAsset(pathname, file);
        res.writeHead(200, { 'content-type': file[1], 'cache-control': pathname.startsWith('/art/') ? 'private, max-age=3600' : 'no-store' });
        res.end(data); return;
      }
      if (!pathname.startsWith('/api/')) throw fail('找不到页面。', 404);
      if (req.headers.authorization !== 'Bearer ' + token || (req.headers.origin && req.headers.origin !== origin)) {
        throw fail('请从正在运行的工作台重新打开 /pet。', 403);
      }
      if (req.method === 'GET') {
        if (pathname === '/api/state') { json(pet.state()); return; }
        const id = searchParams.get('session');
        pet.session(id);
        if (pathname === '/api/history') {
          const before = Number(searchParams.get('before') ?? Number.MAX_SAFE_INTEGER);
          if (!Number.isSafeInteger(before) || before < 1) throw fail('无效的历史页。', 400);
          json(pet.history.list(id, before)); return;
        }
        if (pathname === '/api/log') { json(pet.log(id, Number(searchParams.get('index')))); return; }
        if (pathname === '/api/image') {
          const index = Number(searchParams.get('id'));
          const image = Number.isSafeInteger(index) && index > 0 && pet.history.image(id, index);
          if (!image) throw fail('找不到这张图片。', 404);
          res.writeHead(200, { 'content-type': image.mediaType }); res.end(Buffer.from(image.data, 'base64')); return;
        }
      }
      if (req.method === 'POST') {
        const body = await jsonBody(req);
        if (pathname === '/api/preferences') { json(pet.preferences(body)); return; }
        if (pathname === '/api/relay') { json(pet.relay(body)); return; }
        if (pathname === '/api/chat') {
          res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8' });
          res.flushHeaders();
          const line = data => { if (!res.destroyed) res.write(JSON.stringify(data) + '\n'); };
          try { const row = await pet.chat(body, abort.signal, text => line({ delta: text })); line({ done: row }); }
          catch (error) { line({ error: error.message }); }
          res.end(); return;
        }
      }
      throw fail('找不到此操作。', 404);
    } catch (error) {
      if (!res.headersSent && !res.destroyed) json({ error: error.status ? error.message : '桌宠暂时无法完成此操作。' }, error.status || 500);
      else if (!res.writableEnded) res.end();
    }
  });
  await new Promise((ok, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { host = '127.0.0.1:' + server.address().port; server.off('error', reject); ok(); });
  });
  return { url: 'http://' + host + '/#' + token, close: () => new Promise(ok => {
    server.close(ok); server.closeAllConnections();
  }) };
}
