/**
 * @file 密码规则与强度提示（前后端共用）
 *
 *   必须满足（passwordProblem，注册、修改密码时服务端也会检查）：
 *     - 长度 PASSWORD_MIN ~ PASSWORD_MAX（8 ~ 64）
 *     - 不能和用户名一样，不能全是同一个字符，不能是最常见的弱密码
 *   强度提示（passwordStrength，只用来提示，不强制）：看长度和用了几类字符（小写、大写、数字、符号）
 *
 * 老用户以前设的 6、7 位密码照样能登录，只是改密码时要满足新规则。
 */
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 64;

/** 最常见的弱密码（小写比较） */
const COMMON = new Set([
  '12345678', '123456789', '1234567890', '87654321', '11111111', '00000000', '88888888', '66666666',
  'password', 'password1', 'qwertyui', 'qwerty123', 'abcdefgh', 'abc12345', 'abcd1234', '1qaz2wsx',
  'asdfghjk', 'zxcvbnm1', 'iloveyou', 'a1234567', 'aa123456', 'qq123456', '123123123', '147258369', '5201314520',
]);

/** 用了几类字符 */
function classes(pw) {
  return [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((re) => re.test(pw)).length;
}

/**
 * 不符合要求时返回原因，符合返回 null。
 * @param {string} pw
 * @param {string} [username]
 */
export function passwordProblem(pw, username = '') {
  if (typeof pw !== 'string' || pw.length < PASSWORD_MIN) return `密码至少 ${PASSWORD_MIN} 位`;
  if (pw.length > PASSWORD_MAX) return `密码最多 ${PASSWORD_MAX} 位`;
  if (username && pw.toLowerCase() === String(username).toLowerCase()) return '密码不能和用户名一样';
  if (/^(.)\1*$/.test(pw)) return '密码不能全是同一个字符';
  if (COMMON.has(pw.toLowerCase())) return '这个密码太常见了，很容易被猜到，换一个吧';
  return null;
}

/**
 * 密码强度。
 * @returns {{level:0|1|2|3, label:string, tip:string}} level：0 不合格，1 弱，2 中，3 强
 */
export function passwordStrength(pw, username = '') {
  if (!pw) return { level: 0, label: '', tip: '' };
  const bad = passwordProblem(pw, username);
  if (bad) return { level: 0, label: '不可用', tip: bad };
  const c = classes(pw);
  const n = pw.length;
  let level = 1;
  if ((c >= 3 && n >= 10) || (c >= 2 && n >= 14)) level = 3;
  else if (c >= 2) level = 2;
  const tips = [];
  if (level < 3) {
    if (!/\d/.test(pw)) tips.push('数字');
    if (!/[a-zA-Z]/.test(pw)) tips.push('字母');
    else if (!/[A-Z]/.test(pw)) tips.push('大写字母');
    else if (!/[a-z]/.test(pw)) tips.push('小写字母');
    if (!/[^A-Za-z0-9]/.test(pw)) tips.push('符号');
  }
  const tip = level === 3 ? '密码强度不错' : `加入${tips.slice(0, 2).join('、')}${n < 10 ? '或再长一些' : ''}会更安全`;
  return { level, label: ['', '弱', '中', '强'][level], tip };
}
