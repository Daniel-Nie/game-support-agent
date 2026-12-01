import crypto from 'node:crypto';
import { config } from './config.js';

const traces = [];
let metricsSuspended = false;
const counters = {
  requests: 0,
  toolCalls: 0,
  handoffs: 0,
  knowledge: 0,
  errors: 0,
  confirmations: 0,
  totalLatencyMs: 0,
};

const piiPatterns = [
  [/1[3-9]\d{9}/g, '1**********'],
  [/\d{17}[\dXx]/g, '***************'],
  [/[\w.-]+@[\w.-]+\.\w+/g, '***@***'],
  [/\b\d{12,19}\b/g, '****'],
];

export function maskPII(value) {
  if (typeof value !== 'string') return value;
  let out = value;
  for (const [pattern, replacement] of piiPatterns) out = out.replace(pattern, replacement);
  return out;
}

function safeExtra(extra) {
  const result = {};
  for (const [key, value] of Object.entries(extra || {})) {
    result[key] = typeof value === 'string' ? maskPII(value) : value;
  }
  return result;
}

export function log(level, message, extra = {}) {
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    message,
    ...safeExtra(extra),
  });
  if (level === 'error') console.error(line);
  else console.log(line);
}

export function newTraceId() {
  return `tr_${crypto.randomBytes(6).toString('hex')}`;
}

export function suspendMetrics(value) {
  metricsSuspended = Boolean(value);
}

export function bump(key, amount = 1) {
  if (metricsSuspended) return;
  if (key in counters) counters[key] += amount;
}

export function recordTrace(trace) {
  if (metricsSuspended) return;
  traces.unshift({ ...trace, at: new Date().toISOString() });
  if (traces.length > config.traceBuffer) traces.length = config.traceBuffer;
}

export function getTraces(limit = 20) {
  return traces.slice(0, limit);
}

export function getMetrics() {
  const count = counters.requests || 0;
  return {
    requests: count,
    toolCalls: counters.toolCalls,
    handoffs: counters.handoffs,
    knowledge: counters.knowledge,
    confirmations: counters.confirmations,
    errors: counters.errors,
    avgLatencyMs: count ? Math.round(counters.totalLatencyMs / count) : 0,
    handoffRate: count ? Number((counters.handoffs / count * 100).toFixed(1)) : 0,
    uptimeSeconds: Math.floor(process.uptime()),
  };
}
