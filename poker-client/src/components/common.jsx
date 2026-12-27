/**
 * @file 通用小组件：头像、扑克牌、倒计时、聊天面板
 */
import { useEffect, useRef, useState } from 'react';
import { AVATARS } from '../api.js';
import { useStore } from '../store.jsx';
import { SUIT_SYMBOL, RANK_LABEL } from '../../../shared/cards.js';
import { sfx } from '../sound.js';
import { T } from '../i18n.js';

/**
 * 圆形头像。
 * @param {object} props
 * @param {number} [props.id=0]     头像编号（AVATARS 的下标）
 * @param {number} [props.size=40]  直径（像素）
 * @param {boolean} [props.offline] 离线时显示为灰色
 */
export function Avatar({ id = 0, size = 40, offline, className = '' }) {
  return (
    <span
      className={`avatar ${offline ? 'avatar-offline' : ''} ${className}`}
      style={{ width: size, height: size, fontSize: size * 0.6 }}
    >
      {AVATARS[id % AVATARS.length]}
    </span>
  );
}

/**
 * 机器人标签；onRemove 不为空时显示一个“×”按钮，用于把机器人请出牌桌。
 */
export function BotTag({ onRemove }) {
  return (
    <span className="bot-tag">
      {T('机器人')}
      {onRemove && (
        <button type="button" title={T('移除机器人')} onClick={(e) => { e.stopPropagation(); onRemove(); }}>×</button>
      )}
    </span>
  );
}

/**
 * 王牌中间的小丑图案（自绘 SVG）：三角小丑帽带铃铛、笑脸、锯齿领。
 * @param {object} props
 * @param {boolean} props.big true 为大王（彩色），false 为小王（黑白）
 */
export function JokerArt({ big }) {
  // 大王用红、金、蓝三色；小王只用黑白灰
  const c = big
    ? { l: '#d62828', m: '#f2b705', r: '#1d4ed8', band: '#7c3aed', bell: '#f5c542', face: '#ffe3c4', line: '#7a2e0e', collar: '#d62828', collar2: '#f2b705', cheek: '#f38b8b' }
    : { l: '#1f1f1f', m: '#8a8a8a', r: '#1f1f1f', band: '#4a4a4a', bell: '#c9c9c9', face: '#ffffff', line: '#1f1f1f', collar: '#3a3a3a', collar2: '#9a9a9a', cheek: null };
  return (
    <svg className="joker-art" viewBox="0 0 40 52" aria-hidden="true">
      {/* 帽子：左、中、右三个尖角 */}
      <path d="M14 22 Q6 18 3 7 Q10 12 17 20 Z" fill={c.l} stroke={c.line} strokeWidth="0.6" />
      <path d="M26 22 Q34 18 37 7 Q30 12 23 20 Z" fill={c.r} stroke={c.line} strokeWidth="0.6" />
      <path d="M13 22 L20 3 L27 22 Z" fill={c.m} stroke={c.line} strokeWidth="0.6" />
      {/* 帽尖铃铛 */}
      {[[3, 7], [20, 3], [37, 7]].map(([x, y]) => (
        <circle key={x} cx={x} cy={y} r="2.3" fill={c.bell} stroke={c.line} strokeWidth="0.6" />
      ))}
      {/* 帽檐 */}
      <rect x="10.5" y="20" width="19" height="4" rx="2" fill={c.band} stroke={c.line} strokeWidth="0.6" />
      {/* 脸 */}
      <circle cx="20" cy="31.5" r="7.8" fill={c.face} stroke={c.line} strokeWidth="0.7" />
      <circle cx="17" cy="30" r="1" fill={c.line} />
      <circle cx="23" cy="30" r="1" fill={c.line} />
      {c.cheek && <circle cx="15.3" cy="33.3" r="1.4" fill={c.cheek} />}
      {c.cheek && <circle cx="24.7" cy="33.3" r="1.4" fill={c.cheek} />}
      <path d="M16.3 34 Q20 37.8 23.7 34" fill="none" stroke={c.line} strokeWidth="0.9" strokeLinecap="round" />
      {/* 锯齿领 */}
      <path d="M8 41 L11.5 37.5 L14.5 42 L17.5 37.8 L20 42 L22.5 37.8 L25.5 42 L28.5 37.5 L32 41 L29 49 L11 49 Z"
        fill={c.collar} stroke={c.line} strokeWidth="0.6" />
      <path d="M14 45 L20 43 L26 45 L20 48 Z" fill={c.collar2} />
    </svg>
  );
}

/**
 * 扑克牌（纯 CSS 绘制，不需要图片）。
 *
 * @param {object} props
 * @param {object} [props.card]       牌对象 { id, suit, rank }；为空或 faceDown 时显示牌背
 * @param {boolean} [props.faceDown]  显示牌背（别人的底牌）
 * @param {boolean} [props.small]     小号（德州座位上的底牌）
 * @param {boolean} [props.mini]      迷你号（掼蛋桌面上已出的牌）
 * @param {boolean} [props.selected]  已选中（向上抬起）
 * @param {boolean} [props.dim]       变暗（如还贡时不能选的牌）
 * @param {boolean} [props.wild]      逢人配（显示“配”角标）
 * @param {string}  [props.tag]       自定义角标文字（如升级的“主”“底”），和 wild 二选一
 * @param {Function} [props.onClick]  点击回调；按下时立即触发（鼠标、手指都可以），配合拖动连选
 * @param {Function} [props.onMouseEnter] 指针移入回调（拖动连选用；手指滑过也会触发）
 */
export function Card({ card, faceDown, small, mini, selected, dim, wild, tag, onClick, onMouseEnter, style }) {
  const size = mini ? 'card-mini' : small ? 'card-small' : '';
  if (faceDown || !card) {
    return <div className={`card card-back ${size}`} style={style} />;
  }
  const red = card.suit === 'H' || card.suit === 'D' || card.rank === 17; // 红桃、方块、大王为红色
  const joker = card.suit === 'J';
  return (
    <div
      className={`card ${size} ${red ? 'red' : 'black'} ${selected ? 'selected' : ''} ${dim ? 'dim' : ''} ${wild ? 'wild' : ''} ${onClick ? 'clickable' : ''}`}
      onPointerDown={onClick && ((e) => {
        // 触屏按下时浏览器会把后续事件“捕获”到这张牌上，滑到别的牌上就收不到 pointerenter；
        // 释放捕获后，手指滑过的每张牌都能触发 onMouseEnter，实现滑动连选
        if (e.pointerType !== 'mouse' && e.target.hasPointerCapture?.(e.pointerId)) e.target.releasePointerCapture(e.pointerId);
        onClick(e);
      })}
      onPointerEnter={onMouseEnter}
      style={style}
    >
      {joker ? (
        // 王：和真实扑克牌一样，左上角竖排 JOKER（手牌重叠时也能看见），中间是小丑图案；
        // 大王彩色、小王黑白
        <>
          <div className="joker-corner">
            {'JOKER'.split('').map((ch, i) => <span key={i}>{ch}</span>)}
          </div>
          <JokerArt big={card.rank === 17} />
        </>
      ) : (
        <>
          {/* 左上角点数与花色（手牌重叠时露出的部分） */}
          <div className="corner">
            <span className="rank">{RANK_LABEL[card.rank]}</span>
            <span className="suit">{SUIT_SYMBOL[card.suit]}</span>
          </div>
          {/* 右下角大花色 */}
          <div className="pip">{SUIT_SYMBOL[card.suit]}</div>
        </>
      )}
      {wild && <span className="wild-tag">{T('配')}</span>}
      {!wild && tag && <span className={`wild-tag tag-${tag === '底' ? 'kitty' : 'trump'}`}>{T(tag)}</span>}
    </div>
  );
}

/**
 * 倒计时（基于服务器给出的截止时间戳 deadline）。
 *
 * @param {object} props
 * @param {number|null} props.deadline 截止时间（服务器时间，毫秒）；为空时不显示
 * @param {number} [props.total=20000] 总时长，用于计算进度条比例
 * @param {boolean} [props.compact]    紧凑模式：显示圆形秒数徽章；否则显示进度条
 */
export function Countdown({ deadline, total = 20000, compact }) {
  const { serverNow } = useStore();
  const [now, setNow] = useState(serverNow());
  // 每 250ms 刷新一次当前时间
  useEffect(() => {
    if (!deadline) return undefined;
    const t = setInterval(() => setNow(serverNow()), 250);
    return () => clearInterval(t);
  }, [deadline, serverNow]);
  if (!deadline) return null;
  const left = Math.max(0, deadline - now);
  const sec = Math.ceil(left / 1000);
  const pct = Math.min(100, (left / total) * 100);
  // 最后 5 秒变红并闪动，提醒玩家
  if (compact) return <span className={`countdown-badge ${sec <= 5 ? 'urgent' : ''}`}>{sec}</span>;
  return (
    <div className="countdown-bar">
      <div className={`countdown-fill ${sec <= 5 ? 'urgent' : ''}`} style={{ width: `${pct}%` }} />
    </div>
  );
}

/**
 * 牌桌聊天面板：消息列表、快捷语、输入框
 * @param {object} props
 * @param {() => void} [props.onClose] 窄屏抽屉模式下的关闭按钮
 */
export function ChatPanel({ onClose }) {
  const { chat, send } = useStore();
  const [text, setText] = useState('');
  const listRef = useRef(null);
  const { user } = useStore();
  const lastCount = useRef(chat.length);
  // 有新消息时自动滚动到底部；别人发来的聊天消息“啵”一声
  useEffect(() => {
    listRef.current?.scrollTo(0, listRef.current.scrollHeight);
    if (chat.length > lastCount.current) {
      const m = chat[chat.length - 1];
      if (m && !m.system && m.from !== user?.nickname) sfx.play('message');
    }
    lastCount.current = chat.length;
  }, [chat, user]);
  /** 快捷语（点一下直接发送） */
  const quick = ['快点吧，等得花儿都谢了', '好牌！', '配合得不错', '大家好，很高兴见到各位', '不要走，决战到天亮'];
  /** 发送消息：t 不传时发送输入框内容，发送成功后清空输入框 */
  const submit = async (t) => {
    const v = (t ?? text).trim();
    if (!v) return;
    const res = await send('table:chat', { text: v });
    if (res?.ok) setText('');
  };
  return (
    <div className="chat-panel">
      <div className="panel-title chat-title">{T('聊天')}{onClose && <button type="button" className="chat-close" onClick={onClose} aria-label={T('关闭')}>✕</button>}</div>
      <div className="chat-list" ref={listRef}>
        {chat.map((m) => (
          <div key={m.key} className={m.system ? 'chat-sys' : 'chat-msg'}>
            {m.system ? T(m.text) : <><b>{m.from}{T('：')}</b>{m.text}</>}
          </div>
        ))}
      </div>
      <div className="chat-quick">
        {quick.map((q) => <button key={q} type="button" onClick={() => submit(T(q))}>{T(q)}</button>)}
      </div>
      <form className="chat-input" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder={T('说点什么…')} maxLength={120} />
        <button type="submit">{T('发送')}</button>
      </form>
    </div>
  );
}
