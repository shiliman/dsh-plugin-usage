/**
 * Client 半：在「插件」页的 Installed / Discover 之后加一个「活跃度」标签。
 *
 * 约定：
 *   - id 必须等于 package.json 的 name（否则判定未注册，回退单文件再执行会 duplicate）；
 *   - factory 体内任何 throw 都会判 entry failed，所以整体包 try/catch；
 *   - 只依赖 slots + fetch，不碰宿主内部对象。
 */
window.__ModuleLoader__.load({
  id: 'dsh-plugin-usage',
  factory(require) {
    try {
      const React = require('react');
      const h = React.createElement;
      const { useState, useEffect, useCallback, useRef } = React;

      const C = {
        text: 'var(--dsh-text-primary, #e9edec)',
        sub: 'var(--dsh-text-secondary, #98a2a2)',
        weak: 'var(--dsh-text-tertiary, #6b7575)',
        line: 'var(--dsh-border-subtle, rgba(255,255,255,0.09))',
        card: 'var(--dsh-surface-raised, rgba(255,255,255,0.035))',
        accent: 'var(--dsh-accent, #3dd6c4)',
      };

      const fmtNum = (n) => {
        const v = Number(n) || 0;
        if (v >= 10000) return (v / 10000).toFixed(1) + ' 万';
        return String(v);
      };
      const fmtWhen = (ts) => {
        const v = Number(ts) || 0;
        if (!v) return '—';
        const d = new Date(v);
        return d.getMonth() + 1 + '/' + d.getDate();
      };

      function Pill(props) {
        return h('span', {
          style: {
            display: 'inline-flex', alignItems: 'center', gap: 4,
            padding: '2px 8px', borderRadius: 999,
            border: '1px solid ' + C.line, background: C.card,
            fontSize: 11, color: C.sub, whiteSpace: 'nowrap',
          },
        }, props.children);
      }

      function Stat(props) {
        return h('div', {
          style: {
            display: 'flex', flexDirection: 'column', gap: 2,
            padding: '10px 14px', borderRadius: 10,
            border: '1px solid ' + C.line, background: C.card, minWidth: 96,
          },
        }, [
          h('div', { key: 'v', style: { fontSize: 20, fontWeight: 600, color: props.accent ? C.accent : C.text } }, props.value),
          h('div', { key: 'k', style: { fontSize: 11, color: C.weak } }, props.label),
        ]);
      }

      function Row(props) {
        const x = props.item;
        return h('div', {
          style: {
            display: 'flex', alignItems: 'baseline', gap: 10,
            padding: '7px 10px', borderRadius: 8,
            borderBottom: '1px solid ' + C.line,
          },
        }, [
          h('span', { key: 'n', style: { flex: 1, fontSize: 13, color: C.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, String(typeof x.name === 'string' ? x.name : (x.name && (x.name.tool || x.name.name)) || '')),
          props.showStatic
            ? h('span', { key: 's', style: { fontSize: 11, color: C.weak } }, '静态 ' + fmtNum(x.staticTools) + ' 工具 · ' + fmtNum(x.kb) + ' KB')
            : null,
          h('span', { key: 'c', style: { fontSize: 12, color: x.n > 0 ? C.accent : C.weak, minWidth: 72, textAlign: 'right' } }, x.n > 0 ? fmtNum(x.n) + ' 次' : '0 次'),
          h('span', { key: 't', style: { fontSize: 11, color: C.weak, minWidth: 56, textAlign: 'right' } }, x.n > 0 ? '最后 ' + fmtWhen(x.last) : '未调用'),
        ]);
      }

      function Section(props) {
        if (!props.items || props.items.length === 0) return null;
        return h('div', { style: { marginTop: 18 } }, [
          h('div', { key: 'h', style: { display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 6 } }, [
            h('span', { key: 't', style: { fontSize: 13, fontWeight: 600, color: C.text } }, props.title),
            h('span', { key: 'c', style: { fontSize: 11, color: C.weak } }, '共 ' + props.items.length + ' 个'),
            props.hint ? h('span', { key: 'h', style: { fontSize: 11, color: C.weak } }, props.hint) : null,
          ]),
          h('div', { key: 'l' }, props.items.map((x, i) => h(Row, { key: i, item: x, showStatic: props.showStatic }))),
        ]);
      }

      class Boundary extends React.Component {
        constructor(props) { super(props); this.state = { err: null }; }
        static getDerivedStateFromError(err) { return { err }; }
        componentDidCatch(err) { try { console.error('[plugin-usage]', err); } catch { /* ignore */ } }
        render() {
          if (this.state.err) {
            return h('div', { style: { padding: 24, color: '#f08a8a', fontSize: 12 } },
              (this.props.label || '页面') + '渲染失败：' + String(this.state.err.message || this.state.err));
          }
          return this.props.children;
        }
      }

      function UsageTab() {
        const [report, setReport] = useState(null);
        const [loading, setLoading] = useState(true);
        const [scanning, setScanning] = useState(false);
        const [error, setError] = useState('');

        const load = useCallback(async () => {
          setLoading(true);
          setError('');
          try {
            const res = await fetch('/plugin-usage/report', { cache: 'no-store' });
            const body = await res.json();
            if (!body.ok) throw new Error(body.message || '读取失败');
            setReport(body.data || null);
          } catch (e) {
            setError(String((e && e.message) || e));
          } finally {
            setLoading(false);
          }
        }, []);

        const rescan = useCallback(async () => {
          setScanning(true);
          setError('');
          try {
            const res = await fetch('/plugin-usage/scan', { method: 'POST' });
            const body = await res.json();
            if (!body.ok) throw new Error(body.message || '扫描失败');
            setReport(body.data || null);
          } catch (e) {
            setError(String((e && e.message) || e));
          } finally {
            setScanning(false);
          }
        }, []);

        useEffect(() => { load(); }, [load]);

        const rows = (report && Array.isArray(report.rows)) ? report.rows : [];
        const used = rows.filter((x) => x.n > 0);
        const zeroTool = rows.filter((x) => x.n === 0 && !x.uiOnly);
        const zeroUi = rows.filter((x) => x.n === 0 && x.uiOnly);

        const btn = (label, onClick, busy) => h('button', {
          onClick,
          disabled: busy,
          style: {
            padding: '6px 14px', borderRadius: 8, cursor: busy ? 'default' : 'pointer',
            border: '1px solid ' + C.line, background: C.card,
            color: busy ? C.weak : C.text, fontSize: 12,
          },
        }, busy ? '扫描中…' : label);

        return h('div', { style: { padding: '18px 22px 28px', maxWidth: 860 } }, [
          h('div', { key: 'head', style: { display: 'flex', alignItems: 'center', gap: 12, marginBottom: 4 } }, [
            h('div', { key: 't', style: { fontSize: 15, fontWeight: 600, color: C.text } }, '插件活跃度' + (report ? ' · 近 ' + report.days + ' 天' : '')),
            h('div', { key: 's', style: { flex: 1 } }),
            btn('重新扫描', rescan, scanning),
          ]),
          h('div', { key: 'hint', style: { fontSize: 11, color: C.weak, marginBottom: 14 } },
            '只读事实：按会话日志里的工具调用统计。零调用不代表没用——面板、挂件、设置页不经过工具调用。'),

          error ? h('div', { key: 'err', style: { fontSize: 12, color: '#f08a8a', margin: '10px 0' } }, error) : null,
          loading && !report ? h('div', { key: 'load', style: { fontSize: 12, color: C.weak, padding: '24px 0' } }, '读取中…') : null,
          !loading && !report && !error
            ? h('div', { key: 'empty', style: { fontSize: 12, color: C.weak, padding: '24px 0' } }, '还没有报告。点右上角「重新扫描」跑一次。')
            : null,

          report ? h('div', { key: 'stats', style: { display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 6 } }, [
            h(Stat, { key: 'a', value: String(report.pluginCount || 0), label: '插件' }),
            h(Stat, { key: 'b', value: String(report.usedCount || 0), label: '有调用', accent: true }),
            h(Stat, { key: 'c', value: String(report.zeroCount || 0), label: '零调用' }),
            h(Stat, { key: 'd', value: fmtNum(report.calls), label: '工具调用' }),
            h(Stat, { key: 'e', value: String(report.files || 0), label: '会话日志' }),
          ]) : null,

          report ? h(Section, { key: 'u', title: '有调用', items: used }) : null,
          report ? h(Section, { key: 'z', title: '零调用 · 工具型', items: zeroTool, showStatic: true, hint: '静态工具数是字面量估算，含噪声' }) : null,
          report ? h(Section, { key: 'zu', title: '零调用 · 界面 / 网关', items: zeroUi, showStatic: true, hint: '这类本来就不靠工具调用' }) : null,
          report ? h(Section, { key: 'unk', title: '未识别工具', items: (report.unknown || []).map((u) => (typeof u === 'string' ? { name: u, n: 0 } : { name: (u && (u.tool || u.name)) || '未知', n: (u && u.n) || 0, last: u && u.last })) }) : null,

          report && report.mdPath
            ? h('div', { key: 'path', style: { marginTop: 18, fontSize: 11, color: C.weak, wordBreak: 'break-all' } }, '报告：' + report.mdPath)
            : null,
        ]);
      }

      function AgentRow(props) {
        const x = props.item;
        const st = x.status === 'running' ? C.accent : (x.status === 'error' ? '#f08a8a' : C.weak);
        return h('div', {
          style: {
            display: 'flex', alignItems: 'baseline', gap: 10,
            padding: '7px 10px', borderBottom: '1px solid ' + C.line,
          },
        }, [
          h('span', { key: 'n', style: { flex: 1, minWidth: 0, fontSize: 13, color: C.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, x.label),
          h('span', { key: 'p', style: { fontSize: 11, color: C.weak, minWidth: 76 } }, x.preset || '—'),
          h('span', { key: 't', 'data-own': '1', style: { fontSize: 12, color: x.tokens.total > 0 ? C.accent : C.weak, minWidth: 92, textAlign: 'right' } }, fmtNum(x.tokens.total) + ' tok'),
          h('span', { key: 'io', style: { fontSize: 10, color: C.weak, minWidth: 96, textAlign: 'right' } }, '入 ' + fmtNum(x.tokens.input) + ' / 出 ' + fmtNum(x.tokens.output)),
          h('span', { key: 'd', style: { fontSize: 11, color: C.weak, minWidth: 64, textAlign: 'right' } }, Math.round((x.durationMs || 0) / 1000) + ' 秒'),
          h('span', { key: 'cny', style: { fontSize: 11, color: C.sub, minWidth: 60, textAlign: 'right' } }, '≈¥' + (Number(x.cost) || 0).toFixed(4)),
          h('span', { key: 's', style: { fontSize: 11, color: st, minWidth: 40, textAlign: 'right' } }, x.status === 'running' ? '运行中' : (x.status === 'error' ? '失败' : '完成')),
        ]);
      }

      function SubagentsTab() {
        const [data, setData] = useState(null);
        const [loading, setLoading] = useState(true);
        const [scanning, setScanning] = useState(false);
        const [error, setError] = useState('');

        const load = useCallback(async () => {
          setLoading(true);
          setError('');
          try {
            const res = await fetch('/plugin-usage/subagents', { cache: 'no-store' });
            const body = await res.json();
            if (!body.ok) throw new Error(body.message || '读取失败');
            setData(body.data || null);
          } catch (e) {
            setError(String((e && e.message) || e));
          } finally {
            setLoading(false);
          }
        }, []);

        const rescan = useCallback(async () => {
          setScanning(true);
          setError('');
          try {
            const res = await fetch('/plugin-usage/subagents-scan', { method: 'POST' });
            const body = await res.json();
            if (!body.ok) throw new Error(body.message || '扫描失败');
            setData(body.data || null);
          } catch (e) {
            setError(String((e && e.message) || e));
          } finally {
            setScanning(false);
          }
        }, []);

        useEffect(() => { load(); }, [load]);

        const items = (data && Array.isArray(data.items)) ? data.items : [];
        const totals = (data && data.totals) || { tok: 0, tools: 0, ms: 0 };

        return h('div', { style: { padding: '18px 22px 28px', maxWidth: 980 } }, [
          h('div', { key: 'head', style: { display: 'flex', alignItems: 'center', gap: 12, marginBottom: 4 } }, [
            h('div', { key: 't', style: { fontSize: 15, fontWeight: 600, color: C.text } }, '子代理账本' + (data ? ' · 近 ' + data.days + ' 天' : '')),
            h('div', { key: 's', style: { flex: 1 } }),
            h('button', {
              key: 'b',
              onClick: rescan,
              disabled: scanning,
              style: {
                padding: '6px 14px', borderRadius: 8, cursor: scanning ? 'default' : 'pointer',
                border: '1px solid ' + C.line, background: C.card,
                color: scanning ? C.weak : C.text, fontSize: 12,
              },
            }, scanning ? '扫描中…' : '重新扫描'),
          ]),
          h('div', { key: 'hint', style: { fontSize: 11, color: C.weak, marginBottom: 14 } },
            '每个子代理花了多少：tokens、工具调用、耗时、估算费用（输入 ¥2/百万、输出 ¥8/百万，缓存未命中口径；实际以宿主账单为准）。'),

          error ? h('div', { key: 'err', style: { fontSize: 12, color: '#f08a8a', margin: '10px 0' } }, error) : null,
          loading && !data ? h('div', { key: 'load', style: { fontSize: 12, color: C.weak, padding: '24px 0' } }, '读取中…') : null,
          !loading && !data && !error
            ? h('div', { key: 'empty', style: { fontSize: 12, color: C.weak, padding: '24px 0' } }, '还没有账本。点右上角「重新扫描」跑一次。')
            : null,

          data ? h('div', { key: 'stats', style: { display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 6 } }, [
            h(Stat, { key: 'a', value: String(data.count || 0), label: '子代理' }),
            h(Stat, { key: 'b', value: fmtNum(totals.tok), label: 'tokens', accent: true }),
            h(Stat, { key: 'c', value: fmtNum(totals.tools), label: '工具调用' }),
            h(Stat, { key: 'd', value: '≈¥' + String(totals.cny || 0), label: '估算费用' }),
            h(Stat, { key: 'e', value: Math.round((totals.ms || 0) / 1000) + 's', label: '总耗时' }),
          ]) : null,

          items.length ? h('div', { key: 'list', style: { marginTop: 14 } }, [
            h('div', { key: 'lh', style: { display: 'flex', gap: 10, padding: '0 10px 4px', fontSize: 11, color: C.weak } }, [
              h('span', { key: 'a', style: { flex: 1 } }, '子代理'),
              h('span', { key: 'b', style: { minWidth: 76 } }, '角色'),
              h('span', { key: 'c', style: { minWidth: 92, textAlign: 'right' } }, 'tokens'),
              h('span', { key: 'd', style: { minWidth: 96, textAlign: 'right' } }, '输入 / 输出'),
              h('span', { key: 'e', style: { minWidth: 64, textAlign: 'right' } }, '耗时'),
              h('span', { key: 'g', style: { minWidth: 60, textAlign: 'right' } }, '估算费用'),
              h('span', { key: 'f', style: { minWidth: 40, textAlign: 'right' } }, '状态'),
            ]),
            items.map((x, i) => h(AgentRow, { key: x.sessionId || i, item: x })),
          ]) : null,

          data && data.mdPath
            ? h('div', { key: 'path', style: { marginTop: 18, fontSize: 11, color: C.weak, wordBreak: 'break-all' } }, '账本：' + data.mdPath)
            : null,
        ]);
      }

      /**
       * 给官方「子代理」下拉面板的每一行补一个估算费用。
       * 面板是 app.asar 里的 dsh-client-ui-subagent 渲染的，不能改源码；
       * 这里只在 DOM 上找它每行的 metrics（文本形如「17.6K tok · 5秒」），
       * 按 label 匹配本插件的账本，追加「 · ≈¥0.0364」。纯增量、失败无副作用。
       */
      function startCostOverlay() {
        if (typeof document === 'undefined' || window.__dshCostOverlay) return;
        window.__dshCostOverlay = true;
        /** label -> 该 label 下所有子代理的费用（按时间序，配合行出现顺序取） */
        const groups = new Map();
        const fmt = (n) => (n < 0.01 ? n.toFixed(4) : n.toFixed(3));

        const load = async () => {
          try {
            const res = await fetch('/plugin-usage/subagents', { cache: 'no-store' });
            const body = await res.json();
            const items = (body && body.ok && body.data && body.data.items) || [];
            groups.clear();
            for (const it of items) {
              if (!it.label) continue;
              const k = String(it.label);
              if (!groups.has(k)) groups.set(k, []);
              groups.get(k).push(Number(it.cost) || 0);
            }
            decorate();
          } catch { /* 账本没生成时静默 */ }
        };

        /** 行边界：只认「某个后代元素文本 trim 后 === label」且该行只命中一个 label */
        const labelOfRow = (el) => {
          let row = el;
          for (let k = 0; k < 6 && row; k++) {
            let hits = [];
            try {
              const texts = new Set();
              for (const x of row.querySelectorAll('*')) texts.add((x.textContent || '').trim());
              for (const key of groups.keys()) if (texts.has(key)) hits.push(key);
            } catch { hits = []; }
            if (hits.length === 1) return hits[0];
            if (hits.length > 1) return ''; // 共享容器里多 label，不猜
            row = row.parentElement;
          }
          return '';
        };

        const applyCost = (el, label, cost) => {
          const want = ' · ≈¥' + fmt(cost);
          if (el.dataset.dshCost === label && (el.textContent || '').endsWith(want)) return;
          if (el.dataset.dshCost) {
            const last = el.lastChild;
            if (last && last.nodeType === 3 && String(last.nodeValue).startsWith(' · ≈¥')) el.removeChild(last);
          }
          el.appendChild(document.createTextNode(want));
          el.dataset.dshCost = label;
          el.title = '估算费用（输入 ¥2/百万、输出 ¥8/百万，缓存未命中）';
        };

        const decorate = () => {
          if (groups.size === 0) return;
          let cands = [];
          try { cands = Array.from(document.querySelectorAll('[class*="metric"], span')); } catch { return; }
          const used = new Map();
          let touched = 0;
          for (const el of cands) {
            if (!el || el.nodeType !== 1) continue;
            if (touched >= 120) break; // 单轮最多处理 120 个，避免极端页面拖慢主线程
            const txt = (el.textContent || '').trim();
            // 只认官方面板的「17.6K tok」这种精确形态；排除聊天底栏的「214 tok/s」
            if (!/^[\d.,]+[KMB]? tok$/.test(txt)) continue;
            // 跳过我们自己的账本页（它的 tokens 列也是「1126 tok」，叠加会变成两遍费用）
            try { if (el.closest && el.closest('[data-own]')) continue; } catch { /* ignore */ }
            // 只取「最深」含 tok 的元素：子元素里还有 tok 就交给子元素
            let deeper = false;
            try {
              for (const c of el.children) if (/tok$/.test((c.textContent || '').trim())) { deeper = true; break; }
            } catch { continue; }
            if (deeper) continue;
            touched++;
            const label = labelOfRow(el);
            if (!label) continue;
            const arr = groups.get(label) || [];
            const idx = used.get(label) || 0;
            const cost = arr[idx] !== undefined ? arr[idx] : arr[arr.length - 1];
            used.set(label, idx + 1);
            if (cost === undefined) continue;
            applyCost(el, label, cost);
          }
        };

        // 不用 MutationObserver：它会被我们自己的 appendChild 再次触发，形成全页扫描循环，插件页会被拖死。
        // 改为固定 1s 轮询，开销可控。
        setInterval(() => { try { decorate(); } catch { /* ignore */ } }, 1000);
        load();
        setInterval(load, 60_000);
      }

      const VERDICT_LABEL = { ok: '能升', 'ok-with-edits': '能升·要改调用', replay: '升前要重打', 'do-not': '别升', unknown: '无法判定' };
      const VERDICT_COLOR = { ok: C.accent, 'ok-with-edits': '#e0b15a', replay: '#e0b15a', 'do-not': '#f08a8a', unknown: C.weak };

      function UpgradeTab() {
        const [list, setList] = useState(null);
        const [loadingList, setLoadingList] = useState(true);
        const [running, setRunning] = useState('');
        const [result, setResult] = useState(null);
        const [err, setErr] = useState('');
        const [name, setName] = useState('');
        const [pruning, setPruning] = useState(false);
        const [pruneNote, setPruneNote] = useState('');
        const resultRef = useRef(null);

        useEffect(() => {
          if (result && resultRef.current && resultRef.current.scrollIntoView) {
            resultRef.current.scrollIntoView({ block: 'start', behavior: 'smooth' });
          }
        }, [result]);

        const loadList = useCallback(async () => {
          setLoadingList(true);
          setErr('');
          try {
            const res = await fetch('/plugin-usage/upgrade-list', { cache: 'no-store' });
            const body = await res.json();
            if (!body.ok) throw new Error(body.message || '读取失败');
            setList(body.data || null);
          } catch (e) {
            setErr(String((e && e.message) || e));
          } finally {
            setLoadingList(false);
          }
        }, []);

        const dryRun = useCallback(async (pkg, version) => {
          if (!pkg) return;
          setRunning(pkg);
          setErr('');
          setResult(null);
          try {
            const res = await fetch('/plugin-usage/upgrade-dry-run', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ name: pkg, version: version || '' }),
            });
            const body = await res.json();
            if (!body.ok) throw new Error(body.message || '预演失败');
            setResult(body.data || null);
          } catch (e) {
            setErr(String((e && e.message) || e));
          } finally {
            setRunning('');
          }
        }, []);

        useEffect(() => { loadList(); }, [loadList]);

        const prune = useCallback(async () => {
          setPruning(true);
          setPruneNote('');
          try {
            const res = await fetch('/plugin-usage/upgrade-cache-prune', { method: 'POST' });
            const body = await res.json();
            if (!body.ok) throw new Error(body.message || '清理失败');
            const d = body.data || {};
            const mb = (n) => (Math.round((Number(n) || 0) / 1024 / 10.24) / 100) + ' MB';
            setPruneNote(d.removed && d.removed.length
              ? ('清掉 ' + d.removed.length + ' 个旧版本，释放 ' + mb(d.freed) + '；现在 ' + d.kept + ' 个目录 / ' + mb(d.bytes))
              : ('没有可清的：' + d.kept + ' 个目录 / ' + mb(d.bytes)));
          } catch (e) {
            setPruneNote('清理失败：' + String((e && e.message) || e));
          } finally {
            setPruning(false);
          }
        }, []);

        const rows = (list && Array.isArray(list.rows)) ? list.rows : [];
        const updates = rows.filter((r) => r.hasUpdate);
        const counts = (list && list.counts) || {};

        const section = (s) => h('div', { key: s.key, style: { marginTop: 12 } }, [
          h('div', { key: 't', style: { fontSize: 12, fontWeight: 600, color: C.text, marginBottom: 4 } }, s.title),
          ...(Array.isArray(s.lines) ? s.lines : (s.lines ? [String(s.lines)] : [])).map((line, i) => h('div', {
            key: 'l' + i,
            style: { fontSize: 12, color: C.sub, lineHeight: 1.7, wordBreak: 'break-word' },
          }, line)),
          s.key === 'params' && s.data
            ? h('div', { key: 'p', style: { marginTop: 4 } }, [
                s.data.deletedParams.length
                  ? h('div', { key: 'd', style: { fontSize: 12, color: '#f08a8a', lineHeight: 1.7 } },
                      '会被删掉的参数：' + s.data.deletedParams.map((x) => x.tool + '.' + x.param).join('、'))
                  : null,
                s.data.addedParams.length
                  ? h('div', { key: 'a', style: { fontSize: 12, color: C.weak, lineHeight: 1.7 } },
                      '新版新增参数：' + s.data.addedParams.map((x) => x.tool + '.' + x.param).join('、'))
                  : null,
              ])
            : null,
          s.key === 'calls' && s.data
            ? (s.data.hits.length
                ? h('div', { key: 'c', style: { marginTop: 4 } }, s.data.hits.slice(0, 8).map((hit, i) => h('div', {
                    key: 'c' + i,
                    style: { fontSize: 11, color: C.weak, lineHeight: 1.6, wordBreak: 'break-all' },
                  }, hit.tool + '.' + hit.param + ' ← ' + hit.file + ':' + hit.line + '（' + hit.confidence + '）' + (hit.excerpt ? '  ' + hit.excerpt : ''))))
                : h('div', { key: 'c0', style: { fontSize: 12, color: C.weak } }, '没找到调用点。'))
            : null,
        ]);

        return h('div', { style: { padding: '18px 22px 28px', maxWidth: 980 } }, [
          h('div', { key: 'head', style: { display: 'flex', alignItems: 'center', gap: 12, marginBottom: 4 } }, [
            h('div', { key: 't', style: { fontSize: 15, fontWeight: 600, color: C.text } }, '升级预演'),
            h('div', { key: 's', style: { flex: 1 } }),
            pruneNote ? h('div', { key: 'pn', style: { fontSize: 11, color: C.weak, marginRight: 6 } }, pruneNote) : null,
            h('button', {
              key: 'p',
              onClick: prune,
              disabled: pruning,
              style: {
                padding: '6px 12px', borderRadius: 8, cursor: pruning ? 'default' : 'pointer',
                border: '1px solid ' + C.line, background: C.card,
                color: pruning ? C.weak : C.sub, fontSize: 12,
              },
            }, pruning ? '清理中…' : '清理缓存'),
            h('button', {
              key: 'b',
              onClick: loadList,
              disabled: loadingList,
              style: {
                padding: '6px 14px', borderRadius: 8, cursor: loadingList ? 'default' : 'pointer',
                border: '1px solid ' + C.line, background: C.card,
                color: loadingList ? C.weak : C.text, fontSize: 12,
              },
            }, loadingList ? '查询中…' : '刷新'),
          ]),
          h('div', { key: 'hint', style: { fontSize: 11, color: C.weak, marginBottom: 14, lineHeight: 1.7 } },
            '只读：拉上游 tarball 到临时目录做文件 diff、对补丁台账、比工具参数，输出「会丢 / 要改 / 能升」。不安装、不改 node_modules、不 set_plugin。'),

          err ? h('div', { key: 'err', style: { fontSize: 12, color: '#f08a8a', margin: '10px 0' } }, err) : null,

          list ? h('div', { key: 'stats', style: { display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 6 } }, [
            h(Stat, { key: 'a', value: String(counts.npm || 0), label: 'npm 包' }),
            h(Stat, { key: 'b', value: String(counts.update || 0), label: '有新版本', accent: (counts.update || 0) > 0 }),
            h(Stat, { key: 'c', value: String(counts.local || 0), label: '本地包' }),
            h(Stat, { key: 'd', value: String((list.ledger && list.ledger.entries) || 0), label: '台账补丁' }),
          ]) : null,
          list && list.ledger && !list.ledger.ok
            ? h('div', { key: 'ledger', style: { fontSize: 11, color: '#e0b15a', margin: '6px 0' } }, '台账读不到，补丁面无法判定：' + list.ledger.file)
            : null,

          h('div', { key: 'custom', style: { display: 'flex', gap: 8, alignItems: 'center', margin: '14px 0 4px' } }, [
            h('input', {
              key: 'i',
              value: name,
              placeholder: '包名（本地包也能预演，如 meow-memory）',
              onChange: (e) => setName(e.target.value),
              style: {
                flex: 1, maxWidth: 340, padding: '6px 10px', borderRadius: 8,
                border: '1px solid ' + C.line, background: C.card, color: C.text, fontSize: 12,
              },
            }),
            h('button', {
              key: 'b',
              onClick: () => dryRun(name.trim()),
              disabled: !name.trim() || !!running,
              style: {
                padding: '6px 14px', borderRadius: 8,
                cursor: (!name.trim() || running) ? 'default' : 'pointer',
                border: '1px solid ' + C.line, background: C.card,
                color: (!name.trim() || running) ? C.weak : C.text, fontSize: 12,
              },
            }, (running && running === name.trim()) ? '预演中…' : '预演'),
          ]),

          updates.length ? h('div', { key: 'list', style: { marginTop: 10 } }, [
            h('div', { key: 'lh', style: { display: 'flex', gap: 10, padding: '0 10px 4px', fontSize: 11, color: C.weak } }, [
              h('span', { key: 'a', style: { flex: 1 } }, '包'),
              h('span', { key: 'b', style: { minWidth: 150, textAlign: 'right' } }, '现装 → 最新'),
              h('span', { key: 'c', style: { minWidth: 50, textAlign: 'right' } }, '补丁'),
              h('span', { key: 'd', style: { minWidth: 72 } }, ''),
            ]),
            updates.map((x) => h('div', {
              key: x.name,
              style: { display: 'flex', alignItems: 'center', gap: 10, padding: '7px 10px', borderBottom: '1px solid ' + C.line },
            }, [
              h('span', { key: 'n', style: { flex: 1, fontSize: 13, color: C.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, x.name),
              h('span', { key: 'v', style: { fontSize: 11, color: C.sub, minWidth: 150, textAlign: 'right' } }, x.installed + ' → ' + x.latest),
              h('span', { key: 'p', style: { fontSize: 11, color: x.patches ? '#e0b15a' : C.weak, minWidth: 50, textAlign: 'right' } }, String(x.patches || 0)),
              h('button', {
                key: 'b',
                onClick: () => dryRun(x.name),
                disabled: !!running,
                style: {
                  minWidth: 72, padding: '4px 10px', borderRadius: 8,
                  cursor: running ? 'default' : 'pointer',
                  border: '1px solid ' + C.line, background: C.card,
                  color: running ? C.weak : C.text, fontSize: 11,
                },
              }, running === x.name ? '预演中…' : '预演'),
            ])),
          ]) : (loadingList ? null : h('div', { key: 'none', style: { fontSize: 12, color: C.weak, marginTop: 12 } }, '没有找到可升级的 npm 包（或 registry 暂时不可达）。')),

          result ? h('div', { key: 'res', ref: resultRef, style: { marginTop: 18, padding: '14px 16px', borderRadius: 10, border: '1px solid ' + C.line, background: C.card } }, [
            h('div', { key: 'h', style: { display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' } }, [
              h('span', { key: 'n', style: { fontSize: 13, fontWeight: 600, color: C.text } }, result.name + (result.target ? ' → ' + result.target : '')),
              h('span', {
                key: 'v',
                style: { fontSize: 11, padding: '2px 10px', borderRadius: 999, border: '1px solid ' + C.line, color: VERDICT_COLOR[result.verdict] || C.weak },
              }, VERDICT_LABEL[result.verdict] || (result.ok ? '结论' : '无法判定')),
            ]),
            h('div', { key: 'vt', style: { fontSize: 12, color: C.sub, marginTop: 6, lineHeight: 1.7 } },
              result.ok ? (result.verdictText || '') : ('无法预演：' + (result.reason || ''))),
            result.ok && Array.isArray(result.sections) ? result.sections.map(section) : null,
            result.ok && Array.isArray(result.notes) && result.notes.length
              ? h('div', { key: 'n', style: { marginTop: 12, paddingTop: 8, borderTop: '1px solid ' + C.line } },
                  result.notes.map((n, i) => h('div', { key: 'n' + i, style: { fontSize: 11, color: C.weak, lineHeight: 1.6 } }, '· ' + n)))
              : null,
          ]) : null,
        ]);
      }

      return {
        inject: ['slots'],
        apply(ctx) {
          try {
            startCostOverlay();
            if (ctx.slots && typeof ctx.slots.inject === 'function') {
              ctx.slots.inject('plugins.tab', () => ctx.slots.register({
                name: 'plugins.tab',
                id: 'plugin-usage',
                order: 20,
                label: '活跃度',
              }, (props) => h(Boundary, { label: '活跃度' }, h(UsageTab, props))));
              ctx.slots.inject('plugins.tab', () => ctx.slots.register({
                name: 'plugins.tab',
                id: 'plugin-usage-agents',
                order: 21,
                label: '子代理',
              }, (props) => h(Boundary, { label: '子代理' }, h(SubagentsTab, props))));
              ctx.slots.inject('plugins.tab', () => ctx.slots.register({
                name: 'plugins.tab',
                id: 'plugin-usage-upgrade',
                order: 22,
                label: '升级预演',
              }, (props) => h(Boundary, { label: '升级预演' }, h(UpgradeTab, props))));
            }
          } catch (err) {
            /* 注册失败只影响界面，不能影响 web boot */
          }
        },
      };
    } catch (err) {
      return { apply() {} };
    }
  },
});
