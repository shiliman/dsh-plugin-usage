import os from 'node:os';
import path from 'node:path';
import { scan, readLast } from './lib/core.mjs';
import { registerRoutes } from './lib/routes.js';
import { attachLiveTracker } from './lib/live.mjs';
import { attachSlackSampler } from './lib/slack.mjs';

export const name = 'dsh-plugin-usage';

export const inject = ['tools'];

const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');

const textOutput = (value) => ({ schema: { type: 'object', additionalProperties: true }, render: (_args, v) => [{ type: 'text', text: String(v?.text ?? '') }] });

function summaryText(r, limit = 14) {
  const used = r.rows.filter((x) => x.n > 0).slice(0, limit);
  const zero = r.rows.filter((x) => x.n === 0);
  const lines = [];
  lines.push(`插件活跃度（近 ${r.days} 天）：${r.pluginCount} 个插件，有调用 ${r.usedCount} 个，零调用 ${r.zeroCount} 个；会话日志 ${r.files} 个，工具调用 ${r.calls} 次。`);
  lines.push('');
  lines.push('调用最多的：');
  for (const x of used) lines.push(`· ${x.name}：${x.n} 次，最后 ${new Date(x.last).toISOString().slice(0, 10)}`);
  const toolZero = zero.filter((x) => !x.uiOnly);
  if (toolZero.length) {
    lines.push('');
    lines.push(`零工具调用的工具型插件 ${toolZero.length} 个：`);
    for (const x of toolZero.slice(0, 12)) lines.push(`· ${x.name}（静态注册 ${x.staticTools} 个工具，${x.kb} KB）`);
  }
  lines.push('');
  lines.push(`完整报告：${r.mdPath}`);
  return lines.join('\n');
}

export function apply(ctx, config = {}) {
  // 状态来源：直接订阅宿主 subagent/start·end，记下真在跑的与真结束的（见 lib/live.mjs）。
  attachLiveTracker(ctx);
  let slack = null;
  try {
    slack = attachSlackSampler(ctx, { dshHome: DSH_HOME });
    // 定时器必须挂到插件生命周期上：热重载时旧 timer 被清掉，否则旧实例还在写同一份采样文件。
    if (typeof ctx.effect === 'function') {
      ctx.effect(() => () => { try { slack.stop(); } catch { /* ignore */ } });
    }
  } catch (err) {
    console.error('[dsh-plugin-usage] 摸鱼榜采样器挂载失败', err);
  }
  registerRoutes(ctx, { slack });

  ctx.inject(['tools'], (toolCtx) => {
    const tools = toolCtx.tools;
    const register = (def) => toolCtx.effect(() => tools.register(def), `dsh-plugin-usage: ${def.name}`);

    register({
      name: 'plugin_usage',
      description: '统计近 N 天各插件的工具调用次数与最后使用时间（只读事实，不禁用任何插件）。',
      parameters: {
        type: 'object',
        properties: { days: { type: 'integer', minimum: 1, maximum: 365, description: '统计窗口，默认 30 天' } },
        additionalProperties: false,
      },
      output: textOutput(),
      async execute(args = {}) {
        const days = Number.isFinite(args.days) ? Math.max(1, Math.min(365, args.days)) : 30;
        const r = await scan({ dshHome: DSH_HOME, days });
        return { text: summaryText(r), mdPath: r.mdPath, pluginCount: r.pluginCount, usedCount: r.usedCount, zeroCount: r.zeroCount, calls: r.calls };
      },
    });

    register({
      name: 'plugin_usage_report',
      description: '读取上一次插件活跃度统计的报告路径与摘要（不重新扫描）。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: textOutput(),
      async execute() {
        const r = readLast(DSH_HOME);
        if (!r) return { text: '还没有跑过统计。先调用 plugin_usage。' };
        return { text: summaryText(r), mdPath: r.mdPath, pluginCount: r.pluginCount, usedCount: r.usedCount, zeroCount: r.zeroCount, calls: r.calls };
      },
    });
  });
}
