#!/bin/bash
# 更新 AI 伙伴：拉最新代码 → 换上新的附加包 → 装模组 → 重启。服务器上运行 mcai-update 即可。
# 结果写进 /opt/mcai/status.txt，AI 用 get_world_state 能看到（server_info）。
set -e
BASE=/opt/mcai
STATUS=$BASE/status.txt
ln -sf $BASE/repo/update.sh /usr/local/bin/mcai-update
git -C $BASE/repo fetch -q origin && git -C $BASE/repo reset -q --hard origin/main
chmod +x $BASE/repo/update.sh
cd $BASE/bds
{ echo "update started $(date '+%F %T')"; echo "repo $(git -C $BASE/repo log --oneline -1)"; } > $STATUS
rm -rf behavior_packs/aic_bp resource_packs/aic_rp
cp -r $BASE/repo/bp behavior_packs/aic_bp
cp -r $BASE/repo/rp resource_packs/aic_rp
command -v ufw >/dev/null && { ufw allow 19132/udp; ufw allow 19132/tcp; } >/dev/null 2>&1 || true
# apply server-settings.txt to server.properties
while IFS='=' read -r k v; do
  [[ -z "$k" || "$k" == \#* ]] && continue
  if grep -q "^$k=" server.properties; then sed -i "s|^$k=.*|$k=$v|" server.properties; else echo "$k=$v" >> server.properties; fi
done < $BASE/repo/server-settings.txt

# which world: level-name in server.properties. A new world starts from the old world's level.dat
# (keeps the Beta-API experiment the companion needs) but has no terrain yet, so it generates fresh with the add-ons.
LEVEL=$(grep '^level-name=' server.properties | cut -d= -f2-)
W="$BASE/bds/worlds/$LEVEL"
OLD="$BASE/bds/worlds/Bedrock level"
# a world folder the server made on its own (not by this script) is thrown away and made again here
if [ "$W" != "$OLD" ] && [ -d "$W" ] && [ ! -f "$W/.mcai_created" ]; then
  rm -rf "$W"; echo "removed world '$LEVEL' that the server made without the add-ons" >> $STATUS
fi
mkdir -p "$W"
if [ ! -f "$W/level.dat" ] && [ -f "$OLD/level.dat" ]; then
  cp "$OLD/level.dat" "$W/level.dat"
  touch "$W/.mcai_created"
  echo "new world '$LEVEL' created from old level.dat" >> $STATUS
fi
python3 $BASE/repo/tools/nbt_le.py "$W/level.dat" >/dev/null 2>&1 || true
echo "world: $LEVEL" >> $STATUS
python3 $BASE/repo/tools/install_addons.py $BASE/repo $BASE/bds "$W" >> $STATUS 2>&1 || echo "install_addons failed" >> $STATUS

# hard restart (the console pipe doesn't take "stop", and a leftover process can keep the port)
systemctl stop mcai-bds || true
pkill -9 -f bedrock_server || true
sleep 3
systemctl restart mcai-bridge
START=$(date '+%F %T')
systemctl start mcai-bds
echo "更新好了 ✅"

# after start: wait for the companion script, keep spawn loaded, record version and pack errors
ok=no
for i in $(seq 1 36); do
  sleep 5
  if curl -s localhost:8787/health | grep -q '"game_connected":true'; then ok=yes; break; fi
done
[ $ok = yes ] && echo "tickingarea add circle 0 0 0 4 home" > $BASE/console || true
{
  echo "server started $START, companion script connected: $ok"
  journalctl -u mcai-bds --since "$START" --no-pager | grep -m1 -i "version" || true
  echo "--- pack / script errors since start (max 25) ---"
  journalctl -u mcai-bds --since "$START" --no-pager | grep -iE "error|fail|unable|invalid|missing|not found" | grep -v "^--" | tail -25 || true
  echo "update finished $(date '+%F %T')"
} >> $STATUS
