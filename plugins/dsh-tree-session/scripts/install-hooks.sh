#!/bin/sh
# 激活本仓钩子：把 git 钩子目录指向入仓的 scripts/hooks/。
# 为什么必须这样：.git/hooks/ 不进版本控制、不跨仓、clone 即丢——
# hooksPath 入仓配置才是可延续形态；新仓库 day-one 一条命令装好门。
set -e
cd "$(git rev-parse --show-toplevel)"
git config core.hooksPath scripts/hooks
echo "[install-hooks] core.hooksPath -> scripts/hooks（质量门/契约门已激活）"
git config core.hooksPath