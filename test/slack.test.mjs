import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { computeSlack, buildAdvicePrompt, estimateTokens, buildSlackResolver } from '../lib/slack.mjs';

const mapTool = (n) => {
  if (n === 'tool_a') return 'plug-a';
  if (n === 'tool_b') return 'plug-b';
  if (n === 'pwsh') return '(内置)';
  return null;
};

function frame(...events) {
  return zlib.zstdCompressSync(Buffer.from(events.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8'));
}

function msg(time, usage, content) {
  return { type: 'assistant/message', time, data: { turn: 1, step: 1, usage, message: { role: 'assistant', content } } };
}
const call = (name) => ({ type: 'tool-call', id: 'c_' + name, name, arguments: '{}' });

function fixture() {
  const dshHome = fs.mkdtempSync(path.join(os.tmpdir(), 'slack-test-'));
  const dir = path.join(dshHome, 'sessions', 'ws', 'session-1');
  fs.mkdirSync(dir, { recursive: true });
  const t0 = Date.now();
  const from = t0 - 3_600_000;
  const to = t0 - 3_000_000;
  const t = from + 60_000;
  // 两帧 zstd：第一帧一条带两个插件工具的 assistant/message；第二帧是内置/纯文本/窗口外事件
  const f1 = frame(msg(t, { inputTokens: 100, outputTokens: 20 }, [call('tool_a'), call('tool_b')]));
  const f2 = frame(
    msg(t + 1000, { inputTokens: 30, outputTokens: 10 }, [call('pwsh')]),
    msg(t + 2000, { inputTokens: 5, outputTokens: 5 }, [{ type: 'text', text: 'hi' }]),
    msg(from - 60_000, { inputTokens: 999, outputTokens: 1 }, [call('tool_a')]),
  );
  fs.writeFileSync(path.join(dir, 'session.v4.jsonl.zstd'), Buffer.concat([f1, f2]));
  return { dshHome, from, to, t };
}

test('estimateTokens: CJK 按字、ASCII 按 ~3.5 字符', () => {
  assert.equal(estimateTokens('abc'), 1);
  assert.equal(estimateTokens('摸鱼'), 2);
  assert.ok(estimateTokens('a'.repeat(350)) === 100);
  assert.equal(estimateTokens(''), 0);
});

test('computeSlack: usage 按本轮 tool-call 归属插件均摊，内置/纯文本记未归属，窗口外不计', () => {
  const { dshHome, from, to } = fixture();
  const minutes = {
    [from + 30_000]: { c: 3_000_000, h: 1_048_576, hn: 1, r: 2_097_152, rn: 1, cpu: { 'plug-a': 2_000_000 }, mem: { 'plug-a': 1024, 'plug-b': -512 } },
  };
  const b = computeSlack({
    dshHome, minutes, mapTool,
    window: { from, to },
    toolDefs: [
      { name: 'tool_a', description: 'x'.repeat(350), parameters: { type: 'object', properties: { a: { type: 'string' } } } },
      { name: 'tool_b', description: 'y', parameters: { type: 'object' } },
      { name: 'pwsh', description: 'z', parameters: { type: 'object' } },
    ],
  });
  assert.equal(b.totals.requests, 3, '窗口内 3 次 assistant/message（窗口外那次不算）');
  assert.equal(b.totals.tokens, 120 + 40 + 10);
  assert.equal(b.totals.tokensUnattributed, 40 + 10);
  assert.equal(b.totals.calls, 2);
  const a = b.rows.find((r) => r.name === 'plug-a');
  const bb = b.rows.find((r) => r.name === 'plug-b');
  assert.equal(a.calls, 1);
  assert.equal(bb.calls, 1);
  assert.equal(a.tokAssoc, 60);
  assert.equal(bb.tokAssoc, 60);
  // CPU 3s 中 2s 归 plug-a；内存 +1024 归 a，-512 归 b（正份额被忽略）
  assert.equal(a.cpuMs, 2000);
  assert.equal(bb.cpuMs, 0);
  assert.equal(a.memKB, 1);
  assert.ok(b.sample.heapAvgMB > 0);
  // plug-a 有 CPU/内存份额，指数应 > 0；plug-b 只有 token/call
  assert.ok(a.index > 0);
  assert.equal(b.tax.known, true);
  assert.equal(b.tax.tools, 2, 'pwsh 是内置不计入插件 schema 税');
  assert.equal(b.rows[0].name, 'plug-a', '按指数降序');
  assert.equal(b.rows[0].index >= b.rows[1].index, true);
  // 指数公式自洽（独立复算）
  const N = b.totals.rankCount;
  const share = {
    cpu: a.cpuShare, mem: a.memShare, tok: a.tokenShare,
  };
  const res = 0.3 * share.cpu + 0.3 * share.mem + 0.4 * share.tok;
  const idx = (100 * res) / Math.max(a.calls / b.totals.calls, 1 / N);
  assert.ok(Math.abs(a.index - idx) < 0.1, `index ${a.index} vs ${idx}`);
});

test('computeSlack: 空窗口/无采样不崩，行全为 0', () => {
  const dshHome = fs.mkdtempSync(path.join(os.tmpdir(), 'slack-empty-'));
  const b = computeSlack({ dshHome, minutes: {}, mapTool, window: { from: Date.now() - 60000, to: Date.now() } });
  assert.equal(b.totals.requests, 0);
  assert.equal(b.rows.length, 0);
  assert.equal(b.tax.known, false);
});

test('buildAdvicePrompt: 带出插件名与指数，含约束', () => {
  const { dshHome, from, to } = fixture();
  const b = computeSlack({ dshHome, minutes: {}, mapTool, window: { from, to }, toolDefs: [] });
  const p = buildAdvicePrompt(b);
  assert.match(p.user, /plug-a/);
  assert.match(p.user, /指数/);
  assert.match(p.user, /不要给出任何要你直接动手/);
});

test('buildSlackResolver: 把 memory_ 前缀解析到 meow-memory，内置到 (内置)', () => {
  const r = buildSlackResolver(path.join(os.homedir(), '.dsh'));
  assert.equal(r.mapTool('memory_search'), 'meow-memory');
  assert.equal(r.mapTool('pwsh'), '(内置)');
  assert.ok(Array.isArray(r.plugins));
});

test('computeSlack: token 口径用 totalTokens（含 cache），缺省时四项相加；负内存按 0 展示', () => {
  const dshHome = fs.mkdtempSync(path.join(os.tmpdir(), 'slack-total-'));
  const dir = path.join(dshHome, 'sessions', 'ws', 'session-1');
  fs.mkdirSync(dir, { recursive: true });
  const t0 = Date.now();
  const from = t0 - 3_600_000;
  const to = t0 - 3_000_000;
  const t = from + 60_000;
  const f1 = frame(
    // 有 totalTokens：直接用（input 100 + output 20 + cacheRead 300 = 420）
    msg(t, { inputTokens: 100, outputTokens: 20, cacheReadTokens: 300, cacheWriteTokens: 0, totalTokens: 420 }, [call('tool_a')]),
    // 没有 totalTokens：四项相加 = 10+5+1+2 = 18
    msg(t + 1000, { inputTokens: 10, outputTokens: 5, cacheReadTokens: 1, cacheWriteTokens: 2 }, [call('tool_b')]),
  );
  fs.writeFileSync(path.join(dir, 'session.v4.jsonl.zstd'), f1);
  const b = computeSlack({
    dshHome, minutes: { [from + 30_000]: { c: 0, h: 0, hn: 1, r: 0, rn: 1, cpu: {}, mem: { 'plug-a': -2048 } } },
    mapTool, window: { from, to }, toolDefs: null,
  });
  assert.equal(b.totals.tokens, 420 + 18);
  const a = b.rows.find((r) => r.name === 'plug-a');
  assert.equal(a.tokAssoc, 420);
  assert.equal(a.memKB, 0, '负的内存增量按 0 展示');
  assert.equal(a.memShare, 0);
});
