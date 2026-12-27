/**
 * @file 赌场筹码组件（21 点使用）
 */
import { sfx } from '../sound.js';
import { useMoney } from '../money.jsx';

/** 可选的筹码面值 */
export const CHIP_VALUES = [10, 50, 100, 500, 1000, 5000];

/** 面值的简写：1000 → 1K，1000000 → 1M */
export const chipLabel = (v) => (v >= 1e6 ? `${v / 1e6}M` : v >= 1000 ? `${v / 1000}K` : String(v));

/** 一枚筹码；color 是决定颜色的基础面值（中高级场面值放大后颜色不变） */
export function Chip({ value, color = value, size = 44, selected, onClick, disabled }) {
  return (
    <button
      type="button"
      disabled={disabled}
      className={`casino-chip v${color} ${selected ? 'selected' : ''}`}
      style={{ width: size, height: size, fontSize: size * 0.3 }}
      onClick={onClick}
    >
      {chipLabel(value)}
    </button>
  );
}

/**
 * 筹码选择条：点选当前要下的面值。
 * @param {object} props
 * @param {number} props.value 当前选中的面值
 * @param {(v:number) => void} props.onChange
 * @param {number} props.balance 当前余额（超过余额的筹码变灰）
 * @param {number} [props.mult=1] 场次倍数：中级场面值 ×10、高级场 ×100
 */
export function ChipSelector({ value, onChange, balance, mult = 1 }) {
  return (
    <div className="chip-selector">
      {CHIP_VALUES.map((b) => b * mult).map((v, k) => (
        <Chip
          key={v}
          value={v}
          color={CHIP_VALUES[k]}
          selected={v === value}
          onClick={() => { sfx.play('click'); onChange(v); }}
          size={v === value ? 50 : 44}
          disabled={v > balance}
        />
      ))}
    </div>
  );
}

/** 桌面上显示的一摞下注金额 */
export function BetStack({ amount, mine }) {
  const { fmt } = useMoney();
  if (!amount) return null;
  return <span className={`bet-stack ${mine ? 'mine' : ''}`}><i />{fmt(amount)}</span>;
}
