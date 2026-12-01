import { config } from './config.js';
import { route, detectConfirmation } from './intent.js';
import { retrieve, bestSnippets } from './knowledge.js';
import { invokeTool, formatToolResult } from './tools.js';
import { getSession, appendMessage, getProfile } from './memory.js';
import { checkInput, checkOutput } from './safety.js';
import { bump, recordTrace, log } from './logger.js';

function toolArgs(action, text) {
  switch (action) {
    case 'query_recharge': {
      const match = text.match(/OD\d{8,}/i);
      return match ? { orderId: match[0] } : {};
    }
    case 'query_ticket': {
      const match = text.match(/TK\d{6,}/i);
      return match ? { ticketId: match[0] } : {};
    }
    case 'create_ticket': {
      const type = /充值|支付|点券/.test(text) ? '充值问题'
        : /封|处罚|申诉/.test(text) ? '处罚申诉'
          : /闪退|登录|客户端/.test(text) ? '客户端故障' : '其他咨询';
      return { type, description: text };
    }
    case 'grant_compensation': {
      const item = /星钻|点券/.test(text) ? '星钻补偿包' : '道具补偿包';
      const quantityMatch = text.match(/(\d+)\s*(个|件|份)/);
      return { item, quantity: quantityMatch ? Number(quantityMatch[1]) : 1 };
    }
    default:
      return {};
  }
}

function greetingAnswer(action) {
  if (action === 'thanks') return '不客气，这是我应该做的。还有其他可以帮你的吗？';
  return '你好，我是星域远征的 GitHub Copilot 中文客服。我可以帮你查询账号与订单、解答游戏规则、提交工单，遇到复杂问题也能转人工处理。请描述你遇到的问题。';
}

export async function runAgent({ sessionId, userId = 'u1001', text = '', messageId, traceId }) {
  const started = Date.now();
  const inputText = String(text).trim();
  const events = [];
  const session = getSession(sessionId, userId);
  const profile = getProfile(userId);
  const context = { userId, sessionId, traceId, messageId };
  let toolCalls = 0;
  let citationCount = 0;
  let needsConfirmation = false;
  let answer = '';

  const emit = (event) => events.push(event);

  emit({ type: 'meta', traceId, userId, profileNickname: profile.nickname });

  const guard = checkInput(inputText);
  if (!guard.safe) {
    bump('errors');
    answer = `抱歉，这条消息被安全策略拦截（${guard.reason}）。请直接描述你的游戏问题，如需人工协助可以输入“转人工”。`;
    emit({ type: 'meta', intent: 'blocked', action: 'block', confidence: 1, risk: 'high' });
    emit({ type: 'delta', text: answer });
  } else {
    const confirmation = detectConfirmation(inputText);
    if (session.pending) {
      const pending = session.pending;
      session.pending = null;
      if (confirmation === 'confirm') {
        emit({ type: 'meta', intent: 'tool', action: pending.action, confidence: 1, risk: 'high', confirmed: true });
        const args = { ...pending.args, confirm: true };
        const result = invokeTool(pending.action, args, context);
        toolCalls += 1;
        emit({ type: 'tool', tool: pending.action, ok: result.ok, data: result.data || null, error: result.error, durationMs: result.durationMs });
        answer = result.ok
          ? `${formatToolResult(pending.action, result.data)} 如需查看进度，可以随时问我。`
          : `操作未能完成：${result.error}。你可以输入“转人工”由客服协助处理。`;
      } else if (confirmation === 'cancel') {
        emit({ type: 'meta', intent: 'chitchat', action: 'cancel', confidence: 1, risk: 'low' });
        answer = '已取消本次操作，没有产生任何变更。还需要其他帮助吗？';
      } else {
        session.pending = pending;
        emit({ type: 'meta', intent: 'chitchat', action: 'await_confirm', confidence: 0.9, risk: 'high', needsConfirmation: true });
        needsConfirmation = true;
        answer = '当前有一个待确认的高风险操作。请回复“确认”继续执行，或“取消”放弃本次操作。';
      }
    } else if (confirmation) {
      emit({ type: 'meta', intent: 'chitchat', action: 'no_pending', confidence: 0.9, risk: 'low' });
      answer = '当前没有待确认的操作。如果你是想继续之前的申请，请重新说明一下问题。';
    } else {
      const decision = route(inputText);
      emit({
        type: 'meta',
        intent: decision.intent,
        action: decision.action,
        confidence: decision.confidence,
        risk: decision.risk,
        reason: decision.reason,
        matched: decision.matched || [],
        needsConfirmation: false,
      });

      if (decision.intent === 'chitchat') {
        answer = greetingAnswer(decision.action);
      } else if (decision.intent === 'human') {
        const summary = `${session.summary} ${session.messages.slice(-3).map((m) => m.content).join(' / ')}`.trim().slice(0, 300);
        const result = invokeTool('handoff_human', { summary }, context);
        toolCalls += 1;
        bump('handoffs');
        emit({ type: 'tool', tool: 'handoff_human', ok: result.ok, data: result.data, durationMs: result.durationMs });
        emit({ type: 'handoff', data: result.data });
        answer = decision.reason === 'low_confidence'
          ? `我暂时没有找到可靠答案，已为你转接人工客服，避免给你不准确的信息。${formatToolResult('handoff_human', result.data)}`
          : formatToolResult('handoff_human', result.data);
      } else if (decision.intent === 'tool') {
        const args = toolArgs(decision.action, inputText);
        if (decision.risk === 'high' && decision.action === 'grant_compensation') {
          session.pending = { action: decision.action, args, createdAt: new Date().toISOString() };
          needsConfirmation = true;
          bump('confirmations');
          emit({ type: 'meta', intent: 'tool', action: decision.action, confidence: decision.confidence, risk: 'high', needsConfirmation: true });
          emit({ type: 'confirmation', action: decision.action, args });
          answer = `你正在申请道具补偿：${args.item} × ${args.quantity}。该操作会直接发放到游戏内邮件，且不可自动撤回。请回复“确认”继续，或“取消”放弃。`;
        } else {
          const result = invokeTool(decision.action, args, context);
          toolCalls += 1;
          emit({ type: 'tool', tool: decision.action, ok: result.ok, data: result.data || null, error: result.error, durationMs: result.durationMs });
          answer = result.ok
            ? formatToolResult(decision.action, result.data)
            : `这项操作没有完成：${result.error}。你可以补充说明，或输入“转人工”由客服协助。`;
        }
      } else {
        const results = retrieve(inputText, { topK: config.retrieval.topK });
        const top = results[0];
        if (!top || top.score < config.retrieval.minConfidence) {
          const result = invokeTool('handoff_human', { summary: session.summary }, context);
          toolCalls += 1;
          bump('handoffs');
          emit({ type: 'handoff', data: result.data });
          answer = `这个问题我暂时没有可靠依据，已为你转接人工客服。${formatToolResult('handoff_human', result.data)}`;
        } else {
          const snippets = bestSnippets(inputText, top.doc);
          const citations = results
            .filter((item) => item.score >= config.retrieval.minConfidence * 0.6)
            .slice(0, 2)
            .map((item) => ({
              id: item.doc.id,
              title: item.doc.title,
              source: item.doc.source,
              score: Number(item.score.toFixed(3)),
              snippet: bestSnippets(inputText, item.doc, 1)[0],
            }));
          citationCount = citations.length;
          emit({ type: 'citation', items: citations });
          bump('knowledge');
          answer = `根据《${top.doc.title}》中的说明：\n\n${snippets.map((s) => `· ${s}`).join('\n')}\n\n`;
          if (decision.risk === 'high') {
            answer += '涉及账号或资金的操作，请以官方入口的审核结果为准，不要向他人提供验证码。\n\n';
          }
          answer += '如果这没有解决你的问题，可以继续追问，或输入“转人工”由客服接手。';
        }
      }
    }
  }

  const audited = checkOutput(answer);
  answer = audited.text;
  emit({ type: 'delta', text: answer });

  appendMessage(session, 'user', inputText);
  appendMessage(session, 'assistant', answer);

  const latencyMs = Date.now() - started;
  const finalMeta = {
    type: 'done',
    latencyMs,
    toolCalls,
    citations: citationCount,
    needsConfirmation,
    intent: events.find((event) => event.type === 'meta' && event.intent)?.intent || 'unknown',
  };
  emit(finalMeta);
  bump('requests');
  bump('totalLatencyMs', latencyMs);
  recordTrace({
    traceId,
    sessionId,
    userId,
    input: inputText,
    intent: finalMeta.intent,
    risk: events.find((event) => event.type === 'meta' && event.risk)?.risk || 'low',
    toolCalls,
    citations: citationCount,
    latencyMs,
    answer: answer.slice(0, 200),
  });
  log('info', 'request_completed', { traceId, intent: finalMeta.intent, latencyMs, toolCalls });

  return { events, answer, ...finalMeta };
}
