/**
 * @file 个人中心「VIP 等级」页：当前等级、升到下一级的两项进度（累计流水、累计充值）、各段位权益表、全部等级的门槛表
 *
 * 门槛和规则在 shared/vip.js；数据来自用户信息里的 vip / vipFlow / vipPaid（服务端实时推送）。
 */
import { useStore } from '../store.jsx';
import { VIP_LEVELS, VIP_GROUPS, VIP_MAX, VIP_PERKS, vipTitle, vipProgress, withdrawFeeTable } from '../../../shared/vip.js';
import { formatAmount } from '../../../shared/currency.js';
import { VipBadge } from './VipBadge.jsx';
import { T, bigNum } from '../i18n.js';

/** 段位和等级范围（权益表的行） */
const SEGMENTS = [['normal', 0, 0], ['bronze', 1, 3], ['silver', 4, 6], ['gold', 7, 9], ['platinum', 10, 11], ['diamond', 12, 13], ['stardiamond', 14, 15], ['starglory', 16, 16], ['king', 17, 17], ['legend', 18, 18]];

/** 大数字写成 万 / 亿 */
const big = (n) => bigNum(n);

function Bar({ label, have, need, unit }) {
  const pct = Math.min(100, need ? (have / need) * 100 : 100);
  return (
    <div className="vip-bar-row">
      <span>{label}</span>
      <div className="vip-bar"><i style={{ width: `${pct}%` }} /></div>
      <b>{big(have)} / {big(need)} {T(unit)}{have >= need && ' ✓'}</b>
    </div>
  );
}

export default function VipPanel() {
  const { user, lobby } = useStore();
  const fees = withdrawFeeTable(lobby?.withdrawFees); // 提现手续费后台可改，以大厅数据为准
  const lv = user.vip || 0;
  const g = VIP_GROUPS[VIP_LEVELS[lv].group];
  const p = vipProgress(lv, user.vipFlow, user.vipPaid);
  const heroBg = lv === VIP_MAX ? 'linear-gradient(120deg, #1f1a14, #4a3a12)' : `linear-gradient(120deg, ${g.dark}, ${g.color})`;
  return (
    <div className="vip-page">
      <section className="vip-hero" style={{ background: heroBg }}>
        <VipBadge level={lv} size={84} />
        <div>
          <h3>VIP{lv} · {vipTitle(lv, T)}</h3>
          <p>{p ? T('再满足下面两项就能升到 VIP{n}（{title}）', { n: p.next, title: vipTitle(p.next, T) }) : T('你已经是最高等级的传奇玩家')}</p>
          <p>{T('累计流水 {flow} 趣豆 · 累计充值 {paid} USDT', { flow: big(user.vipFlow || 0), paid: big((user.vipPaid || 0) / 1000) })}</p>
        </div>
      </section>

      {p && (
        <section className="me-card vip-progress">
          <h3>{T('升级进度')} <small>{T('两项都达到才升级，等级只升不降')}</small></h3>
          <Bar label={T('累计流水')} have={p.flow.have} need={p.flow.need} unit="趣豆" />
          <Bar label={T('累计充值')} have={p.paid.have} need={p.paid.need} unit="USDT" />
        </section>
      )}

      <section className="me-card">
        <h3>{T('等级权益')} <small>{T('升级礼包每级只送一次，跨级时每一级都给；送的趣豆不能换回 USDT')}</small></h3>
        <div className="vip-table-wrap">
          <table className="vip-table vip-perks">
            <thead><tr><th>{T('段位')}</th><th>{T('等级')}</th><th>{T('打卡加成')}</th><th>{T('小喇叭')}</th><th>{T('改昵称 / 头像')}</th><th>{T('对局服务费')}</th><th>{T('头像框')}</th><th>{T('提现单笔上限')}</th><th>{T('提现手续费')}</th></tr></thead>
            <tbody>
              {SEGMENTS.map(([group, from, to]) => {
                const p = VIP_PERKS[group];
                const cur = lv >= from && lv <= to;
                return (
                  <tr key={group} className={cur ? 'cur' : ''}>
                    <td><VipBadge level={to} size={22} />{T(group === 'normal' ? '普通玩家' : VIP_GROUPS[group].name)}</td>
                    <td>{from === to ? `VIP${from}` : `VIP${from}~${to}`}</td>
                    <td className={p.checkin ? 'on' : 'off'}>{p.checkin ? `+${p.checkin}%` : '—'}</td>
                    <td>{T('{n} 次/天', { n: p.horns })} · {p.hornCost ? T('{n} 趣豆', { n: p.hornCost }) : T('免费')}</td>
                    <td>{p.profileDays === 1 ? T('每天一次') : T('{n} 天一次', { n: p.profileDays })}</td>
                    <td className={p.rakeOff ? 'on' : 'off'}>{p.rakeOff ? T('{n} 折', { n: (100 - p.rakeOff) / 10, off: p.rakeOff }) : '—'}</td>
                    <td className={p.frame ? 'on' : 'off'}>{p.frame ? '✓' : '—'}</td>
                    <td>{big(p.withdrawMax)} U</td>
                    <td className={fees[group] < fees.normal ? 'on' : ''}>{fees[group]}%</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section className="me-card">
        <h3>{T('等级说明')} <small>{T('星钻（VIP14）以上进入大厅全服播报，入座时同桌提示')}</small></h3>
        <p className="muted" style={{ margin: '0 0 10px', fontSize: 13 }}>
          {T('累计流水：真人对局每局输赢的趣豆数累加（赢输都算），21点、幸运7按下注额累加；人机对战不算；按扣服务费之前的输赢算。')}
          {T('累计充值：USDT 充值到账的金额累加。')}
        </p>
        <div className="vip-table-wrap">
          <table className="vip-table">
            <thead><tr><th>{T('等级')}</th><th>{T('段位')}</th><th>{T('累计流水（趣豆）')}</th><th>{T('累计充值（USDT）')}</th><th>{T('升级礼包（趣豆）')}</th></tr></thead>
            <tbody>
              {VIP_LEVELS.slice(1).map((v) => (
                <tr key={v.level} className={v.level === lv ? 'cur' : v.level < lv ? 'done' : ''}>
                  <td><VipBadge level={v.level} size={24} />VIP{v.level}</td>
                  <td>{vipTitle(v.level, T)}</td>
                  <td>{big(v.flow)}</td>
                  <td>{big(v.paid)}</td>
                  <td>{big(v.gift)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
