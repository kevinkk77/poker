/**
 * @file 游戏中文名与图标（大厅、牌桌页、个人中心战绩共用）
 * 大厅的游戏列表来自服务端；这里保留所有游戏（包括已下架的），历史战绩里还会出现。
 */
import { T } from './i18n.js';

/** 按当前语言翻译好的名字（模块在翻译表加载后才执行，见 main.jsx） */
export const GAME_NAMES = Object.fromEntries(Object.entries({
  holdem: '德州扑克', guandan: '掼蛋', doukou: '双扣', doudizhu: '斗地主', shengji: '升级', niuniu: '牛牛', zhajinhua: '炸金花', mahjong: '大众麻将', hzmahjong: '杭州麻将', scmahjong: '四川麻将',
  gomoku: '五子棋', xiangqi: '象棋', junqi: '军棋', go: '围棋',
  blackjack: '21点', slots: '幸运7',
}).map(([k, v]) => [k, T(v)]));

export const GAME_ICON = {
  holdem: '♠️', guandan: '♥️', doukou: '🎴', doudizhu: '🃏', shengji: '♦️', niuniu: '🐂', zhajinhua: '💥', mahjong: '🀄', hzmahjong: '🍵', scmahjong: '🌶️',
  gomoku: '⚫', xiangqi: '🔴', junqi: '🎖️', go: '⚪', blackjack: '♣️', slots: '🍒',
};
