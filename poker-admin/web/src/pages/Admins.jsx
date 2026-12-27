/**
 * @file 管理员：列表、新建、停用 / 启用（不能停用自己）、重置认证器。改自己的密码点右上角用户名
 */
import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { Notice, Pill, alertDialog, confirmDialog, dialog, fmtTime } from '../ui.jsx';

export default function Admins({ admin, onLogout }) {
  const [list, setList] = useState([]);
  const [err, setErr] = useState('');
  const load = useCallback(() => {
    setErr('');
    api('/admins').then((r) => setList(r.admins), (e) => setErr(e.message));
  }, []);
  useEffect(() => { load(); }, [load]);

  const create = async () => {
    const v = await dialog({
      title: '新建管理员',
      fields: [
        { name: 'username', label: '用户名（字母、数字、下划线，3-32 位）' },
        { name: 'password', label: '初始密码（10-128 位）', type: 'password' },
      ],
      ok: '创建',
    });
    if (!v) return;
    try {
      await api('/admins', { method: 'POST', body: v });
      load();
    } catch (e) {
      alertDialog('创建失败', e.message);
    }
  };

  const toggle = async (a) => {
    if (!a.disabled && !await confirmDialog('停用管理员', `停用 ${a.username}？停用后立即不能登录和操作。`, { danger: true, ok: '停用' })) return;
    try {
      await api(`/admins/${a.id}/disable`, { method: 'POST', body: { disabled: !a.disabled } });
      load();
    } catch (e) {
      alertDialog('操作失败', e.message);
    }
  };

  const resetTotp = async (a) => {
    const self = a.id === admin.id;
    if (!await confirmDialog('重置认证器', self
      ? '清掉你自己的认证器绑定？会立即退出登录，下次登录需要重新扫码绑定（换手机时用）。'
      : `清掉 ${a.username} 的认证器绑定？该管理员下次登录需要重新扫码绑定（手机丢了或换手机时用）。`, { danger: true, ok: '重置' })) return;
    try {
      const r = await api(`/admins/${a.id}/totp/reset`, { method: 'POST' });
      if (r.self) onLogout();
      else load();
    } catch (e) {
      alertDialog('操作失败', e.message);
    }
  };

  return (
    <>
      <Notice error={err} />
      <div className="admin-panel">
        <div className="toolbar">
          <span className="grow" />
          <button className="btn-primary sm" onClick={create}>新建管理员</button>
        </div>
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead><tr><th>ID</th><th>用户名</th><th>状态</th><th>认证器</th><th>创建时间</th><th>最近登录</th><th>操作</th></tr></thead>
            <tbody>
              {list.map((a) => (
                <tr key={a.id} className={a.disabled ? 'banned' : ''}>
                  <td>{a.id}</td>
                  <td>{a.username}{a.id === admin.id && <small className="muted">（我）</small>}</td>
                  <td>{a.disabled ? <Pill color="red">已停用</Pill> : <Pill color="green">正常</Pill>}</td>
                  <td>{a.totp ? <Pill color="green">已绑定</Pill> : <Pill color="orange">未绑定</Pill>}</td>
                  <td>{fmtTime(a.createdAt)}</td>
                  <td>{fmtTime(a.lastLoginAt)}</td>
                  <td className="admin-ops">
                    {a.totp && <button className="btn-ghost dark sm" onClick={() => resetTotp(a)}>重置认证器</button>}
                    {a.id !== admin.id && (
                      <button className={a.disabled ? 'btn-ghost dark sm' : 'btn-danger sm'} onClick={() => toggle(a)}>{a.disabled ? '启用' : '停用'}</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <p className="hint">所有管理员权限相同。登录和敏感操作（封禁、调趣豆、重置密码、上下架、公告、管理员管理等）都要认证器验证码，验证一次后 5 分钟内的敏感操作不用再输。忘记密码或手机丢了：在服务器上运行 npm run admin:create 重置密码，会同时清掉认证器绑定，下次登录重新扫码。</p>
    </>
  );
}
