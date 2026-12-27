/**
 * @file 玩法说明弹窗（大厅“📖 玩法说明”、牌桌工具栏“📖 玩法”共用）
 *
 * 内容来自 gameRules.js；点遮罩、✕ 或按 Esc 关闭。
 * 说明里的金额都是普通场的；从中级 / 高级 / VIP 场打开时（tier），顶部提示金额要乘几倍。
 */
import { useEffect } from 'react';
import { GAME_RULES, commonFor } from '../gameRules.js';
import { GAME_NAMES, GAME_ICON } from '../gameNames.js';
import { tierOf } from '../../../shared/tiers.js';
import { T } from '../i18n.js';

export default function RulesModal({ game, tier, onClose }) {
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const rules = GAME_RULES[game];
  if (!rules) return null;
  const sections = [...rules.sections, commonFor(game)];
  const tr = tierOf(tier);
  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal rules-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={T('{game}玩法说明', { game: GAME_NAMES[game] })}>
        <div className="modal-head">
          <b>{GAME_ICON[game]} {GAME_NAMES[game]} · {T('玩法说明')}</b>
          <button type="button" className="modal-x" onClick={onClose} aria-label={T('关闭')}>✕</button>
        </div>
        <p className="rules-intro">{T(rules.intro)}</p>
        {tr.mult > 1 && <p className="rules-tier">{T('当前是{tier}：下面说明里的趣豆数额（底分、下注、限红、罚款等）都按普通场写，{tier}要 ×{mult}。', { tier: T(tr.name), mult: tr.mult })}</p>}
        {sections.map((s) => (
          <section key={s.title} className="rules-sec">
            <h4>{T(s.title)}</h4>
            <ul>{s.items.map((t) => <li key={t}>{T(t)}</li>)}</ul>
          </section>
        ))}
      </div>
    </div>
  );
}
