/**
 * @file 大厅当前选中的游戏和场次，存在 sessionStorage（只在这个标签页里有效）。
 *
 * 进牌桌时记下这桌的游戏和场次（store 收到 table:state 时），离开牌桌回到大厅就停在同一个游戏、同一个场次，
 * 比如从掼蛋高级场离开，回到掼蛋的高级场桌子列表，而不是默认的德州普通场。
 * 离开牌桌时（store 收到 table:left）再打一个 check 标记：大厅打开后检查余额够不够这个场次，不够弹“是否去充值”。
 */
const KEY = 'quwan.lobbyPick';

/** @returns {{game?: string, tier?: string, check?: boolean}} */
export function lobbyPick() {
  try {
    return JSON.parse(sessionStorage.getItem(KEY)) || {};
  } catch {
    return {};
  }
}

/** 合并保存（只改传进来的字段） */
export function setLobbyPick(patch) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ ...lobbyPick(), ...patch }));
  } catch { /* 隐私模式等存不了，忽略 */ }
}
