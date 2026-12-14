#!/bin/bash
# 在服务器上运行：有玩家上线时叫醒 AI 大脑，玩家都下线后它们自己结束。不在线时不耗额度。
# 先各自登录一次：  claude   （用 Claude 订阅登录）
#                    codex login   （用 ChatGPT 账号登录，可选）
# 用法：MCP_SECRET=你的密钥 ./run-brains.sh
cd "$(dirname "$0")"
MCP_URL="http://127.0.0.1:8787/mcp/${MCP_SECRET:?set MCP_SECRET}"

# 只需要配置一次
if command -v claude >/dev/null && ! claude mcp list 2>/dev/null | grep -q minecraft; then
  claude mcp add --transport http minecraft "$MCP_URL"
fi
if command -v codex >/dev/null && ! grep -q "mcp_servers.minecraft" ~/.codex/config.toml 2>/dev/null; then
  mkdir -p ~/.codex && printf '\n[mcp_servers.minecraft]\nurl = "%s"\n' "$MCP_URL" >> ~/.codex/config.toml
fi

prompt() { sed "s/{{BOT}}/$1/g" brain-prompt.md; }

while true; do
  # 等有玩家上线
  until curl -s http://127.0.0.1:8787/health | grep -q '"players_online":\["'; do sleep 10; done
  echo "$(date) 有人上线了，叫醒大脑"
  if command -v claude >/dev/null; then
    claude -p "$(prompt Claude)" --allowedTools "mcp__minecraft__*" "Read(./about-nini.md)" "Edit(./about-nini.md)" > logs-claude.txt 2>&1 &
  fi
  if command -v codex >/dev/null && [ -n "$WITH_GPT" ]; then
    codex exec --full-auto "$(prompt GPT)" > logs-gpt.txt 2>&1 &
  fi
  wait
  echo "$(date) 大脑都下线了"
  sleep 30
done
