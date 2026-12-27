/**
 * @file 调用游戏服务（poker-server）的内部接口
 *
 * 玩家数据由游戏服务缓存并写库，后台不能直接改 users 表，所以改玩家 / 游戏的操作都转给游戏服务执行：
 *   封禁、踢下线、调整趣豆、重置密码、解绑邮箱、上下架游戏、解散牌桌、系统公告、提现审核、充值人工处理，
 * 以及读实时数据（谁在线、在哪张桌、内存里的最新余额）。两边配置同一个 INTERNAL_API_KEY。
 * 带 admin 参数的方法会把管理员用户名一起发过去，游戏服务的日志里能看到是谁操作的。
 */
import crypto from 'node:crypto';

/**
 * @param {object} cfg
 * @param {string} cfg.baseUrl 游戏服务地址，如 http://127.0.0.1:4000
 * @param {string} cfg.key INTERNAL_API_KEY
 * @param {number} [cfg.timeout=5000] 读接口超时
 * @param {number} [cfg.writeTimeout=15000] 写接口超时（提现审核通过要等提交 gwallet）
 * @param {number[]} [cfg.retryDelays] 写接口连不上 / 超时后的重试间隔（同一个操作号）
 * @param {typeof fetch} [cfg.fetch]
 */
export function createGameApi({ baseUrl, key, timeout = 5000, writeTimeout = 15000, retryDelays = [500, 2000], fetch: fetchFn = globalThis.fetch }) {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

  /**
   * 调用内部接口。写操作（POST）带一个操作号 X-Op-Id，游戏服务按它去重（internal-api.js 的 idempotent）：
   * 连不上 / 超时就用同一个操作号重试（retryDelays），已经执行过的直接拿到第一次的结果，不会执行两次。
   * 重试完还是没有响应，就报“结果未知”（504），提示管理员先刷新看结果，别直接再点一次。
   */
  async function call(method, path, body) {
    if (method === 'GET') return callOnce(method, path, body);
    const opId = crypto.randomUUID();
    for (let i = 0; ; i++) {
      try {
        return await callOnce(method, path, body, opId);
      } catch (e) {
        if (!e.network) throw e;
        if (i >= retryDelays.length) {
          const err = new Error('游戏服务没有及时响应，这次操作可能已经生效：请先刷新页面查看结果，再决定要不要重做');
          err.status = 504;
          throw err;
        }
        await sleep(retryDelays[i]);
      }
    }
  }

  async function callOnce(method, path, body, opId) {
    if (!base || !key) {
      const e = new Error('没有配置 GAME_SERVER_URL / INTERNAL_API_KEY，无法连接游戏服务');
      e.status = 503;
      throw e;
    }
    let res;
    try {
      res = await fetchFn(base + path, {
        method,
        headers: { 'X-Internal-Key': key, ...(body ? { 'Content-Type': 'application/json' } : {}), ...(opId ? { 'X-Op-Id': opId } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(opId ? writeTimeout : timeout),
      });
    } catch (err) {
      const e = new Error(`连不上游戏服务（${base}）：${err.message}`);
      e.status = 503;
      e.network = true;
      throw e;
    }
    let data = null;
    try { data = await res.json(); } catch { /* 空响应 */ }
    if (!res.ok) {
      const e = new Error(res.status === 401 ? '游戏服务拒绝了请求：INTERNAL_API_KEY 两边不一致'
        : res.status === 404 && !data ? '游戏服务没有开启内部接口（没设置 INTERNAL_API_KEY）'
          : data?.error || `游戏服务返回 ${res.status}`);
      e.status = data && (res.status === 404 || res.status === 400) ? res.status : 502; // 业务错误（参数不对、余额不足）原样转给前端
      throw e;
    }
    return data;
  }

  return {
    /** @returns {Promise<{online:number[], tables:Object<string,{game:string,id:number}>}>} */
    live: () => call('GET', '/internal/live'),
    /** @returns {Promise<{ok:true, user:{id:number, banned:boolean}}>} */
    setBanned: (uid, banned, admin) => call('POST', `/internal/users/${uid}/ban`, { banned, admin }),
    /** 玩家详情（内存里的最新数据），返回 { user } */
    userDetail: (uid) => call('GET', `/internal/users/${uid}`),
    kick: (uid, admin) => call('POST', `/internal/users/${uid}/kick`, { admin }),
    /** 调整趣豆，返回 { ok, coins } */
    adjustCoins: (uid, delta, reason, admin) => call('POST', `/internal/users/${uid}/coins`, { delta, reason, admin }),
    /** 重置密码，返回 { ok, tempPassword } */
    resetPassword: (uid, admin) => call('POST', `/internal/users/${uid}/password`, { admin }),
    unbindEmail: (uid, admin) => call('POST', `/internal/users/${uid}/email/unbind`, { admin }),
    /** 各游戏的状态，返回 { games } */
    games: () => call('GET', '/internal/games'),
    setGameHidden: (key, hidden, admin) => call('POST', `/internal/games/${encodeURIComponent(key)}`, { hidden, admin }),
    /** 有人的牌桌，返回 { tables } */
    /** 服务费基础费率，返回 { rates, max } */
    rake: () => call('GET', '/internal/rake'),
    setRake: (rates, admin) => call('POST', '/internal/rake', { rates, admin }),
    /** 免服务费门槛（趣豆少于它的赢家不收服务费） */
    setRakeFree: (freeBelow, admin) => call('POST', '/internal/rake-free', { freeBelow, admin }),
    /** 调整大厅游戏顺序，返回 { order, games } */
    setGameOrder: (order, admin) => call('POST', '/internal/game-order', { order, admin }),
    gameTables: (key) => call('GET', `/internal/games/${encodeURIComponent(key)}/tables`),
    dismissTable: (game, id, admin) => call('POST', `/internal/tables/${encodeURIComponent(game)}/${Number(id)}/dismiss`, { admin }),
    /** 系统公告，返回 { list, max } */
    announcements: () => call('GET', '/internal/announcements'),
    addAnnouncement: (text, level, admin) => call('POST', '/internal/announcements', { text, level, admin }),
    updateAnnouncement: (id, text, level, admin) => call('POST', `/internal/announcements/${encodeURIComponent(id)}`, { text, level, admin }),
    removeAnnouncement: (id, admin) => call('POST', `/internal/announcements/${encodeURIComponent(id)}/delete`, { admin }),
    /** 最近 50 条小喇叭，返回 { list } */
    horns: () => call('GET', '/internal/horns'),
    removeHorn: (id, admin) => call('POST', `/internal/horns/${encodeURIComponent(id)}/delete`, { admin }),
    /** 客服工单：回复（close = true 回复后结束）、直接结束，返回 { ticket } */
    replyTicket: (id, text, close, admin) => call('POST', `/internal/tickets/${encodeURIComponent(id)}/reply`, { text, close: !!close, admin }),
    closeTicket: (id, admin) => call('POST', `/internal/tickets/${encodeURIComponent(id)}/close`, { admin }),
    /** 小喇叭敏感词，返回 { builtin, custom } */
    hornWords: () => call('GET', '/internal/horn-words'),
    setHornWords: (words, admin) => call('POST', '/internal/horn-words', { words, admin }),
    /** 小喇叭禁言：days 1|3|7|30|0(永久)，null = 解除 */
    hornMute: (uid, days, reason, admin) => call('POST', `/internal/users/${uid}/horn-mute`, { days, reason, admin }),
    /** 开放的充提网络 { chains: ['tron', …] }（开放的链充值、提现都开放） */
    chains: () => call('GET', '/internal/chains'),
    setChains: (chains, admin) => call('POST', '/internal/chains', { chains, admin }),
    /** 提现审核规则，返回 { rules } */
    withdrawAudit: () => call('GET', '/internal/withdraw-audit'),
    withdrawFees: () => call('GET', '/internal/withdraw-fees'),
    setWithdrawFees: (fees, admin) => call('POST', '/internal/withdraw-fees', { fees, admin }),
    setWithdrawAudit: (rules, admin) => call('POST', '/internal/withdraw-audit', { rules, admin }),
    /** 标记 / 取消某个玩家的提现都要审核 */
    setUserWithdrawAudit: (uid, on, admin) => call('POST', `/internal/users/${uid}/withdraw-audit`, { on, admin }),
    /** 提现审核通过 / 拒绝，返回 { ok, withdrawal } */
    approveWithdrawal: (rid, admin) => call('POST', `/internal/withdrawals/${encodeURIComponent(rid)}/approve`, { admin }),
    rejectWithdrawal: (rid, reason, admin) => call('POST', `/internal/withdrawals/${encodeURIComponent(rid)}/reject`, { reason, admin }),
    /** 人工处理未入账的充值 { action: credit|ignore, uid?, usdt?, note }，返回 { ok, deposit } */
    resolveDeposit: (id, body, admin) => call('POST', `/internal/deposits/${Number(id)}/resolve`, { ...body, admin }),
    /** 游戏服务的错误日志：有日志的日期 { dates }、某天的日志 { list, total, page, size, truncated } */
    logDates: () => call('GET', '/internal/logs/dates'),
    logs: (opts) => call('GET', `/internal/logs?${new URLSearchParams(opts)}`),
  };
}
