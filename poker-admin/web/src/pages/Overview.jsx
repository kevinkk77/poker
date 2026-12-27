/**
 * @file 概况：平台数据卡片 + 最近 N 天趋势（纯 CSS 柱状图）
 */
import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { Stat, Notice, Tabs, formatAmount } from '../ui.jsx';

const METRICS = [
  ['users', '新注册'],
  ['players', '活跃玩家'],
  ['rounds', '对局数'],
  ['recharge', '充值 USDT'],
  ['withdraw', '提现 USDT'],
];

export default function Overview() {
  const [s, setS] = useState(null);
  const [days, setDays] = useState([]);
  const [range, setRange] = useState('14');
  const [metric, setMetric] = useState('users');
  const [err, setErr] = useState('');

  const load = useCallback(() => {
    setErr('');
    api('/stats').then(setS, (e) => setErr(e.message));
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    api(`/stats/trend?days=${range}`).then((r) => setDays(r.days), (e) => setErr(e.message));
  }, [range]);

  return (
    <>
      <Notice error={err} warn={s?.liveError && `游戏服务不可用，在线人数未知：${s.liveError}`} />
      {s && (
        <>
          <div className="section-title">玩家 <button className="btn-ghost dark sm" onClick={load}>刷新</button></div>
          <div className="admin-stats">
            <Stat label="注册玩家" value={formatAmount(s.users)} sub={`今日 +${s.todayUsers}`} />
            <Stat label="当前在线" value={s.online ?? '?'} sub={s.playing != null ? `${s.playing} 人在牌桌上` : null} />
            <Stat label="今日活跃" value={s.today.players} sub={`${s.today.rounds} 局`} />
            <Stat label="今日对局服务费" value={formatAmount(s.today.rake || 0)} sub="趣豆，赢家按盈利收" gold />
            <Stat label="已绑定邮箱" value={s.emailUsers} />
            <Stat label="已封禁" value={s.banned} warn={s.banned > 0} />
          </div>
          <div className="section-title">今日资金</div>
          <div className="admin-stats">
            <Stat label="今日充值 USDT" value={s.recharge.todayUsdt} sub={`${s.recharge.todayCount} 笔 · ${s.recharge.todayUsers} 人`} gold />
            <Stat label="今日提现申请 USDT" value={s.withdraw.todayUsdt} sub={`${s.withdraw.todayCount} 笔（到账金额，不含失败 / 拒绝）`} gold />
            <Stat label="今日已到账提现 USDT" value={s.withdraw.todayDoneUsdt} sub={`${s.withdraw.todayDoneCount} 笔`} gold />
            <Stat label="今日充提差额 USDT" value={Math.round((s.recharge.todayUsdt - s.withdraw.todayDoneUsdt) * 1000) / 1000} sub="今日充值 − 今日已到账提现" />
          </div>
          <div className="section-title">累计资金</div>
          <div className="admin-stats">
            <Stat label="玩家趣豆总额" value={formatAmount(s.totalBeans)} gold />
            <Stat label="玩家 USDT 余额" value={s.usdtBalance} gold />
            <Stat label="累计充值 USDT" value={s.recharge.usdt} sub={`${s.recharge.count} 笔`} gold />
            <Stat label="累计提现 USDT" value={s.withdraw.usdt} sub={`${s.withdraw.count} 笔 · 手续费 ${s.withdraw.fee}`} gold />
            <Stat label="充值待人工处理" value={s.recharge.unhandled} warn={s.recharge.unhandled > 0} sub="见充值记录 · 未入账" />
            <Stat label="提现待审核" value={s.withdraw.audit ?? 0} warn={s.withdraw.audit > 0} sub="见提现记录 · 待审核" />
            <Stat label="提现处理中" value={s.withdraw.pending - (s.withdraw.audit || 0)} warn={s.withdraw.pending - (s.withdraw.audit || 0) > 0} />
          </div>
        </>
      )}

      <div className="admin-panel">
        <div className="toolbar">
          <Tabs value={metric} onChange={setMetric} options={METRICS} />
          <span className="grow" />
          <Tabs value={range} onChange={setRange} options={[['7', '7 天'], ['14', '14 天'], ['30', '30 天']]} />
        </div>
        <Bars days={days} metric={metric} />
      </div>
    </>
  );
}

function Bars({ days, metric }) {
  const max = Math.max(1, ...days.map((d) => d[metric]));
  const total = days.reduce((a, d) => a + d[metric], 0);
  return (
    <>
      <div className="bars">
        {days.map((d) => (
          <div key={d.day} className="bar-col" title={`${d.day}：${d[metric]}`}>
            <span className="bar-val">{d[metric] || ''}</span>
            <div className="bar" style={{ height: `${(d[metric] / max) * 100}%` }} />
            <span className="bar-day">{d.day.slice(5)}</span>
          </div>
        ))}
      </div>
      <div className="bars-total">合计 {Math.round(total * 1000) / 1000}</div>
    </>
  );
}
