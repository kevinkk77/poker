/**
 * @file 后台接口封装：令牌存在 localStorage，401 时触发 onUnauthorized（回到登录页）
 *
 * 敏感操作返回 403 { need: 'totp' } 时，弹框让管理员输入认证器上的 6 位验证码，
 * 带上请求头 X-Totp 自动重试；取消则按原错误抛出。页面代码不用关心两步验证。
 */
const TOKEN_KEY = 'poker_admin_token';

export const getToken = () => {
  try { return localStorage.getItem(TOKEN_KEY); } catch { return null; }
};
export const setToken = (t) => {
  try { t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY); } catch { /* 忽略 */ }
};

/** 令牌失效时的回调，由 App 设置 */
let onUnauthorized = () => {};
export const setOnUnauthorized = (fn) => { onUnauthorized = fn; };

/** 要验证码时的回调：(提示文字) => Promise<验证码 | null>，由 App 设置 */
let askTotp = async () => null;
export const setAskTotp = (fn) => { askTotp = fn; };

/**
 * 调用后台接口
 * @param {string} path 不含 /api 前缀
 * @param {{method?:string, body?:object}} [opts]
 */
export async function api(path, { method = 'GET', body, totp } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (totp) headers['X-Totp'] = totp;
  const res = await fetch(`/api${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (res.status === 403 && data.need === 'totp') {
    const code = await askTotp(data.error);
    if (code) return api(path, { method, body, totp: code });
  }
  if (!res.ok) {
    if (res.status === 401 && path !== '/login') onUnauthorized();
    const e = new Error(data.error || `请求失败（${res.status}）`);
    e.status = res.status;
    throw e;
  }
  return data;
}
