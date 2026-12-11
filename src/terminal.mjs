import { createInterface } from 'node:readline/promises';
import { stripVTControlCharacters } from 'node:util';
import { promptOutput } from './first-run.mjs';

export function plain(value) {
  return stripVTControlCharacters(String(value ?? '')).replace(/\r\n/g, '\n')
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
}

// Model questions and approvals can arrive concurrently from different tools.
export class Terminal {
  #lines;
  #closed = new AbortController();
  #pending = Promise.resolve();
  #hidden = false;

  constructor(interactive, onInterrupt) {
    if (!interactive) return;
    this.#lines = createInterface({ input: process.stdin, output: promptOutput(() => this.#hidden),
      terminal: Boolean(process.stdin.isTTY && process.stderr.isTTY) });
    this.#lines.on('close', () => this.#closed.abort());
    this.#lines.on('SIGINT', onInterrupt);
  }

  ask(prompt, cancellation, kind) {
    if (!this.#lines) return Promise.resolve(null);
    const signal = cancellation ? AbortSignal.any([this.#closed.signal, cancellation]) : this.#closed.signal;
    const answer = this.#pending.then(async () => {
      if (signal.aborted) return null;
      const hidden = kind === 'secret';
      const previousSize = this.#lines.historySize;
      if (hidden) {
        this.#hidden = true;
        this.#lines.historySize = 0;
        process.stderr.write(prompt);
      }
      try {
        return await this.#lines.question(hidden ? '' : prompt, { signal });
      } catch (error) {
        if (signal.aborted) return null;
        throw error;
      } finally {
        if (hidden) {
          this.#hidden = false;
          this.#lines.historySize = previousSize;
          process.stderr.write('\n');
        }
      }
    });
    this.#pending = answer.catch(() => {});
    return answer;
  }

  close() {
    this.#closed.abort();
    if (this.#lines) {
      this.#lines.close();
      // A pending Windows console read can otherwise keep Node alive after /exit.
      process.stdin.unref?.();
    }
  }
}

export async function approval(terminal, method, params) {
  if (method !== 'approval/request') throw new Error('未知的 Harness 请求 ' + method);
  const details = [params.toolName, params.reason].filter(Boolean).map(plain).join('\n');
  const input = await terminal.ask('\n' + details + '\n允许本次操作？[y/N] ', undefined, 'approval', params);
  return { outcome: /^(y|yes|是)$/i.test(input?.trim() ?? '') ? 'allowed-once' : 'rejected' };
}

export async function answerQuestions(terminal, request, { signal }) {
  const answers = [];
  for (const item of request.questions) {
    const options = item.options ?? [];
    const lines = [item.question, item.detail].filter(Boolean).map(plain);
    for (const [index, option] of options.entries()) {
      lines.push(`${index + 1}. ${plain(option.label)}${option.description ? '  ' + plain(option.description) : ''}`);
    }
    const hint = options.length ? (item.multiSelect ? '输入序号（可用逗号分隔）或文字' : '输入序号或文字') : '输入回答';
    let prompt = '\n' + lines.join('\n') + '\n' + hint + '，回车取消 > ';
    while (true) {
      const reply = (await terminal.ask(prompt, signal))?.trim();
      if (!reply) return { cancelled: true };
      if (options.length && /^\d+(?:\s*[,，]\s*\d+)*$/.test(reply)) {
        const indices = [...new Set(reply.split(/[,，]/).map(Number))];
        if ((!item.multiSelect && indices.length !== 1) || indices.some(i => i < 1 || i > options.length)) {
          prompt = '请输入有效的选项序号，回车取消 > ';
          continue;
        }
        answers.push({ id: item.id, selected: indices.map(i => options[i - 1].label) });
      } else {
        const match = options.find(option => option.label === reply);
        answers.push(match ? { id: item.id, selected: [match.label] } : { id: item.id, selected: [], custom: reply });
      }
      break;
    }
  }
  return { answers };
}

export function toolTarget(raw) {
  let args = raw;
  if (typeof raw === 'string') {
    try { args = JSON.parse(raw); } catch { args = {}; }
  }
  return plain(args?.file_path ?? args?.path ?? args?.pattern ?? args?.command ?? '');
}

export function showTool({ method, params }) {
  if (method !== 'session.event' || params.event?.type !== 'tool/call') return;
  const { name, arguments: raw } = params.event.data;
  const target = toolTarget(raw);
  const detail = target ? '  ' + target.replace(/\s+/g, ' ').slice(0, 200) : '';
  process.stderr.write('  › ' + plain(name) + detail + '\n');
}
