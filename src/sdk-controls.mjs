import { HarnessSdkJsonRpcServer } from '@deepseek-ai/dsh-sdk-jsonrpc-server';
import { JsonRpcLineTransport } from '@deepseek-ai/dsh-sdk-protocol';

export { Config } from '@deepseek-ai/dsh-sdk-jsonrpc-server';
export const name = 'naiwa-sdk-controls';
export const inject = ['agents', 'workingDirectory'];

// Extend the SDK's stdio service in its own process. A stop is tied to one
// admitted native turn so a delayed keypress cannot cancel the next prompt.
export function apply(ctx, config) {
  const wire = new JsonRpcLineTransport(process.stdin, process.stdout);
  const sdk = new HarnessSdkJsonRpcServer(ctx, wire, config);
  const turns = new Map();
  const petRequests = new Map();
  ctx.on('session/event', (session, event) => {
    if (event.type === 'turn/start') turns.set(session.id, event.data.turn);
    if (event.type === 'turn/end') turns.delete(session.id);
  });
  ctx.provide('sdkSessionActivation', { ready: true });
  let exiting = false;
  wire.onRequest(async (method, params) => {
    if (method === 'naiwa/pet-chat') {
      const controller = new AbortController();
      petRequests.set(params.id, controller);
      try {
        const { answerPet } = await import('./pet/answer.mjs');
        controller.signal.throwIfAborted();
        return await answerPet(ctx, params, controller.signal,
          text => wire.notify('naiwa/pet-text', { id: params.id, text }));
      } finally { petRequests.delete(params.id); }
    }
    if (method === 'naiwa/pet-cancel') { petRequests.get(params.id)?.abort(); return true; }
    if (method === 'naiwa/stop-turn') {
      const agent = ctx.agents.list().find(item => item.session.id === params.sessionId);
      if (!agent || !Number.isInteger(params.turn) || turns.get(params.sessionId) !== params.turn) return false;
      agent.cancel({ kind: 'user' }, { keepInbox: true });
      return true;
    }
    if (method === 'naiwa/select-model') {
      const { provider, model, sessionId } = params;
      if (typeof provider !== 'string' || !provider || typeof model !== 'string' || !model) {
        throw new TypeError('naiwa/select-model requires non-empty provider and model');
      }
      const llm = ctx.get('llm');
      if (!llm) throw new Error('LLM runtime is not available');
      await llm.resolveCallConfig({ provider, model });
      sdk.provider = provider;
      sdk.model = model;
      if (sessionId) {
        const agent = ctx.agents.list().find(item => item.session.id === sessionId);
        if (agent) agent.model.select({ provider, model });
      }
      return { provider, model };
    }
    if (method === 'naiwa/release-session') {
      const { sessionId } = params;
      if (typeof sessionId !== 'string' || !sessionId) return false;
      const pending = sdk.sessionCreations?.get(sessionId);
      if (pending) await pending.catch(() => {});
      sdk.scheduledSessions?.delete(sessionId);
      const rec = sdk.sessions?.get(sessionId);
      if (!rec) return false;
      sdk.sessions.delete(sessionId);
      turns.delete(sessionId);
      await ctx.get('subagents')?.drainDescendants([rec.handle.agent]);
      await rec.handle.dispose();
      return true;
    }
    if (method === 'initialize') await ctx.get('loader')?.await();
    if (method === 'shutdown') for (const request of petRequests.values()) request.abort();
    const result = await sdk.handleRequest(method, params);
    if (method === 'shutdown' && !exiting) {
      exiting = true;
      setImmediate(async () => {
        try { await wire.flush(); } finally {
          try { await ctx.root.fiber.dispose(); } finally { process.exit(0); }
        }
      });
    }
    return result;
  });
  ctx.effect(() => {
    wire.start();
    return async () => { try { await sdk.shutdown(); } finally { wire.close(); } };
  });
}
