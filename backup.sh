#!/bin/bash
# 备份世界：停服 → 打包（所有世界 + 模组包 + 服务器设置）→ 检查 → 开服。只留最近 KEEP 份。
#   mcai-backup          立刻备份（在线的人会掉线约半分钟）
#   mcai-backup --auto   每天自动备份用：有人在玩就等，最多等 6 小时
BASE=/opt/mcai
OUT=$BASE/backups
KEEP=${KEEP:-7}
LOG=$OUT/status.txt
mkdir -p $OUT
exec 9>$OUT/.lock; flock -n 9 || { echo "已经有一个备份在跑了"; exit 0; }

if [ "$1" = "--auto" ]; then
  for i in $(seq 1 18); do
    curl -s localhost:8787/health | grep -q '"players_online":\[\]' && break
    sleep 1200
  done
fi

NAME=nini-world-$(TZ=Asia/Tokyo date +%Y%m%d-%H%M).tar.gz
echo "backup started $(TZ=Asia/Tokyo date '+%F %T') -> $NAME" > $LOG
systemctl stop mcai-bds || true
pkill -9 -f bedrock_server || true
sleep 2
trap 'systemctl start mcai-bds' EXIT   # 不管成功失败，服务器都要开回来

cd $BASE/bds
items=(worlds behavior_packs resource_packs server.properties allowlist.json permissions.json config)
[ -d development_behavior_packs ] && items+=(development_behavior_packs development_resource_packs)
tar -czf "$OUT/$NAME.part" \
  --exclude='behavior_packs/vanilla*' --exclude='resource_packs/vanilla*' \
  --exclude='behavior_packs/chemistry*' --exclude='resource_packs/chemistry*' \
  --exclude='behavior_packs/experimental*' --exclude='resource_packs/experimental*' \
  --exclude='resource_packs/editor*' \
  "${items[@]}" 2>>$LOG
systemctl start mcai-bds; trap - EXIT

# 检查：能完整解开、里面有 level.dat 和世界数据库
if gzip -t "$OUT/$NAME.part" && tar -tzf "$OUT/$NAME.part" | grep -q 'level.dat$' && tar -tzf "$OUT/$NAME.part" | grep -q '/db/'; then
  mv "$OUT/$NAME.part" "$OUT/$NAME"
  echo "OK $(du -h "$OUT/$NAME" | cut -f1)  worlds: $(tar -tzf "$OUT/$NAME" | grep 'level.dat$' | sed 's#worlds/##; s#/level.dat##' | tr '\n' ',' )" >> $LOG
else
  rm -f "$OUT/$NAME.part"; echo "FAILED: archive check did not pass" >> $LOG; exit 1
fi
ls -1t $OUT/*.tar.gz 2>/dev/null | tail -n +$((KEEP+1)) | xargs -r rm -f
echo "backup finished $(TZ=Asia/Tokyo date '+%F %T')" >> $LOG
