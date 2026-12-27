/**
 * @file 牌桌特效（炸弹、王炸火箭、飞机、牌型横幅、春天 / 双扣 / 胡牌等大字、撒彩带）
 *
 * 用法：
 *   - 牌桌页放一个 <EffectLayer />（盖在牌桌上，不挡点击）；
 *   - 在 useGameSounds 里比较前后状态，和音效一起调用 fx.play(类型, 参数)。
 *
 * 全部用 DOM + CSS 动画（emoji 做图标），不需要图片素材。顶栏“✨ 特效”可以关掉（设置和音效存在一起）。
 *
 * 类型：
 *   bomb    { from, label, big }  炸弹从出牌人那里飞到桌子中间爆炸；big 为大炸（更大的爆炸、全屏闪白、震得更久）
 *   rocket  { from, label }       火箭从出牌人那里升空，在上方爆炸（斗地主王炸）
 *   plane   { label }             飞机从左往右飞过（飞机、连三张、钢板）
 *   vip     { vip, label, group } 星钻以上玩家入座：VIP 徽章 + 提示文字
 *   banner  { label, tone }       牌型横幅从左滑入再滑出（顺子、连对、拖拉机、碰、杠…）
 *   big     { label, confetti }   金色大字放大出现，可以同时撒彩带（春天、双扣、自摸、过 A…）
 *   confetti {}                   只撒彩带（赢了）
 *
 * from：出牌人相对“我”的位置 'me' | 'left' | 'right' | 'top' | 'center'
 */
import { useEffect, useState } from 'react';
import { soundSettings } from './sound.js';
import { VipBadge } from './components/VipBadge.jsx';
import { T } from './i18n.js';

const listeners = new Set();
let nextId = 1;

/** 各位置在特效层里的坐标（百分比） */
const POS = {
  me: [50, 82], left: [12, 42], right: [88, 42], top: [50, 14], center: [50, 46],
};

/** 每种特效持续多久（毫秒），到时自动移除 */
const TTL = { bomb: 1900, rocket: 2300, plane: 2300, banner: 1600, big: 2600, confetti: 3200, vip: 3600 };

export const fx = {
  /**
   * 播放一个特效（特效开关关掉时什么都不做）。
   * @param {string} type 见文件头
   * @param {object} [opts]
   */
  play(type, opts = {}) {
    if (!soundSettings.get().fx || typeof window === 'undefined') return;
    const e = { id: nextId++, type, ...opts, label: opts.label == null ? opts.label : T(opts.label) };
    listeners.forEach((fn) => fn(e));
  },
  subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};

/**
 * 座位 i 相对我的位置。4 人桌：下家在右、对家在上、上家在左；3 人桌（斗地主）：下家在右、上家在左。
 * @param {object} s 牌桌状态（需要 seats、mySeat）
 */
export function seatPos(s, i) {
  const n = s.seats.length;
  const me = s.mySeat >= 0 ? s.mySeat : 0;
  const off = (i - me + n) % n;
  if (off === 0) return 'me';
  if (n === 3) return off === 1 ? 'right' : 'left';
  if (n === 4) return ['me', 'right', 'top', 'left'][off];
  return 'center';
}

/** 震动牌桌（大炸弹时更久） */
function shake(ms) {
  const el = document.querySelector('.table-main');
  if (!el) return;
  el.classList.remove('fx-shake', 'fx-shake-big');
  void el.offsetWidth; // 重新触发动画
  el.classList.add(ms > 600 ? 'fx-shake-big' : 'fx-shake');
  setTimeout(() => el.classList.remove('fx-shake', 'fx-shake-big'), ms);
}

/** 生成 n 个往四周飞散的粒子 */
function Sparks({ n, dist, delay = 0 }) {
  return Array.from({ length: n }, (_, k) => {
    const a = (360 / n) * k + Math.random() * 20;
    const d = dist * (0.6 + Math.random() * 0.6);
    const kind = ['✦', '✷', '●', '✸'][k % 4];
    return (
      <i key={k} className="fx-spark" style={{ '--a': `${a}deg`, '--d': `${d}px`, animationDelay: `${delay}ms`, color: ['#ffd54a', '#ff7a1a', '#ff3b3b', '#fff3b0'][k % 4] }}>
        {kind}
      </i>
    );
  });
}

/** 爆炸：闪光、冲击波、火花、大字 */
function Explosion({ x, y, big, label, delay }) {
  const st = { left: `${x}%`, top: `${y}%` };
  return (
    <>
      <div className={`fx-boom ${big ? 'big' : ''}`} style={{ ...st, animationDelay: `${delay}ms` }} />
      <div className={`fx-ring ${big ? 'big' : ''}`} style={{ ...st, animationDelay: `${delay}ms` }} />
      {big && <div className="fx-ring big late" style={{ ...st, animationDelay: `${delay + 150}ms` }} />}
      <div className="fx-sparks" style={st}><Sparks n={big ? 22 : 14} dist={big ? 260 : 160} delay={delay} /></div>
      <div className="fx-boom-emoji" style={{ ...st, animationDelay: `${delay}ms` }}>💥</div>
      {label && <div className={`fx-label ${big ? 'big' : ''}`} style={{ ...st, animationDelay: `${delay + 60}ms` }}>{label}</div>}
    </>
  );
}

/** 彩带：从上方飘落 */
function Confetti({ n = 40 }) {
  const colors = ['#ff4d6d', '#ffd54a', '#4dd4ff', '#7cff6b', '#c77dff', '#ff9f43'];
  return Array.from({ length: n }, (_, k) => (
    <i key={k} className="fx-confetti" style={{
      left: `${Math.random() * 100}%`,
      background: colors[k % colors.length],
      animationDelay: `${Math.random() * 600}ms`,
      animationDuration: `${1800 + Math.random() * 1200}ms`,
      '--r': `${Math.random() * 720 - 360}deg`,
      '--x': `${Math.random() * 120 - 60}px`,
    }} />
  ));
}

/** 单个特效 */
function Effect({ e }) {
  const [sx, sy] = POS[e.from] || POS.center;
  const [cx, cy] = POS.center;
  switch (e.type) {
    case 'bomb':
      return (
        <>
          <div className="fx-fly" style={{ '--sx': `${sx}%`, '--sy': `${sy}%`, '--ex': `${cx}%`, '--ey': `${cy}%` }}>
            <span className="fx-fly-arc">💣</span>
          </div>
          {e.big && <div className="fx-flash" style={{ animationDelay: '520ms' }} />}
          <Explosion x={cx} y={cy} big={e.big} label={e.label} delay={520} />
        </>
      );
    case 'rocket':
      return (
        <>
          <div className="fx-rocket" style={{ '--sx': `${sx}%`, '--sy': `${Math.max(sy, 60)}%` }}>🚀</div>
          <div className="fx-flash" style={{ animationDelay: '900ms' }} />
          <Explosion x={50} y={28} big label={e.label} delay={900} />
        </>
      );
    case 'plane':
      return (
        <>
          <div className="fx-plane"><span>✈️</span><i className="fx-trail" /></div>
          {e.label && <div className="fx-label plane">{e.label}</div>}
        </>
      );
    case 'banner':
      return <div className={`fx-banner ${e.tone || ''}`}><span>{e.label}</span></div>;
    case 'big':
      return (
        <>
          <div className="fx-big">{e.label}</div>
          {e.confetti && <Confetti />}
        </>
      );
    case 'confetti':
      return <Confetti n={50} />;
    case 'vip': // 星钻以上入座：徽章 + 一行字从上方落下，停一会儿再淡出
      return <div className={`fx-vip vip-${e.group || ''}`}><VipBadge level={e.vip} size={54} /><span>{e.label}</span></div>;
    default:
      return null;
  }
}

/** 特效层：盖在牌桌上（不挡点击），收到 fx.play 就显示对应特效，到时自动移除 */
export function EffectLayer() {
  const [list, setList] = useState([]);
  useEffect(() => fx.subscribe((e) => {
    setList((l) => [...l.slice(-5), e]); // 同时最多 6 个，防止连续炸弹堆积
    if (e.type === 'bomb') setTimeout(() => shake(e.big ? 900 : 450), 520);
    if (e.type === 'rocket') setTimeout(() => shake(900), 900);
    setTimeout(() => setList((l) => l.filter((x) => x.id !== e.id)), TTL[e.type] || 2000);
  }), []);
  if (!list.length) return null;
  return (
    <div className="fx-layer" aria-hidden="true">
      {list.map((e) => <div key={e.id} className="fx-item"><Effect e={e} /></div>)}
    </div>
  );
}
