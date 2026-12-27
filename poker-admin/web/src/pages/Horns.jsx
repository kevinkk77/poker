/**
 * @file 小喇叭：玩家花 200 趣豆发的全服广播，最近 50 条；违规的可以撤回（不退趣豆）、禁言发送人；
 * 维护敏感词（内置词 + 后台加的词，命中的发不出去、不扣趣豆）
 */
import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { Notice, alertDialog, confirmDialog, dialog, fmtTime } from '../ui.jsx';

/** 禁言时长选项（0 = 永久） */
const MUTE_OPTIONS = [
  { value: '1', label: '1 天' }, { value: '3', label: '3 天' }, { value: '7', label: '7 天' },
  { value: '30', label: '30 天' }, { value: '0', label: '永久' },
];

/**
 * 禁言弹窗：选时长、填原因，确定后调接口。用户详情页也用这个
 * @param {{id:number, name:string}} u
 * @returns {Promise<boolean>} 是否禁言了
 */
export async function muteDialog(u) {
  const v = await dialog({
    title: `禁止 ${u.name} 使用小喇叭`,
    body: '禁言期间不能发小喇叭，不影响登录和玩游戏。玩家打开小喇叭时会看到禁言到期时间和原因。',
    fields: [
      { name: 'days', label: '时长', value: '7', options: MUTE_OPTIONS },
      { name: 'reason', label: '原因（玩家能看到，最多 50 字）', placeholder: '如：发布广告' },
    ],
    ok: '禁言',
    danger: true,
  });
  if (!v) return false;
  try {
    await api(`/users/${u.id}/horn-mute`, { method: 'POST', body: { days: Number(v.days), reason: v.reason } });
    return true;
  } catch (e) {
    alertDialog('禁言失败', e.message);
    return false;
  }
}

/** 解除禁言 */
export async function unmuteDialog(u) {
  if (!await confirmDialog('解除禁言', `允许 ${u.name} 重新使用小喇叭？`)) return false;
  try {
    await api(`/users/${u.id}/horn-mute`, { method: 'POST', body: { days: null } });
    return true;
  } catch (e) {
    alertDialog('操作失败', e.message);
    return false;
  }
}

export default function Horns() {
  const [list, setList] = useState(null);
  const [err, setErr] = useState('');
  const load = useCallback(() => {
    setErr('');
    api('/horns').then((r) => setList(r.list), (e) => setErr(e.message));
  }, []);
  useEffect(() => { load(); }, [load]);

  const remove = async (h) => {
    if (!await confirmDialog('撤回小喇叭', `撤回 ${h.name} 的“${h.text}”？还没显示完的玩家那里会立即消失，已经看到的无法收回。不退趣豆。`, { danger: true, ok: '撤回' })) return;
    try {
      await api(`/horns/${h.id}/delete`, { method: 'POST' });
      load();
    } catch (e) {
      alertDialog('撤回失败', e.message);
    }
  };
  const mute = async (h) => {
    if (await muteDialog({ id: h.uid, name: h.name })) alertDialog('已禁言', `${h.name} 在禁言期间不能再发小喇叭。`);
  };

  return (
    <>
      <Notice error={err} />
      <div className="admin-panel">
        <div className="toolbar"><b>最近的小喇叭</b><small className="muted">最近 50 条，新的在前</small><span className="grow" />
          <button className="btn-ghost dark sm" onClick={load}>刷新</button></div>
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead><tr><th>时间</th><th>玩家</th><th>内容</th><th>操作</th></tr></thead>
            <tbody>
              {(list || []).map((h) => (
                <tr key={h.id}>
                  <td>{fmtTime(h.at)}</td>
                  <td><a href={`#/users/${h.uid}`}>{h.name}<small>ID {h.uid}</small></a></td>
                  <td className="wrap">{h.text}</td>
                  <td className="admin-ops">
                    <button className="btn-danger sm" onClick={() => remove(h)}>撤回</button>
                    <button className="btn-ghost dark sm" onClick={() => mute(h)}>禁言</button>
                  </td>
                </tr>
              ))}
              {list && !list.length && <tr><td colSpan={4} className="admin-empty">还没有人发过小喇叭</td></tr>}
              {!list && <tr><td colSpan={4} className="admin-empty">加载中…</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
      <Words />
      <p className="hint">
        玩家每次发小喇叭花费 200 趣豆，每人每天最多 5 次，每条最多 50 字。发送、被敏感词拦下的内容都记在游戏服务日志里（模块 notice）。
        撤回和禁言不需要验证码，方便及时处理；屡次违规的可以在用户管理里封号。
      </p>
    </>
  );
}

/** 敏感词：内置词只读，后台加的词一行一个 */
function Words() {
  const [w, setW] = useState(null);
  const [text, setText] = useState('');
  const [showBuiltin, setShowBuiltin] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => {
    api('/horn-words').then((r) => { setW(r); setText(r.custom.join('\n')); }, (e) => setErr(e.message));
  }, []);

  const save = async () => {
    setBusy(true);
    try {
      const r = await api('/horn-words', { method: 'POST', body: { words: text } });
      setW(r);
      setText(r.custom.join('\n'));
      alertDialog('已保存', `后台敏感词共 ${r.custom.length} 个，立即生效。`);
    } catch (e) {
      alertDialog('保存失败', e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="admin-panel">
      <div className="toolbar"><b>敏感词</b>
        <small className="muted">命中的小喇叭发不出去（不扣趣豆）。比较时忽略大小写、全角半角、空格和符号，“微 信”“ＶＸ”也能识别</small></div>
      <Notice error={err} />
      {w && (
        <>
          <div className="toolbar">
            <span>内置 {w.builtin.length} 个（广告引流、私下交易、辱骂；另外自动拦手机号、QQ 号、网址）</span>
            <button className="btn-link" onClick={() => setShowBuiltin(!showBuiltin)}>{showBuiltin ? '收起' : '查看'}</button>
          </div>
          {showBuiltin && <div className="chips">{w.builtin.map((x) => <span key={x} className="chip">{x}</span>)}</div>}
          <div className="toolbar" style={{ marginTop: 12 }}><span>后台添加（一行一个，最多 500 个，每个最多 20 字）</span></div>
          <textarea className="notice-input" rows={6} value={text} placeholder={'如：\n卖号\n刷单'} onChange={(e) => setText(e.target.value)} />
          <div className="toolbar">
            <small className="muted">{text.split('\n').filter((x) => x.trim()).length} 个</small>
            <span className="grow" />
            <button className="btn-primary" disabled={busy} onClick={save}>保存</button>
          </div>
        </>
      )}
    </div>
  );
}
