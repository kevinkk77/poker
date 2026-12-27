/**
 * @file USDT 充值：RechargeContent（个人中心“充值”页和弹窗共用）+ RechargePanel（牌桌上用的弹窗）
 *
 *   ┌─────────────────────────────────┐
 *   │ 充值趣豆   1 USDT = 1000 趣豆   ✕ │
 *   │ [TRON] [BSC] [ETH]  选择链        │
 *   │ 充值地址二维码                     │
 *   │ 充值地址  0x…   [复制]            │
 *   │ 注意事项                          │
 *   │ 最近充值记录                      │
 *   └─────────────────────────────────┘
 *
 * 充值地址由服务端向 gwallet 申请（每个用户固定）。链上确认后服务端把 USDT 加到用户的 USDT 余额，
 * 推送 'recharge' 事件，这里收到后刷新记录。
 * ExchangeBox（趣豆和 USDT 双向兑换，1 USDT = 1000 趣豆）放在个人中心“财富”页的“我的财富”里，充值页不再显示。
 */
import { useCallback, useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { useStore } from '../store.jsx';
import { api } from '../api.js';
import { formatAmount, formatUsdt, usdtToUnits, unitsToBeans, beansToUnits, BEANS_PER_USDT, DEPOSIT_MIN_USDT } from '../../../shared/currency.js';
import { withdrawFeeOf } from '../../../shared/vip.js';
import { T, dateLocale } from '../i18n.js';

/** 充值记录状态 → 文字 */
const STATUS = {
  credited: T('已到账'),
  unsupported_token: T('币种不支持，请联系客服'),
  unsupported_chain: T('链不支持，请联系客服'),
  unknown_user: T('未入账，请联系客服'),
  bad_amount: T('未入账，请联系客服'),
  below_min: T('低于 {n} USDT，未入账', { n: DEPOSIT_MIN_USDT }),
  ignored: T('已人工处理，未入账（详情请联系客服）'),
};

/** 各链的区块浏览器交易页（充值、提现记录里点状态打开） */
export const EXPLORER = { tron: 'https://tronscan.org/#/transaction/', bsc: 'https://bscscan.com/tx/', eth: 'https://etherscan.io/tx/' };

/** 交易链接：有交易哈希时把内容包成区块浏览器链接 */
export function TxLink({ chain, txHash, children }) {
  if (!txHash || !EXPLORER[chain]) return children;
  return <a href={EXPLORER[chain] + txHash} target="_blank" rel="noopener noreferrer" title={T('在区块浏览器中查看')}>{children} ↗</a>;
}

/** USDT 金额显示：最多 6 位小数，去掉末尾的 0（BSC 上有 18 位小数） */
const fmtUsdt = (a) => {
  const [int, frac = ''] = String(a).split('.');
  const f = frac.slice(0, 6).replace(/0+$/, '');
  return f ? `${int}.${f}` : int;
};

/**
 * 地址二维码。内容就是纯地址：各家钱包都能识别，扫码后再在钱包里选 USDT 和网络。
 * @param {{text:string}} props
 */
function QrCode({ text }) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    let alive = true;
    setSrc('');
    QRCode.toDataURL(text, { margin: 1, width: 360, errorCorrectionLevel: 'M' })
      .then((url) => alive && setSrc(url))
      .catch(() => {});
    return () => { alive = false; };
  }, [text]);
  return <div className="recharge-qr">{src ? <img src={src} alt={T('充值地址二维码 {addr}', { addr: text })} /> : null}</div>;
}

/** 复制到剪贴板（不支持 Clipboard API 的环境退回到 execCommand） */
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}

/**
 * 趣豆和 USDT 双向兑换（1 USDT = 1000 趣豆）。上面两个标签切换方向：
 *   - USDT → 趣豆：输入 USDT（最多 3 位小数），实时显示能换多少趣豆
 *   - 趣豆 → USDT：输入趣豆（整数），实时显示能换多少 USDT（换回的 USDT 可以提现）。
 *     只有充值到账过的玩家能换，而且只能换“充值换来的 + 牌局里赢来的”（user.redeemable），注册、打卡、任务送的不能换
 * “全部”填入对应的全部余额。
 */
export function ExchangeBox({ showBalance = true }) {
  const { user, setUser, notify } = useStore();
  const [dir, setDir] = useState('beans'); // beans：USDT → 趣豆；usdt：趣豆 → USDT
  const [val, setVal] = useState('');
  const [busy, setBusy] = useState(false);
  const toUsdt = dir === 'usdt';
  // 换回 USDT 时能用的只有 redeemable（服务端算好：没充值过为 0，送的趣豆不算）
  const balance = toUsdt ? user?.redeemable || 0 : user?.usdt || 0;
  const gifted = Math.min(user?.coins || 0, user?.bonus || 0); // 余额里送的趣豆
  const v = val.trim();
  // 输入的数量：USDT 方向是 0.001 USDT 单位，趣豆方向是趣豆个数
  const amount = !v ? null : toUsdt ? (/^\d{1,12}$/.test(v) ? Number(v) : null) : usdtToUnits(v);
  const gain = amount == null ? 0 : toUsdt ? beansToUnits(amount) : unitsToBeans(amount);
  const bad = v !== '' && (amount == null || amount <= 0 || amount > balance || gain <= 0);
  const switchDir = (d) => { setDir(d); setVal(''); };
  const go = async () => {
    if (!amount || bad) return;
    setBusy(true);
    try {
      const r = toUsdt
        ? await api('/me/exchange/usdt', { method: 'POST', body: { beans: amount } })
        : await api('/me/exchange', { method: 'POST', body: { usdt: v } });
      setUser(r.user);
      setVal('');
      notify(toUsdt
        ? T('兑换成功：{beans} 趣豆 → +{usdt} USDT', { beans: formatAmount(r.beans), usdt: formatUsdt(r.units) })
        : T('兑换成功：{usdt} USDT → +{beans} 趣豆', { beans: formatAmount(r.beans), usdt: formatUsdt(r.units) }), 'success');
    } catch (e) {
      notify(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const unit = toUsdt ? T('趣豆') : 'USDT';
  let hint;
  if (toUsdt && !user?.recharged) hint = T('充值到账过的玩家才能把趣豆换回 USDT');
  else if (!balance) hint = T(toUsdt ? '没有能换回的趣豆：注册、打卡、任务送的趣豆不能换回 USDT' : '充值的 USDT 会先进入这里，再由你兑换成趣豆');
  else if (bad) {
    if (amount > balance) hint = toUsdt ? T('最多能换回 {n} 趣豆', { n: formatAmount(balance) }) : T('USDT余额不足');
    else if (amount && gain <= 0) hint = T('兑换数量太少');
    else hint = T(toUsdt ? '请输入整数' : '请输入正确的数量，最多 3 位小数');
  } else if (amount) hint = toUsdt ? T('可兑换 {n} USDT（可以提现）', { n: formatUsdt(gain) }) : T('可兑换 {n} 趣豆', { n: formatAmount(gain) });
  else hint = toUsdt
    ? T('能换回 {n} 趣豆', { n: formatAmount(balance) }) + (gifted ? T('（另有 {n} 是注册、打卡、任务送的，不能换回）', { n: formatAmount(gifted) }) : '') + T('，{rate} 趣豆 = 1 USDT', { rate: formatAmount(BEANS_PER_USDT) })
    : T('输入要兑换的 USDT，1 USDT = {rate} 趣豆', { rate: formatAmount(BEANS_PER_USDT) });
  return (
    <div className="exchange-box">
      <div className="exchange-dir" role="tablist">
        <button type="button" role="tab" aria-selected={!toUsdt} className={toUsdt ? '' : 'on'} onClick={() => switchDir('beans')}>{T('USDT → 趣豆')}</button>
        <button type="button" role="tab" aria-selected={toUsdt} className={toUsdt ? 'on' : ''} onClick={() => switchDir('usdt')}>{T('趣豆 → USDT')}</button>
      </div>
      {showBalance && <div className="exchange-bal">
        <span>{T(toUsdt ? '能换回的趣豆' : 'USDT 余额')}</span>
        <b>{toUsdt ? `🫘 ${formatAmount(balance)}` : `₮ ${formatUsdt(balance)}`}</b>
        <small>{T('1 USDT = {n} 趣豆', { n: formatAmount(BEANS_PER_USDT) })}</small>
      </div>}
      <div className="exchange-row">
        <input
          inputMode={toUsdt ? 'numeric' : 'decimal'} placeholder={T('兑换数量（{unit}）', { unit })} value={val} disabled={!balance || busy}
          onChange={(e) => setVal(e.target.value.replace(toUsdt ? /[^\d]/g : /[^\d.]/g, ''))}
          onKeyDown={(e) => e.key === 'Enter' && go()}
        />
        <button type="button" className="btn-ghost dark" disabled={!balance || busy}
          onClick={() => setVal(toUsdt ? String(balance) : formatUsdt(balance).replace(/,/g, ''))}>{T('全部')}</button>
        <button type="button" className="btn-primary" disabled={!amount || bad || busy} onClick={go}>{T('兑换')}</button>
      </div>
      <div className={`exchange-hint ${bad ? 'bad' : ''}`}>{hint}</div>
    </div>
  );
}

/**
 * 充值内容（链选择、地址二维码、注意事项、充值记录）。弹窗和个人中心的“充值”页共用。
 * @param {{header?: (info:object|null) => any}} props header：在顶部额外渲染的内容（弹窗标题栏）
 */
export function RechargeContent({ header }) {
  const { notify, lastRecharge, lobby, user } = useStore();
  const [info, setInfo] = useState(null); // 服务端返回的 { enabled, rate, chains, history }
  const [err, setErr] = useState('');
  const [chain, setChain] = useState('tron');

  const load = useCallback(() => {
    api('/recharge').then((r) => { setInfo(r); setErr(''); }).catch((e) => setErr(e.message));
  }, []);
  useEffect(() => { load(); }, [load, lastRecharge]);
  // 只显示后台开放的网络：选中的网络没开放时（默认 TRON 被关掉）换成第一个
  useEffect(() => {
    if (info?.chains?.length && !info.chains.some((c) => c.chain === chain)) setChain(info.chains[0].chain);
  }, [info, chain]);

  const cur = info?.chains?.find((c) => c.chain === chain);
  const evmBoth = ['bsc', 'eth'].every((k) => info?.chains?.some((c) => c.chain === k));
  const copy = async () => {
    if (cur?.address && await copyText(cur.address)) notify(T('地址已复制'), 'success');
  };

  return (
    <>
      {header?.(info)}
      {!info && !err && <div className="recharge-empty">{T('加载中…')}</div>}
      {err && <div className="recharge-empty">{err} <button type="button" className="btn-ghost dark" onClick={load}>{T('重试')}</button></div>}
      {info && !info.enabled && <div className="recharge-empty">{T('充值暂未开放')}</div>}

      {info?.enabled && (
        // pay-cols：个人中心充值页宽屏时左右两栏（左边地址和说明，右边充值记录）；弹窗里是一栏
        <div className="pay-cols">
          <div className="pay-main">
          <div className="recharge-chains">
            {info.chains.map((c) => (
              <button key={c.chain} type="button" className={c.chain === chain ? 'on' : ''} onClick={() => setChain(c.chain)}>
                {c.name}
              </button>
            ))}
          </div>
          <div className="recharge-label">{T('你的 {chain} USDT 充值地址', { chain: cur?.name })}</div>
          {cur?.address && <QrCode text={cur.address} />}
          <div className="recharge-addr">
            <code>{cur?.address || '—'}</code>
            <button type="button" className="btn-primary" onClick={copy} disabled={!cur?.address}>{T('复制')}</button>
          </div>
          <ul className="recharge-tips">
            <li>{T('只能转 USDT，并且必须走 {chain} 网络。转其他币种（包括 USDC、{coin}）或走错网络都不会到账。', { chain: cur?.name, coin: chain === 'tron' ? 'TRX' : chain === 'bsc' ? 'BNB' : 'ETH' })}</li>
            <li><b>{T('最低充值 {n} USDT', { n: DEPOSIT_MIN_USDT })}</b>{T('，单笔少于 {n} USDT 的充值不会入账。', { n: DEPOSIT_MIN_USDT })}</li>
            {chain !== 'tron' && evmBoth && <li>{T('ETH 和 BSC 是同一个地址，但两条链分开到账，请确认转账时选的网络。')}</li>}
            <li>{T('到账时间：{time}。到账后进入 USDT 余额（不足 0.001 USDT 的零头舍去），在个人中心「财富」页按 1 USDT = {rate} 趣豆兑换成趣豆。', { time: T(cur?.confirm || ''), rate: formatAmount(info.rate) })}</li>
            <li>{T('USDT 余额可以在个人中心「提现」页提到自己的钱包（你的提现手续费 {n}%，VIP 等级越高越低）；充值过的玩家还能在个人中心「财富」页把充值换来的、牌局里赢来的趣豆按 1000 趣豆 = 1 USDT 换回 USDT 再提现（注册、打卡、任务送的不能换回）。', { n: withdrawFeeOf(user?.vip || 0, lobby?.withdrawFees) })}</li>
          </ul>
          </div>

          <div className="pay-side">
          <div className="recharge-label">{T('充值记录')}</div>
          {info.history.length === 0 ? (
            <div className="recharge-none">{T('还没有充值记录')}</div>
          ) : (
            <table className="recharge-history">
              <tbody>
                {info.history.map((d) => (
                  <tr key={d.depositId}>
                    <td>{new Date(d.at).toLocaleString(dateLocale(), { hour12: false })}</td>
                    <td>{d.chain.toUpperCase()}</td>
                    <td>{fmtUsdt(d.amount)} {d.token}</td>
                    <td className={d.status === 'credited' ? 'ok' : 'bad'}>
                      <TxLink chain={d.chain} txHash={d.status === 'credited' ? d.txHash : null}>{STATUS[d.status] || T(d.status)}</TxLink>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          </div>
        </div>
      )}
    </>
  );
}

/** 充值弹窗（在牌桌上时用；大厅里点充值会进个人中心的充值页） */
export default function RechargePanel() {
  const { setRechargeOpen } = useStore();
  const close = () => setRechargeOpen(false);
  // Esc 关闭
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && setRechargeOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setRechargeOpen]);

  return (
    <div className="modal-mask" onClick={close}>
      <div className="modal recharge" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={T('USDT 充值')}>
        <RechargeContent header={(info) => (
          <div className="modal-head">
            <b>{T('💰 USDT 充值')}</b>
            {info?.enabled && <span className="recharge-rate">{T('1 USDT = {n} 趣豆', { n: formatAmount(info.rate) })}</span>}
            <button type="button" className="modal-x" onClick={close} aria-label={T('关闭')}>✕</button>
          </div>
        )} />
      </div>
    </div>
  );
}

/** 充值状态文字（财富页的 USDT 流水也用） */
export { STATUS as DEPOSIT_STATUS };
