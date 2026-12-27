/**
 * @file 用户管理：列表（搜索、筛选、排序）+ 详情（#/users/:id）与操作
 */
import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import {
  Notice, Pager, Pill, Tabs, alertDialog, confirmDialog, dialog, fmtTime, formatAmount, formatUsdt, gameName, go, signed,
} from '../ui.jsx';
import { UsdtLogRows } from './Finance.jsx';
import { muteDialog, unmuteDialog } from './Horns.jsx';
import { vipTitle } from '../../../../shared/vip.js';

const TIER_NAMES = { normal: '普通场', mid: '中级场', high: '高级场', vip: 'VIP 场' };

const SIZE = 20;
/** 详情页里各记录表每页条数 */
const LOG_SIZE = 15;

/** 趣豆记录的类型（game 来自对局战绩，其他来自 coin_log） */
const COIN_KINDS = {
  game: '对局', register: '注册赠送', fee: '入座费（已取消）', checkin: '每日打卡', task: '每日任务', vip: 'VIP 升级礼包', admin: '后台调整',
  horn: '小喇叭', exchange: 'USDT 换趣豆', redeem: '换回 USDT', gift: '赠送', refund: '维护退回',
};

/**
 * 详情页里的分页记录：GET base?page=&size=&<key>=筛选值
 * @returns {[{list:object[], total:number, missing?:boolean}, {page:number, f:string}, Function]}
 */
function usePaged(base, key) {
  const [q, setQ] = useState({ page: 1, f: '' });
  const [data, setData] = useState({ list: [], total: 0 });
  useEffect(() => {
    const p = new URLSearchParams({ page: String(q.page), size: String(LOG_SIZE), [key]: q.f });
    api(`${base}?${p}`).then(setData, () => {});
  }, [base, key, q]);
  return [data, q, setQ];
}

export default function Users({ arg }) {
  return arg ? <UserDetail id={Number(arg)} /> : <UserList />;
}

/** 在线状态小标签 */
function Status({ u }) {
  if (u.banned) return <Pill color="red">已封禁</Pill>;
  if (u.online == null) return <Pill>未知</Pill>;
  return u.online ? <Pill color="green">在线</Pill> : <Pill>离线</Pill>;
}

/** 别的页面（用户详情里点 IP）要预先填好的搜索词，取一次就清掉 */
function takeQuery() {
  const v = sessionStorage.getItem('adminUserQ') || '';
  sessionStorage.removeItem('adminUserQ');
  return v;
}

function UserList() {
  const [data, setData] = useState({ list: [], total: 0 });
  const [f, setF] = useState(() => ({ q: takeQuery(), status: '', sort: 'new', page: 1 }));
  const [q, setQ] = useState(f.q);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');

  const load = useCallback(() => {
    setLoading(true);
    setErr('');
    const p = new URLSearchParams({ ...f, page: String(f.page), size: String(SIZE) });
    api(`/users?${p}`).then(setData, (e) => setErr(e.message)).finally(() => setLoading(false));
  }, [f]);
  useEffect(() => { load(); }, [load]);

  return (
    <>
      <Notice error={err} warn={data.liveError && `游戏服务不可用，在线状态未知、无法操作：${data.liveError}`} />
      <div className="admin-panel">
        <form className="toolbar" onSubmit={(e) => { e.preventDefault(); setF({ ...f, q: q.trim(), page: 1 }); }}>
          <input className="search" placeholder="ID / 用户名 / 昵称 / 邮箱 / IP" value={q} onChange={(e) => setQ(e.target.value)} />
          <button className="btn-primary sm">搜索</button>
          <Tabs value={f.status} onChange={(status) => setF({ ...f, status, page: 1 })} options={[['', '全部'], ['normal', '正常'], ['banned', '已封禁']]} />
          <Tabs value={f.sort} onChange={(sort) => setF({ ...f, sort, page: 1 })} options={[['new', '最新注册'], ['coins', '趣豆最多'], ['usdt', 'USDT 最多'], ['vip', 'VIP 最高']]} />
          <span className="grow" />
          <button type="button" className="btn-ghost dark sm" onClick={load}>刷新</button>
        </form>
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr><th>ID</th><th>玩家</th><th>VIP</th><th>趣豆</th><th>USDT</th><th>邮箱</th><th>状态</th><th>所在牌桌</th><th>注册时间</th></tr>
            </thead>
            <tbody>
              {data.list.map((u) => (
                <tr key={u.id} className={`clickable${u.banned ? ' banned' : ''}`} onClick={() => go('users', u.id)}>
                  <td>{u.id}</td>
                  <td><div className="admin-user">{u.nickname}<small>{u.username}</small></div></td>
                  <td>{u.vip ? `VIP${u.vip}` : '-'}</td>
                  <td className="qb">{formatAmount(u.coins)}</td>
                  <td>{u.usdt ? formatUsdt(u.usdt) : '-'}</td>
                  <td>{u.email ? <>{u.email}{u.emailVerified ? ' ✓' : <small className="muted">（未验证）</small>}</> : '-'}</td>
                  <td><Status u={u} /></td>
                  <td>{u.table ? `${gameName(u.table.game)} #${u.table.id}` : '-'}</td>
                  <td>{fmtTime(u.createdAt)}</td>
                </tr>
              ))}
              {!data.list.length && <tr><td colSpan={9} className="admin-empty">{loading ? '加载中…' : '没有找到玩家'}</td></tr>}
            </tbody>
          </table>
        </div>
        <Pager page={f.page} size={SIZE} total={data.total} onPage={(page) => setF({ ...f, page })} />
      </div>
    </>
  );
}

function UserDetail({ id }) {
  const [d, setD] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [hist, setHist] = useState({ list: [], total: 0 });
  const [hp, setHp] = useState({ page: 1, game: '' });
  const [coinLog, cq, setCq] = usePaged(`/users/${id}/coins`, 'kind');
  const [usdtLog, uq, setUq] = usePaged(`/users/${id}/usdt`, 'type');
  /** 下面记录区显示哪一栏：game 对局 / coins 趣豆 / usdt / ips 登录 IP */
  const [tab, setTab] = useState('game');
  /** 登录 IP 和同 IP 的其他账号（切到这一栏时才查） */
  const [ips, setIps] = useState(null);
  useEffect(() => { setIps(null); }, [id]);
  useEffect(() => {
    if (tab === 'ips' && !ips) api(`/users/${id}/ips`).then(setIps, (e) => setIps({ error: e.message, ips: [], others: [] }));
  }, [tab, id, ips]);

  /** 同局：这一局所有真人的输赢（看有没有固定几个人一起互刷） */
  const showRound = async (rid) => {
    let r;
    try {
      r = await api(`/rounds/${rid}`);
    } catch (e) {
      alertDialog('查不到这一局', e.message);
      return;
    }
    const x = r.round;
    alertDialog(`局号 ${rid}`, (
      <>
        {x && <p className="muted">{gameName(x.game)} · {x.table ?? '-'} 号桌 · {TIER_NAMES[x.tier] || x.tier} · {fmtTime(x.startedAt)} ~ {fmtTime(x.endedAt)} · 服务费合计 {formatAmount(x.rake)}</p>}
        <table className="admin-table">
          <thead><tr><th>玩家</th><th>结果</th><th>趣豆</th><th>服务费</th></tr></thead>
          <tbody>
            {r.players.map((p) => (
              <tr key={p.uid}>
                <td><button type="button" className="btn-link" onClick={() => go('users', p.uid)}>{p.nickname || p.username}</button> <small className="muted">#{p.uid}</small></td>
                <td>{p.won ? <Pill color="green">赢</Pill> : <Pill>输</Pill>}</td>
                <td className={p.delta > 0 ? 'pos' : p.delta < 0 ? 'neg' : ''}>{signed(p.delta)}</td>
                <td>{p.rake ? formatAmount(p.rake) : '-'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </>
    ));
  };

  const load = useCallback(() => {
    setErr('');
    api(`/users/${id}`).then(setD, (e) => setErr(e.message));
  }, [id]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const p = new URLSearchParams({ page: String(hp.page), size: String(LOG_SIZE), game: hp.game });
    api(`/users/${id}/history?${p}`).then(setHist, () => {});
  }, [id, hp]);

  /** 执行一个操作：成功后刷新详情 */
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

  if (!d) return <><Notice error={err} /><button className="btn-ghost dark sm" onClick={() => go('users')}>← 返回列表</button></>;
  const u = d.user;
  const who = `${u.nickname}（${u.username}，ID ${u.id}）`;

  const ban = () => run(async () => {
    if (!u.banned && !await confirmDialog('封禁玩家', `确定封禁 ${who}？封禁后会立即离桌并被踢下线，不能再登录。`, { danger: true, ok: '封禁' })) return;
    await api(`/users/${u.id}/ban`, { method: 'POST', body: { banned: !u.banned } });
  });
  const kick = () => run(async () => {
    if (!await confirmDialog('踢下线', `把 ${who} 踢下线？只是断开连接，玩家可以重新登录。`)) return;
    await api(`/users/${u.id}/kick`, { method: 'POST' });
  });
  const coins = () => run(async () => {
    const v = await dialog({
      title: '调整趣豆',
      body: <>当前余额 <b className="qb">{formatAmount(u.coins)}</b>。正数为增加，负数为扣除，不能扣成负数。<br />后台加的趣豆算赠送，和打卡、任务送的一样<b>不能换回 USDT</b>。</>,
      fields: [
        { name: 'delta', label: '数量', type: 'number', placeholder: '如 1000 或 -500' },
        { name: 'reason', label: '原因（必填，会写进操作日志）', placeholder: '如 补偿服务器故障' },
      ],
    });
    if (!v) return;
    const delta = Number(v.delta);
    if (!Number.isInteger(delta) || !delta) throw new Error('数量要是非零整数');
    if (!v.reason.trim()) throw new Error('请填写原因');
    if (!await confirmDialog('确认调整', `给 ${who} ${delta > 0 ? '增加' : '扣除'} ${formatAmount(Math.abs(delta))} 趣豆？`)) return;
    await api(`/users/${u.id}/coins`, { method: 'POST', body: { delta, reason: v.reason.trim() } });
  });
  const resetPwd = () => run(async () => {
    if (!await confirmDialog('重置密码', `给 ${who} 生成一个临时密码？旧密码立即失效，玩家会被踢下线。`, { danger: true, ok: '重置' })) return;
    const r = await api(`/users/${u.id}/password`, { method: 'POST' });
    await alertDialog('临时密码', <>新密码：<code className="pwd">{r.tempPassword}</code><br />只显示这一次，请发给玩家，并提醒登录后在个人资料里修改。</>);
  });
  const unbind = () => run(async () => {
    if (!await confirmDialog('解绑邮箱', `解绑 ${who} 的邮箱 ${u.email}？解绑后玩家不能用邮箱找回密码，每日打卡也需要重新绑定。`, { danger: true, ok: '解绑' })) return;
    await api(`/users/${u.id}/email/unbind`, { method: 'POST' });
  });

  const toggleAudit = () => run(async () => {
    const on = !u.withdrawAudit;
    if (!await confirmDialog(on ? '提现要审核' : '取消提现审核标记', on
      ? `${who} 以后每一笔提现都先停在“待平台审核”，在提现记录里通过后才出款。`
      : `${who} 的提现恢复按审核规则判断。`)) return;
    await api(`/users/${u.id}/withdraw-audit`, { method: 'POST', body: { on } });
  });

  const hm = u.hornMute;
  const muted = !!hm && (hm.until == null || hm.until > Date.now());
  const toggleMute = () => run(async () => {
    const who2 = { id: u.id, name: `${u.nickname}（${u.username}）` };
    if (muted) await unmuteDialog(who2);
    else await muteDialog(who2);
  });

  const stats = Object.entries(u.stats || {}).filter(([, s]) => s.played).sort((a, b) => b[1].played - a[1].played);
  const played = stats.reduce((n, [, s]) => n + s.played, 0);
  const won = stats.reduce((n, [, s]) => n + s.won, 0);
  const pct = (w, n) => (n ? `${Math.round((w / n) * 100)}%` : '-');
  return (
    <>
      <div className="toolbar">
        <button className="btn-ghost dark sm" onClick={() => go('users')}>← 返回列表</button>
        <span className="grow" />
        <button className="btn-ghost dark sm" onClick={load}>刷新</button>
      </div>
      <Notice error={err} warn={d.liveError && `游戏服务不可用，显示的是数据库里的数据，无法操作：${d.liveError}`} />

      <div className="admin-panel detail">
        <div className="detail-head">
          <div>
            <h3>{u.nickname} <small>{u.username} · ID {u.id}</small></h3>
            <Status u={u} />{u.table && <Pill color="blue">在 {gameName(u.table.game)} #{u.table.id}</Pill>}
            {u.withdrawAudit && <Pill color="orange">提现要审核</Pill>}
            {muted && <Pill color="orange">小喇叭禁言{hm.until == null ? '（永久）' : `至 ${fmtTime(hm.until)}`}{hm.reason ? `：${hm.reason}` : ''}</Pill>}
          </div>
          <div className="detail-ops">
            <button className="btn-primary sm" disabled={busy} onClick={coins}>调整趣豆</button>
            <button className="btn-ghost dark sm" disabled={busy || !u.online} onClick={kick}>踢下线</button>
            <button className="btn-ghost dark sm" disabled={busy} onClick={resetPwd}>重置密码</button>
            <button className="btn-ghost dark sm" disabled={busy || !u.email} onClick={unbind}>解绑邮箱</button>
            <button className="btn-ghost dark sm" disabled={busy} onClick={toggleMute}>{muted ? '解除喇叭禁言' : '禁言喇叭'}</button>
            <button className="btn-ghost dark sm" disabled={busy} onClick={toggleAudit}>{u.withdrawAudit ? '取消提现审核' : '提现要审核'}</button>
            <button className="btn-ghost dark sm" onClick={() => go('risk', u.id)}>互刷排查</button>
            <button className={u.banned ? 'btn-ghost dark sm' : 'btn-danger sm'} disabled={busy} onClick={ban}>{u.banned ? '解封' : '封禁'}</button>
          </div>
        </div>
        <div className="admin-stats detail-stats">
          <div className="admin-stat qb">
            <span>趣豆</span><b>{formatAmount(u.coins)}</b>
            {u.bonus != null && <small>送的 {formatAmount(Math.min(u.bonus, u.coins))} · 能换回 {formatAmount(u.redeemable || 0)}</small>}
          </div>
          <div className="admin-stat"><span>USDT 余额</span><b>{formatUsdt(u.usdt)}</b>{u.refEarned ? <small>累计返佣 {formatUsdt(u.refEarned)}</small> : null}</div>
          <div className={`admin-stat${u.totalNet < 0 ? ' warn' : ''}`}><span>累计输赢（真人对局）</span><b>{u.totalNet != null ? signed(u.totalNet) : '-'}</b></div>
          <div className="admin-stat"><span>对局（含人机）</span><b>{played}</b><small>赢 {won} 局，胜率 {pct(won, played)}</small></div>
        </div>
        <dl className="kv">
          <dt>邮箱</dt><dd>{u.email ? `${u.email}${u.emailVerified ? '（已验证）' : '（未验证）'}` : '-'}</dd>
          <dt>VIP 等级</dt><dd>VIP{u.vip || 0} {vipTitle(u.vip || 0)}（累计流水 {formatAmount(u.vipFlow || 0)} 趣豆，累计充值 {formatUsdt(u.vipPaid || 0)} USDT）</dd>
          <dt>注册时间</dt><dd>{fmtTime(u.createdAt)}</dd>
          <dt>注册 IP</dt><dd className="mono">{u.regIp || '-'}</dd>
          <dt>最近 IP</dt><dd className="mono">{u.lastIp || '-'}</dd>
          <dt>推荐码</dt><dd>{u.refCode || '-'}</dd>
          <dt>上级</dt><dd>{u.referrer ? <a href={`#/users/${u.referrer.id}`}>{u.referrer.nickname}（{u.referrer.username}）</a> : '-'}</dd>
          <dt>直属伙伴</dt><dd>{u.downlines ?? '-'} 人</dd>
          <dt>打卡</dt><dd>{u.checkinDays != null ? `共 ${u.checkinDays} 天，连签 ${u.checkinStreak} 天，最近 ${u.lastCheckin || '-'}` : '-'}</dd>
          <dt>小喇叭</dt><dd>{u.hornDay ? `最近 ${u.hornDay} 发了 ${u.hornCount} 次` : '没发过'}</dd>
        </dl>
      </div>

      <div className="admin-panel records">
        <div className="rec-tabs" role="tablist">
          {[['game', '对局记录', hist.total], ['coins', '趣豆记录', coinLog.total], ['usdt', 'USDT 记录', usdtLog.total], ['ips', '登录 IP', ips ? ips.others.length && `同 IP ${ips.others.length} 人` : null]].map(([k, label, n]) => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>
              {label}{n != null && n !== 0 && <small>{n}</small>}
            </button>
          ))}
        </div>

        {tab === 'game' && (
          <>
            {/* 各游戏战绩：点一个只看这个游戏的对局 */}
            <div className="game-cards">
              <button type="button" className={hp.game === '' ? 'on' : ''} onClick={() => setHp({ page: 1, game: '' })}>
                <b>全部游戏</b><span>{won}/{played} 胜 · {pct(won, played)}</span>
              </button>
              {stats.map(([g, st]) => (
                <button key={g} type="button" className={hp.game === g ? 'on' : ''} onClick={() => setHp({ page: 1, game: g })}>
                  <b>{gameName(g)}</b><span>{st.won}/{st.played} 胜 · {pct(st.won, st.played)}</span>
                </button>
              ))}
            </div>
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead><tr><th>时间</th><th>游戏</th><th>桌号</th><th>结果</th><th>趣豆</th><th>服务费</th><th>同局</th></tr></thead>
                <tbody>
                  {hist.list.map((h, i) => (
                    <tr key={i}>
                      <td>{fmtTime(h.at)}</td>
                      <td>{gameName(h.game)}{h.practice && <small className="muted">（人机）</small>}</td>
                      <td>{h.table ?? '-'}</td>
                      <td>{h.won ? <Pill color="green">赢</Pill> : <Pill>输</Pill>}</td>
                      <td className={h.delta > 0 ? 'pos' : h.delta < 0 ? 'neg' : ''}>{signed(h.delta)}</td>
                      <td>{h.rake ? formatAmount(h.rake) : '-'}</td>
                      <td>{h.round && !h.practice ? <button type="button" className="btn-link" onClick={() => showRound(h.round)}>查看</button> : '-'}</td>
                    </tr>
                  ))}
                  {!hist.list.length && <tr><td colSpan={7} className="admin-empty">没有记录</td></tr>}
                </tbody>
              </table>
            </div>
            <Pager page={hp.page} size={LOG_SIZE} total={hist.total} onPage={(page) => setHp({ ...hp, page })} />
          </>
        )}

        {tab === 'coins' && (
          <>
            <div className="toolbar">
              <select value={cq.f} onChange={(e) => setCq({ page: 1, f: e.target.value })}>
                <option value="">全部类型</option>
                {Object.entries(COIN_KINDS).filter(([k]) => k !== 'gift').map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
              <small className="muted">对局只算真人对局的输赢（人机不结算）；德州是每手的筹码输赢</small>
            </div>
            {coinLog.missing && <Notice warn="游戏服务还没升级到带趣豆流水的版本，目前只显示对局输赢" />}
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead><tr><th>时间</th><th>类型</th><th>说明</th><th>趣豆</th><th>变动后余额</th></tr></thead>
                <tbody>
                  {coinLog.list.map((r, i) => (
                    <tr key={i}>
                      <td>{fmtTime(r.at)}</td>
                      <td>{COIN_KINDS[r.kind] || r.kind}</td>
                      <td>{r.kind === 'game' ? `${gameName(r.game)}${r.table != null ? ` ${r.table} 号桌` : ''}` : (r.note || '-')}</td>
                      <td className={r.delta > 0 ? 'pos' : r.delta < 0 ? 'neg' : ''}>{signed(r.delta)}</td>
                      <td>{r.balance != null ? formatAmount(r.balance) : '-'}</td>
                    </tr>
                  ))}
                  {!coinLog.list.length && <tr><td colSpan={5} className="admin-empty">没有记录</td></tr>}
                </tbody>
              </table>
            </div>
            <Pager page={cq.page} size={LOG_SIZE} total={coinLog.total} onPage={(page) => setCq({ ...cq, page })} />
          </>
        )}

        {tab === 'usdt' && (
          <>
            <div className="toolbar">
              <Tabs value={uq.f} onChange={(f) => setUq({ page: 1, f })} options={[['', '全部'], ['deposit', '充值'], ['withdraw', '提现'], ['commission', '返佣'], ['exchange', '兑换']]} />
            </div>
            <UsdtLogRows list={usdtLog.list} />
            <Pager page={uq.page} size={LOG_SIZE} total={usdtLog.total} onPage={(page) => setUq({ ...uq, page })} />
          </>
        )}

        {tab === 'ips' && (
          !ips ? <p className="muted">加载中…</p> : (
            <>
              <Notice error={ips.error} />
              <h4 className="sub-title">用过同样 IP 的其他账号 <small className="muted">可能是同一个人的小号，也可能是同一个网吧 / 公司网络</small></h4>
              <div className="admin-table-wrap">
                <table className="admin-table">
                  <thead><tr><th>账号</th><th>共用的 IP</th><th>最近出现</th><th>状态</th></tr></thead>
                  <tbody>
                    {ips.others.map((o) => (
                      <tr key={o.id}>
                        <td><a href={`#/users/${o.id}`}>{o.nickname}<small>{o.username} · ID {o.id}</small></a></td>
                        <td className="mono">{o.ips.join('、')}</td>
                        <td>{fmtTime(o.lastAt)}</td>
                        <td>{o.banned ? <Pill color="red">已封禁</Pill> : '-'}</td>
                      </tr>
                    ))}
                    {!ips.others.length && <tr><td colSpan={4} className="admin-empty">没有</td></tr>}
                  </tbody>
                </table>
              </div>
              <h4 className="sub-title">这个账号的登录 IP <small className="muted">注册、登录、每次连上游戏都会记，最近 50 个</small></h4>
              <div className="admin-table-wrap">
                <table className="admin-table">
                  <thead><tr><th>IP</th><th>第一次</th><th>最近一次</th><th>次数</th></tr></thead>
                  <tbody>
                    {ips.ips.map((x) => (
                      <tr key={x.ip}>
                        <td className="mono"><a href="#/users" onClick={(e) => { e.preventDefault(); sessionStorage.setItem('adminUserQ', x.ip); go('users'); }}>{x.ip}</a></td>
                        <td>{fmtTime(x.firstAt)}</td>
                        <td>{fmtTime(x.lastAt)}</td>
                        <td>{x.times}</td>
                      </tr>
                    ))}
                    {!ips.ips.length && <tr><td colSpan={4} className="admin-empty">还没有记录（这个功能上线后才开始记）</td></tr>}
                  </tbody>
                </table>
              </div>
            </>
          )
        )}
      </div>
    </>
  );
}
