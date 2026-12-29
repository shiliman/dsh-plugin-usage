/**
 * 「摸鱼榜」：让每个插件在资源开销的账本上排个名。
 *
 * 两类数据：
 *   1. 实时采样（attachSlackSampler）：每 1 秒测一次进程 CPU（user+system）与内存；
 *      「有工具在执行」时，这段 CPU 按在飞调用数均摊给这些调用所属的插件；
 *      工具调用前后堆内存的差记到该工具所属插件。分钟桶落盘 slack-samples.json，保留 10 天。
 *   2. 会话日志（computeSlack）：从 assistant/message 的 usage 与 tool-call 块里，
 *      把「这一轮请求的 tokens（input+output）」归给这一轮被调用的插件（多插件均摊）。
 *      另算一笔「每轮工具 schema 估算」：名字+描述+参数 JSON 的估算 token × 请求数。
 *
 * 排名：排序指数 = 资源占比 / max(调用次数占比, 1/N)
 *   资源占比 = 0.3×CPU占比 + 0.3×内存占比 + 0.4×token占比。
 *   指数越高越「摸鱼」：吃资源但不干活。两档采样共用同一套口径。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readFrames, listPlugins, extractToolNames, walk, PREFIX, BUILTIN, UI_ONLY } from './core.mjs';

export const SLACK_WEIGHTS = { cpu: 0.3, mem: 0.3, token: 0.4 };

const MINUTE = 60_000;
const KEEP_MS = 10 * 86400_000;
const TICK_MS = 1_000;
const SAVE_EVERY_MS = 20_000;

function round(n, d = 2) {
  const m = 10 ** d;
  return Math.round((Number(n) || 0) * m) / m;
}

/** 粗估 token：CJK 约 1 token/字，ASCII 约 3.5 字符/token。只用于排序，不做计费。 */
export function estimateTokens(text) {
  const s = String(text ?? '');
  let cjk = 0;
  let ascii = 0;
  for (const ch of s) {
    const cp = ch.codePointAt(0) || 0;
    if (cp >= 0x2e80) cjk++;
    else ascii++;
  }
  return Math.ceil(cjk + ascii / 3.5);
}

function toolSchemaText(def) {
  const parts = [];
  if (def && def.name) parts.push(String(def.name));
  if (def && def.description) parts.push(String(def.description));
  let params = def ? (def.parameters ?? def.inputSchema ?? def.parametersJSON) : undefined;
  if (params !== undefined) {
    try { parts.push(typeof params === 'string' ? params : JSON.stringify(params)); } catch { parts.push(String(params)); }
  }
  return parts.join('\n');
}

/** 插件名 → 工具名解析器（与 core.scan 同一套规则：PREFIX 优先 → 源码静态扫描 → 内置/未知）。 */
export function buildSlackResolver(dshHome) {
  const profileDir = path.join(dshHome, 'profiles', 'desktop');
  let plugins = [];
  try { plugins = listPlugins(profileDir); } catch { plugins = []; }
  const staticMap = new Map();
  for (const p of plugins) {
    const names = extractToolNames(p.dir);
    for (const t of names) {
      if (!staticMap.has(t)) staticMap.set(t, new Set());
      staticMap.get(t).add(p.name);
    }
  }
  const known = new Set(plugins.map((p) => p.name));
  function mapTool(tool) {
    if (!tool) return null;
    for (const [re, owner] of PREFIX) if (re.test(tool)) return owner;
    const s = staticMap.get(tool);
    if (s && s.size === 1) {
      const [o] = s;
      if (known.has(o)) return o;
    }
    if (BUILTIN.has(tool)) return '(内置)';
    return null;
  }
  return { mapTool, plugins };
}

function sampleFile(dshHome) {
  return path.join(dshHome, 'storages', 'plugin-usage', 'slack-samples.json');
}
function adviceFile(dshHome) {
  return path.join(dshHome, 'storages', 'plugin-usage', 'slack-advice.json');
}

export function readSlackAdvice(dshHome) {
  try { return JSON.parse(fs.readFileSync(adviceFile(dshHome), 'utf8')); } catch { return null; }
}
export function writeSlackAdvice(dshHome, data) {
  try {
    const f = adviceFile(dshHome);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, JSON.stringify(data, null, 2), 'utf8');
  } catch { /* 落盘失败不影响回包 */ }
}

/**
 * 实时采样器。挂一次一直跑（宿主进程内），定时落盘。
 * @returns {{ status: Function, minutes: Function, resolver: object, stop: Function, startedAt: number }}
 */
export function attachSlackSampler(ctx, options = {}) {
  const dshHome = options.dshHome || process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  const file = sampleFile(dshHome);
  const resolver = buildSlackResolver(dshHome);
  const startedAt = Date.now();

  let state = { version: 1, minutes: {} };
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (j && j.version === 1 && j.minutes && typeof j.minutes === 'object') state = j;
  } catch { /* 第一次跑：空状态 */ }

  let prevCpu = process.cpuUsage();
  let tickCount = 0;
  let lastSave = 0;
  let saveError = '';
  let hookOk = false;
  let hookError = '';
  const inflight = new Map();

  function trim(now) {
    for (const k of Object.keys(state.minutes)) {
      const t = Number(k);
      if (!Number.isFinite(t) || now - t > KEEP_MS || t - now > 5 * MINUTE) delete state.minutes[k];
    }
  }

  function save() {
    try {
      trim(Date.now());
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, updatedAt: Date.now(), minutes: state.minutes }), 'utf8');
      fs.renameSync(tmp, file);
      lastSave = Date.now();
      saveError = '';
    } catch (err) {
      saveError = String((err && err.message) || err);
    }
  }

  function bucketAt(now) {
    const key = String(Math.floor(now / MINUTE) * MINUTE);
    let b = state.minutes[key];
    if (!b) b = state.minutes[key] = { c: 0, h: 0, hn: 0, r: 0, rn: 0, cpu: {}, mem: {} };
    if (!b.cpu) b.cpu = {};
    if (!b.mem) b.mem = {};
    return b;
  }

  function tick() {
    const now = Date.now();
    const d = process.cpuUsage(prevCpu);
    prevCpu = process.cpuUsage();
    const us = (Number(d.user) || 0) + (Number(d.system) || 0);
    const mem = process.memoryUsage();
    const b = bucketAt(now);
    b.c += us;
    b.h = (Number(b.h) || 0) + mem.heapUsed;
    b.hn = (Number(b.hn) || 0) + 1;
    b.r = (Number(b.r) || 0) + mem.rss;
    b.rn = (Number(b.rn) || 0) + 1;
    if (inflight.size > 0 && us > 0) {
      const each = us / inflight.size;
      for (const rec of inflight.values()) {
        if (!rec.owner || rec.owner === '(内置)') continue;
        b.cpu[rec.owner] = (Number(b.cpu[rec.owner]) || 0) + each;
      }
    }
    tickCount++;
    if (now - lastSave >= SAVE_EVERY_MS) save();
  }

  let timer = null;
  try {
    timer = setInterval(tick, TICK_MS);
    if (timer && typeof timer.unref === 'function') timer.unref();
  } catch (err) {
    saveError = String((err && err.message) || err);
  }

  try {
    ctx.on('tools/execute', async (exec, next) => {
      const name = String((exec && exec.name) || '');
      const owner = resolver.mapTool(name);
      const key = (exec && exec.callId) ? String(exec.callId) : ('call-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8));
      const rec = { tool: name, owner, startHeap: process.memoryUsage().heapUsed };
      inflight.set(key, rec);
      try {
        return await next();
      } finally {
        inflight.delete(key);
        if (owner && owner !== '(内置)') {
          const delta = process.memoryUsage().heapUsed - rec.startHeap;
          const b = bucketAt(Date.now());
          b.mem[owner] = (Number(b.mem[owner]) || 0) + delta;
        }
      }
    });
    hookOk = true;
  } catch (err) {
    hookOk = false;
    hookError = String((err && err.message) || err);
  }

  return {
    startedAt,
    resolver,
    minutes: () => state.minutes,
    status: () => ({
      startedAt,
      now: Date.now(),
      tickCount,
      hookOk,
      hookError,
      saveError,
      sampleFile: file,
      buckets: Object.keys(state.minutes).length,
      inflight: inflight.size,
    }),
    stop: () => { try { if (timer) clearInterval(timer); } catch { /* ignore */ } save(); },
  };
}

function fmtMs(ms) {
  if (!ms) return '—';
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * 算一次摸鱼榜。纯函数（可单测）：只读 minutes + 会话日志，不改任何文件。
 */
export function computeSlack({ dshHome, minutes = {}, resolver = null, window: win, toolDefs = null, mapTool = null }) {
  const map = mapTool || (resolver && resolver.mapTool) || (() => null);
  const from = Math.max(0, Number(win && win.from) || 0);
  const to = Math.max(from, Number(win && win.to) || Date.now());
  const now = Date.now();

  // 1) 采样桶聚合
  const cpuBy = new Map();
  const memBy = new Map();
  let cpuTotalUs = 0;
  let heapSum = 0;
  let heapN = 0;
  let rssSum = 0;
  let rssN = 0;
  let buckets = 0;
  let minT = Infinity;
  let maxT = -Infinity;
  for (const [k, b] of Object.entries(minutes || {})) {
    const t = Number(k);
    if (!Number.isFinite(t) || t + MINUTE <= from || t > to) continue;
    buckets++;
    if (t < minT) minT = t;
    if (t > maxT) maxT = t;
    cpuTotalUs += Number(b.c) || 0;
    heapSum += Number(b.h) || 0;
    heapN += Number(b.hn) || 0;
    rssSum += Number(b.r) || 0;
    rssN += Number(b.rn) || 0;
    for (const [o, v] of Object.entries(b.cpu || {})) cpuBy.set(o, (cpuBy.get(o) || 0) + (Number(v) || 0));
    for (const [o, v] of Object.entries(b.mem || {})) memBy.set(o, (memBy.get(o) || 0) + (Number(v) || 0));
  }
  let cpuAttributedUs = 0;
  for (const v of cpuBy.values()) cpuAttributedUs += v;

  // 2) 会话日志：usage → 本轮 tool-call 所属插件
  const tokBy = new Map();
  const callsBy = new Map();
  const lastBy = new Map();
  let requests = 0;
  let tokensTotal = 0;
  let tokensAttributed = 0;
  let tokensUnattributed = 0;
  let callsTotal = 0;
  let filesScanned = 0;
  let filesFailed = 0;
  let sessDir = '';
  if (dshHome) {
    sessDir = path.join(dshHome, 'sessions');
    let files = [];
    try {
      files = walk(sessDir).map((p) => ({ p, m: fs.statSync(p).mtimeMs })).filter((f) => f.m >= from);
    } catch { files = []; }
    for (const f of files) {
      filesScanned++;
      try {
        readFrames(f.p, (text) => {
          for (const line of text.split('\n')) {
            if (!line || !line.includes('assistant/message')) continue;
            let o;
            try { o = JSON.parse(line); } catch { continue; }
            if (o.type !== 'assistant/message') continue;
            const t = Number(o.time) || 0;
            if (!t || t < from || t > to) continue;
            const u = (o.data && o.data.usage) || {};
            // 口径：优先用 totalTokens（input+output+cacheRead+cacheWrite）；没有该字段时才四项相加
            const total = Number(u.totalTokens) > 0
              ? Number(u.totalTokens)
              : (Number(u.inputTokens) || 0) + (Number(u.outputTokens) || 0)
                + (Number(u.cacheReadTokens) || 0) + (Number(u.cacheWriteTokens) || 0);
            requests++;
            tokensTotal += total;
            const content = (o.data && o.data.message && Array.isArray(o.data.message.content)) ? o.data.message.content : [];
            const owners = new Set();
            for (const blk of content) {
              if (!blk || blk.type !== 'tool-call' || !blk.name) continue;
              const owner = map(blk.name);
              if (!owner || owner === '(内置)') continue;
              owners.add(owner);
              callsTotal++;
              callsBy.set(owner, (callsBy.get(owner) || 0) + 1);
              const prev = lastBy.get(owner) || 0;
              if (t > prev) lastBy.set(owner, t);
            }
            if (owners.size === 0) {
              tokensUnattributed += total;
            } else {
              const each = total / owners.size;
              tokensAttributed += total;
              for (const owner of owners) tokBy.set(owner, (tokBy.get(owner) || 0) + each);
            }
          }
        });
      } catch {
        filesFailed++;
      }
    }
  }

  // 3) 静态 schema 税：每轮重复带上的工具定义（粗估）
  let taxKnown = false;
  let taxTools = 0;
  let taxError = '';
  const taxBy = new Map();
  if (Array.isArray(toolDefs)) {
    taxKnown = true;
    try {
      for (const def of toolDefs) {
        const name = def && def.name ? String(def.name) : '';
        if (!name) continue;
        const owner = map(name);
        if (!owner || owner === '(内置)') continue;
        taxTools++;
        const est = estimateTokens(toolSchemaText(def));
        taxBy.set(owner, (taxBy.get(owner) || 0) + est);
      }
    } catch (err) {
      taxKnown = false;
      taxError = String((err && err.message) || err);
    }
  }

  // 4) 行与指数
  const installed = new Set(((resolver && resolver.plugins) || []).map((p) => p.name));
  const ownerSet = new Set(installed);
  for (const m of [cpuBy, memBy, tokBy, callsBy, taxBy]) for (const k of m.keys()) ownerSet.add(k);

  const base = [...ownerSet].map((name) => ({
    name,
    cpuUs: cpuBy.get(name) || 0,
    memBytes: memBy.get(name) || 0,
    tokAssoc: tokBy.get(name) || 0,
    taxPerReq: taxBy.get(name) || 0,
    calls: callsBy.get(name) || 0,
    last: lastBy.get(name) || 0,
    uiOnly: UI_ONLY.has(name),
    installed: installed.has(name),
  }));

  let sumTok = 0;
  let sumMemPos = 0;
  for (const r of base) {
    sumTok += r.tokAssoc + r.taxPerReq * requests;
    sumMemPos += Math.max(0, r.memBytes);
  }
  let sumCalls = 0;
  for (const r of base) sumCalls += r.calls;

  const withShare = base.map((r) => {
    const token = r.tokAssoc + r.taxPerReq * requests;
    const cpuShare = cpuTotalUs > 0 ? r.cpuUs / cpuTotalUs : 0;
    const memShare = sumMemPos > 0 ? Math.max(0, r.memBytes) / sumMemPos : 0;
    const tokenShare = sumTok > 0 ? token / sumTok : 0;
    const resShare = SLACK_WEIGHTS.cpu * cpuShare + SLACK_WEIGHTS.mem * memShare + SLACK_WEIGHTS.token * tokenShare;
    return { ...r, token, cpuShare, memShare, tokenShare, resShare };
  });

  const active = withShare.filter((r) => r.calls > 0 || r.token > 0 || r.cpuUs > 0 || r.memBytes > 0);
  const N = Math.max(1, active.length);

  const rows = withShare.map((r) => {
    const callShare = sumCalls > 0 ? r.calls / sumCalls : 0;
    const index = r.calls === 0 && r.resShare === 0 ? 0 : (100 * r.resShare) / Math.max(callShare, 1 / N);
    return {
      name: r.name,
      index: round(index, 1),
      cpuMs: round(r.cpuUs / 1000, 1),
      cpuShare: round(r.cpuShare, 4),
      memKB: round(Math.max(0, r.memBytes) / 1024, 1),
      memShare: round(r.memShare, 4),
      token: Math.round(r.token),
      tokenShare: round(r.tokenShare, 4),
      tokAssoc: Math.round(r.tokAssoc),
      taxPerReq: round(r.taxPerReq, 1),
      taxTokens: Math.round(r.taxPerReq * requests),
      calls: r.calls,
      last: r.last,
      uiOnly: r.uiOnly,
      installed: r.installed,
    };
  }).sort((a, b) => b.index - a.index || b.calls - a.calls || b.token - a.token || a.name.localeCompare(b.name));

  const rankCount = rows.filter((r) => r.index > 0).length || N;

  return {
    mode: 'manual',
    generatedAt: now,
    window: { from, to, seconds: round((to - from) / 1000, 1) },
    sample: {
      buckets,
      from: minT === Infinity ? null : minT,
      to: maxT === -Infinity ? null : maxT,
      heapAvgMB: heapN ? round(heapSum / heapN / 1048576, 1) : null,
      rssAvgMB: rssN ? round(rssSum / rssN / 1048576, 1) : null,
    },
    totals: {
      cpuMs: round(cpuTotalUs / 1000, 1),
      cpuAttributedMs: round(cpuAttributedUs / 1000, 1),
      cpuUnattributedMs: round(Math.max(0, cpuTotalUs - cpuAttributedUs) / 1000, 1),
      tokens: Math.round(tokensTotal),
      tokensAttributed: Math.round(tokensAttributed),
      tokensUnattributed: Math.round(tokensUnattributed),
      calls: callsTotal,
      requests,
      rankCount: N,
      filesScanned,
      filesFailed,
    },
    tax: { known: taxKnown, tools: taxTools, error: taxError },
    rows,
    notes: [
      '指数 = 资源占比 ÷ 调用次数占比（调用占比为 0 时取 1/N）。资源占比 = 0.3×CPU占比 + 0.3×内存占比 + 0.4×token占比。',
      'CPU/内存来自 1 秒采样的实时进程数据（进程级）：工具执行期间的 CPU 按在飞调用数均摊给所属插件；内存为调用前后堆内存差（可能为负，负值按 0 计入占比与展示）。',
      'token：会话日志 usage 的 totalTokens（缺省时 input+output+cacheRead+cacheWrite 四项相加），按本轮 tool-call 所属插件均摊；taxTokens 是按名字+描述+参数估算的 schema 税 × 请求数。',
      `总 token ${Math.round(tokensTotal)}，未归属（纯内置/无工具）${Math.round(tokensUnattributed)}；未归属 CPU ${round(Math.max(0, cpuTotalUs - cpuAttributedUs) / 1000, 1)} ms。采样桶 ${buckets} 个。`,
    ],
  };
}

/** 给模型写「优化方案」的提示词：只给事实表，不给改动权限。 */
export function buildAdvicePrompt(board) {
  const top = board.rows.filter((r) => r.index > 0 || r.calls > 0).slice(0, 12);
  const lines = [];
  lines.push(`采样模式：${board.mode === 'realtime' ? '实时采样' : '手动采样'}；窗口 ${fmtMs(board.window.from)} ~ ${fmtMs(board.window.to)}（${board.window.seconds} 秒）；窗口内模型请求 ${board.totals.requests} 次，工具调用 ${board.totals.calls} 次。`);
  lines.push(`总 token ${board.totals.tokens}（未归属 ${board.totals.tokensUnattributed}）；总 CPU ${board.totals.cpuMs} ms（未归属 ${board.totals.cpuUnattributedMs} ms）；采样桶 ${board.sample.buckets} 个；rankCount=${board.totals.rankCount}。`);
  lines.push('');
  lines.push('口径：');
  for (const n of board.notes || []) lines.push('· ' + n);
  lines.push('');
  lines.push('前 12 名（按指数降序）：');
  for (const r of top) {
    lines.push(`· ${r.name}：指数 ${r.index}；调用 ${r.calls}；token ${r.token}（关联 ${r.tokAssoc} + schema估算 ${r.taxTokens}，占比 ${(r.tokenShare * 100).toFixed(1)}%）；CPU ${r.cpuMs}ms（${(r.cpuShare * 100).toFixed(1)}%）；内存增量 ${r.memKB}KB（${(r.memShare * 100).toFixed(1)}%）；最后调用 ${fmtMs(r.last)}`);
  }
  lines.push('');
  lines.push('只针对这些数据给出可执行的优化建议（最多 6 条，按收益排序）。要求：');
  lines.push('1. 每条建议开头点名插件（或「系统/未知」），引用上面的数字说明为什么；不许编造没给数字。');
  lines.push('2. 优先动「吃资源但不怎么调用」或「schema 税高、每轮都在带」的插件；给具体做法（比如关掉哪些工具/停用哪个标界面插件的工具出口/换更省 token 的替代）。');
  lines.push('3. 不确定的地方直接说「需要实测」，不要硬给结论。');
  lines.push('4. 不要给出任何要你直接动手去改文件/禁用插件的指令，这是给用户看的建议清单。');
  return { system: '你是 DSH 插件管家，擅长看 token/CPU/内存账本给「摸鱼插件」优化方案。回答用简体中文，短句，不要客套。', user: lines.join('\n') };
}

/** 调默认模型的 llm.stream 生成建议；只读。opts.signal 用于超时中止（宿主 llm.stream 支持 options.signal）。 */
export async function requestSlackAdvice(ctx, board, opts = {}) {
  const get = (name) => {
    try { return typeof ctx.get === 'function' ? ctx.get(name) : ctx[name]; } catch { return null; }
  };
  const llm = get('llm') || ctx.llm || null;
  if (!llm || typeof llm.stream !== 'function') return { ok: false, message: '拿不到模型服务（ctx.llm 不可用）' };
  let route = null;
  try {
    const dm = get('agentDefaultModel') || ctx.agentDefaultModel || null;
    const sel = dm && typeof dm.currentSelection === 'function' ? dm.currentSelection() : null;
    if (sel && sel.provider && sel.model) route = { provider: sel.provider, model: sel.model };
  } catch { route = null; }
  if (!route) return { ok: false, message: '还没有可用的默认模型：先在会话里选一次模型再回来。' };

  const { system, user } = buildAdvicePrompt(board);
  let text = '';
  let usage = null;
  let failKind = '';
  try {
    const stream = llm.stream({
      provider: route.provider,
      model: route.model,
      system,
      messages: [{ role: 'user', content: [{ type: 'text', text: user }] }],
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
    for await (const chunk of stream) {
      if (!chunk) continue;
      if (chunk.type === 'text-delta' && chunk.text) text += chunk.text;
      else if (chunk.type === 'usage' && chunk.usage) usage = chunk.usage;
      else if (chunk.type === 'finish') {
        const kind = chunk.reason && chunk.reason.kind;
        if (kind === 'error') failKind = String((chunk.reason && (chunk.reason.message || chunk.reason.error)) || 'model error');
      }
    }
  } catch (err) {
    return { ok: false, message: '模型调用失败：' + String((err && err.message) || err) };
  }
  text = text.trim();
  if (failKind) return { ok: false, message: '模型报错：' + failKind };
  if (!text) return { ok: false, message: '模型没有返回文字' };
  return {
    ok: true,
    data: {
      text,
      provider: route.provider,
      model: route.model,
      usage: usage || null,
      estimatedTokens: estimateTokens(user) + estimateTokens(text),
      at: Date.now(),
    },
  };
}
