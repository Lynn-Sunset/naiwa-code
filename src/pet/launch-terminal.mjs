import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cliEntry = fileURLToPath(new URL('../../bin/naiwa-code.mjs', import.meta.url));

function spawnLauncher(command, args, options = {}) {
  return new Promise((ok, reject) => {
    const child = spawn(command, args, { stdio: 'ignore', ...options });
    const settled = setTimeout(() => { child.unref?.(); ok(); }, 500);
    child.once('error', error => { clearTimeout(settled); reject(error); });
    child.once('exit', code => {
      clearTimeout(settled);
      if (code === 0 || code === null) ok();
      else reject(new Error(command + ' exited with code ' + code));
    });
  });
}

function appleString(value) {
  return '"' + value.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

function shellQuote(value) {
  return "'" + value.replace(/'/g, "'\\''") + "'";
}

function cmdEscape(value) {
  return value.replaceAll('%', '%%').replaceAll('"', '""');
}

export async function openPetTerminal(url, { home, theme = 'ink', preferences } = {}) {
  const parsed = new URL(url);
  const token = parsed.hash.slice(1);
  if (!token) throw new Error('无效的桌宠连接地址。');
  const ticketDir = join(home, 'naiwa');
  await mkdir(ticketDir, { recursive: true, mode: 0o700 });
  const isWsl = process.platform === 'linux' && Boolean(process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP);
  const nonce = randomUUID();
  const ticketPath = join(ticketDir, 'pet-ticket-' + nonce + '.json');
  const launcherPath = process.platform === 'win32'
    ? join(ticketDir, 'pet-launch-' + nonce + '.cmd')
    : isWsl ? join(ticketDir, 'pet-launch-' + nonce + '.sh') : undefined;
  await writeFile(
    ticketPath,
    JSON.stringify({ origin: parsed.origin, token, theme, preferences, launcher: launcherPath }),
    { flag: 'wx', mode: 0o600 },
  );
  // Safety cleanup in case the spawned terminal never reads the ticket.
  setTimeout(() => {
    unlink(ticketPath).catch(() => {});
    if (launcherPath) unlink(launcherPath).catch(() => {});
  }, 30_000).unref();

  const node = process.execPath;
  const petArgs = [cliEntry, '--pet-ticket', ticketPath];
  try {
    if (process.platform === 'win32') {
      const script = [
        '@echo off',
        'chcp 65001 >nul 2>&1',
        'set COLORTERM=truecolor',
        'title 奶蛙桌宠',
        'mode con: cols=64 lines=32 >nul 2>&1',
        `"${cmdEscape(node)}" "${cmdEscape(cliEntry)}" --pet-ticket "${cmdEscape(ticketPath)}"`,
        '',
      ].join('\r\n');
      await writeFile(launcherPath, script, { flag: 'wx', mode: 0o600 });
      await spawnLauncher(
        'cmd.exe',
        ['/d', '/s', '/c', `start "奶蛙桌宠" "${cmdEscape(launcherPath)}"`],
        { windowsHide: true, windowsVerbatimArguments: true },
      );
      // Confirm the spawned terminal process actually booted and consumed the ticket.
      for (let i = 0; i < 30 && existsSync(ticketPath); i++) {
        await new Promise(ok => setTimeout(ok, 100));
      }
      if (existsSync(ticketPath)) throw new Error('独立终端窗口未能启动。');
      return;
    }
    if (process.platform === 'darwin') {
      const cmd = [node, ...petArgs].map(shellQuote).join(' ') + '; exit';
      if (process.env.TERM_PROGRAM === 'iTerm.app' || process.env.LC_TERMINAL === 'iTerm2') {
        const itermScript = [
          'tell application "iTerm2"',
          '  activate',
          '  set newWin to (create window with default profile command ' + appleString(cmd) + ')',
          '  try',
          '    tell current session of newWin',
          '      set columns to 64',
          '      set rows to 32',
          '    end tell',
          '  end try',
          'end tell',
        ].join('\n');
        try { await spawnLauncher('osascript', ['-e', itermScript], { detached: true }); return; }
        catch { /* Fall back to Terminal.app below. */ }
      }
      const script = [
        'tell application "Terminal"',
        '  activate',
        '  set w to do script ' + appleString(cmd),
        '  try',
        '    set number of columns of front window to 64',
        '    set number of rows of front window to 32',
        '  end try',
        'end tell',
      ].join('\n');
      await spawnLauncher('osascript', ['-e', script], { detached: true });
      return;
    }
    const linuxEnv = ['env', 'TERM=xterm-256color', 'COLORTERM=truecolor', node, ...petArgs];
    if (isWsl && launcherPath) {
      const sh = [
        '#!/bin/sh',
        'export TERM=xterm-256color',
        'export COLORTERM=truecolor',
        'exec ' + [node, ...petArgs].map(shellQuote).join(' '),
        '',
      ].join('\n');
      await writeFile(launcherPath, sh, { flag: 'wx', mode: 0o700 });
      const distroArgs = process.env.WSL_DISTRO_NAME ? ['-d', process.env.WSL_DISTRO_NAME] : [];
      const wslCmd = ['wsl.exe', ...distroArgs, '--', '/bin/sh', launcherPath];
      for (const cmdBin of ['cmd.exe', '/mnt/c/Windows/System32/cmd.exe']) {
        try {
          // A title with a space causes WSL interop to quote it so `cmd start` treats it as the window title.
          await spawnLauncher(
            cmdBin,
            ['/d', '/c', 'start', 'Naiwa Pet', ...wslCmd],
            { detached: true },
          );
          for (let i = 0; i < 30 && existsSync(ticketPath); i++) {
            await new Promise(ok => setTimeout(ok, 100));
          }
          if (!existsSync(ticketPath)) return;
        } catch { /* Try next candidate. */ }
      }
    }
    const candidates = [
      ['kitty', ['--title', '奶蛙桌宠', ...linuxEnv]],
      ['alacritty', ['--title', '奶蛙桌宠', '-e', ...linuxEnv]],
      ['gnome-terminal', ['--geometry=64x32', '--title=奶蛙桌宠', '--', ...linuxEnv]],
      ['konsole', ['-e', ...linuxEnv]],
      ['xterm', ['-u8', '-fa', 'Monospace', '-fs', '12', '-ti', 'vt340', '-xrm', 'XTerm*termName: xterm-256color', '-geometry', '64x32', '-T', '奶蛙桌宠', '-e', ...linuxEnv]],
      ['x-terminal-emulator', ['-e', ...linuxEnv]],
    ];
    let lastError;
    for (const [program, args] of candidates) {
      try { await spawnLauncher(program, args, { detached: true }); return; }
      catch (error) { lastError = error; }
    }
    throw lastError ?? new Error('未找到可用的终端程序。');
  } catch (error) {
    await unlink(ticketPath).catch(() => {});
    if (launcherPath) await unlink(launcherPath).catch(() => {});
    throw error;
  }
}
