#!/bin/bash
# 一键安装：基岩版服务器 + AI 伙伴附加包 + 中转程序 + 隧道
# 用法（在服务器上以 root 运行）：
#   curl -fsSL https://raw.githubusercontent.com/KiReNiNi/goutong/main/setup.sh -o /root/setup.sh && bash /root/setup.sh
set -euo pipefail
BDS_URL="${BDS_URL:-https://www.minecraft.net/bedrockdedicatedserver/bin-linux/bedrock-server-1.26.70.3.zip}"
BASE=/opt/mcai
REPO=https://github.com/KiReNiNi/goutong.git
BP_UUID=8e6caa2f-efea-4b3d-919a-5df34c252922
RP_UUID=f4ccf182-53e4-4bd9-b72d-19212593c767
SCRIPT_UUID=bd11ef06-4e69-4324-8021-ecf5ba03d21f
say() { echo -e "\n\033[1;35m==> $*\033[0m"; }

say "1/8 安装需要的软件"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq </dev/null
apt-get install -y -qq unzip curl git nodejs python3 ca-certificates >/dev/null </dev/null
node -v

say "2/8 下载代码"
mkdir -p $BASE
if [ -d $BASE/repo/.git ]; then git -C $BASE/repo pull -q; else git clone -q $REPO $BASE/repo; fi

say "3/8 下载基岩版服务器"
if [ ! -x $BASE/bds/bedrock_server ]; then
  curl -fsSL -A "Mozilla/5.0" -o /tmp/bds.zip "$BDS_URL"
  mkdir -p $BASE/bds && unzip -q -o /tmp/bds.zip -d $BASE/bds && rm /tmp/bds.zip
  chmod +x $BASE/bds/bedrock_server
fi
cd $BASE/bds
sed -i 's/^view-distance=.*/view-distance=12/; s/^server-name=.*/server-name=Nini AI World/; s/^difficulty=.*/difficulty=normal/; s/^allow-list=.*/allow-list=false/; s/^content-log-console-output-enabled=.*/content-log-console-output-enabled=true/' server.properties

say "4/8 第一次启动，生成世界"
if [ ! -f "$BASE/bds/worlds/Bedrock level/level.dat" ]; then
  # give the server its own stdin so it can never read the rest of this script
  (sleep 60 | LD_LIBRARY_PATH=. timeout 45 ./bedrock_server > /tmp/bds-first.log 2>&1 || true)
fi
W="$BASE/bds/worlds/Bedrock level"
[ -f "$W/level.dat" ] || { echo "世界没有生成，看 /tmp/bds-first.log"; exit 1; }
python3 $BASE/repo/tools/nbt_le.py "$W/level.dat"   # 打开 Beta API 实验

say "5/8 安装 AI 伙伴附加包"
rm -rf behavior_packs/aic_bp resource_packs/aic_rp
cp -r $BASE/repo/bp behavior_packs/aic_bp
cp -r $BASE/repo/rp resource_packs/aic_rp
echo "[{\"pack_id\":\"$BP_UUID\",\"version\":[1,2,0]}]" > "$W/world_behavior_packs.json"
echo "[{\"pack_id\":\"$RP_UUID\",\"version\":[1,3,0]}]" > "$W/world_resource_packs.json"
python3 - <<'EOF'
import json
p='/opt/mcai/bds/config/default/permissions.json'; d=json.load(open(p))
for m in ['@minecraft/server-net','@minecraft/server-admin']:
    if m not in d['allowed_modules']: d['allowed_modules'].append(m)
json.dump(d,open(p,'w'),indent=2)
EOF
[ -f $BASE/env ] || cat > $BASE/env <<EOF
GAME_SECRET=$(openssl rand -hex 16)
MCP_SECRET=$(openssl rand -hex 16)
PORT=8787
EOF
. $BASE/env
for id in $BP_UUID $SCRIPT_UUID; do
  mkdir -p config/$id
  cp config/default/permissions.json config/$id/
  echo '{"bridge_url":"http://127.0.0.1:8787"}' > config/$id/variables.json
  echo "{\"game_secret\":\"$GAME_SECRET\"}" > config/$id/secrets.json
done

say "6/8 设置开机自动运行"
cat > $BASE/run-bds.sh <<'EOF'
#!/bin/bash
cd /opt/mcai/bds
rm -f /opt/mcai/console; mkfifo /opt/mcai/console
exec 3<>/opt/mcai/console   # keep the console pipe open so the server never sees EOF
LD_LIBRARY_PATH=. exec ./bedrock_server <&3
EOF
chmod +x $BASE/run-bds.sh
cat > /etc/systemd/system/mcai-bridge.service <<EOF
[Unit]
Description=AI companions bridge
After=network.target
[Service]
EnvironmentFile=$BASE/env
WorkingDirectory=$BASE/repo/bridge
ExecStart=/usr/bin/node bridge.js
Restart=always
[Install]
WantedBy=multi-user.target
EOF
cat > /etc/systemd/system/mcai-bds.service <<EOF
[Unit]
Description=Minecraft Bedrock server
After=network.target mcai-bridge.service
[Service]
ExecStart=$BASE/run-bds.sh
ExecStop=/bin/bash -c 'echo stop > $BASE/console; sleep 8'
Restart=on-failure
[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable -q --now mcai-bridge mcai-bds
command -v ufw >/dev/null && { ufw allow 19132/udp; ufw allow 19132/tcp; } >/dev/null 2>&1 || true  # 新版 BDS 先走 TCP 信令再走 UDP

say "7/8 检查脚本有没有连上（脚本接口版本不对会自动换一个试）"
ok=0
for v in "" 2.13.0-beta 2.14.0-beta 2.12.0-beta 2.15.0-beta; do
  if [ -n "$v" ]; then
    python3 - "$v" <<'EOF'
import json,sys
p='/opt/mcai/bds/behavior_packs/aic_bp/manifest.json'; d=json.load(open(p))
for dep in d['dependencies']:
    if dep.get('module_name')=='@minecraft/server': dep['version']=sys.argv[1]
json.dump(d,open(p,'w'),indent=2)
EOF
    systemctl restart mcai-bds
  fi
  for i in $(seq 1 12); do
    sleep 5
    if curl -s localhost:8787/health | grep -q '"game_connected":true'; then ok=1; break; fi
  done
  [ $ok = 1 ] && break
done
if [ $ok = 1 ]; then
  echo "tickingarea add circle 0 0 0 4 home" > $BASE/console
  echo "AI 伙伴脚本已连上 ✅"
else
  echo "⚠️ 脚本没连上，把下面几行截图给 Claude："; journalctl -u mcai-bds -n 30 --no-pager | grep -iE "error|script" | tail -8
fi

ln -sf $BASE/repo/update.sh /usr/local/bin/mcai-update; chmod +x $BASE/repo/update.sh

say "8/8 开隧道（给 Claude 连接用）"
if ! command -v cloudflared >/dev/null; then
  curl -fsSL -o /tmp/cf.deb https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64.deb
  dpkg -i /tmp/cf.deb >/dev/null </dev/null && rm /tmp/cf.deb
fi
cat > /etc/systemd/system/mcai-tunnel.service <<EOF
[Unit]
Description=Tunnel for AI connectors
After=network.target mcai-bridge.service
[Service]
ExecStart=/usr/bin/cloudflared tunnel --no-autoupdate --url http://127.0.0.1:8787
Restart=always
[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload; systemctl enable -q --now mcai-tunnel
URL=""
for i in $(seq 1 20); do
  sleep 3
  URL=$(journalctl -u mcai-tunnel --no-pager | grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' | tail -1 || true)
  [ -n "$URL" ] && break
done
IP=$(curl -s -4 https://api.ipify.org || hostname -I | awk '{print $1}')

echo
echo "=================== 装好了 ==================="
echo "iPhone 进服：  服务器地址 $IP   端口 19132"
echo "Claude 连接器： ${URL:-（隧道还没好，过一会儿运行 mcai-url 查看）}/mcp/$MCP_SECRET"
echo "=============================================="
cat > /usr/local/bin/mcai-url <<EOF
#!/bin/bash
. $BASE/env
U=\$(journalctl -u mcai-tunnel --no-pager | grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' | tail -1)
echo "iPhone 进服： \$(curl -s -4 https://api.ipify.org)  端口 19132"
echo "Claude 连接器： \$U/mcp/\$MCP_SECRET"
EOF
chmod +x /usr/local/bin/mcai-url
