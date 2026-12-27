/**
 * @file 麻将牌面组件（纯 SVG/CSS 绘制，不需要图片）
 *
 * 万：上面中文数字、下面红色“萬”；筒：圆点图案；条：竹节图案；
 * 字牌：东南西北（黑）、中（红）、发（绿）、白（蓝色方框）。
 */
import { tileName } from '../../../shared/mahjong-rules.js';
import { T } from '../i18n.js';

const NUM_CN = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
const HONOR = ['', '東', '南', '西', '北', '中', '發', ''];

/** 1~9 个图案在牌面（30×42 坐标系）上的位置 */
const PIP_POS = {
  1: [[15, 21]],
  2: [[15, 11], [15, 31]],
  3: [[8, 9], [15, 21], [22, 33]],
  4: [[9, 11], [21, 11], [9, 31], [21, 31]],
  5: [[9, 10], [21, 10], [15, 21], [9, 32], [21, 32]],
  6: [[9, 8], [21, 8], [9, 21], [21, 21], [9, 34], [21, 34]],
  7: [[7, 7], [15, 10], [23, 13], [9, 25], [21, 25], [9, 36], [21, 36]],
  8: [[9, 6], [21, 6], [9, 16], [21, 16], [9, 26], [21, 26], [9, 36], [21, 36]],
  9: [[7, 8], [15, 8], [23, 8], [7, 21], [15, 21], [23, 21], [7, 34], [15, 34], [23, 34]],
};

/** 筒子：圆点（1 筒一个大圆，5 筒中间为红色） */
function Dots({ n }) {
  const r = n === 1 ? 9 : n <= 4 ? 5 : n <= 6 ? 4.6 : 3.7;
  return PIP_POS[n].map(([x, y], k) => {
    const red = n === 1 || (n === 5 && k === 2) || (n === 9 && k >= 3 && k <= 5) || (n === 7 && k < 3);
    const color = red ? '#d62828' : k % 2 ? '#1d6fb8' : '#1f8a4c';
    return (
      <g key={k}>
        <circle cx={x} cy={y} r={r} fill="none" stroke={color} strokeWidth={n === 1 ? 2.2 : 1.6} />
        <circle cx={x} cy={y} r={r * 0.42} fill={color} />
      </g>
    );
  });
}

/** 条子：竹节（1 条用一根粗竹子，带红色竹节） */
function Sticks({ n }) {
  if (n === 1) {
    return (
      <g>
        <rect x="11" y="4" width="8" height="34" rx="4" fill="#1f8a4c" />
        <rect x="11" y="19" width="8" height="3" fill="#d62828" />
        <rect x="11" y="10" width="8" height="1.6" fill="#0f5c31" />
        <rect x="11" y="30" width="8" height="1.6" fill="#0f5c31" />
      </g>
    );
  }
  const h = n <= 4 ? 14 : n <= 6 ? 10 : 8;
  return PIP_POS[n].map(([x, y], k) => {
    const red = (n === 5 && k === 2) || (n === 9 && k >= 3 && k <= 5) || (n === 7 && k === 1);
    const color = red ? '#d62828' : '#1f8a4c';
    return (
      <g key={k}>
        <rect x={x - 1.9} y={y - h / 2} width="3.8" height={h} rx="1.9" fill={color} />
        <rect x={x - 1.9} y={y - 0.6} width="3.8" height="1.2" fill="#0b3d20" opacity="0.6" />
      </g>
    );
  });
}

/**
 * 一张麻将牌。
 * @param {object} props
 * @param {object} [props.tile]      牌对象 { id, suit, rank }；为空或 back 时显示牌背
 * @param {boolean} [props.back]     显示牌背（别人的手牌、暗杠）
 * @param {'normal'|'small'|'mini'} [props.size='normal'] 尺寸：手牌 / 牌河与副露 / 结算
 * @param {boolean} [props.selected] 选中（抬起）
 * @param {boolean} [props.highlight] 高亮（最新打出的牌、刚摸的牌）
 * @param {boolean} [props.dim]      变暗（已被吃碰杠拿走的牌）
 * @param {boolean} [props.wild]     财神（杭州麻将的白板）：金边 + 角标“财”
 * @param {Function} [props.onClick]
 */
export function Tile({ tile, back, size = 'normal', selected, highlight, dim, wild, onClick, title }) {
  const cls = `mj-tile mj-${size} ${selected ? 'selected' : ''} ${highlight ? 'highlight' : ''} ${dim ? 'dim' : ''} ${wild ? 'mj-wild' : ''} ${onClick ? 'clickable' : ''}`;
  if (back || !tile) return <div className={`${cls} mj-back`} />;
  const { suit, rank } = tile;
  let face;
  if (suit === 'm') {
    face = (
      <>
        <text x="15" y="18" textAnchor="middle" fontSize="15" fontWeight="700" fill="#1b1b1b">{NUM_CN[rank]}</text>
        <text x="15" y="37" textAnchor="middle" fontSize="15" fontWeight="700" fill="#c81e1e">{'萬'}</text>
      </>
    );
  } else if (suit === 'p') {
    face = <Dots n={rank} />;
  } else if (suit === 's') {
    face = <Sticks n={rank} />;
  } else if (rank === 7) {
    face = <rect x="7" y="8" width="16" height="26" rx="2" fill="none" stroke="#1d6fb8" strokeWidth="2.2" />; // 白板
  } else {
    const color = rank === 5 ? '#c81e1e' : rank === 6 ? '#1f8a4c' : '#1b1b1b';
    face = <text x="15" y="29" textAnchor="middle" fontSize="21" fontWeight="800" fill={color}>{HONOR[rank]}</text>;
  }
  return (
    <div className={cls} onClick={onClick} title={title || T(tileName(tile))}>
      <svg viewBox="0 0 30 42" className="mj-face" aria-label={T(tileName(tile))}>{face}</svg>
      {wild && <span className="mj-wild-tag">{T('财')}</span>}
    </div>
  );
}
