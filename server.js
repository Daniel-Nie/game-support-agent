import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { config } from './src/config.js';
import { runAgent } from './src/orchestrator.js';
import { getMetrics, getTraces, newTraceId, log } from './src/logger.js';
import { listDocs, addDoc } from './src/knowledge.js';
import { listTools } from './src/tools.js';
import { listSessions, clearSession, getSession } from './src/memory.js';
import { runEval, loadEvalSet } from './src/eval.js';

const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

const rateBuckets = new Map();

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 64 * 1024) throw new Error('请求体过大');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function rateLimited(req) {
  const ip = req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const bucket = rateBuckets.get(ip);
  if (!bucket || now > bucket.resetAt) {
    rateBuckets.set(ip, { count: 1, resetAt: now + 60_000 });
    return false;
  }
  bucket.count += 1;
  return bucket.count > config.rateLimit.perMinute;
}

function sseWrite(res, event, data) {
  if (res.writableEnded || res.destroyed) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function streamChat(req, res, body) {
  const text = String(body.message || '').trim();
  if (!text) return json(res, 400, { error: 'message 不能为空' });

  const traceId = newTraceId();
  const messageId = body.messageId || `msg_${crypto.randomBytes(5).toString('hex')}`;
  const sessionId = body.sessionId || `s_${crypto.randomBytes(6).toString('hex')}`;
  const userId = body.userId || 'u1001';

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  sseWrite(res, 'start', { traceId, sessionId, messageId });

  let response;
  try {
    response = await runAgent({ sessionId, userId, text, messageId, traceId });
  } catch (error) {
    log('error', 'chat_failed', { traceId, error: error.message });
    sseWrite(res, 'delta', { text: `服务暂时不可用：${error.message}` });
    sseWrite(res, 'end', { traceId, error: true });
    return res.end();
  }

  for (const event of response.events) {
    if (res.destroyed) break;
    if (event.type === 'delta') {
      const textValue = event.text || '';
      for (let index = 0; index < textValue.length; index += 14) {
        sseWrite(res, 'delta', { text: textValue.slice(index, index + 14) });
        await sleep(12);
      }
    } else {
      sseWrite(res, event.type, event);
    }
  }
  sseWrite(res, 'end', {
    traceId,
    sessionId,
    latencyMs: response.latencyMs,
    toolCalls: response.toolCalls,
    citations: response.citations,
  });
  res.end();
}

async function serveStatic(res, pathname) {
  const relative = decodeURIComponent(pathname).replace(/^\/+/, '') || 'index.html';
  const target = path.resolve(config.publicDir, relative);
  if (!target.startsWith(config.publicDir)) return json(res, 403, { error: '禁止访问' });
  try {
    const content = await fs.readFile(target);
    const ext = path.extname(target).toLowerCase();
    res.writeHead(200, { 'Content-Type': mimeTypes[ext] || 'application/octet-stream' });
    res.end(content);
  } catch {
    json(res, 404, { error: '资源不存在' });
  }
}

export function createServer() {
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const { pathname } = url;
      const method = req.method || 'GET';

      if (method === 'GET' && pathname === '/api/health') {
        return json(res, 200, { ok: true, service: 'starfield-github-copilot-cn', time: new Date().toISOString() });
      }
      if (rateLimited(req) && pathname.startsWith('/api/')) {
        return json(res, 429, { error: '请求过于频繁，请稍后再试' });
      }
      if (method === 'POST' && pathname === '/api/chat') {
        const body = await readBody(req);
        return await streamChat(req, res, body);
      }
      if (method === 'GET' && pathname === '/api/metrics') {
        return json(res, 200, getMetrics());
      }
      if (method === 'GET' && pathname === '/api/traces') {
        return json(res, 200, { items: getTraces(20) });
      }
      if (method === 'GET' && pathname === '/api/sessions') {
        return json(res, 200, { items: listSessions() });
      }
      if (method === 'GET' && pathname.startsWith('/api/session/')) {
        const id = pathname.split('/').pop();
        return json(res, 200, getSession(id));
      }
      if (method === 'POST' && pathname.startsWith('/api/session/') && pathname.endsWith('/clear')) {
        const id = pathname.split('/')[3];
        return json(res, 200, { cleared: clearSession(id) });
      }
      if (method === 'GET' && pathname === '/api/knowledge') {
        return json(res, 200, { items: listDocs() });
      }
      if (method === 'POST' && pathname === '/api/knowledge') {
        const body = await readBody(req);
        try {
          return json(res, 201, { doc: addDoc(body) });
        } catch (error) {
          return json(res, 400, { error: error.message });
        }
      }
      if (method === 'GET' && pathname === '/api/tools') {
        return json(res, 200, { items: listTools() });
      }
      if (method === 'GET' && pathname === '/api/eval-set') {
        return json(res, 200, { items: loadEvalSet() });
      }
      if (method === 'POST' && pathname === '/api/eval/run') {
        const result = await runEval();
        return json(res, 200, result);
      }
      if (pathname.startsWith('/api/')) return json(res, 404, { error: '接口不存在' });
      return await serveStatic(res, pathname);
    } catch (error) {
      log('error', 'http_error', { error: error.message });
      if (!res.headersSent) json(res, 500, { error: '服务内部错误' });
      else res.end();
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  createServer().listen(config.port, () => {
    log('info', 'server_started', { port: config.port, url: `http://localhost:${config.port}` });
  });
}
