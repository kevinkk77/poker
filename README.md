# 趣玩游戏大厅

[English](README.en.md) | 简体中文

![license](https://img.shields.io/badge/license-MIT-blue) ![node](https://img.shields.io/badge/node-%3E%3D20.12-green) ![mysql](https://img.shields.io/badge/mysql-8.0-orange) ![react](https://img.shields.io/badge/react-18-61dafb)

![趣玩游戏大厅](poker-client/public/og-image.jpg)

**免下载的网页棋牌平台**，参考 QQ 游戏大厅的玩法：登录后进入大厅，选游戏 → 选桌子 → 点空座位入座（或"快速开始"），和其他在线玩家实时对战；一个人时可以叫机器人坐满开局。共 **16 款游戏**，电脑、手机、平板的浏览器直接玩，支持简体、繁体、英文界面。

React + Node.js + Socket.IO + MySQL，游戏规则写在前后端共用的纯 JS 模块里，带独立的管理后台和 350 多个自动化测试。

> **⚠️ 声明**
> 本项目供学习和研究使用，代码按 [MIT 许可证](LICENSE)"按原样"提供，作者不对使用本项目造成的任何损失负责。
> 平台内的"趣豆"默认只是游戏积分。项目里有可选的 USDT 充值、兑换、提现功能（需要另外接入托管钱包，默认关闭），一旦开启，就涉及真实资金。很多国家和地区（包括中国大陆）禁止未经许可经营涉及真实资金的棋牌、博彩类服务。部署和运营前，请确认你所在地区的法律法规，并自行承担合规责任。

---

## 目录

- [功能](#功能)
- [架构](#架构)
- [快速开始](#快速开始)
- [管理后台](#管理后台)
- [生产部署](#生产部署)
- [配置](#配置)
- [可选：USDT 充值与提现](#可选usdt-充值与提现)
- [测试](#测试)
- [目录结构](#目录结构)
- [文档索引](#文档索引)

---

## 功能

### 游戏

| 分类 | 游戏 | 说明 |
|---|---|---|
| 扑克 | 德州扑克、掼蛋、双扣、斗地主、升级（拖拉机）、牛牛、炸金花 | 玩家之间对战，人不够可以加机器人 |
| 麻将 | 大众麻将、杭州麻将（财神、爆头、飘财）、四川麻将（血战到底、换三张） | 4 人对战，可加机器人 |
| 棋类 | 五子棋、象棋、军棋（翻棋）、围棋 | 2 人对弈，可和机器人下 |
| 其他 | 21点、幸运7 | 和平台对赌，没有机器人 |

每款游戏都有完整的规则实现（牌型识别与比较、出牌提示、计分结算、进贡、逢人配、杠上开花……），服务端做权威判定，前端只负责显示和操作。机器人在服务端运行，只能看到普通玩家能看到的信息。

### 平台

- **大厅**：选桌入座、快速开始，普通 / 中级 / 高级 / VIP 四档场次，空桌不够时自动加桌
- **账号**：注册登录、绑定邮箱、找回密码；断线重连（刷新页面回到原牌桌）、掉线托管
- **社交**：牌桌聊天、好友与私信、全服小喇叭、系统公告、站内消息、客服工单
- **成长**：VIP 等级与礼包、每日打卡与任务、推荐返佣、战绩与胜率
- **体验**：音效、语音播报、出牌特效；简体 / 繁体 / 英文；手机横屏适配；SEO 友好的首页
- **经济**：平台积分"趣豆"，真人对局赢家按场次缴纳服务费，流水和战绩都可以查

### 管理后台

独立工程，默认只监听本机，登录需要密码 + 认证器动态码（TOTP）：

- 数据概况、收益报表、玩家列表（封禁、调整趣豆、重置密码、踢下线）
- 游戏上下架与排序、牌桌查看与解散、服务费率等参数
- 充值 / 提现记录与提现审核、风控（同 IP 账号、玩家之间的输赢流向）
- 公告、小喇叭管理、客服工单、操作日志、错误日志

## 架构

```
 玩家浏览器 ──HTTP / WebSocket──▶ ┌────────────────────────────┐
                                 │ poker-server               │  Express + Socket.IO
                                 │ 大厅、牌桌状态机、机器人   │  同时托管玩家前端
                                 └─────┬──────────────┬───────┘
                                       │              │ /internal（本机，密钥认证）
                                 ┌─────┴─────┐  ┌─────┴────────┐
                                 │  MySQL 8  │◀─┤ poker-admin  │◀── 管理员（SSH 隧道 / VPN）
                                 └───────────┘  └──────────────┘
          可选：poker-server ◀──签名推送 / 接口──▶ gwallet（USDT 充值、提现）
```

- `shared/`：纯函数的游戏规则，前后端共用（前端用来校验选牌、给出提示，后端做权威判定）
- `poker-server/`：游戏服务。用户等数据缓存在内存里，改动合并成事务批量写回 MySQL，所以**只能跑一个进程**
- `poker-client/`：玩家前端（React 18 + Vite）
- `poker-admin/`：管理后台（`server` + `web`），读同一个库，改数据的操作通过游戏服务的内部接口完成

更多见 [docs/architecture.md](docs/architecture.md)。

## 快速开始

需要 **Node.js ≥ 20.12**（推荐 22）和 **MySQL 8**。

```bash
git clone https://github.com/kevinkk77/poker.git
cd poker

# 1. 安装依赖（游戏服务、玩家前端、管理后台各一份）
npm run setup

# 2. 建库和专用账号：输入 MySQL root 密码，自动写进 poker-server/.env
npm run db:create-user

# 3. 开两个终端
npm run dev:server   # 游戏服务 http://localhost:4000（启动时自动建表）
npm run dev:client   # 玩家前端 http://localhost:5173（已代理 /api 和 /socket.io）
```

浏览器打开 http://localhost:5173 ，注册几个账号（可以用不同浏览器或无痕窗口）一起玩；一个人时入座后点"🤖 机器人坐满开局"。

## 管理后台

```bash
openssl rand -hex 32                                         # 1. 生成内部接口密钥
# 2. 写到 poker-server/.env 和 poker-admin/server/.env 的 INTERNAL_API_KEY（两边一样）
cp poker-admin/server/.env.example poker-admin/server/.env   # 3. 填 MYSQL_*（可以复制 poker-server/.env 里的）
npm run admin:create                                         # 4. 创建管理员（输入用户名、密码）
npm run dev:admin                                            # 5. 后台服务 http://localhost:4100
npm run dev:admin-web                                        #    后台前端 http://localhost:5175
```

第一次登录时用认证器 App（Google Authenticator、1Password、Authy 等）扫码绑定，之后每次登录和敏感操作都要输入动态码。

## 生产部署

```bash
npm run build && npm start      # 构建前端，游戏服务同时托管页面，单端口 4000
```

用 pm2 同时管理游戏服务和管理后台（配置见 `ecosystem.config.cjs`）：

```bash
npm run pm2:start     # 构建两个前端，启动 poker-server（4000）和 poker-admin（4100）
npm run pm2:logs      # 看日志
```

也可以用 Docker：

```bash
docker build -t quwan . && docker run -p 4000:4000 -v quwan-data:/data --env-file poker-server/.env quwan
docker build -f Dockerfile.admin -t quwan-admin . && docker run -p 4100:4100 --env-file poker-admin/server/.env quwan-admin
```

注意：

- **poker-server 只能运行一个实例**（一个库只能有一个写入者），不要用 pm2 cluster 或多台机器连同一个库
- 前面有 nginx 等反向代理时设 `TRUST_PROXY=1`，并转发 WebSocket 的 `Upgrade` 头
- 管理后台默认只监听 `127.0.0.1`，远程管理请用 SSH 隧道或 VPN，不要直接暴露到公网
- 关服时（SIGINT / SIGTERM）会把所有牌桌本局作废、桌上的趣豆退回钱包，再写库退出

## 配置

配置写在 `poker-server/.env` 和 `poker-admin/server/.env` 里（从同目录的 `.env.example` 复制，里面每一项都有说明）。`.env` 已被 git 和 Docker 忽略。常用的：

| 变量 | 说明 |
|---|---|
| `PORT` | 游戏服务端口，默认 4000 |
| `MYSQL_HOST` / `MYSQL_PORT` / `MYSQL_USER` / `MYSQL_PASSWORD` / `MYSQL_DATABASE` | 数据库（必填，库名默认 `quwan`）；连远程数据库时用 `MYSQL_SSL=1` |
| `TZ` | 时区，游戏服务、管理后台、MySQL 保持一致 |
| `JWT_SECRET` | 登录令牌签名密钥；不设时自动生成并保存在 `DATA_DIR` |
| `INTERNAL_API_KEY` | 管理后台调用游戏服务的密钥，两边一样；不设则关闭内部接口 |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASS` / `MAIL_FROM` | 发验证码邮件（绑定邮箱、找回密码）；不设则关闭这两个功能 |
| `SITE_URL` | 网站地址，用于 canonical、sitemap |
| `GWALLET_URL` / `GWALLET_APP_ID` / `GWALLET_APP_SECRET` | 可选，USDT 充值与提现，见下一节 |
| `LOG_LEVEL` / `LOG_DIR` / `LOG_KEEP_DAYS` | 日志级别、目录（按天切分的 JSON 日志）、保留天数 |

## 可选：USDT 充值与提现

充值、提现通过托管钱包服务 [gwallet](https://github.com/kevinkk77/gwallet) 实现，支持 TRON、BSC、Ethereum 上的 USDT。设置了 `GWALLET_URL`、`GWALLET_APP_ID`、`GWALLET_APP_SECRET` 三个变量才开启，否则充值页显示"暂未开放"。接口约定见 [docs/gwallet-api.md](docs/gwallet-api.md)。

开启前请再读一遍上面的[声明](#趣玩游戏大厅)：这会让平台涉及真实资金。

## 测试

```bash
npm test
```

不需要启动服务，也不需要 MySQL：牌局、钱包等逻辑用内存数据库和可控时钟测试，包括 21 点按基本策略 2 万局的返还率模拟、幸运7 返还率的穷举计算、翻译表完整性检查等。

数据库读写和迁移的测试要连真实 MySQL，没有设置下面的变量时自动跳过（会清空专用的测试库，不要指向正式库）：

```bash
MYSQL_TEST_HOST=127.0.0.1 MYSQL_TEST_USER=root MYSQL_TEST_PASSWORD=密码 npm test
```

## 目录结构

```
shared/              前后端共用的游戏规则（纯函数）、场次、VIP、服务费等
poker-server/        游戏服务
  src/lobby.js         大厅：牌桌管理、钱包、状态推送
  src/games/           各游戏的牌桌状态机
  src/bots/            机器人
  migrations/          数据库迁移（按编号执行）
  test/                单元测试与模拟
poker-client/        玩家前端（React + Vite）
  src/games/           各游戏的牌桌界面
  src/locales/         英文、繁体翻译表
poker-admin/         管理后台：server（Express）+ web（React）
docs/                完整说明、架构、gwallet 接口文档
```

## 文档索引

- [docs/spec.md](docs/spec.md)：完整说明（每款游戏的规则与赔率、经济系统、VIP、管理后台、Socket 协议、数据库），改代码时以它为准
- [docs/architecture.md](docs/architecture.md)：系统怎么组织、数据怎么流动
- [docs/gwallet-api.md](docs/gwallet-api.md)：USDT 充值、提现的对接接口
- [CLAUDE.md](CLAUDE.md)：开发约定（英文）

## 许可证

[MIT](LICENSE)
