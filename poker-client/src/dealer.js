/**
 * @file 座位上的庄家小标记文字
 *
 * 单独放一个文件，是为了让 scripts/i18n.mjs 能提取到“庄”这个键（它不扫描 i18n.js 本身）；
 * i18n.js 的 dealerTag() 用它查繁体等翻译。
 */
export const DEALER_MARK = '庄';
