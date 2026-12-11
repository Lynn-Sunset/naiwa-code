import { execFile } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, sep } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
export async function git(cwd, args, { input, ...options } = {}) {
  const run = exec('git', ['--no-optional-locks', '--literal-pathspecs', '-c', 'core.fsmonitor=false',
    '-c', 'core.quotepath=false', '-C', cwd, ...args], { windowsHide: true, timeout: 12000, maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' }, ...options });
  if (input !== undefined) {
    // execFile reports process failures and cancellation. The pipe may close first on Windows.
    run.child.stdin.on('error', () => {});
    run.child.stdin.end(input);
  }
  return (await run).stdout;
}

const skip = new Set(['.git', 'node_modules', '.venv', '__pycache__', '.next', '.cache', 'target', 'dist', 'build']);
export function outside(root, path) {
  const part = relative(root, path);
  return part === '..' || part.startsWith('..' + sep) || isAbsolute(part);
}

export function locationLabel(root, cwd) {
  if (outside(root, cwd)) return cwd;
  return [basename(root) || root, ...relative(root, cwd).split(sep).filter(Boolean)].join(' › ');
}

export async function walkFiles(root, { signal, limit = 12000, ignoredRoot } = {}) {
  signal?.throwIfAborted();
  const names = [], dirs = [''];
  let incomplete = false, index = 0, active = 0, settled = false;
  return new Promise((resolve, reject) => {
    const onAbort = () => finish(null, signal.reason);
    function finish(value, error) {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      if (error) reject(error);
      else resolve(value);
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    function pump() {
      while (!settled && active < 8 && index < dirs.length) {
        const current = index++;
        const dir = dirs[current];
        active++;
        readdir(join(root, dir), { withFileTypes: true }).then(entries => {
          if (settled) return;
          for (const entry of entries) {
            if (skip.has(entry.name)) continue;
            const name = dir ? join(dir, entry.name) : entry.name;
            if (ignoredRoot && !outside(ignoredRoot, join(root, name))) continue;
            if (entry.isDirectory()) dirs.push(name);
            else if (entry.isFile() || entry.isSymbolicLink()) names.push(name);
            if (names.length + dirs.length > limit) { finish({ names, incomplete: true }); return; }
          }
          active--;
          pump();
        }, error => {
          if (settled) return;
          if (!current) { finish(null, error); return; }
          incomplete = true;
          active--;
          pump();
        });
      }
      if (!settled && active === 0 && index >= dirs.length) finish({ names, incomplete });
    }
    pump();
  });
}
