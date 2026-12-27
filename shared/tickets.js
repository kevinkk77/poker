/**
 * @file 客服工单：类型、状态、长度限制（服务端 src/tickets.js、玩家前端、后台共用）
 *
 * 每个玩家同一时间最多一个没结束的工单；结束（玩家自己结束、客服处理完结束、超时自动结束）后才能提交新的。
 */

/** 工单类型 */
export const TICKET_CATEGORIES = [
  { key: 'recharge', label: '充值问题' },
  { key: 'withdraw', label: '提现问题' },
  { key: 'game', label: '游戏问题' },
  { key: 'account', label: '账号问题' },
  { key: 'suggest', label: '意见建议' },
  { key: 'other', label: '其他' },
];

export const ticketCategoryName = (k) => TICKET_CATEGORIES.find((c) => c.key === k)?.label || k;

/** 状态：open 等客服处理 / replied 客服已回复、等玩家 / closed 已结束 */
export const TICKET_STATUS = {
  open: '等待客服处理',
  replied: '客服已回复',
  closed: '已结束',
};

/** 标题、内容长度（按字符数，emoji 算一个） */
export const TICKET_TITLE_MIN = 2;
export const TICKET_TITLE_MAX = 40;
export const TICKET_TEXT_MIN = 5;
export const TICKET_TEXT_MAX = 1000;
/** 客服回复最多几个字 */
export const TICKET_ADMIN_TEXT_MAX = 2000;
/** 一个工单里玩家最多发几条消息（含提交时的第一条） */
export const TICKET_USER_MSGS_MAX = 30;
/** 客服回复后玩家多少天没回应，工单自动结束 */
export const TICKET_AUTO_CLOSE_DAYS = 7;
