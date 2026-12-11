# Naiwa Code

Naiwa Code 是一个中文优先的全屏终端编程助手。奶蛙工作台使用 DeepSeek Harness 在选定的项目中搜索和编辑文件、运行测试、恢复会话。SDK 和运行时均锁定为 `0.2.2-rc.5`。[对应版本的官方源码](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.2.2-rc.5)

![夜墨工作台的起始页](docs/tui-ink.png)

## 通过 npm 安装

需要 Node.js 24.9.0 或更高版本。包发布到公共 npm 后，可以在任意项目目录直接启动工作台。

```sh
npx --yes naiwa-code@latest
```

经常使用可以全局安装一次。以后在要处理的项目目录运行 `naiwa-code` 即可。

```sh
npm install --global naiwa-code
naiwa-code
```

如果手上已有 `.tgz` 安装包，在文件所在目录执行以下命令，然后切到自己的项目目录运行 `naiwa-code`。npm 首次安装需要下载适合当前平台的依赖。

```sh
npm install --global ./naiwa-code-0.7.0.tgz
```

默认使用 DeepSeek。启动时会读取 `DEEPSEEK_API_KEY`，也可以在提示处隐藏输入自己的密钥，或直接回车浏览工作台。用 `naiwa-code --cwd "/path/to/project"` 指定项目。

### 使用自己的 OpenAI API 密钥

在项目目录运行以下命令，在隐藏输入提示中粘贴自己的 OpenAI API 密钥。之后也可以直接通过 `OPENAI_API_KEY` 提供密钥，运行 `naiwa-code --model openai`。模型调用计入该密钥所属的 OpenAI API 账户。[OpenAI 密钥管理](https://platform.openai.com/api-keys)

```sh
naiwa-code --model openai --setup
```

在工作台输入 `/model openai` 即可从 DeepSeek 切到 GPT-5.4 mini。输入 `/model` 后搜索 OpenAI 可查看此版本 Harness 的模型目录，也可直接输入 `/model openai/gpt-5.4`。实际可调用的模型取决于账户权限。`/model flash` 切回 DeepSeek。切换后的下一轮会将已有会话上下文发送给所选服务。想从空白对话开始，可先运行 `/new`。

OpenAI 默认连接 `https://api.openai.com/v1/responses`。如果使用兼容服务，可将 `OPENAI_BASE_URL` 设置成该服务的 API 根地址（例如以 `/v1` 结尾），并提供它自己的密钥。Windows 可选择为官方端点分别加密保存两家的密钥，`naiwa-code --model openai --forget-key` 清除已保存的 OpenAI 密钥。macOS 和 Linux 可通过环境变量在下次启动时继续使用。[OpenAI Responses API](https://developers.openai.com/api/reference/resources/responses/methods/create)

如果 Windows PowerShell 的脚本执行策略拦截命令，可以用 `npm.cmd`、`npx.cmd` 和 `naiwa-code.cmd`。聊天历史和外观设置保存在使用者自己的 `.naiwa-code` 目录。

## Windows 便携版

**Windows 10/11 x64** 可以使用 `Naiwa-Code-0.7.0-windows-x64.zip`。右键选择「全部解压」，双击 `naiwa-code.cmd`，粘贴项目文件夹路径。直接回车可以先浏览界面，再用 `/model openai` 切换服务。压缩包自带 Node.js、npm、Windows 原生依赖和完整 Harness 运行时。Git 和各项目的其他构建工具使用本机安装的版本。

启动时隐藏输入密钥，工作台内用圆点遮蔽输入。使用官方端点时，可选 `y` 将密钥加密保存到当前 Windows 账户。对应的环境变量 `DEEPSEEK_API_KEY` 或 `OPENAI_API_KEY` 优先。在解压目录运行 `.\naiwa-code.cmd --model openai --setup` 可重新配置 OpenAI 密钥，改用 `--forget-key` 可删除该服务已保存的密钥。将 `openai` 换成 `flash` 即可管理 DeepSeek 密钥。[创建自己的 DeepSeek API Key](https://platform.deepseek.com/api_keys)

## 从源码在 Windows 启动

使用 Node.js 24.9 或更高版本。在本目录首次安装时运行 `npm.cmd ci`。如果当前终端已配置 `DEEPSEEK_API_KEY`，可以直接启动。在新终端，也可用以下命令以隐藏输入的方式为当前进程设置密钥。

```powershell
$env:DEEPSEEK_API_KEY = [System.Net.NetworkCredential]::new('', (Read-Host 'DeepSeek API Key' -AsSecureString)).Password
```

在本目录打开 PowerShell，用 `--cwd` 指向要处理的项目。省略时使用启动命令所在的工作目录。

```powershell
.\naiwa-code.cmd --cwd 'C:\path\to\project'
```

进入工作台后，在底部输入任务，例如「找到项目的测试入口，运行一项现有测试，告诉我结果」。也可以按 Tab 在三个起点中选择，按 Enter 把任务填入输入区，修改后再发送。

## 斜杠菜单

在输入区开头键入 `/`，继续输入英文命令名或中文关键词即可筛选。↑ ↓ 选择，Enter 执行，Tab 将命令补全并留出参数位置。Esc 收起菜单。在模型和会话选择器中可以继续打字筛选，Esc 返回对话。这套操作借鉴了 Claude Code 的 `/model` 和 `/resume`。[Claude Code 命令说明](https://code.claude.com/docs/en/commands)

![奶油主题中的斜杠菜单](docs/tui-slash.png)

| 命令 | 用法 |
| --- | --- |
| `/model` | 选择 DeepSeek 或 OpenAI 模型。可输入 `/model pro`、`/model flash`、`/model openai` 或 `/model openai/gpt-5.4-mini`。下一轮生效，保留当前会话 ID 和上下文 |
| `/resume`、`/sessions` | 按最近活动列出当前项目的会话。用标题、关键词或 ID 筛选，Enter 恢复消息与工具记录。也可输入 `/resume 登录重构` 或完整 ID |
| `/cd [目录]`、`/pwd` | 浏览子目录和最近访问的目录，或直接粘贴地址。`/pwd` 显示完整路径 |
| `/diff [文件名]` | 查看最近一轮的文件增删、行数和逐行差异。可用文件名或部分路径筛选 |
| `/new [名称]`、`/rename <名称>` | 新开独立对话，或为正在使用的会话命名。未命名时，选择器会用首条用户消息作为标题 |
| `/session`、`/status` | 查看标题和完整会话 ID。`/status` 还显示模型和工作目录 |
| `/commands` | 创建项目命令或个人命令，查看模板，重新加载磁盘上的修改 |
| `/pet` | 打开奶蛙桌宠。`/pet link` 显示本次连接的本机地址，`/pet off` 断开桌宠 |
| `/compact`、`/plan`、`/goal` | 使用 Harness 原生的上下文压缩、计划和目标功能。`/plan off` 退出计划模式 |
| `/permission <模式>` | 调整当前会话权限，例如 `/permission read-only` |
| `/theme`、`/tools`、`/help`、`/exit` | 切换外观、展开工具输出、显示帮助或退出 |

例如，在现有会话输入 `/rename 登录重构` 和 `/model pro`，再用 `/new 发布检查` 独立处理另一件事。输入 `/resume 登录重构` 会回到原来的会话和模型。已命名的会话和有对话记录的会话都能在下次启动时找到。

### 导航到指定目录

直接在工作台输入 `/cd "D:\代码\奶蛙 项目"`，或单独输入 `/cd`，粘贴目录地址后按 Enter。路径可以包含中文和空格。输入 `/cd src` 进入子目录，`/cd ..` 返回上一级，`/cd -` 回到上一个目录，`/cd ~` 进入用户主目录。

在目录选择器中输入部分名称，例如 `sr`，用 ↑ ↓ 选择，按 Tab 展开该目录，Enter 切换。也可直接在 `/cd sr` 后按 Tab 补全。最近访问的目录会保存在外观设置文件中，供下次启动使用。

侧栏以 `项目 › src › tui` 显示当前位置，`/pwd` 显示完整地址。后续的相对路径搜索、文件读写和新执行的终端命令都使用这个目录。新建会话从当前位置开始，恢复旧会话时回到它上次所在的位置。切到项目外后，侧栏会提示默认写入范围，`/status` 可查看完整项目路径，写入仍由 Harness 的会话权限决定。

### 引用文件和审阅改动

在任务里输入 `请解释 @hello`，用 ↑ ↓ 预览匹配文件的开头。Tab 或 Enter 把相对当前目录的路径插入草稿，含空格的路径会自动加引号。可以继续编辑或再引用一个文件，最后按 Enter 发送。选择和预览均在本机完成，需要正文时由 Harness 调用读取工具。

输入 `/diff`，选中文件按 Enter 查看带行号范围的差异，绿色 `+` 表示增加，红色 `-` 表示删除。PgUp / PgDn 翻页，Esc 回到文件列表。在 Git 项目里，同一文件可以分别列在「本轮」「轮前 · 已暂存」「轮前 · 未暂存」中。普通目录按回合开始、结束时的文件内容比较。「本轮」包括这段时间内其他编辑器保存的改动。

每个会话在项目归档中保存最近一轮的审阅结果，恢复会话后可继续查看。Git 使用仓库根目录并遵循忽略规则。普通目录从回合开始时的工作目录扫描，跳过依赖、缓存和常见构建目录。每次快照最多读取 800 个文件，超过 512 KiB 的文件及二进制文件显示变更摘要。预览或扫描达到上限时，工作台会提示。

### 自定义提示词

在 `/commands` 选择「创建项目命令」或「创建个人命令」，依次填写名称、说明和提示词。项目命令保存在启动项目的 `.naiwa/commands/`，个人命令保存在 `NAIWA_HOME/commands/`，默认是用户目录下的 `.naiwa-code/commands/`。同名时优先使用内置命令，其次是项目命令，再次是个人命令。

也可以直接创建 `.naiwa/commands/review.md`，写入以下内容，再运行 `/commands reload`。

```markdown
---
description: 审阅指定文件的改动
---
审阅 $ARGUMENTS 的改动，列出行为风险和缺少的测试，并给出文件位置。
```

输入 `/review src/auth.ts` 即可将文件名代入这条提示词。模板可以包含多个 `$ARGUMENTS`。省略占位符时，输入的参数会追加到正文。命令名支持中文，例如 `/审阅`。

## 工作台操作

| 操作 | 按键或命令 |
| --- | --- |
| 发送任务、输入换行 | Enter 发送，Ctrl+J 换行。支持多行粘贴的终端会把粘贴内容留在输入区 |
| 编辑任务 | ← → 按字符移动，↑ ↓ 移动到相邻行或调出历史任务 |
| 追加任务 | 在当前回合运行时输入文字并按 Enter。输入区显示排队数量，任务按提交顺序在原会话执行 |
| 停止当前回合 | 在任务输入区按 Esc。队列接着执行，会话历史保留。文件或命令菜单打开时，Esc 先收起菜单。授权窗口中的 Esc 拒绝本次操作，Ctrl+C 退出工作台 |
| 引用文件 | 输入空格和 @，用 ↑ ↓ 预览，Tab 或 Enter 插入选中路径 |
| 翻看对话、长问题或授权原因 | PgUp / PgDn、鼠标滚轮；End 回到最新 |
| 放大或缩小等待短片 | 任务运行时按 F3。放大时仍可查看工作记录、排队或停止当前任务 |
| 换一部短片 | 播放中按 F5，直接从下一部的开头看起 |
| 打开奶蛙桌宠 | F6，主任务运行中也能打开 |
| 展开或收起工具输出 | F4。文件读取显示带行号的内容，执行失败会自动显示原因 |
| 切换夜墨和奶油 | F2 或 `/theme`。选择保存在 `NAIWA_HOME` 下的 `appearance.json`，默认位置为用户目录的 `.naiwa-code` |
| 打开或关闭帮助 | F1、`/help` 或 Esc |
| 打开命令菜单 | `/` 筛选命令，↑ ↓ 选择，Tab 补全，Enter 执行，Esc 收起 |

工作台开启了鼠标上报，滚轮在记录、授权提示和差异查看里都能翻页，上翻后标题右侧会显示「↑ 上翻记录」。按住 Shift 拖动可以像以前一样选中文字；如果更习惯终端原生的拖动选择，启动前设置 `$env:NAIWA_MOUSE = '0'` 即可关闭滚轮。

夜墨使用深池绿底色和奶黄标题，奶油使用暖白底色和深绿正文。奶蛙待命时站在池边，等待授权时跳芭蕾，完成后抱肚笑。窄窗口的页首保留蛙眼标记。菜单用短箭头标出当前项，文件差异保留 `+` 和 `-` 标记。`NO_COLOR=1` 可使用单色界面。[奶油主题](docs/tui-cream.png) · [窄屏工作记录](docs/tui-compact.png) · [角色素材来源](assets/NOTICE.md)

### 奶蛙桌宠

从 0.7.0 起，在全屏工作台按 **F6** 或输入 `/pet`，奶蛙会在默认浏览器里打开。点右上角「桌面置顶」，就能把它放在终端或编辑器旁边。桌面版 Chrome 和 Edge 支持置顶，其他浏览器可以点「独立小窗」。工作台和桌宠在同一台电脑上运行。[浏览器置顶功能说明](https://developer.chrome.com/docs/web-platform/document-picture-in-picture)

![示例项目中，骑车的奶蛙在独立聊天里解读搜索测试结果](docs/pet-window.png)

- **看进度** 显示当前任务与最近 12 条工具记录。点一条可以展开工作台实际收到的输出。查看记录无需调用模型，点「让奶蛙解读进度」才会发起模型请求。
- **和奶蛙聊** 点奶蛙或直接输入问题。桌宠使用主会话所选的 DeepSeek 或 OpenAI 模型和你自己的密钥。选择支持图片的模型后，可以粘贴截图或点「添加图片」，每张最多 4 MB。聊天和解读进度的用量计入你的 API 账户。
- **转达主会话** 在回复下点「转达这条建议」，或输入「把刚才的建议转达给主会话」。看到原文后可以编辑，点「确认转达」才会送出。也可以自己写一条。主会话空闲时立即接收，忙时按顺序排队。终端里的草稿会保留。
- **陪伴动作** 点「只看奶蛙」收起面板，小窗里只留下奶蛙和任务状态。再点奶蛙就能聊天。可以在池边拖动它换位置，也可以在展开时选骑车、芭蕾、蹦跳或捧腹大笑。「跟随任务」会自动换动作。点奶蛙会播放《奶蛙朋克》笑声，点声音按钮可以静音。

桌宠聊天和图片按项目、主会话保存在本机。切到 `/new` 会打开空白桌宠对话，用 `/resume` 回到原会话时可以接着聊。浏览器只连接本机工作台，模型请求由终端发起。退出工作台或运行 `/pet off` 会关闭这次连接。

### 等待时的奶蛙小剧场

任务运行时，宽窗口会自动加宽左侧放映区，右侧继续显示工作记录。按 F3 可以再放大一级。三部新片各 8 秒，下图从左到右同步播放，终端里每次放映一部。[查看默认放映大小](docs/tui-film.png)

![三格动图，奶蛙敲锅接盖、放飞纸飞机、与手影兔同台](docs/after-hours.gif)

- **《锅盖返场》** 奶蛙拿筷子在两口锅上打拍子。双手一记重击，锅盖翻了一圈，它伸出一只手抓住盖钮。
- **《纸飞机回信》** 天台上，奶蛙压好折痕，收肘、甩腕。纸飞机绕过落日，回来扣在它头上。
- **《影子抢戏》** 奶蛙对着台灯用手指捏出一只兔子。它放下双手，幕上的兔子却自己向观众鞠了一躬。

三部之后接着放映原来的 20 秒短片《送星回家》，四部共 44 秒。按 F5 换片，Enter 追加任务，Esc 停止本轮。回答问题或授权时放映暂停，本次启动中的下一项任务会续播。下次打开工作台，首部短片按顺序轮换。设 `NAIWA_REDUCE_MOTION=1` 可停在静帧，仍可手动换片。[观看《送星回家》](docs/star-delivery.gif)

交互终端默认在每项任务成功完成时播放一次《奶蛙朋克》的 3 秒笑声。连续完成的任务按顺序播放，播放期间可以继续输入。启动前设置 `$env:NAIWA_SOUND = '0'` 即可静音。管道或脚本默认静音，可设 `NAIWA_SOUND=1` 开启。Windows 使用系统 WAV 播放器，macOS 使用 afplay，Linux 需要 pw-play、paplay 或 aplay 之一。[试听原声](assets/clip_laugh_short.wav)

## 单次任务与恢复会话

以下命令均从 Naiwa Code 安装目录运行。恢复时填写终端显示的完整 `session-…`，并使用相同的项目目录。

```powershell
.\naiwa-code.cmd --cwd 'C:\path\to\project' '解释这个项目的启动流程'
.\naiwa-code.cmd --cwd 'C:\path\to\project' --resume 'session-…' '给刚才讨论的函数加一个测试'
```

带任务参数或通过 UTF-8 标准输入传入任务时，最终回复写到标准输出，工具调用、诊断和会话 ID 写到标准错误，可单独重定向回复。`--plain` 启用逐行交互。在其他平台可用 `node ./bin/naiwa-code.mjs` 替换 Windows 启动器。运行 `--help` 查看全部选项。

## 模型、权限与会话数据

- 首次使用的模型为 `deepseek-flash`。此版本 Harness 的模型目录将它标为 DeepSeek-V4.1-Flash，实际服务快照由提供方决定。`/model` 会记住当前项目的选择。启动时依次采用 `--model`、`NAIWA_MODEL`、恢复会话时该会话的模型、项目设置和首次默认值。工作台内用 `/resume` 切换时使用目标会话的模型。[该版本的模型目录](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/llm/llm-deepseek/src/models.ts)
- 默认连接 DeepSeek 官方 API。要使用兼容的服务，可将 `DEEPSEEK_BASE_URL` 设为其 Messages API 根地址。请求会使用配置的密钥。
- 使用 Harness 的 `sdk` 配置。默认 `workspace-write` 允许项目内编辑。额外授权会显示工具、理由和可用的调用目标，默认选中「拒绝」。可以用方向键选「仅允许本次」再按 Enter，或按 Y 单次批准。Esc 拒绝。无交互终端时自动拒绝额外授权。
- 在 Windows 的默认工作区沙箱内，如果 Node 的测试运行器报告 `spawn EPERM`，可用同一权限运行单进程测试，例如 `node --test --experimental-test-isolation=none greeting.test.cjs`。将文件名换成项目的测试文件。
- 会话按项目的绝对路径保存在用户目录的 `.naiwa-code/projects` 下，可用 `NAIWA_HOME` 指定其他存储目录。恢复会话时也应使用原来的存储目录。

## 开发与验证

打开新工作台后可立即输入，Harness 会在后台连接。单次运行 `/status`、`/help` 等本地命令时，新的空会话无需启动后台进程。首个任务会等连接就绪，准备阶段可按 Esc 撤回，随后继续输入。Git 项目的轮前快照批量读取暂存区和提交中的文件，`/diff` 分别显示轮前已暂存、轮前未暂存和本轮改动。

`bin/naiwa-code.mjs` 启动工作台，`src/commands.mjs` 加载命令，`src/dispatch.mjs` 处理命令操作。`src/runtime.mjs` 在切换模型时通过官方 SDK 恢复同一会话，`src/session-history.mjs` 用官方 JSONL 读取器恢复历史。`src/tui/` 负责键盘、布局和角色绘制，`src/terminal.mjs` 处理逐行交互和授权协议。`config/naiwa.patch.yml` 定义系统提示。[官方 SDK 说明](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/sdk/client/README.zh.md)

在本目录运行 `npm.cmd test`。集成测试用临时凭据和本机回环服务驱动真实 Harness，验证文件编辑、项目测试、跨进程会话恢复，以及主任务运行中桌宠读图、查询工具记录和转达消息。伪终端测试还检查切换模型后的请求参数、切换会话前后的历史隔离、自定义命令、工具授权和退出时的屏幕恢复。终端截图取自伪终端缓冲区，桌宠截图取自浏览器中的示例项目。

在 Windows x64 构建发布包时运行 `python scripts/package-release.py`，使用 Python 3.12 或以上版本。脚本核对官方 Node.js 压缩包摘要、从锁文件安装生产依赖，并在 `dist/` 下生成便携 ZIP、npm 安装包和 SHA-256 校验文件。

单独构建 npm 包可以在项目根目录运行 `npm pack`。生成的 `.tgz` 包含 CLI、奶蛙资源和锁定依赖版本的 `npm-shrinkwrap.json`。维护者可用 `npm publish --dry-run ./naiwa-code-0.7.0.tgz` 核对包内容。准备正式发布时，登录自己的 npm 账号，然后运行 `npm publish ./naiwa-code-0.7.0.tgz --access public` 并按提示完成验证。
