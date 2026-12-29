/**
 * HTTP 路由：插件页「活跃度」标签的数据接口。
 *
 * 约束：
 *   1. webServer 可能晚于插件就绪，用 ctx.inject(['webServer']) 等；
 *   2. disposer 必须交给 ctx.effect，否则重载后 duplicate exact route。
 */
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { scan, readLast, scanSubagents, readSubagentsLast, loadCostMeterIndexAsync } from './core.mjs';
import { liveTracker } from './live.mjs';
import { listUpgradable, prepareUpgrade, pruneCache } from './upgrade.mjs';
import { computeSlack, buildSlackResolver, buildAdvicePrompt, estimateTokens, requestSlackAdvice, readSlackAdvice, writeSlackAdvice } from './slack.mjs';

const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
const SCAN_TIMEOUT_MS = 60_000;
const UPGRADE_TIMEOUT_MS = 240_000;
const COST_INDEX_TTL_MS = 3_000;
let costIndexCache = { at: 0, data: null };

/** 工具定义里可能带函数（如 output.render）：workerData 走 structuredClone，传不过去，只挑纯数据字段。 */
export function toWorkerToolDef(def) {
  try {
    if (!def || typeof def !== 'object') return null;
    const out = { name: def.name != null ? String(def.name) : '' };
    if (def.description != null) out.description = String(def.description);
    const raw = def.parameters ?? def.inputSchema ?? def.parametersJSON;
    if (raw !== undefined) {
      try { out.parameters = typeof raw === 'string' ? raw : JSON.parse(JSON.stringify(raw)); } catch { /* 坏的 schema 丢掉，不影响其它字段 */ }
    }
    return out;
  } catch { return null; }
}

/** 在工作线程里跑一次 computeSlack：扫描 zstd 会话日志是同步重活（近 1 天约 60MB、近 9 秒），不能卡宿主事件循环。 */
function buildBoardInWorker(payload, timeoutMs = 60_000) {
  return new Promise((resolve, reject) => {
    let worker;
    try {
      worker = new Worker(new URL('./slack-worker.mjs', import.meta.url), { workerData: payload });
    } catch (err) { reject(err); return; }
    let done = false;
    let timer = null;
    const finish = (fn, v) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      try { worker.terminate(); } catch { /* ignore */ }
      fn(v);
    };
    timer = setTimeout(() => finish(reject, new Error('摸鱼榜计算超时（超过 60 秒）')), timeoutMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
    worker.once('message', (m) => {
      if (m && m.ok) finish(resolve, m.board);
      else finish(reject, new Error((m && m.message) || 'worker 计算失败'));
    });
    worker.once('error', (err) => finish(reject, err));
    worker.once('exit', (code) => { if (!done) finish(reject, new Error('worker 提前退出：' + code)); });
  });
}

async function readCostIndexCached() {
  const now = Date.now();
  if (costIndexCache.data && now - costIndexCache.at < COST_INDEX_TTL_MS) return costIndexCache.data;
  const data = await loadCostMeterIndexAsync(DSH_HOME);
  costIndexCache = { at: Date.now(), data };
  return data;
}

function readBody(req, limit = 4096) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { try { req.destroy(); } catch { /* ignore */ } resolve(''); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', () => resolve(''));
  });
}

function json(res, code, body) {
  res.statusCode = code;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(JSON.stringify(body));
}

export function registerRoutes(ctx, deps = {}) {
  const slack = deps.slack || null;
  const lastBoards = new Map();
  let adviceBusy = false;
  let resolverCache = null;

  const getToolDefs = () => {
    try {
      const t = (typeof ctx.get === 'function' ? ctx.get('tools') : null) || ctx.tools || null;
      if (!t || typeof t.getAll !== 'function') return null;
      const all = t.getAll();
      return Array.isArray(all) ? all.map(toWorkerToolDef).filter(Boolean) : null;
    } catch { return null; }
  };

  const buildBoard = async (mode, params) => {
    const now = Date.now();
    let from;
    let to = now;
    if (mode === 'realtime') {
      if (!slack) throw new Error('实时采样器没有挂上（宿主加载时出错，看日志）');
      from = slack.startedAt || now;
    } else {
      const fromP = Number(params.get('from'));
      const toP = Number(params.get('to'));
      const days = Number(params.get('days'));
      if (fromP > 0 && toP > fromP) { from = fromP; to = Math.min(toP, now); }
      else if (days > 0) from = now - Math.min(365, Math.max(0.01, days)) * 86400000;
      else from = now - 7 * 86400000;
    }
    // 口径：实时采样拿本次启动以来的采样桶（CPU/内存）+ 日志；手动采样只算会话日志（token/调用/schema 税），不混入采样桶。
    const minutes = mode === 'realtime' && slack ? slack.minutes() : {};
    const window = { from, to };
    const toolDefs = getToolDefs();
    let board;
    const compute = { via: 'worker', error: '' };
    try {
      board = await buildBoardInWorker({ dshHome: DSH_HOME, minutes, window, toolDefs });
    } catch (err) {
      compute.via = 'main-thread';
      compute.error = String((err && err.message) || err);
      console.error('[dsh-plugin-usage] 摸鱼榜工作线程失败，退回主线程计算：' + compute.error);
      if (!resolverCache) resolverCache = buildSlackResolver(DSH_HOME);
      board = computeSlack({ dshHome: DSH_HOME, minutes, resolver: resolverCache, window, toolDefs });
    }
    board.compute = compute;
    if (compute.via === 'main-thread' && Array.isArray(board.notes)) {
      board.notes.push('工作线程不可用（' + compute.error + '），本次结果由主线程计算。');
    }
    board.mode = mode;
    board.sampler = slack ? slack.status() : null;
    try {
      const p = buildAdvicePrompt(board);
      board.adviceCost = { prompt: estimateTokens(p.system) + estimateTokens(p.user), reserve: 800 };
    } catch { board.adviceCost = null; }
    return board;
  };

  const whenWebServer = (route) => {
    try {
      ctx.inject(['webServer'], (webCtx) => {
        const server = webCtx.webServer;
        if (!server || typeof server.register !== 'function') return;
        try {
          webCtx.effect(() => server.register(route), 'dsh-plugin-usage: ' + route.path);
        } catch (err) {
          console.error('[dsh-plugin-usage] 路由注册失败 ' + route.path, err);
        }
      });
    } catch {
      /* 没有 webServer 就静默：工具仍可用 */
    }
  };

  whenWebServer({
    kind: 'exact',
    path: '/plugin-usage/report',
    handler: async (req, res) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { ok: false, message: '只接受 GET' });
      const r = readLast(DSH_HOME);
      if (!r) return json(res, 200, { ok: true, empty: true, data: null });
      return json(res, 200, { ok: true, empty: false, data: r });
    },
  });

  whenWebServer({
    kind: 'exact',
    path: '/plugin-usage/scan',
    handler: async (req, res) => {
      if (req.method !== 'POST') return json(res, 405, { ok: false, message: '只接受 POST' });
      try {
        const r = await Promise.race([
          scan({ dshHome: DSH_HOME, days: 30 }),
          new Promise((_, reject) => setTimeout(() => reject(new Error('扫描超时（超过 60 秒）')), SCAN_TIMEOUT_MS)),
        ]);
        return json(res, 200, { ok: true, empty: false, data: r });
      } catch (err) {
        return json(res, 500, { ok: false, message: String((err && err.message) || err) });
      }
    },
  });

  whenWebServer({
    kind: 'exact',
    path: '/plugin-usage/subagents',
    handler: async (req, res) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { ok: false, message: '只接受 GET' });
      const r = readSubagentsLast(DSH_HOME);
      if (!r) return json(res, 200, { ok: true, empty: true, data: null });
      return json(res, 200, { ok: true, empty: false, data: r });
    },
  });

  whenWebServer({
    kind: 'exact',
    path: '/plugin-usage/subagent-costs',
    handler: async (req, res) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { ok: false, message: '只接受 GET' });
      try {
        const url = new URL(req.url || '', 'http://localhost');
        const want = new Set(
          String(url.searchParams.get('ids') || '')
            .split(',')
            .map((s) => s.trim().replace(/^session-/, ''))
            .filter(Boolean)
            .slice(0, 200),
        );
        const idx = await readCostIndexCached();
        if (!idx.ok) return json(res, 200, { ok: false, message: idx.reason || '读取 cost-meter 账本失败' });
        const byId = {};
        for (const [id, v] of idx.byId) {
          if (want.size > 0 && !want.has(id)) continue;
          const tokens = (Number(v.input) || 0) + (Number(v.output) || 0)
            + (Number(v.cacheRead) || 0) + (Number(v.cacheWrite) || 0);
          byId[id] = {
            cny: Math.round((Number(v.cny) || 0) * 10000) / 10000,
            tokens,
            calls: Number(v.calls) || 0,
          };
        }
        return json(res, 200, { ok: true, data: { updatedAt: Date.now(), byId } });
      } catch (err) {
        return json(res, 500, { ok: false, message: String((err && err.message) || err) });
      }
    },
  });

  whenWebServer({
    kind: 'exact',
    path: '/plugin-usage/subagents-scan',
    handler: async (req, res) => {
      if (req.method !== 'POST') return json(res, 405, { ok: false, message: '只接受 POST' });
      try {
        const r = await Promise.race([
          scanSubagents({ dshHome: DSH_HOME, days: 30, liveStatus: liveTracker.snapshot() }),
          new Promise((_, reject) => setTimeout(() => reject(new Error('扫描超时（超过 60 秒）')), SCAN_TIMEOUT_MS)),
        ]);
        return json(res, 200, { ok: true, empty: false, data: r });
      } catch (err) {
        return json(res, 500, { ok: false, message: String((err && err.message) || err) });
      }
    },
  });

  whenWebServer({
    kind: 'exact',
    path: '/plugin-usage/upgrade-list',
    handler: async (req, res) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { ok: false, message: '只接受 GET' });
      try {
        const r = await Promise.race([
          listUpgradable({ dshHome: DSH_HOME }),
          new Promise((_, reject) => setTimeout(() => reject(new Error('查询超时（超过 60 秒）')), SCAN_TIMEOUT_MS)),
        ]);
        return json(res, 200, { ok: true, data: r });
      } catch (err) {
        return json(res, 500, { ok: false, message: String((err && err.message) || err) });
      }
    },
  });

  whenWebServer({
    kind: 'exact',
    path: '/plugin-usage/upgrade-dry-run',
    handler: async (req, res) => {
      if (req.method !== 'POST') return json(res, 405, { ok: false, message: '只接受 POST' });
      let body = {};
      try { body = JSON.parse((await readBody(req)) || '{}'); } catch { body = {}; }
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      const version = typeof body.version === 'string' ? body.version.trim() : '';
      if (!name) return json(res, 400, { ok: false, message: '缺少包名' });
      try {
        const r = await Promise.race([
          prepareUpgrade({ dshHome: DSH_HOME, name, version: version || undefined }),
          new Promise((_, reject) => setTimeout(() => reject(new Error('预演超时（超过 240 秒）')), UPGRADE_TIMEOUT_MS)),
        ]);
        return json(res, 200, { ok: true, data: r });
      } catch (err) {
        return json(res, 500, { ok: false, message: String((err && err.message) || err) });
      }
    },
  });

  whenWebServer({
    kind: 'exact',
    path: '/plugin-usage/slack',
    handler: async (req, res) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { ok: false, message: '只接受 GET' });
      try {
        const url = new URL(req.url || '', 'http://localhost');
        const mode = url.searchParams.get('mode') === 'realtime' ? 'realtime' : 'manual';
        const board = await buildBoard(mode, url.searchParams);
        // 榜单快照：生成的「优化方案」绑定到用户当时看的那一版（id 由 mode+窗口决定），换了模式/窗口不会串。
        const id = mode + ':' + board.window.from + ':' + board.window.to;
        board.id = id;
        lastBoards.set(id, board);
        while (lastBoards.size > 6) { const oldest = lastBoards.keys().next().value; lastBoards.delete(oldest); }
        // 只回绑在这张榜单上的方案：别的榜单/窗口生成的方案不拿来串。
        const stored = readSlackAdvice(DSH_HOME);
        const advice = stored && stored.boardId === board.id ? stored : null;
        return json(res, 200, { ok: true, data: board, advice });
      } catch (err) {
        return json(res, 500, { ok: false, message: String((err && err.message) || err) });
      }
    },
  });

  whenWebServer({
    kind: 'exact',
    path: '/plugin-usage/slack-advice',
    handler: async (req, res) => {
      if (req.method !== 'POST') return json(res, 405, { ok: false, message: '只接受 POST' });
      if (adviceBusy) return json(res, 409, { ok: false, message: '上一次生成还没有结束' });
      let body = {};
      try { body = JSON.parse((await readBody(req)) || '{}'); } catch { body = {}; }
      const id = typeof body.id === 'string' ? body.id : '';
      const board = id ? (lastBoards.get(id) || null) : null;
      if (!board) return json(res, 409, { ok: false, message: '榜单已更新或过期，请先刷新出最新榜单再生成' });
      adviceBusy = true;
      const ac = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; try { ac.abort(); } catch { /* ignore */ } }, 180_000);
      if (timer && typeof timer.unref === 'function') timer.unref();
      try {
        // 超时走 AbortController：等底层 stream 真正结束（settle）后才在 finally 解锁，避免超时后又开出第二个计费请求。
        const r = await requestSlackAdvice(ctx, board, { signal: ac.signal });
        if (timedOut) return json(res, 200, { ok: false, message: '生成超时（超过 180 秒），已中止模型请求' });
        if (!r.ok) return json(res, 200, { ok: false, message: r.message });
        const data = { ...r.data, mode: board.mode, window: board.window, boardId: board.id };
        writeSlackAdvice(DSH_HOME, data);
        return json(res, 200, { ok: true, data });
      } catch (err) {
        if (timedOut) return json(res, 200, { ok: false, message: '生成超时（超过 180 秒），已中止模型请求' });
        return json(res, 500, { ok: false, message: String((err && err.message) || err) });
      } finally {
        clearTimeout(timer);
        adviceBusy = false;
      }
    },
  });

  whenWebServer({
    kind: 'exact',
    path: '/plugin-usage/upgrade-cache-prune',
    handler: async (req, res) => {
      if (req.method !== 'POST') return json(res, 405, { ok: false, message: '只接受 POST' });
      try {
        const r = pruneCache({ dshHome: DSH_HOME });
        return json(res, 200, { ok: true, data: r });
      } catch (err) {
        return json(res, 500, { ok: false, message: String((err && err.message) || err) });
      }
    },
  });
}
