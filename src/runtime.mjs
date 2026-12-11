import { addAbortListener } from 'node:events';

const defaultOpenAI = 'openai/gpt-5.4-mini';
const aliases = { flash: 'deepseek-flash', pro: 'deepseek-v4-pro', openai: defaultOpenAI };
const knownFast = new Set(['deepseek-flash', 'deepseek-v4-pro', defaultOpenAI]);
let catalogPromise, catalog;

export function loadModels() {
  catalogPromise ??= Promise.all([
    import('@deepseek-ai/dsh-llm-deepseek'),
    import('@earendil-works/pi-ai/providers/openai'),
  ]).then(([{ resolveAdapterOptions }, { openaiProvider }]) => {
    catalog = [
      ...resolveAdapterOptions({}).models.map(({ id, name }) => ({ value: id, label: name || id, detail: id })),
      ...openaiProvider().getModels().filter(m => m.api === 'openai-responses').map(({ id, name }) =>
        ({ value: 'openai/' + id, label: name || id, detail: 'OpenAI · ' + id })),
    ];
    return catalog;
  });
  return catalogPromise;
}

function isKnownModel(selection) {
  return knownFast.has(selection) || Boolean(catalog?.some(m => m.value === selection));
}

export function modelRoute(selection) {
  if (selection.startsWith('openai/')) return { provider: 'openai', model: selection.slice(7) };
  return { provider: 'deepseek-official', model: selection };
}

export function selectionId({ provider, model }) {
  return provider === 'openai' ? 'openai/' + model : model;
}

export async function modelId(value) {
  const input = value.trim();
  const name = input.toLowerCase();
  if (Object.hasOwn(aliases, name)) return aliases[name];
  if (knownFast.has(name)) return name;
  const models = await loadModels();
  const match = models.find(m => m.value.toLowerCase() === name || m.label.toLowerCase() === name || m.value === 'openai/' + name);
  if (match) return match.value;
  if (name.startsWith('openai/') || /^(?:gpt-|o[1-9](?:-|$))/.test(name)) {
    throw new Error('当前 Harness 模型目录中没有此 OpenAI 模型。使用 /model 查看可选模型。');
  }
  return input;
}

// The SDK selects its route at initialization. Resuming the same native log
// on a new client changes the model without forking the conversation.
export class SessionRuntime {
  constructor(makeHarness, projectRoot = process.cwd(), onDirectoryChange, startHarness = client => client.start()) {
    this.makeHarness = makeHarness;
    this.startHarness = startHarness;
    this.clients = new Set();
    this.starts = new WeakMap();
    this.lifetime = new AbortController();
    this.projectRoot = this.cwd = projectRoot;
    this.onDirectoryChange = onDirectoryChange;
  }

  get closed() { return this.lifetime.signal.aborted; }

  createClient(model) {
    if (this.closed) throw new Error('工作台已关闭');
    const client = this.makeHarness(model);
    this.clients.add(client);
    return client;
  }

  connect(client = this.active) {
    if (this.closed) return Promise.reject(new Error('工作台已关闭'));
    let start = this.starts.get(client);
    if (!start) {
      start = Promise.resolve().then(() => {
        if (this.closed) throw new Error('工作台已关闭');
        return this.startHarness(client);
      });
      this.starts.set(client, start);
      start.catch(() => this.starts.delete(client));
    }
    return start;
  }

  async client(model) {
    const client = this.createClient(model);
    try { await this.connect(client); return client; }
    catch (error) { await this.release(client); throw error; }
  }

  async release(client) {
    if (!client || !this.clients.has(client)) return;
    try { await client.close(); }
    finally { this.clients.delete(client); }
  }

  async activate(model, id, events = [], reconnect = false) {
    if (this.closed) throw new Error('工作台已关闭');
    if (!reconnect && this.current && this.model === model && this.current.id === id) return;
    // The SDK can mint a fresh session handle without starting its subprocess or taking a writer lock.
    if (!id && (!this.active || (!this.durable && this.model === model && this.cwd === this.projectRoot))) {
      this.active ??= this.createClient(model);
      this.current = this.active.session();
      this.model = model;
      this.durable = false;
      this.previousDirectory = undefined;
      return;
    }
    const same = Boolean(id && this.current?.id === id);
    if (!reconnect && !this.durable && same && this.active && !this.starts.has(this.active) && isKnownModel(model)) {
      const previous = this.active;
      this.active = this.createClient(model);
      this.current = this.active.session(id);
      this.model = model;
      await this.release(previous);
      return;
    }
    const canReuse = !reconnect && this.active && this.model &&
      modelRoute(model).provider === modelRoute(this.model).provider &&
      typeof this.active.client?.request === 'function';
    if (canReuse) {
      if (!id && this.current && this.cwd !== this.projectRoot) await this.readDirectory();
      await this.connect(this.active);
      const client = this.active.client;
      const previousModel = this.model;
      const previousId = this.current?.id;
      const previousDurable = this.durable;
      if (same) {
        await client.request('naiwa/select-model', {
          ...modelRoute(model),
          ...(previousDurable ? { sessionId: id } : {}),
        });
        this.model = model;
        return;
      }
      if (model !== previousModel) await client.request('naiwa/select-model', modelRoute(model));
      try {
        const session = id ? await this.active.resumeSession(id) : this.active.session();
        let directory = this.cwd;
        if (id) directory = await session.getWorkingDirectory();
        else if (directory !== this.projectRoot) directory = await session.setWorkingDirectory(directory);
        if (previousDurable && previousId) {
          await client.request('naiwa/release-session', { sessionId: previousId }).catch(() => {});
        }
        this.current = session;
        this.model = model;
        this.durable = Boolean(id) || directory !== this.projectRoot;
        this.previousDirectory = events.findLast(e => e.type === 'working-directory/change' && e.data.cwd !== directory)?.data.cwd
          ?? (directory !== this.projectRoot ? this.projectRoot : undefined);
        this.cwd = directory;
        this.onDirectoryChange?.(directory);
        return;
      } catch (error) {
        if (model !== previousModel && !this.closed) {
          await client.request('naiwa/select-model', modelRoute(previousModel)).catch(() => {});
        }
        throw error;
      }
    }
    if (!id && this.current && this.cwd !== this.projectRoot) await this.readDirectory();
    const next = await this.client(model);
    const previous = this.active;
    const previousModel = this.model;
    const durable = this.durable;
    try {
      if (same) {
        await this.release(previous);
        this.active = null;
      }
      const restore = Boolean(id && (!same || durable));
      const session = restore ? await next.resumeSession(id) : next.session(id);
      let directory = this.cwd;
      if (restore) directory = await session.getWorkingDirectory();
      else if (directory !== this.projectRoot) directory = await session.setWorkingDirectory(directory);
      if (previous && !same) await this.release(previous);
      this.active = next;
      this.current = session;
      this.model = model;
      this.durable = restore || directory !== this.projectRoot;
      if (!same) {
        this.previousDirectory = events.findLast(e => e.type === 'working-directory/change' && e.data.cwd !== directory)?.data.cwd
          ?? (directory !== this.projectRoot ? this.projectRoot : undefined);
      }
      this.cwd = directory;
      this.onDirectoryChange?.(directory);
    } catch (error) {
      await this.release(next);
      if (same && !this.active && !this.closed) {
        this.active = await this.client(previousModel);
        this.current = durable ? await this.active.resumeSession(id) : this.active.session(id);
      }
      throw error;
    }
  }

  async materialize() {
    if (!this.durable) await this.readDirectory();
  }

  recordDirectory(directory) {
    if (this.cwd !== directory) {
      this.previousDirectory = this.cwd;
      this.cwd = directory;
      this.onDirectoryChange?.(directory);
    }
    return directory;
  }

  async readDirectory(signal) {
    signal?.throwIfAborted();
    const start = this.connect();
    if (signal) {
      // A cancelled draft can leave a shared handshake running for the next task.
      const abort = Promise.withResolvers();
      const listener = addAbortListener(signal, () => abort.reject(signal.reason));
      try { await Promise.race([start, abort.promise]); } finally { listener[Symbol.dispose](); }
      signal.throwIfAborted();
    } else await start;
    const directory = await this.current.getWorkingDirectory();
    this.durable = true;
    return this.recordDirectory(directory);
  }

  async changeDirectory(path) {
    await this.connect();
    try {
      const directory = await this.current.setWorkingDirectory(path);
      this.durable = true;
      return this.recordDirectory(directory);
    } catch (error) {
      // The SDK may create a session before rejecting its first target path.
      if (!this.durable) await this.readDirectory().catch(() => {});
      throw error;
    }
  }

  async close() {
    this.lifetime.abort();
    await Promise.all([...this.clients].map(c => this.release(c)));
  }
}
