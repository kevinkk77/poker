/**
 * @file 个人中心资料页的两个小版块：每日打卡（CheckinPanel）、每日任务（TasksPanel）
 *
 *   📅 每日打卡                          已连续打卡 3 天
 *   [第1天][第2天][第3天][今天][第5天][第6天][第7天]
 *   [            打卡 +180            ]
 *
 *   🎯 每日任务
 *   和真人玩 3 局     ▮▮▯ 2/3   +100  [未完成]
 *   和真人对局赢 1 局  ▮▮▮ 1/1   +100  [领取]
 *
 * 规则和数额在 shared/daily.js（服务端同一份）。打卡和领取任务奖励都要先绑定邮箱（防小号刷豆）。
 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useStore } from '../store.jsx';
import { api } from '../api.js';
import { formatAmount } from '../../../shared/currency.js';
import { CHECKIN_REWARDS, checkinState, taskProgress } from '../../../shared/daily.js';
import { vipCheckinReward } from '../../../shared/vip.js';
import { T } from '../i18n.js';

/** 发请求领奖励：成功后刷新用户信息并提示；busy 是正在请求的那一项的 key */
function useClaim() {
  const { setUser, notify } = useStore();
  const [busy, setBusy] = useState('');
  const post = async (key, path, body, okText) => {
    setBusy(key);
    try {
      const r = await api(path, { method: 'POST', body });
      setUser(r.user);
      notify(okText(r), 'success');
    } catch (e) {
      notify(e.message, 'error');
    } finally {
      setBusy('');
    }
  };
  return { busy, post };
}

/** 没绑定邮箱时的提示条 */
function EmailTip({ what }) {
  return (
    <div className="daily-tip">
      🔒 {T('{what}需要先绑定邮箱', { what: T(what) })}
      <Link to="/me/settings">{T('去绑定')}</Link>
    </div>
  );
}

/** 每日打卡：7 天递增奖励 + 打卡按钮 */
export function CheckinPanel() {
  const { user } = useStore();
  const { busy, post } = useClaim();
  const ck = checkinState(user);
  // 这一轮 7 天里已经打了几天（今天打了算在内）；今天这一格的位置
  const filled = ck.done ? ((ck.streak - 1) % 7) + 1 : (ck.next - 1) % 7;
  const todayIdx = ck.done ? filled - 1 : filled;
  const doCheckin = () => post('checkin', '/checkin', undefined, (r) => T('打卡成功，连续 {n} 天，领取 {amount} 趣豆', { n: r.streak, amount: formatAmount(r.amount) }));

  return (
    <div className="daily">
      <div className="daily-head">
        <h3>{T('📅 每日打卡')}</h3>
        {ck.streak > 0 && <span>{T('已连续打卡 {n} 天', { n: ck.streak })}</span>}
      </div>
      <div className="daily-checkin">
        <div className="daily-days">
          {CHECKIN_REWARDS.map((r, i) => (
            <div key={i} className={`dd ${i < filled ? 'got' : ''} ${i === todayIdx ? 'today' : ''}`}>
              <small>{i === todayIdx ? T('今天') : T('第{n}天', { n: i + 1 })}</small>
              <b>{vipCheckinReward(r, user.vip || 0)}</b>
            </div>
          ))}
        </div>
        <button type="button" className="btn-warn daily-go" disabled={ck.done || !user.emailVerified || busy === 'checkin'} onClick={doCheckin}>
          {ck.done ? T('今日已打卡') : !user.emailVerified ? T('绑定邮箱后可打卡') : T('打卡 +{n}', { n: formatAmount(ck.reward) })}
        </button>
      </div>
      <p className="daily-note">{T('连续打卡奖励逐天增加，满 7 天重新开始；中间断一天从第 1 天算起。')}{ck.bonus > 0 && <b>{T('（VIP 加成 +{n}%，已算在上面）', { n: ck.bonus })}</b>}</p>
      {!user.emailVerified && <EmailTip what="打卡" />}
    </div>
  );
}

/** 每日任务：进度 + 领取 */
export function TasksPanel() {
  const { user } = useStore();
  const { busy, post } = useClaim();
  const tasks = taskProgress(user.tasks);
  const claim = (t) => post(t.id, '/tasks/claim', { id: t.id }, (r) => T('任务完成，领取 {amount} 趣豆', { amount: formatAmount(r.amount) }));

  return (
    <div className="daily">
      <div className="daily-head">
        <h3>{T('🎯 每日任务')}</h3>
        <span className="muted">{T('每天 0 点重置')}</span>
      </div>
      <ul className="daily-tasks">
        {tasks.map((t) => (
          <li key={t.id} className={t.claimed ? 'claimed' : ''}>
            <span className="dt-main">
              <span className="dt-name">{T(t.name)}</span>
              <span className="dt-bar"><i style={{ width: `${(t.progress / t.goal) * 100}%` }} /></span>
            </span>
            <span className="dt-num">{t.progress}/{t.goal}</span>
            <span className="dt-reward">+{t.reward}</span>
            {t.claimed ? <span className="dt-state">{T('已领')}</span>
              : t.done ? <button type="button" className="dt-claim" disabled={busy === t.id || !user.emailVerified} onClick={() => claim(t)}>{T('领取')}</button>
                : <span className="dt-state todo">{T('未完成')}</span>}
          </li>
        ))}
      </ul>
      <p className="daily-note">{T('和平台对赌的游戏（21点、幸运7）不计局数。')}</p>
      {!user.emailVerified && <EmailTip what="领取任务奖励" />}
    </div>
  );
}
