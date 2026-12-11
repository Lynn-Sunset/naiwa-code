import { randomUUID } from 'node:crypto';
import { basename, join } from 'node:path';
import { modelRoute } from '../runtime.mjs';
import { PetHistory } from './history.mjs';
import { openPetPage, servePet } from './server.mjs';

const poses = ['auto', 'cycle', 'hop', 'laugh'];
const imageTypes = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
export class PetError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

function attachment(input) {
  if (!input) return null;
  if (!imageTypes.includes(input.mediaType) || typeof input.data !== 'string' || !input.data.length ||
      input.data.length > Math.ceil(4 * 1024 * 1024 / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(input.data) ||
      Buffer.byteLength(input.data, 'base64') > 4 * 1024 * 1024) {
    throw new PetError('请选择 4 MB 以内的 PNG、JPEG、WebP 或 GIF 图片。');
  }
  return { name: String(input.name || '截图').slice(0, 180), mediaType: input.mediaType, data: input.data };
}

export class PetCompanion {
  constructor(runtime, ui, launch = openPetPage) {
    this.runtime = runtime;
    this.ui = ui;
    this.launch = launch;
    this.history = new PetHistory(join(runtime.home, 'naiwa', 'pet.sqlite'));
    this.active = new Map();
    this.revision = 0;
  }

  async open(showLink = false) {
    this.server ??= servePet(this).catch(error => { this.server = null; throw error; });
    const opening = this.server;
    const { url } = await opening;
    if (this.runtime.closed || this.ui.closed || this.server !== opening) return;
    if (showLink) return url;
    try {
      this.launching ??= this.launch(url).finally(() => { this.launching = null; });
      await this.launching;
    }
    catch { throw new Error('浏览器启动失败。输入 /pet link 可查看本机桌宠地址。'); }
  }

  async close() {
    for (const request of this.active.values()) request.abort();
    const server = this.server;
    this.server = null;
    if (server) await (await server).close();
    this.history.close();
  }

  session(id, model) {
    if (!id || this.ui.closed || id !== this.runtime.current?.id || id !== this.ui.sessionId ||
        this.ui.phase === 'switching' || (model && model !== this.runtime.model)) {
      throw new PetError('工作台已切换会话或模型，请刷新后重试。', 409);
    }
  }

  state() {
    const ui = this.ui, runtime = this.runtime;
    const state = { session: ui.sessionId, model: runtime.model, project: basename(runtime.projectRoot) || runtime.projectRoot,
      cwd: ui.cwd, phase: ui.request ? (ui.request.kind === 'approval' ? 'approval' : 'question') : ui.phase,
      turns: ui.turns, completions: ui.petCompletions, queued: ui.queueSize, prefs: ui.petPrefs, revision: this.revision,
      reduced: ui.reduceMotion, sound: process.env.NAIWA_SOUND !== '0' };
    const tools = [];
    let task;
    for (let i = ui.items.length - 1; i >= 0 && (!task || tools.length < 12); i--) {
      const row = ui.items[i];
      if (row.kind === 'user' && !task) task = row.text.slice(0, 1500);
      if (row.kind === 'tool' && tools.length < 12) {
        tools.push({ index: i, name: row.name, target: row.target?.slice(0, 1200), pending: row.pending,
          failed: Boolean(row.failed), tail: row.output?.slice(-900) || '' });
      }
    }
    return { ...state, task: task || '', tools: tools.reverse() };
  }

  log(session, index) {
    this.session(session);
    const item = this.ui.items[index];
    if (!Number.isSafeInteger(index) || item?.kind !== 'tool') throw new PetError('找不到这条工具记录。', 404);
    return { target: item.target, output: item.output ?? '正在等待工具返回。' };
  }

  preferences(input) {
    const prefs = { ...this.ui.petPrefs };
    if (poses.includes(input.pose)) prefs.pose = input.pose;
    if (typeof input.muted === 'boolean') prefs.muted = input.muted;
    if (Number.isFinite(input.x)) prefs.x = Math.min(1, Math.max(0, input.x));
    this.ui.petPrefs = prefs;
    this.ui.savePreferences({ pet: prefs });
    return prefs;
  }

  validate(input) {
    this.session(input.session, input.model);
    if (!/^[\w-]{8,80}$/.test(input.id ?? '') || typeof input.text !== 'string' || input.text.length > 6000) {
      throw new PetError('消息无效或超过 6000 字。');
    }
  }

  relay(input) {
    this.validate(input);
    const text = input.text.trim();
    if (!text) throw new PetError('请先写下转达内容。');
    const saved = this.history.find(input.session, input.id);
    if (saved) return saved;
    const waiting = !this.ui.takeTask;
    const answer = waiting ? '已排入当前主会话，轮到这条消息时执行。' : '已交给当前主会话。';
    const record = this.history.save(input.session, input.id, 'relay', text, answer, this.runtime.model);
    this.ui.receivePet(text, input.session);
    this.revision++;
    return record;
  }

  async chat(input, signal, emit) {
    this.validate(input);
    const { session, id } = input;
    const selected = this.runtime.model;
    const route = modelRoute(selected);
    const provided = attachment(input.image);
    if (input.imageId != null && (!Number.isSafeInteger(input.imageId) || input.imageId < 1 || provided)) throw new PetError('引用的图片无效。');
    const text = input.text.trim() || (provided || input.imageId ? '请看看这张图片。' : '');
    if (!text) throw new PetError('请输入问题或添加图片。');
    const saved = this.history.find(session, id);
    if (saved) return saved;
    if (this.active.has(session)) throw new PetError('奶蛙正在回答上一条消息。', 409);
    const keyName = route.provider === 'openai' ? 'OPENAI_API_KEY' : 'DEEPSEEK_API_KEY';
    if (!process.env[keyName]?.trim()) throw new PetError('请先在工作台配置当前模型的密钥（' + keyName + '）。');
    const controller = new AbortController();
    this.active.set(session, controller);
    const stop = AbortSignal.any([controller.signal, signal, this.runtime.lifetime.signal]);
    try {
      await this.runtime.materialize();
      this.session(session, selected);
      stop.throwIfAborted();
      const client = this.runtime.active.client;
      const previous = !provided && this.history.image(session, input.imageId);
      if (!previous && input.imageId) throw new PetError('该会话中找不到这张图片。');
      const image = provided || (previous && (input.imageId || modelRoute(previous.model).provider === route.provider) && previous);
      const snapshot = this.state();
      const progress = { task: snapshot.task, phase: snapshot.phase, tools: snapshot.tools, directory: snapshot.cwd };
      const history = [];
      let remaining = 20000;
      for (const row of this.history.list(session).reverse()) {
        if (row.kind !== 'chat') continue;
        remaining -= row.question.length + row.answer.length;
        if (remaining < 0 || history.length === 16) break;
        history.unshift({ question: row.question, answer: row.answer, ...modelRoute(row.model) });
      }
      const call = randomUUID();
      const subscription = client.subscribe(n => n.method === 'naiwa/pet-text' && n.params.id === call);
      const cancel = () => { client.request('naiwa/pet-cancel', { id: call }, 3000).catch(() => {}); };
      const stream = (async () => {
        try { for await (const n of subscription) if (!stop.aborted) emit(n.params.text); }
        catch { /* Closing the subscription ends the stream. The RPC carries the final status. */ }
      })();
      stop.addEventListener('abort', cancel, { once: true });
      try {
        const answer = await client.request('naiwa/pet-chat', { sessionId: session, id: call, question: text, progress,
          history, image: image ? { name: image.name, data: image.data, mediaType: image.mediaType } : null,
          explicitImage: Boolean(provided || input.imageId) }, 180000);
        stop.throwIfAborted();
        this.session(session, selected);
        const record = this.history.save(session, id, 'chat', text, answer, selected, provided);
        this.revision++;
        return record;
      } catch (error) { cancel(); throw error; }
      finally { stop.removeEventListener('abort', cancel); subscription.close(); await stream; }
    } finally { this.active.delete(session); }
  }
}
