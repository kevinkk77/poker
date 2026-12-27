/**
 * @file 个人中心（/me/:tab）
 *
 *   资料  /me          头像、昵称、账号信息、每日打卡、每日任务
 *   财富  /me/wealth   趣豆和 USDT 双向兑换；趣豆流水、USDT 流水（分页、按类型筛）
 *   每个页面顶部都有个人信息条（Hero）：头像昵称、邮箱状态、趣豆 / USDT / 战绩
 *   战绩  /me/history  各游戏胜率；最近 100 局的输赢记录，可按游戏筛选
 *   充值  /me/recharge USDT 充值地址、二维码、充值记录
 *   提现  /me/withdraw USDT 余额提现到链上地址（手续费按 VIP 段位，后台可改）、提现记录
 *   推荐  /me/referral 专属推荐码和推荐链接、我的上级、我的团队、返佣流水
 *   说明  /me/guide    游戏大厅说明：账号、趣豆与充值、提现、VIP、推荐返佣、每日福利、社交与客服、对局规则、各游戏玩法，见 components/GuidePanel.jsx
 *   设置  /me/settings 修改密码、绑定邮箱（找回密码用，要验证码）、语言、声音和特效、退出登录（原来的 /me/security 跳到这里）
 *   客服  /me/support  提交客服工单、和客服往来回复（同一时间只能有一个没结束的工单），见 components/SupportPanel.jsx
 *
 * 在牌桌上时不能进入（App 会自动跳回牌桌），所以这里不用考虑牌局状态。
 */
import { Fragment, useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useStore } from '../store.jsx';
import { api, AVATARS } from '../api.js';
import { Avatar } from '../components/common.jsx';
import { RechargeContent, ExchangeBox, copyText, TxLink, DEPOSIT_STATUS } from '../components/RechargePanel.jsx';
import WithdrawContent, { WITHDRAW_STATUS } from '../components/WithdrawPanel.jsx';
import { GAME_NAMES, GAME_ICON } from '../gameNames.js';
import { formatAmount, formatUsdt, refFromText, BEANS_PER_USDT } from '../../../shared/currency.js';
import { profileCooldownMs, vipPerks } from '../../../shared/vip.js';
import { CheckinPanel, TasksPanel } from '../components/DailyPanel.jsx';
import { confirmDialog, confirmLogout } from '../dialog.jsx';
import PasswordMeter from '../components/PasswordMeter.jsx';
import VipPanel from '../components/VipPanel.jsx';
import { VipChip, VipFrame } from '../components/VipBadge.jsx';
import SendCodeButton from '../components/SendCodeButton.jsx';
import { passwordProblem, PASSWORD_MIN } from '../../../shared/password.js';
import SupportPanel from '../components/SupportPanel.jsx';
import GuidePanel from '../components/GuidePanel.jsx';
import { T, dateLocale } from '../i18n.js';
import LangSelect from '../components/LangSelect.jsx';
import { SoundToggles } from '../components/TopBar.jsx';

const TABS = [
  { key: '', label: '👤 资料' },
  { key: 'wealth', label: '💎 财富' },
  { key: 'recharge', label: '💰 充值' },
  { key: 'withdraw', label: '💸 提现' },
  { key: 'vip', label: '👑 VIP' },
  { key: 'referral', label: '🤝 推荐' },
  { key: 'history', label: '📜 战绩' },
  { key: 'guide', label: '📘 说明' },
  { key: 'support', label: '🛟 客服' },
  { key: 'settings', label: '⚙️ 设置', dot: (u) => !u.emailVerified }, // 没绑定邮箱时标个小红点
];


const fmtTime = (ms) => (ms ? new Date(ms).toLocaleString(dateLocale(), { hour12: false }) : '-');
const signed = (n) => (n > 0 ? `+${formatAmount(n)}` : n < 0 ? `-${formatAmount(-n)}` : '0');

/** 资料：头像、昵称、账号信息、每日打卡、每日任务 */
function Overview() {
  const { user, setUser, notify } = useStore();
  const [nick, setNick] = useState(user.nickname);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setNick(user.nickname); }, [user.nickname]);

  // 昵称、头像各自 7 天只能改一次（VIP 更短）：算出下次可以改的时间（null 表示现在就能改）
  const now = Date.now();
  const gap = profileCooldownMs(user.vip || 0);
  const days = vipPerks(user.vip || 0).profileDays;
  const nextAt = (at) => (at && now < at + gap ? at + gap : null);
  const nickNext = nextAt(user.nickChangedAt);
  const avatarNext = nextAt(user.avatarChangedAt);

  const save = async (patch) => {
    const nickP = patch.nickname !== undefined;
    const ok = await confirmDialog({
      icon: patch.avatar !== undefined ? AVATARS[patch.avatar] : '✏️',
      title: nickP ? T('确定把昵称改为“{name}”吗？', { name: patch.nickname }) : T('确定更换头像吗？'),
      message: T(nickP ? '昵称每 {days} 天只能修改一次，改完后 {days} 天内不能再改。' : '头像每 {days} 天只能修改一次，改完后 {days} 天内不能再改。', { days }),
      okText: '确定修改',
    });
    if (!ok) return;
    setBusy(true);
    try {
      const r = await api('/me', { method: 'PATCH', body: patch });
      setUser(r.user);
      notify('已保存', 'success');
    } catch (e) {
      notify(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const nickTrim = nick.trim();

  return (
    <div className="me-grid">
      <section className="me-card">
        <h3>{T('✏️ 编辑资料')}</h3>
        <dl className="me-info">
          <dt>{T('账号')}</dt><dd>{user.username}</dd>
          <dt>{T('注册时间')}</dt><dd>{fmtTime(user.createdAt)}</dd>
        </dl>
        <label className="me-field">
          <span>{T('昵称')}</span>
          <div className="me-inline">
            <input value={nick} maxLength={12} disabled={!!nickNext} onChange={(e) => setNick(e.target.value)} placeholder={T('最多 12 个字')} />
            <button type="button" className="btn-primary" disabled={busy || !!nickNext || !nickTrim || nickTrim === user.nickname} onClick={() => save({ nickname: nickTrim })}>{T('保存')}</button>
          </div>
          <small className="me-limit">{nickNext ? T('昵称 {days} 天只能改一次，{time} 后可以再改', { days, time: fmtTime(nickNext) }) : T('昵称每 {days} 天可修改一次', { days })}</small>
        </label>
        <div className="me-field">
          <span>{T('头像')}</span>
          <div className="me-avatars">
            {AVATARS.slice(0, 12).map((a, i) => (
              <button key={a} type="button" className={i === user.avatar ? 'on' : ''} disabled={busy || (!!avatarNext && i !== user.avatar)} onClick={() => i !== user.avatar && save({ avatar: i })}>
                {a}
              </button>
            ))}
          </div>
          <small className="me-limit">{avatarNext ? T('头像 {days} 天只能换一次，{time} 后可以再换', { days, time: fmtTime(avatarNext) }) : T('每 {days} 天可更换一次头像', { days })}</small>
        </div>
      </section>

      <div className="me-stack">
        <section className="me-card"><CheckinPanel /></section>
        <section className="me-card"><TasksPanel /></section>
      </div>
    </div>
  );
}

/** 财富：双向兑换（余额在顶部信息条里）；下面是趣豆流水 / USDT 流水 */
function Wealth() {
  return (
    <div className="me-stack">
      <section className="me-card">
        <h3>{T('💱 趣豆 ⇄ USDT 兑换')} <small>{T('余额见上方')}</small></h3>
        <ExchangeBox showBalance={false} />
        <div className="me-sub">{T('1 USDT = {n} 趣豆，两个方向都可以兑换；换回 USDT 需要充值过，注册、打卡、任务送的趣豆不能换回', { n: formatAmount(BEANS_PER_USDT) })}</div>
      </section>
      <Ledger />
    </div>
  );
}

/** 趣豆流水的类型 → 文字 */
const COIN_KINDS = {
  game: '对局', register: '注册赠送', fee: '入座费（已取消）', checkin: '每日打卡', task: '每日任务', gift: '赠送', vip: 'VIP 升级礼包',
  admin: '客服调整', horn: '小喇叭', exchange: 'USDT 换趣豆', redeem: '换回 USDT', refund: '维护退回',
};
/** USDT 流水的类型 → 文字 */
const USDT_TYPES = { deposit: '充值', withdraw: '提现', commission: '推荐返佣', exchange: '换成趣豆', redeem: '趣豆换回' };
/** 筛选（和服务端 ledger.js 的 COIN_FILTERS / USDT_FILTERS 对应） */
const LEDGER_FILTERS = {
  coins: [['', '全部'], ['game', '对局'], ['welfare', '打卡 / 任务 / 赠送'], ['exchange', 'USDT 兑换'], ['fee', '入座费'], ['horn', '小喇叭'], ['admin', '客服调整']],
  usdt: [['', '全部'], ['deposit', '充值'], ['withdraw', '提现'], ['commission', '推荐返佣'], ['exchange', '趣豆兑换']],
};
const CHAIN_SHORT = { tron: 'TRC20', bsc: 'BEP20', eth: 'ERC20' };

/** 趣豆流水 / USDT 流水：切换、筛选、服务端分页 */
function Ledger() {
  const { user } = useStore();
  const [which, setWhich] = useState('coins');
  const [filter, setFilter] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const load = useCallback(() => {
    api(`/me/${which}?filter=${filter}&page=${page}`).then((d) => { setData({ ...d, which }); setErr(''); }).catch((e) => setErr(e.message));
  }, [which, filter, page]);
  // 余额变了（对局结算、兑换、到账）也刷新
  useEffect(() => { load(); }, [load, user.coins, user.usdt]);
  const pick = (w) => { setWhich(w); setFilter(''); setPage(1); setData(null); };

  const pages = data ? Math.max(1, Math.ceil(data.total / data.size)) : 1;
  const isCoins = which === 'coins';
  const fmt = (n) => (isCoins ? signed(n) : `${n > 0 ? '+' : n < 0 ? '-' : ''}${formatUsdt(Math.abs(n))}`);
  const list = data?.which === which ? data.list : [];

  return (
    <section className="me-card">
      <div className="me-history-head">
        <div className="me-seg">
          <button type="button" className={isCoins ? 'on' : ''} onClick={() => pick('coins')}>{T('🫘 趣豆流水')}</button>
          <button type="button" className={!isCoins ? 'on' : ''} onClick={() => pick('usdt')}>{T('₮ USDT 流水')}</button>
        </div>
        <select value={filter} onChange={(e) => { setFilter(e.target.value); setPage(1); }}>
          {LEDGER_FILTERS[which].map(([v, l]) => <option key={v} value={v}>{T(l)}</option>)}
        </select>
        <button type="button" className="btn-ghost dark" onClick={load}>{T('刷新')}</button>
      </div>
      <p className="me-sub">{T(isCoins
        ? '包括真人对局输赢（扣完服务费后的；人机对战不结算，不在这里）、打卡任务、兑换等所有趣豆变动；“余额”是变动后的趣豆，对局那一行不显示。'
        : '包括充值、提现、推荐返佣和趣豆兑换；提现失败或被拒绝会退回余额，不算支出。')}</p>
      {err && <div className="me-empty">{T(err)}</div>}
      {data && !err && (list.length === 0 ? <div className="me-empty">{T('暂无记录')}</div> : (
        <div className="me-table-wrap">
          <table className="me-table">
            <thead><tr><th>{T('时间')}</th><th>{T('类型')}</th><th>{T('说明')}</th><th>{isCoins ? T('趣豆') : 'USDT'}</th><th>{T('余额')}</th></tr></thead>
            <tbody>
              {list.map((e, i) => (
                <tr key={`${e.at}-${i}`}>
                  <td>{fmtTime(e.at)}</td>
                  <td>{T(isCoins ? COIN_KINDS[e.kind] || e.kind : USDT_TYPES[e.type] || e.type)}</td>
                  <td className="me-ledger-note">{isCoins ? <CoinNote e={e} /> : <UsdtNote e={e} />}</td>
                  <td className={e.delta > 0 ? 'gain' : e.delta < 0 ? 'loss' : 'muted'}>{fmt(e.delta)}</td>
                  <td className="muted">{e.balance == null ? '-' : isCoins ? formatAmount(e.balance) : formatUsdt(e.balance)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
      {data && pages > 1 && (
        <div className="me-pager">
          <button type="button" className="btn-ghost dark" disabled={page <= 1} onClick={() => setPage(1)}>{T('首页')}</button>
          <button type="button" className="btn-ghost dark" disabled={page <= 1} onClick={() => setPage(page - 1)}>{T('上一页')}</button>
          <span>{T('第 {page} / {pages} 页 · 共 {total} 条', { page, pages, total: data.total })}</span>
          <button type="button" className="btn-ghost dark" disabled={page >= pages} onClick={() => setPage(page + 1)}>{T('下一页')}</button>
          <button type="button" className="btn-ghost dark" disabled={page >= pages} onClick={() => setPage(pages)}>{T('末页')}</button>
        </div>
      )}
    </section>
  );
}

/** 趣豆流水的说明 */
function CoinNote({ e }) {
  if (e.kind === 'game') {
    return <>{GAME_ICON[e.game]} {GAME_NAMES[e.game] || e.game}{e.table ? ` · ${T(e.game === 'slots' ? '{n}号机' : '{n}号桌', { n: e.table })}` : ''} · <span className={`pill ${e.won ? 'green' : 'red'}`}>{T(e.won ? '胜' : '负')}</span>{e.rake ? <small className="muted"> · {T('服务费 {n}', { n: formatAmount(e.rake) })}</small> : null}</>;
  }
  if (e.kind === 'horn') return <>{T('小喇叭：')}{e.note}</>;
  return <>{e.note ? T(e.note) : '-'}</>;
}

/** USDT 流水的说明：充值 / 提现带网络、状态和交易链接 */
function UsdtNote({ e }) {
  if (e.type === 'deposit') {
    return (
      <>
        {e.amount} USDT · {CHAIN_SHORT[e.chain] || e.chain} ·{' '}
        <TxLink chain={e.chain} txHash={e.txHash}><span className={e.status === 'credited' ? '' : 'loss'}>{DEPOSIT_STATUS[e.status] || e.status}</span></TxLink>
      </>
    );
  }
  if (e.type === 'withdraw') {
    return (
      <>
        {T('提现 {units}（手续费 {fee}，到账 {net}）', { units: formatUsdt(e.units), fee: formatUsdt(e.fee), net: formatUsdt(e.net) })} · {CHAIN_SHORT[e.chain] || e.chain} ·{' '}
        <TxLink chain={e.chain} txHash={e.txHash}><span className={['failed', 'rejected', 'refused'].includes(e.status) ? 'loss' : ''}>{WITHDRAW_STATUS[e.status] || e.status}</span></TxLink>
      </>
    );
  }
  return <>{e.note ? T(e.note) : '-'}</>;
}

/** 分页：每页条数 */
const PAGE_SIZE = 20;

/**
 * 前端分页（战绩、返佣流水的数据一次全拿到，最多一两百条）。
 * resetKey 变化（比如切换游戏筛选）时回到第 1 页；数据变少时自动退到最后一页。
 * @returns {{rows:any[], pager:any}} rows 当前页的数据，pager 翻页条（只有 1 页时为 null）
 */
function usePaged(list, resetKey) {
  const [page, setPage] = useState(0);
  useEffect(() => { setPage(0); }, [resetKey]);
  const pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
  const p = Math.min(page, pages - 1);
  const rows = list.slice(p * PAGE_SIZE, (p + 1) * PAGE_SIZE);
  const pager = pages <= 1 ? null : (
    <div className="me-pager">
      <button type="button" className="btn-ghost dark" disabled={p === 0} onClick={() => setPage(0)}>{T('首页')}</button>
      <button type="button" className="btn-ghost dark" disabled={p === 0} onClick={() => setPage(p - 1)}>{T('上一页')}</button>
      <span>{T('第 {page} / {pages} 页 · 共 {total} 条', { page: p + 1, pages, total: list.length })}</span>
      <button type="button" className="btn-ghost dark" disabled={p >= pages - 1} onClick={() => setPage(p + 1)}>{T('下一页')}</button>
      <button type="button" className="btn-ghost dark" disabled={p >= pages - 1} onClick={() => setPage(pages - 1)}>{T('末页')}</button>
    </div>
  );
  return { rows, pager, offset: p * PAGE_SIZE };
}

/** 各游戏胜率（战绩页顶部） */
function GameStats() {
  const { user } = useStore();
  const stats = user.stats || {};
  const games = Object.keys(GAME_NAMES).filter((k) => stats[k]?.played);
  const total = games.reduce((a, k) => ({ played: a.played + stats[k].played, won: a.won + stats[k].won }), { played: 0, won: 0 });
  return (
      <section className="me-card">
        <h3>{T('🏆 各游戏战绩')} <small>{T('共 {n} 局，胜 {won} 局', { n: total.played, won: total.won })}{total.played ? T('，胜率 {n}%', { n: Math.round((total.won / total.played) * 100) }) : ''}</small></h3>
        {games.length === 0 ? <div className="me-empty">{T('还没有玩过游戏')}</div> : (
          <div className="me-stats">
            {games.map((k) => {
              const g = stats[k];
              const rate = Math.round((g.won / g.played) * 100);
              return (
                <div key={k} className="me-stat">
                  <span className="me-stat-name">{GAME_ICON[k]} {GAME_NAMES[k]}</span>
                  <b>{rate}%</b>
                  <span className="me-bar"><i style={{ width: `${rate}%` }} /></span>
                  <small>{T('胜 {won} / {n} 局', { won: g.won, n: g.played })}</small>
                </div>
              );
            })}
          </div>
        )}
      </section>
  );
}

/** 战绩：最近 100 局，每页 20 条 */
function History() {
  const [game, setGame] = useState('');
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const load = useCallback(() => {
    api(`/me/history${game ? `?game=${game}` : ''}`).then((d) => { setData(d); setErr(''); }).catch((e) => setErr(e.message));
  }, [game]);
  useEffect(() => { load(); }, [load]);

  const list = data?.list || [];
  const settled = list.filter((h) => !h.practice);
  const net = settled.reduce((a, h) => a + h.delta, 0);
  const played = Object.keys(GAME_NAMES).filter((k) => data?.stats?.[k]?.played);
  const { rows, pager, offset } = usePaged(list, game);

  return (
    <section className="me-card">
      <div className="me-history-head">
        <h3>{T('📜 历史战绩')}</h3>
        <select value={game} onChange={(e) => setGame(e.target.value)}>
          <option value="">{T('全部游戏')}</option>
          {played.map((k) => <option key={k} value={k}>{GAME_NAMES[k]}</option>)}
        </select>
        <button type="button" className="btn-ghost dark" onClick={load}>{T('刷新')}</button>
      </div>
      <p className="me-sub">{T('只保留最近 {n} 局。赢的局显示扣完服务费后的趣豆；人机对战不结算趣豆。', { n: data?.max || 100 })}</p>
      {err && <div className="me-empty">{T(err)}</div>}
      {data && (
        <>
          <div className="me-history-sum">
            <span>{T('{n} 局', { n: list.length })}</span>
            <span>{T('胜 {n}', { n: list.filter((h) => h.won).length })}</span>
            <span>{T('结算 {n} 局，净输赢', { n: settled.length })} <b className={net > 0 ? 'gain' : net < 0 ? 'loss' : ''}>{signed(net)}</b> {T('趣豆')}</span>
          </div>
          {list.length === 0 ? <div className="me-empty">{T('暂无记录')}</div> : (
            <div className="me-table-wrap">
              <table className="me-table">
                <thead><tr><th>{T('时间')}</th><th>{T('游戏')}</th><th>{T('结果')}</th><th>{T('趣豆')}</th></tr></thead>
                <tbody>
                  {rows.map((h, i) => (
                    <tr key={`${h.at}-${offset + i}`}>
                      <td>{fmtTime(h.at)}</td>
                      <td>{GAME_ICON[h.game]} {GAME_NAMES[h.game] || h.game}{h.table ? <small> · {T(h.game === 'slots' ? '{n}号机' : '{n}号桌', { n: h.table })}</small> : null}</td>
                      <td><span className={`pill ${h.won ? 'green' : 'red'}`}>{T(h.won ? '胜' : '负')}</span></td>
                      <td className={h.practice ? 'muted' : h.delta > 0 ? 'gain' : h.delta < 0 ? 'loss' : ''}>
                        {h.practice ? T('🤖 人机对战 · 不结算') : signed(h.delta)}
                        {h.rake ? <small className="muted"> {T('（服务费 {n}）', { n: formatAmount(h.rake) })}</small> : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {pager}
            </div>
          )}
        </>
      )}
    </section>
  );
}

/** 充值 */
function Recharge() {
  return (
    <section className="me-card me-recharge">
      <RechargeContent header={(info) => (
        <h3>{T('💰 USDT 充值')}</h3>
      )} />
    </section>
  );
}

/**
 * 推荐：专属推荐码 / 推荐链接（复制）、我的上级（只显示直接上级）、我的团队、返佣流水。
 * 直属伙伴充值时我得 6%（伙伴是钻石以上时按他的提现费率折算），二级伙伴（直属伙伴邀请来的）充值时我得 2%，返佣进 USDT 余额。
 */
function Referral() {
  const { notify, user } = useStore();
  const [info, setInfo] = useState(null);
  const [err, setErr] = useState('');
  const load = useCallback(() => {
    api('/me/referral').then((r) => { setInfo(r); setErr(''); }).catch((e) => setErr(e.message));
  }, []);
  // 余额变化（可能是收到返佣）时刷新
  useEffect(() => { load(); }, [load, user.usdt]);
  const { rows: logRows, pager: logPager, offset: logOffset } = usePaged(info?.log || [], 'log');

  if (err) return <section className="me-card"><div className="me-empty">{T(err)} <button type="button" className="btn-ghost dark" onClick={load}>{T('重试')}</button></div></section>;
  if (!info) return <section className="me-card"><div className="me-empty">{T('加载中…')}</div></section>;
  const link = `${window.location.origin}/login?ref=${info.code}`;
  const copy = async (text, what) => { if (await copyText(text)) notify(T(what), 'success'); };
  const [r1, r2] = info.rates;

  return (
    <div className="me-grid">
      <section className="me-card">
        <h3>{T('🎟️ 我的推荐码')}</h3>
        <div className="ref-code">
          <b>{info.code}</b>
          <button type="button" className="btn-primary" onClick={() => copy(info.code, '推荐码已复制')}>{T('复制推荐码')}</button>
        </div>
        <div className="ref-link">
          <code>{link}</code>
          <button type="button" className="btn-ghost dark" onClick={() => copy(link, '推荐链接已复制')}>{T('复制链接')}</button>
        </div>
        <ul className="ref-rules">
          <li>{T('朋友打开你的推荐链接注册，或注册时填你的推荐码，就成为你的直属伙伴。')}</li>
          <li>{T('直属伙伴每次 USDT 充值，你得到充值金额的 {r1}%；直属伙伴邀请来的二级伙伴充值，你得到 {r2}%。', { r1, r2 })}</li>
          {info.low && <li>{T('充值的伙伴 VIP 等级高、提现手续费更低时，返佣按他的提现费率折算：直属拿费率的 {a}%、二级拿 {b}%，例如费率 {fee}% 时为 {x}% / {y}%。', { a: info.split?.[0] ?? 60, b: info.split?.[1] ?? 20, fee: info.low.fee, x: info.low.rates[0], y: info.low.rates[1] })}</li>}
          <li>{T('返佣直接进你的 USDT 余额，可以在“充值”里兑换成趣豆。')}</li>
        </ul>
      </section>

      <section className="me-card">
        <h3>{T('🙋 我的上级')}</h3>
        {info.upline ? (
          <div className="ref-user"><Avatar id={info.upline.avatar} size={44} /><span>{info.upline.nickname}</span></div>
        ) : <div className="me-empty">{T('没有推荐人')}</div>}
        <h3 className="ref-earned-h">{T('累计返佣')}</h3>
        <div className="ref-earned">₮ {formatUsdt(info.earned)} <small>USDT</small></div>
      </section>

      <Team downlines={info.downlines} />

      <section className="me-card me-wide">
        <h3>{T('🧾 返佣流水')} <small>{T('共 {n} 条（保留最近 200 条）', { n: info.log.length })}</small></h3>
        {info.log.length === 0 ? <div className="me-empty">{T('还没有返佣')}</div> : (
          <table className="me-table">
            <thead><tr><th>{T('时间')}</th><th>{T('说明')}</th><th>{T('返佣')}</th></tr></thead>
            <tbody>
              {logRows.map((e, k) => (
                <tr key={`${e.at}-${logOffset + k}`}>
                  <td>{fmtTime(e.at)}</td>
                  <td>{T(refFromText(e))}{T('充值 {n} USDT，返佣 {rate}%', { n: formatUsdt(e.deposit), rate: e.rate ?? (e.level === 1 ? r1 : r2) })}</td>
                  <td className="gain">+{formatUsdt(e.amount)} USDT</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {logPager}
      </section>
    </div>
  );
}

/**
 * 我的团队：直属伙伴一行一个，点开显示他邀请来的二级伙伴；标题右侧“全部展开 / 全部收起”一键展开所有二级伙伴。
 * 二级伙伴只有服务端给的脱敏昵称，没有 ID，不能加好友、发私信。
 */
function Team({ downlines }) {
  const [open, setOpen] = useState(() => new Set());
  const toggle = (id) => setOpen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const total = downlines.reduce((n, d) => n + d.team.length, 0);
  /** 有二级伙伴的直属伙伴；都展开了按钮就变成“全部收起” */
  const withTeam = downlines.filter((d) => d.team.length);
  const allOpen = withTeam.length > 0 && withTeam.every((d) => open.has(d.id));
  const toggleAll = () => setOpen(allOpen ? new Set() : new Set(withTeam.map((d) => d.id)));
  return (
    <section className="me-card me-wide">
      <h3>{T('👥 我的团队')} <small>{T('直属伙伴 {a} 人 · 二级伙伴 {b} 人', { a: downlines.length, b: total })}</small>
        {total > 0 && <button type="button" className="btn-ghost dark ref-team-all" onClick={toggleAll}>{T(allOpen ? '全部收起' : '全部展开')}</button>}
      </h3>
      {downlines.length === 0 ? <div className="me-empty">{T('还没有伙伴，把推荐链接发给朋友吧')}</div> : (
        <table className="me-table ref-team">
          <thead><tr><th>{T('玩家')}</th><th>{T('注册时间')}</th><th>{T('为我贡献返佣')}</th></tr></thead>
          <tbody>
            {downlines.map((d) => {
              const on = open.has(d.id);
              return (
                <Fragment key={d.id}>
                  <tr className={d.team.length ? 'ref-team-row' : ''} onClick={d.team.length ? () => toggle(d.id) : undefined}>
                    <td>
                      <span className="ref-team-arrow">{d.team.length ? (on ? '▾' : '▸') : ''}</span>
                      <span className="ref-user small"><Avatar id={d.avatar} size={26} />{d.nickname}</span>
                      {d.team.length > 0 && <small className="ref-team-n">{T('二级伙伴 {n} 人', { n: d.team.length })}</small>}
                    </td>
                    <td>{fmtTime(d.createdAt)}</td>
                    <td className="gain">{d.contributed ? `₮ ${formatUsdt(d.contributed)}` : '-'}</td>
                  </tr>
                  {on && d.team.map((c, k) => (
                    <tr key={k} className="ref-team-sub">
                      <td><span className="ref-user small"><Avatar id={c.avatar} size={22} />{c.nickname}</span></td>
                      <td>{fmtTime(c.createdAt)}</td>
                      <td className="gain">{c.contributed ? `₮ ${formatUsdt(c.contributed)}` : '-'}</td>
                    </tr>
                  ))}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      )}
      {total > 0 && <p className="ref-team-tip">{T('二级伙伴只显示部分昵称，保护他们的隐私。')}</p>}
    </section>
  );
}

/** 安全：修改密码（绑定邮箱是 EmailCard） */
/** 绑定 / 更换邮箱：发验证码到新邮箱，填对才保存（忘记密码时验证码发到这个邮箱） */
function EmailCard() {
  const { user, setUser, notify } = useStore();
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [sentTo, setSentTo] = useState(''); // 验证码发到了哪个邮箱
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(!user.emailVerified);

  const send = async () => {
    setErr('');
    try {
      await api('/me/email/code', { method: 'POST', body: { email: email.trim() } });
      setSentTo(email.trim());
      notify(T('验证码已发送，10 分钟内有效（没收到请看看垃圾邮件）'), 'success');
      return true;
    } catch (e) {
      setErr(e.message);
      return false;
    }
  };
  const bind = async (e) => {
    e.preventDefault();
    setErr('');
    setBusy(true);
    try {
      const r = await api('/me/email', { method: 'POST', body: { email: sentTo || email.trim(), code: code.trim() } });
      setUser(r.user);
      setEmail(''); setCode(''); setSentTo(''); setEditing(false);
      notify(T('邮箱绑定成功'), 'success');
    } catch (e2) {
      setErr(e2.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="me-card">
      <h3>{T('✉️ 绑定邮箱')}</h3>
      <div className="me-email-now">
        {user.email ? (
          <>
            <span>✉️ {user.email}</span>
            {user.emailVerified ? <em className="ok">{T('已验证')}</em> : <em className="warn">{T('未验证')}</em>}
          </>
        ) : <span className="me-sub">{T('还没有绑定邮箱，忘记密码时将无法找回')}</span>}
        {user.emailVerified && !editing && <button type="button" className="btn-ghost dark" onClick={() => setEditing(true)}>{T('更换')}</button>}
      </div>
      {editing && (
        <form className="me-form" onSubmit={bind}>
          <input type="email" placeholder={user.email && !user.emailVerified ? T('验证 {email} 或填新邮箱', { email: user.email }) : T('邮箱地址')} value={email}
            maxLength={100} autoComplete="email" onChange={(e) => { setEmail(e.target.value); setSentTo(''); }} />
          <div className="me-code-row">
            <input placeholder={T('6 位验证码')} inputMode="numeric" maxLength={6} value={code} autoComplete="one-time-code" onChange={(e) => setCode(e.target.value)} />
            <SendCodeButton onSend={send} disabled={!email.trim()} />
          </div>
          {err && <div className="me-err">{T(err)}</div>}
          <button className="btn-primary" disabled={busy || !sentTo || code.trim().length !== 6}>{T(busy ? '提交中…' : '确认绑定')}</button>
        </form>
      )}
      <p className="me-sub">{T('邮箱用来找回密码（登录页点“忘记密码”，验证码会发到这里），充值到账、提现结果、密码修改等重要通知也会发到这个邮箱。')}</p>
    </section>
  );
}

/** 修改密码 + 绑定邮箱（在「设置」页里） */
function Security() {
  const { user, reauth, notify } = useStore();
  const [form, setForm] = useState({ old: '', next: '', again: '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  const submit = async (e) => {
    e.preventDefault();
    setErr('');
    const bad = passwordProblem(form.next, user.username);
    if (bad) return setErr(T('新{reason}', { reason: T(bad) }));
    if (form.next !== form.again) return setErr('两次输入的新密码不一样');
    if (form.next === form.old) return setErr('新密码不能和原密码一样');
    setBusy(true);
    try {
      const r = await api('/me/password', { method: 'POST', body: { oldPassword: form.old, newPassword: form.next } });
      reauth(r.token, r.user);
      setForm({ old: '', next: '', again: '' });
      notify(T('密码已修改，其他设备上的登录已失效'), 'success');
    } catch (e2) {
      setErr(e2.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <section className="me-card">
        <h3>{T('🔑 修改密码')}</h3>
        <form className="me-form" onSubmit={submit}>
          <input type="password" placeholder={T('原密码')} autoComplete="current-password" value={form.old} onChange={set('old')} />
          <input type="password" placeholder={T('新密码（至少 {n} 位）', { n: PASSWORD_MIN })} autoComplete="new-password" value={form.next} onChange={set('next')} />
          <PasswordMeter password={form.next} username={user.username} />
          <input type="password" placeholder={T('再输入一次新密码')} autoComplete="new-password" value={form.again} onChange={set('again')} />
          {err && <div className="me-err">{T(err)}</div>}
          <button className="btn-primary" disabled={busy || !form.old || !form.next || !form.again}>{T(busy ? '提交中…' : '确认修改')}</button>
        </form>
        <p className="me-sub">{T('修改后，其他设备（手机、其他浏览器）上的登录会立即失效，需要用新密码重新登录。')}</p>
      </section>
      <EmailCard />
    </>
  );
}

/** 顶部个人信息：头像、昵称、账号、邮箱状态（不显示 ID，免得从 ID 猜出平台人数）；趣豆、USDT、战绩（点了进对应的页） */
function Hero() {
  const { user } = useStore();
  const nav = useNavigate();
  const st = Object.values(user.stats || {}).reduce((a, x) => ({ played: a.played + (x?.played || 0), won: a.won + (x?.won || 0) }), { played: 0, won: 0 });
  return (
    <>
    <Link to="/" className="me-back">{T('← 返回大厅')}</Link>
    <header className="me-hero">
      <div className="me-hero-main">
        <VipFrame level={user.vip}><Avatar id={user.avatar} size={68} /></VipFrame>
        <div className="me-hero-info">
          <h2>{user.nickname} <Link to="/me/vip" className="me-hero-vip" title={T('查看 VIP 等级')}><VipChip level={user.vip || 0} showName />{!user.vip && <span className="vip-chip vip-normal">{T('VIP0 普通玩家')}</span>}</Link></h2>
          <div className="me-hero-sub">
            <span>{T('账号 {name}', { name: user.username })}</span>
            {user.emailVerified
              ? <em className="ok">{T('✉️ 邮箱已绑定')}</em>
              : <Link to="/me/settings" className="warn">{T('⚠️ 未绑定邮箱，去绑定')}</Link>}
          </div>
        </div>
      </div>
      <div className="me-hero-stats">
        <button type="button" onClick={() => nav('/me/wealth')}><span>{T('趣豆')}</span><b className="coins">🫘 {formatAmount(user.coins)}</b></button>
        <button type="button" onClick={() => nav('/me/wealth')}><span>USDT</span><b className="usdt">₮ {formatUsdt(user.usdt)}</b></button>
        <button type="button" onClick={() => nav('/me/history')}>
          <span>{T('战绩')}</span><b>{T('{n} 局', { n: st.played })}{st.played ? <small> · {T('胜率 {n}%', { n: Math.round((st.won / st.played) * 100) })}</small> : null}</b>
        </button>
      </div>
    </header>
    </>
  );
}

/** 设置：语言、音效 / 语音 / 特效（牌桌工具栏里也能开关） */
/** 设置：修改密码、绑定邮箱（原来的「安全」页）、语言、声音和特效、退出登录 */
function Settings() {
  const { logout } = useStore();
  return (
    <div className="me-grid">
    <Security />
    <section className="me-card me-settings">
      <h3>{T('🌐 语言')}</h3>
      <LangSelect />
      <p className="me-sub">{T('切换后页面会重新加载。')}</p>
      <h3>{T('🔊 声音和特效')}</h3>
      <div className="me-settings-sound"><SoundToggles /></div>
      <h3>{T('🚪 账号')}</h3>
      <button type="button" className="btn-ghost dark me-logout" onClick={() => confirmLogout(logout)}>{T('退出登录')}</button>
      <p className="me-sub">{T('退出后需要重新登录。')}</p>
    </section>
    </div>
  );
}

export default function Profile() {
  const { tab = '' } = useParams();
  const nav = useNavigate();
  const { user } = useStore();
  const tabs = TABS;
  const key = tab === 'security' ? 'settings' : tab; // 「安全」并进了「设置」，旧链接照样能打开
  const cur = tabs.find((t) => t.key === key) ? key : '';
  return (
    <div className="me-page">
      <Hero />
      <nav className="me-tabs">
        {tabs.map((t) => (
          <button key={t.key} type="button" className={cur === t.key ? 'on' : ''} onClick={() => nav(t.key ? `/me/${t.key}` : '/me')}>
            {T(t.label)}{t.dot?.(user) && <i className="me-tab-dot" title={T('还没有绑定邮箱')} />}
          </button>
        ))}
      </nav>
      <div className="me-body">
        {cur === '' && <Overview />}
        {cur === 'vip' && <VipPanel />}
        {cur === 'wealth' && <Wealth />}
        {cur === 'history' && <div className="me-stack"><GameStats /><History /></div>}
        {cur === 'recharge' && <Recharge />}
        {cur === 'withdraw' && <section className="me-card me-recharge"><h3>{T('💸 USDT 提现')}</h3><WithdrawContent /></section>}
        {cur === 'referral' && <Referral />}
        {cur === 'guide' && <GuidePanel />}
        {cur === 'support' && <SupportPanel />}
        {cur === 'settings' && <Settings />}
      </div>
    </div>
  );
}
