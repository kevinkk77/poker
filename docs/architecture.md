# 架构文档

趣玩游戏大厅是一个网页棋牌平台：玩家在浏览器里登录 → 进大厅选游戏 → 选场次和桌子入座 → 和其他玩家（或机器人）实时对战。平台只有一种货币“趣豆”，可以用 USDT 充值兑换、再兑换回 USDT 提现。

游戏规则、赔率、经济系统的权威说明在 `docs/spec.md`，开发约定在 `CLAUDE.md`，安装和部署见 `README.md` 和 `docs/spec.md`。本文讲系统怎么组织、数据怎么流动。

---

## 1. 总览

```mermaid
flowchart LR
  subgraph 浏览器
    C[玩家前端<br/>poker-client<br/>React + Vite]
    AW[后台前端<br/>poker-admin/web]
  end
  subgraph 游戏服务 poker-server（单进程）
    API[Express HTTP API<br/>/api]
    IO[Socket.IO]
    L[Lobby 大厅<br/>牌桌 / 钱包 / 推送]
    T[牌桌实例<br/>games/*.js]
    B[BotManager 机器人]
    S[业务服务<br/>充值 / 提现 / 推荐 / 消息 / 公告 / 邮件]
    MEM[(MemStore<br/>内存数据)]
    INT[内部接口 /internal<br/>127.0.0.1:4010]
  end
  subgraph 管理后台 poker-admin
    AS[Express API :4100]
  end
  DB[(MySQL 8<br/>quwan)]
  GW[gwallet<br/>USDT 钱包]
  SH[[shared/<br/>规则纯函数]]

  C -- HTTP --> API
  C <-- WebSocket --> IO
  API --> L
  IO --> L
  L --> T
  B --> L
  API --> S
  L --> MEM
  S --> MEM
  MEM -- 300ms 批量写回 --> DB
  AW --> AS
  AS -- 只读查询 --> DB
  AS -- 改数据 / 实时状态 --> INT
  INT --> L
  INT --> S
  S <-- 充值地址 / 提现 / 推送 --> GW
  SH -.-> T
  SH -.-> C
```

**三个工程 + 一个共享目录：**

| 目录 | 角色 | 技术 |
|---|---|---|
| `shared/` | 规则纯函数（牌型判定、比较、提示、计分、赔率、场次、VIP、服务费、金额格式），**前后端共用同一份** | 纯 ESM，无依赖 |
| `poker-server/` | 游戏服务：账号、大厅、牌桌状态机、机器人、钱包、充值提现、消息；托管玩家前端 | Node ≥ 20、Express、Socket.IO、mysql2 |
| `poker-client/` | 玩家前端 | React 18、React Router、socket.io-client、Vite |
| `poker-admin/` | 管理后台（独立部署）：`server/` Express API + `web/` React 页面 | 同上 |

---

## 2. 设计原则

1. **服务端权威，规则共享。** 出牌是否合法、谁赢、赔多少都由服务端用 `shared/*-rules.js` 判定；前端 import 同一份文件只用来校验选牌、给“提示”，不做最终决定。规则逻辑只写在 `shared/`，不写在牌桌类或 React 组件里。
2. **单进程 + 内存优先。** 所有在线状态（牌桌、座位、计时器）和热数据（用户、充值、提现、meta）都在一个 Node 进程的内存里，读写都是同步的；MySQL 只负责持久化。代价是只能有一个进程连一个库。规模按约 10 万用户设计。
3. **玩家只看到自己该看的。** 每个牌桌的 `stateFor(userId)` 按玩家视角裁剪，别人的手牌、底牌不下发；不向玩家暴露数字用户 ID。
4. **钱只走一个入口。** 牌局里所有趣豆变动都通过 `table.wallet`（大厅注入的钱包代理），其他变动通过 `Lobby` 的方法，每一笔都有流水。
5. **后台不直接写玩家数据。** 后台读 MySQL 做统计，所有改动都调游戏服务的 `/internal`，避免和内存缓存打架。

---

## 3. 游戏服务 poker-server

### 3.1 入口与分层

`src/index.js` 是唯一入口，启动顺序：

1. `env.js` 加载 `.env` → `logger` 配置；
2. `MySqlDB.open()`：执行未执行的迁移，把 `users` / `deposits` / `withdrawals` / `meta` 读进内存；
3. 构造 `Lobby`（建好所有游戏的牌桌）、各业务服务（`RechargeService`、`WithdrawService`、`ReferralService`、`SocialService`、`NoticeService`、`EmailService`、`Notifier`、`LedgerService`）；
4. `lobby.refundHeld()`：补退上次崩溃时押在桌上的趣豆；
5. 挂 HTTP 路由（`/api/*`）、Socket.IO 事件；单独起内部接口服务（`INTERNAL_HOST:INTERNAL_PORT`）；
6. 定时任务：每分钟充值 / 提现对账，每 6 小时分区维护。

```
HTTP /api/*  ─┐
Socket.IO    ─┼─▶ Lobby ─▶ 牌桌实例 (games/*.js, 继承 BaseTable)
/internal    ─┘     │            └─ shared/*-rules.js（规则）
                    ├─ wallet（趣豆钱包、服务费、战绩、VIP 流水）
                    ├─ BotManager（机器人、托管）
                    └─ 推送回调 emitToUser / emitToLobby
业务服务（充值、提现、推荐、私信、公告、邮件、流水）─▶ db（MemStore + MySQL）
```

`Lobby` **不依赖 Socket.IO**：它只拿到 `emitToUser(uid, ev, data)`、`emitToLobby(ev, data, room)` 两个回调，所以测试可以直接驱动它。

### 3.2 认证

- 密码 scrypt 加盐哈希；登录返回 HMAC 签名令牌（7 天），密钥 `JWT_SECRET` 或 `data/secret.key`。
- 令牌里带 `v` = 用户的 `pwdVer`。改密码 / 重置密码时 `pwdVer + 1`，HTTP 中间件和 Socket 握手都拒绝旧版本令牌，1 秒后断开旧连接。
- 每次注册、登录、Socket 连接记录 IP（`user_ips`，同 IP 10 分钟最多记一次）。

### 3.3 大厅 Lobby（`src/lobby.js`）

- **游戏注册表**：`GAMES`（名称、分类、座位数、是否支持机器人 / 托管、是否下架）和 `TABLE_CLASSES`（游戏 → 牌桌类）。下架的游戏（代码里 `hidden` 或后台下架，存 meta `hiddenGames`）大厅不显示、不能入座。
- **场次与桌子**（`shared/tiers.js`）：

  | 场次 | 倍数 | 门槛 | 启动桌数 |
  |---|---|---|---|
  | 普通场 | ×1 | 无 | 10 |
  | 中级场 | ×10 | 10 万趣豆 | 6 |
  | 高级场 | ×100 | 1000 万趣豆 | 4 |
  | VIP 场 | ×100 | 1000 万趣豆 + VIP14 | 2 |

  非普通场的桌子用 `scaleStakes` 把配置里所有和钱有关的项（`STAKE_KEYS`）乘以倍数。每个场次始终保留 3 张空桌，不够时自动加桌（每种游戏最多 `MAX_TABLES_PER_GAME`），离开后收掉末尾多余空桌，桌号保持连续。机器人只在普通场。
- **一人一桌**：`userTable` 映射保证每个玩家同时只在一张桌。
- **快速开始**：不指定场次时按余额和 VIP 等级选能进的最高场次，满了往低场次退。
- **推送**：
  - 牌桌状态变化 → 给桌上每个玩家推各自视角的 `table:state`；
  - 大厅数据 250ms 节流：`lobby:state`（在线人数、游戏列表、服务费率，不含桌子）推给 `lobby` 房间；`lobby:tables {game, tables}` 只推给正在看这个游戏的 `lobby:<game>` 房间，且只推变了的游戏；内容和上次一样就不推。Socket.IO 开了 `perMessageDeflate`。
- **关服与崩溃**：每次牌桌变化时 `BaseTable.heldMap()` 算出每个真人押在桌上的趣豆，写进用户字段 `held`。SIGINT / SIGTERM 时 `shutdown()` 作废本局、全部退回；崩溃时下次启动 `refundHeld()` 补退。
- **排行榜**：`rankings()` 单次遍历取 Top N，缓存 10 秒。

### 3.4 牌桌

所有牌桌继承 `BaseTable`（`games/base-table.js`），实现：

| 方法 | 作用 |
|---|---|
| `sit(user, seat)` / `leave(uid)` / `setOnline(uid, on)` | 入座、离开、掉线 / 重连 |
| `act(uid, action)` | 玩家操作（出牌、下注……），非法返回 `{error}` |
| `ready(uid)` | 准备 / 下一局投票 |
| `stateFor(uid)` | 按玩家视角裁剪的状态 |
| `heldMap()` | 押在桌上、还没进钱包的趣豆（关服退款用） |

公共能力：单个计时器 `setTimer/clearTimer`（`deadline` 给前端倒计时）；`started(uids)` 开局（生成单调递增局号 `round`）；`waitNext(start, ms)` 一局结束后显示“离开 / 下一局”，所有真人点了或 5 秒后开下一局；钩子 `onChange` / `onMessage` / `onRemoved` / `onHeld` 由大厅挂上。

牌桌家族：

```
BaseTable
├─ HoldemTable 德州（筹码在 stack 里，自己算服务费）
├─ GuandanTable 掼蛋 / DoukouTable 双扣 / DoudizhuTable 斗地主 / ShengjiTable 升级
├─ MahjongTable 大众麻将
│   ├─ HangzhouMahjongTable 杭州麻将
│   └─ SichuanMahjongTable 四川麻将（换三张、定缺、血战到底，杠胡即时结算）
├─ RoundTable（人数不固定、准备即开）
│   ├─ NiuniuTable 牛牛
│   └─ ZhajinhuaTable 炸金花
├─ BoardTable 棋类（规则模块统一接口，bots/board-bots.js 下棋）
│   └─ GomokuTable 五子棋 / XiangqiTable 象棋 / JunqiTable 军棋 / GoTable 围棋
└─ 和平台对赌：BlackjackTable 21点 / SlotsTable 幸运7
```

### 3.5 钱包与结算

```mermaid
sequenceDiagram
  participant T as 牌桌
  participant W as table.wallet（大厅注入）
  participant L as Lobby
  participant DB as db
  T->>L: started(uids)  生成局号
  T->>W: take / give（下注、赔付，记入本局 flow）
  T->>W: stat(uid, game, won, delta?, turnover?, raked?)
  W->>L: 结算
  L->>L: 赢家按盈利扣服务费 rakeOf(净盈利, 场次费率 × VIP 折扣)
  L->>L: 输了先扣赠送部分 bonus；累加 VIP 流水、检查升级
  L->>DB: addHistory（game_history）、addDaily（user_game_daily）、addRound（rounds）、pair_flow
  L-->>T: 推 me / table:rake
```

- **人机对战不结算**：桌上有机器人时 `practice = true`，`wallet.take/give` 不动真钱；德州按带入记 `practiceBase`。真钱移动（德州带出、逃跑罚款）用 `table.bank`。
- **服务费**（`shared/rake.js`）：只向真人对局的赢家按净盈利收；基础费率按场次（默认普通 4% / 中级 2% / 高级 1% / VIP 0%，后台可改），VIP 再打折。和平台对赌的游戏不收。
- **趣豆余额不足 10** 只能和机器人玩。
- **对局外的趣豆变动**（注册赠送、签到、任务、后台调整、小喇叭、和 USDT 互换、关服退款）都走 `Lobby.logCoins` 记 `coin_log`；赠送一律 `giftCoins`（计入 `bonus`，不能兑换回 USDT）。
- **VIP**（`shared/vip.js`）：0–18 级，由累计流水 `vipFlow` 和累计充值 `vipPaid` 两个门槛决定，只升不降；权益包括签到奖励、小喇叭次数、服务费折扣、提现手续费 / 限额、头像框等。

### 3.6 USDT 充值、兑换、提现

```mermaid
sequenceDiagram
  participant P as 玩家
  participant S as poker-server
  participant G as gwallet
  P->>S: 打开充值页
  S->>G: 获取该用户的充值地址（eth / bsc / tron）
  P->>G: 链上转 USDT
  G->>S: POST /api/gwallet/notify  deposit.confirmed（HMAC 验签）
  S->>S: 按 depositId 去重 → 加 USDT 余额 → VIP 累计充值 → 推荐返佣
  S->>S: flush 写进 MySQL 后才回 200
  S-->>P: socket recharge
  Note over S,G: 每分钟按 cursor 拉一遍充值记录，补漏推送
  P->>S: 兑换 USDT → 趣豆（1 USDT = 1000 趣豆）
  P->>S: 提现（登录密码 + 绑定邮箱的验证码）
  S->>S: 审核规则命中？→ 停在 audit 等后台审批
  S->>S: 扣 USDT 余额、写库（先落库再请求 gwallet）
  S->>G: 提交提现（同一个 requestId 重试，永不换号）
  G->>S: withdrawal.completed / failed / rejected
  S->>S: 失败 / 拒绝时退回余额（只退一次）
```

- USDT 余额以 0.001 USDT 为单位的整数存储（字符串运算，兼容 BSC 18 位小数）。
- 提现手续费按 VIP 段位，后台可改（默认 5% → 1%），最低 50 USDT；大额、新账号、当天第 4 笔起、首次提现等进入人工审核。
- 推荐返佣：充值人提现费率 × 充值额，按 6:2:2 分给直属上级、上上级、平台，返到 USDT 余额。

### 3.7 社交与通知

- **消息中心**（`social.js`）：系统消息、好友（申请 / 同意）、私信。非好友在对方回复前只能发一条；私信过敏感词。
- **公告与小喇叭**（`notices.js`）：后台发公告（最多 10 条，全站滚动）；玩家花趣豆发小喇叭（次数和价格按 VIP，敏感词 + 联系方式检测，可禁言）。
- **客服工单**（`tickets.js`）：玩家在个人中心提交工单，客服在后台回复、结束；每人同一时间最多一个没结束的工单。没结束的工单在内存里（同步修改），结束的只在库里；客服回复后玩家 7 天不回应自动结束。
- **通知**（`notify.js`）：充值到账、提现结果、改密码、换邮箱、封禁等，发一条站内系统消息；通知邮件默认关闭，`NOTIFY_EMAIL=1` 时才同时发邮件；失败只记日志，不影响主流程。

### 3.8 机器人与托管（`bots/`）

- 只有自己一个真人时才能叫机器人，一次坐满并开局；有机器人的桌子别人不能坐，没有真人了机器人自动离开。
- `BotManager` 在每次牌桌变化后延迟 0.7–1.8 秒，用和真人一样的 `lobby.act / lobby.ready` 路径操作；决策函数只拿到机器人自己视角的 `stateFor`。
- **托管**：支持的游戏里玩家可以开托管，由同一套决策函数代打。

---

## 4. 数据层

### 4.1 内存 + 批量写回

```
           同步读写（无 await）                     300ms 内合并成一个事务
业务代码 ───────────────────▶ MemStore（内存） ──────────────────────────▶ MySQL
          getUser / updateUser / …    记录脏行和改了哪些字段      失败保留脏数据，2 秒后重试
```

- `MemStore`（`mem-store.js`）：同步方法 + 索引（用户名、推荐码、邮箱、上级、机器人）。**索引只在 `createUser` / `updateUser` 里维护，改用户字段必须用 `updateUser`。**
- `MySqlDB`（`mysql-db.js`）继承它，负责持久化：
  - 用户按列写回：只 `UPDATE` 改过的列，同一组列的多个用户合成一条 `UPDATE … CASE id`；不在 `USER_COLS` 里的字段放 `extra` JSON 列；
  - 只追加的表（战绩、流水、消息）用队列，和下一次写回在同一个事务里插入；
  - 累加型的表（`user_ips`、`pair_flow`、`user_game_daily`、`rounds`）用 `queueAdd` 做 upsert 累加；
  - `flush()` 返回 Promise，充值入账、提现提交等关键路径会等它落库。
- 战绩、流水、私信不进内存，查的时候按用户查库。
- 测试用 `memDB()`（不落库的 MemStore 子类），不需要 MySQL。

### 4.2 主要表

| 类别 | 表 | 说明 |
|---|---|---|
| 账号 | `users` | 余额 `coins`、USDT `usdt`、赠送 `bonus`、VIP、押桌 `held`、私信索引 `chats` 等热字段是列，其余在 `extra` |
| 对局 | `game_history`（每人每局）、`rounds`（每局）、`user_game_daily`（每人每天每游戏每场次汇总）、`pair_flow`（玩家两两之间的输赢，查互刷） | 前两张按月分区、按保留天数删；汇总表长期保留，后台统计都查它 |
| 账目 | `coin_log`、`usdt_log`、`deposits`、`withdrawals` | 不清理 |
| 社交 | `chat_messages`、`sys_messages` | 按月分区 |
| 客服 | `tickets`、`ticket_messages` | 没结束的工单启动时读进内存；不清理 |
| 风控 | `user_ips` | 登录 IP |
| 系统 | `meta`（对账进度、公告、小喇叭、费率、下架游戏、审核规则……）、`schema_migrations` | |
| 后台 | `admins`、`admin_logs` | 后台只写这两张表 |

表结构变更全部是 `poker-server/migrations/NNN_*.sql`，带校验和，已执行的不能改。

### 4.3 分区

`game_history`、`rounds`、`chat_messages`、`sys_messages` 按月 `RANGE COLUMNS` 分区（`p<YYYYMMDD>` = 早于这一天，最后是 `pmax`）。`src/partitions.js` 每 6 小时提前建到本月 + 2 个月，并整个 `DROP` 过期分区（比 `DELETE` 快、不锁表、不产生大量 binlog）。

---

## 5. 玩家前端 poker-client

- `main.jsx` → `App.jsx`（路由、`<DialogHost />`、公告条、小喇叭条）。
- `store.jsx`：Socket 连接、当前用户、大厅数据、当前牌桌状态；`watchGame(game)` 订阅某个游戏的桌子列表，重连后自动重新订阅。
- `pages/`：登录注册、大厅 `Lobby.jsx`（分类 → 游戏 → 场次 → 桌子）、牌桌页 `TablePage.jsx`（按 `game` 从 `VIEWS` 选组件）、个人中心（资料、战绩、财富流水、充值、提现、推荐）。
- `games/*Table.jsx`：每个游戏一个界面组件，座位统一用 `<SeatAvatar>`（点头像可加好友、私信）。
- 声音用 Web Audio 实时合成（`sound.js`），`useGameSounds.js` 根据状态差异触发音效和特效（`effects.jsx`）。
- 主题色在 `styles.css` 的 `:root`；场次通过 `tier-mid / tier-high / tier-vip` 换桌布颜色。手机以横屏为主。
- 开发时 Vite 代理 `/api`、`/socket.io` 到 4000；生产由 poker-server 托管 `dist/`。

---

## 6. 管理后台 poker-admin

```
管理员浏览器 ──SSH 隧道──▶ poker-admin/server :4100（只监听本机）
                              ├─ 读：直接查 MySQL（统计、玩家、战绩、流水、风控、收益报表）
                              └─ 写：game-api.js ──X-Internal-Key + X-Op-Id──▶ poker-server /internal :4010
```

- **为什么写操作要绕一圈**：玩家数据缓存在游戏服务内存里且只有它写库；后台直接改 MySQL 会被下一次写回覆盖。
- **安全**：
  - 管理员账号单独的 `admins` 表；登录要密码 + TOTP 两步验证；令牌 12 小时、带 `token_ver`（改密码 / 重置认证器 / 停用 / 退出所有设备即失效）；
  - 敏感操作再次要求验证码（5 分钟内免输）；
  - 只监听本机回环；CSP、`X-Frame-Options: DENY`、`no-store` 等安全头；
  - 每次写操作记 `admin_logs`，每个 `/api` 请求记访问日志。
- **可靠性**：写请求带操作号 `X-Op-Id`，超时 / 断网用同一个号重试；游戏服务 `idempotent()` 中间件 10 分钟内同一操作号只执行一次。
- **能力**：概况和趋势、用户管理（封禁、踢下线、调趣豆、重置密码、解绑邮箱、提现审核标记、登录 IP）、游戏上下架和服务费率、牌桌解散、充值提现（未入账充值人工处理、提现审核）、公告、小喇叭（撤回、禁言、敏感词）、客服工单（回复、结束）、互刷排查、收益报表、操作日志、管理员管理。**USDT 余额不能在后台改**（只能把未入账的充值入到指定用户，且不超过充值金额）。

---

## 7. 日志与可观测性

- `shared/logger.js`：控制台一行可读文本（pm2 收集）+ 每天一个 JSON 文件（`app-*.log` 全部、`error-*.log` 警告和错误），按天数自动清理。
- 字段名像密码、验证码、令牌、密钥的自动写成 `***`。
- 集中记录，不用每处手写：HTTP 请求（一个中间件）、Socket 事件（`handler` 包装）、趣豆变动（`Lobby.makeWallet`）、后台访问日志。

---

## 8. 扩展点

| 要做的事 | 改哪里 |
|---|---|
| 加一个游戏 | `shared/` 写规则 → `games/` 写牌桌类（继承 `BaseTable`，实现 `sit/leave/act/stateFor`，开局 `started`，结算走 `wallet` 和 `stat`）→ `lobby.js` 的 `GAMES`、`TABLE_CLASSES`、`STAKE_KEYS` → 前端 `VIEWS` 加组件、`gameRules.js` 写玩法说明 → 需要的话 `bots/` 加机器人 |
| 加一个和钱有关的配置项 | 加进 `STAKE_KEYS`，否则中高级场不会放大 |
| 牌桌在 `wallet` 之外押着钱 | 覆盖 `heldMap()`，否则关服 / 崩溃不会退 |
| 对局外的趣豆变动 | 改余额后调 `Lobby.logCoins`；赠送用 `giftCoins` |
| 用户字段拆成列 | 新迁移 + `USER_COLS`（和 `NUM_COLS` / `JSON_COLS`） |
| 后台新的写操作 | poker-server `/internal` 路由 → `game-api.js` → `app.js` 路由 + `audit()` |
| 调整场次桌数 / 门槛 / 倍数 | `shared/tiers.js` 的 `TIERS` |

## 9. 已知限制

- **单进程**：游戏服务不能水平扩展；要多实例需要把牌桌状态和用户缓存拆出去（如 Redis + 按游戏分片）。
- **重启打断牌局**：发布游戏服务会作废进行中的牌局（趣豆会退回），尽量低峰发布。
- **内存占用随用户数增长**：所有用户常驻内存，约 10 万用户规模；更大规模需要按需加载用户。
