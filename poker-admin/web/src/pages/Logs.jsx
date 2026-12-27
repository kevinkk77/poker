/**
 * @file 操作日志：后台每个改动玩家 / 游戏 / 管理员的操作都记一条
 */
import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { Notice, Pager, fmtTime, formatAmount, gameName } from '../ui.jsx';
import { CHAIN_NAMES } from './Finance.jsx';

const SIZE = 50;

import { VIP_GROUPS } from '../../../../shared/vip.js';

const VIP_GROUP_NAME = (g) => (g === 'normal' ? '普通玩家' : VIP_GROUPS[g]?.name || g);

export const ACTIONS = {
  ban: '封禁', unban: '解封', kick: '踢下线', coins: '调整趣豆', reset_password: '重置密码', unbind_email: '解绑邮箱',
  rake_set: '修改服务费费率', rake_free_set: '修改免服务费门槛', game_order: '调整游戏顺序', game_hide: '下架游戏', game_show: '上架游戏', table_dismiss: '解散牌桌',
  withdraw_audit_set: '修改提现审核规则', withdraw_fee_set: '修改提现手续费', chains_set: '修改充提网络', withdraw_approve: '提现审核通过', withdraw_reject: '提现审核拒绝',
  withdraw_audit_on: '标记提现要审核', withdraw_audit_off: '取消提现审核标记', deposit_credit: '充值补入账', deposit_ignore: '充值标记不入账',
  announce: '发布公告', announce_edit: '修改公告', announce_off: '删除公告', horn_remove: '撤回小喇叭', horn_mute: '小喇叭禁言', horn_unmute: '解除小喇叭禁言', horn_words: '修改敏感词',
  ticket_reply: '回复工单', ticket_reply_close: '回复并结束工单', ticket_close: '结束工单',
  admin_create: '新建管理员', admin_disable: '停用管理员', admin_enable: '启用管理员', admin_password: '修改自己的密码', logout_all: '退出所有设备',
  totp_bind: '绑定认证器', totp_reset: '重置认证器', errlogs_view: '查看错误日志',
};

/** 对象 → 可点的链接 */
function Target({ t }) {
  if (!t) return '-';
  const m = /^user:(\d+)$/.exec(t);
  return m ? <a href={`#/users/${m[1]}`}>用户 {m[1]}</a> : t;
}

/** 细节 → 一行文字 */
function detailText(a, d) {
  if (!d) return '';
  if (a === 'coins') return `${d.username}：${d.delta > 0 ? '+' : ''}${formatAmount(d.delta)}，原因：${d.reason}，调整后 ${formatAmount(d.coins)}`;
  if (a === 'announce' || a === 'announce_edit') return `${d.level === 'warn' ? '【重要】' : ''}${d.text}`;
  if (a === 'horn_remove') return `${d.username}：${d.text}`;
  if (a === 'horn_mute') return `${d.username}：${d.days === 0 ? '永久' : `${d.days} 天`}${d.reason ? `，原因：${d.reason}` : ''}`;
  if (a === 'horn_words') return `后台敏感词共 ${d.count} 个`;
  if (a === 'ticket_reply' || a === 'ticket_reply_close') return `工单「${d.title}」：${d.text}`;
  if (a === 'ticket_close') return `工单「${d.title}」`;
  if (a === 'rake_free_set') return `${formatAmount(d.before)} → ${formatAmount(d.after)} 趣豆`;
  if (a === 'withdraw_fee_set') {
    const groups = Object.keys(d.after || {});
    const diff = groups.filter((g) => d.before?.[g] !== d.after[g]).map((g) => `${VIP_GROUP_NAME(g)} ${d.before?.[g]}% → ${d.after[g]}%`);
    return diff.join('，') || '没有变化';
  }
  if (a === 'game_order') return (d.order || []).map(gameName).join(' → ');
  if (a === 'chains_set') {
    // 早先充值、提现分开设置时记的是 { deposit, withdraw }
    const n = (l) => ((Array.isArray(l) ? l : l?.deposit) || []).map((c) => CHAIN_NAMES[c] || c).join('、') || '无';
    return `${n(d.before)} → ${n(d.after)}`;
  }
  if (a === 'table_dismiss') return d.users?.length ? `离桌玩家 ${d.users.join('、')}` : '';
  if (a === 'unbind_email') return `${d.username}（${d.email || ''}）`;
  if (a === 'errlogs_view') return `${d.date}${d.level ? ` · ${d.level}` : ''}${d.q ? ` · 搜索“${d.q}”` : ''}`;
  return d.username || JSON.stringify(d);
}

export default function Logs() {
  const [f, setF] = useState({ admin: '', action: '', target: '', page: 1 });
  const [target, setTarget] = useState('');
  const [data, setData] = useState({ list: [], total: 0 });
  const [err, setErr] = useState('');

  const load = useCallback(() => {
    setErr('');
    const p = new URLSearchParams({ ...f, page: String(f.page), size: String(SIZE) });
    api(`/logs?${p}`).then(setData, (e) => setErr(e.message));
  }, [f]);
  useEffect(() => { load(); }, [load]);

  return (
    <>
      <Notice error={err} warn={data.missing && '还没有 admin_logs 表：请先在游戏服务那边执行数据库迁移（npm run migrate）'} />
      <div className="admin-panel">
        <form className="toolbar" onSubmit={(e) => { e.preventDefault(); setF({ ...f, target: target.trim(), page: 1 }); }}>
          <select value={f.action} onChange={(e) => setF({ ...f, action: e.target.value, page: 1 })}>
            <option value="">全部操作</option>
            {Object.entries(ACTIONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <input className="search" placeholder="对象，如 user:12" value={target} onChange={(e) => setTarget(e.target.value)} />
          <button className="btn-primary sm">筛选</button>
          <span className="grow" />
          <button type="button" className="btn-ghost dark sm" onClick={load}>刷新</button>
        </form>
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead><tr><th>时间</th><th>管理员</th><th>操作</th><th>对象</th><th>细节</th><th>IP</th></tr></thead>
            <tbody>
              {data.list.map((l) => (
                <tr key={l.id}>
                  <td>{fmtTime(l.at)}</td>
                  <td>{l.admin}</td>
                  <td>{ACTIONS[l.action] || l.action}</td>
                  <td><Target t={l.target} /></td>
                  <td className="wrap">{detailText(l.action, l.detail)}</td>
                  <td className="mono">{l.ip || '-'}</td>
                </tr>
              ))}
              {!data.list.length && <tr><td colSpan={6} className="admin-empty">没有记录</td></tr>}
            </tbody>
          </table>
        </div>
        <Pager page={f.page} size={SIZE} total={data.total} onPage={(page) => setF({ ...f, page })} />
      </div>
    </>
  );
}
