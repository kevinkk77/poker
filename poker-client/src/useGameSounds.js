/**
 * @file 牌桌音效 Hook
 *
 * 不需要服务端发任何“音效事件”：每次收到新的牌桌状态时，和上一次的状态比较，
 * 根据发生的变化（发了新牌、有人下注、有人出了炸弹、轮到我、赢了……）播放对应音效和语音。
 * 这样无论是自己、别人还是机器人的操作，都会自然地有声音。
 */
import { useEffect, useRef } from 'react';
import { sfx, speak } from './sound.js';
import { fx, seatPos } from './effects.jsx';
import { isWild } from '../../shared/guandan-rules.js';
import { tileName } from '../../shared/mahjong-rules.js';
import { T } from './i18n.js';

/** 掼蛋语音中点数的读法 */
const RANK_SPEAK = {
  2: '二', 3: '三', 4: '四', 5: '五', 6: '六', 7: '七', 8: '八', 9: '九', 10: '十',
  11: 'J', 12: 'Q', 13: 'K', 14: 'A', 16: '小王', 17: '大王',
};

/** 花色的读法 */
const SUIT_SPEAK = { S: '黑桃', H: '红桃', C: '梅花', D: '方片' };

/** 一张牌的完整读法，例如“方片四”“黑桃A”“大王” */
export function cardSpeech(c) {
  if (!c) return '';
  return c.suit === 'J' || !SUIT_SPEAK[c.suit] ? T(RANK_SPEAK[c.rank]) : T('{suit}{rank}', { suit: T(SUIT_SPEAK[c.suit]), rank: T(RANK_SPEAK[c.rank]) });
}

/** 德州操作文字 → [音效, 语音] */
const HOLDEM_ACTION = {
  弃牌: ['fold', '弃牌'],
  离开: ['fold', null],
  过牌: ['check', '过牌'],
  跟注: ['chips', '跟注'],
  下注: ['chips', '下注'],
  加注: ['chips', '加注'],
  全下: ['allin', '全下'],
  小盲: ['chips', null],
  大盲: ['chips', null],
};

/**
 * 掼蛋一手牌的语音，例如“对五”“三个K”“顺子”“炸弹”。
 * @param {{cards:object[], desc:string}} action 出牌动作
 * @param {object} play 牌型（来自 lastPlay.play）
 * @param {number} level 当前级牌
 */
function guandanSpeech(action, play, level) {
  // 对子/三张/单张要读出点数：取第一张非逢人配的牌；全是逢人配则就是级牌
  const natural = action.cards.find((c) => !isWild(c, level));
  const rank = RANK_SPEAK[natural ? natural.rank : level];
  switch (play?.type) {
    case 'single': return cardSpeech(action.cards[0]); // 单张报出花色，例如“方片四”
    case 'pair': return T('对{rank}', { rank: T(rank) });
    case 'triple': return T('三个{rank}', { rank: T(rank) });
    case 'bomb': return play.size >= 6 ? T('{n}炸', { n: play.size }) : '炸弹';
    default: return action.desc; // 三带二、顺子、三连对、钢板、同花顺、天王炸
  }
}

/**
 * 扑克类（掼蛋、双扣、斗地主）出牌特效：炸弹丢到桌子中间、王炸火箭、飞机 / 钢板 / 连三张飞过、顺子连对横幅。
 * @param {object} s 牌桌状态
 * @param {number} i 出牌人座位
 * @param {object|null} play 牌型
 */
function playFx(s, i, play) {
  if (!play) return;
  const from = seatPos(s, i);
  switch (play.type) {
    case 'bomb': {
      const n = play.size || 4;
      fx.play('bomb', { from, label: n > 4 ? T('{n}张炸弹', { n }) : '炸弹', big: n >= 6 });
      break;
    }
    case 'straight_flush': fx.play('bomb', { from, label: '同花顺', big: true }); break;
    case 'joker_bomb': fx.play('bomb', { from, label: '天王炸', big: true }); break;
    case 'rocket': fx.play('rocket', { from, label: '王炸' }); break;
    case 'plane': case 'plane1': case 'plane2': fx.play('plane', { label: '飞机' }); break;
    case 'steel': fx.play('plane', { label: '钢板' }); break;
    case 'triples': fx.play('plane', { label: '连三张' }); break;
    case 'straight': fx.play('banner', { label: '顺子' }); break;
    case 'pairs': fx.play('banner', { label: '连对' }); break;
    case 'wooden': fx.play('banner', { label: '三连对' }); break;
    default:
  }
}

/** 德州：比较前后两次状态，播放音效 */
export function holdemSounds(p, s) {
  const me = s.mySeat;
  if (s.handNo !== p.handNo && s.phase === 'preflop') {
    sfx.play('deal'); // 新的一手：洗牌发牌（盲注的筹码声被发牌声盖过，不再单独播放）
  } else {
    // 公共牌变多：翻牌（一次 3 张）或转牌/河牌
    if (s.board.length > p.board.length) sfx.play(s.board.length - p.board.length > 1 ? 'cards' : 'card');
    // 某个座位的“最近操作”变了：说明他刚刚做了动作
    let voice = null;
    s.seats.forEach((seat, i) => {
      const before = p.seats[i];
      if (!seat || !seat.lastAction || !before || seat.userId !== before.userId) return;
      // 操作文字变了，或同一种操作又加了筹码（如两次跟注）才算新动作；
      // 注意新一条街开始时下注额会清零，不能把“减少”当成动作
      if (seat.lastAction === before.lastAction && !(seat.bet > before.bet)) return;
      const [sound, say] = HOLDEM_ACTION[seat.lastAction] || [];
      if (sound) sfx.play(sound);
      if (say) voice = say;
      if (seat.lastAction === '全下') fx.play('banner', { label: 'ALL IN', tone: 'red' });
    });
    if (voice) speak(voice);
  }
  // 结算：我赢了 / 我参与了但输了
  if (!p.result && s.result && me >= 0) {
    if (s.result.winners.some((w) => w.seat === me)) { setTimeout(() => sfx.play('win'), 300); fx.play('confetti'); }
    else if (s.seats[me]?.inHand) setTimeout(() => sfx.play('lose'), 300);
  }
  // 轮到我
  if (me >= 0 && s.turn === me && (p.turn !== me || p.handNo !== s.handNo)) setTimeout(() => sfx.play('turn'), 200);
}

/** 掼蛋：比较前后两次状态，播放音效 */
export function guandanSounds(p, s) {
  const me = s.mySeat;
  // 新的一局开始发牌
  if (s.roundNo !== p.roundNo && s.roundNo > 0) sfx.play('deal');
  // 进贡、还贡
  const gives = (st) => (st.tribute ? st.tribute.gives.length + st.tribute.returns.filter((r) => r.card).length : 0);
  if (gives(s) > gives(p)) sfx.play('slide');
  if (s.tribute?.anti && !p.tribute?.anti) speak('抗贡');

  // 出牌 / 不出
  s.seats.forEach((seat, i) => {
    const before = p.seats[i];
    if (!seat || !before || seat.userId !== before.userId) return;
    const a = seat.lastAction;
    const b = before.lastAction;
    if (!a) return;
    const same = b && a.type === b.type && (a.type === 'pass' || a.cards.map((c) => c.id).join() === b.cards.map((c) => c.id).join());
    if (same) return;
    if (a.type === 'pass') {
      sfx.play('pass');
      speak(['不要', '过', '要不起'][Math.floor(Math.random() * 3)]);
      return;
    }
    const play = s.lastPlay && s.lastPlay.seat === i ? s.lastPlay.play : null;
    const type = play?.type;
    if (type === 'straight_flush' || type === 'joker_bomb' || (type === 'bomb' && play.size >= 6)) sfx.play('bigBomb');
    else if (type === 'bomb') sfx.play('bomb');
    else sfx.play(a.cards.length > 1 ? 'cards' : 'card');
    playFx(s, i, play);
    speak(guandanSpeech(a, play, s.level));
  });

  // 有人出完牌
  if (s.seats.some((seat, i) => seat && seat.finished && !p.seats[i]?.finished)) setTimeout(() => sfx.play('finish'), 250);

  // 一局 / 整场结束
  if (s.phase !== p.phase && me >= 0) {
    const myTeam = me % 2;
    if (s.phase === 'roundEnd' && s.roundResult) setTimeout(() => sfx.play(s.roundResult.team === myTeam ? 'win' : 'lose'), 500);
    if (s.phase === 'matchEnd') setTimeout(() => sfx.play(s.matchWinner === myTeam ? 'fanfare' : 'lose'), 500);
    if (s.phase === 'matchEnd' && s.matchWinner === myTeam) fx.play('big', { label: '过 A 胜利', confetti: true });
    else if (s.phase === 'roundEnd' && s.roundResult?.team === myTeam) fx.play('confetti');
  }

  // 轮到我出牌 / 需要我还贡
  const myTurn = (st) => st.phase === 'playing' && st.turn === me;
  if (me >= 0 && ((myTurn(s) && !myTurn(p)) || (s.mustReturn && !p.mustReturn))) setTimeout(() => sfx.play('turn'), 200);
}

/** 双扣牌型 → 语音 */
function doukouSpeech(action, play) {
  const rank = RANK_SPEAK[action.cards[0].rank];
  switch (play?.type) {
    case 'single': return cardSpeech(action.cards[0]); // 单张报出花色，例如“方片四”
    case 'pair': return T('对{rank}', { rank: T(rank) });
    case 'triple': return T('三个{rank}', { rank: T(rank) });
    case 'bomb': return play.size >= 6 ? T('{n}炸', { n: play.size }) : '炸弹';
    default: return action.desc; // 顺子、连对、连三张、同花顺、天王炸
  }
}

/** 双扣：发牌、出牌 / 不出、拿分、出完牌、一局结束、轮到我 */
export function doukouSounds(p, s) {
  const me = s.mySeat;
  if (s.handNo !== p.handNo && s.phase === 'playing') sfx.play('deal');
  s.seats.forEach((seat, i) => {
    const before = p.seats[i];
    if (!seat || !before || seat.userId !== before.userId) return;
    const a = seat.lastAction;
    const b = before.lastAction;
    if (!a || (b && JSON.stringify(a) === JSON.stringify(b))) return;
    if (a.type === 'pass') {
      sfx.play('pass');
      speak(['不要', '过', '要不起'][Math.floor(Math.random() * 3)]);
      return;
    }
    const play = s.lastPlay && s.lastPlay.seat === i ? s.lastPlay.play : null;
    const type = play?.type;
    if (type === 'joker_bomb' || type === 'straight_flush' || (type === 'bomb' && play.size >= 6)) sfx.play('bigBomb');
    else if (type === 'bomb') sfx.play('bomb');
    else sfx.play(a.cards.length > 1 ? 'cards' : 'card');
    playFx(s, i, play);
    speak(doukouSpeech(a, play));
  });
  // 有人拿到分
  if (s.seats.some((seat, i) => seat && p.seats[i] && seat.points > p.seats[i].points)) setTimeout(() => sfx.play('chips'), 300);
  if (s.seats.some((seat, i) => seat && seat.finished && !p.seats[i]?.finished)) setTimeout(() => sfx.play('finish'), 250);
  if (s.phase === 'handEnd' && p.phase !== 'handEnd' && s.result && me >= 0) {
    const r = s.result;
    setTimeout(() => sfx.play(r.team === null ? 'check' : r.team === me % 2 ? 'win' : 'lose'), 500);
    if (r.kind === 'double') setTimeout(() => speak('双扣'), 300);
    if (r.kind === 'double') fx.play('big', { label: '双 扣', confetti: r.team === me % 2 });
    else if (r.team === me % 2) fx.play('confetti');
  }
  const myTurn = (st) => st.phase === 'playing' && st.turn === me;
  if (me >= 0 && myTurn(s) && !myTurn(p)) setTimeout(() => sfx.play('turn'), 200);
}

/** 斗地主牌型 → 语音 */
function ddzSpeech(action, play) {
  const rank = RANK_SPEAK[action.cards[0].rank];
  switch (play?.type) {
    case 'single': return cardSpeech(action.cards[0]); // 单张报出花色，例如“方片四”
    case 'pair': return T('对{rank}', { rank: T(rank) });
    case 'triple': return T('三个{rank}', { rank: T(rank) });
    case 'triple1': return '三带一';
    case 'triple2': return '三带一对';
    case 'straight': return '顺子';
    case 'pairs': return '连对';
    case 'plane': case 'plane1': case 'plane2': return '飞机';
    case 'four2': return '四带二';
    case 'four22': return '四带两对';
    case 'bomb': return '炸弹';
    case 'rocket': return '王炸';
    default: return action.desc;
  }
}

/** 斗地主：比较前后两次状态，播放音效 */
export function doudizhuSounds(p, s) {
  const me = s.mySeat;
  if (s.handNo !== p.handNo && s.phase === 'bidding') sfx.play('deal');
  if (p.landlord < 0 && s.landlord >= 0) sfx.play('slide'); // 地主拿底牌
  let voice = null;
  s.seats.forEach((seat, i) => {
    const before = p.seats[i];
    if (!seat || !before || seat.userId !== before.userId) return;
    const a = seat.lastAction;
    const b = before.lastAction;
    if (!a || (b && JSON.stringify(a) === JSON.stringify(b))) return;
    if (a.type === 'bid') {
      sfx.play(a.value ? 'check' : 'pass');
      voice = a.value ? ['', '一分', '两分', '三分'][a.value] : '不叫';
    } else if (a.type === 'pass') {
      sfx.play('pass');
      voice = ['不要', '要不起', '过'][Math.floor(Math.random() * 3)];
    } else {
      const play = s.lastPlay && s.lastPlay.seat === i ? s.lastPlay.play : null;
      if (play?.type === 'rocket') sfx.play('bigBomb');
      else if (play?.type === 'bomb') sfx.play('bomb');
      else sfx.play(a.cards.length > 1 ? 'cards' : 'card');
      playFx(s, i, play);
      voice = ddzSpeech(a, play);
    }
  });
  if (voice) speak(voice);
  // 报单 / 报双
  s.seats.forEach((seat, i) => {
    const before = p.seats[i];
    if (seat && before && s.phase === 'playing' && before.cardCount > 2 && seat.cardCount <= 2 && seat.cardCount > 0) {
      setTimeout(() => speak(seat.cardCount === 1 ? '我只剩一张牌了' : '我只剩两张牌了'), 900);
    }
  });
  // 结算
  if (p.phase !== 'handEnd' && s.phase === 'handEnd' && s.result && me >= 0) {
    const r = s.result;
    const won = me === r.landlord ? r.landlordWin : !r.landlordWin;
    setTimeout(() => sfx.play(r.spring && won ? 'fanfare' : won ? 'win' : 'lose'), 400);
    if (r.spring) setTimeout(() => speak(r.landlordWin ? '春天' : '反春'), 400);
    if (r.spring) fx.play('big', { label: r.landlordWin ? '春 天' : '反 春', confetti: won });
    else if (won) fx.play('confetti');
  }
  const myTurn = (st) => (st.phase === 'bidding' || st.phase === 'playing') && st.turn === me;
  if (me >= 0 && myTurn(s) && (!myTurn(p) || p.phase !== s.phase)) setTimeout(() => sfx.play('turn'), 200);
}

/** 棋类：开局、将军、提子、吃子、胜负 */
export function boardSounds(p, s) {
  const me = s.mySeat;
  if (s.gameNo !== p.gameNo && s.phase === 'playing') sfx.play('deal');
  const b = s.board, pb = p.board;
  if (b && pb && b.moves > pb.moves) {
    if (s.game === 'xiangqi' && b.check) { speak('将军'); fx.play('banner', { label: '将 军', tone: 'gold' }); }
    if (s.game === 'go' && (b.captures[0] + b.captures[1]) > (pb.captures[0] + pb.captures[1])) sfx.play('cards');
    if (s.game === 'go' && b.last?.pass) speak('停一手');
    if (s.game === 'junqi' && b.last?.result) sfx.play(b.last.result === 'both' ? 'bomb' : 'cards');
  }
  if (p.phase !== 'gameEnd' && s.phase === 'gameEnd' && s.result) {
    const r = s.result;
    if (r.winSeat === null) speak('和棋');
    if (me >= 0) setTimeout(() => sfx.play(r.winSeat === me ? 'win' : r.winSeat === null ? 'finish' : 'lose'), 300);
    if (r.winSeat === me) fx.play('big', { label: '胜 利', confetti: true });
  }
  if (me >= 0 && s.phase === 'playing' && s.turn === me && p.turn !== me) setTimeout(() => sfx.play('turn'), 200);
}

/** 麻将：比较前后两次状态，播放音效 */
export function mahjongSounds(p, s) {
  const me = s.mySeat;
  if (s.handNo !== p.handNo && s.phase === 'playing') sfx.play('deal');
  let voice = null;
  s.seats.forEach((seat, i) => {
    const before = p.seats[i];
    if (!seat || !before || seat.userId !== before.userId) return;
    // 打出一张牌：落牌声 + 读牌名
    if (seat.discards.length > before.discards.length) {
      sfx.play('card');
      voice = tileName(seat.discards[seat.discards.length - 1]);
    }
    // 吃、碰、杠
    if (seat.melds.length > before.melds.length || (seat.lastAction === '杠' && before.lastAction !== '杠')) {
      const act = seat.lastAction;
      sfx.play(act === '杠' ? 'bomb' : 'cards');
      if (act) voice = act;
      if (act === '杠') fx.play('banner', { label: '杠', tone: 'gold' });
      else if (act === '碰') fx.play('banner', { label: '碰' });
    }
  });
  if (voice) speak(voice);
  // 杭州麻将：有人飘财
  s.seats.forEach((seat, i) => {
    if (seat && p.seats[i] && (seat.piao || 0) > (p.seats[i].piao || 0)) {
      sfx.play('finish');
      speak(seat.piao > 1 ? T('{n}飘', { n: seat.piao }) : '飘财');
    }
  });
  // 四川麻将：血战到底，局中就有人胡牌
  s.seats.forEach((seat, i) => {
    if (seat?.won && p.seats[i] && !p.seats[i].won) {
      speak(seat.won.selfDraw ? '自摸' : '胡了');
      fx.play('big', { label: seat.won.selfDraw ? '自 摸' : '胡 了', confetti: i === me });
      if (i === me) setTimeout(() => sfx.play(seat.won.fan >= 2 ? 'fanfare' : 'win'), 400);
    }
  });
  if (p.phase !== 'handEnd' && s.phase === 'handEnd' && s.result?.sichuan) {
    const r = s.result;
    if (!r.winOrder.length) speak('流局');
    if (me >= 0) setTimeout(() => sfx.play(r.delta[me] > 0 ? 'win' : r.delta[me] < 0 ? 'lose' : 'finish'), 500);
  }
  // 胡牌 / 流局
  if (p.phase !== 'handEnd' && s.phase === 'handEnd' && s.result && !s.result.sichuan) {
    const r = s.result;
    if (r.winner === null) speak('流局');
    else if (r.fans?.some((f) => f.key === 'baotou')) speak(r.fans.some((f) => f.key === 'piao') ? '飘财爆头' : '爆头');
    else speak(r.selfDraw ? '自摸' : '胡了');
    if (me >= 0) setTimeout(() => sfx.play(r.winner === me ? (r.total >= 4 ? 'fanfare' : 'win') : r.delta[me] < 0 ? 'lose' : 'finish'), 500);
    if (r.winner !== null) fx.play('big', { label: r.selfDraw ? '自 摸' : '胡 了', confetti: r.winner === me });
  }
  // 轮到我出牌，或别人打的牌我可以吃碰杠胡
  const needMe = (st) => !!st.options;
  if (me >= 0 && needMe(s) && (!needMe(p) || p.step !== s.step || p.turn !== s.turn)) setTimeout(() => sfx.play('turn'), 250);
}

/** 牛牛：开局发牌、抢庄定庄、亮牌报牌型、我的输赢 */
export function niuniuSounds(p, s) {
  const me = s.mySeat;
  if (s.phase === 'grab' && p.phase !== 'grab') { sfx.play('deal'); speak('请抢庄'); }
  if (s.phase === 'bet' && p.phase !== 'bet' && s.banker >= 0) {
    sfx.play('chips');
    speak(s.banker === me ? '你是庄家' : '请下注');
  }
  if (s.phase === 'handEnd' && p.phase !== 'handEnd' && s.result) {
    sfx.play('cards');
    const mine = me >= 0 ? s.seats[me] : null;
    if (mine?.eval) {
      setTimeout(() => speak(mine.eval.name), 300);
      if (mine.eval.type >= 10) fx.play('banner', { label: mine.eval.name, tone: mine.eval.type >= 12 ? 'red' : '' });
      if (mine.delta != null) setTimeout(() => sfx.play(mine.delta > 0 ? 'win' : mine.delta < 0 ? 'lose' : 'pass'), 900);
    }
  }
}

/** 炸金花：下注、看牌、比牌、弃牌、结果 */
export function zhajinhuaSounds(p, s) {
  const me = s.mySeat;
  if (s.phase === 'playing' && p.phase !== 'playing') sfx.play('deal');
  s.seats.forEach((x, i) => {
    const a = x?.lastAction;
    const b = p.seats[i]?.lastAction;
    if (!a || (b && a.type === b.type && a.text === b.text && x.spent === p.seats[i]?.spent)) return;
    if (a.type === 'call' || a.type === 'raise') { sfx.play('chips'); speak(a.type === 'raise' ? '加注' : '跟注'); }
    else if (a.type === 'fold') { sfx.play('fold'); speak('弃牌'); }
    else if (a.type === 'look') sfx.play('card');
  });
  const c = s.lastCompare;
  if (c && c.n !== p.lastCompare?.n) {
    sfx.play('bomb');
    speak('比牌');
    const lose = s.seats[c.loser]?.name;
    fx.play('banner', { label: T('比牌：{name} 输', { name: lose ?? '' }), tone: c.loser === me ? 'red' : '' });
  }
  if (s.phase === 'handEnd' && p.phase !== 'handEnd' && s.result && me >= 0) {
    const d = s.result.delta[me];
    if (d != null) setTimeout(() => sfx.play(d > 0 ? 'win' : 'lose'), 500);
    if (s.result.winners.includes(me)) fx.play('confetti');
  }
  if (me >= 0 && s.turn === me && p.turn !== me && s.phase === 'playing') setTimeout(() => sfx.play('turn'), 200);
}

/** 21 点：发牌、要牌、轮到我、黑杰克/爆牌、结算 */
export function blackjackSounds(p, s) {
  const me = s.mySeat;
  const count = (st) => st.dealer.length + st.seats.reduce((n, x) => n + (x ? x.hands.reduce((m, h) => m + h.cards.length, 0) : 0), 0);
  const dealt = count(s) - count(p);
  if (p.phase === 'betting' && s.phase !== 'betting' && dealt > 0) sfx.play('deal');
  else if (dealt > 0) sfx.play(dealt > 1 ? 'cards' : 'card');
  if (s.phase === 'betting' && p.phase !== 'betting') speak('请下注');
  if (s.phase === 'insurance' && p.phase !== 'insurance') speak('要买保险吗');
  // 我的手牌：黑杰克、爆牌
  const mine = me >= 0 ? s.seats[me] : null;
  const before = me >= 0 ? p.seats[me] : null;
  if (mine && before) {
    mine.hands.forEach((h, k) => {
      const b = before.hands[k];
      if (!b || b.cards.length === h.cards.length) return;
      if (h.blackjack) speak('黑杰克');
      else if (h.total > 21) speak('爆牌');
      else if (h.total === 21) speak('二十一点');
    });
  }
  const myTurn = (st) => st.phase === 'playing' && st.turn?.seat === me;
  if (me >= 0 && ((myTurn(s) && (!myTurn(p) || p.turn?.hand !== s.turn?.hand)) || (s.needInsurance && !p.needInsurance))) {
    setTimeout(() => sfx.play('turn'), 250);
  }
  if (s.phase === 'result' && p.phase !== 'result') {
    speak(s.dealerBlackjack ? '庄家黑杰克' : s.dealerTotal > 21 ? '庄家爆牌' : T('庄家{n}点', { n: s.dealerTotal }));
    if (mine && mine.win !== null && mine.hands.length) {
      setTimeout(() => sfx.play(mine.win > 0 ? (mine.hands.some((h) => h.result === 'blackjack') ? 'fanfare' : 'win') : mine.win < 0 ? 'lose' : 'pass'), 600);
    }
  }
}

/**
 * 升级一手牌的语音：单张报花色和点数（“方片四”），对子报“对方片四”；
 * 首家的拖拉机、甩牌报牌型；跟牌凑出来的杂牌不报。
 */
function shengjiSpeech(play, trick) {
  const cs = play.cards;
  if (cs.length === 1) return cardSpeech(cs[0]);
  if (cs.length === 2 && cs[0].suit === cs[1].suit && cs[0].rank === cs[1].rank) return T('对{rank}', { rank: cardSpeech(cs[0]) });
  if (trick.plays.length === 1 && trick.lead?.desc) {
    if (trick.lead.desc.includes('甩牌')) return '甩牌';
    if (trick.lead.desc.includes('拖拉机')) return '拖拉机';
  }
  return null;
}

/**
 * 升级：发牌、亮主 / 反主、出牌、一轮结束（拿分）、一局结束、轮到我。
 */
export function shengjiSounds(p, s) {
  const me = s.mySeat;
  if (s.phase === 'bidding' && (p.phase !== 'bidding' || s.roundNo !== p.roundNo)) sfx.play('deal');
  const d = s.declaration;
  if (d && (!p.declaration || p.declaration.seat !== d.seat || p.declaration.strength !== d.strength)) {
    sfx.play('slide');
    speak(p.declaration ? (p.declaration.seat === d.seat ? '加固' : '反主') : '亮主');
  }
  const n = (st) => st.trick?.plays.length || 0;
  if (n(s) > n(p) && s.trick) {
    const last = s.trick.plays[s.trick.plays.length - 1];
    sfx.play(last.cards.length > 1 ? 'cards' : 'card');
    const voice = shengjiSpeech(last, s.trick);
    if (voice) speak(voice);
    if (voice === '拖拉机' || voice === '甩牌') fx.play('banner', { label: voice, tone: voice === '甩牌' ? 'red' : '' });
  }
  if (s.trick?.winner != null && p.trick?.winner == null && s.trick.points > 0) setTimeout(() => sfx.play('chips'), 300);
  if (s.phase !== p.phase && me >= 0) {
    const myTeam = me % 2;
    if (s.phase === 'roundEnd' && s.roundResult) setTimeout(() => sfx.play(s.roundResult.winTeam === myTeam ? 'win' : 'lose'), 500);
    if (s.phase === 'matchEnd') setTimeout(() => sfx.play(s.matchWinner === myTeam ? 'fanfare' : 'lose'), 500);
    if (s.phase === 'matchEnd' && s.matchWinner === myTeam) fx.play('big', { label: '胜 利', confetti: true });
    else if (s.phase === 'roundEnd' && s.roundResult?.winTeam === myTeam) fx.play('confetti');
  }
  const myTurn = (st) => (st.phase === 'playing' && st.turn === me) || (st.phase === 'burying' && st.dealer === me);
  if (me >= 0 && myTurn(s) && !myTurn(p)) setTimeout(() => sfx.play('turn'), 200);
}

/**
 * 在牌桌组件中调用：useGameSounds(state)
 * @param {object|null} state 当前牌桌状态
 */
export function useGameSounds(state) {
  const prev = useRef(null);

  // 状态变化时比较前后差异
  useEffect(() => {
    const p = prev.current;
    prev.current = state;
    // 第一次进入牌桌、或换了桌子：只记录，不播放（避免进桌时把历史动作全响一遍）
    if (!state || !p || p.game !== state.game || p.id !== state.id) return;
    try {
      if (state.game === 'holdem') holdemSounds(p, state);
      else if (state.game === 'guandan') guandanSounds(p, state);
      else if (state.game === 'doukou') doukouSounds(p, state);
      else if (state.game === 'doudizhu') doudizhuSounds(p, state);
      else if (state.game === 'shengji') shengjiSounds(p, state);
      else if (['mahjong', 'hzmahjong', 'scmahjong'].includes(state.game)) mahjongSounds(p, state);
      else if (['gomoku', 'xiangqi', 'junqi', 'go'].includes(state.game)) boardSounds(p, state);
      else if (state.game === 'blackjack') blackjackSounds(p, state);
      else if (state.game === 'niuniu') niuniuSounds(p, state);
      else if (state.game === 'zhajinhua') zhajinhuaSounds(p, state);
    } catch { /* 音效出错不影响游戏 */ }
  }, [state]);

  // 轮到我时，最后 5 秒每秒“滴”一声提醒
  const myTurn = !!state && state.mySeat >= 0 && (state.game === 'niuniu' ? (state.phase === 'grab' && state.seats[state.mySeat]?.inHand && state.seats[state.mySeat]?.grab == null)
      || (state.phase === 'bet' && state.seats[state.mySeat]?.inHand && state.banker !== state.mySeat && state.seats[state.mySeat]?.bet == null)
    : state.game === 'blackjack' ? (state.phase === 'playing' && state.turn?.seat === state.mySeat) || !!state.needInsurance
      : ['mahjong', 'hzmahjong', 'scmahjong'].includes(state.game) ? !!state.options
    : state.turn === state.mySeat && (state.game === 'holdem' ? state.phase !== 'showdown'
      : state.phase === 'playing' || state.phase === 'bidding'));
  const deadline = state?.deadline;
  const serverNow = state?.serverNow;
  useEffect(() => {
    if (!myTurn || !deadline) return undefined;
    const offset = (serverNow || Date.now()) - Date.now(); // 服务器与本机的时间差
    let lastSec = null;
    const timer = setInterval(() => {
      const left = Math.ceil((deadline - (Date.now() + offset)) / 1000);
      if (left >= 1 && left <= 5 && left !== lastSec) {
        lastSec = left;
        sfx.play('tick');
      }
    }, 200);
    return () => clearInterval(timer);
  }, [myTurn, deadline, serverNow]);
}
