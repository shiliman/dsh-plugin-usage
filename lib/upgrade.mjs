/**
 * 升级预演（upgrade-dry-run）——只读核算，不执行升级。
 *
 * 回答四件事：
 *   1. 哪些包有新版本（registry dist-tags.latest vs 现装版本）
 *   2. 升上去本地补丁会怎样（复用 plugin-patch-kit 的 rebase.ps1）
 *   3. 台账还准不准（marker 命中数、baselineVersion 是否过期）
 *   4. 工具参数被删/改名后，本机 skill 里还有谁在调旧参数（文件:行号）
 *
 * 硬边界：不跑 npm install、不跑包的 prepare 脚本、不 eval、不动 node_modules、
 * 不 set_plugin；下载只落在 storages/plugin-usage/upgrade-dry-run/。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

const REGISTRY = 'https://registry.npmjs.org';
const FETCH_TIMEOUT_MS = 8000;
const DOWNLOAD_TIMEOUT_MS = 90_000;
const LIST_CACHE_MS = 10 * 60 * 1000;
const MAX_SCAN_FILES = 400;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const CACHE_MAX_BYTES = 200 * 1024 * 1024;
const CACHE_MAX_AGE_DAYS = 30;

const NAME_RE = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/;
const VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

const encName = (name) => (name.startsWith('@') ? name.replace('/', '%2f') : name);

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function run(cmd, args, { cwd, timeout = 60_000 } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      resolve({ code: -1, stdout: '', stderr: String(err && err.message) });
      return;
    }
    let out = '';
    let err = '';
    const timer = setTimeout(() => { try { child.kill(); } catch { /* ignore */ } }, timeout);
    child.stdout.on('data', (d) => { out += String(d); if (out.length > 4_000_000) out = out.slice(-1_000_000); });
    child.stderr.on('data', (d) => { err += String(d); if (err.length > 200_000) err = err.slice(-100_000); });
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, stdout: out, stderr: String(e && e.message) }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout: out, stderr: err }); });
  });
}

async function spawnPwsh(scriptPath, args) {
  const tries = ['pwsh', 'powershell.exe'];
  let last = null;
  for (const exe of tries) {
    const r = await run(exe, ['-NoProfile', '-NonInteractive', '-File', scriptPath, ...args], { timeout: 120_000 });
    if (r.code !== -1 || !/ENOENT|not recognized/i.test(r.stderr)) return r;
    last = r;
  }
  return last || { code: -1, stdout: '', stderr: '找不到 pwsh / powershell' };
}

/** 依赖规格 → 类型与本地根目录 */
export function dependencyRoot(profileDir, name, spec) {
  const s = String(spec || '');
  const nm = path.join(profileDir, 'node_modules', name.replace('/', path.sep));
  if (s.startsWith('link:')) {
    const p = s.slice(5).replace(/^file:/, '');
    return { kind: 'local', upstream: 'link', root: path.resolve(profileDir, p) };
  }
  if (s.startsWith('file:')) {
    const p = s.slice(5);
    const abs = path.resolve(profileDir, p);
    if (abs.toLowerCase().endsWith('.tgz')) return { kind: 'local', upstream: 'file-tgz', root: nm };
    return { kind: 'local', upstream: 'file-dir', root: abs };
  }
  return { kind: 'npm', upstream: 'npm', root: nm, range: s };
}

export function readProfileDeps(dshHome) {
  const profileDir = path.join(dshHome, 'profiles', 'desktop');
  const pkg = readJson(path.join(profileDir, 'package.json'));
  const deps = (pkg && pkg.dependencies) || {};
  return { profileDir, deps };
}

export function installedVersion(root) {
  const pkg = readJson(path.join(root, 'package.json'));
  return pkg && typeof pkg.version === 'string' ? pkg.version : null;
}

export function readLedger(dshHome) {
  const file = path.join(dshHome, 'skills', 'plugin-patch-kit', 'ledger.json');
  const j = readJson(file);
  if (!j || !Array.isArray(j.entries)) return { file, ok: false, entries: [] };
  return { file, ok: true, entries: j.entries };
}

function cmpVersion(a, b) {
  const pa = String(a).split(/[.+-]/).map((x) => parseInt(x, 10));
  const pb = String(b).split(/[.+-]/).map((x) => parseInt(x, 10));
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (Number.isNaN(x) || Number.isNaN(y)) return 0;
    if (x > y) return 1;
    if (x < y) return -1;
  }
  return 0;
}

function cacheRoot(dshHome) {
  return path.join(dshHome, 'storages', 'plugin-usage', 'upgrade-dry-run');
}

function dirBytes(dir) {
  let total = 0;
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop();
    let entries = [];
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const p = path.join(cur, e.name);
      if (e.isDirectory()) stack.push(p);
      else { try { total += fs.statSync(p).size; } catch { /* ignore */ } }
    }
  }
  return total;
}

/** 缓存目录名形如 `name@1.2.3`；scope 的 `/` 会被替换成 `_`。 */
function splitCacheName(dirName) {
  const at = dirName.lastIndexOf('@');
  if (at <= 0) return null;
  return { pkg: dirName.slice(0, at), version: dirName.slice(at + 1) };
}

/**
 * 清缓存。三条规则：
 *   1. 每个包只留最新一个版本（keepPackage 指向本次要预演的包，同包其它版本先删）；
 *   2. 超过 30 天没动过的直接删；
 *   3. 总量超过 200 MB 时，按最久未用删到上限以内。
 * 删不掉（被占用）就跳过，不抛错；返回删了哪些、释放多少。
 */
export function pruneCache({ dshHome, keepPackage = null } = {}) {
  const root = cacheRoot(dshHome);
  const result = { ok: true, root, removed: [], freed: 0, kept: 0, bytes: 0 };
  let dirs = [];
  try {
    dirs = fs.readdirSync(root, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => {
        const full = path.join(root, e.name);
        let mtime = 0;
        try { mtime = fs.statSync(full).mtimeMs; } catch { /* ignore */ }
        const parts = splitCacheName(e.name);
        return { name: e.name, full, mtime, pkg: parts && parts.pkg, version: parts && parts.version };
      });
  } catch {
    return result;
  }

  const drop = new Set();
  const byPkg = new Map();
  for (const d of dirs) {
    if (!d.pkg || !d.version) continue;
    if (!byPkg.has(d.pkg)) byPkg.set(d.pkg, []);
    byPkg.get(d.pkg).push(d);
  }
  const keepKey = keepPackage ? keepPackage.replace(/[\\/:*?"<>|]/g, '_') : null;
  for (const [pkg, list] of byPkg) {
    if (keepKey && pkg === keepKey) continue;
    list.sort((a, b) => cmpVersion(b.version, a.version));
    list.slice(1).forEach((d) => drop.add(d));
  }

  const now = Date.now();
  const maxAge = CACHE_MAX_AGE_DAYS * 24 * 3600 * 1000;
  for (const d of dirs) {
    if (!drop.has(d) && now - d.mtime > maxAge) drop.add(d);
  }

  const sizes = new Map();
  let total = 0;
  for (const d of dirs) {
    if (drop.has(d)) continue;
    const size = dirBytes(d.full);
    sizes.set(d, size);
    total += size;
  }
  if (total > CACHE_MAX_BYTES) {
    dirs.filter((d) => !drop.has(d)).sort((a, b) => a.mtime - b.mtime).forEach((d) => {
      if (total <= CACHE_MAX_BYTES) return;
      drop.add(d);
      total -= sizes.get(d) || 0;
    });
  }

  for (const d of dirs) {
    if (!drop.has(d)) continue;
    const size = dirBytes(d.full);
    try {
      fs.rmSync(d.full, { recursive: true, force: true });
      result.removed.push(d.name);
      result.freed += size;
    } catch { /* 删不掉就留着，下次再试 */ }
  }
  result.kept = dirs.length - result.removed.length;
  result.bytes = dirs
    .filter((d) => !drop.has(d))
    .reduce((sum, d) => sum + (sizes.get(d) || dirBytes(d.full)), 0);
  return result;
}

const latestCache = new Map();

async function fetchLatest(name) {
  const hit = latestCache.get(name);
  if (hit && Date.now() - hit.at < LIST_CACHE_MS) return hit.value;
  let value;
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
    const res = await fetch(REGISTRY + '/' + encName(name) + '/latest', {
      signal: ctrl.signal,
      headers: { accept: 'application/json' },
    });
    clearTimeout(t);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const j = await res.json();
    value = { version: typeof j.version === 'string' ? j.version : null };
  } catch (err) {
    value = { version: null, reason: '无法判定：registry 不可达（' + String((err && err.message) || err) + '）' };
  }
  latestCache.set(name, { at: Date.now(), value });
  return value;
}

/** 哪些包可升级：只对 npm 规格的依赖查 registry；本地包单列「无上游」 */
export async function listUpgradable({ dshHome }) {
  const { profileDir, deps } = readProfileDeps(dshHome);
  const ledger = readLedger(dshHome);
  const patchCount = new Map();
  for (const e of ledger.entries) patchCount.set(e.plugin, (patchCount.get(e.plugin) || 0) + 1);

  const names = Object.keys(deps).sort();
  const rows = [];
  const queue = [];
  for (const name of names) {
    const info = dependencyRoot(profileDir, name, deps[name]);
    const ver = installedVersion(info.root);
    const row = {
      name,
      spec: String(deps[name]),
      kind: info.kind,
      installed: ver,
      root: info.root,
      patches: patchCount.get(name) || 0,
      latest: null,
      hasUpdate: false,
      state: 'unknown',
      reason: '',
    };
    rows.push(row);
    if (info.kind === 'npm' && ver) queue.push({ row, name });
    else row.state = 'local';
  }

  const concurrency = 5;
  let idx = 0;
  async function worker() {
    while (idx < queue.length) {
      const job = queue[idx++];
      const latest = await fetchLatest(job.name);
      job.row.latest = latest.version;
      if (!latest.version) {
        job.row.state = 'unreachable';
        job.row.reason = latest.reason || '无法判定：取不到最新版本';
      } else if (cmpVersion(latest.version, job.row.installed) > 0) {
        job.row.state = 'update';
        job.row.hasUpdate = true;
      } else {
        job.row.state = 'current';
      }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));

  return {
    generatedAt: new Date().toISOString(),
    ledger: { ok: ledger.ok, file: ledger.file, entries: ledger.entries.length },
    counts: {
      total: rows.length,
      npm: rows.filter((r) => r.kind === 'npm').length,
      local: rows.filter((r) => r.kind === 'local').length,
      update: rows.filter((r) => r.hasUpdate).length,
      unreachable: rows.filter((r) => r.state === 'unreachable').length,
    },
    rows,
  };
}

function walkFiles(root, out, depth = 0) {
  if (out.length >= MAX_SCAN_FILES || depth > 6) return;
  let items;
  try { items = fs.readdirSync(root, { withFileTypes: true }); } catch { return; }
  for (const it of items) {
    if (out.length >= MAX_SCAN_FILES) return;
    const p = path.join(root, it.name);
    if (it.isDirectory()) {
      if (it.name === 'node_modules' || it.name === '.git' || it.name === 'dist' || it.name === 'test' || it.name === 'tests') continue;
      walkFiles(p, out, depth + 1);
    } else if (/\.(c|m)?js$/.test(it.name)) {
      let st; try { st = fs.statSync(p); } catch { continue; }
      if (st.size <= MAX_FILE_BYTES) out.push(p);
    }
  }
}

function matchObject(text, startBrace) {
  let depth = 0;
  let quote = null;
  for (let i = startBrace; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') { i++; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') { depth--; if (depth === 0) return text.slice(startBrace, i + 1); }
  }
  return null;
}

function topLevelKeys(objectText) {
  const inner = objectText.slice(1, -1);
  const parts = [];
  let depth = 0;
  let quote = null;
  let cur = '';
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (quote) {
      cur += ch;
      if (ch === '\\') { if (i + 1 < inner.length) { cur += inner[i + 1]; i++; } continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; cur += ch; continue; }
    if (ch === '{' || ch === '[' || ch === '(') depth++;
    else if (ch === '}' || ch === ']' || ch === ')') depth--;
    if (depth === 0 && ch === ',') { parts.push(cur); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur);
  const keys = [];
  for (const p of parts) {
    const m = /^\s*(?:'([^']+)'|"([^"]+)"|([A-Za-z_$][\w$]*))\s*:/.exec(p);
    if (m) keys.push(m[1] || m[2] || m[3]);
  }
  return keys;
}

function resolveConst(text, id) {
  const m = new RegExp('\\b' + id.replace(/\$/g, '\\$') + '\\s*=\\s*[\'"]([\\w$.-]+)[\'"]').exec(text);
  return m ? m[1] : '';
}

/** parameters 既可能是扁平 {cells:{...}}，也可能是 JSON Schema {type,properties:{...}} */
function paramKeys(objText) {
  let keys = topLevelKeys(objText);
  if (keys.length <= 3 && keys.includes('properties')) {
    const m = /properties\s*:\s*\{/.exec(objText);
    if (m) {
      const at = objText.indexOf('{', m.index + m[0].length - 1);
      const inner = at >= 0 ? matchObject(objText, at) : null;
      if (inner) keys = topLevelKeys(inner);
    }
  }
  return keys.filter((k) => k !== 'type');
}

/** 扫一个包根目录，提取「相对文件::工具名 → 参数键」；工具名取不到时用 文件名#offset */
export function toolParameters(root) {
  const files = [];
  walkFiles(root, files);
  const tools = new Map();
  for (const file of files) {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    if (!text.includes('parameters')) continue;
    const rel = path.relative(root, file).replace(/\\/g, '/');
    const re = /parameters\s*:\s*\{/g;
    let m;
    while ((m = re.exec(text))) {
      const braceAt = text.indexOf('{', m.index + m[0].length - 1);
      if (braceAt < 0) continue;
      const obj = matchObject(text, braceAt);
      if (!obj) continue;
      const back = text.slice(Math.max(0, m.index - 2500), m.index);
      let tool = '';
      const nameRe = /name\s*:\s*(?:['"]([\w$.-]+)['"]|([A-Za-z_$][\w$]*))/g;
      let nm;
      while ((nm = nameRe.exec(back))) {
        if (nm[1]) tool = nm[1];
        else {
          const lit = resolveConst(text, nm[2]);
          if (lit) tool = lit;
        }
      }
      const display = tool || (path.basename(file) + '#' + m.index);
      const key = rel + '::' + display;
      if (!tools.has(key)) tools.set(key, { tool: display, file: rel, params: new Set() });
      for (const k of paramKeys(obj)) tools.get(key).params.add(k);
    }
  }
  const out = {};
  for (const [k, v] of tools) out[k] = { tool: v.tool, file: v.file, params: Array.from(v.params).sort() };
  return out;
}

function diffParameters(installedTree, upstreamTree) {
  const a = toolParameters(installedTree);
  const b = toolParameters(upstreamTree);
  const show = (x) => (x.file ? x.tool + '（' + x.file + '）' : x.tool);
  const removedTools = Object.keys(a).filter((k) => !Object.prototype.hasOwnProperty.call(b, k)).map((k) => show(a[k]));
  const addedTools = Object.keys(b).filter((k) => !Object.prototype.hasOwnProperty.call(a, k)).map((k) => show(b[k]));
  const deletedParams = [];
  const addedParams = [];
  for (const key of Object.keys(a)) {
    if (!Object.prototype.hasOwnProperty.call(b, key)) continue;
    const before = new Set(a[key].params);
    const after = new Set(b[key].params);
    for (const p of before) if (!after.has(p)) deletedParams.push({ tool: a[key].tool, param: p });
    for (const p of after) if (!before.has(p)) addedParams.push({ tool: a[key].tool, param: p });
  }
  return { toolCount: { installed: Object.keys(a).length, upstream: Object.keys(b).length }, removedTools, addedTools, deletedParams, addedParams };
}

function readLines(file, limit = 400_000) {
  try {
    const txt = fs.readFileSync(file, 'utf8');
    return txt.length > limit ? txt.slice(0, limit).split('\n') : txt.split('\n');
  } catch { return []; }
}

function listSkillFiles(dshHome) {
  const roots = [path.join(dshHome, 'skills')];
  const out = [];
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    const stack = [root];
    while (stack.length && out.length < 2000) {
      const dir = stack.pop();
      let items;
      try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      for (const it of items) {
        const p = path.join(dir, it.name);
        if (it.isDirectory()) {
          if (it.name === 'node_modules' || it.name === '.git') continue;
          stack.push(p);
        } else if (/\.(md|mjs|cjs|js|ps1|py)$/i.test(it.name)) {
          let st; try { st = fs.statSync(p); } catch { continue; }
          if (st.size <= 2 * 1024 * 1024) out.push(p);
        }
      }
    }
  }
  return out;
}

/** 在 skills 里找「旧参数还有人用」的疑似调用点（文件:行号 + 原文） */
export function findCallSites(dshHome, params) {
  if (!params.length) return [];
  const files = listSkillFiles(dshHome);
  const needles = params.map((p) => ({ ...p, re: new RegExp('(?:\\b' + p.param + '\\s*[:=])') }));
  const hits = [];
  for (const file of files) {
    const lines = readLines(file);
    if (!lines.length) continue;
    const whole = lines.join('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.length > 400) continue;
      for (const n of needles) {
        if (n.re.test(line)) {
          hits.push({
            file,
            line: i + 1,
            tool: n.tool,
            param: n.param,
            excerpt: line.trim().slice(0, 180),
            // 同文件里提过工具名才算「疑似调用」，否则只是同名变量（quality/maxFrames 这类太常见）
            confidence: whole.includes(n.tool) ? '疑似调用' : '提及',
          });
          break;
        }
      }
      if (hits.length >= 60) return hits;
    }
  }
  return hits;
}

async function downloadTarball(name, version, dir) {
  const file = path.join(dir, 'package.tgz');
  const url = REGISTRY + '/' + encName(name) + '/-/' + name.split('/').pop() + '-' + version + '.tgz';
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), DOWNLOAD_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 1000) throw new Error('包太小（' + buf.length + ' 字节），不像 tarball');
    fs.writeFileSync(file, buf);
    return { file, bytes: buf.length, url };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 对一个包跑完整预演。
 * @returns {Promise<object>} 结构化报告；无法判定时 ok=false + reason，不冒充「能升」
 */
export async function prepareUpgrade({ dshHome, name, version }) {
  if (!NAME_RE.test(String(name || ''))) return { ok: false, reason: '包名不合法' };
  if (version && !VERSION_RE.test(String(version))) return { ok: false, reason: '版本号不合法' };

  const { profileDir, deps } = readProfileDeps(dshHome);
  if (!Object.prototype.hasOwnProperty.call(deps, name)) return { ok: false, reason: '这个包不在当前 profile 的依赖里' };
  const info = dependencyRoot(profileDir, name, deps[name]);
  const installed = installedVersion(info.root);
  if (!installed) return { ok: false, reason: '读不到现装版本（' + info.root + '）' };
  const isLocal = info.kind === 'local';

  // 目标版本：显式传入 → 用它；否则取 registry latest
  let target = version || null;
  let targetReason = '';
  if (!target) {
    const latest = await fetchLatest(name);
    target = latest.version;
    if (!target) targetReason = latest.reason || '无法判定：取不到最新版本';
  }
  if (!target) {
    return {
      ok: false,
      reason: (isLocal ? '本地包且 registry 上没有同名包：' : '') + (targetReason || '无法判定：没有可对比的目标版本'),
      installed,
      kind: info.kind,
    };
  }
  if (!isLocal && !version && cmpVersion(target, installed) <= 0) {
    return { ok: true, name, installed, target, upToDate: true, sections: [], notes: ['现装已是最新版本，没有可预演的内容。'] };
  }

  const base = path.join(cacheRoot(dshHome), (name + '@' + target).replace(/[\\/:*?"<>|]/g, '_'));
  // 预演前先清一次：同包只留这一版，顺带清掉 30 天没用的和超量的
  try { pruneCache({ dshHome, keepPackage: name }); } catch { /* 清理失败不影响预演 */ }
  fs.mkdirSync(base, { recursive: true });
  const stage = path.join(base, 'upstream');
  try { fs.rmSync(stage, { recursive: true, force: true }); } catch { /* ignore */ }
  fs.mkdirSync(stage, { recursive: true });

  const notes = [];
  let dl = null;
  try {
    dl = await downloadTarball(name, target, base);
  } catch (err) {
    return {
      ok: false,
      reason: '无法判定：下载 tarball 失败（' + String((err && err.message) || err) + '）',
      installed, target, kind: info.kind,
    };
  }

  const extract = await run('tar.exe', ['-xzf', dl.file, '-C', stage], { timeout: 60_000 });
  const upstreamRoot = path.join(stage, 'package');
  if (extract.code !== 0 || !fs.existsSync(upstreamRoot)) {
    return {
      ok: false,
      reason: '无法判定：解包失败（tar 退出码 ' + extract.code + '）：' + extract.stderr.slice(0, 300),
      installed, target, kind: info.kind,
    };
  }

  // 补丁面：复用 plugin-patch-kit 的 rebase.ps1（它自己下载一次 tarball，成本可接受）
  const ledger = readLedger(dshHome);
  const myEntries = ledger.entries.filter((e) => e.plugin === name);
  let patchRows = [];
  let patchNote = '';
  const rebasePath = path.join(dshHome, 'skills', 'plugin-patch-kit', 'scripts', 'rebase.ps1');
  if (myEntries.length === 0) {
    patchNote = '台账里没有这个包的补丁，本升级不会丢本地补丁。';
  } else if (!fs.existsSync(rebasePath)) {
    patchNote = '台账有 ' + myEntries.length + ' 条补丁，但找不到 rebase.ps1，补丁面无法判定。';
  } else {
    const r = await spawnPwsh(rebasePath, ['-Package', name, '-Version', target, '-Ledger', ledger.file, '-Json']);
    const txt = String(r.stdout || '').trim();
    try {
      const parsed = JSON.parse(txt);
      patchRows = Array.isArray(parsed) ? parsed : [parsed];
    } catch {
      patchNote = 'rebase.ps1 输出无法解析（退出码 ' + r.code + '）：' + (txt || r.stderr).slice(0, 300);
    }
    if (patchRows.length === 0 && !patchNote) patchNote = 'rebase.ps1 没有返回补丁行。';
  }

  // 台账新鲜度：交给 plugin-patch-kit 的 verify.ps1（只认一处权威源），再按包挑出来
  const staleEntries = [];
  if (myEntries.length) {
    const verifyPath = path.join(dshHome, 'skills', 'plugin-patch-kit', 'scripts', 'verify.ps1');
    if (fs.existsSync(verifyPath)) {
      const vr = await spawnPwsh(verifyPath, ['-Ledger', ledger.file, '-Json']);
      const txt = String(vr.stdout || '').trim();
      try {
        const parsed = JSON.parse(txt);
        const rows = Array.isArray(parsed) ? parsed : [parsed];
        for (const row of rows) {
          if (!row || row.plugin !== name) continue;
          if (String(row.status) === 'APPLIED') continue;
          staleEntries.push({
            id: row.id,
            file: row.file,
            status: row.status,
            hits: row.hits,
            installedVersion: row.version,
            baselineVersion: (myEntries.find((e) => e.id === row.id) || {}).baselineVersion || '',
          });
        }
      } catch {
        patchNote = '台账有 ' + myEntries.length + ' 条补丁，但 verify.ps1 输出无法解析（退出码 ' + vr.code + '），补丁新鲜度无法判定。';
      }
    } else {
      patchNote = '台账有 ' + myEntries.length + ' 条补丁，但找不到 verify.ps1，补丁新鲜度无法判定。';
    }
    if (staleEntries.length) {
      patchNote = '台账对不上：' + staleEntries.length + ' 条补丁的 verify 状态不是 APPLIED（' + staleEntries.map((x) => x.id + '=' + x.status).join('，') + '），rebase 的结论要打折扣。';
    }
  }

  // 版本面：文件级 diff（按 sha256 与字节数）
  const versionDiff = diffTrees(info.root, upstreamRoot);

  // 参数面 + 调用面
  const paramDiff = diffParameters(info.root, upstreamRoot);
  const callSites = findCallSites(dshHome, paramDiff.deletedParams);

  const sections = [];
  sections.push({
    key: 'version',
    title: '版本面',
    lines: [
      (isLocal ? '本地副本 ' + installed + ' vs 上游 ' + target : '现装 ' + installed + ' → 目标 ' + target),
      '包体积 ' + fmtBytes(dl.bytes) + '；' + versionDiff.summary,
    ],
    data: versionDiff,
  });
  sections.push({
    key: 'patches',
    title: '补丁面',
    lines: [
      myEntries.length ? '台账 ' + myEntries.length + ' 条补丁' : '台账 0 条',
      patchNote || ('rebase：' + patchRows.map((x) => x.action).join(' / ')),
    ],
    data: { rows: patchRows, stale: staleEntries, note: patchNote },
  });
  sections.push({
    key: 'params',
    title: '参数面',
    lines: [
      '工具数 ' + paramDiff.toolCount.installed + ' → ' + paramDiff.toolCount.upstream,
      paramDiff.deletedParams.length ? '被删参数 ' + paramDiff.deletedParams.length + ' 个：' + paramDiff.deletedParams.map((x) => x.tool + '.' + x.param).join('、') : '没有参数被删',
      paramDiff.removedTools.length ? '整组消失的工具：' + paramDiff.removedTools.join('、') : '',
    ].filter(Boolean),
    data: paramDiff,
  });
  sections.push({
    key: 'calls',
    title: '调用面',
    lines: [
      callSites.length
        ? '本机 skills 里发现 ' + callSites.filter((x) => x.confidence === '疑似调用').length + ' 处疑似调用、' + callSites.filter((x) => x.confidence !== '疑似调用').length + ' 处同名提及（文件:行号见下）。'
        : '本机 skills 里没有查到旧参数的调用点（只扫了 skills 目录的 md/js/ps1/py）。',
    ],
    data: { hits: callSites },
  });

  // 每个 section 的 lines 一律是字符串数组：客户端 .map 渲染，字符串会整块渲染失败。
  for (const section of sections) {
    if (!Array.isArray(section.lines)) section.lines = section.lines ? [String(section.lines)] : [];
  }

  // 结论：三值 + 无法判定，不给模棱两可的「应该没问题」
  let verdict;
  let verdictText;
  const blocking = patchRows.filter((x) => x.action === 'replay' || x.action === 'upstream-missing');
  const large = patchRows.filter((x) => String(x.structure) === 'large');
  if (staleEntries.length) {
    verdict = 'unknown';
    verdictText = '无法判定：台账与现装文件对不上，补丁面结论不可信。先把台账修好（plugin-patch-kit verify.ps1）。';
  } else if (isLocal && myEntries.length === 0 && versionDiff.changed > 0) {
    verdict = 'unknown';
    verdictText = '无法判定：本地副本与上游有 ' + versionDiff.changed + ' 个文件不同，但台账里没有这个包的补丁——分不清是有意改的还是别人改的。';
  } else if (blocking.length || large.length) {
    verdict = 'replay';
    verdictText = '升前要重打：' + blocking.length + ' 条补丁需要重放' + (large.length ? '，其中 ' + large.length + ' 条与新版结构差异超过 30%，只能人工重放' : '') + '。';
  } else if (callSites.some((x) => x.confidence === '疑似调用')) {
    verdict = 'ok-with-edits';
    const n = callSites.filter((x) => x.confidence === '疑似调用').length;
    verdictText = '能升，但要先改 ' + n + ' 处疑似调用（旧参数已被删）。';
  } else {
    verdict = 'ok';
    verdictText = paramDiff.deletedParams.length
      ? '能升：补丁不受影响；新版删了 ' + paramDiff.deletedParams.length + ' 个参数，本机 skills 里没查到调用点，但别处可能还在用。'
      : '能升：补丁不受影响，参数面没有会让本机调用失效的变化。';
  }

  notes.push('只读预演：没有安装、没有改 node_modules、没有 set_plugin。');
  if (isLocal) notes.push('本地包（' + info.upstream + '）：比的是本机副本与 npm 上游，不是「升级前后」。');
  notes.push('未被台账覆盖的本地改动不在本报告内；台账只登记了 ' + (ledger.ok ? ledger.entries.length : 0) + ' 条。');
  notes.push('只对比 npm 分发的文件；上游 git 与 npm 不同步的部分看不到。');
  if (paramDiff.deletedParams.length === 0) notes.push('参数面为 0 不等于接口没变：只用正则扫 parameters: 字面量，动态拼出来的 schema 扫不到。');

  return {
    ok: true,
    name,
    installed,
    target,
    kind: info.kind,
    verdict,
    verdictText,
    sections,
    notes,
    generatedAt: new Date().toISOString(),
    paths: { package: upstreamRoot, tarball: dl.file },
  };
}

function fmtBytes(n) {
  const v = Number(n) || 0;
  if (v >= 1024 * 1024) return (v / 1048576).toFixed(1) + ' MB';
  if (v >= 1024) return (v / 1024).toFixed(1) + ' KB';
  return v + ' 字节';
}

/** 按 sha256 比两棵树（只统计 npm 分发的文件；跳过 node_modules/.git） */
function diffTrees(aRoot, bRoot) {
  const a = hashTree(aRoot);
  const b = hashTree(bRoot);
  let added = 0;
  let removed = 0;
  let changed = 0;
  for (const [k, v] of b) {
    if (!a.has(k)) added++;
    else if (a.get(k) !== v) changed++;
  }
  for (const k of a.keys()) if (!b.has(k)) removed++;
  const changedFiles = [];
  for (const [k, v] of b) if (a.has(k) && a.get(k) !== v) changedFiles.push(k);
  return {
    added,
    removed,
    changed,
    changedFiles: changedFiles.slice(0, 30),
    summary: '文件：+' + added + ' / -' + removed + ' / ~' + changed + (changedFiles.length ? '（改动例：' + changedFiles.slice(0, 3).join('、') + '）' : ''),
  };
}

function hashTree(root) {
  const map = new Map();
  const stack = [root];
  let n = 0;
  while (stack.length && n < 5000) {
    const dir = stack.pop();
    let items;
    try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const it of items) {
      if (it.name === 'node_modules' || it.name === '.git') continue;
      const p = path.join(dir, it.name);
      if (it.isDirectory()) { stack.push(p); continue; }
      let st; try { st = fs.statSync(p); } catch { continue; }
      if (st.size > 4 * 1024 * 1024) continue;
      let buf; try { buf = fs.readFileSync(p); } catch { continue; }
      map.set(path.relative(root, p).split(path.sep).join('/'), sha256(buf));
      n++;
    }
  }
  return map;
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}
