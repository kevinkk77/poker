/**
 * @file 金额显示（趣豆）
 */
import { useStore } from './store.jsx';
import { formatAmount, CURRENCY } from '../../shared/currency.js';
import { T } from './i18n.js';

/** 货币名按界面语言翻译（英文 Beans） */
const CUR = { ...CURRENCY, name: T(CURRENCY.name) };

/**
 * 一组金额工具（不依赖 React，便于在组件外使用）。
 * @param {object|null} user 当前用户（用于取余额）
 */
export function moneyTools(user) {
  return {
    /** 货币信息 { name, icon } */
    cur: CUR,
    /** 纯数字：1,234 */
    fmt: (n) => formatAmount(n ?? 0),
    /** 带单位：“300 趣豆” */
    money: (n) => `${formatAmount(n ?? 0)} ${CUR.name}`,
    /** 带正负号：+1,200 / -50 */
    signed: (n) => `${n >= 0 ? '+' : ''}${formatAmount(n ?? 0)}`,
    /** 当前余额 */
    balance: user?.coins || 0,
  };
}

/** 当前用户的金额工具 */
export function useMoney() {
  const { user } = useStore();
  return moneyTools(user);
}
