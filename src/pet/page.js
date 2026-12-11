'use strict';

const nodes = Object.fromEntries([...document.querySelectorAll('[id]')].map(node => [node.id, node]));
const { desk, draft, talk, live, notice, sprite, frog, habitat } = nodes;
const home = location.origin;
const supplied = location.hash.slice(1);
if (/^[0-9a-f]{64}$/.test(supplied)) {
  sessionStorage.setItem('naiwa-pet', supplied);
  history.replaceState(null, '', '/');
}
const token = sessionStorage.getItem('naiwa-pet');
const phases = { starting: '正在启动', idle: '待命', switching: '切换会话', preparing: '准备任务', thinking: '思考中',
  tool: '执行工具', reviewing: '整理改动', done: '本轮完成', stopped: '已停止', stopping: '正在停止', error: '遇到问题',
  approval: '等待终端授权', question: '等待终端输入' };
const storedDrafts = new Map(), rows = new Map(), blobUrls = new Set();
let state, scope, online = false, tab = 'chat', attachment, relayMode = false, pending, progressKey;
let retry;
let revision = -1, chatPage = 0, poseKey, reaction, drag, dragged = false, pinWindow, failures = 0;

function message(text = '') { notice.hidden = !text; notice.textContent = text; }
function el(tag, text, className) {
  const node = desk.ownerDocument.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}
async function api(path, body, signal) {
  const headers = { Authorization: 'Bearer ' + token };
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch(home + '/api/' + path, { method: body ? 'POST' : 'GET', headers, signal,
    body: body ? JSON.stringify(body) : undefined, cache: 'no-store', credentials: 'omit' });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || '工作台连接失败。');
  return res;
}
function query(path, values = {}) {
  return path + '?' + new URLSearchParams({ session: state.session, ...values });
}
function listen(node, event, fn) {
  node.addEventListener(event, e => { Promise.resolve().then(() => fn(e)).catch(error => message(error.message)); });
}
function chooseTab(next) {
  tab = next;
  nodes.chatPanel.hidden = next !== 'chat';
  nodes.progressPanel.hidden = next !== 'progress';
  nodes.chatTab.setAttribute('aria-pressed', String(next === 'chat'));
  nodes.progressTab.setAttribute('aria-pressed', String(next === 'progress'));
}
function updateForm() {
  nodes.attachment.hidden = !attachment;
  nodes.fileLabel.textContent = attachment ? (attachment.id ? '引用图片 · ' : '附件 · ') + attachment.name : '';
  nodes.editorLabel.textContent = relayMode ? '准备转达给主会话的文字' : '给奶蛙的消息';
  const disabled = !online || !state?.session;
  nodes.send.disabled = disabled;
  nodes.send.textContent = pending ? '停止回复' : relayMode ? '确认转达' : '发送';
  nodes.relay.textContent = relayMode ? '返回聊天' : '转达主会话';
  nodes.attach.disabled = disabled || !!pending || relayMode;
  nodes.relay.disabled = disabled || !!pending;
  nodes.detach.disabled = disabled || !!pending;
  nodes.explain.disabled = disabled || !!pending;
  draft.disabled = disabled || !!pending;
}
function scrollEnd() { talk.scrollTop = talk.scrollHeight; }
function setCompact(compact) {
  desk.classList.toggle('compact', compact);
  nodes.fold.textContent = compact ? '展开' : '只看奶蛙';
  nodes.fold.setAttribute('aria-expanded', String(!compact));
  sessionStorage.setItem('naiwa-pet-compact', compact ? '1' : '0');
  if (pinWindow) {
    try { pinWindow.resizeTo(compact ? 264 : 420, compact ? 252 : 570); }
    catch { /* The browser can choose its own minimum window size. */ }
  }
}
nodes.fold.onclick = () => setCompact(!desk.classList.contains('compact'));
setCompact(sessionStorage.getItem('naiwa-pet-compact') === '1');

function cleanPreviewUrls() { for (const url of blobUrls) URL.revokeObjectURL(url); blobUrls.clear(); }
function loadSuggestion(text) {
  if (pending) return;
  relayMode = true; draft.value = text; chooseTab('chat'); updateForm(); draft.focus();
}
function displayRows(atEnd = true) {
  const scroll = talk.scrollTop;
  const ordered = [...rows.values()].sort((a, b) => a.id - b.id);
  cleanPreviewUrls();
  nodes.messages.replaceChildren();
  for (const row of ordered) {
    const user = el('article', undefined, 'message user');
    user.append(el('strong', row.kind === 'relay' ? '你 → 主会话' : '你'), el('p', row.question));
    if (row.filename) {
      const preview = el('button', row.filename), reuse = el('button', '引用这张图');
      listen(preview, 'click', async () => {
        const target = scope;
        const img = await (await api(query('image', { id: row.id }))).blob();
        if (scope !== target || !preview.isConnected) return;
        const url = URL.createObjectURL(img); blobUrls.add(url);
        const picture = el('img'); picture.src = url; picture.alt = row.filename; preview.replaceWith(picture);
      });
      reuse.onclick = () => {
        if (!pending) { attachment = { id: row.id, name: row.filename }; relayMode = false; updateForm(); draft.focus(); }
      };
      user.append(preview, reuse);
    }
    const reply = el('article', undefined, 'message');
    reply.append(el('strong', row.kind === 'relay' ? '转达回执' : '奶蛙'), el('p', row.answer));
    if (row.kind === 'chat') {
      const forward = el('button', '转达这条建议');
      forward.onclick = () => loadSuggestion(row.answer);
      reply.append(forward);
    }
    nodes.messages.append(user, reply);
  }
  nodes.empty.hidden = !!ordered.length || !!pending;
  if (atEnd) scrollEnd(); else talk.scrollTop = scroll;
}
async function loadRows(before, atEnd = true) {
  const target = scope;
  const page = ++chatPage;
  const batch = await (await api(query('history', before ? { before } : {}))).json();
  if (scope !== target || page !== chatPage) return;
  for (const row of batch) rows.set(row.id, row);
  if (before || rows.size <= 40) nodes.older.hidden = batch.length < 40;
  displayRows(atEnd);
}

function paintProgress() {
  nodes.task.textContent = state.task || '主会话还没有任务。';
  const key = JSON.stringify(state.tools);
  if (key === progressKey) return;
  progressKey = key;
  const opened = new Set([...nodes.tools.querySelectorAll('details[open]')].map(node => node.dataset.index));
  nodes.tools.replaceChildren();
  if (!state.tools.length) nodes.tools.append(el('p', '这里会显示工具调用及其结果。'));
  for (const item of [...state.tools].reverse()) {
    const box = el('details'), info = el('pre', item.tail || '等待结果…');
    box.dataset.index = String(item.index);
    const tag = item.pending ? '进行中' : item.failed ? '失败' : '完成';
    box.append(el('summary', tag + ' · ' + item.name + (item.target ? ' · ' + item.target.slice(0, 90) : '')), info);
    listen(box, 'toggle', async () => {
      if (!box.open) return;
      const target = scope;
      const data = await (await api(query('log', { index: item.index }))).json();
      if (target === scope && box.isConnected) info.textContent = [data.target, data.output].filter(Boolean).join('\n\n');
    });
    nodes.tools.append(box);
    if (opened.has(box.dataset.index)) box.open = true;
  }
}
function reduced() { return state?.reduced || matchMedia('(prefers-reduced-motion: reduce)').matches; }
function paintPet(tickled = false) {
  if (!state) return;
  const automatic = { tool: 'cycle', thinking: 'cycle', approval: 'hop', question: 'hop', error: 'hop' };
  const selected = ['auto', 'cycle', 'hop', 'laugh'].includes(state.prefs.pose) ? state.prefs.pose : 'auto';
  const pose = tickled ? 'laugh' : selected === 'auto' ? (automatic[state.phase] || 'hop') : selected;
  const asset = pose + (reduced() ? '-still' : '');
  if (asset !== poseKey) { sprite.src = home + '/art/' + asset + '.webp'; poseKey = asset; }
  frog.dataset.motion = pose;
  desk.classList.toggle('reduced', reduced());
  if (!drag) frog.style.setProperty('--pet-x', state.prefs.x);
  nodes.pose.value = selected;
  nodes.mute.textContent = state.prefs.muted || !state.sound ? '声音关' : '声音开';
  nodes.mute.setAttribute('aria-pressed', String(!state.prefs.muted && state.sound));
}
function celebrate() {
  if (reduced()) return;
  clearTimeout(reaction); frog.classList.remove('celebrating'); void frog.offsetWidth;
  frog.classList.add('celebrating');
  reaction = setTimeout(() => { reaction = null; frog.classList.remove('celebrating'); paintPet(); }, 930);
}
async function prefs(change) {
  if (!state) return;
  state.prefs = await (await api('preferences', change)).json();
  paintPet();
}
let laughAudio = null;
function touchFrog() {
  if (desk.classList.contains('compact')) setCompact(false);
  chooseTab('chat');
  if (state?.sound && !state.prefs.muted) {
    laughAudio ??= Object.assign(new Audio(home + '/laugh.wav'), { volume: 0.75 });
    laughAudio.pause();
    laughAudio.currentTime = 0;
    laughAudio.play().catch(() => {});
  }
  clearTimeout(reaction); frog.classList.remove('celebrating'); paintPet(true);
  reaction = setTimeout(() => { reaction = null; paintPet(); }, 1600);
  draft.focus();
}
frog.onpointerdown = e => {
  if (e.button !== 0) return;
  const rect = frog.getBoundingClientRect();
  drag = { id: e.pointerId, start: e.clientX, offset: e.clientX - rect.left };
  dragged = false; frog.setPointerCapture(e.pointerId);
};
frog.onpointermove = e => {
  if (drag?.id !== e.pointerId) return;
  if (!dragged && Math.abs(e.clientX - drag.start) < 4) return;
  dragged = true; frog.classList.add('dragging');
  const rect = habitat.getBoundingClientRect();
  drag.x = Math.max(0, Math.min(1, (e.clientX - rect.left - drag.offset) / Math.max(1, rect.width - frog.offsetWidth)));
  frog.style.setProperty('--pet-x', drag.x);
};
frog.onpointerup = e => {
  if (drag?.id !== e.pointerId) return;
  const x = drag.x; drag = null; frog.classList.remove('dragging');
  if (dragged) prefs({ x }).catch(error => message(error.message));
};
frog.onpointercancel = () => { drag = null; dragged = false; frog.classList.remove('dragging'); paintPet(); };
frog.onclick = () => { if (!dragged) touchFrog(); dragged = false; };
nodes.chatTab.onclick = () => chooseTab('chat');
nodes.progressTab.onclick = () => chooseTab('progress');
listen(nodes.pose, 'change', () => prefs({ pose: nodes.pose.value }));
listen(nodes.mute, 'click', () => prefs({ muted: !state.prefs.muted }));
listen(nodes.older, 'click', () => loadRows(Math.min(...rows.keys()), false));

async function addFile(file) {
  if (pending || !file) return;
  if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type) || file.size > 4*1024*1024) {
    throw new Error('请选择 4 MB 以内的 PNG、JPEG、WebP 或 GIF 图片。');
  }
  const target = scope;
  const data = await new Promise((ok, fail) => {
    const reader = new FileReader();
    reader.onload = () => ok(String(reader.result).split(',')[1]);
    reader.onerror = () => fail(new Error('无法读取图片。'));
    reader.readAsDataURL(file);
  });
  if (target === scope) { attachment = { name: file.name || '截图', mediaType: file.type, data }; relayMode = false; updateForm(); }
}
nodes.attach.onclick = () => nodes.file.click();
listen(nodes.file, 'change', async () => { const file = nodes.file.files[0]; nodes.file.value = ''; await addFile(file); });
desk.addEventListener('paste', e => {
  const file = [...(e.clipboardData?.items || [])].find(item => item.type.startsWith('image/'))?.getAsFile();
  if (file) { e.preventDefault(); addFile(file).catch(error => message(error.message)); }
});
nodes.detach.onclick = () => { attachment = null; updateForm(); };
nodes.relay.onclick = () => { relayMode = !relayMode; updateForm(); draft.focus(); };
nodes.explain.onclick = () => {
  if (pending) return;
  chooseTab('chat'); relayMode = false;
  draft.value = '根据当前任务和实际工具记录，说明已经完成什么、正在做什么，以及是否有失败。';
  nodes.form.requestSubmit();
};

async function submit() {
  if (pending) { pending.abort(); return; }
  const text = draft.value.trim();
  if (!text && !attachment) return;
  const direct = /^(?:奶蛙[，, ]*)?(?:请)?(?:告诉|转达给|发给)主会话[：:,，]\s*([\s\S]+)$/u.exec(text);
  if (!relayMode && direct) { loadSuggestion(direct[1]); return; }
  if (!relayMode && /^(?:奶蛙[，, ]*)?(?:请)?把(?:刚才|上面|上一条)的?(?:建议|回复|回答)(?:转达给?|发给)主会话[。！!]?$/u.test(text)) {
    const suggestion = [...rows.values()].filter(row => row.kind === 'chat').sort((a, b) => b.id - a.id)[0];
    if (suggestion) loadSuggestion(suggestion.answer);
    else message('还没有可以转达的回复。可以先给奶蛙发一条消息。');
    return;
  }
  if (relayMode && !text) { message('请写下要转达的文字。'); return; }
  const target = scope, controller = new AbortController(), forwarding = relayMode;
  pending = controller; updateForm(); message();
  live.hidden = false; live.textContent = forwarding ? '正在转达…' : '奶蛙在想…'; scrollEnd();
  if (!retry || retry.scope !== target || retry.text !== text || retry.attachment !== attachment || retry.forwarding !== forwarding) {
    retry = { scope: target, text, attachment, forwarding, id: crypto.randomUUID() };
  }
  const body = { session: state.session, model: state.model, id: retry.id, text };
  try {
    let row;
    if (forwarding) row = await (await api('relay', body, controller.signal)).json();
    else {
      if (attachment?.id) body.imageId = attachment.id;
      else if (attachment) body.image = attachment;
      const response = await api('chat', body, controller.signal);
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '', spoken = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += value;
        let split;
        while ((split = buffer.indexOf('\n')) >= 0) {
          const event = JSON.parse(buffer.slice(0, split)); buffer = buffer.slice(split+1);
          if (event.error) throw new Error(event.error);
          if (event.done) row = event.done;
          if (event.delta && target === scope) { spoken += event.delta; live.textContent = spoken; scrollEnd(); }
        }
      }
    }
    if (!row) throw new Error('连接已中断，可重新打开桌宠查看记录。');
    if (target !== scope) return;
    rows.set(row.id, row); draft.value = ''; attachment = null; relayMode = false; retry = null; displayRows();
    if (!forwarding) celebrate();
  } catch (error) {
    if (target === scope) message(controller.signal.aborted ? '已停止桌宠回复。' : error.message);
  } finally {
    if (pending === controller) { pending = null; live.hidden = true; updateForm(); nodes.empty.hidden = !!rows.size; }
  }
}
nodes.form.onsubmit = e => { e.preventDefault(); submit().catch(error => message(error.message)); };
draft.onkeydown = e => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); nodes.form.requestSubmit(); }
};

let canPin = Boolean(window.documentPictureInPicture);
nodes.pin.textContent = canPin ? '桌面置顶' : '独立小窗';
nodes.pin.onclick = async () => {
  try {
    if (pinWindow) { pinWindow.close(); return; }
    if (!canPin) {
      const popup = window.open(home + '/#' + token, 'naiwa-pet-' + location.port, 'popup,width=430,height=610');
      if (!popup) message('浏览器拦截了小窗。可以继续在当前页面使用桌宠。');
      return;
    }
    const compact = desk.classList.contains('compact');
    const win = await window.documentPictureInPicture.requestWindow({
      width: compact ? 264 : 420, height: compact ? 252 : 570,
    });
    const style = win.document.createElement('link'); style.rel = 'stylesheet'; style.href = home + '/pet.css';
    win.document.head.append(style); win.document.title = '奶蛙桌宠';
    win.document.body.append(desk); pinWindow = win;
    nodes.away.hidden = false; nodes.pin.textContent = '返回原窗口';
    win.addEventListener('pagehide', () => {
      document.body.prepend(desk); nodes.away.hidden = true; pinWindow = null; nodes.pin.textContent = '桌面置顶';
    }, { once: true });
  } catch {
    canPin = false;
    nodes.pin.textContent = '独立小窗';
    message('浏览器未开启置顶。点「独立小窗」可单独打开奶蛙。');
  }
};

async function refresh() {
  try {
    if (!token) throw new Error('请在 Naiwa Code 工作台里输入 /pet。');
    const next = await (await api('state')).json();
    const previous = state, target = next.session + '/' + next.model;
    online = true; failures = 0; state = next;
    if (target !== scope) {
      if (scope) storedDrafts.set(previous.session, { text: draft.value, attachment, relayMode });
      scope = target; pending?.abort(); pending = null; retry = null; live.hidden = true;
      const saved = storedDrafts.get(next.session);
      draft.value = saved?.text || ''; attachment = saved?.attachment; relayMode = Boolean(saved?.relayMode);
      rows.clear(); displayRows(); nodes.older.hidden = true; progressKey = null; revision = -1; ++chatPage; message();
    } else if (next.completions > previous.completions) celebrate();
    nodes.phase.textContent = phases[next.phase] || next.phase;
    nodes.project.textContent = next.project; nodes.project.title = next.cwd; nodes.model.textContent = next.model;
    if (!reaction) paintPet();
    paintProgress(); updateForm();
    if (state.session && revision !== next.revision && !pending) {
      await loadRows(undefined, revision < 0 || talk.scrollHeight - talk.scrollTop - talk.clientHeight < 35);
      revision = next.revision;
    }
  } catch (error) {
    if (++failures >= 2 || !state) {
      online = false; nodes.phase.textContent = '工作台未连接'; updateForm();
      message('请在正在运行的 Naiwa Code 工作台输入 /pet 重新连接。');
      if (pinWindow && failures >= 3) pinWindow.close();
    }
  } finally {
    if (token) setTimeout(refresh, document.hidden && !pinWindow ? 4000 : 1100);
  }
}
updateForm(); refresh();
