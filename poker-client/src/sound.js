/**
 * @file 音效与语音播报
 *
 * 所有音效都用浏览器的 Web Audio API 实时合成（振荡器 + 噪声 + 滤波 + 音量包络），
 * 不需要任何音频文件，加载快、体积为零。
 * 语音播报使用浏览器自带的语音合成（speechSynthesis），读出“对子”“炸弹”“跟注”等。
 *
 * 浏览器规定：页面必须先有一次用户点击/按键，才允许播放声音。
 * 因此 AudioContext 在第一次用户操作时才创建/恢复（见文件末尾的监听）。
 *
 * 用法：
 *   import { sfx, speak, soundSettings } from './sound.js';
 *   sfx.play('chips');            // 播放某个音效
 *   speak('炸弹');                // 语音播报
 *   soundSettings.set({ sfx: false }); // 关闭音效（设置保存在 localStorage）
 */
import { T, speechLang } from './i18n.js';

// ======================================================================
// 设置（音效开关、语音开关），保存在 localStorage
// ======================================================================

const SETTINGS_KEY = 'quwan_sound';
const listeners = new Set();

/** 读取已保存的设置，默认音效、语音、特效都开启（特效见 effects.jsx） */
function loadSettings() {
  try {
    return { sfx: true, voice: true, fx: true, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') };
  } catch {
    return { sfx: true, voice: true, fx: true };
  }
}

let settings = loadSettings();

export const soundSettings = {
  /** 当前设置 { sfx: boolean, voice: boolean, fx: boolean } */
  get: () => settings,
  /** 修改设置并保存，通知所有订阅者（顶栏按钮会据此刷新） */
  set(patch) {
    settings = { ...settings, ...patch };
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch { /* 忽略 */ }
    if (!settings.voice) stopSpeech();
    listeners.forEach((fn) => fn(settings));
  },
  /** 订阅设置变化，返回取消订阅的函数 */
  subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};

// ======================================================================
// Web Audio 基础
// ======================================================================

let ctx = null; // AudioContext，首次用户操作后创建
let master = null; // 总音量节点
let noiseBuffer = null; // 1 秒白噪声，供各种“沙沙”声复用

/** 取得（必要时创建并恢复）AudioContext；浏览器不支持时返回 null */
function audio() {
  if (typeof window === 'undefined') return null;
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = 0.55;
    master.connect(ctx.destination);
    // 预先生成白噪声
    noiseBuffer = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

/**
 * 播放一个音调（带“起音-衰减”包络）。
 * @param {object} o
 * @param {number} o.freq 频率（Hz）
 * @param {number} [o.at=0] 相对现在延迟多少秒开始
 * @param {number} [o.dur=0.2] 持续时间（秒）
 * @param {OscillatorType} [o.type='sine'] 波形：sine 柔和、triangle 清亮、square 电子感
 * @param {number} [o.vol=0.3] 音量 0~1
 * @param {number} [o.to] 结束时滑到的频率（用于“嗖”“咚”这类变调）
 */
function tone({ freq, at = 0, dur = 0.2, type = 'sine', vol = 0.3, to }) {
  const t0 = ctx.currentTime + at;
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (to) osc.frequency.exponentialRampToValueAtTime(to, t0 + dur);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(vol, t0 + 0.008); // 快速起音
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur); // 指数衰减，听起来更自然
  osc.connect(g).connect(master);
  osc.start(t0);
  osc.stop(t0 + dur + 0.02);
}

/**
 * 播放一段滤波后的噪声（纸牌摩擦、筹码碰撞、爆炸等都靠它）。
 * @param {object} o
 * @param {number} [o.at=0] 延迟（秒）
 * @param {number} [o.dur=0.08] 持续时间（秒）
 * @param {BiquadFilterType} [o.filter='bandpass'] 滤波类型
 * @param {number} [o.freq=3000] 滤波中心/截止频率
 * @param {number} [o.q=1] 滤波 Q 值（越大越“尖”）
 * @param {number} [o.vol=0.3] 音量
 * @param {number} [o.sweepTo] 滤波频率滑到的目标值（“嗖”的扫频效果）
 */
function noise({ at = 0, dur = 0.08, filter = 'bandpass', freq = 3000, q = 1, vol = 0.3, sweepTo }) {
  const t0 = ctx.currentTime + at;
  const src = ctx.createBufferSource();
  src.buffer = noiseBuffer;
  const f = ctx.createBiquadFilter();
  f.type = filter;
  f.frequency.setValueAtTime(freq, t0);
  if (sweepTo) f.frequency.exponentialRampToValueAtTime(sweepTo, t0 + dur);
  f.Q.value = q;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(vol, t0 + 0.005);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  src.connect(f).connect(g).connect(master);
  src.start(t0, Math.random() * 0.5); // 从随机位置开始，避免每次声音完全一样
  src.stop(t0 + dur + 0.02);
}

// ======================================================================
// 音效库：每个函数合成一种声音
// ======================================================================

const SOUNDS = {
  /** 轻点（选牌、按钮） */
  click() {
    noise({ dur: 0.035, freq: 5000, q: 2, vol: 0.2 });
  },
  /** 一张牌“啪”地落桌（出牌、翻公共牌） */
  card() {
    noise({ dur: 0.07, freq: 2500, q: 0.8, vol: 0.55 });
    noise({ at: 0.01, dur: 0.05, filter: 'lowpass', freq: 600, vol: 0.3 });
  },
  /** 一次出多张牌：几声连续的落牌 */
  cards() {
    for (let i = 0; i < 3; i++) noise({ at: i * 0.035, dur: 0.06, freq: 2200 + i * 300, q: 0.8, vol: 0.3 });
  },
  /** 洗牌 + 发牌：一串快速的牌声 */
  deal() {
    noise({ dur: 0.35, freq: 3500, q: 0.5, vol: 0.12, sweepTo: 1500 }); // 洗牌的沙沙声
    for (let i = 0; i < 8; i++) noise({ at: 0.35 + i * 0.07, dur: 0.05, freq: 2800, q: 1, vol: 0.22 });
  },
  /** 筹码碰撞（下注、跟注） */
  chips() {
    for (let i = 0; i < 4; i++) {
      const f = 3200 + Math.random() * 2500;
      tone({ freq: f, at: i * 0.045 + Math.random() * 0.01, dur: 0.07, type: 'triangle', vol: 0.18 });
      noise({ at: i * 0.045, dur: 0.035, freq: f, q: 6, vol: 0.35 });
    }
  },
  /** 全下：一大堆筹码推出去 + 低沉的一声 */
  allin() {
    for (let i = 0; i < 12; i++) {
      const f = 2800 + Math.random() * 3000;
      tone({ freq: f, at: i * 0.03 + Math.random() * 0.02, dur: 0.06, type: 'triangle', vol: 0.07 });
      noise({ at: i * 0.03, dur: 0.03, freq: f, q: 6, vol: 0.12 });
    }
    tone({ freq: 140, to: 60, at: 0.05, dur: 0.4, vol: 0.35 });
  },
  /** 过牌：手指敲两下桌子 */
  check() {
    tone({ freq: 180, to: 90, dur: 0.09, vol: 0.4 });
    tone({ freq: 180, to: 90, at: 0.13, dur: 0.09, vol: 0.4 });
  },
  /** 弃牌：牌滑走的“嗖” */
  fold() {
    noise({ dur: 0.25, filter: 'bandpass', freq: 3000, q: 0.7, vol: 0.2, sweepTo: 600 });
  },
  /** 不出（掼蛋）：轻轻的一声 */
  pass() {
    tone({ freq: 330, to: 260, dur: 0.12, type: 'triangle', vol: 0.12 });
  },
  /** 轮到我：清脆的“叮” */
  turn() {
    tone({ freq: 880, dur: 0.6, vol: 0.22 });
    tone({ freq: 1320, dur: 0.5, vol: 0.12 });
    tone({ freq: 1760, at: 0.08, dur: 0.4, vol: 0.06 });
  },
  /** 倒计时最后几秒的“滴” */
  tick() {
    tone({ freq: 1000, dur: 0.06, type: 'square', vol: 0.1 });
  },
  /** 赢了：上行琶音 */
  win() {
    [523, 659, 784, 1047].forEach((f, i) => tone({ freq: f, at: i * 0.1, dur: 0.35, type: 'triangle', vol: 0.18 }));
    tone({ freq: 1568, at: 0.4, dur: 0.6, vol: 0.08 });
  },
  /** 输了：下行的几个音 */
  lose() {
    [392, 330, 262].forEach((f, i) => tone({ freq: f, at: i * 0.16, dur: 0.4, type: 'triangle', vol: 0.14 }));
  },
  /** 整场比赛胜利：更长的号角琶音 */
  fanfare() {
    [523, 659, 784, 1047, 784, 1047, 1319].forEach((f, i) =>
      tone({ freq: f, at: i * 0.11, dur: i === 6 ? 0.9 : 0.3, type: 'triangle', vol: 0.18 }));
  },
  /** 有人出完牌（掼蛋）：两声上行的钟声 */
  finish() {
    tone({ freq: 784, dur: 0.4, vol: 0.18 });
    tone({ freq: 1175, at: 0.12, dur: 0.6, vol: 0.16 });
  },
  /** 炸弹：低频爆炸 */
  bomb() {
    noise({ dur: 0.7, filter: 'lowpass', freq: 1200, q: 0.5, vol: 0.6, sweepTo: 80 });
    tone({ freq: 120, to: 35, dur: 0.6, vol: 0.5 });
  },
  /** 同花顺/天王炸：更大的爆炸 + 上扬的光效音 */
  bigBomb() {
    SOUNDS.bomb();
    noise({ at: 0.15, dur: 0.6, filter: 'lowpass', freq: 900, q: 0.5, vol: 0.5, sweepTo: 60 });
    [784, 988, 1175, 1568].forEach((f, i) => tone({ freq: f, at: 0.3 + i * 0.07, dur: 0.3, type: 'triangle', vol: 0.1 }));
  },
  /** 进贡/还贡：牌滑过去 */
  slide() {
    noise({ dur: 0.18, freq: 2000, q: 1, vol: 0.18, sweepTo: 3500 });
  },
  /** 新聊天消息：轻轻“啵” */
  message() {
    tone({ freq: 660, to: 990, dur: 0.08, vol: 0.08 });
  },
};

export const sfx = {
  /**
   * 播放音效。音效关闭、浏览器不支持或尚未有用户操作时静默忽略。
   * @param {keyof SOUNDS} name 音效名
   */
  play(name) {
    if (!settings.sfx || !SOUNDS[name]) return;
    try {
      if (!audio()) return;
      SOUNDS[name]();
    } catch { /* 音效失败不影响游戏 */ }
  },
  /** 所有可用的音效名（调试用） */
  names: Object.keys(SOUNDS),
};

// ======================================================================
// 语音播报
// ======================================================================

let zhVoice; // 缓存找到的中文语音

/** 找一个中文语音；没有就返回 null（浏览器会用默认语音） */
function pickVoice() {
  if (zhVoice !== undefined) return zhVoice;
  const voices = window.speechSynthesis.getVoices();
  if (!voices.length) return null; // 语音列表可能异步加载，下次再找
  // 按界面语言挑：英文找 en-US / 任意英文；繁体先找 zh-TW / zh-HK；最后退到任意中文
  const want = speechLang();
  const find = (re) => voices.find((v) => re.test(v.lang));
  zhVoice = want === 'en-US' ? (find(/^en[-_]US/i) || find(/^en/i) || null)
    : (want === 'zh-TW' && find(/zh[-_](TW|HK)/i)) || find(/zh[-_]CN/i) || find(/^zh/i) || null;
  return zhVoice;
}

/** 停止正在播报的语音 */
function stopSpeech() {
  try { window.speechSynthesis?.cancel(); } catch { /* 忽略 */ }
}

/**
 * 语音播报一段中文。会打断上一句（出牌很快时只读最新的）。
 * @param {string} text 要读的文字
 */
export function speak(text) {
  if (!settings.voice || !text || typeof window === 'undefined' || !window.speechSynthesis) return;
  try {
    stopSpeech();
    const u = new SpeechSynthesisUtterance(T(text));
    u.lang = speechLang();
    const v = pickVoice();
    if (v) u.voice = v;
    u.rate = 1.15;
    u.volume = 0.9;
    window.speechSynthesis.speak(u);
  } catch { /* 播报失败不影响游戏 */ }
}

// 首次用户操作时解锁音频（浏览器的自动播放限制）
if (typeof window !== 'undefined') {
  const unlock = () => {
    try { audio(); } catch { /* 忽略 */ }
    window.removeEventListener('pointerdown', unlock);
    window.removeEventListener('keydown', unlock);
  };
  window.addEventListener('pointerdown', unlock);
  window.addEventListener('keydown', unlock);
}
