# 基岩版 AI 伙伴（原型 0.2）

让 Claude / GPT / Grok 各自在基岩版服务器里控制一个伙伴角色。玩家用 iPhone 国际版进服，附加包自动下载。

## 结构

- `bp/`：行为包。伙伴 `aic:companion`（27 格背包）、隐形路标 `aic:waypoint`、脚本 `scripts/main.js`
- `rp/`：资源包。伙伴暂用史蒂夫外形；路标是空模型（看不见）
- `bridge/bridge.js`：中转程序（Node，无依赖）。`/game/sync` 给游戏，`/mcp/<密钥>` 给 AI，`/health` 看谁在线
- `brain/`：让 Claude Code / Codex 在有玩家上线时自动来玩的脚本和提示词
- `test/`：模拟世界测试（`node test/run.mjs`）

## 伙伴的两层

**本能（脚本，一直在跑，不耗 AI 额度）**
- 在玩家旁边出生时默认跟随玩家
- 不主动找怪打：怪打了玩家（24 格内）才去帮忙，怪贴身打它才还手，怪跑远就不追；喊“Claude 打”也会打。不打玩家和村民
- 喊“Claude 钓鱼 / 别钓了”：自己做鱼竿、去 32 格内的水边钓，玩家走远也留在那儿钓
- 血量低于 12/40 撤退回玩家身边；不打架时慢慢回血
- 地上的东西一概不自己捡（怪物掉落、玩家丢掉的都不碰）；只收自己挖矿、砍树、收菜、打猎掉的
- 喊“Claude 给你”（或 AI 调 pick_up 不写 item）：只收刚丢到它身边的那一把；要捡别的得点名，或喊“Claude 捡”
- 叫停（stop）之后一直待在原地，直到叫它跟上；挨打或玩家挨打还是会还手
- 给它穿护甲：手里拿着护甲点它直接穿上；空手潜行点它（或喊“Claude 装备栏”）打开装备栏，能穿能脱
- 手里拿着方块/桶点到它，它会让开，不弹页面；玩家在坑里干活时它在外面等，不往里跳
- 游戏内喊话：“Claude 过来 / 停 / 打”，不用等 AI

**大脑（AI，通过 MCP 工具）**
get_world_state、wait_for_event、spawn_companion、say、go_to、follow_player、stop、mine_block、place_block、attack、give_item、scan_area、craft（不用工作台直接合成木板、木棍、工具、火把、面包、床等）、cook（背包里有熔炉和燃料就能烤肉、烧矿）、equip/unequip（穿盔甲、拿武器，伤害和防御会变）、eat/drink（吃东西、喝药水回血；受伤时会自己吃、快死时自己喝治疗药水）、chest（往箱子里放、拿东西）、till/plant/harvest（锄地、播种、收割并补种）
每个工具传 `bot`（Claude / GPT / Grok）。`wait_for_event` 会一直等到有事发生（聊天、有人进出、开打、受伤、卡住），AI 不用一直轮询，省额度。

## 真服务器测试结果（BDS 1.26.70，2026-12-14）

通过：脚本加载与联网、出生（防摔）、走路（包括 30 多格爬坡）、扫描方块、砍树捡掉落、放方块、超距拒绝、两个 AI 同时在线、主动打怪、被打还手、低血撤退、回血、事件通知、重启后找回伙伴。

踩过的坑（已修）：
- 给路标加隐身效果 → 伙伴看不见目标，不走。改成空模型
- 生物一次只能寻路约 16 格 → 长路自动拆成每段 14 格
- AI 给的高度常不准 → 自动挪到那一列最近的地面
- 走不到 → 5 秒不动就报“卡住”（离目标 4 格内算到达）

还没测（需要真人玩家进服）：跟随玩家、游戏内聊天、伙伴外形显示、AI 大脑长时间运行。

## 部署（Linux 服务器）

1. 安装 BDS；把 `bp`、`rp` 放进 behavior_packs / resource_packs，在世界的 world_behavior_packs.json / world_resource_packs.json 里启用
2. 世界要开 **Beta API** 实验（level.dat 里 experiments.gametest=1）
3. `config/default/permissions.json` 加上 `@minecraft/server-net`
4. 在 `config/8e6caa2f-efea-4b3d-919a-5df34c252922/` 放 `permissions.json`（复制 default 的）、`variables.json`（`{"bridge_url":"http://127.0.0.1:8787"}`）、`secrets.json`（`{"game_secret":"随机字符"}`）。注意：这个文件夹一旦存在，就必须有 permissions.json，否则脚本模块全被禁用
5. `GAME_SECRET=同上 MCP_SECRET=另一串随机字符 node bridge/bridge.js`
6. 想在 App 里用：`cloudflared tunnel --url http://127.0.0.1:8787`，把 `https://…/mcp/<MCP_SECRET>` 加成自定义连接器
7. 想让 AI 自己玩：服务器上登录 `claude`（和可选的 `codex login`），`MCP_SECRET=… ./brain/run-brains.sh`
8. 开放 UDP 19132，iPhone 国际版用 IP 加入

注意：`@minecraft/server` 用的是测试版 `2.13.0-beta`（为了读聊天），它和游戏版本绑定，服务器升级后可能要改这个版本号。

## 模组（附加包）

- 在 `addons/addons.txt` 里一行写一个 .mcaddon/.mcpack 的下载地址（越靠上优先级越高），然后运行 `mcai-update`
- 服务器会自己下载、拆包、装好，并在世界里启用；删掉一行再更新就卸掉
- 换世界：改 `server-settings.txt` 里的 `level-name`。新世界沿用旧世界的 level.dat（保留 Beta API 实验），地形重新生成
- 每次更新的结果（装了哪些包、服务器版本、报错）写在 `/opt/mcai/status.txt`，AI 调 `get_world_state` 能在 `server_info` 里看到
