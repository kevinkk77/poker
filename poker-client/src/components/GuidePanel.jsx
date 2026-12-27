/**
 * @file 个人中心「📘 说明」页：游戏大厅各系统和所有游戏的玩法说明
 *
 * 左侧是导航栏（吸顶，滚动时高亮当前段落，点了滚过去；手机上变成顶部横向一行），右侧依次是：账号、趣豆与充值、提现、VIP（含等级表）、
 * 推荐返佣、每日福利、社交与客服、对局规则（场次表）、游戏玩法（按大厅分类，每个游戏可展开）。
 * 链接 /me/guide?game=<key> 会展开那个游戏并滚过去。
 * 文字在 guide.js；服务费率、免服务费门槛、提现手续费这些后台可改的数从大厅数据（lobby:state）取，不写死。
 */
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useStore } from '../store.jsx';
import { T, bigNum } from '../i18n.js';
import { ACCOUNT, COINS, COINS_REDEEM, COINS_LOG, WITHDRAW, VIP, REFERRAL, DAILY, SOCIAL, TIER_NOTES, RAKE_NOTE, RAKE_FREE } from '../guide.js';
import { GAME_RULES, commonFor } from '../gameRules.js';
import { GAME_NAMES, GAME_ICON } from '../gameNames.js';
import { VIP_LEVELS, VIP_GROUPS, VIP_MAX, vipTitle, withdrawFeeTable, withdrawFeeOf } from '../../../shared/vip.js';
import { TIERS } from '../../../shared/tiers.js';
import { rakePct } from '../../../shared/rake.js';
import { CHECKIN_REWARDS, DAILY_TASKS } from '../../../shared/daily.js';
import { VipBadge } from './VipBadge.jsx';

/** 返佣比例：提现费率 fee% 按 6:2:2 分给直属、二级（和 poker-server/src/referral.js refRates 一致） */
const refRates = (fee) => [Math.round(fee * 60) / 100, Math.round(fee * 20) / 100];
const groupName = (g) => T(g === 'normal' ? '普通玩家' : VIP_GROUPS[g].name);

function Sec({ id, title, items, vars, children }) {
  return (
    <section className="me-card guide-sec" id={`guide-${id}`}>
      <h3>{T(title)}</h3>
      {items && <ul className="guide-list">{items.map((t) => <li key={t}>{T(t, vars)}</li>)}</ul>}
      {children}
    </section>
  );
}

export default function GuidePanel() {
  const { user, lobby } = useStore();
  const fees = withdrawFeeTable(lobby?.withdrawFees);
  const mine = withdrawFeeOf(user?.vip || 0, lobby?.withdrawFees);
  const [r1, r2] = refRates(fees.normal);
  const low = withdrawFeeOf(VIP_MAX, lobby?.withdrawFees);
  const [x, y] = refRates(low);
  // 提现手续费按段位合并相同的：普通玩家~钻石 5%、星钻 4% …
  const groups = Object.keys(VIP_GROUPS);
  const feeRuns = [];
  for (const g of groups) {
    const last = feeRuns[feeRuns.length - 1];
    if (last && last.fee === fees[g]) last.to = g;
    else feeRuns.push({ from: g, to: g, fee: fees[g] });
  }
  const feeText = feeRuns.map((r) => `${groupName(r.from)}${r.to !== r.from ? `~${groupName(r.to)}` : ''} ${r.fee}%`).join(T('、'));
  const games = lobby?.games || [];
  const toc = [
    ['account', '👤 账号'], ['coins', '💎 趣豆与充值'], ['withdraw', '💸 提现'], ['vip', '👑 VIP'], ['referral', '🤝 推荐返佣'],
    ['daily', '🎁 每日福利'], ['social', '💬 社交与客服'], ['rules', '⚖️ 对局规则'], ['games', '🎮 游戏玩法'],
  ].filter(Boolean);
  const cats = (lobby?.categories || []).filter((c) => games.some((g) => g.category === c.key && GAME_RULES[g.key]));
  const go = (id) => document.getElementById(`guide-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });

  // ?game=<key>：展开这个游戏并滚到它
  const [params] = useSearchParams();
  const want = params.get('game');
  const [openGame, setOpenGame] = useState(want);
  const ready = games.length > 0;
  useEffect(() => {
    if (!want || !ready) return;
    setOpenGame(want);
    requestAnimationFrame(() => document.getElementById(`guide-game-${want}`)?.scrollIntoView({ block: 'start' }));
  }, [want, ready]);

  // 滚动时高亮导航里当前看到的段落（取进入视口上部的最后一个）
  const [active, setActive] = useState('account');
  const ids = toc.map(([id]) => id).join(',');
  useEffect(() => {
    const els = ids.split(',').map((id) => document.getElementById(`guide-${id}`)).filter(Boolean);
    const io = new IntersectionObserver(() => {
      const top = els.filter((el) => el.getBoundingClientRect().top < window.innerHeight * 0.35);
      setActive((top[top.length - 1] || els[0])?.id.slice(6));
    }, { threshold: [0, 0.25, 0.5, 1], rootMargin: '0px 0px -50% 0px' });
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [ids]);

  return (
    <div className="guide">
      <nav className="guide-nav" aria-label={T('说明目录')}>
        <b className="guide-nav-title">{T('📘 游戏大厅说明')}</b>
        {toc.map(([id, label]) => (
          <div key={id} className="guide-nav-group">
            <button type="button" className={active === id ? 'on' : ''} onClick={() => go(id)}>{T(label)}</button>
            {id === 'games' && cats.map((c) => (
              <button key={c.key} type="button" className="sub" onClick={() => go(`cat-${c.key}`)}>{c.icon} {T(c.name)}</button>
            ))}
          </div>
        ))}
      </nav>
      <div className="me-stack guide-main">
      <p className="muted guide-head">{T('平台规则可能调整，费率、门槛等以页面上显示的为准')}</p>

      <Sec id="account" title="👤 账号：注册、登录、找回密码" items={ACCOUNT} />

      <Sec id="coins" title="💎 趣豆与充值" items={[...COINS, COINS_REDEEM, COINS_LOG]} />

      <Sec id="withdraw" title="💸 提现" items={WITHDRAW} vars={{ fees: feeText, mine, net: Math.round((100 - mine) * 1000) / 1000 }} />

      <Sec id="vip" title="👑 VIP 等级" items={VIP}>
        <div className="vip-table-wrap">
          <table className="vip-table guide-vip">
            <thead><tr><th>{T('等级')}</th><th>{T('段位')}</th><th>{T('累计流水')}</th><th>{T('累计充值')}</th><th>{T('升级礼包')}</th><th>{T('提现手续费')}</th></tr></thead>
            <tbody>
              {VIP_LEVELS.map((l) => (
                <tr key={l.level} className={l.level === (user?.vip || 0) ? 'cur' : ''}>
                  <td><VipBadge level={l.level} size={20} />VIP{l.level}</td>
                  <td>{vipTitle(l.level, T)}</td>
                  <td>{l.flow ? T('{n} 趣豆', { n: bigNum(l.flow) }) : '—'}</td>
                  <td>{l.paid ? `${bigNum(l.paid)} USDT` : '—'}</td>
                  <td>{l.gift ? T('{n} 趣豆', { n: bigNum(l.gift) }) : '—'}</td>
                  <td>{fees[l.group || 'normal']}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Sec>

      <Sec id="referral" title="🤝 推荐返佣" items={REFERRAL} vars={{ r1, r2, fee: low, x, y }} />

      <Sec id="daily" title="🎁 每日福利" items={DAILY} vars={{
        list: CHECKIN_REWARDS.join(' / '),
        tasks: DAILY_TASKS.map((t) => T('{name} 得 {n} 趣豆', { name: T(t.name), n: t.reward })).join(T('、')),
      }} />

      <Sec id="social" title="💬 社交、消息与客服" items={SOCIAL} />

      <Sec id="rules" title="⚖️ 对局规则">
        <div className="vip-table-wrap">
          <table className="vip-table guide-tiers">
            <thead><tr><th>{T('场次')}</th><th>{T('入场要求')}</th><th>{T('输赢倍数')}</th><th>{T('赢家服务费')}</th></tr></thead>
            <tbody>
              {TIERS.filter((t) => t.open).map((t) => {
                const pct = rakePct(lobby?.rake?.[t.key] ?? 0, user?.vip || 0);
                return (
                  <tr key={t.key}>
                    <td>{T(t.name)}</td>
                    <td>{t.min ? (t.minVip ? T('星钻（VIP{n}）及以上，', { n: t.minVip }) : '') + T('{min}趣豆起', { min: bigNum(t.min) }) : T('有趣豆即可')}</td>
                    <td>×{t.mult}</td>
                    <td>{pct > 0 ? `${pct}%` : T('免服务费')}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <ul className="guide-list">
          <li>{T(RAKE_NOTE)}</li>
          {lobby?.rakeFreeBelow > 0 && <li>{T(RAKE_FREE, { free: T('{n} 趣豆', { n: bigNum(lobby.rakeFreeBelow) }) })}</li>}
          {TIER_NOTES.map((t) => <li key={t}>{T(t)}</li>)}
          {commonFor('holdem').items.filter((t) => !/^(服务费|场次|快速开始)/.test(t)) /* 这几条上面的场次表和说明已经讲了 */.map((t) => <li key={t}>{T(t)}</li>)}
        </ul>
      </Sec>

      <Sec id="games" title="🎮 游戏玩法">
        <p className="muted guide-note">{T('点游戏名展开说明；在大厅和牌桌上点“📖 玩法”也能看到。')}</p>
        {(lobby?.categories || []).map((c) => {
          const list = games.filter((g) => g.category === c.key && GAME_RULES[g.key]);
          if (!list.length) return null;
          const common = commonFor(list[0].key);
          return (
            <div key={c.key} className="guide-cat" id={`guide-cat-${c.key}`}>
              <h4>{c.icon} {T(c.name)}</h4>
              {list.map((g) => {
                const r = GAME_RULES[g.key];
                return (
                  <details key={g.key} className="guide-game" id={`guide-game-${g.key}`} open={openGame === g.key}
                    onToggle={(e) => { if (e.currentTarget.open) setOpenGame(g.key); else if (openGame === g.key) setOpenGame(null); }}>
                    <summary>{GAME_ICON[g.key]} {GAME_NAMES[g.key]} <small>{T(r.intro)}</small></summary>
                    {r.sections.map((s) => (
                      <section key={s.title} className="rules-sec">
                        <h4>{T(s.title)}</h4>
                        <ul>{s.items.map((t) => <li key={t}>{T(t)}</li>)}</ul>
                      </section>
                    ))}
                  </details>
                );
              })}
              {common !== commonFor('holdem') && (
                <details className="guide-game">
                  <summary>📋 {T('{cat}的平台规则', { cat: T(c.name) })}</summary>
                  <section className="rules-sec"><ul>{common.items.map((t) => <li key={t}>{T(t)}</li>)}</ul></section>
                </details>
              )}
            </div>
          );
        })}
      </Sec>
      </div>
    </div>
  );
}
