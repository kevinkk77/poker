/**
 * @file HTTP 接口封装与前端通用常量
 *
 * 登录令牌保存在 localStorage 中，刷新页面后可自动恢复登录。
 * 所有 HTTP 请求都走 /api 前缀：开发时由 Vite 代理到后端，生产时由后端直接处理。
 */
import { T, lang } from './i18n.js';

/** localStorage 中保存令牌的键名 */
const TOKEN_KEY = 'quwan_token';

/** 读取已保存的令牌；隐私模式等环境下 localStorage 可能不可用，此时返回 null */
export const getToken = () => {
  try { return localStorage.getItem(TOKEN_KEY); } catch { return null; }
};

/** 保存令牌；传 null 则清除（退出登录） */
export const setToken = (t) => {
  try { t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY); } catch { /* 忽略 */ }
};

/**
 * 调用后端 HTTP 接口，自动带上登录令牌。
 *
 * @param {string} path 接口路径（不含 /api 前缀），如 '/auth/login'
 * @param {{method?:string, body?:object}} [options]
 * @returns {Promise<object>} 响应 JSON
 * @throws {Error} 请求失败时抛出，message 为服务端返回的错误提示，status 为 HTTP 状态码
 */
export async function api(path, { method = 'GET', body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`/api${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let data = {};
  try { data = await res.json(); } catch { /* 空响应 */ }
  if (!res.ok) {
    // message 是翻译后的提示（直接显示）；raw 是服务端原文（要按内容判断时用）
    const raw = data.error || T('请求失败 ({status})', { status: res.status });
    const err = new Error(T(raw));
    err.raw = raw;
    err.status = res.status;
    throw err;
  }
  return data;
}

/** 头像列表：用户的 avatar 字段是这里的下标。真人 0~11，12（🤖）专用于机器人 */
export const AVATARS = ['🐼', '🐯', '🦊', '🐸', '🐵', '🐨', '🐰', '🐻', '🐱', '🐶', '🦁', '🐷', '🤖'];

/** 趣豆数量的简短显示：10 万以上显示为“12.3万”（英文：123K、1.2M） */
export const formatCoins = (n) => {
  if (!(n >= 100000)) return String(n ?? 0);
  if (lang === 'en') return n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : `${Math.floor(n / 1e3)}K`;
  return T('{n}万', { n: (n / 10000).toFixed(1) });
};
