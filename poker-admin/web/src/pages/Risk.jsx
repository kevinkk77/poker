/**
 * @file 互刷排查：最近 1 / 7 / 30 天里同桌局数多、趣豆总是一方流向另一方的玩家对（数据来自 pair_flow 表）。
 *       #/risk/12 = 只看和用户 12 有关的。共用过 IP、有推荐关系、单向程度高的标出来，供人工判断。
 */
import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { Notice, Pill, Tabs, fmtTime, formatAmount, go } from '../ui.jsx';

/** 单向程度达到多少算“几乎总是一方输给另一方” */
const ONE_SIDED = 0.8;

function UserLink({ u }) {
  return (
    <a href={`#/users/${u.id}`}>
      {u.nickname || u.username || `#${u.id}`}<small>{u.username} · ID {u.id}</small>
      {u.banned && <Pill color="red">已封禁</Pill>}
    </a>
  );
}

export default function Risk({ arg }) {
  const [f, setF] = useState({ days: 7, minRounds: 10, minFlow: 0 });
  const [form, setForm] = useState({ minRounds: '10', minFlow: '0' });
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const load = useCallback(() => {
    setErr('');
    const p = new URLSearchParams({ days: String(f.days), minRounds: String(f.minRounds), minFlow: String(f.minFlow), uid: arg || '' });
    api(`/risk/pairs?${p}`).then(setData, (e) => setErr(e.message));
  }, [f, arg]);
  useEffect(() => { load(); }, [load]);

  return (
    <>
      <Notice error={err} />
      <div className="admin-panel">
        <form className="toolbar" onSubmit={(e) => { e.preventDefault(); setF({ ...f, minRounds: Number(form.minRounds) || 1, minFlow: Number(form.minFlow) || 0 }); }}>
          <Tabs value={f.days} onChange={(days) => setF({ ...f, days })} options={[[1, '今天'], [7, '最近 7 天'], [30, '最近 30 天']]} />
          <label>同桌 ≥ <input className="rake-input" inputMode="numeric" value={form.minRounds} onChange={(e) => setForm({ ...form, minRounds: e.target.value.replace(/\D/g, '') })} /> 局</label>
          <label>净流向 ≥ <input className="rake-input" style={{ width: 110 }} inputMode="numeric" value={form.minFlow} onChange={(e) => setForm({ ...form, minFlow: e.target.value.replace(/\D/g, '') })} /> 趣豆</label>
          <button className="btn-primary sm">筛选</button>
          {arg && <span className="chip">只看用户 {arg} <button type="button" className="btn-link" onClick={() => go('risk')}>✕</button></span>}
          <span className="grow" />
          <button type="button" className="btn-ghost dark sm" onClick={load}>刷新</button>
        </form>
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead><tr><th>输的一方</th><th></th><th>赢的一方</th><th>同桌局数</th><th>净流向（趣豆）</th><th>往来总额</th><th>单向程度</th><th>疑点</th><th>最近一局</th></tr></thead>
            <tbody>
              {(data?.list || []).map((p) => {
                const flags = [];
                if (p.sharedIps.length) flags.push(<span key="ip" title={p.sharedIps.join('、')}><Pill color="red">共用 IP {p.sharedIps.length} 个</Pill></span>);
                if (p.referral === 'direct') flags.push(<Pill key="ref" color="red">直属推荐关系</Pill>);
                if (p.referral === 'sibling') flags.push(<Pill key="ref" color="orange">同一个上级</Pill>);
                if (p.oneSided >= ONE_SIDED) flags.push(<Pill key="one" color="orange">几乎单向</Pill>);
                return (
                  <tr key={`${p.loser.id}-${p.winner.id}`}>
                    <td><div className="admin-user"><UserLink u={p.loser} /></div></td>
                    <td>→</td>
                    <td><div className="admin-user"><UserLink u={p.winner} /></div></td>
                    <td>{p.rounds}</td>
                    <td className="qb">{formatAmount(p.flow)}</td>
                    <td>{formatAmount(p.vol)}</td>
                    <td>{Math.round(p.oneSided * 100)}%</td>
                    <td>{flags.length ? flags : '-'}</td>
                    <td>{fmtTime(p.lastAt)}</td>
                  </tr>
                );
              })}
              {data && !data.list.length && <tr><td colSpan={9} className="admin-empty">没有符合条件的玩家对</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
      <p className="hint">
        每局结束时，把输家输掉的趣豆按各赢家赢的比例分给赢家，算出两两之间的流向（服务费前），按天累计；人机对战和 21点、幸运7 这些和平台对赌的游戏不算。
        “净流向”是这段时间里一方净输给另一方的趣豆，“单向程度” = 净流向 ÷ 往来总额（100% 表示每次都是同一方输）。
        正常对局有输有赢、单向程度不高；同桌局数多、净流向大、单向程度高，再加上共用 IP 或推荐关系的，很可能是开小号转移趣豆，建议到用户详情里看对局记录和登录 IP 后再处理。
        数据从这个功能上线后开始记录。
      </p>
    </>
  );
}
