import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { setImmediate as nextTurn } from 'node:timers/promises';

const credentials = {
  'deepseek-official': { name: 'DeepSeek', env: 'DEEPSEEK_API_KEY', base: 'DEEPSEEK_BASE_URL', origin: 'https://api.deepseek.com', file: 'deepseek-key.dpapi' },
  openai: { name: 'OpenAI', env: 'OPENAI_API_KEY', base: 'OPENAI_BASE_URL', origin: 'https://api.openai.com', file: 'openai-key.dpapi' },
};

export function promptOutput(isHidden) {
  return new Writable({ write(data, encoding, done) {
    if (isHidden()) done();
    else process.stderr.write(data, encoding, done);
  } });
}

export class StartupPrompts {
  #reader;
  #muted = false;
  #closed = new AbortController();

  async ask(label, hidden = false) {
    // A Windows console can have a pending read across questions. Keep one reader and
    // change only its echo destination while a credential is being entered.
    this.#muted = hidden;
    if (!this.#reader) {
      const sink = promptOutput(() => this.#muted);
      this.#reader = createInterface({ input: process.stdin, output: sink, terminal: true, historySize: 0 });
      this.#reader.once('SIGINT', () => this.#closed.abort());
      this.#reader.once('close', () => this.#closed.abort());
    }
    if (hidden) process.stderr.write(label);
    try {
      return (await this.#reader.question(hidden ? '' : label, { signal: this.#closed.signal })).trim();
    } catch (error) {
      if (this.#closed.signal.aborted) throw new Error('已取消启动');
      throw error;
    } finally {
      if (hidden) process.stderr.write('\n');
      this.#muted = false;
    }
  }

  async close() {
    if (this.#reader) {
      this.#reader.pause();
      await nextTurn();
      this.#reader.close();
      process.stdin.unref?.();
    }
  }
}

// DPAPI scopes the ciphertext to this Windows account. The secret travels only over stdin/stdout.
async function protectKey(value, decrypt) {
  const ps = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const code = [
    "$ErrorActionPreference='Stop'",
    'Add-Type -AssemblyName System.Security',
    '$utf = [Text.UTF8Encoding]::new($false)',
    '[Console]::InputEncoding = $utf', '[Console]::OutputEncoding = $utf',
    '$text = [Console]::In.ReadToEnd()',
    '$scope = [Security.Cryptography.DataProtectionScope]::CurrentUser',
    decrypt
      ? '[Console]::Write($utf.GetString([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($text), $null, $scope)))'
      : '[Console]::Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($utf.GetBytes($text), $null, $scope)))',
  ].join('; ');
  return new Promise((ok, fail) => {
    const child = spawn(ps, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', code],
      { windowsHide: true, timeout: 15000, stdio: ['pipe', 'pipe', 'ignore'] });
    let result = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { result += chunk; });
    const failed = () => fail(new Error('Windows 账户无法读写加密密钥'));
    child.once('error', failed);
    child.stdin.on('error', failed);
    child.once('close', status => status === 0 && result ? ok(result) : failed());
    child.stdin.end(value, 'utf8');
  });
}

function officialEndpoint(service) {
  const base = process.env[service.base];
  if (!base) return true;
  try { return new URL(base).origin === service.origin; } catch { return false; }
}

export function forgetKey(home, provider = 'deepseek-official') {
  return rm(join(home, credentials[provider].file), { force: true });
}

export async function prepareKey(home, { provider = 'deepseek-official', interactive, setup, promptIfMissing,
  note = message => process.stderr.write(message + '\n') }, prompts) {
  const service = credentials[provider];
  const file = join(home, service.file);
  if (setup && !interactive) throw new Error('--setup 需要交互终端。脚本可通过 ' + service.env + ' 提供密钥。');
  if (process.env[service.env]?.trim() && !setup) return true;
  const remember = process.platform === 'win32' && officialEndpoint(service);
  if (remember && !setup) {
    try {
      const cipher = await readFile(file, 'utf8');
      process.env[service.env] = await protectKey(cipher, true);
      return true;
    } catch (error) {
      if (error.code !== 'ENOENT' && interactive) note('已保存的 ' + service.name + ' 密钥无法读取，可以重新输入。');
    }
  }
  if (!interactive || !(setup || promptIfMissing)) return false;
  const key = (await prompts.ask(service.name + ' API Key（隐藏输入，回车可跳过） › ', true))?.trim();
  if (!key) return false;
  if (/\s/u.test(key)) throw new Error('API 密钥中含有空白字符，请重新输入。');
  process.env[service.env] = key;
  if (!remember) return true;
  const answer = await prompts.ask('用当前 Windows 账户加密保存，下次自动使用？ [y/N] ');
  if (!['y', 'yes', '是'].includes(answer?.trim().toLowerCase())) return true;
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    const cipher = await protectKey(key, false);
    await mkdir(home, { recursive: true });
    await writeFile(temp, cipher, { flag: 'wx', mode: 0o600 });
    await rename(temp, file);
    note(service.name + ' 密钥已加密保存。');
  } catch {
    note('本次可继续使用密钥。这个 Windows 账户暂时无法保存密钥。');
  } finally {
    await rm(temp, { force: true }).catch(() => {});
  }
  return true;
}

export async function choosePortableProject(prompts) {
  const fallback = join(homedir(), 'NaiwaWorkspace');
  process.stderr.write('奶蛙工作台 · 选择项目\n把项目文件夹拖入窗口或粘贴路径，直接回车使用 ' + fallback + '\n');
  for (;;) {
    const input = await prompts.ask('项目目录 › ');
    const candidate = input ? resolve(input.replace(/^"(.+)"$|^'(.+)'$/u, '$1$2')) : fallback;
    try {
      if (!input) await mkdir(candidate, { recursive: true });
      const directory = await realpath(candidate);
      if ((await stat(directory)).isDirectory()) return directory;
    } catch { /* Offer another directory in the same window. */ }
    process.stderr.write('无法打开这个目录，请输入一个可访问的文件夹。\n');
  }
}
