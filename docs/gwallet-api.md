# gwallet API 集成文档

gwallet 是托管式多链钱包服务，给接入方（下文称"应用"）提供：

- 为用户分配**充值地址**（ETH / BSC / TRON）
- 监听链上**充值**，确认后**推送**给应用
- 按应用的指令发起**提现**，结果推送给应用

**用户余额由应用自己记账，gwallet 不保存用户余额。** gwallet 只负责链上地址、链上转账，以及"同一笔提现最多转出一次"。

---

## 1. 基本信息

### 1.1 Base URL

| 环境 | Base URL | 网络 |
|---|---|---|
| 正式 | `https://<gwallet 正式域名>` | ETH 主网 / BSC 主网 / TRON 主网 |
| 测试 | `https://<gwallet 测试域名>` | Sepolia / BSC Testnet / TRON Nile |
| 本地开发 | `http://localhost:3000` | 由 gwallet 部署的 `NETWORK` 决定 |

具体域名由 gwallet 运维提供。所有业务接口都在 `/v1/` 下。

### 1.2 接入前需要拿到的东西

由 gwallet 管理员在管理后台创建应用后提供：

| 项 | 说明 |
|---|---|
| `appId` | 应用标识，比如 `g1` |
| `appSecret` | 签名密钥，**只在创建或重置时显示一次**。只放在应用服务端，不能下发到前端或 App |
| 推送地址 `notify_url` | 应用提供一个 HTTPS 地址，由 gwallet 管理员配置，用来接收充值和提现结果推送 |

### 1.3 支持的链和币种（正式网）

| chain | 币种 | 精度 | 充值 | 提现 |
|---|---|---|---|---|
| `eth` | USDT、USDC | 6 | ✓ | 按 gwallet 配置开放 |
| `bsc` | USDT、USDC | **18** | ✓ | 按 gwallet 配置开放 |
| `tron` | USDT、USDC | 6 | ✓ | 按 gwallet 配置开放 |

- 链名一律小写：`eth` / `bsc` / `tron`；币种一律大写：`USDT` / `USDC`。
- **只支持上表里的代币。** 原生币（ETH / BNB / TRX）转到充值地址**不会入账**，也不能提现。
- 每条链开放哪些币种可以提现，由 gwallet 部署时的配置决定，以对接时 gwallet 方给出的为准。没开放的会返回 `400 token xxx not supported on <chain>`。
- 金额在接口里一律用**按代币单位的十进制字符串**，比如 `"12.5"` 就是 12.5 USDT，应用不用自己处理精度。另有 `amountRaw` 字段，是链上最小单位的整数字符串，可以用来核对。

---

## 2. 认证（签名）

所有 `/v1/*` 接口都要带 3 个请求头：

| Header | 说明 |
|---|---|
| `X-App-Id` | 应用 ID |
| `X-Timestamp` | 当前 Unix 时间，**秒**，整数字符串。和 gwallet 服务器时间相差不能超过 300 秒 |
| `X-Signature` | 签名，小写十六进制 |
| `Content-Type` | 有 body 的请求必须是 `application/json` |

### 2.1 签名算法

```
待签名串  = X-Timestamp + "\n" + METHOD + "\n" + PATH_AND_QUERY + "\n" + RAW_BODY
X-Signature = hex( HMAC_SHA256( appSecret, 待签名串 ) )
```

| 部分 | 说明 |
|---|---|
| `METHOD` | 大写，`GET` / `POST` |
| `PATH_AND_QUERY` | 路径加查询参数，**和实际发出的一模一样**（参数顺序、URL 编码都不能变），不含域名。比如 `/v1/withdrawals?requestId=wd_001` |
| `RAW_BODY` | **实际发出的 body 原文**。GET 请求或没有 body 时是空字符串，但前面的 `\n` 还要保留 |

注意：
- **用同一个字符串签名和发送 body。** 先 `JSON.stringify` 得到字符串，签名用它，发送也用它。不要签名用一份、发送时让 HTTP 库重新序列化一份：空格和字段顺序变了，签名就对不上。
- 时间戳用秒，不是毫秒。服务器要开 NTP 对时。
- 如果 gwallet 部署在会改写路径的反向代理后面（比如去掉前缀），签名路径以 gwallet 收到的为准，对接时和 gwallet 运维确认。

### 2.2 示例（Node.js）

```js
const crypto = require('crypto');

async function call(method, pathAndQuery, bodyObj) {
  const body = bodyObj === undefined ? '' : JSON.stringify(bodyObj);
  const ts = Math.floor(Date.now() / 1000).toString();
  const sig = crypto.createHmac('sha256', APP_SECRET)
    .update(`${ts}\n${method}\n${pathAndQuery}\n${body}`)
    .digest('hex');
  const res = await fetch(BASE_URL + pathAndQuery, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-App-Id': APP_ID, 'X-Timestamp': ts, 'X-Signature': sig },
    body: body || undefined,
  });
  return { status: res.status, json: await res.json() };
}
```

---

## 3. 响应格式和错误码

### 3.1 统一格式

成功：
```json
{ "code": 0, "data": { ... } }
```
失败：
```json
{ "code": 400, "message": "invalid userId" }
```

- 失败时 `code` 等于 HTTP 状态码，`message` 是英文的错误原因，方便记日志和排查，**不要直接展示给终端用户**。
- 每个响应都带 `X-Request-Id` 响应头。请求时也可以自己传 `X-Request-Id`，排查问题时把它提供给 gwallet 方。

### 3.2 HTTP 状态码

| HTTP | code | 含义 | 应用应该怎么做 |
|---|---|---|---|
| 200 | 0 | 成功；提现接口里表示"这个 requestId 已经提交过，返回原来那笔" | 正常处理 |
| 201 | 0 | 提现新建成功 | 正常处理 |
| 400 | 400 | 参数错误或业务校验不通过 | **不要原样重试**，修正参数 |
| 401 | 401 | 认证失败 | 检查签名、时间、appId，不要重试 |
| 404 | 404 | 记录不存在（只能查到本应用的数据） | 按业务处理 |
| 409 | 409 | 同一个 requestId 已用于**参数不同**的另一笔提现 | 人工排查，**不要换单号重试** |
| 500 | 500 | gwallet 内部错误 | 可以用**同样的参数**重试 |
| 502/503/504、超时、连接失败 | — | 网络或网关问题，结果不确定 | 见第 6 节 |

### 3.3 常见 `message`

| message | 说明 |
|---|---|
| `missing auth headers` | 缺少 `X-App-Id` / `X-Timestamp` / `X-Signature` |
| `timestamp out of range` | 时间戳不是整数秒，或和服务器相差超过 300 秒 |
| `invalid app` | appId 不存在或应用已停用 |
| `bad signature` | 签名不对 |
| `invalid json` | body 不是合法的 JSON |
| `invalid userId` | userId 格式不对 |
| `chains must be a non-empty array` / `unsupported chain: xxx` | chains 参数不对 |
| `invalid requestId` | requestId 格式不对 |
| `invalid chain` / `withdraw not enabled on <chain>` | 链名不对，或这条链没开放提现 |
| `token xxx not supported on <chain>` | 这条链不支持（或没开放）这个币种提现 |
| `amount must be a decimal string, e.g. "12.5"` | amount 必须是字符串 |
| `amount has more than N decimals` | 小数位超过代币精度 |
| `amount below minimum X` / `amount above maximum X` | 低于单笔最小或高于单笔最大 |
| `invalid to address` / `invalid to address checksum` | 收款地址格式或校验和不对 |
| `to address is a token contract` | 收款地址是代币合约 |
| `to address is a system wallet` | 收款地址是 gwallet 的系统钱包 |
| `to address is an internal deposit address, transfer in your own ledger instead` | 收款地址是 gwallet 分配的用户充值地址，内部转账请在应用自己的账上做 |
| `requestId already used with different parameters` | 409，见上 |
| `deposit not found` / `withdrawal not found` | 记录不存在 |
| `withdrawal not found or not final yet` | 重推时，提现还没到最终状态 |
| `internal error` | 500 |

### 3.4 参数格式

| 参数 | 规则 |
|---|---|
| `userId` | 应用自己的用户 ID，1~128 位，只能包含字母、数字和 `_ . : @ -` |
| `requestId` | 应用自己的提现单号，1~64 位，只能包含字母、数字和 `_ . : -`，**本应用内唯一** |
| `amount` | 十进制字符串，比如 `"12.5"`；不能是 JSON 数字；小数位不超过代币精度 |
| EVM 地址 | `0x` 加 40 位十六进制；大小写混合时必须符合 EIP-55 校验和 |
| TRON 地址 | `T` 开头的 base58 地址 |

---

## 4. 接口

### 4.1 获取充值地址（没有就创建）

`POST /v1/addresses`

请求：
```json
{ "userId": "u_1001", "chains": ["eth", "bsc", "tron"] }
```

| 字段 | 必填 | 说明 |
|---|---|---|
| `userId` | 是 | 应用的用户 ID |
| `chains` | 否 | 要哪些链的地址，不传就是全部 `["eth","bsc","tron"]` |

响应 200：
```json
{
  "code": 0,
  "data": {
    "userId": "u_1001",
    "addresses": [
      { "chain": "eth",  "chainType": "evm",  "address": "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" },
      { "chain": "bsc",  "chainType": "evm",  "address": "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" },
      { "chain": "tron", "chainType": "tron", "address": "TEkxiTehnzSmSe2XqrBj4w32RUN966rdz8" }
    ]
  }
}
```

- **幂等**：同一个 userId 多次调用返回同一个地址，地址分配后永远不变，可以放心重试，应用也可以缓存。
- **ETH 和 BSC 是同一个地址**，但两条链的余额、充值记录是分开的。给用户展示时要讲清楚"在哪条链上转"。
- 不同应用的 userId 互不影响，同一个 userId 在不同应用下是不同的地址。

### 4.2 查询充值地址（不创建）

`GET /v1/addresses?userId=u_1001`

响应 200，格式同 4.1。这个用户还没有地址时，`addresses` 是空数组 `[]`。

### 4.3 充值记录列表

`GET /v1/deposits?userId=&chain=&token=&afterId=&limit=`

| 参数 | 必填 | 说明 |
|---|---|---|
| `userId` | 否 | 只看这个用户 |
| `chain` | 否 | `eth` / `bsc` / `tron` |
| `token` | 否 | `USDT` / `USDC` |
| `afterId` | 否 | 只返回 `depositId` 大于它的记录，默认 0 |
| `limit` | 否 | 每页条数，默认 50，最大 200 |

按 `depositId` **升序**返回。翻页时，下一页的 `afterId` 传本页最后一条的 `depositId`；返回的条数少于 `limit` 就说明到底了。适合用来对账或补漏。

响应 200：
```json
{
  "code": 0,
  "data": {
    "list": [
      {
        "event": "deposit.confirmed",
        "depositId": 101,
        "appId": "g1",
        "userId": "u_1001",
        "chain": "eth",
        "token": "USDT",
        "contract": "0xdAC17F958D2ee523a2206206994597C13D831ec7",
        "txHash": "0x5c8e...e1a2",
        "logIndex": 3,
        "from": "0x1234...abcd",
        "to": "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
        "amount": "12.5",
        "amountRaw": "12500000",
        "decimals": 6,
        "blockNumber": 21000000,
        "blockTime": "2026-12-01T08:00:00.000Z",
        "createdAt": "2026-12-01T08:02:31.000Z",
        "notifyStatus": "success",
        "notifyAttempts": 1,
        "notifiedAt": "2026-12-01T08:02:33.000Z"
      }
    ]
  }
}
```

| 字段 | 说明 |
|---|---|
| `depositId` | gwallet 的充值 ID，**应用入账去重用它** |
| `txHash` + `logIndex` | 链上唯一标识。同一笔交易里可能有多笔转账，logIndex 区分 |
| `amount` / `amountRaw` / `decimals` | 金额（代币单位）/ 链上最小单位整数 / 精度 |
| `from` / `to` | 付款地址 / 用户充值地址 |
| `notifyStatus` | 推送状态：`pending` 待推送 / `success` 已推送 / `failed` 重试多次仍失败 |

只有**已确认**的充值才会出现在这里，不存在"未确认"状态：ETH 12 个确认、BSC 15 个确认、TRON 区块固化（约 1 分钟）。

### 4.4 充值详情

`GET /v1/deposits/{depositId}`

响应 200，`data` 是一条记录，格式同 4.3 列表里的元素。不存在或不属于本应用时返回 404。

### 4.5 重新推送充值

`POST /v1/deposits/{depositId}/renotify`，body 为空。

不管之前推送成功还是失败，都重置为待推送，几秒内重新推送一次。

响应 200：
```json
{ "code": 0, "data": { "depositId": 101, "notifyStatus": "pending" } }
```

### 4.6 发起提现

`POST /v1/withdrawals`

请求：
```json
{
  "requestId": "wd_20261202_0001",
  "userId": "u_1001",
  "chain": "eth",
  "token": "USDT",
  "to": "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2",
  "amount": "12.5"
}
```

| 字段 | 必填 | 说明 |
|---|---|---|
| `requestId` | 是 | 应用的提现单号，**幂等键**，见第 6 节 |
| `userId` | 是 | 发起提现的用户 |
| `chain` | 是 | `eth` / `bsc` / `tron` |
| `token` | 是 | `USDT` / `USDC`（以开放的为准） |
| `to` | 是 | 收款地址 |
| `amount` | 是 | 金额字符串 |

响应：
- **201**：新建成功；
- **200**：这个 requestId 已经提交过，而且参数完全一样，返回原来那笔，**不会再转一次**；
- **409**：这个 requestId 已经用过，但参数不同，`data` 里是原来那笔。

```json
{
  "code": 0,
  "data": {
    "withdrawalId": 88,
    "requestId": "wd_20261202_0001",
    "appId": "g1",
    "userId": "u_1001",
    "chain": "eth",
    "token": "USDT",
    "contract": "0xdAC17F958D2ee523a2206206994597C13D831ec7",
    "to": "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2",
    "amount": "12.5",
    "amountRaw": "12500000",
    "decimals": 6,
    "status": "pending",
    "reason": null,
    "txHash": null,
    "blockNumber": null,
    "createdAt": "2026-12-02T09:00:00.000Z",
    "updatedAt": "2026-12-02T09:00:00.000Z",
    "notifyStatus": null,
    "notifyAttempts": 0
  }
}
```

**返回成功只表示提现单已经受理，不表示已经到账。** 真正的转账由 gwallet 后台异步执行，结果通过推送告诉应用（第 5 节），也可以主动查询。

### 4.7 查询提现

| 接口 | 用途 |
|---|---|
| `GET /v1/withdrawals/{withdrawalId}` | 按 gwallet 的提现 ID 查 |
| `GET /v1/withdrawals?requestId=wd_20261202_0001` | 按应用的单号查。**发起提现超时、不知道有没有成功时用这个** |
| `GET /v1/withdrawals?userId=&afterId=&limit=` | 列表，按 `withdrawalId` 升序，翻页方式同 4.3 |

单条查询返回 `{ "code": 0, "data": { ...同 4.6... } }`，列表返回 `{ "code": 0, "data": { "list": [ ... ] } }`。查不到时返回 404。

### 4.8 提现状态

| status | 含义 | 是否最终状态 | 推送事件 |
|---|---|---|---|
| `review` | 待人工审核（金额大或超过 24 小时额度） | 否 | — |
| `pending` | 排队等待发送 | 否 | — |
| `sending` | 交易已发出，等待链上确认 | 否 | — |
| `manual` | 链上结果不明，等待 gwallet 人工核实（极少出现） | 否 | — |
| `done` | **已到账** | 是 | `withdrawal.completed` |
| `failed` | **确定没有转出**（比如交易执行失败），`reason` 是原因 | 是 | `withdrawal.failed` |
| `rejected` | **审核被拒绝**，没有转出，`reason` 是拒绝原因 | 是 | `withdrawal.rejected` |

```
review ──通过──▶ pending ──▶ sending ──▶ done
   │                │            │
   └──拒绝──▶ rejected   └─▶ failed   └─▶ manual ──人工核实──▶ done / failed
```

- `notifyStatus` 在提现到达最终状态之前是 `null`，到达后为 `pending` / `success` / `failed`。
- `done` 时 `txHash`、`blockNumber` 是实际到账的交易。确认数：ETH 12、BSC 15、TRON 区块固化。

### 4.9 重新推送提现结果

`POST /v1/withdrawals/{withdrawalId}/renotify`，body 为空。

只有最终状态（`done` / `failed` / `rejected`）的提现可以重推，否则返回 404 `withdrawal not found or not final yet`。

响应 200：
```json
{ "code": 0, "data": { "withdrawalId": 88, "notifyStatus": "pending" } }
```

### 4.10 健康检查

`GET /health`，不需要签名，返回 `{ "ok": true }`。给负载均衡和监控用。

---

## 5. 推送（gwallet → 应用）

### 5.1 什么时候推送

| 事件 | 时机 |
|---|---|
| `deposit.confirmed` | 一笔充值达到确认数 |
| `withdrawal.completed` | 提现已到账 |
| `withdrawal.failed` | 提现确定没有转出 |
| `withdrawal.rejected` | 提现审核被拒绝 |

中间状态（`review` / `pending` / `sending` / `manual`）**不推送**，需要的话主动查询。

### 5.2 请求格式

```
POST <notify_url>
Content-Type: application/json
X-App-Id: g1
X-Timestamp: 1796202270
X-Signature: <签名>

<JSON body>
```

**签名规则和应用调用 gwallet 完全一样**，用同一个 `appSecret`。`PATH_AND_QUERY` 是 notify_url 的路径加查询参数：

```
X-Signature = hex( HMAC_SHA256( appSecret, X-Timestamp + "\nPOST\n" + notify_url 的路径和查询 + "\n" + RAW_BODY ) )
```

充值推送的 body 和 4.3 列表里的元素一样，不含 `notifyStatus` 等推送字段：
```json
{ "event": "deposit.confirmed", "depositId": 101, "appId": "g1", "userId": "u_1001",
  "chain": "eth", "token": "USDT", "contract": "0xdAC17F958D2ee523a2206206994597C13D831ec7",
  "txHash": "0x5c8e...e1a2", "logIndex": 3, "from": "0x1234...abcd", "to": "0x8C16...c3bc",
  "amount": "12.5", "amountRaw": "12500000", "decimals": 6,
  "blockNumber": 21000000, "blockTime": "2026-12-01T08:00:00.000Z", "createdAt": "2026-12-01T08:02:31.000Z" }
```

提现推送的 body 和 4.6 的 `data` 一样，多一个 `event` 字段，不含推送字段：
```json
{ "event": "withdrawal.completed", "withdrawalId": 88, "requestId": "wd_20261202_0001", "appId": "g1",
  "userId": "u_1001", "chain": "eth", "token": "USDT", "contract": "0xdAC17F958D2ee523a2206206994597C13D831ec7",
  "to": "0x24C8...ae22", "amount": "12.5", "amountRaw": "12500000", "decimals": 6,
  "status": "done", "reason": null, "txHash": "0x9f3a...77c0", "blockNumber": 21000123,
  "createdAt": "2026-12-02T09:00:00.000Z", "updatedAt": "2026-12-02T09:03:10.000Z" }
```

### 5.3 应用如何响应

- 验签通过、处理成功（或者发现已经处理过）就返回 **HTTP 2xx**，body 内容不限。
- 返回非 2xx、超过 10 秒没响应、连接失败，都算推送失败，会重试：从 30 秒开始，每次间隔翻倍（30s、1m、2m、4m…，最长 1 小时一次），默认最多 15 次。还是失败的，状态变为 `failed`，可以调重推接口（4.5 / 4.9）再推。
- **推送至少一次，可能重复。** 应用必须去重：充值按 `depositId`，提现按 `withdrawalId`（或 `requestId`）。
- 推送不保证顺序。

### 5.4 接收端验签示例（Node.js / Express）

```js
app.post('/gwallet/notify', express.json({ verify: (req, _res, buf) => { req.rawBody = buf.toString('utf8'); } }), async (req, res) => {
  const ts = req.get('X-Timestamp');
  const sig = req.get('X-Signature') || '';
  if (req.get('X-App-Id') !== APP_ID || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return res.status(401).end();
  const expected = crypto.createHmac('sha256', APP_SECRET)
    .update(`${ts}\nPOST\n${req.originalUrl}\n${req.rawBody}`).digest();
  const given = Buffer.from(sig, 'hex');
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return res.status(401).end();

  const e = req.body;
  if (e.event === 'deposit.confirmed') await creditDepositOnce(e);           // 按 depositId 去重后给用户加余额
  else if (e.event === 'withdrawal.completed') await markWithdrawDone(e);     // 标记成功
  else if (e.event === 'withdrawal.failed' || e.event === 'withdrawal.rejected') await refundOnce(e); // 按 withdrawalId 去重后退回余额
  res.status(200).send('ok');
});
```

要用**原始 body 文本**验签，不能把解析后的对象重新序列化。

---

## 6. 幂等、超时和重试

### 6.1 各接口能不能重试

| 接口 | 幂等 | 重试方式 |
|---|---|---|
| `POST /v1/addresses` | 是 | 原样重试 |
| 所有 GET | 是 | 原样重试 |
| `POST .../renotify` | 是（多推一次而已） | 原样重试 |
| `POST /v1/withdrawals` | **按 requestId 幂等** | **用同一个 requestId、同样的参数重试** |

注意：重试时要**重新计算时间戳和签名**，因为时间戳有 300 秒有效期。

### 6.2 提现的 requestId 规则（最重要）

1. 应用为每一笔用户提现生成**唯一**的 requestId，并**先存进自己的数据库**，再调用 gwallet。
2. gwallet 保证：同一个应用、同一个 requestId，**最多只建一笔提现、最多只转出一次**。并发重复提交也一样。
3. 调用超时、连接断开、收到 5xx 时，结果不确定。**用同一个 requestId 和同样的参数重试**，或者用 `GET /v1/withdrawals?requestId=` 查询：
   - 查到了：说明已经受理，以查询结果为准；
   - 404：说明没有受理，用**同一个 requestId** 再提交。
4. **绝对不要因为超时就换一个新 requestId 重新提交。** 新单号会被当成新的一笔，可能导致用户收到两笔钱。
5. 同一个 requestId 换了参数（金额、地址等）再提交会返回 409，原来那笔不受影响。

### 6.3 超时建议

| 项 | 建议 |
|---|---|
| 调用 gwallet 的超时 | 10 秒左右 |
| 重试 | 指数退避，比如 1s、2s、4s…，最多几次，然后转为定时任务按 requestId 查询 |
| 接收推送 | 10 秒内返回。耗时操作放到异步队列里，先返回 2xx |

### 6.4 对账建议

推送是主要的通知方式，再加一个定时对账兜底：
- **充值**：记住已处理的最大 `depositId`，定时用 `GET /v1/deposits?afterId=` 拉取新记录，按 `depositId` 去重入账。
- **提现**：对自己系统里"已提交、还没有最终结果"的提现，定时用 `GET /v1/withdrawals?requestId=` 查询。超过 1 小时还没有结果的，联系 gwallet 方。

---

## 7. 业务规则

### 7.1 充值入账流程

```
用户  ──转 USDT──▶  充值地址(链上)
                     │ gwallet 扫块，等待确认(ETH 12 块 / BSC 15 块 / TRON 固化)
                     ▼
               记录充值 depositId ──推送 deposit.confirmed──▶ 应用
                                                            │ 验签 → 按 depositId 去重 → 给 userId 加余额 → 返回 2xx
```

- **只有收到推送（或查询到记录）才能给用户加余额**，不要根据前端或用户提供的交易哈希入账。
- 一笔链上交易里如果有多笔转账，每一笔都是一条单独的充值记录（`logIndex` 不同）。
- 转错币种（比如原生币 ETH）、转错链、转到没分配过的地址，都不会入账，需要人工处理。
- gwallet 会自动把充值地址里的钱归集到系统钱包，这对应用透明，不影响应用记账。

### 7.2 提现扣款流程

```
用户申请提现
  │ 应用: 校验用户余额够不够 → 扣减(冻结)余额 → 生成 requestId 并落库   ← 同一个数据库事务
  ▼
POST /v1/withdrawals (requestId)
  │ 400 → 参数或规则不通过，没有建单 → 应用退回余额
  │ 201/200 → 已受理，等待结果
  │ 超时/5xx → 同一个 requestId 重试或查询(第 6 节)，不要退余额
  ▼
推送 / 查询得到最终结果
  ├─ withdrawal.completed → 提现成功，扣款生效
  ├─ withdrawal.failed    → 没有转出，按 withdrawalId 去重后退回余额
  └─ withdrawal.rejected  → 审核拒绝，没有转出，按 withdrawalId 去重后退回余额
```

- **余额不足由应用判断。** gwallet 不知道用户余额，不会返回"余额不足"。应用必须在调用前完成校验和扣减。
- **只有收到 400（没有建单）、`failed` 或 `rejected` 才能退回余额。** 超时、5xx、`pending`、`sending`、`review`、`manual` 都**不能**退。
- 提现从应用自己的热钱包转出，**链上手续费由 gwallet 热钱包支付**，到账金额等于 `amount`。要不要向用户收手续费，由应用自己在账上处理。

### 7.3 提现风控规则

具体数值由 gwallet 部署配置决定，下表是默认值，以对接时 gwallet 方给出的为准：

| 规则 | 默认值 | 结果 |
|---|---|---|
| 单笔最小 | 1 | 低于它返回 400 |
| 单笔最大 | 10000 | 高于它返回 400 |
| 单笔 ≥ 审核金额 | 1000 | 进入 `review`，人工审核 |
| 本应用这条链这个币种，**滚动 24 小时**提现总额（不含 failed / rejected）加上这一笔会超过每日限额 | 50000 | 进入 `review`，人工审核 |
| 收款地址是代币合约、gwallet 系统钱包、gwallet 分配的用户充值地址 | — | 400 |

- 进入 `review` 不是失败。审核通过后会正常转出，拒绝后推送 `withdrawal.rejected`。
- 24 小时额度是**整个应用**在这条链、这个币种上的合计，不是按用户统计。应用如果要按用户限额，需要自己控制。

### 7.4 热钱包余额不足

应用热钱包里的代币或手续费（ETH / BNB / TRX）不够时，提现**不会失败**，会停在 `pending` 排队，gwallet 同时告警。补足余额后自动继续发送。应用这边不需要做什么，等待推送即可。长时间停在 `pending` 的话，请联系 gwallet 方。

### 7.5 `manual` 状态

极少数情况下（比如交易发出后被节点丢弃、结果无法自动判断），提现会进入 `manual`，由 gwallet 人工到区块浏览器核实，然后标记为 `done` 或 `failed`，再推送结果。在此之前**不要退款，也不要重新提交**。

---

## 8. 完整调用示例（curl）

下面的脚本完成：签名 → 获取充值地址 → 发起提现 → 按单号查询。需要 bash、openssl、curl。

```bash
#!/usr/bin/env bash
set -euo pipefail

BASE_URL="https://gwallet.example.com"   # 换成实际地址
APP_ID="g1"
APP_SECRET="<appSecret>"                 # 不要写进代码仓库

# 用法: gw <METHOD> <PATH_AND_QUERY> [BODY]
gw() {
  local method="$1" path="$2" body="${3:-}"
  local ts sig
  ts=$(date +%s)
  sig=$(printf '%s\n%s\n%s\n%s' "$ts" "$method" "$path" "$body" \
        | openssl dgst -sha256 -hmac "$APP_SECRET" -hex | awk '{print $NF}')
  if [ -n "$body" ]; then
    curl -sS -X "$method" "$BASE_URL$path" \
      -H 'Content-Type: application/json' \
      -H "X-App-Id: $APP_ID" -H "X-Timestamp: $ts" -H "X-Signature: $sig" \
      --data-raw "$body"
  else
    curl -sS -X "$method" "$BASE_URL$path" \
      -H "X-App-Id: $APP_ID" -H "X-Timestamp: $ts" -H "X-Signature: $sig"
  fi
  echo
}

# 1. 获取用户 u_1001 的充值地址
gw POST /v1/addresses '{"userId":"u_1001","chains":["eth","bsc","tron"]}'

# 2. 查询这个用户的充值记录
gw GET '/v1/deposits?userId=u_1001&limit=20'

# 3. 发起提现(应用已经扣过用户余额，requestId 已存库)
REQ_ID="wd_20261202_0001"
gw POST /v1/withdrawals "{\"requestId\":\"$REQ_ID\",\"userId\":\"u_1001\",\"chain\":\"tron\",\"token\":\"USDT\",\"to\":\"TEkxiTehnzSmSe2XqrBj4w32RUN966rdz8\",\"amount\":\"12.5\"}"

# 4. 同一个 requestId 再发一次: 返回 200 和同一笔，不会重复转账
gw POST /v1/withdrawals "{\"requestId\":\"$REQ_ID\",\"userId\":\"u_1001\",\"chain\":\"tron\",\"token\":\"USDT\",\"to\":\"TEkxiTehnzSmSe2XqrBj4w32RUN966rdz8\",\"amount\":\"12.5\"}"

# 5. 按单号查询状态
gw GET "/v1/withdrawals?requestId=$REQ_ID"
```

注意：
- `printf '%s\n%s\n%s\n%s'` 正好拼出 `ts\nMETHOD\nPATH\nBODY`，末尾没有多余的换行。GET 请求 body 为空，签名串以 `\n` 结尾。
- 签名用的 `PATH_AND_QUERY` 必须和 curl 实际请求的完全一样。查询参数里有特殊字符时，先 URL 编码好，签名和请求用同一个编码后的字符串。
- body 用 `--data-raw` 原样发送，不能被修改。

---

## 9. 接入检查清单

- [ ] `appSecret` 只存在服务端，没有进代码仓库和日志
- [ ] 服务器开了 NTP 对时，时间戳用秒
- [ ] 签名用发送的原始 body 字符串
- [ ] 推送接收端已验签、按 `depositId` / `withdrawalId` 去重、10 秒内返回 2xx
- [ ] 提现前先扣余额并保存 requestId；超时只用同一个 requestId 重试或查询
- [ ] 只在 400、`failed`、`rejected` 时退回余额
- [ ] 有定时对账（充值按 afterId 拉取，提现按 requestId 查询）
- [ ] 给用户展示充值地址时写明链名；BSC 上的 USDT/USDC 精度是 18，统一用接口返回的 `amount` 字符串
