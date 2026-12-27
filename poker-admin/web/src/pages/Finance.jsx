/**
 * @file 充值记录（未入账的可以人工补入账 / 标记不入账）、提现记录（提现审核：规则设置、通过 / 拒绝）。#/deposits/12 = 只看用户 12 的
 *       UsdtLogRows：用户详情里的 USDT 记录（充值、提现、返佣、兑换合在一起）
 */
import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { Notice, Pager, Pill, Tabs, fmtTime, formatUsdt, go, dialog, confirmDialog } from '../ui.jsx';
import { VIP_GROUPS, VIP_LEVELS } from '../../../../shared/vip.js';

const SIZE = 20;

/** 充值状态：credited 已入账，其他都是没入账的原因（below_min 是规则不入账，其余要人工处理） */
const DEPOSIT_STATUS = {
  credited: ['已入账', 'green'],
  unknown_user: ['找不到用户', 'red'],
  unsupported_token: ['不支持的币种', 'red'],
  unsupported_chain: ['不支持的链', 'red'],
  bad_amount: ['金额异常', 'red'],
  below_min: ['低于最低充值', 'orange'],
  ignored: ['已处理不入账', ''],
};
/** 需要人工处理的（和服务端 resolve 的判断一致） */
const needsHandling = (s) => !['credited', 'below_min', 'ignored'].includes(s);
const WITHDRAW_STATUS = {
  audit: ['待平台审核', 'orange'],
  submitting: ['提交中', 'blue'], review: ['审核中', 'blue'], pending: ['等待出款', 'blue'], sending: ['链上发送中', 'blue'],
  manual: ['人工处理', 'orange'], done: ['已到账', 'green'], failed: ['失败', 'red'], rejected: ['已拒绝', 'red'], refused: ['未受理', 'red'],
};
const statusPill = (map, s) => {
  const [label, color] = map[s] || [s, 'orange'];
  return <Pill color={color}>{label}</Pill>;
};

/** 支持的链（和 poker-server/src/recharge.js 的 CHAINS 顺序一致） */
export const CHAIN_NAMES = { tron: 'TRON (TRC20)', bsc: 'BSC (BEP20)', eth: 'Ethereum (ERC20)' };

/** 各链的区块浏览器 */
const EXPLORERS = {
  eth: { tx: 'https://etherscan.io/tx/', address: 'https://etherscan.io/address/' },
  bsc: { tx: 'https://bscscan.com/tx/', address: 'https://bscscan.com/address/' },
  tron: { tx: 'https://tronscan.org/#/transaction/', address: 'https://tronscan.org/#/address/' },
};

/**
 * 链上地址 / 交易哈希：缩短显示，悬停看全部，点击在新窗口打开区块浏览器
 * @param {{chain:string, kind:'tx'|'address', value:string}} p
 */
function Chain({ chain, kind, value }) {
  if (!value) return '-';
  const text = value.length > 16 ? `${value.slice(0, 8)}…${value.slice(-6)}` : value;
  const base = EXPLORERS[chain]?.[kind];
  // tron 的交易哈希不带 0x
  const v = chain === 'tron' && kind === 'tx' ? value.replace(/^0x/, '') : value;
  return base ? <a href={base + encodeURIComponent(v)} target="_blank" rel="noopener noreferrer" title={`${value}\n在区块浏览器中查看`}>{text} ↗</a>
    : <span title={value}>{text}</span>;
}

function UserCell({ r }) {
  return r.uid ? <a href={`#/users/${r.uid}`}>{r.nickname || r.username || `#${r.uid}`}<small>ID {r.uid}</small></a> : <span className="muted">{r.userId || '-'}</span>;
}

/** @param {{list, hideUser?, onResolve?: (r, action) => void}} p onResolve：给未入账的行加“补入账 / 不入账”按钮 */
export function DepositRows({ list, hideUser, onResolve }) {
  const cols = (hideUser ? 8 : 9) + (onResolve ? 1 : 0);
  return (
    <div className="admin-table-wrap">
      <table className="admin-table">
        <thead><tr><th>时间</th>{!hideUser && <th>用户</th>}<th>链</th><th>金额</th><th>状态</th><th>付款地址</th><th>充值地址</th><th>交易哈希</th><th>gwallet ID</th>{onResolve && <th>处理</th>}</tr></thead>
        <tbody>
          {list.map((r) => (
            <tr key={r.depositId}>
              <td>{fmtTime(r.at)}</td>
              {!hideUser && <td><div className="admin-user"><UserCell r={r} /></div></td>}
              <td>{r.chain}</td>
              <td className="qb">{r.amount} {r.token}</td>
              <td>
                {statusPill(DEPOSIT_STATUS, r.status)}
                {r.handledBy && <small className="muted" title={r.handleNote || ''}>{r.handledBy} 人工处理：{r.handleNote}</small>}
              </td>
              <td className="mono"><Chain chain={r.chain} kind="address" value={r.from} /></td>
              <td className="mono"><Chain chain={r.chain} kind="address" value={r.to} /></td>
              <td className="mono"><Chain chain={r.chain} kind="tx" value={r.txHash} /></td>
              <td>{r.depositId}</td>
              {onResolve && (
                <td className="nowrap">
                  {needsHandling(r.status) ? (
                    <>
                      <button className="btn-primary sm" onClick={() => onResolve(r, 'credit')}>补入账</button>{' '}
                      <button className="btn-ghost dark sm" onClick={() => onResolve(r, 'ignore')}>不入账</button>
                    </>
                  ) : '-'}
                </td>
              )}
            </tr>
          ))}
          {!list.length && <tr><td colSpan={cols} className="admin-empty">没有记录</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

/** @param {{list, hideUser?, onAudit?: (r, ok:boolean) => void}} p onAudit：给待审核的行加“通过 / 拒绝”按钮 */
export function WithdrawalRows({ list, hideUser, onAudit }) {
  const cols = (hideUser ? 8 : 9) + (onAudit ? 1 : 0);
  return (
    <div className="admin-table-wrap">
      <table className="admin-table">
        <thead><tr><th>时间</th>{!hideUser && <th>用户</th>}<th>链</th><th>扣除</th><th>手续费</th><th>到账</th><th>状态</th><th>收款地址</th><th>交易哈希</th>{onAudit && <th>审核</th>}</tr></thead>
        <tbody>
          {list.map((r) => (
            <tr key={r.requestId}>
              <td>{fmtTime(r.at)}</td>
              {!hideUser && <td><div className="admin-user"><UserCell r={r} /></div></td>}
              <td>{r.chain}</td>
              <td>{formatUsdt(r.units)}</td>
              <td>{formatUsdt(r.fee)}</td>
              <td className="qb">{formatUsdt(r.net)}</td>
              <td>
                {statusPill(WITHDRAW_STATUS, r.status)}
                {r.refunded && <small className="muted">已退回余额</small>}
                {r.reason && <small className="muted" title={r.reason}>{r.reason}</small>}
                {r.auditReason && <small className="muted" title={r.auditReason}>审核原因：{r.auditReason}</small>}
                {r.auditBy && <small className="muted">{r.auditBy} 审核于 {fmtTime(r.auditAt)}</small>}
              </td>
              <td className="mono"><Chain chain={r.chain} kind="address" value={r.to} /></td>
              <td className="mono"><Chain chain={r.chain} kind="tx" value={r.txHash} /></td>
              {onAudit && (
                <td className="nowrap">
                  {r.status === 'audit' ? (
                    <>
                      <button className="btn-primary sm" onClick={() => onAudit(r, true)}>通过</button>{' '}
                      <button className="btn-danger sm" onClick={() => onAudit(r, false)}>拒绝</button>
                    </>
                  ) : '-'}
                </td>
              )}
            </tr>
          ))}
          {!list.length && <tr><td colSpan={cols} className="admin-empty">没有记录</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

/** USDT 记录的类型 */
const USDT_TYPES = {
  deposit: ['充值', 'green'], withdraw: ['提现', 'orange'], commission: ['推荐返佣', 'blue'],
  exchange: ['USDT 换趣豆', ''], redeem: ['趣豆换回 USDT', ''],
};

/**
 * 用户详情的 USDT 记录：充值、提现、返佣、兑换合在一起，list 来自 GET /api/users/:id/usdt
 */
export function UsdtLogRows({ list }) {
  return (
    <div className="admin-table-wrap">
      <table className="admin-table">
        <thead><tr><th>时间</th><th>类型</th><th>USDT</th><th>说明</th><th>状态</th><th>链</th><th>地址</th><th>交易哈希</th></tr></thead>
        <tbody>
          {list.map((r) => {
            const [label, color] = USDT_TYPES[r.type] || [r.type, ''];
            const dep = r.type === 'deposit';
            const wd = r.type === 'withdraw';
            // 充值显示到账的原始金额（没入账的也显示，状态里看原因）
            const amount = dep ? `+${r.amount} ${r.token}` : `${r.delta < 0 ? '-' : '+'}${formatUsdt(Math.abs(r.delta))}`;
            return (
              <tr key={`${r.type}:${r.id}`}>
                <td>{fmtTime(r.at)}</td>
                <td><Pill color={color}>{label}</Pill></td>
                <td className={r.delta > 0 || dep ? 'pos' : 'neg'}>{amount}</td>
                <td>
                  {wd ? `手续费 ${formatUsdt(r.fee)}，到账 ${formatUsdt(r.net)}` : (r.note || '-')}
                  {r.balance != null && <small className="muted">余额 {formatUsdt(r.balance)}</small>}
                </td>
                <td>
                  {dep || wd ? statusPill(dep ? DEPOSIT_STATUS : WITHDRAW_STATUS, r.status) : '-'}
                  {r.refunded && <small className="muted">已退回余额</small>}
                  {r.reason && <small className="muted" title={r.reason}>{r.reason}</small>}
                </td>
                <td>{r.chain || '-'}</td>
                <td className="mono" title={dep ? '付款地址' : wd ? '收款地址' : ''}><Chain chain={r.chain} kind="address" value={r.addr} /></td>
                <td className="mono"><Chain chain={r.chain} kind="tx" value={r.txHash} /></td>
              </tr>
            );
          })}
          {!list.length && <tr><td colSpan={8} className="admin-empty">没有记录</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

/** 两个页面共用：筛选 + 分页 */
function useList(path, uid) {
  const [f, setF] = useState({ status: '', page: 1 });
  const [data, setData] = useState({ list: [], total: 0 });
  const [err, setErr] = useState('');
  const load = useCallback(() => {
    setErr('');
    const p = new URLSearchParams({ status: f.status, page: String(f.page), size: String(SIZE), uid: uid || '' });
    api(`${path}?${p}`).then(setData, (e) => setErr(e.message));
  }, [path, uid, f]);
  useEffect(() => { load(); }, [load]);
  return { f, setF, data, err, load };
}

function Head({ uid, page, f, setF, options, load }) {
  return (
    <div className="toolbar">
      <Tabs value={f.status} onChange={(status) => setF({ status, page: 1 })} options={options} />
      {uid && <span className="chip">只看用户 {uid} <button className="btn-link" onClick={() => go(page)}>✕</button></span>}
      <span className="grow" />
      <button className="btn-ghost dark sm" onClick={load}>刷新</button>
    </div>
  );
}

export function Deposits({ arg }) {
  const { f, setF, data, err, load } = useList('/deposits', arg);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const resolve = async (r, action) => {
    const what = `充值 #${r.depositId}：${r.amount} ${r.token}（${r.chain}，${DEPOSIT_STATUS[r.status]?.[0] || r.status}）`;
    const v = action === 'credit'
      ? await dialog({
        title: '补入账',
        body: <>{what}<br />入账到玩家的 USDT 余额，同时计入 VIP 累计充值、给推荐人返佣。金额不能超过这笔充值的金额（USDC 等按 1:1 折算）。</>,
        fields: [
          { name: 'uid', label: '入账的用户 ID', value: r.uid ? String(r.uid) : '', inputMode: 'numeric' },
          { name: 'usdt', label: '入账 USDT', value: r.amount || '' },
          { name: 'note', label: '处理备注（必填，比如核实过程）', type: 'textarea' },
        ],
        ok: '确认入账',
      })
      : await dialog({
        title: '标记为不入账',
        body: <>{what}<br />标记后不再计入“待人工处理”，玩家余额不变（比如已经原路退回）。</>,
        fields: [{ name: 'note', label: '处理备注（必填）', type: 'textarea' }],
        ok: '确认',
      });
    if (!v) return;
    setBusy(true);
    setMsg('');
    try {
      await api(`/deposits/${r.depositId}/resolve`, { method: 'POST', body: { action, ...v } });
      load();
    } catch (e) {
      setMsg(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Notice error={err} />
      {!arg && <ChainSwitch />}
      <Notice warn={msg} />
      <div className="admin-panel" aria-busy={busy}>
        <Head uid={arg} page="deposits" f={f} setF={setF} load={load} options={[['', '全部'], ['credited', '已入账'], ['unhandled', '未入账（需人工处理）'], ['ignored', '已处理不入账']]} />
        <DepositRows list={data.list} onResolve={busy ? null : resolve} />
        <Pager page={f.page} size={SIZE} total={data.total} onPage={(page) => setF({ ...f, page })} />
      </div>
      <p className="hint">充值由 gwallet 推送后自动记入玩家的 USDT 余额。“未入账”的记录（找不到用户、不支持的币种）核实后可以补入账（金额不超过这笔充值）或标记为不入账，都要验证码并记操作日志；除此之外后台不能改 USDT 余额。</p>
    </>
  );
}

/**
 * 开放的充提网络：勾选的链充值、提现都开放，玩家的充值 / 提现页只显示这些链。
 * 关掉的链上收到的充值照常入账（玩家可能存过以前的地址），已经提交的提现照常处理
 */
function ChainSwitch() {
  const [saved, setSaved] = useState(null);
  const [form, setForm] = useState(null);
  const [msg, setMsg] = useState('');
  const load = () => api('/chains').then((r) => { setSaved(r.chains); setForm(r.chains); }, (e) => setMsg(`❌ ${e.message}`));
  useEffect(() => { load(); }, []);
  if (!form) return msg ? <div className="notice">{msg}</div> : null;
  const dirty = JSON.stringify(form) !== JSON.stringify(saved);
  const toggle = (chain) => {
    const on = form.includes(chain);
    setForm(Object.keys(CHAIN_NAMES).filter((c) => (c === chain ? !on : form.includes(c))));
    setMsg('');
  };
  const save = async () => {
    if (!form.length) return setMsg('❌ 至少要开放一个网络');
    const names = form.map((c) => CHAIN_NAMES[c]).join('、');
    if (!(await confirmDialog('保存充提网络', <>开放：{names}（充值、提现都开放）<br />玩家刷新充值 / 提现页后生效。关掉的链上收到的充值照常入账。</>))) return;
    try {
      const r = await api('/chains', { method: 'POST', body: { chains: form } });
      setSaved(r.chains);
      setForm(r.chains);
      setMsg('已保存');
    } catch (e) {
      setMsg(`❌ ${e.message}`);
    }
  };
  return (
    <div className="admin-panel audit-rules">
      <h3>充提网络 <small>勾选的网络充值、提现都开放，玩家的充值 / 提现页只显示这些网络；关掉的链上收到的充值照常入账（玩家可能存过以前的地址），只是不再显示</small></h3>
      <div className="audit-rule-list">
        {Object.entries(CHAIN_NAMES).map(([c, name]) => {
          // 至少开放一条：只剩这一条开着时勾不掉
          const last = form.length === 1 && form[0] === c;
          return (
            <label key={c} title={last ? '至少要开放一个网络' : undefined}>
              <input type="checkbox" checked={form.includes(c)} disabled={last} onChange={() => toggle(c)} /> {name}
            </label>
          );
        })}
        <small className="muted">至少开放一个</small>
      </div>
      <div className="toolbar">
        <button className="btn-primary sm" disabled={!dirty} onClick={save}>保存</button>
        {dirty && <button className="btn-ghost dark sm" onClick={() => { setForm(saved); setMsg(''); }}>还原</button>}
        {msg && <span className="muted">{msg}</span>}
      </div>
    </div>
  );
}

/** 各段位的等级范围，例如 钻石 VIP11~12 */
const groupLevels = (g) => {
  const lv = VIP_LEVELS.map((_, i) => i).filter((i) => (VIP_LEVELS[i].group || 'normal') === g);
  return lv.length ? (lv[0] === lv[lv.length - 1] ? `VIP${lv[0]}` : `VIP${lv[0]}~${lv[lv.length - 1]}`) : '';
};

/** 各段位提现手续费：推荐返佣也按充值人的费率 6:2:2 分（直属 60%、二级 20%、平台 20%） */
function WithdrawFees() {
  const [data, setData] = useState(null);
  const [form, setForm] = useState(null);
  const [msg, setMsg] = useState('');
  const load = () => api('/withdraw-fees').then((r) => { setData(r); setForm(Object.fromEntries(Object.entries(r.fees).map(([g, n]) => [g, String(n)]))); }, (e) => setMsg(`❌ ${e.message}`));
  useEffect(() => { load(); }, []);
  if (!form) return msg ? <div className="notice">{msg}</div> : null;
  const groups = Object.keys(VIP_GROUPS);
  const dirty = groups.some((g) => Number(form[g]) !== data.fees[g] || form[g] === '');
  const save = async () => {
    const body = Object.fromEntries(groups.map((g) => [g, form[g] === '' ? null : Number(form[g])]));
    const diff = groups.filter((g) => body[g] !== data.fees[g]).map((g) => `${g === 'normal' ? '普通玩家' : VIP_GROUPS[g].name} ${data.fees[g]}% → ${form[g]}%`);
    if (!(await confirmDialog('修改提现手续费？', <>{diff.join('，')}<br />从下一笔提现申请、下一笔充值的推荐返佣开始按新费率；已经提交的提现按提交时的费率。在线玩家立即看到新费率。</>))) return;
    try {
      const r = await api('/withdraw-fees', { method: 'POST', body: { fees: body } });
      setData({ ...data, fees: r.fees });
      setForm(Object.fromEntries(Object.entries(r.fees).map(([g, n]) => [g, String(n)])));
      setMsg('已保存');
    } catch (e) {
      setMsg(`❌ ${e.message}`);
    }
  };
  const ref = (n) => `${Math.round(n * 60) / 100}% / ${Math.round(n * 20) / 100}%`;
  return (
    <div className="admin-panel audit-rules">
      <h3>提现手续费 <small>按玩家的 VIP 段位，从提现数量里扣；推荐返佣 = 充值金额 × 充值人的提现费率，按 6:2:2 分给直属上级、二级上级和平台</small></h3>
      <table className="admin-table fee-table">
        <thead><tr><th>段位</th><th>等级</th><th>手续费</th><th>返佣（直属 / 二级）</th><th>默认</th></tr></thead>
        <tbody>
          {groups.map((g) => {
            const n = Number(form[g]);
            return (
              <tr key={g}>
                <td>{g === 'normal' ? '普通玩家' : VIP_GROUPS[g].name}</td>
                <td className="muted">{groupLevels(g)}</td>
                <td><input className="rake-input" inputMode="decimal" value={form[g]} onChange={(e) => setForm({ ...form, [g]: e.target.value.replace(/[^\d.]/g, '') })} /> %</td>
                <td className="muted">{form[g] !== '' && Number.isFinite(n) ? ref(n) : '-'}</td>
                <td className="muted">{data.defaults[g]}%</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="toolbar">
        <span className="muted">0 ~ 50，最多一位小数；段位越高不能越贵</span>
        <button className="btn-primary sm" disabled={!dirty} onClick={save}>保存</button>
        {dirty && <button className="btn-ghost dark sm" onClick={() => setForm(Object.fromEntries(Object.entries(data.fees).map(([g, n]) => [g, String(n)])))}>还原</button>}
        <button className="btn-ghost dark sm" onClick={() => setForm(Object.fromEntries(Object.entries(data.defaults).map(([g, n]) => [g, String(n)])))}>填入默认值</button>
        {msg && <span className="muted">{msg}</span>}
      </div>
    </div>
  );
}

/** 提现审核规则：命中任一条的提现先停在“待平台审核” */
function AuditRules() {
  const [rules, setRules] = useState(null);
  const [form, setForm] = useState(null);
  const [msg, setMsg] = useState('');
  const load = () => api('/withdraw-audit').then((r) => { setRules(r.rules); setForm({ ...r.rules }); }, (e) => setMsg(`❌ ${e.message}`));
  useEffect(() => { load(); }, []);
  if (!form) return msg ? <div className="notice">{msg}</div> : null;
  const dirty = JSON.stringify(form) !== JSON.stringify(rules);
  const num = (k) => (
    <input className="rake-input" inputMode="numeric" value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value.replace(/\D/g, '') })} />
  );
  const save = async () => {
    const body = { ...form, minUsdt: Number(form.minUsdt), newDays: Number(form.newDays), dailyCount: Number(form.dailyCount) };
    if (!(await confirmDialog('保存提现审核规则', '从下一笔提现申请开始生效。'))) return;
    try {
      const r = await api('/withdraw-audit', { method: 'POST', body: { rules: body } });
      setRules(r.rules);
      setForm({ ...r.rules });
      setMsg('已保存');
    } catch (e) {
      setMsg(`❌ ${e.message}`);
    }
  };
  return (
    <div className="admin-panel audit-rules">
      <h3>提现审核规则 <small>命中任意一条的提现，余额先扣，停在“待平台审核”，通过后才提交 gwallet 出款；拒绝则退回余额并通知玩家</small></h3>
      <div className="audit-rule-list">
        <label><input type="checkbox" checked={form.on} onChange={(e) => setForm({ ...form, on: e.target.checked })} /> 开启审核</label>
        <label>单笔 ≥ {num('minUsdt')} USDT <small className="muted">0 = 不按金额</small></label>
        <label>注册不满 {num('newDays')} 天 <small className="muted">0 = 不按注册时间</small></label>
        <label>当天第 {num('dailyCount')} 笔之后 <small className="muted">0 = 不按笔数</small></label>
        <label><input type="checkbox" checked={form.first} onChange={(e) => setForm({ ...form, first: e.target.checked })} /> 首次提现</label>
        <span className="muted">另外：在用户详情里标记了“提现要审核”的玩家，每笔都审核（不受开关影响）</span>
      </div>
      <div className="toolbar">
        <button className="btn-primary sm" disabled={!dirty} onClick={save}>保存</button>
        {dirty && <button className="btn-ghost dark sm" onClick={() => setForm({ ...rules })}>还原</button>}
        {msg && <span className="muted">{msg}</span>}
      </div>
    </div>
  );
}

export function Withdrawals({ arg }) {
  const { f, setF, data, err, load } = useList('/withdrawals', arg);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const onAudit = async (r, ok) => {
    const what = <>{r.nickname || r.username}（ID {r.uid}）提现 {formatUsdt(r.units)} USDT，到账 {formatUsdt(r.net)}，{r.chain} 地址 <span className="mono">{r.to}</span><br />审核原因：{r.auditReason || '-'}</>;
    let body = { method: 'POST' };
    if (ok) {
      if (!(await confirmDialog('审核通过，提交出款？', <>{what}<br />通过后立即提交 gwallet 出款，不能撤回。</>))) return;
    } else {
      const v = await dialog({ title: '拒绝提现', body: <>{what}<br />拒绝后余额退回给玩家，原因会通过站内信和邮件告诉玩家。</>, fields: [{ name: 'reason', label: '拒绝原因（玩家能看到）' }], ok: '拒绝', danger: true });
      if (!v) return;
      body = { method: 'POST', body: { reason: v.reason } };
    }
    setBusy(true);
    setMsg('');
    try {
      const res = await api(`/withdrawals/${encodeURIComponent(r.requestId)}/${ok ? 'approve' : 'reject'}`, body);
      if (ok && res.withdrawal?.status !== 'pending') setMsg(`已通过，提交 gwallet 后状态：${WITHDRAW_STATUS[res.withdrawal?.status]?.[0] || res.withdrawal?.status}`);
      load();
    } catch (e) {
      setMsg(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Notice error={err} />
      {!arg && <WithdrawFees />}
      {!arg && <AuditRules />}
      <Notice warn={msg} />
      <div className="admin-panel" aria-busy={busy}>
        <Head uid={arg} page="withdrawals" f={f} setF={setF} load={load} options={[['', '全部'], ['audit', '待审核'], ['pending', '处理中'], ['done', '已到账'], ['failed', '失败 / 拒绝']]} />
        <WithdrawalRows list={data.list} onAudit={busy ? null : onAudit} />
        <Pager page={f.page} size={SIZE} total={data.total} onPage={(page) => setF({ ...f, page })} />
      </div>
      <p className="hint">玩家能往哪些网络提现，在“充值记录”页的“充提网络”里设置（和充值一起开关）。“待平台审核”的提现在这里通过 / 拒绝（要验证码、记操作日志）；通过后提交 gwallet，之后的状态由游戏服务每分钟同步一次。失败 / 拒绝的提现会自动把余额退给玩家。</p>
    </>
  );
}
