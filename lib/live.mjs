/**
 * 子代理运行状态跟踪（宿主事件 subagent/start · subagent/end）。
 *
 * 为什么不用"日志 mtime 猜"：那只能给出近似值——长跑超过窗口会被误判成结束，
 * 中途崩掉的子代理又会在窗口内一直显示运行中。宿主的 subagent/end 是权威信号，
 * 由它落盘一份 live 表，账本扫描时优先采用；插件没收到事件时才退回启发式。
 *
 * 落盘只为两件事：面板刷新后不用等事件、宿主重启后已结束的状态不会倒退。
 * 写失败一律吞掉，不阻断主流程。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const RUNNING_STALE_MS = 12 * 60 * 60 * 1000; // 超过 12 小时还挂 running 的记录不可信

export function createLiveTracker(dshHome) {
  const dir = path.join(dshHome, 'storages', 'plugin-usage');
  const file = path.join(dir, 'subagent-live.json');
  const map = load();
  let timer = null;

  function load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      const runs = parsed && typeof parsed.runs === 'object' && parsed.runs !== null ? parsed.runs : {};
      return new Map(Object.entries(runs));
    } catch {
      return new Map();
    }
  }

  function persist() {
    if (timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      try {
        fs.mkdirSync(dir, { recursive: true });
        const runs = Object.fromEntries(map);
        fs.writeFileSync(file + '.tmp', JSON.stringify({ at: Date.now(), runs }, null, 2), 'utf8');
        fs.renameSync(file + '.tmp', file);
      } catch {
        /* 落盘失败不阻断 */
      }
    }, 800);
    if (typeof timer.unref === 'function') timer.unref();
  }

  const idOf = info => String(info?.id ?? '').replace(/^session-/, '');

  function start(info) {
    const id = idOf(info);
    if (!id) return;
    // 同一个会话可能被再次唤醒（续跑）；重开一次要覆盖上一轮的结束状态。
    map.set(id, {
      status: 'running',
      runId: String(info?.runId ?? ''),
      provider: String(info?.provider ?? ''),
      startedAt: Date.now(),
      finishedAt: 0,
      stopReason: '',
    });
    persist();
  }

  function end(info) {
    const id = idOf(info);
    if (!id) return;
    const prev = map.get(id) ?? { startedAt: 0 };
    const reason = String(info?.stopReason ?? '');
    const status = /error|fail|abort|cancel/i.test(reason) && !/completed|done|finish/i.test(reason) ? 'error' : 'done';
    map.set(id, { ...prev, status, finishedAt: Date.now(), stopReason: reason });
    persist();
  }

  /** 给账本扫描用的快照：过期 running 不返回（交回启发式，避免重启后永远"运行中"）。 */
  function snapshot() {
    const out = new Map();
    const now = Date.now();
    for (const [id, value] of map) {
      if (value?.status === 'running' && value.startedAt && now - value.startedAt > RUNNING_STALE_MS) continue;
      out.set(id, value);
    }
    return out;
  }

  return { start, end, snapshot, file };
}

const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');

export const liveTracker = createLiveTracker(DSH_HOME);

/** 挂到宿主事件上。事件名在宿主里是 subagent/start、subagent/end；收不到就静默退回启发式。 */
export function attachLiveTracker(ctx) {
  const bind = (name, fn) => {
    try {
      ctx.on(name, info => {
        try {
          fn(info);
        } catch {
          /* 监听器不能抛：会挂在事件链上 */
        }
      });
      return true;
    } catch (error) {
      try {
        ctx.logger?.warn(`plugin-usage: 订阅 ${name} 失败，状态回退到启发式：${error?.message ?? error}`);
      } catch { /* 忽略 */ }
      return false;
    }
  };
  const started = bind('subagent/start', info => liveTracker.start(info));
  const ended = bind('subagent/end', info => liveTracker.end(info));
  return { started, ended };
}
