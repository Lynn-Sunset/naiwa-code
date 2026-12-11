import { spawn } from 'node:child_process';
import { commandParts, expandTemplate, filterOptions, findCommand } from './commands.mjs';
import { beginReview, counts, loadReview, workingReview } from './review.mjs';
import { expandHome, unquotePath } from './tui/path-picker.mjs';
import { loadModels, modelId } from './runtime.mjs';
import { plain } from './terminal.mjs';

const railPoseChoices = [
  { value: 'auto', label: '跟随', detail: '待命时自动轮换日常动作，任务中跟随状态', aliases: ['自动'] },
  { value: 'fish', label: '钓鱼', detail: '池边持竿垂钓、拉起蓝色小鱼', aliases: ['钓'] },
  { value: 'tea', label: '喝茶', detail: '双手捧青绿色茶杯眯眼抿茶', aliases: ['茶'] },
  { value: 'sing', label: '听歌', detail: '戴复古耳机摇摆打节拍', aliases: ['哼歌', '音乐', '耳机'] },
  { value: 'stretch', label: '伸懒腰', detail: '高举双臂打大哈欠拉伸', aliases: ['拉伸', '哈欠'] },
  { value: 'sleep', label: '打盹', detail: '坐姿闭眼单手托腮午睡', aliases: ['睡觉', '睡'] },
  { value: 'roll', label: '打滚', detail: '仰面翻倒蹬腿大笑', aliases: ['躺平'] },
  { value: 'swim', label: '游泳', detail: '潜入池塘左右划水', aliases: ['泡澡'] },
  { value: 'stroll', label: '散步', detail: '站立自然眨眼慢步', aliases: ['待命'] },
  { value: 'tool', label: '骑车', detail: '骑青绿色自行车加速前进', aliases: ['cycle'] },
  { value: 'thinking', label: '思考', detail: '抱臂冷静思考', aliases: ['抱臂', 'fold'] },
  { value: 'done', label: '大笑', detail: '捧腹哈哈大笑', aliases: ['laugh', '笑'] },
  { value: 'celebrate', label: '庆祝', detail: '欢呼起跳庆祝', aliases: ['欢呼'] },
];

function writeClipboard(text) {
  const candidates = process.platform === 'win32'
    ? [['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '[Console]::InputEncoding = [Text.UTF8Encoding]::new($false); Set-Clipboard -Value ([Console]::In.ReadToEnd())']], ['clip.exe', []]]
    : process.platform === 'darwin' ? [['pbcopy', []]]
    : [['wl-copy', []], ['xclip', ['-selection', 'clipboard']], ['xsel', ['--clipboard', '--input']]];
  return new Promise((resolve, reject) => {
    const tryNext = index => {
      if (index >= candidates.length) { reject(new Error('未找到可用的系统剪贴板工具。')); return; }
      const [cmd, args] = candidates[index];
      const child = spawn(cmd, args, { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
      let failed = false;
      child.once('error', () => { failed = true; tryNext(index + 1); });
      child.stdin.on('error', () => {});
      child.once('close', code => {
        if (failed) return;
        if (code === 0) resolve();
        else tryNext(index + 1);
      });
      child.stdin.end(text, 'utf8');
    };
    tryNext(0);
  });
}

function optionsText(items) {
  return items.map((item, i) => (i + 1) + '. ' + item.label + '  ' + item.detail).join('\n');
}

export class CommandSession {
  constructor({ runtime, archive, library, terminal, ui, interactive, prepareModel = () => true, runTurn, toggleSound, configureKey }) {
    Object.assign(this, { runtime, archive, library, terminal, ui, interactive, prepareModel, runTurn, toggleSound, configureKey });
  }

  note(message, kind) {
    if (this.ui) this.ui.note(message, kind);
    else process.stderr.write(plain(message) + '\n');
  }

  async choose(title, items, initial) {
    if (this.ui) return this.ui.choose(title, items, initial);
    this.note(title + '\n' + optionsText(items));
    if (!this.interactive) return null;
    const reply = (await this.terminal.ask('输入序号或名称，回车取消 › '))?.trim();
    if (!reply) return null;
    if (/^[1-9]\d*$/.test(reply) && items[Number(reply) - 1]) return items[Number(reply) - 1].value;
    const matches = filterOptions(items, reply);
    if (matches[0]?.value === reply || matches.length === 1) return matches[0].value;
    throw new Error('请选择一个列表中的条目。');
  }

  async refresh() {
    const warnings = await this.library.reload();
    if (this.ui) { this.ui.commands = this.library.items; this.ui.redraw(); }
    for (const message of warnings) this.note(message, 'error');
  }

  async activate(model, id, events) {
    const ui = this.ui, phase = ui?.phase;
    if (ui) { ui.phase = 'switching'; ui.redraw(); }
    try { await this.runtime.activate(model, id, events); }
    finally { if (ui) { ui.phase = phase; ui.redraw(); } }
  }

  async sessionRows() {
    const rows = await this.archive.list();
    const id = this.runtime.current.id;
    const active = rows.find(r => r.id === id);
    if (active) active.model = this.runtime.model;
    else rows.unshift({ id, model: this.runtime.model, title: '未命名会话', updated: Date.now(), turns: 0 });
    return rows;
  }

  async resume(query) {
    const rows = await this.sessionRows();
    const items = rows.map(r => ({
      value: r.id, name: r.title, label: r.title,
      detail: [r.id === this.runtime.current.id ? '当前' : '', new Date(r.updated).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' }),
        r.turns + ' 轮', r.model, r.id].filter(Boolean).join(' · '),
    }));
    const exact = query && (rows.find(r => r.id === query) || null);
    const matches = query ? filterOptions(items, query) : items;
    if (!matches.length) throw new Error('找不到匹配的会话 ' + query);
    const names = query ? rows.filter(r => r.title.toLowerCase() === query.toLowerCase()) : [];
    const id = exact?.id || (names.length === 1 ? names[0].id : query && matches.length === 1 ? matches[0].value : null)
      || await this.choose('切换会话', matches, this.runtime.current.id);
    if (!id) return;
    if (id === this.runtime.current.id) { this.note('已在当前会话 ' + id); return; }
    const row = rows.find(r => r.id === id);
    const events = await this.archive.read(id);
    const selection = row.model || this.runtime.model;
    if (!await this.prepareModel(selection, false)) return;
    await this.activate(selection, id, events);
    if (this.ui) {
      this.ui.model = this.runtime.model;
      this.ui.setSession(id, true, events);
    }
    this.note('已恢复 ' + row.title + ' · ' + id);
  }

  async switchModel(input) {
    let model = input && await modelId(input);
    if (!model) {
      const current = this.runtime.model;
      const items = [...await loadModels()];
      if (!items.some(m => m.value === current)) items.push({ value: current, label: current, detail: current });
      model = await this.choose('切换模型', items.map(m => ({ ...m, detail: (m.value === current ? '当前 · ' : '') + m.detail })), current);
    }
    if (!model) return;
    if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(model)) throw new Error('请输入有效的模型 ID。');
    if (!await this.prepareModel(model, false)) return;
    await this.activate(model, this.runtime.current.id);
    if (this.ui) this.ui.model = model;
    this.note('当前模型 ' + model);
    try { await this.archive.saveModel(model); }
    catch (error) { this.note('无法保存项目默认模型 · ' + error.message, 'error'); }
  }

  async rename(title) {
    const input = title || (this.interactive && (await this.terminal.ask('为当前会话输入名称 › '))?.trim());
    if (!input) { if (!this.interactive) this.note('用法  /rename <会话名称>'); return; }
    await this.runtime.materialize();
    const saved = await this.archive.rename(this.runtime.current.id, input, this.runtime.model);
    this.note('会话已命名为 ' + saved);
  }

  async navigate(input) {
    const { runtime } = this;
    if (!input) {
      if (!this.interactive) { this.note('工作目录 ' + runtime.cwd + '\n用法  /cd <目录>'); return; }
      input = (this.ui?.browseDirectory ? await this.ui.browseDirectory() :
        await this.terminal.ask('当前工作目录\n' + runtime.cwd + '\n\n输入或粘贴目录路径，回车留空取消 › ', undefined, 'directory'))?.trim();
      if (!input) return;
    }
    // Treat the whole argument as a path, including spaces and Windows backslashes.
    let target = unquotePath(input);
    if (!target || /[\r\n\0]/u.test(target)) throw new Error('请输入一个目录路径。');
    if (target === '-') {
      if (!runtime.previousDirectory) throw new Error('当前会话还没有上一个目录。');
      target = runtime.previousDirectory;
    } else target = expandHome(target);
    try {
      const cwd = await runtime.changeDirectory(target);
      this.note('工作目录 ' + cwd);
    } catch (error) {
      if (/directory does not exist|not a directory|ENOENT|ENOTDIR/i.test(error.message)) {
        throw new Error('找不到可进入的目录 ' + target, { cause: error });
      }
      throw error;
    }
  }

  async review(query) {
    const { runtime, archive, ui } = this;
    const saved = runtime.lastReview?.session === runtime.current.id ? runtime.lastReview.review :
      await loadReview(archive.home, runtime.current.id);
    const review = saved ?? workingReview(await beginReview(runtime.cwd, runtime.storageRoot));
    if (review.problem) { this.note('本轮差异不可用 · ' + review.problem); return; }
    if (review.incomplete) this.note('部分文件超出扫描或预览限额，或暂时无法读取。');
    const filter = unquotePath(query).replaceAll('\\', '/').toLowerCase();
    const items = review.entries.flatMap((entry, index) => {
      if (filter && !entry.name.toLowerCase().includes(filter)) return [];
      const detail = [entry.group, entry.status, counts(entry)].filter(Boolean).join(' · ');
      return [{ label: plain(entry.name), detail, description: detail + ' · ' + plain(review.root), value: String(index) }];
    });
    if (!items.length) {
      this.note(query ? '没有匹配的改动文件 ' + query : saved ? '最近一轮未发现文件改动。' : '暂无回合记录，当前未发现可列出的 Git 改动。');
      return;
    }
    const title = saved ? '最近一轮 · 文件改动' : '当前 Git 改动';
    if (!ui && !this.interactive) {
      this.note(title + ' · ' + review.root + '\n' + items.map(item =>
        item.label + '  ' + item.detail + (query ? '\n' + review.entries[Number(item.value)].lines.join('\n') : '')).join('\n'));
      return;
    }
    let selection;
    while (!ui?.closed) {
      selection = await this.choose(title, items, selection);
      if (selection == null) break;
      const entry = review.entries[Number(selection)];
      const heading = entry.group + ' · ' + plain(entry.name) + '  ' + counts(entry);
      if (ui) await ui.showDocument(heading, entry.lines);
      else this.note(heading + '\n' + entry.lines.join('\n'));
    }
  }

  async custom(action) {
    await this.refresh();
    if (action === 'reload') { this.note('已重新加载自定义命令'); return; }
    const edit = { value: 'new', label: '创建项目命令', detail: this.library.dirs.project };
    const user = { value: 'user', label: '创建个人命令', detail: this.library.dirs.user };
    const reload = { value: 'reload', label: '重新加载', detail: '读取两个目录中的 Markdown 文件' };
    const customs = this.library.items.filter(c => c.scope);
    if (!action && !this.interactive) {
      this.note([...customs.map(c => c.label + '  ' + c.detail), edit.detail, user.detail].join('\n'));
      return;
    }
    const choice = action || await this.choose('自定义命令', [edit, user, reload, ...customs.map(c => ({ ...c, value: '/' + c.name }))]);
    if (!choice) return;
    if (choice === 'reload') { await this.refresh(); this.note('已重新加载自定义命令'); return; }
    if (choice.startsWith('/')) {
      const c = findCommand(customs, choice.slice(1));
      if (!c) throw new Error('找不到此自定义命令');
      this.note(c.label + ' · ' + c.description + '\n' + this.library.dirs[c.scope] + '\n\n' + c.body);
      return;
    }
    if (!['new', 'user'].includes(choice)) throw new Error('用法  /commands [new|user|reload]');
    if (!this.interactive) { this.note('在交互终端运行 /commands 创建命令，或将 Markdown 写入 ' + (choice === 'user' ? user.detail : edit.detail)); return; }
    const name = (await this.terminal.ask('命令名称，例如 review › '))?.trim();
    if (!name) return;
    const desc = await this.terminal.ask('菜单说明，回车使用名称 › ');
    if (desc === null) return;
    const body = await this.terminal.ask('提示词正文，可用 $ARGUMENTS 插入参数 › ');
    if (!body?.trim()) return;
    const created = await this.library.create(choice === 'user' ? 'user' : 'project', name, desc, body);
    await this.refresh();
    this.note('已创建 /' + created.name + '\n' + created.path);
  }

  async dispatch(input) {
    const { runtime, ui } = this;
    if (input === '/') {
      this.note(this.library.items.map(c => c.label + '  ' + c.detail).join('\n'));
      return true;
    }
    const parsed = commandParts(input);
    if (!parsed) return this.turn(input);
    const { name, args } = parsed;
    const cmd = findCommand(this.library.items, name);
    if (!cmd) throw new Error('未知命令 /' + name + '。输入 / 可查看命令。');
    if (cmd.scope) {
      const prompt = expandTemplate(cmd, args);
      // The native SDK interprets a leading slash as a possible state-changing command.
      return this.turn(prompt.startsWith('/') ? '自定义提示词 /' + name + '\n\n' + prompt : prompt);
    }
    switch (cmd.name) {
      case 'exit': return 'exit';
      case 'model': await this.switchModel(args); break;
      case 'resume': await this.resume(args); break;
      case 'cd': await this.navigate(args); break;
      case 'diff': await this.review(args); break;
      case 'pet':
        if (!ui) this.note('请在全屏工作台内输入 /pet 或按 F6 打开桌宠。');
        else await ui.openPet(args);
        break;
      case 'pwd': this.note('当前工作目录 ' + await runtime.readDirectory()); break;
      case 'new':
        await this.activate(runtime.model);
        if (ui) ui.setSession(runtime.current.id);
        else this.note('新会话 ' + runtime.current.id);
        if (args) await this.rename(args);
        break;
      case 'rename': await this.rename(args); break;
      case 'session': case 'status': {
        const id = runtime.current.id;
        const row = (this.archive.summary ? await this.archive.summary(id) : (await this.sessionRows()).find(r => r.id === id))
          ?? { id, title: '未命名会话', model: runtime.model };
        const details = [row.title + ' · ' + row.id];
        if (cmd.name === 'status') {
          const directory = runtime.durable ? await runtime.readDirectory() : runtime.cwd;
          details.push('模型 ' + runtime.model, '项目 ' + runtime.projectRoot, '工作目录 ' + directory, '默认写入范围 ' + runtime.projectRoot);
          if (ui) {
            const proto = ui.graphicsProtocol ? ui.graphicsProtocol.toUpperCase() : 'Unicode';
            details.push('高清像素 ' + proto, '奶蛙动作 ' + (railPoseChoices.find(p => p.value === ui.railPose)?.label || ui.railPose || '跟随'));
          }
        }
        this.note(details.join('\n'));
        break;
      }
      case 'commands': await this.custom(args); break;
      case 'pose': {
        if (!ui) { this.note('/pose 可在全屏工作台中使用'); break; }
        let chosen = args ? railPoseChoices.find(p => p.value === args.toLowerCase() || p.label === args || p.aliases.includes(args.toLowerCase()))?.value : null;
        if (args && !chosen) throw new Error('可选动作：' + railPoseChoices.map(p => p.label).join('、'));
        if (!chosen) chosen = await this.choose('切换奶蛙动作', railPoseChoices, ui.railPose || 'auto');
        if (!chosen) break;
        ui.setRailPose(chosen);
        this.note('奶蛙动作已切换为 · ' + (railPoseChoices.find(p => p.value === chosen)?.label || chosen));
        break;
      }
      case 'hd':
        if (!ui) this.note('/hd 可在全屏工作台中使用');
        else ui.toggleHd();
        break;
      case 'film':
        if (!ui) this.note('/film 可在全屏工作台中使用');
        else ui.controlFilm(args);
        break;
      case 'sound':
        if (!this.toggleSound) this.note('当前模式不支持提示音切换。');
        else this.note(this.toggleSound() ? '已开启任务完成提示音。' : '已静音任务完成提示音。');
        break;
      case 'copy': {
        const last = ui && [...ui.items].reverse().find(item => item.kind === 'assistant' && item.text?.trim());
        if (!last) { this.note('当前会话还没有可复制的奶蛙答复。'); break; }
        await writeClipboard(last.text);
        this.note('已复制最近一条奶蛙答复（' + last.text.length + ' 字）。');
        break;
      }
      case 'stop':
        if (ui?.stopCurrentTurn?.()) this.note('已请求停止当前回合。');
        else this.note('当前没有正在运行的回合。');
        break;
      case 'key':
        if (!this.configureKey) this.note('请在交互终端中使用 /key 或启动参数 --setup。');
        else await this.configureKey(args);
        break;
      case 'theme': case 'tools':
        if (!ui) this.note('/' + cmd.name + ' 可在全屏工作台中使用');
        else if (cmd.name === 'theme') ui.toggleTheme();
        else { ui.expanded = !ui.expanded; ui.note(ui.expanded ? '已展开工具输出' : '已收起工具输出'); }
        break;
      case 'help':
        if (ui) { ui.help = true; ui.helpScroll = 0; ui.redraw(); }
        else this.note(this.library.items.map(c => c.label + '  ' + c.detail).join('\n'));
        break;
      case 'compact':
        if (args) throw new Error('用法  /compact');
        return this.turn('/compact');
      case 'permission':
        if (!args) { this.note('用法  /permission <模式>，例如 /permission read-only'); break; }
        return this.turn('/permission ' + args);
      case 'plan': case 'goal': return this.turn('/' + cmd.name + (args ? ' ' + args : ''));
    }
    return true;
  }

  async turn(input) {
    if ((!input.startsWith('/') || input === '/compact') && !await this.prepareModel(this.runtime.model, true)) return false;
    return this.runTurn(this.runtime, input, this.ui);
  }
}
