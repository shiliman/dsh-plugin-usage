import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// DSH_HOME 必须在 routes.js 加载前定下（模块顶层读取 env），否则测试会扫真实会话目录、写真实方案文件
const dshHome = fs.mkdtempSync(path.join(os.tmpdir(), 'slack-route-home-'));
process.env.DSH_HOME = dshHome;
const { registerRoutes } = await import('../lib/routes.js');

function harness({ tools = null, llm = null, defaultModel = null } = {}) {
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
  registerRoutes(ctx, { slack: null });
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

test('摸鱼榜：宿主工具定义带函数（output.render / execute）时工作线程也能跑通', async () => {
  const tools = {
    getAll: () => [
      {
        name: 'memory_search',
        description: '搜索记忆',
        parameters: { type: 'object', properties: { query: { type: 'string' } } },
        output: { schema: { type: 'object' }, render: () => [{ type: 'text', text: 'ok' }] },
        execute: () => {},
      },
    ],
  };
  const routes = harness({ tools });
  const r = await call(routes.get('/plugin-usage/slack'), { url: '/plugin-usage/slack?mode=manual&days=1' });
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  assert.equal(r.body.data.compute.via, 'worker', '应走工作线程而不是退回主线程：' + r.body.data.compute.error);
  assert.equal(r.body.data.compute.error, '');
  assert.equal(r.body.data.tax.known, true);
  assert.equal(r.body.data.tax.tools, 1);
  const meow = r.body.data.rows.find((x) => x.name === 'meow-memory');
  assert.ok(meow, 'schema 税按工具名归到对应插件');
  assert.ok(meow.taxPerReq > 0);
});

test('优化方案只认当时那张榜单：同窗口重取带回来，换窗口不串', async () => {
  const llm = {
    stream: () => (async function* () {
      yield { type: 'text-delta', text: '建议：把不用的插件关掉。' };
      yield { type: 'usage', usage: { totalTokens: 12 } };
      yield { type: 'finish', reason: { kind: 'end' } };
    })(),
  };
  const defaultModel = { currentSelection: () => ({ provider: 'fake', model: 'fake-1' }) };
  const routes = harness({ llm, defaultModel });
  const now = Date.now();
  const url1 = `/plugin-usage/slack?mode=manual&from=${now - 3600000}&to=${now - 60000}`;
  const b1 = await call(routes.get('/plugin-usage/slack'), { url: url1 });
  assert.equal(b1.body.ok, true);
  assert.equal(b1.body.advice, null, '还没生成过方案');

  const gen = await call(routes.get('/plugin-usage/slack-advice'), {
    url: '/plugin-usage/slack-advice', method: 'POST', body: JSON.stringify({ id: b1.body.data.id }),
  });
  assert.equal(gen.status, 200);
  assert.equal(gen.body.ok, true);
  assert.equal(gen.body.data.boardId, b1.body.data.id);

  const b2 = await call(routes.get('/plugin-usage/slack'), { url: url1 });
  assert.ok(b2.body.advice, '同一窗口（同一 board.id）重取，方案应带回来');
  assert.equal(b2.body.advice.boardId, b2.body.data.id);
  assert.equal(b2.body.advice.text, '建议：把不用的插件关掉。');

  const url2 = `/plugin-usage/slack?mode=manual&from=${now - 7200000}&to=${now - 60000}`;
  const b3 = await call(routes.get('/plugin-usage/slack'), { url: url2 });
  assert.equal(b3.body.advice, null, '换了窗口，旧方案不能串过来');
});
