/**
 * @file 离开牌桌：先按牌局状态确认后果（掼蛋等中途离开会罚款，德州会自动弃牌），再离桌回大厅。
 * 牌桌工具栏的“← 离开牌桌 / 离开棋局 / 离开幸运7”（leaveLabel）和结算画面的“离开牌局”共用。
 * 回到大厅后停在这桌的游戏和场次（lobbyPick.js）。
 */
import { useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useStore } from './store.jsx';
import { moneyTools } from './money.jsx';
import { T } from './i18n.js';
import { confirmDialog } from './dialog.jsx';

/** “其他”栏的游戏（21点、幸运7）：都和平台对赌，随时可以入座、离开，没有机器人 */
export const CASINO = ['blackjack', 'slots'];
/** 棋类：两人对弈，对局中离开算认输 */
export const BOARD = ['gomoku', 'xiangqi', 'junqi', 'go'];

/** 离开按钮的叫法：棋类是“棋局”，幸运7没有牌桌，其他都是“牌桌” */
export const leaveLabel = (game) => T(BOARD.includes(game) ? '离开棋局' : game === 'slots' ? '离开幸运7' : '离开牌桌');

/**
 * 牌局是否正在进行（进行中离开要确认；除德州外不能增减机器人）。
 * 掼蛋、升级一场比赛要打很多局，局间（roundEnd）离开也算中途离开；整场结束（matchEnd）后离开不算。
 */
export const inProgress = (t) => (t.game === 'holdem' ? t.phase !== 'waiting'
  : t.game === 'guandan' || t.game === 'shengji' ? t.phase !== 'waiting' && t.phase !== 'matchEnd'
    : t.game === 'niuniu' ? t.phase === 'grab' || t.phase === 'bet'
      : t.phase === 'bidding' || t.phase === 'playing');

/**
 * 离开前的确认（中间弹窗）。
 * @returns {Promise<boolean>|boolean} 用户是否同意离开
 */
const ask = (message, game) => confirmDialog({ icon: '🚪', title: T('确定{action}吗？', { action: leaveLabel(game) }), message, okText: '离开', danger: true });

function confirmLeave(table, user) {
  if (!table) return true;
  const { game } = table;
  if (game === 'slots') return true; // 幸运7每次转动即时结算，直接离开
  const playing = inProgress(table);
  const othersHuman = table.seats.some((s, i) => s && !s.bot && i !== table.mySeat);
  if (CASINO.includes(game)) {
    // 赌场游戏：下注阶段离开退回下注；开牌后离开，本局照常结算（21 点剩下的手牌自动停牌）
    const mine = table.seats[table.mySeat];
    const live = game === 'blackjack' && ['insurance', 'playing', 'dealer'].includes(table.phase) && mine?.hands.length;
    return !live || ask('本局还没结束，离开后照常结算（21 点剩下的手牌会自动停牌）。', game);
  }
  if (playing && game === 'holdem') return ask('本手牌进行中，离开将自动弃牌。', game);
  // 牛牛：中途离开本局照常结算（没选的按不抢、下注 1 倍）；炸金花：离开算弃牌
  const mineIn = table.seats[table.mySeat]?.inHand;
  if (playing && game === 'niuniu') return !mineIn || ask('本局进行中，离开后本局照常结算（还没选的按不抢庄、下注 1 倍处理）。', game);
  if (playing && game === 'zhajinhua') {
    const me = table.seats[table.mySeat];
    return !mineIn || me.folded || me.lost || ask('本局进行中，离开算弃牌，已经下的注不退。', game);
  }
  if (BOARD.includes(game)) {
    return table.phase !== 'playing' || ask(table.practice ? '对局进行中，离开算认输。'
      : T('对局进行中，离开算认输，将输掉 {amount}。', { amount: moneyTools(user).money(table.stake ?? 100) }), game);
  }
  if (playing) {
    const between = table.phase === 'roundEnd'; // 掼蛋、升级的局间：比赛还没打完
    return ask(othersHuman
      ? T('{state}，中途离开将扣除 {amount} 并结束本场。', { state: T(between ? '比赛还没打完' : '牌局进行中'), amount: moneyTools(user).money(table.escape ?? 300) })
      : T('{state}，离开将结束本场。', { state: T(between ? '比赛还没打完' : '牌局进行中') }), game);
  }
  return true;
}

/** 返回 leave()：确认后离开当前牌桌，回到大厅 */
export function useLeaveTable() {
  const { table, user, send } = useStore();
  const nav = useNavigate();
  return useCallback(async () => {
    if (!(await confirmLeave(table, user))) return;
    await send('table:leave');
    nav('/');
  }, [table, user, send, nav]);
}
