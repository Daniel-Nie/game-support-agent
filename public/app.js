const $ = (id) => document.getElementById(id);

const intentLabels = {
  knowledge: '知识问答',
  tool: '业务办理',
  human: '人工转接',
  chitchat: '闲聊',
  blocked: '安全拦截',
};

const toolLabels = {
  query_account: '查询账号',
  query_ban: '查询处罚',
  query_recharge: '查询订单',
  query_ticket: '查询工单',
  create_ticket: '创建工单',
  grant_compensation: '发放补偿',
  handoff_human: '转人工',
};

const state = {
  sessionId: localStorage.getItem('gs_session_id') || `s_${Math.random().toString(16).slice(2, 10)}`,
  sending: false,
  current: null,
};

localStorage.setItem('gs_session_id', state.sessionId);

function shortId(value) {
  return value && value.length > 14 ? `${value.slice(0, 10)}…` : value;
}

function toast(message) {
  const element = $('toast');
  element.textContent = message;
  element.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => element.classList.remove('show'), 2200);
}

function makeTag(text, className = '') {
  const tag = document.createElement('span');
  tag.className = `tag ${className}`.trim();
  tag.textContent = text;
  return tag;
}

function addMessage(role, text = '') {
  const row = document.createElement('div');
  row.className = `msg ${role}`;
  const who = document.createElement('div');
  who.className = 'who';
  who.textContent = role === 'user' ? '我' : 'Copilot';
  const bubble = document.createElement('div');
  bubble.className = 'bubble';
  const meta = document.createElement('div');
  meta.className = 'msg-meta';
  const body = document.createElement('div');
  body.className = 'body';
  body.textContent = text;
  bubble.append(meta, body);
  row.append(who, bubble);
  $('messages').append(row);
  $('messages').scrollTop = $('messages').scrollHeight;
  return { row, meta, body };
}

function inlineCard(title, className = '') {
  const card = document.createElement('div');
  card.className = `inline-card ${className}`.trim();
  const heading = document.createElement('h4');
  heading.textContent = title;
  card.append(heading);
  return card;
}

function renderEvent(event) {
  const current = state.current;
  if (!current) return;

  if (event.type === 'meta' && event.intent) {
    current.meta.append(makeTag(intentLabels[event.intent] || event.intent));
    if (event.risk === 'high') current.meta.append(makeTag('高风险', 'risk-high'));
    if (event.confidence !== undefined) {
      current.meta.append(makeTag(`置信度 ${Number(event.confidence).toFixed(2)}`));
    }
  }

  if (event.type === 'citation' && Array.isArray(event.items)) {
    const card = inlineCard('引用来源');
    event.items.forEach((item) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'cite-btn';
      button.textContent = `${item.title} · ${item.id}`;
      const detail = document.createElement('div');
      detail.className = 'cite-detail';
      detail.hidden = true;
      detail.textContent = `${item.source}｜相关度 ${item.score}\n${item.snippet || ''}`;
      button.addEventListener('click', () => { detail.hidden = !detail.hidden; });
      card.append(button, detail);
    });
    current.bubble.append(card);
  }

  if (event.type === 'tool') {
    const card = inlineCard(`工具调用：${toolLabels[event.tool] || event.tool}`, event.ok ? '' : 'warn');
    const line = document.createElement('p');
    line.textContent = event.ok
      ? `执行成功 · ${event.durationMs ?? 0} ms`
      : `执行失败：${event.error || '未知错误'}`;
    card.append(line);
    current.bubble.append(card);
  }

  if (event.type === 'confirmation') {
    const card = inlineCard('高风险操作确认', 'warn');
    const line = document.createElement('p');
    line.textContent = `即将执行：${toolLabels[event.action] || event.action}，参数 ${JSON.stringify(event.args)}`;
    const actions = document.createElement('div');
    actions.className = 'inline-actions';
    const confirm = document.createElement('button');
    confirm.type = 'button';
    confirm.textContent = '确认执行';
    confirm.addEventListener('click', () => sendMessage('确认'));
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'ghost';
    cancel.textContent = '取消';
    cancel.addEventListener('click', () => sendMessage('取消'));
    actions.append(confirm, cancel);
    card.append(line, actions);
    current.bubble.append(card);
  }

  if (event.type === 'handoff') {
    const card = inlineCard('人工客服已接入', 'handoff');
    const line = document.createElement('p');
    line.textContent = `排队第 ${event.data.queuePosition} 位 · 预计等待 ${event.data.estimatedWaitMinutes} 分钟 · 工单 ${event.data.ticketId}`;
    card.append(line);
    current.bubble.append(card);
  }

  if (event.type === 'delta') {
    current.body.textContent += event.text || '';
    $('messages').scrollTop = $('messages').scrollHeight;
  }
}

function handleSseBlock(block) {
  let eventName = 'message';
  let dataText = '';
  for (const line of block.split('\n')) {
    if (line.startsWith('event: ')) eventName = line.slice(7);
    if (line.startsWith('data: ')) dataText += line.slice(6);
  }
  if (!dataText) return;
  try {
    renderEvent({ type: eventName, ...JSON.parse(dataText) });
  } catch {
    // 忽略无法解析的帧，避免中断流式渲染
  }
}

async function sendMessage(text) {
  const message = String(text || '').trim();
  if (!message || state.sending) return;
  state.sending = true;
  $('sendBtn').disabled = true;
  $('input').value = '';

  addMessage('user', message);
  state.current = addMessage('assistant');
  const typing = document.createElement('div');
  typing.className = 'typing';
  typing.textContent = '正在分析并生成回复…';
  state.current.body.append(typing);
  $('latencyBadge').textContent = '处理中';

  try {
    const response = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, sessionId: state.sessionId, userId: 'u1001' }),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let started = false;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let index = buffer.indexOf('\n\n');
      while (index >= 0) {
        const block = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        const isStart = block.startsWith('event: start');
        if (isStart && !started) {
          started = true;
          typing.remove();
        }
        handleSseBlock(block);
        index = buffer.indexOf('\n\n');
      }
    }
    typing.remove();
    await Promise.all([refreshMetrics(), refreshTraces()]);
  } catch (error) {
    typing.remove();
    state.current.body.textContent = `请求失败：${error.message}`;
    toast('请求失败，请检查服务是否启动');
  } finally {
    state.sending = false;
    state.current = null;
    $('sendBtn').disabled = false;
    $('latencyBadge').textContent = '就绪';
  }
}

async function refreshMetrics() {
  const data = await fetch('/api/metrics').then((response) => response.json());
  $('mRequests').textContent = data.requests;
  $('mTools').textContent = data.toolCalls;
  $('mHandoff').textContent = `${data.handoffRate}%`;
  $('mLatency').textContent = `${data.avgLatencyMs} ms`;
}

async function refreshTraces() {
  const data = await fetch('/api/traces').then((response) => response.json());
  const list = $('traceList');
  list.replaceChildren();
  if (!data.items.length) {
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = '暂无请求记录';
    list.append(empty);
    return;
  }
  data.items.slice(0, 8).forEach((item) => {
    const row = document.createElement('div');
    row.className = 'trace-item';
    const top = document.createElement('div');
    top.className = 'trace-top';
    const label = document.createElement('strong');
    label.textContent = intentLabels[item.intent] || item.intent;
    const latency = document.createElement('span');
    latency.className = 'muted';
    latency.textContent = `${item.latencyMs} ms`;
    top.append(label, latency);
    const question = document.createElement('div');
    question.className = 'trace-q';
    question.textContent = `${item.input} · 工具 ${item.toolCalls} · 引用 ${item.citations}`;
    row.append(top, question);
    list.append(row);
  });
}

function scoreRow(label, value) {
  const row = document.createElement('div');
  row.className = 'bar-row';
  const name = document.createElement('span');
  name.textContent = label;
  const bar = document.createElement('div');
  bar.className = 'bar';
  const fill = document.createElement('i');
  fill.style.width = `${Math.round(value * 100)}%`;
  bar.append(fill);
  const number = document.createElement('b');
  number.textContent = `${Math.round(value * 100)}%`;
  row.append(name, bar, number);
  return row;
}

async function runEval() {
  const button = $('runEval');
  button.disabled = true;
  button.textContent = '评测中…';
  $('evalResult').textContent = '正在运行评测集…';
  try {
    const result = await fetch('/api/eval/run', { method: 'POST' }).then((response) => response.json());
    const box = $('evalResult');
    box.replaceChildren();
    const score = document.createElement('div');
    score.className = 'score';
    score.textContent = `${result.passed}/${result.total} 通过`;
    box.append(score);
    box.append(
      scoreRow('意图', result.intentAccuracy),
      scoreRow('动作', result.actionAccuracy),
      scoreRow('引用', result.documentHitRate),
      scoreRow('工具', result.toolAccuracy),
    );
    const failed = result.cases.filter((item) => !item.pass);
    if (failed.length) {
      const note = document.createElement('div');
      note.className = 'fail-case';
      note.textContent = `未通过：${failed.map((item) => item.question).join('、')}`;
      box.append(note);
    } else {
      const note = document.createElement('p');
      note.className = 'muted';
      note.textContent = '全部用例通过，评测结果已独立保存。';
      box.append(note);
    }
    toast('评测完成');
  } catch (error) {
    $('evalResult').textContent = `评测失败：${error.message}`;
  } finally {
    button.disabled = false;
    button.textContent = '运行评测集';
    await refreshMetrics();
  }
}

async function loadMeta() {
  const [knowledge, tools] = await Promise.all([
    fetch('/api/knowledge').then((response) => response.json()),
    fetch('/api/tools').then((response) => response.json()),
  ]);
  $('kbCount').textContent = `(${knowledge.items.length})`;
  $('toolCount').textContent = `(${tools.items.length})`;
  knowledge.items.forEach((item) => {
    const row = document.createElement('div');
    row.className = 'mini-item';
    const title = document.createElement('span');
    title.textContent = item.title;
    const category = document.createElement('span');
    category.textContent = item.category;
    row.append(title, category);
    $('kbList').append(row);
  });
  tools.items.forEach((item) => {
    const row = document.createElement('div');
    row.className = 'mini-item';
    const title = document.createElement('span');
    title.textContent = item.name;
    const risk = document.createElement('span');
    risk.textContent = item.risk;
    row.append(title, risk);
    $('toolList').append(row);
  });
}

function init() {
  $('sessionBadge').textContent = `会话 ${shortId(state.sessionId)}`;
  addMessage('assistant', '你好，我是星域远征的 GitHub Copilot 中文客服。\n我可以帮你查订单、查封禁状态、解答游戏规则、提交工单，复杂问题也可以转人工处理。\n\n你可以点击下方快捷问题，或直接描述遇到的情况。');
  $('sendBtn').addEventListener('click', () => sendMessage($('input').value));
  $('input').addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      sendMessage($('input').value);
    }
  });
  $('quickActions').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-question]');
    if (button) sendMessage(button.dataset.question);
  });
  $('refreshMetrics').addEventListener('click', () => {
    Promise.all([refreshMetrics(), refreshTraces()]).then(() => toast('指标已刷新'));
  });
  $('runEval').addEventListener('click', runEval);
  Promise.all([refreshMetrics(), refreshTraces(), loadMeta()]).catch((error) => toast(`初始化失败：${error.message}`));
}

init();
