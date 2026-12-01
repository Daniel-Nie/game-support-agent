import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const config = {
  root,
  port: Number(process.env.PORT || 8787),
  dataDir: path.join(root, 'data'),
  publicDir: path.join(root, 'public'),
  retrieval: {
    topK: 3,
    minConfidence: 0.3,
    maxSnippets: 3,
  },
  session: {
    maxMessages: 20,
  },
  rateLimit: {
    perMinute: 30,
  },
  traceBuffer: 200,
};
