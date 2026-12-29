/**
 * 摸鱼榜计算工作线程：把 computeSlack（同步扫描 zstd 会话日志）挪出宿主主线程。
 * 入参 workerData: { dshHome, minutes, window: { from, to }, toolDefs }
 * 出参: { ok: true, board } | { ok: false, message }
 */
import { parentPort, workerData } from 'node:worker_threads';
import { computeSlack, buildSlackResolver } from './slack.mjs';

try {
  const { dshHome, minutes = {}, window: win, toolDefs = null } = workerData || {};
  const resolver = buildSlackResolver(dshHome);
  const board = computeSlack({ dshHome, minutes, resolver, window: win, toolDefs });
  parentPort.postMessage({ ok: true, board });
} catch (err) {
  parentPort.postMessage({ ok: false, message: String((err && err.message) || err) });
}
