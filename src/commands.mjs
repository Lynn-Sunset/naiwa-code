import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse } from 'yaml';
import { plain } from './terminal.mjs';

const definitions = [
  ['model', '切换模型', '选择模型，保留当前对话', ['models', '模型'], '核心', '/model [模型名]'],
  ['resume', '切换会话', '按标题或 ID 继续项目中的对话', ['sessions', 'switch', '继续'], '会话', '/resume [标题或ID]'],
  ['cd', '切换工作目录', '输入或粘贴目录路径，继续当前会话', ['目录'], '文件', '/cd [路径|-]'],
  ['pwd', '查看工作目录', '显示当前会话的完整目录路径', ['路径'], '文件', '/pwd'],
  ['diff', '审阅文件改动', '按文件查看最近一轮和轮前改动、增删行与差异', ['差异', '改动'], '文件', '/diff [文件名]'],
  ['copy', '复制最新回复', '将奶蛙最近一条答复复制到系统剪贴板', ['复制'], '核心', '/copy'],
  ['new', '新建会话', '从空白开始，可附上会话名', ['clear', '新建'], '会话', '/new [会话名]'],
  ['rename', '命名会话', '为当前对话设置标题', ['重命名'], '会话', '/rename <名称>'],
  ['session', '会话信息', '显示当前标题和完整 ID', ['会话'], '会话', '/session'],
  ['stop', '停止当前回合', '中止正在运行的任务，保留会话和排队任务', ['cancel', '停止'], '控制', '/stop'],
  ['compact', '压缩上下文', '让 Harness 整理当前对话上下文', ['压缩'], '控制', '/compact'],
  ['plan', '计划模式', '进入计划模式，或用 off 退出', ['计划'], '控制', '/plan [off]'],
  ['goal', '会话目标', '查看或设置 Harness 的工作目标', ['目标'], '控制', '/goal [目标]'],
  ['permission', '权限模式', '向 Harness 设置当前会话的权限模式', ['permissions', '权限'], '控制', '/permission <模式>'],
  ['commands', '自定义命令', '创建或重新加载 Markdown 提示词', ['自定义'], '控制', '/commands [new|user|reload]'],
  ['pet', '奶蛙桌宠', '在独立终端打开奶蛙桌宠，/pet web 在浏览器打开，/pet off 关闭', ['桌宠'], '奶蛙', '/pet [web|link|off]'],
  ['pose', '切换奶蛙动作', '切换左侧奶蛙 3D 动作，留空打开动作选择器', ['动作'], '奶蛙', '/pose [钓鱼|喝茶|听歌|伸懒腰|打盹|打滚|游泳|骑车|思考|大笑|庆祝|跟随]'],
  ['film', '等待短片', '等待任务时切到下一部短片，/film zoom 放大或缩小', ['cinema', '短片'], '奶蛙', '/film [zoom]'],
  ['sound', '提示音开关', '开启或静音任务完成时的奶蛙笑声', ['mute', '静音', '声音'], '奶蛙', '/sound'],
  ['theme', '切换外观', '在夜墨与奶油之间切换', ['主题', '外观'], '外观', '/theme'],
  ['hd', '高清像素协议', '切换 Sixel / Kitty / iTerm2 原生高清像素与 Unicode 像素', ['sixel', 'kitty', '高清'], '外观', '/hd'],
  ['tools', '工具详情', '展开或收起工具输出', ['工具'], '外观', '/tools'],
  ['key', '配置服务密钥', '重新输入当前服务 API Key，/key forget 清除本机密钥', ['setup', 'apikey', '密钥'], '设置', '/key [forget]'],
  ['status', '工作台状态', '查看模型、项目、高清协议与当前会话', ['状态'], '设置', '/status'],
  ['help', '操作帮助', '查看全部按键和命令说明', ['帮助'], '设置', '/help'],
  ['exit', '退出工作台', '回到终端', ['quit', '退出'], '设置', '/exit'],
];
export const builtins = definitions.map(([name, title, description, aliases = [], category = '核心', usage = '/' + name]) =>
  ({ name, title, description, aliases, category, usage, label: '/' + name, detail: title + ' · ' + description, value: name }));

export function commandParts(input) {
  const match = /^\/([^\s/]+)(?:\s+([\s\S]*))?$/.exec(input.trim());
  return match && { name: match[1].toLowerCase(), args: (match[2] || '').trim() };
}

export function findCommand(commands, name) {
  return commands.find(c => c.name === name || c.aliases.includes(name));
}

export function filterOptions(items, query) {
  const q = query.trim().toLowerCase();
  if (!q) return items;
  const rank = item => {
    const keys = [item.name, item.label, item.value, ...(item.aliases || [])]
      .filter(Boolean).map(v => v.toLowerCase().replace(/^\//, ''));
    if (keys.includes(q)) return 0;
    if (keys.some(v => v.startsWith(q))) return 1;
    if ([...keys, item.category || '', item.usage || '', item.detail || ''].some(v => v.toLowerCase().includes(q))) return 2;
    return 3;
  };
  return items.map(item => ({ item, rank: rank(item) })).filter(row => row.rank < 3)
    .sort((a, b) => a.rank - b.rank).map(row => row.item);
}

const validName = name => /^[\p{L}][\p{L}\p{N}_-]{0,47}$/u.test(name) &&
  !/^(?:con|prn|aux|nul|(?:com|lpt)[0-9])$/i.test(name);

function parseTemplate(source) {
  let body = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n'), description;
  if (body.startsWith('---\n')) {
    const header = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(body);
    if (!header) throw new Error('YAML 头部缺少结束行 ---');
    const meta = parse(header[1]);
    if (typeof meta?.description === 'string') description = plain(meta.description).trim();
    body = body.slice(header[0].length);
  }
  body = body.trim();
  if (!body) throw new Error('提示词内容为空');
  return { body, description: description || plain(body.split('\n')[0]).slice(0, 100) };
}

export function expandTemplate(command, args) {
  if (command.body.includes('$ARGUMENTS')) return command.body.replaceAll('$ARGUMENTS', () => args);
  return [command.body, args].filter(Boolean).join('\n\n');
}

export class CommandLibrary {
  constructor(cwd, home) {
    this.dirs = { project: join(cwd, '.naiwa', 'commands'), user: join(home, 'commands') };
    this.items = builtins;
  }

  async reload() {
    const items = [...builtins], warnings = [];
    for (const [scope, dir] of Object.entries(this.dirs)) {
      let files;
      try { files = await readdir(dir, { withFileTypes: true }); }
      catch (error) {
        if (error.code !== 'ENOENT') warnings.push(plain(error.message));
        continue;
      }
      for (const file of files.sort((a, b) => a.name.localeCompare(b.name))) {
        if (!file.isFile() || !file.name.endsWith('.md')) continue;
        const name = file.name.slice(0, -3).toLowerCase();
        if (!validName(name) || findCommand(items, name)) continue;
        try {
          const { body, description } = parseTemplate(await readFile(join(dir, file.name), 'utf8'));
          const title = scope === 'project' ? '项目命令' : '个人命令';
          items.push({ name, value: name, label: '/' + name, aliases: [], category: '自定义', usage: '/' + name, title, scope, body, description, detail: title + ' · ' + description });
        } catch (error) { warnings.push(file.name + ' · ' + plain(error.message)); }
      }
    }
    this.items = items;
    return warnings;
  }

  async create(scope, rawName, description, body) {
    const name = rawName.trim().replace(/^\//, '').toLowerCase();
    if (!validName(name)) throw new Error('名称须以字母或汉字开头，可含数字、下划线和短横线，最长 48 个字符。');
    if (findCommand(builtins, name)) throw new Error('该名称已由内置命令使用。');
    const dir = this.dirs[scope];
    if (!dir || !body.trim()) throw new Error('请选择命令目录，并填写提示词。');
    const path = join(dir, name + '.md');
    await mkdir(dir, { recursive: true });
    const contents = '---\ndescription: ' + JSON.stringify(description.trim() || name) + '\n---\n\n' + body.trim() + '\n';
    try { await writeFile(path, contents, { flag: 'wx', mode: 0o600 }); }
    catch (error) {
      if (error.code === 'EEXIST') throw new Error('同名文件已存在，可直接编辑 ' + path);
      throw error;
    }
    await this.reload();
    return { name, path };
  }
}
