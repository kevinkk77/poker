/**
 * @file 游戏大厅
 *
 * 大厅是“牌桌”与“网络连接”之间的中间层：
 *   - 创建并持有所有牌桌（每种游戏若干张）；
 *   - 记录每个用户当前坐在哪张桌（userTable），保证一个用户同时只在一张桌；
 *   - 提供趣豆钱包（wallet）给牌桌使用，余额变化时自动推送最新用户信息；
 *   - 牌桌状态变化时，按每个玩家的视角分别推送（table:state），并节流推送大厅概况（lobby:state，不含桌子）
 *     和有变化的游戏的桌子列表（lobby:tables，只推给正在看这个游戏的连接）。
 *
 * 机器人：由 BotManager（bots/bot-manager.js）管理。只有桌上只剩自己一个真人时才能加机器人，
 * 一次坐满所有空位并直接开局；有机器人的桌子其他真人不能入座（真人之间只能真人对战）。
 * 人机对战不结算趣豆（见 BaseTable.practice）。
 *
 * 入座不收费。真人对局的赢家按净盈利收服务费（shared/rake.js）：费率 = 场次基础费率（后台可配，存 meta rakeRates）
 * × VIP 折扣，牌桌的 rakeFor 由大厅挂上（rakeFor），在 BaseTable.wallet.stat 里扣；和平台对赌的游戏不收。
 *
 * 大厅本身不依赖 Socket.IO：推送通过构造时传入的 emitToUser / emitToLobby 回调完成，
 * 因此可以脱离网络直接做单元测试（见 test/lobby.test.js）。
 */
import { HoldemTable } from './games/holdem.js';
import { GuandanTable } from './games/guandan.js';
import { DoukouTable } from './games/doukou.js';
import { DoudizhuTable } from './games/doudizhu.js';
import { MahjongTable } from './games/mahjong.js';
import { BlackjackTable } from './games/blackjack.js';
import { HangzhouMahjongTable } from './games/hzmahjong.js';
import { SlotsTable } from './games/slots.js';
import { NiuniuTable } from './games/niuniu.js';
import { ZhajinhuaTable } from './games/zhajinhua.js';
import { ShengjiTable } from './games/shengji.js';
import { SichuanMahjongTable } from './games/scmahjong.js';
import { GomokuTable, XiangqiTable, JunqiTable, GoTable } from './games/board-table.js';
import { BotManager } from './bots/bot-manager.js';
import crypto from 'node:crypto';
import { MIN_SIT_COINS, maskName } from '../../shared/currency.js';
import { RAKE_DEFAULT, RAKE_FREE_BELOW, normalizeRakeRates, normalizeRakeFree, rakePct } from '../../shared/rake.js';
import { OPEN_TIERS, tierOf, tiersFor, tierTables, scaleStakes, tierDenied } from '../../shared/tiers.js';
import { recordTaskRound } from '../../shared/daily.js';
import { vipOf, vipGiftBetween, vipTitle, VIP_ANNOUNCE_MIN, vipLobbyText, vipTableText, withdrawFeeTable } from '../../shared/vip.js';
import { logger } from './logger.js';
import { unreadOf } from './social.js';

/** 趣豆流水：每次加减豆、每局结算各一条（真人；机器人不记） */
const coinLog = logger('coins');
const log = logger('lobby');

/**
 * 游戏分类（大厅左侧的三大栏）。
 *   - poker：扑克类，玩家之间对战，可加机器人
 *   - mahjong：麻将类，玩家之间对战，可加机器人
 *   - board：棋类（五子棋、象棋、军棋、围棋），两人对弈，每局输赢固定趣豆，可加机器人
 *   - macau：其他（21点、幸运7），所有人都和平台（庄家/机器）对赌，没有机器人；
 *     key 仍叫 macau，只改了显示名
 */
export const CATEGORIES = [
  { key: 'poker', name: '扑克', icon: '🃏' },
  { key: 'mahjong', name: '麻将', icon: '🀄' },
  { key: 'board', name: '棋类', icon: '♟️' },
  { key: 'macau', name: '其他', icon: '🎲' },
];

/**
 * 平台上的游戏列表。category 决定显示在哪一栏；bots 表示是否支持机器人；
 * trustee 表示支持“托管”（玩家点托管后由机器人的出牌逻辑代打，随时可以取消）。
 * hidden: true 表示暂时下架：大厅不显示，真人不能入座（代码和牌桌都保留，去掉这个标记即可恢复）。
 * desc 是大厅顶部的一句话介绍：人数 + 核心玩法 + 特色 + 普通场的金额。金额写成 {数字}，
 * 前端按当前场次的倍数放大显示（中级场 ×10、高级 / VIP 场 ×100），所以这些数字要和 STAKE_KEYS 里会放大的配置一致。
 * 新增游戏时：在这里加一项，并在 TABLE_CLASSES 中注册对应的牌桌类。
 */
export const GAMES = [
  { key: 'holdem', category: 'poker', name: '德州扑克', seats: 6, bots: true, desc: '无限注德州，2~6 人：盲注 {10}/{20}，带入 {400}~{2000} 趣豆，满 2 人开局', available: true },
  { key: 'guandan', category: 'poker', name: '掼蛋', seats: 4, bots: true, trustee: true, desc: '四人两队对家，两副牌：逢人配百搭，进贡还贡，按名次升级，从 2 打过 A；每级 {50} 趣豆', available: true },
  { key: 'doukou', category: 'poker', name: '双扣', seats: 4, bots: true, trustee: true, desc: '四人两队对家，两副牌：抓 5、10、K 的分，双扣 3 倍，炸弹、同花顺、天王炸；每倍 {50} 趣豆', available: true },
  { key: 'doudizhu', category: 'poker', name: '斗地主', seats: 3, bots: true, trustee: true, desc: '三人一局，叫分抢地主：一个地主对两个农民，炸弹、春天翻倍；每分 {50} 趣豆', available: true },
  { key: 'shengji', category: 'poker', name: '升级', seats: 4, bots: true, trustee: true, desc: '四人两队对家，两副牌：亮主扣底，拖拉机、甩牌，闲家抓够 80 分上台，从 2 打过 A；每级 {50} 趣豆', available: true },
  { key: 'niuniu', category: 'poker', name: '牛牛', seats: 6, bots: true, trustee: true, desc: '看牌抢庄，2~6 人：抢庄 1~4 倍、下注 1~5 倍，牛牛 4 倍、五小牛 8 倍；底分 {20} 趣豆', available: true },
  { key: 'zhajinhua', category: 'poker', name: '炸金花', seats: 6, bots: true, trustee: true, desc: '2~6 人，三张牌比大小：闷牌、看牌、加注、比牌，豹子最大，235 吃豹子；底注 {10} 趣豆', available: true },
  { key: 'mahjong', category: 'mahjong', name: '大众麻将', seats: 4, bots: true, trustee: true, desc: '四人推倒胡：可吃碰杠，自摸、点炮都能胡，七对、清一色等番型叠加；每番 {20} 趣豆', available: true },
  { key: 'hzmahjong', category: 'mahjong', name: '杭州麻将', seats: 4, bots: true, trustee: true, desc: '四人，白板做财神：只能自摸，有财必爆头，飘财、杠开翻倍，三摊承包；底分 {30} 趣豆', available: true },
  { key: 'scmahjong', category: 'mahjong', name: '四川麻将', seats: 4, bots: true, trustee: true, desc: '四人血战到底：换三张、定缺，只碰不吃，刮风下雨即时结算，一家胡了其余接着打；底分 {10} 趣豆', available: true },
  { key: 'gomoku', category: 'board', name: '五子棋', seats: 2, bots: true, trustee: true, desc: '两人对弈：15 路棋盘，黑先，横竖斜连成五子获胜；每局输赢 {100} 趣豆', available: true },
  { key: 'xiangqi', category: 'board', name: '象棋', seats: 2, bots: true, trustee: true, desc: '两人对弈：中国象棋，红先，将死或困毙对方获胜；每局输赢 {100} 趣豆', available: true },
  { key: 'junqi', category: 'board', name: '军棋', seats: 2, bots: true, trustee: true, desc: '两人翻棋：50 子背面朝上，翻到的第一子定颜色，扛走对方军旗获胜；每局输赢 {100} 趣豆', available: true },
  { key: 'go', category: 'board', name: '围棋', seats: 2, bots: true, trustee: true, desc: '两人对弈：19 路，中国规则数子，黑贴 7.5 目；每局输赢 {100} 趣豆', available: true },
  { key: 'blackjack', category: 'macau', name: '21点', seats: 5, bots: false, desc: '和平台对赌，澳门规则：6 副牌，庄家 17 点停，黑杰克 3 赔 2，可加倍、分牌、保险；下注 {10}~{10000} 趣豆', available: true },
  { key: 'slots', category: 'macau', name: '幸运7', seats: 1, bots: false, desc: '一人一台：经典三转轴五条线，三个 7 赔 300 倍，返还率 96.4%；押注 {50}~{2500} 趣豆', available: true },
];

/** 大厅左侧游戏的默认顺序（后台可调）：这几个排在前面，其余按 GAMES 的顺序 */
export const DEFAULT_GAME_ORDER = ['guandan', 'holdem', 'doudizhu', 'doukou', 'shengji', 'zhajinhua', 'niuniu'];

/**
 * 整理游戏顺序：保留 list 里认识的 key（去重），没出现的按 fallback（默认 DEFAULT_GAME_ORDER 再接 GAMES）的顺序补在后面，
 * 结果总是包含全部游戏
 */
export function normalizeGameOrder(list, fallback) {
  const all = GAMES.map((g) => g.key);
  const base = fallback || [...DEFAULT_GAME_ORDER, ...all];
  const out = [];
  for (const k of [...(Array.isArray(list) ? list : []), ...base, ...all]) if (all.includes(k) && !out.includes(k)) out.push(k);
  return out;
}

/**
 * 按需加桌：每种游戏启动时建基础桌（普通 10、中级 6、高级 4、VIP 2），之后始终保留 SPARE_TABLES 张完全空的桌子——
 * 有人坐下导致空桌不够时自动加桌（桌号接着往后编），最多 maxTables 张（默认 500，环境变量 MAX_TABLES_PER_GAME）；
 * 有人离开后，排在最后、已经没人的多余桌子自动收掉（每个场次不会少于它的启动桌数，也不会让空桌少于 SPARE_TABLES 张）。
 * 只收最后面的桌子，所以桌号始终是连续的 1..N。
 */
export const SPARE_TABLES = 3;

/** 每个用户保留的历史战绩条数 */
export { HISTORY_MAX } from './mem-store.js';

/** 各排行榜最多显示的人数 */
export const RANK_SIZE = 10;
/** 排行榜缓存时长 */
export const RANK_CACHE_MS = 10_000;

/**
 * 取分数最高的 n 个（分数相同时 id 小的在前），只扫一遍、不排序整个数组。
 * @param {object[]} list
 * @param {number} n
 * @param {(x:object)=>number|null} score 返回 null 表示不参与
 */
function topN(list, n, score) {
  const top = []; // [{x, s}]，按分数从高到低
  for (const x of list) {
    const s = score(x);
    if (s == null) continue;
    if (top.length === n) {
      const last = top[n - 1];
      if (s < last.s || (s === last.s && x.id > last.x.id)) continue;
    }
    let i = top.length;
    while (i > 0 && (top[i - 1].s < s || (top[i - 1].s === s && top[i - 1].x.id > x.id))) i--;
    top.splice(i, 0, { x, s });
    if (top.length > n) top.pop();
  }
  return top.map((t) => t.x);
}
/** 某个时刻在北京时间（UTC+8）是哪一天，例如 "2026-12-03" */
/**
 * 一局里真人两两之间的趣豆流向：每个输家输掉的按各赢家赢的比例分给赢家。
 * 每对玩家都返回一条（没有往来的 flow、vol 为 0，也算同桌一局）。
 * @param {{uid:number, gross:number}[]} list 每人这局的输赢（服务费前）
 * @returns {{a:number, b:number, flow:number, vol:number}[]} a < b；flow 正数 = a 输给 b；vol 往来总额
 */
export function pairFlows(list) {
  const win = list.filter((x) => x.gross > 0);
  const sumWin = win.reduce((n, x) => n + x.gross, 0);
  const out = new Map();
  const pair = (x, y) => {
    const [a, b] = x < y ? [x, y] : [y, x];
    const k = `${a}|${b}`;
    if (!out.has(k)) out.set(k, { a, b, flow: 0, vol: 0 });
    return out.get(k);
  };
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) pair(list[i].uid, list[j].uid);
  for (const l of list) {
    if (l.gross >= 0) continue;
    for (const w of win) {
      const t = (-l.gross * w.gross) / sumWin;
      const p = pair(l.uid, w.uid);
      p.flow += l.uid === p.a ? t : -t;
      p.vol += t;
    }
  }
  return [...out.values()].map((p) => ({ ...p, flow: Math.round(p.flow), vol: Math.round(p.vol) }));
}

export const dayKey = (ms) => new Date(ms + 8 * 3600e3).toISOString().slice(0, 10);

/** 代码里写死下架的游戏（GAMES 里的 hidden: true）；后台下架的在 Lobby.hiddenGames 里 */
const hiddenInCode = (game) => !!GAMES.find((g) => g.key === game)?.hidden;

/** 某游戏是否支持托管 */
export const supportsTrustee = (game) => !!GAMES.find((g) => g.key === game)?.trustee;

/** 某游戏是否支持机器人 */
/** 游戏所属分类（'macau' 是和平台对赌的游戏） */
const categoryOf = (game) => GAMES.find((g) => g.key === game)?.category;
const supportsBots = (game) => !!GAMES.find((g) => g.key === game)?.bots;

/** 游戏标识 → 牌桌类 */
const TABLE_CLASSES = {
  holdem: HoldemTable, guandan: GuandanTable, doukou: DoukouTable, doudizhu: DoudizhuTable, mahjong: MahjongTable,
  hzmahjong: HangzhouMahjongTable, scmahjong: SichuanMahjongTable, shengji: ShengjiTable,
  niuniu: NiuniuTable, zhajinhua: ZhajinhuaTable,
  blackjack: BlackjackTable, slots: SlotsTable,
  gomoku: GomokuTable, xiangqi: XiangqiTable, junqi: JunqiTable, go: GoTable,
};

/**
 * 场次放大：各游戏配置里和趣豆有关的项（中级场 ×10、高级场和 VIP 场 ×100，见 shared/tiers.js）。
 * 新增游戏时把它的底分、限红、罚款等配置项加到这里。
 */
/** 星钻以上进大厅广播的冷却时间 */
export const VIP_ANNOUNCE_GAP_MS = 30 * 60 * 1000;

export const STAKE_KEYS = {
  holdem: ['smallBlind', 'bigBlind', 'maxBuyIn', 'minBuyIn'],
  guandan: ['coinPerStep', 'matchBonus', 'escapePenalty'],
  doukou: ['coinPerMultiple', 'escapePenalty'],
  doudizhu: ['baseCoins', 'escapePenalty'],
  shengji: ['coinPerStep', 'matchBonus', 'escapePenalty'],
  niuniu: ['baseCoins'],
  zhajinhua: ['ante', 'minCoins'],
  mahjong: ['unit', 'escapePenalty'],
  hzmahjong: ['unit', 'escapePenalty'],
  scmahjong: ['unit', 'escapePenalty'],
  gomoku: ['stake'], xiangqi: ['stake'], junqi: ['stake'], go: ['stake'],
  blackjack: ['minBet', 'maxBet'],
  slots: ['bets'],
};

/**
 * 是否允许在牌局进行中入座 / 增减机器人。
 * 德州（下一手开始参与）和澳门类游戏（各自和平台对赌）可以；其他游戏要等本局结束。
 */
const canJoinMidGame = (game) => game === 'holdem' || GAMES.find((g) => g.key === game)?.category === 'macau';

export class Lobby {
  /**
   * @param {object} opts
   * @param {import('./mysql-db.js').MySqlDB} opts.db 数据库（测试里是 test/helpers.js 的内存库）
   * @param {(uid:number, event:string, data:any)=>void} opts.emitToUser 向某个用户的所有连接推送事件
   * @param {(event:string, data:any, room?:string)=>void} opts.emitToLobby 向正在看大厅的连接推送事件（room 默认 'lobby'；
   *   桌子列表推给 'lobby:<游戏>'）
   * @param {Record<string, number>} [opts.tierTables] 各场次启动桌数（也是自动收桌的下限），默认按 TIERS 的 tables：普通 10、中级 6、高级 4、VIP 2
   *   （测试用来建小一点的大厅；没写的场次用默认值）
   * @param {number} [opts.maxTables=500] 每种游戏最多的桌子数量（按需自动加桌的上限）
   * @param {object} [opts.clock] 测试用计时器（传给每张牌桌和机器人管理器）
   * @param {object} [opts.botOptions] 机器人管理器的额外参数（如思考时间、随机函数，测试用）
   */
  constructor({ db, emitToUser, emitToLobby, tierTables: tierOpt, maxTables = 500, clock, botOptions = {} }) {
    this.db = db;
    /** 后台下架的游戏（存在 meta.hiddenGames，重启后保留） */
    this.hiddenGames = new Set(db.getMeta?.('hiddenGames') || []);
    this.emitToUser = emitToUser;
    this.emitToLobby = emitToLobby;
    /** 用户 id → 所在牌桌 */
    this.userTable = new Map();
    /** 用户 id → 当前连接数（同一账号可能开了多个页面） */
    this.connections = new Map();
    /** 等待推送最新信息（趣豆等）的用户 */
    this.dirtyUsers = new Set();
    /** VIP 升级回调（index.js 里接到系统消息）：(uid, from, to) => void */
    this.onVipUp = () => {};
    /** 推给所有连接（index.js 里接 io.emit），用于星钻以上进大厅的全服广播 */
    this.broadcast = () => {};
    /** 星钻以上进大厅广播的冷却：uid → 上次广播时间（重连、刷新页面不重复刷屏） */
    this.vipAnnounced = new Map();
    /** 大厅概况推送的节流计时器 */
    this.lobbyTimer = null;
    /** 桌子可能有变化、下次要推的游戏；上次推的概况和各游戏桌子列表（JSON，没变就不推） */
    this.dirtyGames = new Set();
    this.lastSummary = null;
    this.lastTables = new Map();
    /** 趣豆钱包 */
    this.wallet = this.makeWallet('coins');
    /** 各场次服务费基础费率（百分比，后台可改，存 meta rakeRates） */
    /** 正在结算的局：`游戏:桌号` → uid → 输赢（见 notePair） */
    this.roundBuf = new Map();
    this.rakeRates = { ...RAKE_DEFAULT, ...(db.getMeta?.('rakeRates') || {}) };
    /** 免服务费门槛：本局开始前趣豆少于这个数的赢家不收服务费（后台可改，存 meta rakeFreeBelow；0 = 不免） */
    this.rakeFreeBelow = db.getMeta?.('rakeFreeBelow') ?? RAKE_FREE_BELOW;
    /** 大厅左侧游戏的顺序（后台可调，存 meta gameOrder） */
    this.gameOrder = normalizeGameOrder(db.getMeta?.('gameOrder'));
    /** 机器人管理器 */
    this.bots = new BotManager(this, { clock, ...botOptions });
    this.clock = clock;
    /** 每种游戏的基础桌数（启动时建这么多，自动收桌不低于它）和上限 */
    /** 每个场次的基础桌数：普通 10、中级 6、高级 4、VIP 2（shared/tiers.js 的 tables） */
    this.tierBase = { ...tierTables(), ...(tierOpt || {}) };
    this.baseTables = Object.values(this.tierBase).reduce((a, b) => a + b, 0);
    this.maxTables = Math.max(this.baseTables, maxTables);
    /** 游戏标识 → 牌桌数组，桌号 1..N（连续）；启动时先建普通场，再中级、高级、VIP */
    this.tables = {};
    for (const game of Object.keys(TABLE_CLASSES)) {
      this.tables[game] = [];
      for (const t of OPEN_TIERS) for (let k = 0; k < this.tierBase[t.key]; k++) this.addTable(game, t.key);
    }
  }

  /**
   * 给某个游戏加一张桌子（桌号 = 现有桌数 + 1）。已到上限时返回 null。
   * 中级、高级场的桌子按场次倍数放大底分、限红等（STAKE_KEYS）。
   * @param {string} game
   * @param {string} [tier='normal'] 场次
   */
  addTable(game, tier = 'normal') {
    const list = this.tables[game];
    if (list.length >= this.maxTables) return null;
    const tr = tierOf(tier);
    let t = new TABLE_CLASSES[game]({ id: list.length + 1, clock: this.clock, wallet: this.wallet });
    if (tr.mult !== 1) {
      const config = scaleStakes(t.cfg, STAKE_KEYS[game] || [], tr.mult);
      t = new TABLE_CLASSES[game]({ id: list.length + 1, clock: this.clock, wallet: this.wallet, config });
    }
    t.tier = tr.key;
    // 挂上牌桌的回调：状态变化 → 推送；系统消息 → 推送到聊天；玩家被牌桌移出 → 同步记录
    t.onChange = (tb) => this.pushTable(tb);
    t.onMessage = (tb, msg) => this.pushChat(tb, msg);
    t.rakeFor = (uid, before) => this.rakeFor(t, uid, before);
    t.onHeld = (uid, n, tb) => this.setHeld(uid, tb.key, n);
    t.onRemoved = (uid, tb) => {
      if (this.userTable.get(uid) === tb) this.userTable.delete(uid);
      this.emitToUser(uid, 'table:left', { game: tb.game, id: tb.id });
      this.trimTables(tb.game);
      this.scheduleLobby(tb.game);
    };
    list.push(t);
    return t;
  }

  /** 某场次的空桌数 */
  emptyOf(game, tier) {
    return this.tables[game].filter((t) => t.tier === tier && t.playerCount() === 0).length;
  }

  /** 某场次空桌不够 SPARE_TABLES 张时自动加这个场次的桌（不超过上限） */
  ensureSpare(game, tier = 'normal') {
    const list = this.tables[game];
    if (!list) return;
    let empty = this.emptyOf(game, tier);
    let added = false;
    while (empty < SPARE_TABLES && this.addTable(game, tier)) { empty++; added = true; }
    if (added) this.scheduleLobby(game);
  }

  /**
   * 收掉排在最后、没人的多余桌子：最后一张桌子所在的场次，桌数要多于这个场次的基础桌数、
   * 空桌多于 SPARE_TABLES 张才收（只收最后面的，桌号保持连续）。
   */
  trimTables(game) {
    const list = this.tables[game];
    if (!list) return;
    let removed = false;
    while (list.length) {
      const last = list[list.length - 1];
      if (last.playerCount() !== 0) break;
      const count = list.filter((t) => t.tier === last.tier).length;
      if (count <= (this.tierBase[last.tier] || 0) || this.emptyOf(game, last.tier) <= SPARE_TABLES) break;
      last.clearTimer();
      this.bots.cancel(last);
      list.pop();
      removed = true;
    }
    if (removed) this.scheduleLobby(game);
  }

  /**
   * 赠送趣豆（每日打卡、每日任务、后台加豆）：同时记进用户字段 bonus。
   * bonus 是余额里“送的”那部分，不能换回 USDT（见 redeemable）。
   */
  giftCoins(uid, n, kind = 'gift', note = null) {
    const u = this.db.getUser(uid);
    if (!u || u.bot || !(n > 0)) return;
    this.wallet.give(uid, n);
    this.db.updateUser(uid, { bonus: (u.bonus || 0) + n });
    this.logCoins(uid, kind, n, note);
  }

  /**
   * 记一条趣豆流水（对局输赢以外的变动，对局的在战绩里），后台“趣豆记录”用。在余额变动之后调用，记下变动后的余额。
   * @param {number} uid
   * @param {string} kind register / fee / checkin / task / admin / horn / exchange / redeem
   * @param {number} delta 变化，扣为负
   * @param {string|null} [note] 说明
   * @param {number} [at] 时间；和别的记录（如 exchanges）对应时传同一个，补流水（initLedger）按它去重
   */
  logCoins(uid, kind, delta, note = null, at = Date.now()) {
    const u = this.db.getUser(uid);
    if (!u || u.bot || !delta) return;
    this.db.addCoinLog?.(uid, { kind, delta, balance: u.coins ?? 0, note, at });
  }

  /**
   * 记一条 USDT 流水（充值、提现以外的变动：返佣、兑换），后台“USDT 记录”用。在余额变动之后调用。
   * @param {number} uid
   * @param {string} kind commission / exchange / redeem
   * @param {number} delta 0.001 USDT 单位，扣为负
   * @param {string|null} [note]
   * @param {number} [at] 时间（和用户记录里的兑换、返佣记录用同一个时间）
   */
  logUsdt(uid, kind, delta, note = null, at = Date.now()) {
    const u = this.db.getUser(uid);
    if (!u || u.bot || !delta) return;
    this.db.addUsdtLog?.(uid, { kind, delta, balance: u.usdt ?? 0, note, at });
  }

  /** 趣豆真正花掉（对局输了、小喇叭）时，先算花的是送的部分 */
  useBonus(uid, n) {
    const u = this.db.getUser(uid);
    if (!u?.bonus || !(n > 0)) return;
    this.db.updateUser(uid, { bonus: Math.max(0, u.bonus - n) });
    this.markDirty(uid);
  }

  /** 是否充值到账过（只有充值过的玩家才能把趣豆换回 USDT） */
  hasRecharged(uid) {
    return this.db.depositsOf(uid).some((d) => d.status === 'credited');
  }

  /**
   * 能换回 USDT 的趣豆：充值过才有，等于钱包余额减去送的部分（充值换来的 + 牌局里赢来的）。
   * 德州买进的筹码不在钱包里，离桌兑现后才算。
   */
  redeemable(u) {
    if (!u || u.bot || !this.hasRecharged(u.id)) return 0;
    return Math.max(0, (u.coins || 0) - (u.bonus || 0));
  }

  /**
   * 某人在某张桌上的服务费率（百分比）：场次基础费率 × VIP 折扣；和平台对赌的游戏、机器人为 0；
   * 趣豆少于免服务费门槛（rakeFreeBelow）的也为 0。
   * @param {number} [before] 本局开始前的趣豆（钱包 + 桌上筹码，结算时牌桌传进来）；不传按现在的趣豆算（显示用）
   */
  rakeFor(table, uid, before) {
    if (categoryOf(table.game) === 'macau') return 0;
    const u = this.db.getUser(uid);
    if (!u || u.bot) return 0;
    if (this.rakeFree(u, before)) return 0;
    return rakePct(this.rakeRates[table.tier || 'normal'] ?? 0, u.vip || 0);
  }

  /** 牌桌上显示“免服务费”用：要收服务费的游戏里、我的趣豆低于门槛时返回门槛，否则 0 */
  rakeFreeFor(table, uid) {
    if (categoryOf(table.game) === 'macau') return 0;
    const u = this.db.getUser(uid);
    return u && !u.bot && this.rakeFree(u) ? this.rakeFreeBelow : 0;
  }

  /** 是否因为趣豆少于门槛免服务费（before 不传按现在的钱包 + 桌上的趣豆算） */
  rakeFree(u, before) {
    if (!(this.rakeFreeBelow > 0)) return false;
    const bal = before ?? (u.coins || 0) + Object.values(u.held || {}).reduce((s, n) => s + (Number(n) || 0), 0);
    return bal < this.rakeFreeBelow;
  }

  /**
   * 后台改免服务费门槛。立即生效：下一局结算起按新门槛，大厅和在座的牌桌马上刷新显示。
   * @returns {{ok:true, freeBelow:number}|{error:string}}
   */
  setRakeFree(v) {
    const r = normalizeRakeFree(v);
    if (r.error) return r;
    this.rakeFreeBelow = r.value;
    this.db.setMeta('rakeFreeBelow', r.value);
    for (const list of Object.values(this.tables)) for (const t of list) if (t.playerCount() > 0) this.pushTable(t);
    this.scheduleLobby();
    return { ok: true, freeBelow: r.value };
  }

  /** 按后台设的顺序排好的游戏列表（GAMES 的元素） */
  orderedGames() {
    const rank = new Map(this.gameOrder.map((k, i) => [k, i]));
    return [...GAMES].sort((a, b) => rank.get(a.key) - rank.get(b.key));
  }

  /**
   * 后台调整游戏顺序：传全部或部分游戏 key，没传的按原来的顺序排在后面。大厅马上刷新。
   * @returns {{ok:true, order:string[]}|{error:string}}
   */
  setGameOrder(list) {
    if (!Array.isArray(list) || list.some((k) => !GAMES.some((g) => g.key === k)) || new Set(list).size !== list.length) {
      return { error: '游戏顺序不对' };
    }
    this.gameOrder = normalizeGameOrder(list, this.gameOrder);
    this.db.setMeta('gameOrder', this.gameOrder);
    this.scheduleLobby();
    return { ok: true, order: [...this.gameOrder] };
  }

  /**
   * 后台改服务费基础费率（四个场次一起提交）。立即生效：下一局结算起按新费率，大厅和在座的牌桌马上刷新显示。
   * @returns {{ok:true, rates:object}|{error:string}}
   */
  setRakeRates(input) {
    const r = normalizeRakeRates(input);
    if (r.error) return r;
    this.rakeRates = r.rates;
    this.db.setMeta('rakeRates', r.rates);
    for (const list of Object.values(this.tables)) for (const t of list) if (t.playerCount() > 0) this.pushTable(t);
    this.scheduleLobby();
    return { ok: true, rates: { ...r.rates } };
  }

  /**
   * 创建钱包。牌桌通过它读写用户余额与战绩，余额永不为负。
   * 每次变化都会标记该用户，稍后推送最新的用户信息（事件 'me'）。
   * @param {'coins'} field 用户记录中的余额字段
   */
  makeWallet(field) {
    const lobby = this;
    return {
      /** 查询余额 */
      balance: (uid) => lobby.db.getUser(uid)?.[field] ?? 0,
      /** 扣除 n 个（最多扣到 0） */
      take(uid, n) {
        const u = lobby.db.getUser(uid);
        if (!u || n <= 0) return;
        const after = Math.max(0, (u[field] ?? 0) - n);
        lobby.db.updateUser(uid, { [field]: after });
        lobby.markDirty(uid);
        if (!u.bot) coinLog.info('扣豆', { uid, n, before: u[field] ?? 0, after, at: lobby.userTable.get(uid)?.key });
      },
      /** 增加 n 个 */
      give(uid, n) {
        const u = lobby.db.getUser(uid);
        if (!u || n <= 0) return;
        const after = (u[field] ?? 0) + n;
        lobby.db.updateUser(uid, { [field]: after });
        lobby.markDirty(uid);
        if (!u.bot) coinLog.info('加豆', { uid, n, before: u[field] ?? 0, after, at: lobby.userTable.get(uid)?.key });
      },
      /**
       * 记录一次对局战绩：played +1，赢了则 won +1；真人另外记一条战绩（db.addHistory，MySQL 存 game_history 表）。
       * @param {object} [info] { delta: 本局趣豆变化（扣完服务费后）, rake: 服务费, practice: 是否人机对战（不结算）, table: 桌号, turnover }
       */
      stat(uid, game, won, info = {}) {
        const u = lobby.db.getUser(uid);
        if (!u) return;
        const stats = u.stats || {};
        const g = stats[game] || { played: 0, won: 0 };
        g.played++;
        if (won) g.won++;
        stats[game] = g;
        const patch = { stats };
        if (!u.bot) {
          const rake = info.rake || 0;
          const entry = { game, won: !!won, delta: info.delta || 0, at: Date.now() };
          if (info.practice) entry.practice = true;
          if (info.table) entry.table = info.table;
          if (rake) entry.rake = rake;
          if (info.tier) entry.tier = info.tier;
          if (info.round) entry.round = info.round;
          lobby.db.addHistory(uid, entry);
          // 后台统计用的每人每天汇总；非人机的局另外累加进 rounds（每局一行）
          const turnover = info.practice ? 0 : Math.abs(info.turnover ?? entry.delta + rake);
          lobby.db.addDaily?.({ uid, game, tier: info.tier, practice: !!info.practice, won: !!won, delta: entry.delta, rake, turnover, at: entry.at });
          if (info.round && !info.practice) {
            lobby.db.addRound?.({ id: info.round, game, table: info.table, tier: info.tier, startedAt: info.roundAt ?? entry.at, endedAt: entry.at, rake, vol: Math.abs(entry.delta + rake) });
          }
          // 同桌真人两两之间的输赢流向（防互刷）；和平台对赌的游戏、人机对战不算
          if (!info.practice && categoryOf(game) !== 'macau') lobby.notePair(game, info.table, uid, entry.delta + rake, entry.at);
          // 当日输赢累计（今日赢豆榜用）、总输赢累计（总赢豆榜用）：按扣完服务费的净输赢；人机对战不结算，不计入
          // VIP 累计流水：每局输赢（服务费前）的绝对值；和平台对赌的游戏按下注额（turnover）。人机对战不算
          if (turnover > 0) patch.vipFlow = (u.vipFlow || 0) + turnover;
          if (!info.practice && entry.delta) {
            const day = dayKey(entry.at);
            const prev = u.dayNet?.day === day ? u.dayNet.net : 0;
            patch.dayNet = { day, net: prev + entry.delta };
            patch.totalNet = (u.totalNet || 0) + entry.delta;
            // 输掉的先算送的趣豆（bonus），赢来的直接是能换回 USDT 的部分
            if (entry.delta < 0 && u.bonus) patch.bonus = Math.max(0, u.bonus + entry.delta);
          }
          // 每日任务进度（和平台对赌的游戏不算）
          if (categoryOf(game) !== 'macau') patch.tasks = recordTaskRound(u.tasks, game, { practice: !!info.practice, won: !!won }, entry.at);
        }
        lobby.db.updateUser(uid, patch);
        lobby.markDirty(uid);
        if (patch.vipFlow) lobby.checkVip(uid);
        if (!u.bot) {
          const f = { uid, game, table: info.table, won: !!won, delta: info.delta || 0 };
          if (info.rake) f.rake = info.rake;
          if (info.practice) coinLog.debug('对局结算（人机，不结算）', f);
          else coinLog.info('对局结算', f);
          // 赢家牌桌上提示一行：本局盈利多少、服务费多少
          if (info.rake) lobby.emitToUser(uid, 'table:rake', { game, table: info.table, profit: (info.delta || 0) + info.rake, rake: info.rake });
        }
      },
    };
  }

  /**
   * 记一个真人这局的输赢（服务费前）。同一桌同一局的各家结算是在一个同步段里连续调的，
   * 攒到微任务里一起按 pairFlows 算出两两之间的流向，累加进 db.addPairFlow（MySQL pair_flow 表）。
   */
  notePair(game, table, uid, gross, at) {
    const key = `${game}:${table}`;
    let buf = this.roundBuf.get(key);
    if (buf?.has(uid)) { this.flushPair(key, buf); buf = null; } // 同一个人又结算了一次：上一局已经结束
    if (!buf) {
      buf = new Map();
      buf.at = at;
      this.roundBuf.set(key, buf);
      queueMicrotask(() => this.flushPair(key, buf));
    }
    buf.set(uid, gross);
  }

  /** 一局结算完：按 pairFlows 算两两流向，累加进库 */
  flushPair(key, buf) {
    if (this.roundBuf.get(key) !== buf) return; // 已经算过
    this.roundBuf.delete(key);
    if (buf.size < 2) return;
    const day = dayKey(buf.at);
    for (const p of pairFlows([...buf].map(([id, g]) => ({ uid: id, gross: g })))) this.db.addPairFlow?.({ day, ...p, rounds: 1, at: buf.at });
  }

  /**
   * 按累计流水、累计充值重算 VIP 等级，只升不降；升级了发升级礼包（跨级时每一级都给，送的趣豆不能换回 USDT），
   * 推送用户信息并回调 onVipUp（系统消息）。
   * @returns {number} 现在的等级
   */
  checkVip(uid) {
    const u = this.db.getUser(uid);
    if (!u || u.bot) return 0;
    const old = u.vip || 0;
    const lv = vipOf(u.vipFlow, u.vipPaid);
    if (lv <= old) return old;
    this.db.updateUser(uid, { vip: lv });
    const gift = vipGiftBetween(old, lv);
    if (gift > 0) this.giftCoins(uid, gift, 'vip', `升级 VIP${lv} ${vipTitle(lv)} 礼包`);
    this.markDirty(uid);
    log.info('VIP 升级', { uid, from: old, to: lv, gift, flow: u.vipFlow || 0, paid: u.vipPaid || 0 });
    this.onVipUp(uid, old, lv, gift);
    return lv;
  }

  /**
   * 启动时把有累计数据的玩家都重算一遍（调整门槛后，已经够格的马上升级，不用等下一局）。只在启动时扫一遍用户。
   * @returns {number} 升级了几个人
   */
  recheckVip() {
    let n = 0;
    for (const u of this.db.allUsers()) {
      if (u.bot || !(u.vipFlow || u.vipPaid)) continue;
      const old = u.vip || 0;
      if (this.checkVip(u.id) > old) n++;
    }
    if (n) log.info('按新门槛补升 VIP', { users: n });
    return n;
  }

  /** 充值到账：累计充值（0.001 USDT 单位）加上，重算 VIP（RechargeService.credit 调用） */
  addVipPaid(uid, units) {
    const u = this.db.getUser(uid);
    if (!u || u.bot || !(units > 0)) return;
    this.db.updateUser(uid, { vipPaid: (u.vipPaid || 0) + units });
    this.checkVip(uid);
  }

  /** 星钻以上的玩家进大厅（第一个连接）：全服广播一条，同一人 30 分钟内只播一次 */
  announceVipLobby(uid) {
    const u = this.db.getUser(uid);
    if (!u || u.bot || (u.vip || 0) < VIP_ANNOUNCE_MIN) return;
    const now = this.clock?.now ? this.clock.now() : Date.now(); // 生产环境大厅没有注入 clock
    if (this.vipAnnounced.has(uid) && now - this.vipAnnounced.get(uid) < VIP_ANNOUNCE_GAP_MS) return;
    this.vipAnnounced.set(uid, now);
    this.broadcast('horn', { id: `vip-${uid}-${now}`, vip: u.vip, name: u.nickname, avatar: u.avatar, text: vipLobbyText(u.vip, u.nickname), at: now });
  }

  /**
   * 标记用户信息已变化。用微任务合并：同一次操作中多次变化只推送一次。
   */
  markDirty(uid) {
    this.dirtyUsers.add(uid);
    queueMicrotask(() => {
      for (const id of this.dirtyUsers) this.emitToUser(id, 'me', this.publicUser(this.db.getUser(id)));
      this.dirtyUsers.clear();
    });
  }

  /**
   * 用户的公开信息（发给客户端）。注意不包含密码哈希等敏感字段。
   * table 字段表示用户当前所在的牌桌，前端据此自动跳转。
   */
  publicUser(u) {
    if (!u) return null;
    const t = this.userTable.get(u.id);
    return {
      id: u.id, username: u.username, nickname: u.nickname, avatar: u.avatar,
      coins: u.coins, // 趣豆
      usdt: u.usdt || 0, // USDT 余额（0.001 USDT 单位，见 shared/currency.js）
      bonus: u.bonus || 0, // 余额里送的趣豆（注册、打卡、任务、后台加的），不能换回 USDT
      recharged: this.hasRecharged(u.id), // 充值过才能把趣豆换回 USDT
      redeemable: this.redeemable(u), // 现在能换回 USDT 的趣豆
      stats: u.stats || {}, createdAt: u.createdAt,
      vip: u.vip || 0, vipFlow: u.vipFlow || 0, vipPaid: u.vipPaid || 0, // VIP 等级、累计流水（趣豆）、累计充值（0.001 USDT 单位），见 shared/vip.js
      lastCheckin: u.lastCheckin || null, checkinStreak: u.checkinStreak || 0, checkinDays: u.checkinDays || 0, // 连续打卡（客户端按北京时间日期判断今天打过没有）
      tasks: u.tasks || null, // 每日任务进度（shared/daily.js）
      nickChangedAt: u.nickChangedAt || null, avatarChangedAt: u.avatarChangedAt || null, // 最近修改昵称 / 头像的时间（7 天一次）
      email: u.email || null, emailVerified: !!u.emailVerified, // 邮箱（找回密码用；publicUser 只发给本人）
      hornDay: u.hornDay || null, hornCount: u.hornCount || 0, // 小喇叭：最近一次发的日期、那天发了几次（shared/currency.js 的 hornsLeft）
      hornMute: u.hornMute ? { until: u.hornMute.until ?? null, reason: u.hornMute.reason || '' } : null, // 小喇叭禁言（until 为 null 是永久）
      table: t ? { game: t.game, id: t.id } : null,
      unread: unreadOf(u), // 消息中心未读数：{ sys, chat, friend }
    };
  }

  /** 某游戏是否下架（代码里写死的，或后台下架的）：大厅不显示，真人不能入座 */
  isHidden(game) {
    return hiddenInCode(game) || this.hiddenGames.has(game);
  }

  // ======================================================================
  // 后台管理（通过 internal-api.js 调用）
  // ======================================================================

  /**
   * 后台上架 / 下架游戏。下架后大厅不显示、不能新入座；已经在桌上的人可以打完，离开后就进不来了。
   * @returns {{ok:true}|{error:string}}
   */
  setHidden(game, hidden) {
    if (!this.tables[game]) return { error: '游戏不存在' };
    if (hidden) this.hiddenGames.add(game);
    else this.hiddenGames.delete(game);
    this.db.setMeta('hiddenGames', [...this.hiddenGames]);
    this.scheduleLobby(game);
    return { ok: true };
  }

  /** 后台看的游戏列表：上下架状态、桌数、在玩人数（真人 / 机器人） */
  adminGames() {
    return this.orderedGames().map((g) => {
      let busy = 0, humans = 0, bots = 0;
      for (const t of this.tables[g.key] || []) {
        let n = 0;
        for (const s of t.seats) {
          if (!s || s.left) continue;
          n++;
          if (s.bot) bots++; else humans++;
        }
        if (n) busy++;
      }
      return {
        key: g.key, name: g.name, category: g.category, seats: g.seats, bots: !!g.bots,
        hidden: this.isHidden(g.key), hiddenInCode: hiddenInCode(g.key),
        tables: (this.tables[g.key] || []).length, busy, humans, botsSeated: bots,
      };
    });
  }

  /** 后台看某个游戏有人的桌子 */
  adminTables(game) {
    const list = this.tables[game];
    if (!list) return null;
    return list.filter((t) => t.seats.some((s) => s && !s.left)).map((t) => ({
      ...t.summary(),
      friend: !!t.invite,
      seats: t.seats.map((s) => (s && !s.left ? { userId: s.userId, name: s.name, bot: !!s.bot, online: s.bot ? true : !!s.online, auto: !!s.auto } : null)),
    }));
  }

  /**
   * 后台解散牌桌：所有人离桌（不算逃跑、不罚款，棋类不判负），机器人一起走。
   * @returns {{ok:true, users:number[]}|{error:string}}
   */
/**
   * 记下某个玩家押在某张桌上的趣豆（用户字段 held：`游戏:桌号` → 数额）。服务器崩溃没来得及退时，
   * 下次启动由 refundHeld 按它退回。机器人不记。
   */
  setHeld(uid, key, n) {
    const u = this.db.getUser(uid);
    if (!u || u.bot) return;
    const held = { ...(u.held || {}) };
    if (n) held[key] = n;
    else delete held[key];
    if (!n && !(key in (u.held || {}))) return;
    this.db.updateUser(uid, { held: Object.keys(held).length ? held : undefined });
  }

  /**
   * 把 held 里记的趣豆退回钱包（扣回的最多扣到 0），记趣豆流水 refund，清掉 held。
   * @returns {number} 实际变动
   */
  refundOne(uid, note) {
    const u = this.db.getUser(uid);
    if (!u?.held) return 0;
    const n = Object.values(u.held).reduce((a, b) => a + (Number(b) || 0), 0);
    const before = u.coins ?? 0;
    if (n > 0) this.wallet.give(uid, n);
    else if (n < 0) this.wallet.take(uid, -n);
    this.db.updateUser(uid, { held: undefined });
    const delta = (this.db.getUser(uid).coins ?? 0) - before;
    this.logCoins(uid, 'refund', delta, note);
    return delta;
  }

  /**
   * 启动时调用：上次没正常关服（崩溃、被 kill -9）留下的押桌趣豆退回钱包。只在启动时扫一遍用户。
   * @returns {number} 退了几个人
   */
  refundHeld() {
    let k = 0;
    for (const u of this.db.allUsers()) {
      if (u.held && !u.bot) {
        const d = this.refundOne(u.id, '服务器重启，退回上次牌桌上的趣豆');
        log.warn('启动退回押桌趣豆', { uid: u.id, delta: d });
        k++;
      }
    }
    return k;
  }

  /**
   * 关服：所有牌桌停表，本局作废，桌上筹码和本局投入的趣豆退回钱包（德州的筹码、其他游戏本局已扣的）。
   * 之后不再接受入座和操作。index.js 收到 SIGINT/SIGTERM 时先调它，再 db.close()。
   * @returns {{users:number, total:number}}
   */
  shutdown() {
    this.closing = true;
    const where = new Map(); // uid → 最后一张有押桌的桌子（通知用）
    for (const list of Object.values(this.tables)) {
      for (const t of list) {
        t.clearTimer();
        t.onChange = () => {};
        t.onHeld = () => {};
        for (const [uid, n] of t.heldMap()) {
          this.setHeld(uid, t.key, n); // 以最新的为准
          where.set(uid, t);
        }
        t.heldSent = new Map();
        t.flow.clear();
        for (const s of t.seats) if (s && 'stack' in s) { s.stack = 0; delete s.practiceBase; }
      }
    }
    let users = 0, total = 0;
    for (const uid of new Set([...where.keys(), ...this.userTable.keys()])) {
      if (!this.db.getUser(uid)?.held) continue;
      const d = this.refundOne(uid, '服务器维护，本局作废，退回牌桌上的趣豆');
      users++;
      total += d;
      const t = where.get(uid) || this.userTable.get(uid);
      this.emitToUser(uid, 'table:closed', { game: t?.game, id: t?.id, refund: d });
    }
    log.info('关服退回押桌趣豆', { users, total });
    return { users, total };
  }

  dismissTable(game, id) {
    const t = this.getTable(game, id);
    if (!t) return { error: '牌桌不存在' };
    const seated = t.seats.filter((s) => s && !s.left);
    const humans = seated.filter((s) => !s.bot).map((s) => s.userId);
    const bots = seated.filter((s) => s.bot).map((s) => s.userId);
    t.system?.('⚠ 管理员解散了本桌');
    t.dismissing = true; // escapeFine 不罚款、棋类不判负
    try {
      for (const uid of [...humans, ...bots]) if (this.userTable.get(uid) === t) this.leave(uid);
    } finally {
      t.dismissing = false;
    }
    return { ok: true, users: humans };
  }

  /**
   * 后台调整趣豆：delta > 0 加，< 0 扣（不能扣成负数）。在 coins 日志里记原因和操作人。
   * @returns {{ok:true, coins:number}|{error:string}}
   */
  adjustCoins(uid, delta, { reason = '', admin = '' } = {}) {
    const u = this.db.getUser(uid);
    if (!u || u.bot) return { error: '用户不存在' };
    if (!Number.isSafeInteger(delta) || delta === 0) return { error: '数量不对' };
    if (delta < 0 && (u.coins ?? 0) + delta < 0) return { error: `余额不足：当前只有 ${u.coins ?? 0}` };
    // 后台加的算赠送（不能换回 USDT），扣的先扣赠送部分
    if (delta > 0) this.giftCoins(uid, delta, 'admin', reason);
    else { this.wallet.take(uid, -delta); this.useBonus(uid, -delta); this.logCoins(uid, 'admin', delta, reason); }
    coinLog.warn('后台调整趣豆', { uid, delta, after: this.db.getUser(uid).coins, reason, admin });
    return { ok: true, coins: this.db.getUser(uid).coins };
  }

  /** 按游戏和桌号查找牌桌 */
  getTable(game, id) {
    return this.tables[game]?.find((t) => t.id === Number(id)) || null;
  }

  /** 大厅概况（不含桌子）：游戏分类和列表、服务费基础费率（不含真实人数）。推给 'lobby' 房间（lobby:state） */
  lobbySummary() {
    // 不带在线人数、各游戏在玩人数：大厅不显示真实人数（也不放进推送数据里）
    const categories = CATEGORIES;
    const games = this.orderedGames().filter((g) => !this.isHidden(g.key));
    // rake：各场次服务费基础费率；
    // withdrawFees：各段位提现手续费（后台可改，见 withdraw.js setWithdrawFees）
    // rakeFreeBelow：趣豆少于这个数的赢家免服务费
    return { categories, games, rake: { ...this.rakeRates }, rakeFreeBelow: this.rakeFreeBelow,
      withdrawFees: withdrawFeeTable(this.db.getMeta?.('withdrawFees')) };
  }

  /**
   * 某个游戏所有桌子的座位情况（locked：好友房，只能通过邀请链接加入）；下架的游戏为空。
   * 发给大厅所有人看，昵称脱敏（张三丰 → 张*丰），自己的昵称由客户端按 userId 换回全称。
   */
  gameTables(game) {
    if (!this.tables[game] || this.isHidden(game)) return [];
    return this.tables[game].map((t) => {
      const s = t.summary();
      return { ...s, seats: s.seats.map((x) => x && { ...x, name: maskName(x.name) }), locked: !!t.invite };
    });
  }

  /** 完整快照（概况 + 所有游戏的桌子），测试和调试用；推送分成 lobby:state 和各游戏的 lobby:tables */
  lobbySnapshot() {
    const tables = {};
    for (const game of Object.keys(this.tables)) if (!this.isHidden(game)) tables[game] = this.gameTables(game);
    return { ...this.lobbySummary(), tables };
  }

  /**
   * 节流推送大厅：250ms 内的多次变化合并为一次。概况推给 'lobby' 房间，桌子列表只推有变化的游戏、
   * 只推给正在看这个游戏的连接（'lobby:<游戏>' 房间）；内容和上次推的一样就不推（牌局中的出牌不影响桌子概况）。
   * @param {string} [game] 哪个游戏的桌子可能变了
   */
  scheduleLobby(game) {
    if (game) this.dirtyGames.add(game);
    if (this.lobbyTimer) return;
    this.lobbyTimer = setTimeout(() => {
      this.lobbyTimer = null;
      this.flushLobby();
    }, 250);
  }

  /** 推送有变化的大厅数据（见 scheduleLobby） */
  flushLobby() {
    const sum = this.lobbySummary();
    const js = JSON.stringify(sum);
    if (js !== this.lastSummary) {
      this.lastSummary = js;
      this.emitToLobby('lobby:state', sum);
    }
    for (const game of this.dirtyGames) {
      const tables = this.gameTables(game);
      const j = JSON.stringify(tables);
      if (j === this.lastTables.get(game)) continue;
      this.lastTables.set(game, j);
      this.emitToLobby('lobby:tables', { game, tables }, `lobby:${game}`);
    }
    this.dirtyGames.clear();
  }

  /** 牌桌上需要接收推送的用户（不含中途离开的“幽灵座位”） */
  seatedUsers(table) {
    return table.seats.filter((s) => s && !s.left).map((s) => s.userId);
  }

  /**
   * 推送牌桌状态：给每位在座玩家各发一份“他自己视角”的状态。
   * 附带 serverNow（服务器当前时间），前端用来校正倒计时的时钟偏差。
   */
  pushTable(table) {
    const serverNow = Date.now();
    for (const uid of this.seatedUsers(table)) {
      this.emitToUser(uid, 'table:state', { ...this.tableState(table, uid), serverNow });
    }
    this.bots.onTableChange(table); // 让桌上的机器人看看是否轮到自己
    this.scheduleLobby(table.game);
  }

  /**
   * 某位玩家视角的牌桌状态，附加大厅层面的信息：
   *   escape   中途逃跑罚款的趣豆数（没有罚款的游戏为 null），前端离桌确认时显示
   *   canBots  我现在能不能叫机器人坐满（只有我一个真人、有空位、不在牌局中）
   *   rakePct  我在这桌赢了收的服务费率（百分比，已按 VIP 折扣；和平台对赌的游戏、趣豆低于免服务费门槛的为 0）
   *   rakeFree 免服务费门槛（rakeFreeBelow）：我的趣豆低于它、所以不收服务费时才有，否则为 0
   *   practice 是否人机对战（不结算趣豆）
   *   trustee  这个游戏能不能托管
   *   auto     各座位是否在托管中（下标为座位号）
   */
  tableState(table, uid) {
    const fine = table.cfg?.escapePenalty;
    return {
      ...table.stateFor(uid),
      escape: fine || null,
      practice: table.practice,
      canBots: this.canFillBots(table, uid) === true,
      rakePct: this.rakeFor(table, uid),
      rakeFree: this.rakeFreeFor(table, uid),
      trustee: supportsTrustee(table.game),
      auto: table.seats.map((s) => !!(s && s.auto)),
      invite: table.invite?.code || null, // 好友房邀请码（同桌的人都能拿去分享）
      tier: table.tier || 'normal', // 场次（前端按它换牌桌底色、放大筹码面值）
      vips: this.seatVips(table), // 在座真人的 VIP 等级 { userId: 等级 }（VIP0 不列），头像角标用
    };
  }

  /** 在座真人的 VIP 等级（VIP0 不列） */
  seatVips(table) {
    const out = {};
    for (const s of table.seats) {
      if (!s || s.bot) continue;
      const lv = this.db.getUser(s.userId)?.vip || 0;
      if (lv) out[s.userId] = lv;
    }
    return out;
  }

  /** 把聊天/系统消息推送给同桌所有玩家 */
  pushChat(table, msg) {
    for (const uid of this.seatedUsers(table)) this.emitToUser(uid, 'table:chat', msg);
  }

  // ======================================================================
  // 连接管理
  // ======================================================================

  /** 是否在线（至少有一个连接） */
  isOnline(uid) {
    return (this.connections.get(uid) || 0) > 0;
  }

  /** 用户建立了一个连接；若他原本就在某张桌上（断线重连），恢复在线状态 */
  connect(uid) {
    this.connections.set(uid, (this.connections.get(uid) || 0) + 1);
    const t = this.userTable.get(uid);
    if (t) t.setOnline(uid, true);
    this.scheduleLobby();
  }

  /** 用户断开一个连接；最后一个连接也断开时才算掉线，由牌桌决定是离桌还是托管 */
  disconnect(uid) {
    if (this.closing) return;
    const n = (this.connections.get(uid) || 1) - 1;
    if (n > 0) { this.connections.set(uid, n); return; }
    this.connections.delete(uid);
    const t = this.userTable.get(uid);
    if (t && !t.setOnline(uid, false)) {
      this.userTable.delete(uid);
      this.closeInviteIfEmpty(t);
    }
    this.scheduleLobby();
  }

  /**
   * 好友房：生成（或拿到已有的）邀请码，开了之后没有邀请码的真人不能坐这桌，快速开始也不会分到这桌。
   * 桌上的真人都走了就自动关闭。人机对战的桌子不能邀请（有机器人时真人本来就进不来）。
   * @returns {{ok:true, game:string, id:number, code:string}|{error:string}}
   */
  invite(uid) {
    const t = this.userTable.get(uid);
    if (!t || t.seatOf(uid) < 0) return { error: '请先入座' };
    if (t.seats.some((s) => s && s.bot && !s.left)) return { error: '人机对战的桌子不能邀请好友，先把机器人移走' };
    if (!t.invite) {
      t.invite = { code: crypto.randomBytes(4).toString('hex'), by: uid };
      this.pushTable(t);
    }
    return { ok: true, game: t.game, id: t.id, code: t.invite.code };
  }

  /** 桌上已经没有真人了：关闭好友房 */
  closeInviteIfEmpty(t) {
    if (t.invite && !t.seats.some((s) => s && !s.bot && !s.left && this.userTable.get(s.userId) === t)) {
      t.invite = null;
      this.scheduleLobby(t.game);
    }
  }

  // ======================================================================
  // 玩家操作（由 Socket 事件调用，返回值作为 ack 发回客户端）
  // ======================================================================

  /**
   * 入座。如果用户已在其他桌：
   *   - 正在比赛中（德州、澳门类除外）→ 拒绝（避免误操作导致逃跑扣豆）；
   *   - 否则先离开原桌再入座新桌。
   * 有机器人的桌子（人机对战）其他真人不能入座。
   * 真人要和真人打至少要有 MIN_SIT_COINS 趣豆；不够的只能坐空桌和机器人练习（人机对战不结算），
   * 这时别的真人也不能坐到他这桌（免得和余额为 0 的人打真钱局）。
   * @param {number} uid 用户
   * @param {string} game 游戏标识
   * @param {number} tableId 桌号
   * @param {number|null} seat 座位号，null 表示任意空位
   * @param {string} [code] 好友房邀请码：开了邀请的桌子，没有邀请码的真人不能坐
   */
  sit(uid, game, tableId, seat, code) {
    if (this.closing) return { error: '服务器维护中，请稍后再来' };
    const user = this.db.getUser(uid);
    const table = this.getTable(game, tableId);
    if (!user || !table) return { error: '牌桌不存在' };
    const cur = this.userTable.get(uid);
    if (cur === table && table.seatOf(uid) >= 0) return { ok: true, game, id: table.id, seat: table.seatOf(uid) };
    if (!user.bot) {
      if (this.isHidden(game)) return { error: '这个游戏暂未开放' };
      // 场次门槛：VIP 场要星钻以上；余额不够不能进（错误文字带“趣豆不足”，前端据此弹出“是否去充值”）
      const tr = tierOf(table.tier);
      const denied = tierDenied(tr, user.coins, user.vip);
      if (denied) return { error: denied, tier: tr.key };
      if (table.seats.some((s) => s && s.bot && !s.left)) return { error: '这桌是人机对战，不能加入' };
      if (table.invite && String(code || '') !== table.invite.code) return { error: '这是好友房，要通过好友的邀请链接才能加入' };
      const poor = (u) => (u.coins ?? 0) < MIN_SIT_COINS;
      const others = table.seats.filter((s) => s && !s.bot && !s.left && s.userId !== uid);
      const humans = others.map((s) => this.db.getUser(s.userId));
      if (poor(user)) {
        // 趣豆太少：只能坐空桌和机器人练习（和平台对赌的游戏没有机器人，照样提示充值）
        if (!supportsBots(game)) return { error: `入座至少需要 ${MIN_SIT_COINS} 趣豆，你的趣豆不足` };
        if (humans.length) return { error: `你的趣豆不足 ${MIN_SIT_COINS}，只能找空桌和机器人练习（人机对战不结算）` };
      } else if (others.some((s) => this.poorSeat(s))) {
        return { error: '这桌的玩家正在和机器人练习，换一桌吧' };
      }
    }
    if (cur) {
      if (cur.isPlaying() && !canJoinMidGame(cur.game)) return { error: '你正在其他牌桌比赛中，请先离开' };
      this.leave(uid);
    }
    const res = table.sit(user, seat == null ? null : Number(seat));
    if (res.ok) {
      this.userTable.set(uid, table);
      this.markDirty(uid);
      this.ensureSpare(game, table.tier); // 这个场次空桌不够了就自动加桌
      // 星钻以上入座：同桌聊天区一条系统提示，同桌每个人的牌桌上弹一下横幅
      if (!user.bot && (user.vip || 0) >= VIP_ANNOUNCE_MIN) {
        const text = vipTableText(user.vip, user.nickname);
        table.system(text);
        for (const id of this.seatedUsers(table)) this.emitToUser(id, 'vip:enter', { vip: user.vip, name: user.nickname, avatar: user.avatar, text });
      }
      table.changed(); // 再推送一次，确保新入座的玩家收到牌桌状态
      return { ...res, game, id: table.id };
    }
    return res;
  }

  /**
   * 快速开始：自动挑一张有空位的桌子入座。
   * 优先选人多的桌子（更快凑齐开局）；掼蛋只能选未开局的桌子，德州可以中途入座；不选人机对战的桌子。
   */
  quickJoin(uid, game, tier) {
    if (this.closing) return { error: '服务器维护中，请稍后再来' };
    const list = this.tables[game];
    if (!list) return { error: '游戏不存在' };
    if (this.isHidden(game)) return { error: '这个游戏暂未开放' };
    const user = this.db.getUser(uid);
    const coins = user?.coins ?? 0;
    // 没指定场次：按余额和 VIP 等级选够得上的最高场次（VIP 场 > 高级 > 中级 > 普通）；这个场次没空位就往下一级找
    const order = tier ? [tierOf(tier)] : tiersFor(coins, user?.vip).reverse();
    if (!order.length) order.push(tierOf('normal'));
    const cur = this.userTable.get(uid);
    if (cur && cur.game === game && order.some((t) => t.key === cur.tier)) return { ok: true, game, id: cur.id };
    const tr = order[0];
    const denied = tierDenied(tr, coins, user?.vip);
    if (denied) return { error: denied, tier: tr.key };
    // 趣豆太少的只能坐空桌（和机器人练习）；够的不进有这种玩家的桌
    const iAmPoor = coins < MIN_SIT_COINS;
    for (const t0 of order) {
      const canJoin = (t) => t.tier === t0.key && !t.invite && t.seats.some((s) => !s) && !t.seats.some((s) => s && s.bot)
        && (canJoinMidGame(game) || !t.isPlaying())
        && (iAmPoor ? t.playerCount() === 0 : !t.seats.some((s) => s && !s.left && this.poorSeat(s)));
      const candidates = list.filter(canJoin).sort((a, b) => b.playerCount() - a.playerCount());
      if (candidates.length) return this.sit(uid, game, candidates[0].id, null);
    }
    return { error: '暂无空位，请稍后再试' };
  }

  /** 在座的真人是不是“趣豆太少、只能和机器人练习”的：钱包 + 桌上的筹码（德州）不足 MIN_SIT_COINS */
  poorSeat(seat) {
    if (!seat || seat.bot) return false;
    return (this.db.getUser(seat.userId)?.coins ?? 0) + (seat.stack || 0) < MIN_SIT_COINS;
  }

  /** 离开当前牌桌 */
  leave(uid) {
    const t = this.userTable.get(uid);
    if (!t) return { ok: true };
    if (this.closing) return { ok: true }; // 关服时桌上的趣豆已经统一退了，不再走离桌（免得算逃跑罚款）
    const res = t.leave(uid);
    this.userTable.delete(uid);
    this.closeInviteIfEmpty(t);
    this.trimTables(t.game); // 多余的空桌自动收掉
    this.markDirty(uid);
    this.emitToUser(uid, 'table:left', { game: t.game, id: t.id });
    return res;
  }

  /** 准备/取消准备（只有支持准备的游戏才有，如掼蛋） */
  ready(uid) {
    if (this.closing) return { error: '服务器维护中，请稍后再来' };
    const t = this.userTable.get(uid);
    if (!t || !t.ready) return { error: '当前不能准备' };
    return t.ready(uid);
  }

  /** 游戏内操作，原样交给牌桌处理 */
  act(uid, action) {
    if (this.closing) return { error: '服务器维护中，请稍后再来' };
    const t = this.userTable.get(uid);
    if (!t) return { error: '你不在牌桌上' };
    if (!action || typeof action !== 'object') return { error: '参数错误' };
    return t.act(uid, action);
  }

  /**
   * 托管 / 取消托管：托管后由机器人管理器用机器人的出牌逻辑替这个座位行动（见 bots/bot-manager.js），
   * 托管状态一直保留到玩家取消或离桌。
   * @param {number} uid
   * @param {boolean} on
   */
  setAuto(uid, on) {
    const t = this.userTable.get(uid);
    if (!t) return { error: '你不在牌桌上' };
    if (!supportsTrustee(t.game)) return { error: '这个游戏不能托管' };
    const s = t.seats[t.seatOf(uid)];
    if (!s || s.left) return { error: '你不在牌桌上' };
    s.auto = !!on;
    this.pushTable(t);
    return { ok: true, auto: s.auto };
  }

  /** 牌桌聊天：去掉首尾空白，最长 120 字 */
  chat(uid, text) {
    const t = this.userTable.get(uid);
    const u = this.db.getUser(uid);
    if (!t || !u) return { error: '你不在牌桌上' };
    const clean = String(text || '').trim().slice(0, 120);
    if (!clean) return { error: '消息为空' };
    this.pushChat(t, { from: u.nickname, avatar: u.avatar, text: clean, at: Date.now() });
    return { ok: true };
  }

  /** 客户端请求重新获取牌桌状态（页面刷新、重连后）；不在桌上则告诉它已离桌 */
  sync(uid) {
    const t = this.userTable.get(uid);
    if (t) this.emitToUser(uid, 'table:state', { ...this.tableState(t, uid), serverNow: Date.now() });
    else this.emitToUser(uid, 'table:left', null);
  }

  // ======================================================================
  // 机器人
  // ======================================================================

  /**
   * 能不能在这张桌叫机器人：游戏支持机器人、桌上只有我一个真人、有空位、不在牌局中。
   * @returns {true|string} 可以返回 true，否则返回原因
   */
  canFillBots(t, uid) {
    if (!supportsBots(t.game)) return '这个游戏是和平台对赌的，不需要机器人';
    if ((t.tier || 'normal') !== 'normal') return `${tierOf(t.tier).name}只能真人对战，不支持机器人`;
    if (t.seatOf(uid) < 0) return '请先入座';
    if (t.seats.some((s) => s && !s.bot && !s.left && s.userId !== uid)) return '桌上还有其他玩家，只能真人对战';
    if (!t.seats.some((s) => !s)) return '没有空座位了';
    if (t.isPlaying()) return '牌局进行中，不能添加机器人';
    return true;
  }

  /**
   * 用机器人一次坐满我所在牌桌的所有空位，然后直接开局。
   * 只有桌上只剩我一个真人时才可以；需要准备的游戏替我点“准备”（机器人入座即准备）。
   * @param {number} uid
   */
  fillBots(uid) {
    const t = this.userTable.get(uid);
    if (!t) return { error: '请先入座' };
    const ok = this.canFillBots(t, uid);
    if (ok !== true) return { error: ok };
    let added = 0;
    for (let idx = 0; idx < t.maxSeats; idx++) {
      if (t.seats[idx]) continue;
      const bot = this.bots.pickBot();
      const res = this.sit(bot.id, t.game, t.id, idx);
      if (!res.ok) break;
      if (t.ready) t.ready(bot.id);
      added++;
    }
    if (!added) return { error: '添加机器人失败' };
    // 需要准备的游戏：替我准备，凑满即开局（德州满 2 人自动开局）
    const me = t.seats[t.seatOf(uid)];
    if (t.ready && me && !me.ready) t.ready(uid);
    return { ok: true, added };
  }

  /**
   * 把机器人请出牌桌。除德州外，牌局进行中不能移除。移除后空位只能再叫机器人坐满（其他真人不能加入）。
   * @param {number} uid 发起请求的真人（必须在同一张桌）
   * @param {number} seat 机器人所在座位
   */
  removeBot(uid, seat) {
    const t = this.userTable.get(uid);
    if (!t) return { error: '请先入座' };
    const s = t.seats[Number(seat)];
    if (!s || !s.bot || s.left) return { error: '这个座位不是机器人' };
    if (!canJoinMidGame(t.game) && t.isPlaying()) return { error: '牌局进行中，不能移除机器人' };
    return this.leave(s.userId);
  }

  /**
   * 人机对战：找一张完全空的桌子，自己坐 1 号位，其余座位全部由机器人坐满，直接开局。
   */
  botGame(uid, game) {
    const list = this.tables[game];
    if (!list) return { error: '游戏不存在' };
    if (this.isHidden(game)) return { error: '这个游戏暂未开放' };
    if (!supportsBots(game)) return { error: '这个游戏是和平台对赌的，直接入座即可' };
    const cur = this.userTable.get(uid);
    // 已经在一张只有自己和机器人的同类桌上：直接回去
    if (cur && cur.game === game && cur.practice && cur.seats.every((s) => !s || s.bot || s.userId === uid)) {
      return { ok: true, game, id: cur.id };
    }
    const empty = list.find((t) => t.tier === 'normal' && t.playerCount() === 0); // 机器人只在普通场
    if (!empty) return { error: '暂时没有空桌，请稍后再试' };
    const res = this.sit(uid, game, empty.id, 0);
    if (!res.ok) return res;
    const filled = this.fillBots(uid);
    if (!filled.ok) return filled;
    return { ok: true, game, id: empty.id };
  }

  /**
   * 今日赢豆榜：今天（北京时间）净赢趣豆的玩家，按净赢排前 RANK_SIZE 名；输的、持平的不上榜
   */
  dailyWinners(now = Date.now()) {
    const day = dayKey(now);
    return topN(this.db.allUsers(), RANK_SIZE, (u) => (!u.bot && u.dayNet?.day === day && u.dayNet.net > 0 ? u.dayNet.net : null))
      .map((u) => ({ id: u.id, nickname: u.nickname, avatar: u.avatar, net: u.dayNet.net }));
  }

  /**
   * 总赢豆榜：累计净赢趣豆（真人对局，从上线这个榜开始累计）的前 RANK_SIZE 名；总的来说输了或持平的不上榜
   */
  totalWinners() {
    return topN(this.db.allUsers(), RANK_SIZE, (u) => (!u.bot && u.totalNet > 0 ? u.totalNet : null))
      .map((u) => ({ id: u.id, nickname: u.nickname, avatar: u.avatar, net: u.totalNet }));
  }

  /**
   * 财富榜：按趣豆排前 RANK_SIZE 名（不含机器人）
   */
  leaderboard() {
    return topN(this.db.allUsers(), RANK_SIZE, (u) => (u.bot ? null : u.coins ?? 0))
      .map((u) => ({ id: u.id, nickname: u.nickname, avatar: u.avatar, coins: u.coins }));
  }

  /**
   * 三个排行榜一起取（GET /api/leaderboard），缓存 RANK_CACHE_MS：
   * 几千人在线、每人每 30 秒刷新一次时，十万级用户也只是每 10 秒扫一遍。
   */
  rankings(now = Date.now()) {
    if (!this.rankCache || now - this.rankCache.at >= RANK_CACHE_MS) {
      this.rankCache = { at: now, data: { list: this.leaderboard(), daily: this.dailyWinners(now), total: this.totalWinners() } };
    }
    return this.rankCache.data;
  }
}
