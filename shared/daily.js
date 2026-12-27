/**
 * @file 每日福利（前后端共用）：连续打卡、每日任务
 *
 * 连续打卡：第 1~7 天依次领 CHECKIN_REWARDS，第 8 天重新从第 1 天算；中间断一天也从第 1 天算。
 *   用户字段：lastCheckin（最近打卡日期）、checkinStreak（到 lastCheckin 为止连续了几天）、checkinDays（累计天数）
 *
 * 每日任务：每天（北京时间）重置，完成后手动领取。和平台对赌的游戏（21点、幸运7）不算局数，
 *   人机对战只算“和机器人玩”那一项（防止刷）。领取任务奖励要先绑定邮箱。
 *   用户字段 tasks = { day, real: 真人对局局数, won: 真人对局赢的局数, bot: 人机对战局数, games: [玩过的游戏], claimed: [已领的任务 id] }
 *
 * “一天”都按北京时间（checkinDay），和今日赢豆榜一致。
 */
import { checkinDay } from './currency.js';
import { vipPerks, vipCheckinReward } from './vip.js';

/** 连续打卡第 1~7 天的奖励 */
export const CHECKIN_REWARDS = [100, 120, 150, 180, 220, 260, 300];

/** 连续第 streak 天（从 1 开始）打卡的奖励 */
export const checkinReward = (streak) => CHECKIN_REWARDS[(Math.max(1, streak) - 1) % CHECKIN_REWARDS.length];

/**
 * 打卡状态（客户端显示用；服务端打卡时用同样的算法）。
 * @param {{lastCheckin?:string, checkinStreak?:number}} u
 * @returns {{done:boolean, streak:number, next:number, base:number, bonus:number, reward:number}}
 *   done 今天打过没有；streak 当前连续天数（今天没打、昨天打了也算在内，断了为 0）；
 *   next 今天（或明天）打卡是连续第几天；reward 这次打卡能领多少
 */
export function checkinState(u, now = Date.now()) {
  const today = checkinDay(now);
  const yesterday = checkinDay(now - 86400e3);
  const done = u.lastCheckin === today;
  const alive = done || u.lastCheckin === yesterday;
  const streak = alive ? (u.checkinStreak || 1) : 0;
  const next = streak + 1;
  const base = checkinReward(done ? streak : next);
  // VIP 打卡加成（u.vip）：base 是基础奖励，bonus 是加成百分比
  return { done, streak, next, base, bonus: vipPerks(u.vip || 0).checkin, reward: vipCheckinReward(base, u.vip || 0) };
}

/** 每日任务 */
export const DAILY_TASKS = [
  { id: 'real3', name: '和真人玩 3 局', goal: 3, reward: 100, key: 'real' },
  { id: 'win1', name: '和真人对局赢 1 局', goal: 1, reward: 100, key: 'won' },
  { id: 'bot3', name: '和机器人玩 3 局', goal: 3, reward: 50, key: 'bot' },
  { id: 'games2', name: '玩 2 种不同的游戏', goal: 2, reward: 50, key: 'games' },
];

/** 今天的任务进度：[{...task, progress, done, claimed}] */
export function taskProgress(tasks, now = Date.now()) {
  const t = tasks?.day === checkinDay(now) ? tasks : null;
  return DAILY_TASKS.map((task) => {
    const v = t ? (task.key === 'games' ? (t.games || []).length : t[task.key] || 0) : 0;
    const progress = Math.min(v, task.goal);
    return { ...task, progress, done: progress >= task.goal, claimed: !!t?.claimed?.includes(task.id) };
  });
}

/**
 * 记一局到今天的任务进度里，返回新的 tasks 字段。
 * @param {object} tasks 原来的 tasks 字段
 * @param {string} game
 * @param {{practice:boolean, won:boolean}} r
 */
export function recordTaskRound(tasks, game, { practice, won }, now = Date.now()) {
  const day = checkinDay(now);
  const t = tasks?.day === day ? { ...tasks, games: [...(tasks.games || [])], claimed: [...(tasks.claimed || [])] }
    : { day, real: 0, won: 0, bot: 0, games: [], claimed: [] };
  if (practice) t.bot = (t.bot || 0) + 1;
  else {
    t.real = (t.real || 0) + 1;
    if (won) t.won = (t.won || 0) + 1;
  }
  if (!t.games.includes(game)) t.games.push(game);
  return t;
}
