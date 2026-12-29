import test from 'node:test';
import assert from 'node:assert/strict';
import { registerRoutes } from '../lib/routes.js';

function harness({ slack = null, tools = null, llm = null, defaultModel = null } = {}) {
  const routes = new Map();
  const ctx = {
    inject(names, cb) { cb({ webServer: { register(route) { routes.set(route.path, route); return () => {}; } }, effect(fn) { return fn && fn(); } }); },
    effect(fn) { return fn && fn(); },
    get(name) {
      if (name === 'tools') return tools;
      if (name === 'llm') return llm;
      if (name === 'agentDefaultModel') return defaultModel;
      return null;
    },
    on() { return () => {}; },
  };
  registerRoutes(ctx, { slack });
  return routes;
}

function call(route, { url, method = 'GET', body } = {}) {
  return new Promise((resolve, reject) => {
    const req = {
      method, url,
      on(ev, cb) {
        if (ev === 'data' && body) cb(Buffer.from(body));
        if (ev === 'end') cb();
      },
      destroy() {},
    };
    const res = {
      statusCode: 200, headers: {},
      setHeader(k, v) { this.headers[k] = v; },
      end(s) { try { resolve({ status: this.statusCode, body: JSON.parse(s) }); } catch (e) { reject(e); } },
    };
    Promise.resolve(route.handler(req, res)).catch(reject);
  });
}

test('GET /plugin-usage/slack?mode=manual 返回 board 结构', async () => {
  const routes = harness();
  const route = routes.get('/plugin-usage/slack');
  assert.ok(route, '路由已注册');
  const r = await call(route, { url: '/plugin-usage/slack?mode=manual&days=1' });
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  assert.equal(r.body.data.mode, 'manual');
  assert.ok(Math.abs(r.body.data.window.seconds - 86400) <= 2);
  assert.ok(Array.isArray(r.body.data.rows));
  assert.ok(r.body.data.totals && typeof r.body.data.totals.requests === 'number');
  assert.ok(r.body.data.adviceCost === null || typeof r.body.data.adviceCost.prompt === 'number');
});

test('GET /plugin-usage/slack?mode=realtime 无采样器时报 500 而不是崩', async () => {
  const routes = harness();
  const r = await call(routes.get('/plugin-usage/slack'), { url: '/plugin-usage/slack?mode=realtime' });
  assert.equal(r.status, 500);
  assert.equal(r.body.ok, false);
  assert.match(r.body.message, /实时采样器/);
});

test('POST /plugin-usage/slack-advice 无模型服务时返回 ok:false 说明', async () => {
  const routes = harness({ slack: { startedAt: Date.now() - 60000, minutes: () => ({}), status: () => ({}) } });
  // 先拿一份 board（带 id），再带 id 去生成：生成绑定到用户当时看的那一版
  const b = await call(routes.get('/plugin-usage/slack'), { url: '/plugin-usage/slack?mode=manual&days=1' });
  assert.equal(b.body.ok, true);
  assert.ok(b.body.data.id, 'board 带 id');
  const r = await call(routes.get('/plugin-usage/slack-advice'), { url: '/plugin-usage/slack-advice', method: 'POST', body: JSON.stringify({ id: b.body.data.id }) });
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, false);
  assert.match(r.body.message, /拿不到模型服务/);
});

test('POST /plugin-usage/slack-advice 不带 id / id 过期 → 409，不会拿别的榜单生成', async () => {
  const routes = harness();
  const r = await call(routes.get('/plugin-usage/slack-advice'), { url: '/plugin-usage/slack-advice', method: 'POST', body: '{}' });
  assert.equal(r.status, 409);
  assert.equal(r.body.ok, false);
  assert.match(r.body.message, /刷新/);
});
