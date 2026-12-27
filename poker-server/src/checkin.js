/**
 * @file 每日福利：连续打卡、领取每日任务奖励（规则和数额在 shared/daily.js）
 *
 * 打卡：每天（北京时间）一次，连续第 1~7 天依次领 100 ~ 300 趣豆，第 8 天重新从第 1 天算，断签也从头算。
 * 任务：对局时 Lobby 的 wallet.stat 记进度（recordTaskRound），完成后在这里领取。
 * 打卡和领任务都要先绑定邮箱（验证过的），防止开小号刷趣豆。
 * 两个函数都是同步的（判断和发豆之间没有 await），同一用户同时发两次请求也只会领到一次。
 */
import { checkinDay } from '../../shared/currency.js';
import { checkinState, taskProgress } from '../../shared/daily.js';

/**
 * 打卡。
 * @param {{db:object, lobby:import('./lobby.js').Lobby}} deps
 * @param {number} uid
 * @param {number} [now]
 * @returns {{ok:true, amount:number, day:string, days:number, streak:number}|{error:string}}
 */
export function checkin({ db, lobby }, uid, now = Date.now()) {
  const u = db.getUser(uid);
  if (!u || u.bot) return { error: '用户不存在' };
  if (!u.emailVerified) return { error: '打卡需要先绑定邮箱（个人中心 · 设置）' };
  const st = checkinState(u, now);
  if (st.done) return { error: '今天已经打过卡了，明天再来吧' };
  const day = checkinDay(now);
  const days = (u.checkinDays || 0) + 1;
  db.updateUser(uid, { lastCheckin: day, checkinStreak: st.next, checkinDays: days });
  lobby.giftCoins(uid, st.reward, 'checkin', `连签第 ${st.next} 天${st.bonus ? `（VIP 加成 ${st.bonus}%）` : ''}`); // 送的趣豆不能换回 USDT
  return { ok: true, amount: st.reward, day, days, streak: st.next };
}

/**
 * 领取一个已完成的每日任务的奖励。
 * @param {{db:object, lobby:import('./lobby.js').Lobby}} deps
 * @param {number} uid
 * @param {string} id 任务 id（见 DAILY_TASKS）
 * @returns {{ok:true, amount:number}|{error:string}}
 */
export function claimTask({ db, lobby }, uid, id, now = Date.now()) {
  const u = db.getUser(uid);
  if (!u || u.bot) return { error: '用户不存在' };
  if (!u.emailVerified) return { error: '领取任务奖励需要先绑定邮箱（个人中心 · 设置）' };
  const task = taskProgress(u.tasks, now).find((t) => t.id === id);
  if (!task) return { error: '任务不存在' };
  if (task.claimed) return { error: '这个任务的奖励已经领过了' };
  if (!task.done) return { error: '任务还没完成' };
  db.updateUser(uid, { tasks: { ...u.tasks, claimed: [...(u.tasks.claimed || []), id] } });
  lobby.giftCoins(uid, task.reward, 'task', task.name); // 送的趣豆不能换回 USDT
  return { ok: true, amount: task.reward };
}
