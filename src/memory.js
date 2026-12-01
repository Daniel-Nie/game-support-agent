import crypto from 'node:crypto';
import { config } from './config.js';

const sessions = new Map();

const profiles = {
  u1001: { userId: 'u1001', nickname: '星海旅人', vip: 4, region: '华东', preferredMode: '排位赛' },
  u1002: { userId: 'u1002', nickname: '月下独酌', vip: 1, region: '华南', preferredMode: '休闲模式' },
};

export function getSession(id, userId = 'u1001') {
  const sessionId = id || `s_${crypto.randomBytes(6).toString('hex')}`;
  if (!sessions.has(sessionId)) {
    sessions.set(sessionId, {
      id: sessionId,
      userId,
      messages: [],
      summary: '',
      pending: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
  }
  return sessions.get(sessionId);
}

function compact(session) {
  if (session.messages.length <= config.session.maxMessages) return;
  const excess = session.messages.length - config.session.maxMessages;
  const old = session.messages.splice(0, excess);
  const userText = old.filter((message) => message.role === 'user').map((message) => message.content);
  session.summary = `${session.summary} ${userText.join(' / ')}`.trim().slice(-400);
}

export function appendMessage(session, role, content) {
  session.messages.push({ role, content: String(content).slice(0, 2000), ts: new Date().toISOString() });
  session.updatedAt = new Date().toISOString();
  compact(session);
}

export function getProfile(userId) {
  return profiles[userId] || { userId, nickname: '玩家', vip: 0, region: '未知', preferredMode: '未知' };
}

export function clearSession(id) {
  const session = sessions.get(id);
  if (!session) return false;
  session.messages = [];
  session.summary = '';
  session.pending = null;
  session.updatedAt = new Date().toISOString();
  return true;
}

export function listSessions() {
  return [...sessions.values()].map((session) => ({
    id: session.id,
    userId: session.userId,
    messageCount: session.messages.length,
    pending: session.pending ? session.pending.action : null,
    updatedAt: session.updatedAt,
  }));
}
