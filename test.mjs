import { apply } from './index.js';

const registered = new Map();
const toolCtx = {
  tools: { register: (def) => { registered.set(def.name, def); return () => { registered.delete(def.name); }; } },
  effect: (fn) => fn(),
};
const ctx = { inject: (_, fn) => fn(toolCtx) };

apply(ctx, {});
console.log('registered:', [...registered.keys()].join(', '));

for (const [name, def] of registered) {
  if (!def.output || !def.output.schema || !def.output.render) throw new Error(`${name} 缺 output.schema/render`);
  const renderOut = def.output.render({}, { text: 'x' });
  if (!Array.isArray(renderOut) || renderOut[0]?.type !== 'text') throw new Error(`${name} render 不是 text 数组`);
}

const usage = registered.get('plugin_usage');
const r = await usage.execute({ days: 7 });
if (!r.text || !r.text.includes('插件活跃度')) throw new Error('plugin_usage 输出异常');
if (!r.mdPath || !r.mdPath.endsWith('.md')) throw new Error('plugin_usage 没有报告路径');
console.log('plugin_usage ok:', r.text.split('\n')[0]);

const report = registered.get('plugin_usage_report');
const r2 = await report.execute({});
if (!r2.text || !r2.text.includes('插件活跃度')) throw new Error('plugin_usage_report 输出异常');
console.log('plugin_usage_report ok:', r2.text.split('\n')[0]);

console.log('ALL OK');
