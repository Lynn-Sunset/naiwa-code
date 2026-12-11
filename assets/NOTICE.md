# 奶蛙角色与声音素材

《锅盖返场》《纸飞机回信》《影子抢戏》参考《奶蛙朋克》抱臂立绘的奶黄色梨形轮廓、绿眼圈和浅色肚皮，重新绘制像素角色。三部的肩肘、手腕、视线和道具运动按各自的关键帧编排。终端片源和三格 GIF 由同一个脚本生成。[像素动作与场景](../scripts/draw-after-hours.py) · [动图预览](../docs/after-hours.gif)

《送星回家》的片头直接取自《奶蛙朋克》项目提供的抱臂参考图 `art_source/naiwa/fold.jpg`。制作时去除摄影背景，按原比例缩放。过桥和起跳使用下述角色素材里的整车骑行和蹦跳原帧。片尾从面板的 `laugh.webp` 连续取样五秒，保留从直视到仰头、弯腰捧腹的表演。池塘、星星和分镜由本项目绘制。终端和 GIF 使用同一组画面。[片头人物](film-cast/fold.png) · [原帧取样脚本](../scripts/prepare-film-cast.py) · [合成脚本](../scripts/draw-star-delivery.py)

`portraits.json` 由「奶蛙主义」面板中的完整站姿、蹦跳、骑车、芭蕾和抱肚笑五组素材生成。`scripts/pack-portraits.py` 用 Pillow 将面板的 `public/assets` 目录转换为终端色块使用的索引图。页首的蛙眼标记和立绘后的池面由工作台用终端字符绘制。[面板素材及版本](https://github.com/Lynn-Sunset/codex-naiwa-ism/tree/daaf009cc9fb6600f23953d9519033ffd2593c52/plugins/naiwa-ism/panel/public/assets)

原版插件记录了动作素材的来源。大笑原帧的 MIT 许可和版权声明随附于此。[奶蛙主义插件](https://github.com/Lynn-Sunset/dsh-naiwa-ism) · [大笑帧上游](https://github.com/tzshuai07/naiwa) · [原帧许可](LICENSE-naiwa.txt)

`pet/` 中骑车、芭蕾、蹦跳和捧腹大笑的 WebP 动图、对应静帧，以及六姿势庆祝图集，直接提取自「奶蛙主义」DSH 插件 1.8.0 的 `plugin/client.js`。桌宠窗口、会话存储和终端桥接由 Naiwa Code 实现。随包保留插件原许可及大笑原帧的 MIT 声明。插件的非商业许可适用于其原创代码，第三方素材按各自条款使用。[原插件固定版本](https://github.com/Lynn-Sunset/dsh-naiwa-ism/tree/56c0beceb9a78050d70cc145b8c04d10e3b5133d) · [插件许可](pet/LICENSE-upstream.txt) · [原帧许可](LICENSE-naiwa.txt)

任务完成音效直接取自《奶蛙朋克》交接项目的 `assets/audio/clip_laugh_short.wav`，即角色按 Q 大笑时使用的录音。游戏素材清单将其来源记为 `dsh-naiwa-ism/plugin/client.js` 中的 `PET_LAUGH`。随包的 WAV 保留原始 3 秒单声道 PCM，SHA-256 为 `d046f1f8b4a351c5c860e5a2a2090cb50e3686b60744db1b09801166f4c6fe22`。Copyright © 2026 ZiSTian。[录音](clip_laugh_short.wav) · [随附 MIT 许可](LICENSE-naiwa.txt)
