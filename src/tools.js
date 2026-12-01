import crypto from 'node:crypto';
import { bump, log } from './logger.js';

const accounts = {
  u1001: { userId: 'u1001', nickname: '星海旅人', level: 68, vip: 4, server: 'S12 星港', status: '正常' },
  u1002: { userId: 'u1002', nickname: '月下独酌', level: 42, vip: 1, server: 'S03 晨曦', status: '正常' },
};

const bans = {
  u1001: { active: false },
  u1002: { active: true, reason: '疑似使用第三方脚本', until: '2026-12-05 18:00', appealable: true },
};

const orders = {
  u1001: [
    { id: 'OD20261130001', time: '2026-11-30 20:14', amount: 68, product: '680 星钻', status: '已到账' },
    { id: 'OD20261201007', time: '2026-12-01 18:02', amount: 128, product: '1280 星钻', status: '发货中' },
  ],
  u1002: [{ id: 'OD20261128012', time: '2026-11-28 11:36', amount: 30, product: '300 星钻', status: '已到账' }],
};

const tickets = new Map();
const deliveries = new Map();
const idempotency = new Map();

const definitions = {
  query_account: {
    description: '查询当前用户的账号与角色概要',
    risk: 'low',
    schema: { userId: { type: 'string', required: false } },
    handler: (ctx, args) => {
      const account = accounts[args.userId] || null;
      return account || { message: '未找到账号信息' };
    },
  },
  query_ban: {
    description: '查询账号处罚状态与原因',
    risk: 'low',
    schema: { userId: { type: 'string', required: false } },
    handler: (ctx, args) => bans[args.userId] || { active: false },
  },
  query_recharge: {
    description: '查询充值订单与发货状态',
    risk: 'low',
    schema: { userId: { type: 'string', required: false }, orderId: { type: 'string', required: false } },
    handler: (ctx, args) => {
      const list = orders[args.userId] || [];
      return args.orderId ? list.filter((order) => order.id === args.orderId) : list;
    },
  },
  query_ticket: {
    description: '查询用户提交的工单进度',
    risk: 'low',
    schema: { userId: { type: 'string', required: false }, ticketId: { type: 'string', required: false } },
    handler: (ctx, args) => {
      const list = [...tickets.values()].filter((ticket) => ticket.userId === args.userId);
      return args.ticketId ? list.filter((ticket) => ticket.id === args.ticketId) : list;
    },
  },
  create_ticket: {
    description: '创建客服工单',
    risk: 'low',
    schema: {
      userId: { type: 'string', required: false },
      type: { type: 'string', required: true },
      description: { type: 'string', required: true },
    },
    handler: (ctx, args) => {
      const ticket = {
        id: `TK${Date.now().toString().slice(-8)}`,
        userId: args.userId,
        type: args.type,
        description: String(args.description).slice(0, 200),
        status: '待受理',
        createdAt: new Date().toISOString(),
      };
      tickets.set(ticket.id, ticket);
      return ticket;
    },
  },
  grant_compensation: {
    description: '发放道具补偿（高风险，需用户确认）',
    risk: 'high',
    schema: {
      userId: { type: 'string', required: false },
      item: { type: 'string', required: true },
      quantity: { type: 'number', required: true },
      confirm: { type: 'boolean', required: true },
    },
    handler: (ctx, args) => {
      if (args.confirm !== true) return { error: '需要用户确认后才能发放补偿' };
      const delivery = {
        id: `CP${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
        userId: args.userId,
        item: args.item,
        quantity: args.quantity,
        status: '已发放至游戏内邮件',
      };
      deliveries.set(delivery.id, delivery);
      return delivery;
    },
  },
  handoff_human: {
    description: '转接人工客服并携带会话摘要',
    risk: 'none',
    schema: { userId: { type: 'string', required: false }, summary: { type: 'string', required: false } },
    handler: (ctx, args) => ({
      ticketId: `HM${Date.now().toString().slice(-8)}`,
      queuePosition: 3,
      estimatedWaitMinutes: 5,
      summary: String(args.summary || '').slice(0, 300),
      serviceHours: '每日 9:00 - 22:00',
    }),
  },
};

export function listTools() {
  return Object.entries(definitions).map(([name, tool]) => ({
    name, description: tool.description, risk: tool.risk, schema: tool.schema,
  }));
}

export function invokeTool(name, rawArgs = {}, ctx = {}) {
  const started = Date.now();
  const definition = definitions[name];
  if (!definition) {
    return { ok: false, error: `工具 ${name} 不在白名单中` };
  }

  const args = { ...rawArgs };
  const requestedUser = args.userId;
  if (requestedUser && requestedUser !== ctx.userId) {
    log('warn', 'tool_authorization_denied', { tool: name, traceId: ctx.traceId, requestedUser });
    return { ok: false, error: '无权查询其他账号的信息' };
  }
  args.userId = ctx.userId || 'u1001';

  for (const [field, rule] of Object.entries(definition.schema)) {
    if (rule.required && (args[field] === undefined || args[field] === null || args[field] === '')) {
      return { ok: false, error: `参数 ${field} 必填` };
    }
  }

  const key = `${ctx.messageId || ctx.traceId || 'anon'}:${name}:${JSON.stringify(args)}`;
  if (idempotency.has(key)) {
    log('info', 'tool_idempotent_hit', { tool: name, traceId: ctx.traceId });
    return idempotency.get(key);
  }

  try {
    const data = definition.handler(ctx, args);
    if (data && data.error) {
      return { ok: false, error: data.error, tool: name };
    }
    const result = { ok: true, tool: name, data, durationMs: Date.now() - started };
    idempotency.set(key, result);
    bump('toolCalls');
    log('info', 'tool_invoked', { tool: name, traceId: ctx.traceId, durationMs: result.durationMs });
    return result;
  } catch (error) {
    bump('errors');
    log('error', 'tool_failed', { tool: name, traceId: ctx.traceId, error: error.message });
    return { ok: false, error: error.message, tool: name };
  }
}

export function formatToolResult(name, data) {
  switch (name) {
    case 'query_account':
      return `已查到账号：${data.nickname}（${data.server}），等级 ${data.level}，VIP ${data.vip}，账号状态${data.status}。`;
    case 'query_ban':
      return data.active
        ? `账号当前处于处罚状态，原因：${data.reason}，预计解除时间 ${data.until}。你可通过“处罚申诉”入口提交复核。`
        : '账号当前没有生效中的处罚，状态正常。';
    case 'query_recharge': {
      if (!Array.isArray(data) || !data.length) return '近期没有查询到充值订单。';
      return `查到 ${data.length} 笔订单：${data.map((order) => `${order.id}（${order.product}，${order.status}）`).join('；')}。发货中的订单通常在 10 分钟内到账。`;
    }
    case 'query_ticket':
      if (!Array.isArray(data) || !data.length) return '目前没有查到你的工单记录。';
      return `你的工单：${data.map((ticket) => `${ticket.id}（${ticket.type}，${ticket.status}）`).join('；')}。`;
    case 'create_ticket':
      return `工单 ${data.id} 已创建，类型“${data.type}”，当前状态${data.status}，我们会在 24 小时内处理。`;
    case 'grant_compensation':
      return `补偿已发放：${data.item} × ${data.quantity}，单号 ${data.id}，请查收游戏内邮件。`;
    case 'handoff_human':
      return `已为你转入人工队列（排队第 ${data.queuePosition} 位，预计等待 ${data.estimatedWaitMinutes} 分钟）。会话摘要已同步给客服，服务时间 ${data.serviceHours}。`;
    default:
      return '操作已完成。';
  }
}
