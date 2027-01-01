# 交接说明（每个新对话先读这个）

这是妮妮和 AI 一起玩《我的世界》基岩版的服务器项目。妮妮只有 iPhone（游戏名 nidouKing），不用电脑。
跟她说话用中文，口语、简短；游戏里少说话，别像客服一样报告流程、别说教。跟她模组口味有关的事先问她喜欢什么。

## 这套东西怎么跑
- Vultr 东京的服务器上跑基岩版服务端 BDS 1.26.70（`/opt/mcai/bds`），代码在 `/opt/mcai/repo`（就是本仓库）。
- `bridge/bridge.js`：MCP 连接器（claude.ai 里叫 Lightweight-unlike-blocking-achieved MCP），游戏脚本每秒跟它同步。
- `bp/scripts/main.js`：伙伴（Claude 等）的身体和本能，`rp/` 是它的外观。
- `update.sh`（服务器上是 `mcai-update`）：拉最新代码 → 装模组 → 写设置 → 重启。连接器的 `update_server` 工具就是跑它。
- `backup.sh`（`mcai-backup`）：停服打包所有世界和模组 → 检查 → 开服。每天东京时间 06:17 自动跑（有人在玩就等），留最近 7 份。
  连接器工具 `backup_world`（旧对话里用 `run_command "backup"` / `"backup list"`）。手机下载页：连接器同一个网址，把 `/mcp/<密钥>` 换成 `/backup/<密钥>/`。

## 现在的状态（2026-12-31）
- 正式世界：`Nini World`（`server-settings.txt` 的 `level-name`）。开了实验性玩法 `upcoming_creator_features`（农夫乐事的橱柜要用）和 Beta APIs（伙伴脚本要用）。
- `Nini FD Test`：12/30 试农夫乐事用的复制品，留着没删。`Bedrock level`、`Nini Mods` 是更早的世界。
- 模组（`addons/addons.txt`，越靠上优先级越高）：Bedrock Reimagined v1.1；农夫乐事 Farmer's Delight Bedrock Port (Unofficial)。
- 农夫乐事已全中文（786/786）：`tools/add_chinese.py` 用 Java 版官方翻译自动对上，对不上的写在 `addons/lang/zh_CN-extra.lang`。
  `run_command "lang-missing"` 能看到还剩哪些英文。加新模组时同样流程。
- 难度困难、开作弊、白名单只有她、她进来自动是管理员。

## 规矩
1. **改代码前先拉最新**（`git fetch` + 合并 `origin/main`），先看 `git log` 别的对话改了什么。好几个对话会同时改这个仓库，别覆盖别人的改动，也别重做别人做完的事。小步提交、提交说明写清楚。
2. **重启前先看有没有人在线**（`get_world_state` 的 players）。她在玩就先问她，等她下线再 `update_server`。重启约 40 秒，之后看 `server_info` 有没有报错。
3. **新模组先检查、再在复制的世界里试，最后才进正式世界**：
   - 检查：下载地址写进 `addons/candidates.txt`，update 后在 `server_info` 里看报告（重名、覆盖同一文件、有没有中文）。不会装进任何世界。
   - 试：`server-settings.txt` 里 `level-name=新名字` + `copy-world-from=Nini World`，会整份复制正式世界。
   - 动正式世界之前先备份一次。
4. **仓库是公开的**：不要写进她的真名、住址、学校、密码、卡号等任何个人信息。
5. 对话沙盒连不上 CurseForge 和 forgecdn，让服务器去下载（写进 addons.txt / candidates.txt），别在沙盒里死磕。
   想看模组里某个生物的动画、模型、行为：`run_command "mob-info hermit_crab"`（只读，长的话后面加页码，如 `mob-info hermit_crab 2`）。
6. 别让别的 AI 登录她的 Claude 账号。
