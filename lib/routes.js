/**
 * HTTP 路由：插件页「活跃度」标签的数据接口。
 *
 * 约束：
 *   1. webServer 可能晚于插件就绪，用 ctx.inject(['webServer']) 等；
 *   2. disposer 必须交给 ctx.effect，否则重载后 duplicate exact route。
 */
import os from 'node:os';
import path from 'node:path';
import { scan, readLast, scanSubagents, readSubagentsLast } from './core.mjs';
import { liveTracker } from './live.mjs';
import { listUpgradable, prepareUpgrade, pruneCache } from './upgrade.mjs';

const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
const SCAN_TIMEOUT_MS = 60_000;
const UPGRADE_TIMEOUT_MS = 240_000;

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

export function registerRoutes(ctx) {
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
