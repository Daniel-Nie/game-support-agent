import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { runAgent } from './orchestrator.js';
import { newTraceId, suspendMetrics } from './logger.js';

const evalPath = path.join(config.dataDir, 'eval-set.json');

export function loadEvalSet() {
  return JSON.parse(fs.readFileSync(evalPath, 'utf8'));
}

export async function runEval({ userId = 'u1001' } = {}) {
  const set = loadEvalSet();
  const results = [];
  suspendMetrics(true);
  try {
    for (let index = 0; index < set.length; index += 1) {
      const item = set[index];
      const traceId = newTraceId();
      const response = await runAgent({
        sessionId: `eval_${index}_${traceId}`,
        userId,
        text: item.question,
        messageId: `eval_${index}_${traceId}`,
        traceId,
      });
      const meta = response.events.find((event) => event.type === 'meta' && event.intent);
      const citationEvent = response.events.find((event) => event.type === 'citation');
      const toolEvent = response.events.find((event) => event.type === 'tool');
      const checks = {
        intent: meta?.intent === item.expectedIntent,
        action: item.expectedAction ? meta?.action === item.expectedAction : true,
        document: item.expectedDocId
          ? Boolean(citationEvent?.items?.some((citation) => citation.id === item.expectedDocId))
          : true,
        tool: item.expectedTool ? toolEvent?.tool === item.expectedTool : true,
      };
      results.push({
        question: item.question,
        expected: {
          intent: item.expectedIntent,
          action: item.expectedAction || null,
          document: item.expectedDocId || null,
          tool: item.expectedTool || null,
        },
        actual: {
          intent: meta?.intent || null,
          action: meta?.action || null,
          document: citationEvent?.items?.[0]?.id || null,
          tool: toolEvent?.tool || null,
        },
        checks,
        pass: Object.values(checks).every(Boolean),
      });
    }
  } finally {
    suspendMetrics(false);
  }

  const rate = (key) => {
    const relevant = results.filter((_, index) => {
      const item = set[index];
      return key === 'intent' || key === 'action' ? true
        : key === 'document' ? Boolean(item.expectedDocId)
          : Boolean(item.expectedTool);
    });
    if (!relevant.length) return 1;
    return Number((relevant.filter((item) => item.checks[key]).length / relevant.length).toFixed(3));
  };

  return {
    total: results.length,
    passed: results.filter((item) => item.pass).length,
    passRate: Number((results.filter((item) => item.pass).length / results.length).toFixed(3)),
    intentAccuracy: rate('intent'),
    actionAccuracy: rate('action'),
    documentHitRate: rate('document'),
    toolAccuracy: rate('tool'),
    cases: results,
  };
}
