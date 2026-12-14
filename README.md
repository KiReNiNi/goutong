# 基岩版 AI 伙伴（原型 0.1）

让 Claude / GPT / Grok 各自在基岩版服务器里控制一个伙伴角色。妮妮用 iPhone 国际版进服即可，附加包会自动下载。

## 结构

- `bp/`：行为包。伙伴生物 `aic:companion`（有 27 格背包）、隐形路标 `aic:waypoint`、脚本 `scripts/main.js`（每秒把世界状态发给桥接程序，并取回 AI 的指令）
- `rp/`：资源包。伙伴暂时用原版史蒂夫的外形，以后可以换成任何模型
- `bridge/bridge.js`：桥接程序（Node，无依赖）。`/game/sync` 给游戏用，`/mcp/<密钥>` 给 AI 的连接器用
- `test/`：用模拟世界跑完整链路的测试（`node test/run.mjs`）

## AI 能用的工具

get_world_state、spawn_companion、say、go_to、follow_player、stop、mine_block、place_block、attack、give_item、scan_area
每个工具都要传 `bot`（Claude / GPT / Grok），各控制各的伙伴。

## 部署到服务器（Linux）

1. 安装基岩版专用服务器（BDS），把 `bp`、`rp` 放进世界的 behavior_packs / resource_packs，并在世界里启用
2. 世界要打开实验性玩法 **Beta APIs**（server-net 还是测试版模块）
3. `config/default/permissions.json` 的 allowed_modules 加上 `@minecraft/server-net` 和 `@minecraft/server-admin`
4. `config/8e6caa2f-efea-4b3d-919a-5df34c252922/variables.json` 写 `{"bridge_url":"http://127.0.0.1:8787"}`，同目录的 `secrets.json` 写 `{"game_secret":"一串随机字符"}`
5. 启动桥接：`GAME_SECRET=同上 MCP_SECRET=另一串随机字符 node bridge/bridge.js`
6. 开隧道：`cloudflared tunnel --url http://127.0.0.1:8787`，得到的 `https://xxx.trycloudflare.com/mcp/<MCP_SECRET>` 加到 Claude / ChatGPT / Grok 的自定义连接器里
7. 服务器开放 UDP 19132，iPhone 国际版用 IP 加入

## 已验证 / 未验证

已在模拟世界里验证（22 项全部通过）：MCP 协议、多个 AI 同时控制、走路、找树、砍树捡掉落物、放方块、跟随、给物品、打僵尸、聊天、出错提示。

还没在真游戏里验证（这台机器连不上 Minecraft 官网，下载不了 BDS）：
- 伙伴靠“追隐形路标”来寻路，这个技巧在真游戏里灵不灵
- 脚本模块版本号要跟服务器版本对上（manifest 里的 1.17.0 / 1.0.0-beta 可能要调）
- 伙伴的外形能不能正常显示
