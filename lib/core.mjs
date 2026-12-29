import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const MAGIC = [0x28, 0xb5, 0x2f, 0xfd];

export function readFrames(file, onText) {
  const buf = fs.readFileSync(file);
  const cuts = [0];
  for (let i = 1; i < buf.length - 3; i++) {
    if (buf[i] === MAGIC[0] && buf[i + 1] === MAGIC[1] && buf[i + 2] === MAGIC[2] && buf[i + 3] === MAGIC[3]) cuts.push(i);
  }
  cuts.push(buf.length);
  for (let k = 0; k < cuts.length - 1; k++) {
    try { onText(zlib.zstdDecompressSync(buf.subarray(cuts[k], cuts[k + 1])).toString('utf8')); } catch { /* 尾帧不完整 */ }
  }
}

function dirSize(dir) {
  let total = 0; const stack = [dir];
  while (stack.length) {
    const d = stack.pop(); let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== '.git') stack.push(p); }
      else if (/\.(js|mjs|cjs|json)$/.test(e.name)) { try { total += fs.statSync(p).size; } catch { /* skip */ } }
    }
  }
  return total;
}

export function listPlugins(profileDir) {
  const pkg = JSON.parse(fs.readFileSync(path.join(profileDir, 'package.json'), 'utf8'));
  const deps = pkg.dependencies || {};
  const bundles = new Set(pkg.dsh?.profile?.bundles || []);
  const out = [];
  for (const name of Object.keys(deps)) {
    if (name.startsWith('@deepseek-ai/')) continue;
    const dir = path.join(profileDir, 'node_modules', name);
    if (!fs.existsSync(dir)) continue;
    let real = dir; try { real = fs.realpathSync(dir); } catch { /* skip */ }
    out.push({ name, dir: real, size: dirSize(real), bundled: bundles.has(name) });
  }
  return out;
}

export function extractToolNames(dir) {
  const names = new Set(); const stack = [dir];
  while (stack.length) {
    const d = stack.pop(); let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== '.git') stack.push(p); continue; }
      if (!/\.(js|mjs|cjs)$/.test(e.name) || e.name.endsWith('.min.js')) continue;
      let src = ''; try { src = fs.readFileSync(p, 'utf8'); } catch { continue; }
      if (!/tools\.register|register\s*\(|tools\s*:\s*\{/.test(src)) continue;
      for (const m of src.matchAll(/\bname\s*:\s*['"`]([a-z][a-z0-9_]{2,40})['"`]/g)) names.add(m[1]);
    }
  }
  return names;
}

export const BUILTIN = new Set(['job_list', 'job_output', 'job_kill', 'subagent', 'subagent_fork', 'subagent_role', 'subagent_handoff', 'windows_desktop', 'schedule_create', 'schedule_edit', 'schedule_list', 'schedule_view', 'team_task_create', 'team_task_get', 'team_task_list', 'team_task_update', 'team_task_start', 'team_task_finish', 'pwsh', 'edit', 'read', 'write', 'glob', 'grep', 'read_files', 'read_image', 'web_search', 'web_fetch', 'todo_write', 'ask_user_question', 'present', 'skill', 'list_agents', 'send_message', 'wait_agent', 'compress', 'decompress', 'search_context', 'acp_status', 'acp_cache', 'acp_read_original_image', 'create_goal', 'get_goal', 'update_goal', 'workflow', 'plugin_manager', 'cordis_inspect_list', 'cordis_inspect_query', 'subagent_roles_status', 'tool_route', 'tool_probe', 'load_workspace_dependencies']);

export const PREFIX = [
  [/^mcp__windows__/, 'dsh-windows-mcp'],
  [/^mcp__bili-duty__/, 'dsh-bili-scroll'],
  [/^memory_/, 'meow-memory'],
  [/^office_(catalog|ask)$/, 'dsh-office'],
  [/^cuigengji_/, 'dsh-cuigengji-plugin'],
  [/^qqbot_/, '@tencent-connect/dsh-qqbot'],
  [/^ego_/, 'dsh-ego-browser'],
  [/^tieba_/, 'dsh-tieba-scroll'],
  [/^bili_/, 'dsh-bili-scroll'],
  [/^pixiv_/, 'dsh-pixiv-scroll'],
  [/^toolset_/, 'toolset-gate'],
  [/^(whale_|fish_)/, 'dsh-fish-nursery'],
  [/^rule_lint/, 'dsh-rule-lint'],
  [/^(subagent_role|subagent_handoff|subagent_fork|subagent_roles_status|tool_route|tool_probe)$/, 'dsh-subagent-roles'],
  [/^(generate_image|generate_images|edit_image|find_inspiration)$/, 'dsh-image-gen'],
  [/^univer_/, 'dsh-univer-office'],
  [/^design_/, 'dsh-ui-ux-pro-max'],
  [/^oil_/, 'dsh-oil-ui'],
  [/^video_(storyboard|zoom|probe|locate|subtitles|storyboard_settings)$/, 'dsh-video-storyboard'],
  [/^gh_digest_/, 'dsh-github-digest'],
  [/^decision_/, 'dsh-decisions'],
  [/^(selfcheck|claim_log)$/, 'dsh-selfcheck'],
  [/^window_(list|shot|ocr|find)$/, 'dsh-eye'],
  [/^(send_meme|meme_list|meme_update|learn_meme)$/, 'dsh-meme'],
  [/^nailong_judge$/, 'dsh-nailong-laugh'],
  [/^fatfish_multi$/, 'dsh-fatfish-multi'],
  [/^ydsj_/, 'ydsj-panel'],
  [/^capability_switch$/, 'capability-panel'],
  [/^(drawai|excalidraw)/, 'dsh-drawai'],
  [/^doubao_/, 'dsh-doubao-painter'],
  [/^billion_/, 'billion-context'],
  [/^im_|^dsh_im_/, '@xmanrui/dsh-im'],
  [/^skills_/, '@michengai/dsh-skills-manager'],
  [/^archive_/, '@michengai/dsh-archive-manager'],
  [/^sc2_/, 'dsh-sc2-fatfish'],
  [/^pause_/, 'dsh-smooth-pause'],
  [/^windows_mcp_doctor$/, 'dsh-windows-mcp'],
];

// 界面型/网关型：本来就不靠工具调用体现价值
export const UI_ONLY = new Set(['dsh-whale-widget', 'capability-panel', 'dsh-edithere-button', 'dsh-desktop-notify-win', 'api-keys-panel', 'dsh-steer-mode-switch', 'dsh-disco-whale', 'dsh-workbench', 'dsh-cost-meter', 'dsh-plugin-curator', '@michengai/dsh-skills-manager', '@michengai/dsh-archive-manager', 'dshmarket', 'cc-safety-net', 'dsh-qq-bridge', '@tencent-connect/dsh-qqbot']);

export function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/^session.*\.jsonl\.zstd$/.test(e.name)) out.push(p);
  }
  return out;
}

export async function scan({ dshHome, days = 30 }) {
  const profileDir = path.join(dshHome, 'profiles', 'desktop');
  const sessDir = path.join(dshHome, 'sessions');
  const outDir = path.join(dshHome, 'storages', 'plugin-usage');
  const cutoff = Date.now() - days * 86400000;
  const plugins = listPlugins(profileDir);
  const staticNames = new Map();
  for (const p of plugins) staticNames.set(p.name, extractToolNames(p.dir));
  const staticMap = new Map();
  for (const [owner, names] of staticNames) for (const t of names) {
    if (!staticMap.has(t)) staticMap.set(t, new Set());
    staticMap.get(t).add(owner);
  }
  const known = new Set(plugins.map(p => p.name));
  function mapTool(tool) {
    for (const [re, owner] of PREFIX) if (re.test(tool)) return owner;
    const s = staticMap.get(tool);
    if (s && s.size === 1) { const [o] = s; if (known.has(o)) return o; }
    if (BUILTIN.has(tool)) return '(内置)';
    return null;
  }

  const files = walk(sessDir).map(p => ({ p, m: fs.statSync(p).mtimeMs })).filter(f => f.m >= cutoff);
  const stats = new Map(); let calls = 0;
  for (const f of files) {
    readFrames(f.p, text => {
      for (const line of text.split('\n')) {
        if (!line.includes('"tool/call"')) continue;
        let o; try { o = JSON.parse(line); } catch { continue; }
        if (o.type !== 'tool/call') continue;
        const name = o.data?.name; if (!name) continue;
        calls++;
        const cur = stats.get(name) || { n: 0, last: 0 }; cur.n++; if (o.time > cur.last) cur.last = o.time;
        stats.set(name, cur);
      }
    });
    await new Promise((r) => setImmediate(r));
  }

  const per = new Map(plugins.map(p => [p.name, { n: 0, last: 0, tools: new Set() }]));
  const builtin = { n: 0, last: 0, tools: new Set() };
  const unknown = [];
  for (const [tool, s] of stats) {
    const owner = mapTool(tool);
    if (owner === '(内置)') { builtin.n += s.n; if (s.last > builtin.last) builtin.last = s.last; builtin.tools.add(tool); continue; }
    if (!owner) { unknown.push({ tool, ...s }); continue; }
    const rec = per.get(owner);
    if (!rec) { unknown.push({ tool, ...s }); continue; }
    rec.n += s.n; if (s.last > rec.last) rec.last = s.last; rec.tools.add(tool);
  }

  const now = Date.now();
  const fmt = t => t ? new Date(t).toISOString().slice(0, 10) : '—';
  const ago = t => t ? Math.floor((now - t) / 86400000) : null;
  const rows = [...per.entries()].map(([name, r]) => {
    const p = plugins.find(x => x.name === name);
    return { name, n: r.n, last: r.last, usedTools: r.tools.size, staticTools: staticNames.get(name)?.size || 0, kb: Math.round((p?.size || 0) / 1024), bundled: p?.bundled, uiOnly: UI_ONLY.has(name) };
  }).sort((a, b) => b.n - a.n || b.kb - a.kb);
  const used = rows.filter(r => r.n > 0);
  const zero = rows.filter(r => r.n === 0);

  const md = [];
  md.push(`# 插件活跃度统计（近 ${days} 天）`);
  md.push('');
  md.push(`生成时间：${new Date().toLocaleString('zh-CN', { hour12: false })}；数据源：${files.length} 个会话日志；工具调用 ${calls} 次；插件 ${rows.length} 个（有调用 ${used.length} / 零调用 ${zero.length}）。`);
  md.push('');
  md.push('> 只统计事实，不自动禁用。零工具调用不等于没用——面板/挂件/设置页/命令网关这类插件本来就不经过工具调用，表里标了「界面/网关」。');
  md.push('');
  md.push('## 有调用');
  md.push('');
  md.push('| 插件 | 调用 | 最后使用 | 距今 | 用到的工具 | 静态注册工具 | 源码 KB |');
  md.push('| --- | ---: | --- | ---: | ---: | ---: | ---: |');
  for (const r of used) md.push(`| ${r.name} | ${r.n} | ${r.last ? fmt(r.last) : '—'} | ${ago(r.last)} 天 | ${r.usedTools} | ${r.staticTools} | ${r.kb} |`);
  md.push('');
  md.push('## 零工具调用');
  md.push('');
  md.push('| 插件 | 类型 | 静态注册工具 | 源码 KB |');
  md.push('| --- | --- | ---: | ---: |');
  for (const r of zero) md.push(`| ${r.name} | ${r.uiOnly ? '界面/网关（不经工具）' : '工具型'} | ${r.staticTools} | ${r.kb} |`);
  md.push('');
  md.push('## 未识别工具');
  md.push('');
  md.push(unknown.length ? unknown.sort((a, b) => b.n - a.n).map(u => `${u.tool}（${u.n} 次）`).join('、') : '无');
  md.push('');
  md.push('## 内置工具');
  md.push('');
  md.push(`${builtin.n} 次 / ${builtin.tools.size} 种。`);
  md.push('');
  md.push('## 怎么读这张表');
  md.push('');
  md.push('1. 「调用」只统计 agent 主动调用工具的次数，用户点界面按钮不算。');
  md.push('2. 「静态注册工具」是插件源码里能识别到的工具定义数量——零调用但注册工具很多，每轮仍要占工具 schema。');
  md.push('3. 「界面/网关」类的零调用是正常的：它们在设置页、侧栏或命令路径上工作。');
  md.push('4. 是否禁用由你决定；这张表只给事实。');

  fs.mkdirSync(outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const mdPath = path.join(outDir, `report-${stamp}.md`);
  fs.writeFileSync(mdPath, md.join('\n'), 'utf8');
  const summary = { generatedAt: now, days, calls, files: files.length, mdPath, pluginCount: rows.length, usedCount: used.length, zeroCount: zero.length, rows, builtin: { n: builtin.n, tools: builtin.tools.size }, unknown };
  fs.writeFileSync(path.join(outDir, 'last.json'), JSON.stringify(summary, null, 2), 'utf8');
  return { ...summary, md: md.join('\n') };
}

/** 只解第一帧，用来判断会话是不是子代理（避免全量解压 120 个文件）。 */
function firstFrame(file) {
  let buf;
  try { buf = fs.readFileSync(file); } catch { return ''; }
  let end = buf.length;
  for (let i = 4; i < buf.length - 3; i++) {
    if (buf[i] === MAGIC[0] && buf[i + 1] === MAGIC[1] && buf[i + 2] === MAGIC[2] && buf[i + 3] === MAGIC[3]) { end = i; break; }
  }
  try { return zlib.zstdDecompressSync(buf.subarray(0, end)).toString('utf8'); } catch { return ''; }
}

const SUB_STATUS_RUNNING_MS = 10 * 60 * 1000;

const PRICE_IN_PER_M = 2;   // ¥/百万 tokens，缓存未命中输入（DeepSeek 公开价）
const PRICE_OUT_PER_M = 8;  // ¥/百万 tokens，输出
const cnyOf = (input, output) => Math.round(((input * PRICE_IN_PER_M + output * PRICE_OUT_PER_M) / 1e6) * 10000) / 10000;

/**
 * 读 dsh-cost-meter 的账本，拼出 sessionId → 费用。
 *
 * 为什么要读它而不是自己算：官方价目、峰谷时段、缓存命中/写入计价、汇率全在它那边，
 * 自己抄一份价格表必然漂——实测同一批会话（token 桶完全一致）自算 ¥6.15、它算 ¥3.61，
 * 差 41% 全在单价与缓存口径上。它没记录到的会话才退回自算，并在条目上标 estimate。
 * 同一会话跨天会有多条，按 id 合并；账本缺失/解析失败返回 ok:false，由调用方标「估算」。
 */
function indexFromLedger(ledger) {
  const byId = new Map();
  for (const day of Object.values(ledger?.days ?? {})) {
    for (const s of Array.isArray(day?.sessions) ? day.sessions : []) {
      const id = String(s?.id ?? '').replace(/^session-/, '');
      if (!id) continue;
      const cur = byId.get(id) ?? { cny: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, calls: 0, days: 0 };
      cur.cny += Number(s?.costCny) || 0;
      cur.input += Number(s?.input) || 0;
      cur.output += Number(s?.output) || 0;
      cur.cacheRead += Number(s?.cacheRead) || 0;
      cur.cacheWrite += Number(s?.cacheWrite) || 0;
      cur.calls += Number(s?.calls) || 0;
      cur.days += 1;
      byId.set(id, cur);
    }
  }
  return { ok: true, count: byId.size, byId, reason: '' };
}

export function loadCostMeterIndex(dshHome) {
  const file = path.join(dshHome, 'storages', 'cost-meter', 'ledger.json');
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (error) { return { ok: false, count: 0, byId: new Map(), reason: '读不到 cost-meter 账本：' + String(error?.message ?? error) }; }
  let ledger;
  try { ledger = JSON.parse(raw); } catch (error) { return { ok: false, count: 0, byId: new Map(), reason: 'cost-meter 账本解析失败：' + String(error?.message ?? error) }; }
  return indexFromLedger(ledger);
}

/** 异步版：HTTP 路由轮询时用，避免在主线程同步读入/解析整本 cost-meter 账本。 */
export async function loadCostMeterIndexAsync(dshHome) {
  const file = path.join(dshHome, 'storages', 'cost-meter', 'ledger.json');
  let raw;
  try { raw = await fs.promises.readFile(file, 'utf8'); } catch (error) { return { ok: false, count: 0, byId: new Map(), reason: '读不到 cost-meter 账本：' + String(error?.message ?? error) }; }
  let ledger;
  try { ledger = JSON.parse(raw); } catch (error) { return { ok: false, count: 0, byId: new Map(), reason: 'cost-meter 账本解析失败：' + String(error?.message ?? error) }; }
  return indexFromLedger(ledger);
}

/**
 * 扫子代理会话账本：每个 origin==='subagent' 的会话一条，含 tokens / 工具调用 / 耗时 / 费用 / 状态。
 *
 * 状态来源两档：宿主 subagent/start·subagent/end 落盘的 live 表（权威）优先；
 * 没有 live 记录时才退回「日志 mtime + 末事件」启发式，并在 statusSource 标 heuristic。
 * 费用来源两档：dsh-cost-meter 账本优先，缺记录才自算（costSource=estimate）。
 * fork/续接会话会整段复制上一段历史事件，早于 createdAt 的 event 一律不计。
 */
export async function scanSubagents({ dshHome, days = 30, limit = 200, liveStatus = null, costIndex = null }) {
  const sessDir = path.join(dshHome, 'sessions');
  const outDir = path.join(dshHome, 'storages', 'plugin-usage');
  const cutoff = Date.now() - days * 86400000;
  const costs = costIndex ?? loadCostMeterIndex(dshHome);
  const files = walk(sessDir)
    .map((p) => ({ p, m: fs.statSync(p).mtimeMs }))
    .filter((f) => f.m >= cutoff)
    .sort((a, b) => b.m - a.m);

  const items = [];
  for (const f of files) {
    if (items.length >= limit) break;
    const headText = firstFrame(f.p);
    if (!headText.includes('"origin":"subagent"')) continue;
    let header = null; let desc = null;
    let input = 0; let output = 0; let cacheRead = 0; let cacheWrite = 0;
    let tools = 0; let turns = 0; let first = 0; let last = 0; let lastKind = ''; let dropped = 0;
    readFrames(f.p, (text) => {
      for (const line of text.split('\n')) {
        if (!line) continue;
        let o; try { o = JSON.parse(line); } catch { continue; }
        if (o.type === 'session' && !header) { header = o; continue; }
        if (o.type === 'subagent/descriptor' && !desc) { desc = o.data || {}; continue; }
        const t = Number(o.time) || 0;
        // fork / 续接：header.isSeeded 为真时会复制上一段历史，那些事件不属于本会话的账。
        if (header && header.isSeeded === true && t) {
          const born = Number(header.createdAt) || 0;
          if (born && t < born - 1000) { dropped++; continue; }
        }
        if (t) { if (!first) first = t; if (t > last) last = t; }
        if (o.type === 'assistant/message') {
          const u = (o.data && o.data.usage) || {};
          input += Number(u.inputTokens) || 0;
          output += Number(u.outputTokens) || 0;
          cacheRead += Number(u.cacheReadTokens) || 0;
          cacheWrite += Number(u.cacheWriteTokens) || 0;
        } else if (o.type === 'tool/call') tools++;
        else if (o.type === 'turn/end') { turns++; lastKind = String((o.data && o.data.reason && o.data.reason.kind) || ''); }
      }
    });
    if (!header) continue;

    const id = String(header.id);
    const live = liveStatus ? liveStatus.get(id.replace(/^session-/, '')) : null;
    const liveTrusted = live !== null && live !== undefined && !(
      live.status === 'running'
      && Date.now() - f.m > SUB_STATUS_RUNNING_MS
      && Date.now() - (Number(live.startedAt) || 0) > SUB_STATUS_RUNNING_MS
    );
    let status; let statusSource;
    if (liveTrusted) {
      status = live.status === 'running' ? 'running' : (live.status === 'error' ? 'error' : 'done');
      statusSource = 'live';
    } else {
      const running = Date.now() - f.m < SUB_STATUS_RUNNING_MS && lastKind !== 'completed' && lastKind !== 'error';
      status = running ? 'running' : (lastKind === 'error' ? 'error' : 'done');
      statusSource = 'heuristic';
    }

    const cm = costs?.byId ? costs.byId.get(id.replace(/^session-/, '')) : null;
    const cost = cm ? Math.round(cm.cny * 10000) / 10000 : cnyOf(input, output);

    items.push({
      sessionId: id,
      label: (desc && desc.label) || ('子代理 ' + id.slice(0, 8)),
      model: (desc && desc.agentModel) || '',
      provider: (desc && desc.agentProvider) || '',
      preset: header.agentPreset || '',
      parentSession: header.parentSession || '',
      tokens: { input, output, total: input + output, cacheRead, cacheWrite },
      cost,
      costSource: cm ? 'cost-meter' : 'estimate',
      tools,
      turns,
      durationMs: first && last ? Math.max(0, last - first) : 0,
      createdAt: Number(header.createdAt) || first || 0,
      when: last || f.m,
      status,
      statusSource,
      seeded: header.isSeeded === true,
      ...(dropped > 0 ? { droppedInherited: dropped } : {}),
    });
  }
  items.sort((a, b) => b.when - a.when || b.tokens.total - a.tokens.total);
  const sum = items.reduce((s, x) => ({
    tok: s.tok + x.tokens.total,
    cacheRead: s.cacheRead + x.tokens.cacheRead,
    cacheWrite: s.cacheWrite + x.tokens.cacheWrite,
    tools: s.tools + x.tools,
    ms: s.ms + x.durationMs,
    cny: s.cny + x.cost,
    costMeterHits: s.costMeterHits + (x.costSource === 'cost-meter' ? 1 : 0),
    estimateHits: s.estimateHits + (x.costSource === 'estimate' ? 1 : 0),
    liveHits: s.liveHits + (x.statusSource === 'live' ? 1 : 0),
  }), { tok: 0, cacheRead: 0, cacheWrite: 0, tools: 0, ms: 0, cny: 0, costMeterHits: 0, estimateHits: 0, liveHits: 0 });
  sum.cny = Math.round(sum.cny * 100) / 100;

  fs.mkdirSync(outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const mdPath = path.join(outDir, `subagents-${stamp}.md`);
  const md = [];
  md.push(`# 子代理账本（近 ${days} 天）`);
  md.push('');
  md.push(`生成时间：${new Date().toLocaleString('zh-CN', { hour12: false })}；共 ${items.length} 个子代理；合计 ${sum.tok} tokens（缓存读 ${sum.cacheRead} / 写 ${sum.cacheWrite}）/ ≈¥${sum.cny} / ${sum.tools} 次工具调用 / ${Math.round(sum.ms / 1000)} 秒。`);
  md.push('');
  md.push(`> 费用：${sum.costMeterHits} 条取自 dsh-cost-meter 账本（官方价目 + 峰谷 + 缓存计价）${sum.estimateHits > 0 ? `，${sum.estimateHits} 条它没有记录、退回自算（输入 ¥${PRICE_IN_PER_M}/百万、输出 ¥${PRICE_OUT_PER_M}/百万，标 estimate）` : '，无回退条目'}。${costs.ok ? '' : `⚠ ${costs.reason}，本次全部为自算估算。`}`);
  md.push(`> 状态：${sum.liveHits} 条来自宿主 subagent/start·end 事件，其余 ${items.length - sum.liveHits} 条按「日志 mtime + 末事件」推定（标 heuristic）。`);
  md.push('');
  md.push('| 子代理 | 角色 | 模型 | tokens（入/出） | 缓存读 | 工具 | 耗时 | ≈¥ | 费用来源 | 状态 | 开始 |');
  md.push('| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | --- | --- |');
  for (const x of items) {
    md.push(`| ${x.label} | ${x.preset || '—'} | ${x.model || '—'} | ${x.tokens.total}（${x.tokens.input} / ${x.tokens.output}） | ${x.tokens.cacheRead} | ${x.tools} | ${Math.round(x.durationMs / 1000)} 秒 | ${x.cost.toFixed(4)} | ${x.costSource} | ${x.status}${x.statusSource === 'heuristic' ? '（推定）' : ''} | ${new Date(x.createdAt).toLocaleString('zh-CN', { hour12: false })} |`);
  }
  md.push('');
  md.push('> 账本只读会话日志；仍在运行的子代理 tokens 是已落盘的部分，结束后重扫一次才是全量。');
  fs.writeFileSync(mdPath, md.join('\n'), 'utf8');
  const summary = { generatedAt: Date.now(), days, count: items.length, totals: sum, costMeter: { ok: costs.ok, count: costs.count, reason: costs.reason }, mdPath, items };
  fs.writeFileSync(path.join(outDir, 'subagents-last.json'), JSON.stringify(summary, null, 2), 'utf8');
  return summary;
}

export function readSubagentsLast(dshHome) {
  const p = path.join(dshHome, 'storages', 'plugin-usage', 'subagents-last.json');
  if (!fs.existsSync(p)) return null;
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; }
}

export function readLast(dshHome) {
  const p = path.join(dshHome, 'storages', 'plugin-usage', 'last.json');
  if (!fs.existsSync(p)) return null;
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; }
}
