#!/bin/bash
# 更新 AI 伙伴：拉最新代码 → 换上新的附加包 → 重启。服务器上运行 mcai-update 即可。
set -e
BASE=/opt/mcai
ln -sf $BASE/repo/update.sh /usr/local/bin/mcai-update
git -C $BASE/repo fetch -q origin && git -C $BASE/repo reset -q --hard origin/main
chmod +x $BASE/repo/update.sh
cd $BASE/bds
rm -rf behavior_packs/aic_bp resource_packs/aic_rp
cp -r $BASE/repo/bp behavior_packs/aic_bp
cp -r $BASE/repo/rp resource_packs/aic_rp
command -v ufw >/dev/null && { ufw allow 19132/udp; ufw allow 19132/tcp; } >/dev/null 2>&1 || true
systemctl restart mcai-bds
systemctl restart mcai-bridge
echo "更新好了 ✅"
