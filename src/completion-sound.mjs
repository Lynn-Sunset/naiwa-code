import { execFile } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
export const completionClip = fileURLToPath(new URL('../assets/clip_laugh_short.wav', import.meta.url));

export async function playCompletionLaugh(signal) {
  const options = { signal, cwd: dirname(completionClip), windowsHide: true, timeout: 10000 };
  if (process.platform === 'win32') {
    const shell = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const script = "$ErrorActionPreference='Stop'; $p=[System.Media.SoundPlayer]::new($env:NAIWA_LAUGH_FILE); try { $p.Load(); $p.PlaySync() } finally { $p.Dispose() }";
    await exec(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
      { ...options, env: { ...process.env, NAIWA_LAUGH_FILE: completionClip } });
    return;
  }
  if (process.platform === 'darwin') {
    await exec('/usr/bin/afplay', [completionClip], options);
    return;
  }
  let lastError;
  for (const [program, args] of [['pw-play', []], ['paplay', []], ['aplay', ['-q']]]) {
    try { await exec(program, [...args, completionClip], options); return; }
    catch (error) {
      if (signal?.aborted || error.killed) throw error;
      lastError = error;
    }
  }
  throw lastError;
}

export class CompletionSound {
  #pending = Promise.resolve();
  #lifetime = new AbortController();
  #reported = false;

  constructor({ play = playCompletionLaugh, onUnavailable } = {}) {
    this.play = play;
    this.onUnavailable = onUnavailable;
  }

  // UI and model work can proceed while successive completion clips play in order.
  enqueue() {
    const { signal } = this.#lifetime;
    if (signal.aborted) return;
    this.#pending = this.#pending.then(async () => {
      if (signal.aborted) return;
      try { await this.play(signal); }
      catch {
        if (!signal.aborted && !this.#reported) {
          this.#reported = true;
          this.onUnavailable?.();
        }
      }
    });
  }

  drain() { return this.#pending; }
  stop() { this.#lifetime.abort(); }
}
