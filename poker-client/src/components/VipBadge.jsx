/**
 * @file VIP 等级标识（等级和段位见 shared/vip.js）
 *
 * VipBadge：盾牌形徽章，中间是等级数字；同段位里用星星个数区分 Ⅰ/Ⅱ/Ⅲ。越往上装饰越多：
 *   青铜~黄金 只有盾牌；铂金、钻石 加小翅膀；星钻、星耀 加星环；王者 加皇冠；传奇 皇冠 + 大翅膀 + 金色流光。
 * VipChip：小胶囊“[徽章] VIP12”，放在昵称旁边。VIP0 不显示（返回 null）。
 * VipFrame：头像框（黄金起，段位色双圈），包在 <Avatar> 外面。
 */
import { VIP_GROUPS, vipInfo, vipTitle, vipPerks } from '../../../shared/vip.js';
import { T } from '../i18n.js';

/** 段位内有几级（星星个数） */
const SUBS = { bronze: 3, silver: 3, gold: 3, platinum: 2, diamond: 2, stardiamond: 2 };
const STAR = 'M0-10 L3-3 L10-3 L4 2 L6 9 L0 5 L-6 9 L-4 2 L-10-3 L-3-3Z';
const GOLD = '#e0a91f';

/**
 * @param {object} props
 * @param {number} props.level VIP 等级
 * @param {number} [props.size=40] 宽度（像素）
 */
export function VipBadge({ level, size = 40, title }) {
  const v = vipInfo(level);
  const g = VIP_GROUPS[v.group];
  const legend = v.group === 'legend';
  const fg = legend ? GOLD : '#fff';
  const rank = ['platinum', 'diamond', 'stardiamond', 'starglory', 'king', 'legend'].indexOf(v.group); // 铂金起的装饰档次
  const subs = SUBS[v.group] || 0;
  return (
    <svg className={`vip-badge vip-${v.group}`} viewBox="-6 -4 92 84" width={size} height={(size * 84) / 92} role="img" aria-label={title ?? `VIP${v.level} ${vipTitle(v.level, T)}`}>
      {(rank === 0 || rank === 1) && (
        <>
          <path d="M14 40 L2 30 L6 44 L0 46 L14 52Z" fill={g.color} opacity=".75" />
          <path d="M66 40 L78 30 L74 44 L80 46 L66 52Z" fill={g.color} opacity=".75" />
        </>
      )}
      {rank >= 2 && <circle className="vip-ring" cx="40" cy="44" r="36" fill="none" stroke={legend ? GOLD : g.color} strokeWidth="2" strokeDasharray="3 5" />}
      {rank >= 4 && <path d="M26 12 L30 2 L35 9 L40 0 L45 9 L50 2 L54 12Z" fill={legend ? GOLD : g.color} stroke={g.dark} strokeWidth="1" />}
      {legend && (
        <>
          <path d="M14 36 L-2 22 L2 38 L-4 42 L6 46 L-2 52 L14 54Z" fill={GOLD} />
          <path d="M66 36 L82 22 L78 38 L84 42 L74 46 L82 52 L66 54Z" fill={GOLD} />
        </>
      )}
      <path d="M40 12 L64 20 L64 46 Q64 64 40 76 Q16 64 16 46 L16 20Z" fill={g.color} stroke={legend ? GOLD : g.dark} strokeWidth="2.5" />
      <path d="M40 18 L58 24 L58 45 Q58 59 40 69 Q22 59 22 45 L22 24Z" fill="none" stroke={fg} strokeOpacity=".45" strokeWidth="1" />
      {legend && <path className="vip-shine" d="M40 12 L64 20 L64 46 Q64 64 40 76 Q16 64 16 46 L16 20Z" fill="url(#vip-shine)" />}
      <text x="40" y={subs ? 50 : 54} textAnchor="middle" fontSize={v.level >= 10 ? 17 : 19} fontWeight="800" fill={fg}>{v.level}</text>
      {Array.from({ length: subs }, (_, k) => (
        <path key={k} transform={`translate(${40 + (k - (subs - 1) / 2) * 11} 66) scale(.42)`} d={STAR}
          fill={k < v.sub ? '#fff' : 'rgba(255,255,255,.35)'} />
      ))}
      {legend && (
        <defs>
          <linearGradient id="vip-shine" x1="0" x2="1" y1="0" y2="1">
            <stop offset="0.35" stopColor="#fff" stopOpacity="0" />
            <stop offset="0.5" stopColor="#fff" stopOpacity=".35" />
            <stop offset="0.65" stopColor="#fff" stopOpacity="0" />
          </linearGradient>
        </defs>
      )}
    </svg>
  );
}

/** 昵称旁边的小胶囊；VIP0 不显示 */
export function VipChip({ level, showName = false }) {
  if (!level) return null;
  const v = vipInfo(level);
  const g = VIP_GROUPS[v.group];
  return (
    <span className={`vip-chip vip-${v.group}`} title={`VIP${v.level} ${vipTitle(v.level, T)}`}
      style={{ background: g.light, color: v.group === 'legend' ? '#6e4a05' : g.dark, borderColor: g.color }}>
      <VipBadge level={level} size={18} title="" />VIP{v.level}{showName && <em>{vipTitle(v.level, T)}</em>}
    </span>
  );
}

/** 头像框：黄金起有（VIP_PERKS.frame），没有时原样返回 children */
export function VipFrame({ level, children }) {
  if (!level || !vipPerks(level).frame) return children;
  const v = vipInfo(level);
  const g = VIP_GROUPS[v.group];
  return <span className={`vip-frame vip-${v.group}`} style={{ '--vf': v.group === 'legend' ? '#e0a91f' : g.color }}>{children}</span>;
}
