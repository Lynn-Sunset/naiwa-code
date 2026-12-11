#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { answerQuestions, approval, plain, Terminal } from '../src/terminal.mjs';
import { CompletionSound } from '../src/completion-sound.mjs';
import { runTurn } from '../src/turn.mjs';

const metadata = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const version = 'Naiwa Code ' + metadata.version;
const help = [
  version, '', '用法  naiwa-code [选项] [任务]', '',
  '  naiwa-code                           打开奶蛙工作台 TUI',
  '  naiwa-code --cwd . "解释测试入口"    执行一个任务',
  '  naiwa-code --resume <会话 ID>        在同一项目继续对话', '',
  '  --cwd <目录>      工作目录，默认为当前目录',
  '  --model <模型>    指定模型，例如 flash 或 openai/gpt-5.4-mini',
  '  --resume <ID>     恢复已有会话，也可追加单次任务',
  '  --plain           使用逐行交互界面',
  '  --setup           隐藏输入所选服务的 API 密钥，然后启动',
  '  --forget-key      删除本机保存的密钥，默认 DeepSeek，--model openai 选择 OpenAI',
  '  -h, --help        显示帮助',
  '  -v, --version     显示版本', '',
  '输入 / 打开命令菜单。/cd <目录> 导航，/pwd 显示路径，/model 切换模型，/resume 切换会话。',
  '全屏工作台支持 @ 文件引用、/diff 文件差异，运行中按 Enter 排队、Esc 停止当前回合。',
  'F1 查看操作，F2 切换夜墨 / 奶油，等待时按 F3 放大短片、F5 换片。支持从标准输入读取单次任务。',
  '在全屏工作台中，按 F6 或输入 /pet 在独立终端打开奶蛙桌宠；/pet web 在浏览器打开，/pet off 关闭。',
].join('\n');

function storageRoot() { return resolve(process.env.NAIWA_HOME || join(homedir(), '.naiwa-code')); }
function projectHome(cwd) {
  const key = process.platform === 'win32' ? cwd.toLowerCase() : cwd;
  return join(storageRoot(), 'projects', createHash('sha256').update(key).digest('hex'));
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      cwd: { type: 'string' }, model: { type: 'string' }, resume: { type: 'string' },
      plain: { type: 'boolean' }, setup: { type: 'boolean' }, 'forget-key': { type: 'boolean' },
      'pet-ticket': { type: 'string' },
      help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' },
    },
  });
  if (values.help || values.version) { console.log(values.help ? help : version); return; }
  if (values['pet-ticket']) {
    const { runPetTerminal } = await import('../src/pet/terminal-pet.mjs');
    await runPetTerminal(values['pet-ticket']);
    return;
  }
  for (const name of ['cwd', 'model', 'resume']) {
    if (values[name] !== undefined && !values[name].trim()) throw new Error('--' + name + ' 需要一个值');
  }
  const { StartupPrompts, choosePortableProject, forgetKey, prepareKey } = await import('../src/first-run.mjs');
  const { SessionRuntime, loadModels, modelId, modelRoute } = await import('../src/runtime.mjs');
  if (values['forget-key']) {
    const selection = await modelId(values.model ?? 'flash');
    if (!(await loadModels()).some(model => model.value === selection)) throw new Error('--forget-key 请用 --model openai 或 --model flash 指定服务。');
    const { provider } = modelRoute(selection);
    await forgetKey(storageRoot(), provider);
    console.log('已清除本机保存的 ' + (provider === 'openai' ? 'OpenAI' : 'DeepSeek') + ' 密钥。');
    return;
  }
  const tty = Boolean(process.stdin.isTTY && process.stderr.isTTY);
  const portable = Boolean(process.env.NAIWA_PORTABLE_ROOT);
  if (portable && !values.cwd && positionals.length === 1 && (await stat(positionals[0]).catch(() => null))?.isDirectory()) {
    values.cwd = positionals.shift();
  }
  const fromPackage = portable && tty && !values.cwd && !positionals.length &&
    (await realpath('.')) === (await realpath(process.env.NAIWA_PORTABLE_ROOT));
  const [{ DeepSeekHarness }, { SessionHistory, recordedModel }, { CommandLibrary }, { CommandSession }] =
    await Promise.all([import('@deepseek-ai/dsh-sdk-client'), import('../src/session-history.mjs'),
      import('../src/commands.mjs'), import('../src/dispatch.mjs')]);
  const prompts = new StartupPrompts();
  let cwd, archive, events, model;
  let task = positionals.join(' ').trim();
  try {
    cwd = await realpath(resolve(values.cwd ?? (fromPackage ? await choosePortableProject(prompts) : '.')));
    if (!(await stat(cwd)).isDirectory()) throw new Error('工作目录必须是文件夹');
    archive = new SessionHistory(projectHome(cwd));
    events = values.resume ? await archive.read(values.resume) : [];
    const restored = values.resume ? recordedModel(events) ?? (await archive.label(values.resume)).model : undefined;
    model = await modelId(values.model ?? process.env.NAIWA_MODEL ?? restored ?? await archive.defaultModel() ?? 'deepseek-flash');
    await prepareKey(storageRoot(), {
      provider: modelRoute(model).provider, interactive: tty, setup: values.setup, promptIfMissing: portable || !task,
    }, prompts);
    if (!task && !process.stdin.isTTY) {
      process.stdin.setEncoding('utf8');
      for await (const chunk of process.stdin) task += chunk;
      task = task.trim();
    }
    if (!task && !tty) throw new Error('请输入任务，或在交互终端中启动 naiwa-code');
  } catch (error) {
    await archive?.close();
    throw error;
  } finally {
    await prompts.close();
  }
  const library = new CommandLibrary(cwd, storageRoot());
  let closing, terminal, ui, pet;
  let interrupted = false;
  let soundMuted = false;
  const soundEnabled = process.env.NAIWA_SOUND === '1' || (process.env.NAIWA_SOUND !== '0' && tty && process.stdout.isTTY);
  const sound = soundEnabled ? new CompletionSound({ onUnavailable() {
    const message = '无法播放奶蛙笑声，请检查系统音频输出。';
    if (ui) ui.note(message);
    else process.stderr.write(message + '\n');
  } }) : null;
  const runtime = new SessionRuntime(selection => {
    const route = modelRoute(selection);
    const patches = [fileURLToPath(new URL('../config/naiwa.patch.yml', import.meta.url))];
    const env = { ...process.env };
    if (route.provider === 'openai') {
      patches.push(fileURLToPath(new URL('../config/openai.patch.yml', import.meta.url)));
      env.NAIWA_OPENAI_MODEL = route.model;
      delete env.DEEPSEEK_API_KEY;
    } else delete env.OPENAI_API_KEY;
    return new DeepSeekHarness({
      ...route, cwd, processCwd: cwd, dshHome: archive.home, profile: 'sdk', patches, env,
      initializeTimeoutMs: 60_000, approvalRequests: true,
      onUserQuestion: (request, context) => answerQuestions(terminal, request, context),
    });
  }, cwd, directory => ui?.changeWorkingDirectory(directory), harness => {
    harness.client.start();
    harness.client.onRequest((method, params) => approval(terminal, method, params));
    return harness.start();
  });
  runtime.home = archive.home;
  runtime.storageRoot = storageRoot();
  const stop = () => {
    interrupted = true;
    sound?.stop();
    terminal?.close();
    closing ??= runtime.close();
    closing.catch(() => {});
  };
  process.once('SIGINT', stop);
  try {
    if (!task && tty && process.stdout.isTTY && process.env.TERM !== 'dumb' && !values.plain) {
      const { Workbench } = await import('../src/tui/workbench.mjs');
      ui = new Workbench({ cwd, model, preferences: join(storageRoot(), 'appearance.json'), onInterrupt: stop });
      ui.openPet = async (action = '') => {
        if (action === 'off') {
          const closingPet = pet;
          pet = null;
          await closingPet?.close();
          if (!ui.closed) ui.note('奶蛙桌宠已关闭。');
          return;
        }
        if (action && !['web', 'link'].includes(action)) throw new Error('用法  /pet、/pet web、/pet link 或 /pet off');
        const { PetCompanion } = await import('../src/pet/companion.mjs');
        if (ui.closed || runtime.closed) return;
        pet ??= new PetCompanion(runtime, ui);
        if (!action) {
          const { openPetTerminal } = await import('../src/pet/launch-terminal.mjs');
          const url = await pet.open(true);
          if (!url || ui.closed || runtime.closed) return;
          await openPetTerminal(url, { home: runtime.home, theme: ui.theme, preferences: ui.preferences });
          if (!ui.closed) ui.note('已在独立终端窗口打开奶蛙桌宠。');
          return;
        }
        const url = await pet.open(action === 'link');
        ui.note(url ?? '已在浏览器打开奶蛙桌宠。');
      };
    }
    terminal = ui ?? new Terminal(tty, stop);
    const interactive = tty && !task;
    const commands = new CommandSession({ runtime, archive, library, ui, terminal, interactive,
      prepareModel: async (selection, forTurn) => {
        const { provider } = modelRoute(selection);
        if (provider === 'deepseek-official' && (forTurn || modelRoute(runtime.model).provider === provider)) return true;
        if (!interactive && !forTurn) return true;
        if (process.env[provider === 'openai' ? 'OPENAI_API_KEY' : 'DEEPSEEK_API_KEY']?.trim()) return true;
        const available = await prepareKey(storageRoot(), { provider, interactive, promptIfMissing: interactive,
          note: message => commands.note(message) }, {
          ask: (label, hidden) => terminal.ask(label, undefined, hidden ? 'secret' : 'question'),
        });
        if (!available) {
          commands.note(provider === 'openai'
            ? 'OpenAI 需要你自己的密钥。可设置 OPENAI_API_KEY，或运行 naiwa-code --model openai --setup。'
            : 'DeepSeek 需要你自己的密钥。可设置 DEEPSEEK_API_KEY，或运行 naiwa-code --model flash --setup。', 'error');
          return false;
        }
        // An already-started SDK process inherited its environment before the new key was supplied.
        if (selection === runtime.model) await runtime.activate(selection, runtime.current.id, [], true);
        return true;
      },
      toggleSound: () => {
        soundMuted = !soundMuted;
        if (soundMuted) sound?.stop();
        return !soundMuted && Boolean(sound);
      },
      configureKey: async (arg = '') => {
        const { provider } = modelRoute(runtime.model);
        if (/^(forget|clear|删除|清除)$/i.test(arg.trim())) {
          await forgetKey(storageRoot(), provider);
          delete process.env[provider === 'openai' ? 'OPENAI_API_KEY' : 'DEEPSEEK_API_KEY'];
          commands.note('已清除当前服务的 ' + (provider === 'openai' ? 'OpenAI' : 'DeepSeek') + ' 密钥。');
          return;
        }
        const ok = await prepareKey(storageRoot(), { provider, interactive, setup: true, promptIfMissing: true,
          note: message => commands.note(message) }, {
          ask: (label, hidden) => terminal.ask(label, undefined, hidden ? 'secret' : 'question'),
        });
        if (ok) {
          await runtime.activate(runtime.model, runtime.current.id, [], true);
          commands.note('已更新 ' + (provider === 'openai' ? 'OpenAI' : 'DeepSeek') + ' 服务密钥。');
        }
      },
      runTurn: (active, prompt, workbench) => runTurn(active, prompt, workbench, soundMuted ? null : sound) });
    ui?.open();
    await runtime.activate(model, values.resume, events);
    if (ui) ui.setSession(runtime.current.id, Boolean(values.resume), events);
    else process.stderr.write(version + '  ·  ' + plain(runtime.cwd) + '\n会话 ' + plain(runtime.current.id) + '\n');
    await commands.refresh();
    // Local menus can accept input while the interactive SDK starts. A native operation surfaces a startup error.
    if (!task && !values.resume) runtime.connect().catch(() => {});
    if (task) {
      if (!(await commands.dispatch(task))) process.exitCode = 1;
      return;
    }
    if (!ui) process.stderr.write('输入任务，或用 / 查看可用命令。\n');
    while (!interrupted) {
      const line = ui ? await ui.readTask() : await terminal.ask('\nnaiwa › ');
      if (line === null) break;
      const input = line.trim();
      if (!input) continue;
      try {
        if (await commands.dispatch(input) === 'exit') break;
      } catch (error) {
        if (!interrupted) commands.note(plain(error.message), 'error');
      }
    }
  } catch (error) {
    if (!interrupted) throw error;
  } finally {
    if (!task) sound?.stop();
    terminal?.close();
    try { await Promise.all([pet?.close(), closing ?? runtime.close()]); } finally {
      await Promise.all([archive.close(), sound?.drain()]);
      process.off('SIGINT', stop);
      if (interrupted) process.exitCode = 130;
    }
  }
}

main().catch(error => {
  console.error('Naiwa Code · ' + plain(error.message));
  process.exitCode ||= 1;
}).finally(async () => {
  if (process.platform !== 'win32' || !process.stdin.isTTY || !process.stderr.isTTY) return;
  // A ConPTY read can stay alive after the final prompt. The session, archive and sound
  // have finished in main(); flush the caller's terminal before releasing the process.
  await Promise.all([process.stdout, process.stderr].filter(stream => !stream.destroyed && stream.writableLength > 0)
    .map(stream => new Promise(done => stream.write('', done))));
  process.exit(process.exitCode ?? 0);
});
