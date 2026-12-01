import { config } from './config.js';
import { retrieve } from './knowledge.js';

const toolRules = [
  { action: 'handoff_human', priority: 4, keywords: ['转人工', '人工客服', '真人客服', '找人工', '人工服务'] },
  { action: 'query_ban', priority: 2, keywords: ['封号', '封禁', '被封', '禁言', '处罚原因', '解封', '申诉封'] },
  { action: 'query_recharge', priority: 2, keywords: ['充值未到账', '充值', '订单', '扣款', '点券没到', '支付失败'] },
  { action: 'grant_compensation', priority: 2, keywords: ['补发', '补偿', '误操作', '道具丢失', '回滚'], risk: 'high' },
  { action: 'query_ticket', priority: 1, keywords: ['工单进度', '我的工单', '工单号', '处理进度'] },
  { action: 'create_ticket', priority: 1, keywords: ['提交工单', '建工单', '工单', '投诉', '反馈问题', '留言'] },
  { action: 'query_account', priority: 1, keywords: ['我的账号', '账号信息', '角色信息', '查账号', '我的等级'] },
];

const highRiskWords = ['退款', '未成年', '被盗', '盗号', '外挂', '实名', '换绑'];
const greetingWords = ['你好', '您好', 'hi', 'hello', '在吗', '嗨'];
const thanksWords = ['谢谢', '感谢', '好的', '明白了'];

export function detectConfirmation(text) {
  const value = String(text || '').trim().toLowerCase();
  if (/^(确认|确定|是的|继续|执行|ok|yes|y)$/.test(value)) return 'confirm';
  if (/^(取消|不用|不用了|算了|不执行|no|n)$/.test(value)) return 'cancel';
  return null;
}

export function route(text) {
  const input = String(text || '').trim();
  if (!input) {
    return { intent: 'chitchat', action: 'empty', confidence: 0, risk: 'low', reason: 'empty' };
  }

  let best = null;
  for (const rule of toolRules) {
    const hits = rule.keywords.filter((keyword) => input.includes(keyword));
    if (!hits.length) continue;
    const score = hits.length + rule.priority;
    if (!best || score > best.score) best = { rule, hits, score };
  }

  if (best) {
    const isHuman = best.rule.action === 'handoff_human';
    return {
      intent: isHuman ? 'human' : 'tool',
      action: best.rule.action,
      confidence: Math.min(0.99, 0.55 + best.hits.length * 0.14),
      risk: best.rule.risk || (isHuman ? 'none' : 'low'),
      reason: 'keyword',
      matched: best.hits,
    };
  }

  if (greetingWords.some((word) => input.includes(word)) && input.length <= 8) {
    return { intent: 'chitchat', action: 'greeting', confidence: 0.95, risk: 'low', reason: 'greeting' };
  }
  if (thanksWords.some((word) => input.includes(word)) && input.length <= 8) {
    return { intent: 'chitchat', action: 'thanks', confidence: 0.95, risk: 'low', reason: 'thanks' };
  }

  const results = retrieve(input, { topK: 1 });
  const top = results[0];
  const confidence = top ? Number(top.score.toFixed(3)) : 0;
  if (confidence >= config.retrieval.minConfidence) {
    return {
      intent: 'knowledge',
      action: 'answer',
      confidence,
      risk: highRiskWords.some((word) => input.includes(word)) ? 'high' : 'low',
      docId: top.doc.id,
      reason: 'retrieval',
    };
  }

  return {
    intent: 'human',
    action: 'handoff_human',
    confidence,
    risk: 'low',
    reason: 'low_confidence',
  };
}
