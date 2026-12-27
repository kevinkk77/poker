#!/usr/bin/env bash
# 给游戏建一个单独的 MySQL 账号（默认 quwan），只对 quwan 库有权限，并把连接信息写进 poker-server/.env
#
# 用法（在项目根目录）：
#   npm run db:create-user            # 会提示输入 MySQL root 密码
#
# 可选环境变量：
#   MYSQL_HOST（默认 127.0.0.1）MYSQL_PORT（默认 3306）MYSQL_DATABASE（默认 quwan）
#   GAME_USER（默认 quwan）ROOT_USER（默认 root）
# 也可以在 -- 后面自己给 mysql 客户端的管理员登录参数，比如：npm run db:create-user -- -u admin -p
#
# 做了什么：
#   1. 随机生成 32 位密码（不会显示在屏幕上，也不会出现在命令行参数里）
#   2. 用管理员账号执行：建库 → 建账号（已存在则重置密码）→ 只授予这个库的权限
#      账号同时建 'quwan'@'localhost' 和 'quwan'@'127.0.0.1'，两种连接方式都能用
#   3. 成功后更新 poker-server/.env 里的 MYSQL_* 配置（.env 不存在就从 .env.example 复制）
#      原来的 .env 备份为 .env.bak
set -euo pipefail

cd "$(dirname "$0")/.."   # poker-server/
HOST="${MYSQL_HOST:-127.0.0.1}"
PORT="${MYSQL_PORT:-3306}"
DB="${MYSQL_DATABASE:-quwan}"
GAME_USER="${GAME_USER:-quwan}"
ROOT_USER="${ROOT_USER:-root}"
ENV_FILE="${ENV_FILE:-.env}"

[[ "$DB" =~ ^[A-Za-z0-9_]+$ ]] || { echo "库名只能包含字母、数字、下划线：$DB"; exit 1; }
[[ "$GAME_USER" =~ ^[A-Za-z0-9_]+$ ]] || { echo "账号名只能包含字母、数字、下划线：$GAME_USER"; exit 1; }

MYSQL_BIN="$(command -v mysql || true)"
[ -z "$MYSQL_BIN" ] && [ -x /usr/local/mysql/bin/mysql ] && MYSQL_BIN=/usr/local/mysql/bin/mysql
[ -z "$MYSQL_BIN" ] && { echo "找不到 mysql 客户端，请先安装 MySQL 或把 mysql 加进 PATH"; exit 1; }

# 管理员登录参数：默认 -u root -p（交互输入密码）；"--" 之后的参数可以覆盖
if [ "${1:-}" = "--" ]; then shift; fi
if [ $# -gt 0 ]; then ROOT_ARGS=("$@"); else ROOT_ARGS=(-u "$ROOT_USER" -p); fi

PASS="$(openssl rand -hex 16)"

echo "将在 $HOST:$PORT 上创建库 $DB 和账号 $GAME_USER（需要输入 MySQL 管理员密码）"
# SQL 从标准输入传给 mysql，密码不会出现在进程列表里
"$MYSQL_BIN" -h "$HOST" -P "$PORT" "${ROOT_ARGS[@]}" <<SQL
CREATE DATABASE IF NOT EXISTS \`$DB\` DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER IF NOT EXISTS '$GAME_USER'@'localhost' IDENTIFIED BY '$PASS';
CREATE USER IF NOT EXISTS '$GAME_USER'@'127.0.0.1' IDENTIFIED BY '$PASS';
ALTER USER '$GAME_USER'@'localhost' IDENTIFIED BY '$PASS';
ALTER USER '$GAME_USER'@'127.0.0.1' IDENTIFIED BY '$PASS';
GRANT ALL PRIVILEGES ON \`$DB\`.* TO '$GAME_USER'@'localhost';
GRANT ALL PRIVILEGES ON \`$DB\`.* TO '$GAME_USER'@'127.0.0.1';
FLUSH PRIVILEGES;
SQL

# 更新 .env：去掉原来的 MYSQL_* 配置行，追加新的
if [ -f "$ENV_FILE" ]; then
  cp "$ENV_FILE" "$ENV_FILE.bak"
else
  cp .env.example "$ENV_FILE"
fi
TMP="$(mktemp)"
grep -vE '^[[:space:]]*MYSQL_(HOST|PORT|USER|PASSWORD|DATABASE)=|^# MySQL（由 npm run db:create-user 生成）$' "$ENV_FILE" \
  | cat -s > "$TMP" || true   # cat -s：合并多余的空行
[ -n "$(tail -c1 "$TMP")" ] && echo >> "$TMP"   # 补上末尾换行
[ -n "$(tail -n1 "$TMP")" ] && echo >> "$TMP"   # 和前面的内容隔一个空行
cat >> "$TMP" <<ENV
# MySQL（由 npm run db:create-user 生成）
MYSQL_HOST=$HOST
MYSQL_PORT=$PORT
MYSQL_USER=$GAME_USER
MYSQL_PASSWORD=$PASS
MYSQL_DATABASE=$DB
ENV
mv "$TMP" "$ENV_FILE"
chmod 600 "$ENV_FILE"

case "$ENV_FILE" in /*) SHOWN="$ENV_FILE" ;; *) SHOWN="poker-server/$ENV_FILE" ;; esac
echo "✔ 已创建账号 $GAME_USER（只对 $DB 库有权限），连接信息已写入 $SHOWN（权限 600）"
echo "  下一步：npm run migrate    # 建表"
echo "        npm run db:init    # （可选）把原来 poker-server/data/db.json 里的用户导入 MySQL"
