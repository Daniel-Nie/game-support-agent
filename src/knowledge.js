import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { bump } from './logger.js';

const kbPath = path.join(config.dataDir, 'knowledge.json');
let docs = JSON.parse(fs.readFileSync(kbPath, 'utf8'));
const cache = new Map();

function tokenize(text) {
  const lower = String(text || '').toLowerCase();
  const tokens = [];
  tokens.push(...(lower.match(/[a-z0-9]+/g) || []));
  for (const run of lower.match(/[\u4e00-\u9fa5]{2,}/g) || []) {
    for (let i = 0; i < run.length; i += 1) {
      tokens.push(run[i]);
      if (i < run.length - 1) tokens.push(run.slice(i, i + 2));
    }
  }
  return tokens;
}

function fieldVector(doc) {
  const vector = new Map();
  for (const token of tokenize(doc.title)) add(vector, token, 3);
  for (const token of tokenize(doc.tags.join(' '))) add(vector, token, 4);
  for (const token of tokenize(doc.content)) add(vector, token, 1);
  return vector;
}

function add(map, key, amount) {
  map.set(key, (map.get(key) || 0) + amount);
}

const vectors = new Map(docs.map((doc) => [doc.id, fieldVector(doc)]));

const df = new Map();
for (const vector of vectors.values()) {
  for (const token of vector.keys()) add(df, token, 1);
}
const idf = new Map();
for (const [token, count] of df) {
  idf.set(token, Math.log((docs.length + 1) / (count + 1)) + 1);
}

function similarity(queryTokens, docVector) {
  const q = new Map();
  for (const token of queryTokens) add(q, token, 1);
  let dot = 0;
  let qNorm = 0;
  let dNorm = 0;
  for (const [token, count] of q) {
    const weight = count * (idf.get(token) || 1);
    qNorm += weight * weight;
    const docWeight = docVector.get(token);
    if (docWeight) dot += weight * docWeight * (idf.get(token) || 1);
  }
  for (const weight of docVector.values()) dNorm += weight * weight;
  const cosine = qNorm && dNorm ? dot / (Math.sqrt(qNorm) * Math.sqrt(dNorm)) : 0;
  const unique = new Set(queryTokens);
  const hits = [...unique].filter((token) => docVector.has(token)).length;
  const coverage = unique.size ? hits / unique.size : 0;
  return Math.max(0, Math.min(1, cosine * 0.7 + coverage * 0.3));
}

export function retrieve(query, options = {}) {
  const key = `${query}|${options.category || ''}`;
  if (cache.has(key)) {
    bump('cacheHits');
    return cache.get(key);
  }
  const tokens = tokenize(query);
  let scored = docs.map((doc) => ({
    doc,
    score: similarity(tokens, vectors.get(doc.id)),
  }));
  if (options.category) {
    scored = scored.filter((item) => item.doc.category === options.category);
  }
  scored.sort((a, b) => b.score - a.score);
  const top = scored.slice(0, options.topK || config.retrieval.topK);
  cache.set(key, top);
  return top;
}

export function bestSnippets(query, doc, limit = config.retrieval.maxSnippets) {
  const tokens = new Set(tokenize(query));
  const sentences = doc.content.split(/(?<=[。！？；\n])/).map((s) => s.trim()).filter(Boolean);
  const scored = sentences.map((sentence, index) => {
    const sentenceTokens = tokenize(sentence);
    const overlap = [...tokens].filter((token) => sentenceTokens.includes(token)).length;
    return { sentence, index, overlap };
  });
  scored.sort((a, b) => b.overlap - a.overlap);
  return scored
    .slice(0, limit)
    .sort((a, b) => a.index - b.index)
    .map((item) => item.sentence);
}

export function listDocs() {
  return docs.map(({ id, title, category, tags, source, updatedAt }) => ({
    id, title, category, tags, source, updatedAt,
  }));
}

export function getDoc(id) {
  return docs.find((doc) => doc.id === id);
}

export function addDoc(input) {
  if (!input.title || !input.content) throw new Error('title 与 content 必填');
  const doc = {
    id: `kb-${String(docs.length + 1).padStart(3, '0')}`,
    title: input.title,
    category: input.category || '其他',
    tags: Array.isArray(input.tags) ? input.tags : [],
    source: input.source || '人工录入',
    updatedAt: new Date().toISOString().slice(0, 10),
    content: input.content,
  };
  docs.push(doc);
  vectors.set(doc.id, fieldVector(doc));
  for (const token of vectors.get(doc.id).keys()) add(df, token, 1);
  for (const [token, count] of df) {
    idf.set(token, Math.log((docs.length + 1) / (count + 1)) + 1);
  }
  cache.clear();
  fs.writeFileSync(kbPath, `${JSON.stringify(docs, null, 2)}\n`, 'utf8');
  return doc;
}
