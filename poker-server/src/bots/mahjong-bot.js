/**
 * @file 麻将机器人决策
 *
 * 只使用 stateFor(机器人) 中的信息：自己的手牌与副露、所有人的牌河和副露、牌墙剩余张数。
 *
 * 策略（牌效率为主）：
 *   - 能胡就胡（自摸或点炮）。
 *   - 打牌：选打出后“向听数”最小的牌；向听数相同时，选打出后“进张”（能让向听数减少的牌的剩余张数）最多的；
 *     再相同时优先打孤立的字牌和幺九牌。
 *   - 吃、碰、明杠：只有能让向听数变小（离胡更近）时才要，避免乱碰坏了门清；
 *     中、发、白和自风这类字牌对子，向听数不变也碰。
 *   - 暗杠：不会让向听数变大就杠；加杠总是杠。
 *
 * 四川麻将（state.variant === 'sichuan'）：换三张、定缺都选张数最少的花色；有缺门的牌先打缺门，其余同大众麻将。
 *
 * 杭州麻将（state.variant === 'hangzhou'）另有：
 *   - 财神（白板）永远不打，除非正在爆头、手里还有多余的财神——这时多半选择“飘财”翻倍；
 *   - 向听数计算时财神单独计数（每张财神大约顶一张有效牌）；没有点炮，不会去胡别人的牌。
 */
import { toCounts, shanten, shantenWild, tileIndex, WHITE_INDEX } from '../../../shared/mahjong-rules.js';

/** 场上已经看得见的牌（牌河 + 副露）计数，用于估计某种牌还剩几张 */
function visibleCounts(state) {
  const c = new Array(34).fill(0);
  for (const s of state.seats) {
    if (!s) continue;
    for (const t of s.discards) c[tileIndex(t)]++;
    for (const m of s.melds) for (const t of m.tiles) c[tileIndex(t)]++;
  }
  return c;
}

/**
 * 进张数：再摸到哪些牌能让向听数减少，这些牌还剩几张（总和）。
 */
function ukeire(counts, meldCount, base, visible) {
  let n = 0;
  for (let i = 0; i < 34; i++) {
    const left = 4 - counts[i] - visible[i];
    if (left <= 0) continue;
    counts[i]++;
    if (shanten(counts, meldCount) < base) n += left;
    counts[i]--;
  }
  return n;
}

/** 孤立程度：越孤立越适合打出（字牌单张 > 幺九 > 中张） */
function isolation(counts, i) {
  if (i >= 27) return counts[i] === 1 ? 3 : 0;
  let near = 0;
  for (let d = -2; d <= 2; d++) {
    const j = i + d;
    if (d !== 0 && j >= 0 && Math.floor(j / 9) === Math.floor(i / 9)) near += counts[j];
  }
  const terminal = i % 9 === 0 || i % 9 === 8 ? 1 : 0;
  return (near === 0 ? 2 : 0) + terminal - (counts[i] >= 2 ? 2 : 0);
}

/**
 * 从手牌中选一张最该打出的牌。
 * @param {object[]} tiles 手牌（含刚摸的牌）
 * @param {number} meldCount 副露组数
 * @param {number[]} visible 场上可见牌计数
 * @returns {{tile:object, shanten:number}}
 */
export function bestDiscard(tiles, meldCount, visible) {
  const counts = toCounts(tiles);
  const cands = [];
  const seen = new Set();
  for (const t of tiles) {
    const i = tileIndex(t);
    if (seen.has(i)) continue;
    seen.add(i);
    counts[i]--;
    cands.push({ tile: t, i, sh: shanten(counts, meldCount) });
    counts[i]++;
  }
  const minSh = Math.min(...cands.map((c) => c.sh));
  const tied = cands.filter((c) => c.sh === minSh);
  for (const c of tied) {
    counts[c.i]--;
    c.uk = ukeire(counts, meldCount, c.sh, visible);
    counts[c.i]++;
    c.iso = isolation(counts, c.i);
  }
  tied.sort((a, b) => b.uk - a.uk || b.iso - a.iso);
  return { tile: tied[0].tile, shanten: minSh };
}

/** 杭州麻将：把手牌拆成非财神计数 + 财神张数 */
function splitWild(tiles) {
  const nat = tiles.filter((t) => tileIndex(t) !== WHITE_INDEX);
  return { c: toCounts(nat), w: tiles.length - nat.length };
}

/**
 * 杭州麻将机器人。
 * @param {object} state HangzhouMahjongTable.stateFor 的结果
 * @param {() => number} rand
 */
function decideHangzhou(state, rand) {
  const o = state.options;
  const me = state.seats[state.mySeat];
  const meldCount = me.melds.length;
  if (o.discard) {
    const tiles = [...state.hand, ...(state.drawn ? [state.drawn] : [])];
    // 能爆头且手里还有多余财神：多数时候飘财（下次摸牌必胡，倍数翻倍）；牌墙快完了就直接胡
    if (o.hu && state.canPiao && state.wallCount > state.wallReserve + 8 && rand() < 0.7) {
      const wild = tiles.find((t) => tileIndex(t) === WHITE_INDEX);
      return { type: 'discard', tileId: wild.id };
    }
    if (o.hu) return { type: 'hu' };
    const { c, w } = splitWild(tiles);
    const now = shantenWild(c, w, meldCount);
    for (const id of o.kongs || []) {
      const i = tileIndex(tiles.find((x) => x.id === id));
      if (c[i] === 4) {
        c[i] -= 4;
        const after = shantenWild(c, w, meldCount + 1);
        c[i] += 4;
        if (after <= now) return { type: 'kong', tileId: id };
      } else {
        return { type: 'kong', tileId: id };
      }
    }
    // 打牌：不打财神，选打出后向听数最小、其次最孤立的牌
    let best = null;
    const seen = new Set();
    for (const t of tiles) {
      const i = tileIndex(t);
      if (i === WHITE_INDEX || seen.has(i)) continue;
      seen.add(i);
      c[i]--;
      const v = shantenWild(c, w, meldCount);
      const iso = isolation(c, i);
      c[i]++;
      if (!best || v < best.v || (v === best.v && iso > best.iso)) best = { t, v, iso };
    }
    return { type: 'discard', tileId: (best ? best.t : tiles[0]).id };
  }
  if (o.claim) {
    // 只能吃、碰、明杠（杭州麻将没有点炮）
    const tile = state.lastDiscard.tile;
    const ti = tileIndex(tile);
    const { c, w } = splitWild(state.hand);
    const now = shantenWild(c, w, meldCount);
    const afterMeld = (removeIdx) => {
      for (const i of removeIdx) c[i]--;
      let b = 99;
      for (let i = 0; i < 34; i++) {
        if (!c[i]) continue;
        c[i]--; b = Math.min(b, shantenWild(c, w, meldCount + 1)); c[i]++;
      }
      for (const i of removeIdx) c[i]++;
      return b;
    };
    if (o.kong) {
      c[ti] -= 3;
      const after = shantenWild(c, w, meldCount + 1);
      c[ti] += 3;
      if (after <= now) return { type: 'kong' };
    }
    if (o.pung && afterMeld([ti, ti]) < now) return { type: 'pung' };
    for (const ids of o.chows || []) {
      const idx = ids.map((id) => tileIndex(state.hand.find((t) => t.id === id)));
      if (afterMeld(idx) < now) return { type: 'chow', tileIds: ids };
    }
    return { type: 'pass' };
  }
  return null;
}

/**
 * 根据状态决定麻将机器人的操作。
 * @param {object} state MahjongTable.stateFor(机器人) 的结果
 * @returns {object|null} 操作；null 表示无需操作
 */
export function decideMahjong(state, rand = Math.random) {
  const o = state.options;
  if (!o) return null;
  if (state.variant === 'hangzhou') return decideHangzhou(state, rand);
  if (state.variant === 'sichuan') {
    // 换三张 / 定缺：用牌桌给的建议（张数最少的花色）
    if (o.swap) return { type: 'swap', tileIds: o.suggest };
    if (o.que) return { type: 'que', suit: o.suggest };
    // 手里还有缺门：先打缺门（挑最孤立的）
    if (o.discard && !o.hu && state.mustQue) {
      const tiles = [...state.hand, ...(state.drawn ? [state.drawn] : [])].filter((t) => t.suit === state.mustQue);
      const counts = toCounts(tiles);
      tiles.sort((a, b) => isolation(counts, tileIndex(b)) - isolation(counts, tileIndex(a)));
      return { type: 'discard', tileId: tiles[0].id };
    }
  }
  const me = state.seats[state.mySeat];
  const meldCount = me.melds.length;
  const visible = visibleCounts(state);

  // ---- 自己回合：胡 / 杠 / 打牌 ----
  if (o.discard) {
    if (o.hu) return { type: 'hu' };
    const tiles = [...state.hand, ...(state.drawn ? [state.drawn] : [])];
    const counts = toCounts(tiles);
    const now = shanten(counts, meldCount);
    for (const id of o.kongs || []) {
      const t = tiles.find((x) => x.id === id);
      const i = tileIndex(t);
      if (counts[i] === 4) {
        // 暗杠：拿掉 4 张、副露 +1，向听数不变差才杠
        counts[i] -= 4;
        const after = shanten(counts, meldCount + 1);
        counts[i] += 4;
        if (after <= now) return { type: 'kong', tileId: id };
      } else {
        return { type: 'kong', tileId: id }; // 加杠
      }
    }
    return { type: 'discard', tileId: bestDiscard(tiles, meldCount, visible).tile.id };
  }

  // ---- 别人打出的牌：胡 / 杠 / 碰 / 吃 / 过 ----
  if (o.claim) {
    if (o.hu) return { type: 'hu' };
    const tile = state.lastDiscard.tile;
    const ti = tileIndex(tile);
    const counts = toCounts(state.hand);
    const now = shanten(counts, meldCount);
    /** 拿走 removeIdx 中的牌组成副露后，再打一张，最好能到的向听数 */
    const afterMeld = (removeIdx) => {
      for (const i of removeIdx) counts[i]--;
      let best = 99;
      for (let i = 0; i < 34; i++) {
        if (!counts[i]) continue;
        counts[i]--;
        best = Math.min(best, shanten(counts, meldCount + 1));
        counts[i]++;
      }
      for (const i of removeIdx) counts[i]++;
      return best;
    };
    if (o.kong) {
      counts[ti] -= 3;
      const after = shanten(counts, meldCount + 1);
      counts[ti] += 3;
      if (after <= now) return { type: 'kong' };
    }
    const valuableHonor = ti >= 31; // 中发白
    if (o.pung) {
      const after = afterMeld([ti, ti]);
      if (after < now || (valuableHonor && after <= now)) return { type: 'pung' };
    }
    if (o.chows?.length) {
      let best = null;
      for (const ids of o.chows) {
        const idx = ids.map((id) => tileIndex(state.hand.find((t) => t.id === id)));
        const after = afterMeld(idx);
        if (after < now && (!best || after < best.after)) best = { ids, after };
      }
      if (best) return { type: 'chow', tileIds: best.ids };
    }
    return { type: 'pass' };
  }
  return null;
}
