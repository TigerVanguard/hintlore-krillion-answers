#!/usr/bin/env node
// Hintlore · Krillion 当日答案稀有度抓取器
// 抓 /api/today 拿期号+题面，抓 /api/answer-popularity 拿每题「答案→提交人数」
// ⚠️ krillion.io/robots.txt = "Disallow: /api/"。默认遵守；要抓必须显式设 RESPECT_ROBOTS=0。

import { mkdirSync, writeFileSync, readdirSync, unlinkSync, existsSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';

const BASE = 'https://krillion.io';
const UA = 'HintloreBot/1.0 (+https://hintlore.com/about)';
const RESPECT_ROBOTS = process.env.RESPECT_ROBOTS !== '0';
const KEEP_RAW_DAYS = Number(process.env.KEEP_RAW_DAYS || 90);

async function robotsDisallows(pathname) {
  if (!RESPECT_ROBOTS) return false;
  try {
    const res = await fetch(`${BASE}/robots.txt`, { headers: { 'User-Agent': UA } });
    if (!res.ok) return false;
    const rules = [];
    let star = false;
    for (const line of (await res.text()).split('\n')) {
      const l = line.replace(/#.*$/, '').trim();
      const ua = /^user-agent:\s*(.+)$/i.exec(l);
      if (ua) { star = ua[1].trim() === '*'; continue; }
      const dis = /^disallow:\s*(.*)$/i.exec(l);
      if (dis && star && dis[1].trim()) rules.push(dis[1].trim());
    }
    return rules.some((p) => pathname.startsWith(p));
  } catch { return false; }
}

async function getJson(pathname) {
  const url = BASE + pathname;
  const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
  return res.json();
}

if (await robotsDisallows('/api/')) {
  console.error('robots.txt 写着 Disallow: /api/ —— 按站方声明，本次不抓。');
  console.error('若你已自行评估并接受风险，在仓库 Settings → Secrets and variables →');
  console.error('Actions → Variables 里加 RESPECT_ROBOTS=0，再重跑。');
  process.exit(2);
}

const today = await getJson('/api/today');
const date = today.date;
const prompts = Array.isArray(today.prompts) ? today.prompts : [];
const text = new Map(prompts.map((p) => [p.id, p.text]));

const raw = await getJson(`/api/answer-popularity?date=${date}`);
if (raw.date !== date) throw new Error(`接口返回日期 ${raw.date} 与今日 ${date} 不符`);

const slots = Object.entries(raw.prompts || {}).map(([id, map]) => {
  const entries = Object.entries(map).filter(([, c]) => Number.isFinite(c) && c > 0);
  if (!entries.length) return { id, prompt: text.get(id) ?? null, tieCount: 0, answers: [] };
  const min = Math.min(...entries.map(([, c]) => c));
  const rarest = entries.filter(([, c]) => c === min).map(([a]) => a).sort();
  return {
    id,
    prompt: text.get(id) ?? null,
    minCount: min,
    tieCount: rarest.length,
    answers: rarest,
    totalAnswers: entries.length,
    totalSubmissions: entries.reduce((s, [, c]) => s + c, 0),
  };
}).sort((a, b) => a.id.localeCompare(b.id));

if (slots.length !== 7) {
  console.error(`只解析到 ${slots.length} 题，应为 7 题，结构可能变了`);
  process.exit(1);
}

const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '') + 'Z';
const summary = {
  date,
  diveNumber: today.dayNumber ?? null,
  resetsAt: today.resetsAt ?? null,
  asOf: raw.asOf ?? null,
  fetchedAt: new Date().toISOString(),
  converged: slots.every((s) => (s.tieCount ?? 99) <= 3),
  slots,
};

mkdirSync('data/summary', { recursive: true });
mkdirSync('data/raw', { recursive: true });
writeFileSync(`data/raw/${date}T${stamp}.json.gz`, gzipSync(JSON.stringify(raw)));
writeFileSync(`data/summary/${date}.json`, JSON.stringify(summary, null, 2) + '\n');
writeFileSync('data/latest.json', JSON.stringify(summary, null, 2) + '\n');

const cutoff = new Date(Date.now() - KEEP_RAW_DAYS * 864e5).toISOString().slice(0, 10);
for (const f of readdirSync('data/raw')) {
  if (f.slice(0, 10) < cutoff) { unlinkSync(join('data/raw', f)); console.log(`清理旧档 ${f}`); }
}

console.log(`Dive #${summary.diveNumber} · ${date} · asOf ${summary.asOf}`);
for (const s of slots) {
  console.log(`  ${s.id}  最少 ${s.minCount} 人 · 并列 ${s.tieCount} 个 · ${s.answers.slice(0, 4).join(' / ')}`);
}
if (!summary.converged) console.log('（并列较多，说明板子还没收敛，晚点这次会更准）');
