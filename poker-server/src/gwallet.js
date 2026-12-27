/**
 * @file gwallet 接口客户端（USDT 充值地址、充值记录、提现、推送验签）
 *
 * gwallet 是托管式多链钱包：给用户分配充值地址（ETH / BSC / TRON），监听链上充值，
 * 确认后推送给我们。接口文档见 docs/gwallet-api.md。
 *
 * 签名：X-Signature = hex(HMAC_SHA256(appSecret, 时间戳 + "\n" + METHOD + "\n" + 路径和查询 + "\n" + 原始 body))
 * 请求和推送用同一套签名规则、同一个 appSecret。
 */
import crypto from 'node:crypto';

/** 时间戳允许的误差（秒） */
const MAX_SKEW = 300;

/**
 * 计算签名
 * @param {string} secret appSecret
 * @param {string} ts 秒级时间戳字符串
 * @param {string} method GET / POST
 * @param {string} pathAndQuery 路径加查询参数（和实际发送的一模一样）
 * @param {string} body 原始 body，没有 body 时是空字符串
 */
export function sign(secret, ts, method, pathAndQuery, body = '') {
  return crypto.createHmac('sha256', secret).update(`${ts}\n${method}\n${pathAndQuery}\n${body}`).digest('hex');
}

/**
 * 校验 gwallet 推送的签名
 * @param {object} p
 * @param {string} p.appId 我们的 appId
 * @param {string} p.secret appSecret
 * @param {(name:string)=>string|undefined} p.header 读请求头
 * @param {string} p.pathAndQuery 推送地址的路径和查询（req.originalUrl）
 * @param {string} p.rawBody 原始 body 文本
 * @param {number} [p.now] 当前时间（毫秒），测试用
 * @returns {boolean}
 */
export function verifyNotify({ appId, secret, header, pathAndQuery, rawBody, now = Date.now() }) {
  const ts = header('x-timestamp') || '';
  const given = Buffer.from(header('x-signature') || '', 'hex');
  if (header('x-app-id') !== appId || !/^\d+$/.test(ts)) return false;
  if (Math.abs(now / 1000 - Number(ts)) > MAX_SKEW) return false;
  const expected = Buffer.from(sign(secret, ts, 'POST', pathAndQuery, rawBody), 'hex');
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

/**
 * 创建 gwallet 客户端
 * @param {object} cfg
 * @param {string} cfg.baseUrl 比如 https://gwallet.example.com（末尾不带 /）
 * @param {string} cfg.appId
 * @param {string} cfg.appSecret
 * @param {typeof fetch} [cfg.fetch] 测试时可替换
 * @param {number} [cfg.timeout=10000] 单次请求超时（毫秒）
 */
export function createGwallet({ baseUrl, appId, appSecret, fetch: fetchFn = globalThis.fetch, timeout = 10_000 }) {
  const base = baseUrl.replace(/\/+$/, '');

  /**
   * 调用接口。成功返回 data；失败抛出 Error（带 status、code）。
   * @param {'GET'|'POST'} method
   * @param {string} pathAndQuery
   * @param {object} [bodyObj]
   */
  async function call(method, pathAndQuery, bodyObj) {
    // 签名和发送用同一个 body 字符串
    const body = bodyObj === undefined ? '' : JSON.stringify(bodyObj);
    const ts = Math.floor(Date.now() / 1000).toString();
    const headers = { 'X-App-Id': appId, 'X-Timestamp': ts, 'X-Signature': sign(appSecret, ts, method, pathAndQuery, body) };
    if (body) headers['Content-Type'] = 'application/json';
    const res = await fetchFn(base + pathAndQuery, { method, headers, body: body || undefined, signal: AbortSignal.timeout(timeout) });
    let json = null;
    try { json = await res.json(); } catch { /* 非 JSON 响应 */ }
    if (!res.ok || json?.code !== 0) {
      const err = new Error(`gwallet ${method} ${pathAndQuery} → ${res.status} ${json?.message || ''}`.trim());
      err.status = res.status;
      err.gwMessage = json?.message || '';
      err.data = json?.data;
      throw err;
    }
    return json.data;
  }

  return {
    appId,
    appSecret,
    call,
    /**
     * 获取用户的充值地址（没有就创建；幂等，地址分配后永远不变）
     * @param {string} userId
     * @param {string[]} [chains]
     * @returns {Promise<{chain:string, chainType:string, address:string}[]>}
     */
    async addresses(userId, chains = ['eth', 'bsc', 'tron']) {
      const data = await call('POST', '/v1/addresses', { userId, chains });
      return data.addresses || [];
    },
    /**
     * 充值记录（按 depositId 升序），对账用
     * @param {number} afterId 只返回 depositId 大于它的
     * @param {number} [limit=200]
     */
    async deposits(afterId, limit = 200) {
      const data = await call('GET', `/v1/deposits?afterId=${afterId}&limit=${limit}`);
      return data.list || [];
    },
    /**
     * 发起提现（按 requestId 幂等：同一个单号、同样的参数重复提交不会转两次）
     * @param {{requestId:string, userId:string, chain:string, token:string, to:string, amount:string}} body
     * @returns {Promise<object>} gwallet 的提现记录
     */
    async withdraw(body) {
      return call('POST', '/v1/withdrawals', body);
    },
    /**
     * 按我们的单号查提现；gwallet 上没有这笔时返回 null
     * @param {string} requestId
     */
    async withdrawalByRequestId(requestId) {
      try {
        return await call('GET', `/v1/withdrawals?requestId=${encodeURIComponent(requestId)}`);
      } catch (e) {
        if (e.status === 404) return null;
        throw e;
      }
    },
  };
}
