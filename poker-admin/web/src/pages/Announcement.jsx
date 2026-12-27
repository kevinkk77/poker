/**
 * @file 系统公告：最多 10 条，大厅顶部轮流显示（普通 = 蓝字，重要 = 橙字）。
 * 新发布的会给所有在线玩家（包括牌桌上的）弹一次提示；修改、删除立即生效。
 */
import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { Notice, Pill, Tabs, alertDialog, confirmDialog, dialog, fmtTime } from '../ui.jsx';

const LEVELS = [['info', '普通（蓝色）'], ['warn', '重要（橙色）']];

export default function Announcement() {
  const [list, setList] = useState(null);
  const [max, setMax] = useState(10);
  const [text, setText] = useState('');
  const [level, setLevel] = useState('info');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    setErr('');
    api('/announcements').then((r) => { setList(r.list); setMax(r.max || 10); }, (e) => setErr(e.message));
  }, []);
  useEffect(() => { load(); }, [load]);

  const run = async (fn) => {
    setBusy(true);
    try {
      await fn();
      load();
    } catch (e) {
      alertDialog('操作失败', e.message);
    } finally {
      setBusy(false);
    }
  };
  const add = () => run(async () => {
    await api('/announcements', { method: 'POST', body: { text: text.trim(), level } });
    setText('');
  });
  const edit = (a) => run(async () => {
    const v = await dialog({
      title: '修改公告',
      fields: [
        { name: 'text', label: '内容（最多 300 字）', type: 'textarea', value: a.text },
        { name: 'level', label: '级别', value: a.level, options: LEVELS.map(([value, label]) => ({ value, label })) },
      ],
      ok: '保存',
    });
    if (!v) return;
    await api(`/announcements/${a.id}`, { method: 'POST', body: v });
  });
  const remove = (a) => run(async () => {
    if (!await confirmDialog('删除公告', `删除这条公告？“${a.text}”`, { danger: true, ok: '删除' })) return;
    await api(`/announcements/${a.id}/delete`, { method: 'POST' });
  });

  const full = list && list.length >= max;
  return (
    <>
      <Notice error={err} />
      <div className="admin-panel">
        <div className="toolbar"><b>当前公告</b><small className="muted">{list ? `${list.length} / ${max} 条，新的在前，大厅按这个顺序轮流显示` : ''}</small>
          <span className="grow" /><button className="btn-ghost dark sm" onClick={load}>刷新</button></div>
        {!list ? <span className="muted">加载中…</span> : !list.length ? <span className="muted">没有公告</span> : (
          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead><tr><th>级别</th><th>内容</th><th>发布时间</th><th>发布人</th><th>操作</th></tr></thead>
              <tbody>
                {list.map((a) => (
                  <tr key={a.id}>
                    <td>{a.level === 'warn' ? <Pill color="orange">重要</Pill> : <Pill color="blue">普通</Pill>}</td>
                    <td className={`wrap ann-text ${a.level}`}>{a.text}</td>
                    <td>{fmtTime(a.at)}{a.updatedAt && <small className="muted">修改于 {fmtTime(a.updatedAt)}</small>}</td>
                    <td>{a.by || '-'}</td>
                    <td className="admin-ops">
                      <button className="btn-ghost dark sm" disabled={busy} onClick={() => edit(a)}>修改</button>
                      <button className="btn-danger sm" disabled={busy} onClick={() => remove(a)}>删除</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <div className="admin-panel">
        <div className="toolbar">
          <b>发布新公告</b>
          <Tabs value={level} onChange={setLevel} options={LEVELS} />
        </div>
        <textarea className={`notice-input ann-text ${level}`} rows={3} maxLength={300} value={text} placeholder="如：今晚 23:00-23:30 停服维护，请提前结束牌局。"
          onChange={(e) => setText(e.target.value)} />
        <div className="toolbar">
          <small className="muted">{text.trim().length} / 300{full ? `　已经有 ${max} 条了，请先删掉旧的` : ''}</small>
          <span className="grow" />
          <button className="btn-primary" disabled={busy || !text.trim() || full} onClick={add}>发布</button>
        </div>
      </div>
      <p className="hint">公告保存在数据库里，重启游戏服务后仍然显示。玩家不能关掉公告栏，删除后才消失；牌桌里不显示公告栏，只在发布时弹一次提示。</p>
    </>
  );
}
