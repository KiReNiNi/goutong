#!/bin/bash
# 更新 AI 伙伴：拉最新代码 → 换上新的附加包 → 装模组 → 重启。服务器上运行 mcai-update 即可。
# 结果写进 /opt/mcai/status.txt，AI 用 get_world_state 能看到（server_info）。
set -e
BASE=/opt/mcai
STATUS=$BASE/status.txt
ln -sf $BASE/repo/update.sh /usr/local/bin/mcai-update
git -C $BASE/repo fetch -q origin && git -C $BASE/repo reset -q --hard origin/main
chmod +x $BASE/repo/update.sh $BASE/repo/backup.sh
ln -sf $BASE/repo/backup.sh /usr/local/bin/mcai-backup
# bash keeps running the old copy of this file after the reset above; switch to the new one
if [ "$MCAI_REEXEC" != 1 ]; then MCAI_REEXEC=1 exec bash $BASE/repo/update.sh; fi
# daily world backup at 06:17 Tokyo time (waits if someone is playing), keeps the last 7
cat > /etc/systemd/system/mcai-backup.service <<'UNIT'
[Unit]
Description=Back up the Minecraft world
[Service]
Type=oneshot
ExecStart=/usr/local/bin/mcai-backup --auto
UNIT
cat > /etc/systemd/system/mcai-backup.timer <<'UNIT'
[Unit]
Description=Daily Minecraft world backup
[Timer]
OnCalendar=*-*-* 06:17:00 Asia/Tokyo
Persistent=true
[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload; systemctl enable -q --now mcai-backup.timer || true
cd $BASE/bds
{ echo "update started $(date '+%F %T')"; echo "repo $(git -C $BASE/repo log --oneline -1)"; } > $STATUS
rm -rf behavior_packs/aic_bp resource_packs/aic_rp
cp -r $BASE/repo/bp behavior_packs/aic_bp
cp -r $BASE/repo/rp resource_packs/aic_rp
command -v ufw >/dev/null && { ufw allow 19132/udp; ufw allow 19132/tcp; } >/dev/null 2>&1 || true
# apply server-settings.txt to server.properties
while IFS='=' read -r k v; do
  [[ -z "$k" || "$k" == \#* ]] && continue
  [[ "$k" == copy-world-from || "$k" == world-experiments ]] && continue   # ours, not BDS settings
  if grep -q "^$k=" server.properties; then sed -i "s|^$k=.*|$k=$v|" server.properties; else echo "$k=$v" >> server.properties; fi
done < $BASE/repo/server-settings.txt

# which world: level-name in server.properties. A new world starts from the old world's level.dat
# (keeps the Beta-API experiment the companion needs) but has no terrain yet, so it generates fresh with the add-ons.
LEVEL=$(grep '^level-name=' server.properties | cut -d= -f2-)
W="$BASE/bds/worlds/$LEVEL"
OLD="$BASE/bds/worlds/Bedrock level"
setting() { grep "^$1=" $BASE/repo/server-settings.txt | tail -1 | cut -d= -f2-; }
# a test world that doesn't exist yet can start as a full copy of another world (terrain, houses, chests, everything)
FROM=$(setting copy-world-from)
if [ -n "$FROM" ] && [ ! -f "$W/level.dat" ] && [ -f "$BASE/bds/worlds/$FROM/level.dat" ]; then
  systemctl stop mcai-bds || true; pkill -9 -f bedrock_server || true; sleep 2   # copy a world that isn't being written
  rm -rf "$W"; cp -a "$BASE/bds/worlds/$FROM" "$W"
  echo "world '$LEVEL' copied from '$FROM' ($(du -sh "$W" | cut -f1))" >> $STATUS
fi
mkdir -p "$W"
if [ ! -f "$W/level.dat" ] && [ -f "$OLD/level.dat" ]; then
  cp "$OLD/level.dat" "$W/level.dat"
  echo "new world '$LEVEL' created from old level.dat" >> $STATUS
fi
python3 $BASE/repo/tools/nbt_le.py "$W/level.dat" $(setting world-experiments | tr ',' ' ') >> $STATUS 2>&1 || true
echo "world: $LEVEL" >> $STATUS
: > $BASE/lang-missing.txt
python3 $BASE/repo/tools/install_addons.py $BASE/repo $BASE/bds "$W" >> $STATUS 2>&1 || echo "install_addons failed" >> $STATUS
# candidates: only checked, never installed
python3 $BASE/repo/tools/check_addons.py $BASE/repo $BASE/bds "$W" > $BASE/addon-check.txt 2>&1 || echo "check_addons failed" >> $BASE/addon-check.txt

# the companion script needs these modules; a missing one stops the whole script
python3 - "$BASE/bds/config" <<'EOF' >> $STATUS 2>&1 || true
import glob, json, sys
for p in glob.glob(sys.argv[1] + "/*/permissions.json"):
    d = json.load(open(p)); l = d.setdefault("allowed_modules", [])
    if "@minecraft/server-ui" not in l:
        l.append("@minecraft/server-ui"); json.dump(d, open(p, "w"), indent=2); print("allowed server-ui in", p)
EOF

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
