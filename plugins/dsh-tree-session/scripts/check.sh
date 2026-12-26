#!/bin/sh
# 质量门入口：退出码 = 判定。
# 判据 = 仓库现有测试/构建命令（当前形态：node --test test/）。
# 反假门纪律：判据必须能失败——本脚本不吞任何测试输出、不改判定路径。
# 新仓库 day-one：把本脚本与 scripts/hooks/ 拷入仓库，跑 scripts/install-hooks.sh 激活。
set -e
cd "$(git rev-parse --show-toplevel)"
echo "[check] node --test test/"
node --test test/