/**
 * @file USDT 提现（个人中心“提现”页）
 *
 *   USDT 余额
 *   [TRON] [BSC] [ETH]      选择网络
 *   收款地址 […………]
 *   提现数量 [……] [全部]    手续费 5%，实际到账 xx USDT（费率按 VIP 段位，后台可改）
 *   登录密码 [……]
 *   邮箱验证码 [……] [发送验证码]   填好网络、地址、数量才能发；邮件里写明这三项，验证码只对这一笔有效，
 *                                   发码后改了其中任何一项要重新获取。没绑定邮箱时整块换成“先绑定邮箱”的提示
 *   [提 现]
 *   注意事项
 *   提现记录（时间、网络、扣除 / 到账、状态、交易哈希）
 *
 * 提交后服务端先扣余额，再交给 gwallet 转账；到账、失败（余额退回）都会推送 'withdraw' 事件，这里据此刷新记录。
 */
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useStore } from '../store.jsx';
import { api } from '../api.js';
import { TxLink } from './RechargePanel.jsx';
import { confirmDialog } from '../dialog.jsx';
import SendCodeButton from './SendCodeButton.jsx';
import { validateAddress } from '../../../shared/address.js';
import { formatUsdt, usdtToUnits, withdrawFee, USDT_UNIT } from '../../../shared/currency.js';
import { T, dateLocale } from '../i18n.js';

/** 提现状态 → 文字 */
const STATUS = {
  audit: T('平台审核中'),
  submitting: T('提交中'),
  review: T('审核中'),
  pending: T('排队转账中'),
  sending: T('链上确认中'),
  manual: T('核实中'),
  done: T('已到账'),
  failed: T('失败，已退回'),
  rejected: T('被拒绝，已退回'),
  refused: T('未受理，已退回'),
};
const ADDR_HINT = { tron: T('T 开头的 TRON 地址'), bsc: T('0x 开头的 BSC 地址'), eth: T('0x 开头的以太坊地址') };

export default function WithdrawContent() {
  const { user, setUser, notify, lastWithdraw } = useStore();
  const [info, setInfo] = useState(null); // { enabled, feePct, min, max, chains, history }
  const [err, setErr] = useState('');
  const [chain, setChain] = useState('tron');
  const [to, setTo] = useState('');
  const [toBlurred, setToBlurred] = useState(false); // 地址框失去过焦点：之后输入时实时提示
  const [val, setVal] = useState('');
  const [pwd, setPwd] = useState('');
  const [code, setCode] = useState('');
  const [sentTo, setSentTo] = useState(''); // 验证码发到的邮箱（打码）
  const [sentFor, setSentFor] = useState(''); // 验证码对应的提现（网络|地址|数量），改了要重新获取
  const [busy, setBusy] = useState(false);
  const nav = useNavigate();

  const load = useCallback(() => {
    api('/me/withdrawals').then((r) => { setInfo(r); setErr(''); }).catch((e) => setErr(e.message));
  }, []);
  useEffect(() => { load(); }, [load, lastWithdraw]);
  // 只显示后台开放的网络：选中的网络没开放时（默认 TRON 被关掉）换成第一个
  useEffect(() => {
    if (info?.chains?.length && !info.chains.some((c) => c.chain === chain)) setChain(info.chains[0].chain);
  }, [info, chain]);

  const balance = user?.usdt || 0;
  const units = val.trim() ? usdtToUnits(val.trim()) : null;
  const { fee, net } = units && info ? withdrawFee(units, info.feePct) : { fee: 0, net: 0 };
  let problem = '';
  if (info && val.trim()) {
    if (units == null || units <= 0) problem = T('请输入正确的数量，最多 3 位小数');
    else if (units < info.min * USDT_UNIT) problem = T('单笔最少 {n} USDT', { n: info.min });
    else if (units > info.max * USDT_UNIT) problem = T('单笔最多 {n} USDT', { n: info.max });
    else if (units > balance) problem = T('USDT 余额不足');
  }
  // 收款地址校验（和服务端同一套：格式 + TRON 校验和 / EIP-55 大小写）。还在输入时不急着报错，
  // 输够长度或者离开输入框后再提示
  const addrErr = to ? validateAddress(chain, to) : null;
  const addrFull = to.length >= (to.startsWith('0x') ? 42 : 34);
  const showAddrErr = addrErr && (toBlurred || addrFull);
  const formOk = info?.enabled && units && !problem && to && !addrErr;
  const curFor = `${chain}|${to}|${val.trim()}`;
  const stale = !!sentFor && sentFor !== curFor; // 发码后改了网络、地址或数量
  const canSubmit = formOk && user?.emailVerified && pwd && code.trim() && !stale && !busy;

  /** 发提现验证码到绑定的邮箱（带上这笔提现的网络、地址、数量，邮件里会写明） */
  const sendCode = async () => {
    try {
      const r = await api('/me/withdraw/code', { method: 'POST', body: { chain, to: to.trim(), usdt: val.trim() } });
      setSentTo(r.email || '');
      setSentFor(curFor);
      setCode('');
      notify(T('验证码已发送到 {email}，10 分钟内有效（没收到请看看垃圾邮件）', { email: r.email }), 'success');
      return true;
    } catch (e) {
      notify(e.message, 'error');
      return false;
    }
  };

  const submit = async () => {
    if (!canSubmit) return;
    const ok = await confirmDialog({
      icon: '💸', title: '确认提现？', okText: '确认提现',
      message: T('网络：{chain}\n收款地址：{to}\n扣除余额：{units} USDT\n手续费：{fee} USDT\n实际到账：{net} USDT\n\n请仔细核对地址，转出后无法追回。', { chain: chain.toUpperCase(), to: to.trim(), units: formatUsdt(units), fee: formatUsdt(fee), net: formatUsdt(net) }),
    });
    if (!ok) return;
    setBusy(true);
    try {
      const r = await api('/me/withdraw', { method: 'POST', body: { chain, to: to.trim(), usdt: val.trim(), password: pwd, code: code.trim() } });
      setUser(r.user);
      setVal('');
      setPwd('');
      setCode('');
      setSentTo('');
      setSentFor('');
      const st = r.withdrawal.status;
      if (st === 'refused') notify(r.withdrawal.reason ? T('提现未受理（{reason}），余额已退回', { reason: T(r.withdrawal.reason) }) : T('提现未受理，余额已退回'), 'error');
      else notify(T(st === 'audit' || st === 'review' ? '提现已提交，需要平台审核，通过后出款' : '提现已提交，到账后会通知你'), 'success');
      load();
    } catch (e) {
      notify(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  if (err) return <div className="recharge-empty">{err} <button type="button" className="btn-ghost dark" onClick={load}>{T('重试')}</button></div>;
  if (!info) return <div className="recharge-empty">{T('加载中…')}</div>;

  return (
    // pay-cols：个人中心提现页宽屏时左右两栏（左边提现表单，右边提现记录）；弹窗里是一栏
    <div className="withdraw pay-cols">
      <div className="pay-main">
      <div className="exchange-bal">
        <span>{T('可提现 USDT 余额')}</span>
        <b>₮ {formatUsdt(balance)}</b>
        <small>{T('手续费 {n}%', { n: info.feePct })}</small>
      </div>
      {!info.enabled ? <div className="recharge-empty">{T('提现暂未开放')}</div> : !user?.emailVerified ? (
        // 没绑定邮箱：提现要邮箱验证码，先去“设置”页绑定
        <div className="withdraw-need-email">
          <p>{T('🔒 为了资金安全，提现需要邮箱验证码。')}<br />{T('你还没有绑定邮箱，请先绑定邮箱。')}</p>
          <button type="button" className="btn-primary" onClick={() => nav('/me/settings')}>{T('去绑定邮箱')}</button>
        </div>
      ) : (
        <>
          <div className="recharge-label">{T('提现网络')}</div>
          <div className="recharge-chains">
            {info.chains.map((c) => (
              <button key={c.chain} type="button" className={c.chain === chain ? 'on' : ''} onClick={() => setChain(c.chain)}>{c.name}</button>
            ))}
          </div>
          <label className="withdraw-field">
            <span>{T('收款地址')}</span>
            <input value={to} placeholder={ADDR_HINT[chain]} spellCheck={false} autoComplete="off"
              className={showAddrErr ? 'bad' : to && !addrErr ? 'good' : ''}
              onBlur={() => setToBlurred(true)} onChange={(e) => setTo(e.target.value.trim())} />
          </label>
          {to && (showAddrErr || !addrErr) && (
            <div className={`withdraw-addr-hint ${addrErr ? 'bad' : 'ok'}`}>{addrErr ? T(addrErr) : T('✓ 地址格式和校验位正确')}</div>
          )}
          <label className="withdraw-field">
            <span>{T('提现数量')}</span>
            <div className="exchange-row">
              <input inputMode="decimal" placeholder={`${info.min} ~ ${info.max} USDT`} value={val} disabled={busy}
                onChange={(e) => setVal(e.target.value.replace(/[^\d.]/g, ''))} />
              <button type="button" className="btn-ghost dark" disabled={!balance || busy}
                onClick={() => setVal(formatUsdt(Math.min(balance, info.max * USDT_UNIT)).replace(/,/g, ''))}>{T('全部')}</button>
            </div>
          </label>
          <div className={`exchange-hint ${problem ? 'bad' : ''}`}>
            {problem || (units ? <>{T('手续费 {fee} USDT，实际到账', { fee: formatUsdt(fee) })} <b>{formatUsdt(net)} USDT</b></> : T('手续费 {n}%：提现 100 USDT，到账 {net} USDT', { n: info.feePct, net: 100 - info.feePct }))}
          </div>
          <label className="withdraw-field">
            <span>{T('登录密码')}</span>
            <input type="password" value={pwd} autoComplete="current-password" placeholder={T('为了账户安全，请输入登录密码')}
              onChange={(e) => setPwd(e.target.value)} />
          </label>
          <label className="withdraw-field">
            <span>{T('邮箱验证码')} <small className="withdraw-code-to">{T('发送到 {email}', { email: sentTo || user.email })}</small></span>
            <div className="me-code-row">
              <input placeholder={T('6 位验证码')} inputMode="numeric" maxLength={6} value={code} autoComplete="one-time-code"
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} onKeyDown={(e) => e.key === 'Enter' && submit()} />
              <SendCodeButton onSend={sendCode} disabled={!formOk} />
            </div>
          </label>
          <div className={`exchange-hint ${stale ? 'bad' : ''}`}>
            {T(stale ? '网络、地址或数量和获取验证码时不一样了，请重新获取验证码'
              : sentFor ? '邮件里写明了这笔提现的网络、地址和数量，请核对后再填验证码' : '先填好网络、地址和数量再获取验证码，邮件里会写明这笔提现的信息')}
          </div>
          <button type="button" className="btn-primary withdraw-go" disabled={!canSubmit} onClick={submit}>{T(busy ? '提交中…' : '提 现')}</button>
          <ul className="recharge-tips">
            <li>{T('只提现 USDT，到 {chain} 网络。地址和网络填错会导致资产丢失，转出后无法追回。', { chain: info.chains.find((c) => c.chain === chain)?.name })}</li>
            <li>{T('手续费 {n}%，从提现数量里扣：提现 100 USDT，余额扣 100，到账 {net}。单笔 {min} ~ {max} USDT。VIP 等级越高，手续费越低、单笔上限越高。', { n: info.feePct, net: 100 - info.feePct, min: info.min, max: info.max })}</li>
            <li>{T('只能提现 USDT 余额（充值、推荐返佣、趣豆换回的 USDT）；趣豆要先在个人中心「财富」页换成 USDT（注册、打卡、任务送的趣豆不能换）。金额较大时需要人工审核；提现失败或被拒绝会自动退回余额。')}</li>
          </ul>
        </>
      )}
      </div>

      <div className="pay-side">
      <div className="recharge-label">{T('提现记录')}</div>
      {info.history.length === 0 ? <div className="recharge-none">{T('还没有提现记录')}</div> : (
        <table className="recharge-history">
          <tbody>
            {info.history.map((w) => (
              <tr key={w.requestId}>
                <td>{new Date(w.at).toLocaleString(dateLocale(), { hour12: false })}</td>
                <td>{w.chain.toUpperCase()}</td>
                <td>{T('扣 {units} · 到账 {net}', { units: formatUsdt(w.units), net: formatUsdt(w.net) })}</td>
                <td className={w.status === 'done' ? 'ok' : ['failed', 'rejected', 'refused'].includes(w.status) ? 'bad' : ''} title={w.reason || ''}>
                  <TxLink chain={w.chain} txHash={w.txHash}>{STATUS[w.status] || T(w.status)}</TxLink>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      </div>
    </div>
  );
}

/** 提现状态文字（财富页的 USDT 流水也用） */
export { STATUS as WITHDRAW_STATUS };
