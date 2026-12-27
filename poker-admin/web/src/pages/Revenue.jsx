/**
 * @file 收益报表：每天的平台收入（服务费、其他类庄家盈亏、小喇叭、提现手续费）和支出（送出的趣豆、推荐返佣）
 *       1 USDT = 1000 趣豆，所以趣豆数和 0.001 USDT 的单位数可以直接相加，净收入折成 USDT 显示。
 */
import React, { useEffect, useState } from 'react';
import { api } from '../api.js';
import { Notice, Tabs, formatAmount, formatUsdt, signed } from '../ui.jsx';

const COLS = ['rake', 'house', 'horn', 'gift', 'admin', 'fee', 'commission', 'net'];
/** 金额（可能为负）折成 USDT 文字 */
const usdt = (units) => `${units < 0 ? '-' : ''}${formatUsdt(Math.abs(units))}`;

export default function Revenue() {
  const [days, setDays] = useState(30);
  const [list, setList] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    setErr('');
    api(`/revenue?days=${days}`).then((r) => setList(r.days), (e) => setErr(e.message));
  }, [days]);
  const total = Object.fromEntries(COLS.map((k) => [k, (list || []).reduce((n, x) => n + x[k], 0)]));
  const row = (x, key, bold) => (
    <tr key={key} className={bold ? 'total-row' : ''}>
      <td>{bold ? `合计（${days} 天）` : x.day}</td>
      <td className="pos">{formatAmount(x.rake)}</td>
      <td className={x.house >= 0 ? 'pos' : 'neg'}>{signed(x.house)}</td>
      <td className="pos">{formatAmount(x.horn)}</td>
      <td className="neg">{x.gift ? `-${formatAmount(x.gift)}` : '0'}</td>
      <td className="muted">{signed(x.admin)}</td>
      <td className="pos">{formatUsdt(x.fee)}</td>
      <td className="neg">{x.commission ? `-${formatUsdt(x.commission)}` : '0'}</td>
      <td className={`qb ${x.net >= 0 ? 'pos' : 'neg'}`}><b>{usdt(x.net)}</b></td>
    </tr>
  );
  return (
    <>
      <Notice error={err} />
      <div className="admin-panel">
        <div className="toolbar">
          <Tabs value={days} onChange={setDays} options={[[7, '最近 7 天'], [30, '最近 30 天'], [90, '最近 90 天']]} />
        </div>
        <div className="admin-table-wrap">
          <table className="admin-table revenue">
            <thead>
              <tr>
                <th>日期</th><th>对局服务费<small>趣豆</small></th><th>其他类庄家盈亏<small>趣豆</small></th><th>小喇叭<small>趣豆</small></th>
                <th>送出趣豆<small>注册 / 打卡 / 任务 / VIP 礼包</small></th><th>后台调整<small>趣豆，不计入</small></th>
                <th>提现手续费<small>USDT</small></th><th>推荐返佣<small>USDT</small></th><th>净收入<small>USDT</small></th>
              </tr>
            </thead>
            <tbody>
              {list && row(total, 'total', true)}
              {(list || []).map((x) => row(x, x.day))}
            </tbody>
          </table>
        </div>
      </div>
      <p className="hint">
        净收入 = 服务费 + 其他类庄家盈亏 + 小喇叭 − 送出趣豆 + 提现手续费 − 推荐返佣（1 USDT = 1000 趣豆）。
        其他类（21点、幸运7）是玩家和平台对赌，玩家输的就是平台赢的，短期会有波动。
        送出的趣豆不能换回 USDT，只有被玩家输给别人、再被赢家换回时才变成真实成本，这里按全额算是偏保守的估计。
        后台调整（补偿等）单独列出，不计入净收入。按数据库所在时区分天；对局数据只保留最近 180 天。
      </p>
    </>
  );
}
