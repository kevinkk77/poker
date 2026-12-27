/**
 * @file 游戏管理：对局服务费（各场次费率配置、免服务费门槛、服务费统计）、大厅游戏顺序、上架 / 下架、
 * 各游戏在玩情况和最近 7 天对局统计、查看牌桌、解散牌桌
 */
import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { Notice, Pill, alertDialog, confirmDialog, gameName, signed, formatAmount } from '../ui.jsx';

const CATEGORY = { poker: '扑克', mahjong: '麻将', board: '棋类', macau: '其他' };

export default function Games() {
  const [games, setGames] = useState(null);
  const [err, setErr] = useState('');
  const [open, setOpen] = useState(null); // 展开牌桌的游戏 key
  const [busy, setBusy] = useState(null);

  const load = useCallback(() => {
    setErr('');
    api('/games').then((r) => setGames(r.games), (e) => setErr(e.message));
  }, []);
  useEffect(() => { load(); }, [load]);

  const toggle = async (g) => {
    const hidden = !g.hidden;
    if (hidden && !await confirmDialog('下架游戏', `下架「${g.name}」？大厅里不再显示，玩家不能入座、快速加入或开人机局。已经在桌上的玩家可以打完当前这局。`, { danger: true, ok: '下架' })) return;
    setBusy(g.key);
    try {
      await api(`/games/${g.key}`, { method: 'POST', body: { hidden } });
      load();
    } catch (e) {
      alertDialog('操作失败', e.message);
    } finally {
      setBusy(null);
    }
  };

  /** 在同一分类里和上一个 / 下一个游戏换位置（大厅左侧按分类分组显示，跨分类调没有意义） */
  const move = async (g, dir) => {
    const list = games.map((x) => x.key);
    const same = games.filter((x) => x.category === g.category);
    const j = same.findIndex((x) => x.key === g.key) + dir;
    if (j < 0 || j >= same.length) return;
    const a = list.indexOf(g.key);
    const b = list.indexOf(same[j].key);
    [list[a], list[b]] = [list[b], list[a]];
    setBusy(g.key);
    try {
      await api('/game-order', { method: 'POST', body: { order: list } });
      load();
    } catch (e) {
      alertDialog('调整顺序失败', e.message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <Notice error={err} />
      <Rake />
      <div className="admin-panel">
        <div className="toolbar">
          <small className="muted">今日 = 今天 0 点起；7 天 = 含今天的最近 7 天。真人输赢不含人机局</small>
          <span className="grow" />
          <button className="btn-ghost dark sm" onClick={load}>刷新</button>
        </div>
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr>
                <th rowSpan={2} title="大厅左侧同一分类里的顺序">排序</th><th rowSpan={2}>游戏</th><th rowSpan={2}>分类</th><th rowSpan={2}>状态</th><th rowSpan={2}>牌桌</th><th rowSpan={2}>在玩</th>
                <th colSpan={4} className="group">今日</th><th colSpan={4} className="group">最近 7 天</th><th rowSpan={2}>操作</th>
              </tr>
              <tr><th>对局</th><th>玩家</th><th>真人输赢</th><th>服务费</th><th>对局</th><th>玩家</th><th>真人输赢</th><th>服务费</th></tr>
            </thead>
            <tbody>
              {(games || []).map((g) => {
                const same = games.filter((x) => x.category === g.category);
                const pos = same.findIndex((x) => x.key === g.key);
                return (
                <React.Fragment key={g.key}>
                  <tr className={g.hidden ? 'banned' : ''}>
                    <td className="order-ops">
                      <button className="btn-ghost dark sm" title="上移" disabled={!!busy || pos === 0} onClick={() => move(g, -1)}>↑</button>
                      <button className="btn-ghost dark sm" title="下移" disabled={!!busy || pos === same.length - 1} onClick={() => move(g, 1)}>↓</button>
                    </td>
                    <td><b>{g.name}</b><small className="muted"> {g.key}</small></td>
                    <td>{CATEGORY[g.category] || g.category}</td>
                    <td>
                      {g.hidden ? <Pill color="red">已下架</Pill> : <Pill color="green">上架中</Pill>}
                      {g.hiddenInCode && <small className="muted">（代码里隐藏）</small>}
                    </td>
                    <td>{g.busy} / {g.tables}</td>
                    <td>{g.humans} 人{g.botsSeated ? <small className="muted"> + {g.botsSeated} 机器人</small> : ''}</td>
                    <Period p={g.today} />
                    <Period p={g.recent} />
                    <td className="admin-ops">
                      {/* 没人在玩时没有牌桌可看，不放灰按钮，直接写明 */}
                      {g.busy ? (
                        <button className="btn-ghost dark sm" onClick={() => setOpen(open === g.key ? null : g.key)}>
                          {open === g.key ? '收起' : `查看牌桌（${g.busy}）`}
                        </button>
                      ) : <small className="muted">无人在玩</small>}
                      <button className={g.hidden ? 'btn-primary sm' : 'btn-danger sm'} disabled={busy === g.key || g.hiddenInCode} onClick={() => toggle(g)}>
                        {g.hidden ? '上架' : '下架'}
                      </button>
                    </td>
                  </tr>
                  {open === g.key && <tr className="sub"><td colSpan={15}><Tables game={g.key} onChange={load} /></td></tr>}
                </React.Fragment>
                );
              })}
              {!games && <tr><td colSpan={15} className="admin-empty">加载中…</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
      <p className="hint">
        “真人输赢”是玩家之间 / 玩家和平台之间结算的趣豆合计（扣完服务费后）：对战类游戏约等于负的服务费，
        21点、幸运7为负数表示平台赢。下架状态保存在数据库里，重启游戏服务后仍然有效。
        “排序”调整大厅左侧同一分类里游戏的先后（列表就按这个顺序排），点一下立即生效，玩家的大厅马上刷新；大厅默认选中排在最前面的游戏。
      </p>
    </>
  );
}

/** 一段时间的对局数、玩家数、真人输赢（三个单元格） */
function Period({ p }) {
  return (
    <>
      <td>{p.rounds}{p.practice ? <small className="muted">（人机 {p.practice}）</small> : ''}</td>
      <td>{p.players}</td>
      <td className={p.net > 0 ? 'pos' : p.net < 0 ? 'neg' : ''}>{signed(p.net)}</td>
      <td>{p.rake ? formatAmount(p.rake) : <span className="muted">0</span>}</td>
    </>
  );
}

const TIERS = [['normal', '普通场'], ['mid', '中级场'], ['high', '高级场'], ['vip', 'VIP 场']];

/** 对局服务费：各场次基础费率（可改，保存要验证码）+ 按场次的服务费统计 */
function Rake() {
  const [data, setData] = useState(null);
  const [form, setForm] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [free, setFree] = useState(''); // 免服务费门槛（输入框）
  const load = useCallback(() => {
    api('/rake').then((r) => {
      setData(r);
      setFree(String(r.freeBelow ?? 0));
      setForm(Object.fromEntries(TIERS.map(([k]) => [k, String(r.rates[k])])));
      setErr('');
    }, (e) => setErr(e.message));
  }, []);
  useEffect(() => { load(); }, [load]);

  if (err) return <Notice error={err} />;
  if (!data || !form) return <div className="admin-panel muted">服务费加载中…</div>;
  const dirty = TIERS.some(([k]) => Number(form[k]) !== data.rates[k]);
  const save = async () => {
    const rates = Object.fromEntries(TIERS.map(([k]) => [k, Number(form[k])]));
    const diff = TIERS.filter(([k]) => rates[k] !== data.rates[k]).map(([k, n]) => `${n} ${data.rates[k]}% → ${rates[k]}%`).join('，');
    if (!await confirmDialog('修改服务费费率', `${diff}。保存后下一局结算起生效，铂金以上玩家仍按各自的 VIP 折扣打折。`, { ok: '保存' })) return;
    setBusy(true);
    try {
      await api('/rake', { method: 'POST', body: { rates } });
      load();
    } catch (e) {
      alertDialog('保存失败', e.message);
    } finally {
      setBusy(false);
    }
  };
  const freeDirty = free !== String(data.freeBelow ?? 0);
  const saveFree = async () => {
    const n = Number(free);
    if (!/^\d+$/.test(free)) return alertDialog('门槛不对', '请输入 0 或正整数（趣豆）');
    const what = n > 0 ? `本局开始前趣豆（钱包 + 桌上筹码）少于 ${formatAmount(n)} 的赢家不收服务费` : '取消免服务费门槛，所有赢家都按费率收';
    if (!await confirmDialog('修改免服务费门槛', `${formatAmount(data.freeBelow ?? 0)} → ${formatAmount(n)}：${what}。保存后下一局结算起生效。`, { ok: '保存' })) return;
    setBusy(true);
    try {
      await api('/rake-free', { method: 'POST', body: { freeBelow: n } });
      load();
    } catch (e) {
      alertDialog('保存失败', e.message);
    } finally {
      setBusy(false);
    }
  };
  const s = data.stats;
  return (
    <div className="admin-panel">
      <div className="toolbar">
        <b>对局服务费</b>
        <small className="muted">真人对局赢家按本局净盈利收；铂金 9 折、钻石 8 折、星钻 7 折、星耀 6 折、王者 5 折、传奇 4 折；人机对战和其他类（21点、幸运7）不收</small>
      </div>
      <div className="admin-table-wrap">
        <table className="admin-table">
          <thead><tr><th>场次</th><th>基础费率（%）</th><th>今日服务费</th><th>最近 7 天</th><th>累计</th></tr></thead>
          <tbody>
            {TIERS.map(([k, name]) => (
              <tr key={k}>
                <td>{name}{k === 'vip' && <small className="muted">（未开放）</small>}</td>
                <td>
                  <input className="rake-input" inputMode="decimal" value={form[k]} disabled={busy}
                    onChange={(e) => setForm({ ...form, [k]: e.target.value.replace(/[^\d.]/g, '') })} />
                </td>
                <td>{formatAmount(s.today[k])}</td>
                <td>{formatAmount(s.week[k])}</td>
                <td>{formatAmount(s.total[k])}</td>
              </tr>
            ))}
            <tr><td><b>合计</b></td><td /><td><b>{formatAmount(s.today.all)}</b></td><td><b>{formatAmount(s.week.all)}</b></td><td><b>{formatAmount(s.total.all)}</b></td></tr>
          </tbody>
        </table>
      </div>
      <div className="toolbar" style={{ marginTop: 10, marginBottom: 0 }}>
        <small className="muted">费率 0 ~ {data.max}%，最多两位小数；累计只算战绩表里还保留的记录（默认保留 180 天）</small>
        <span className="grow" />
        {dirty && <button className="btn-ghost dark sm" disabled={busy} onClick={load}>还原</button>}
        <button className="btn-primary sm" disabled={!dirty || busy} onClick={save}>{busy ? '保存中…' : '保存费率'}</button>
      </div>
      <div className="toolbar" style={{ marginTop: 10, marginBottom: 0 }}>
        <b>免服务费门槛</b>
        <span>本局开始前趣豆少于</span>
        <input className="rake-input" style={{ width: 120 }} inputMode="numeric" value={free} disabled={busy}
          onChange={(e) => setFree(e.target.value.replace(/\D/g, ''))} />
        <span>趣豆的赢家不收服务费</span>
        <small className="muted">（钱包 + 桌上筹码；0 = 不免；默认 50,000）</small>
        <span className="grow" />
        {freeDirty && <button className="btn-ghost dark sm" disabled={busy} onClick={() => setFree(String(data.freeBelow ?? 0))}>还原</button>}
        <button className="btn-primary sm" disabled={!freeDirty || busy} onClick={saveFree}>保存门槛</button>
      </div>
    </div>
  );
}

function Tables({ game, onChange }) {
  const [tables, setTables] = useState(null);
  const [err, setErr] = useState('');
  const load = useCallback(() => {
    api(`/games/${game}/tables`).then((r) => setTables(r.tables), (e) => setErr(e.message));
  }, [game]);
  useEffect(() => { load(); }, [load]);

  const dismiss = async (t) => {
    const names = t.seats.filter(Boolean).map((s) => s.name).join('、');
    if (!await confirmDialog('解散牌桌', `解散 ${gameName(game)} #${t.id}？桌上的人（${names}）全部离桌：不算逃跑、不罚款，棋类不判负，德州的筹码照常退回。`, { danger: true, ok: '解散' })) return;
    try {
      await api(`/tables/${game}/${t.id}/dismiss`, { method: 'POST' });
      load();
      onChange();
    } catch (e) {
      alertDialog('解散失败', e.message);
    }
  };

  if (err) return <Notice error={err} />;
  if (!tables) return <span className="muted">加载中…</span>;
  if (!tables.length) return <span className="muted">现在没有人在玩</span>;
  return (
    <div className="table-cards">
      {tables.map((t) => (
        <div key={t.id} className="table-card">
          <div className="table-card-head">
            <b>#{t.id}</b>
            {t.playing ? <Pill color="green">进行中</Pill> : <Pill>等待</Pill>}
            {t.practice && <Pill color="blue">人机</Pill>}
            {t.friend && <Pill color="orange">好友房</Pill>}
            <span className="grow" />
            <button className="btn-danger sm" onClick={() => dismiss(t)}>解散</button>
          </div>
          <ul>
            {t.seats.map((s, i) => (
              <li key={i}>
                {s ? (
                  <>
                    {s.bot ? '🤖 ' : ''}
                    {s.bot ? s.name : <a href={`#/users/${s.userId}`}>{s.name}</a>}
                    {!s.bot && !s.online && <small className="muted">（掉线）</small>}
                    {s.auto && <small className="muted">（托管）</small>}
                  </>
                ) : <span className="muted">空位</span>}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

