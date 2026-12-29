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
       * 给官方的子代理视图补上费用：
       *   1) 旧下拉/目录树里的「17.6K tok」span，按 label 匹配账本追加费用；
       *   2) 0.3.0-rc2 起，子智能体搬进会话面板（[data-activity-row]），
       *      行内没有 tok 文本，这里按会话 id 匹配实时 cost-meter 账本，
       *      在行尾追加一个「≈¥0.06」小徽标。
       * 纯增量、失败无副作用。
       */
      function startCostOverlay() {
        if (typeof document === 'undefined' || window.__dshCostOverlay) return;
        window.__dshCostOverlay = true;
        /** label -> 该 label 下所有子代理的费用（按时间序，配合行出现顺序取） */
        const groups = new Map();
        /** normalized session id -> { cny, calls }（来自 cost-meter 账本，实时刷新） */
        const byId = new Map();
        const fmt = (n) => (n < 0.01 ? n.toFixed(4) : n.toFixed(3));
        const normId = (id) => String(id || '').replace(/^session-/, '');
        let loadingCosts = false;

        const rowIds = () => {
          let rows = [];
          try { rows = Array.from(document.querySelectorAll('[data-activity-row]')); } catch { return []; }
          const ids = [];
          for (const r of rows) {
            const id = normId(r.getAttribute && r.getAttribute('data-activity-row'));
            if (id && !ids.includes(id)) ids.push(id);
          }
          return ids;
        };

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

        const loadCosts = async () => {
          if (loadingCosts) return;
          const ids = rowIds();
          if (ids.length === 0) {
            byId.clear();
            decorateActivity();
            return;
          }
          loadingCosts = true;
          try {
            const res = await fetch('/plugin-usage/subagent-costs?ids=' + encodeURIComponent(ids.slice(0, 200).join(',')), { cache: 'no-store' });
            const body = await res.json();
            if (!body || !body.ok || !body.data || !body.data.byId) throw new Error('cost route unavailable');
            const next = new Map();
            for (const [id, rec] of Object.entries(body.data.byId)) {
              const k = normId(id);
              if (!k) continue;
              next.set(k, { cny: Number(rec.cny) || 0, calls: Number(rec.calls) || 0, tokens: Number(rec.tokens) || 0 });
            }
            byId.clear();
            for (const [k, v] of next) byId.set(k, v);
          } catch {
            // 读不到/解析失败时不保留旧金额，避免把过期数字当成当前费用
            byId.clear();
          } finally {
            loadingCosts = false;
            decorateActivity();
          }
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

        const decorateActivity = () => {
          let rows = [];
          try { rows = Array.from(document.querySelectorAll('[data-activity-row]')); } catch { return; }
          for (const row of rows) {
            if (!row || row.nodeType !== 1) continue;
            const id = normId(row.getAttribute && row.getAttribute('data-activity-row'));
            const rec = id ? byId.get(id) : null;
            let badge = null;
            try { badge = row.querySelector(':scope > [data-dsh-cost-inline]'); } catch { badge = null; }
            if (!rec) {
              if (badge && badge.parentElement) badge.parentElement.removeChild(badge);
              continue;
            }
            try {
              if (!badge) {
                badge = document.createElement('span');
                badge.setAttribute('data-dsh-cost-inline', '');
                badge.style.cssText = 'flex:none;color:var(--dsw-alias-label-tertiary,#98a2a2);font-size:11px;line-height:20px;white-space:nowrap;font-variant-numeric:tabular-nums;';
                const textEl = row.querySelector('[data-activity-text]');
                let host = textEl;
                while (host && host.parentElement && host.parentElement !== row) host = host.parentElement;
                if (host && host.parentElement === row) host.insertAdjacentElement('afterend', badge);
                else row.appendChild(badge);
              }
              const want = '≈¥' + fmt(rec.cny);
              if (badge.textContent !== want) badge.textContent = want;
              badge.title = '费用来自 dsh-cost-meter 账本' + (rec.calls ? '（' + rec.calls + ' 次调用）' : '');
            } catch { /* 行结构变了就跳过 */ }
          }
        };

        // 不用 MutationObserver：它会被我们自己的 appendChild 再次触发，形成全页扫描循环，插件页会被拖死。
        // 改为固定 1s 轮询，开销可控。
        let lastRowSig = '';
        setInterval(() => {
          try {
            decorate();
            decorateActivity();
            const sig = rowIds().slice().sort().join(',');
            if (sig !== lastRowSig) { lastRowSig = sig; loadCosts(); }
          } catch { /* ignore */ }
        }, 1000);
        load();
        loadCosts();
        setInterval(load, 60_000);
        setInterval(loadCosts, 8_000);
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

      function SlackTab() {
        const [mode, setMode] = useState('realtime');
        const [days, setDays] = useState('7');
        const [fromStr, setFromStr] = useState('');
        const [toStr, setToStr] = useState('');
        const [board, setBoard] = useState(null);
        const [sortKey, setSortKey] = useState('index');
        const [loading, setLoading] = useState(true);
        const [error, setError] = useState('');
        const [advice, setAdvice] = useState(null);
        const [adviceBusy, setAdviceBusy] = useState(false);
        const [adviceErr, setAdviceErr] = useState('');
        const currentBoardId = useRef('');
        const SORTS = [
          { key: 'index', label: '摸鱼指数' },
          { key: 'cpuMs', label: 'CPU' },
          { key: 'memKB', label: '内存' },
          { key: 'token', label: 'token' },
          { key: 'calls', label: '调用次数' },
        ];

        const run = useCallback(async (nextMode, daysText, range) => {
          setLoading(true); setError('');
          try {
            const q = nextMode === 'realtime'
              ? 'mode=realtime'
              : 'mode=manual&' + (range ? range : 'days=' + encodeURIComponent(String(daysText)));
            const res = await fetch('/plugin-usage/slack?' + q, { cache: 'no-store' });
            const body = await res.json();
            if (!body.ok) throw new Error(body.message || '读取失败');
            const nextBoard = body.data || null;
            const nextId = (nextBoard && nextBoard.id) || '';
            currentBoardId.current = nextId;
            setBoard(nextBoard);
            // 只保留绑在这张榜单上的方案；别的榜单/窗口生成的旧方案不显示
            setAdvice(body.advice && body.advice.boardId === nextId ? body.advice : null);
          } catch (e) {
            setError(String((e && e.message) || e));
          } finally {
            setLoading(false);
          }
        }, []);

        useEffect(() => { run('realtime', '7'); }, [run]);

        const clickRealtime = () => { setMode('realtime'); run('realtime', days); };
        const clickManual = () => {
          // 「一段时间内」：起始与结束都填了且结束晚于起始 → 按 from/to 算；否则按近 N 天。
          let range = '';
          const f = fromStr ? new Date(fromStr).getTime() : 0;
          const t2 = toStr ? new Date(toStr).getTime() : 0;
          if (f > 0 && t2 > f) range = 'from=' + f + '&to=' + t2;
          setMode('manual'); run('manual', days, range);
        };

        const genAdvice = useCallback(async () => {
          const targetId = (board && board.id) || '';
          setAdviceBusy(true); setAdviceErr('');
          try {
            const res = await fetch('/plugin-usage/slack-advice', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ id: targetId }),
            });
            const body = await res.json();
            if (!body.ok) throw new Error(body.message || '生成失败');
            // 生成期间用户可能已经切了榜单：只在目标榜单仍是当前榜单时才显示
            if (targetId && currentBoardId.current === targetId && body.data && body.data.boardId === targetId) {
              setAdvice(body.data || null);
            }
          } catch (e) {
            setAdviceErr(String((e && e.message) || e));
          } finally {
            setAdviceBusy(false);
          }
        }, [board]);

        const pct = (v) => Math.round((Number(v) || 0) * 100) + '%';
        const fmtDur = (s) => {
          const v = Number(s) || 0;
          if (v < 90) return Math.max(0, Math.round(v)) + ' 秒';
          if (v < 3600) return (v / 60).toFixed(1) + ' 分';
          return (v / 3600).toFixed(1) + ' 小时';
        };
        const fmtClock = (ts) => {
          const v = Number(ts) || 0;
          if (!v) return '—';
          const d = new Date(v);
          const p = (n) => String(n).padStart(2, '0');
          return (d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
        };

        const rows = (board && Array.isArray(board.rows)) ? board.rows.filter((r) => r.index > 0 || r.calls > 0) : [];
        const sortedRows = rows.slice().sort((a, b) => {
          const d = (Number(b[sortKey]) || 0) - (Number(a[sortKey]) || 0);
          if (d !== 0) return d;
          const d2 = (Number(b.index) || 0) - (Number(a.index) || 0);
          if (d2 !== 0) return d2;
          return String(a.name).localeCompare(String(b.name));
        });
        const btnStyle = (active) => ({
          padding: '6px 12px', borderRadius: 8, cursor: 'pointer', fontSize: 12,
          border: '1px solid ' + (active ? C.accent : C.line),
          background: active ? 'rgba(61,214,196,0.12)' : C.card,
          color: C.text,
        });

        const cost = board && board.adviceCost ? (board.adviceCost.prompt + board.adviceCost.reserve) : null;
        const genLabel = adviceBusy ? '生成中…' : ('生成优化方案' + (cost ? '（约 ' + fmtNum(cost) + ' tokens）' : ''));

        return h('div', { style: { padding: '18px 22px 28px', maxWidth: 920 } }, [
          h('div', { key: 'head', style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 4 } }, [
            h('div', { key: 't', style: { fontSize: 15, fontWeight: 600, color: C.text } }, '摸鱼榜'),
            h('div', { key: 's', style: { flex: 1 } }),
            h('button', { key: 'rt', style: btnStyle(mode === 'realtime'), onClick: clickRealtime, disabled: loading }, '实时采样（本次启动以来）'),
            h('input', {
              key: 'days',
              value: days,
              onChange: (e) => setDays(e.target.value),
              style: { width: 46, padding: '5px 6px', borderRadius: 8, border: '1px solid ' + C.line, background: C.card, color: C.text, fontSize: 12, textAlign: 'right' },
            }),
            h('span', { key: 'd', style: { fontSize: 11, color: C.weak } }, '天'),
            h('input', {
              key: 'from',
              type: 'datetime-local',
              value: fromStr,
              onChange: (e) => setFromStr(e.target.value),
              title: '手动采样的起始时间（起止都填了且结束晚于起始，就按这段时间算，不再用天数）',
              style: { padding: '4px 6px', borderRadius: 8, border: '1px solid ' + C.line, background: C.card, color: C.text, fontSize: 11 },
            }),
            h('span', { key: 'to-l', style: { fontSize: 11, color: C.weak } }, '至'),
            h('input', {
              key: 'to',
              type: 'datetime-local',
              value: toStr,
              onChange: (e) => setToStr(e.target.value),
              title: '手动采样的结束时间',
              style: { padding: '4px 6px', borderRadius: 8, border: '1px solid ' + C.line, background: C.card, color: C.text, fontSize: 11 },
            }),
            h('button', { key: 'man', style: btnStyle(mode === 'manual'), onClick: clickManual, disabled: loading }, loading ? '采样中…' : '手动采样'),
          ]),
          h('div', { key: 'hint', style: { fontSize: 11, color: C.weak, marginBottom: 8, lineHeight: 1.7 } },
            '实时采样 = 本次启动以来：宿主进程每秒测一次 CPU/内存（工具执行时均摊给在飞工具所属插件）+ 会话日志里的 token；手动采样 = 按近 N 天、或起止时间那段重算（只算会话日志口径：token / 调用 / schema 税，不混入采样桶）。排名口径：指数 = 资源占比 ÷ 调用次数占比。'),

          error ? h('div', { key: 'err', style: { fontSize: 12, color: '#f08a8a', margin: '8px 0' } }, error) : null,
          loading && !board ? h('div', { key: 'load', style: { fontSize: 12, color: C.weak, padding: '16px 0' } }, '采样中…') : null,

          board ? h('div', { key: 'body' }, [
            h('div', { key: 'stats', style: { display: 'flex', gap: 10, flexWrap: 'wrap', margin: '10px 0 6px' } }, [
              h(Stat, { key: 'w', value: fmtDur(board.window.seconds), label: '窗口（' + (board.mode === 'realtime' ? '实时' : '手动') + '）' }),
              h(Stat, { key: 'r', value: fmtNum(board.totals.requests), label: '模型请求' }),
              h(Stat, { key: 'c', value: fmtNum(board.totals.calls), label: '插件调用' }),
              h(Stat, { key: 't', value: fmtNum(board.totals.tokens), label: '总 token', accent: true }),
              h(Stat, { key: 'cpu', value: fmtNum(board.totals.cpuMs), label: '进程 CPU ms' }),
            ]),
            h('div', { key: 'sub', style: { fontSize: 11, color: C.weak, margin: '4px 0 10px', lineHeight: 1.7 } },
              '窗口 ' + fmtClock(board.window.from) + ' ~ ' + fmtClock(board.window.to)
              + ' · 采样桶 ' + (board.sample.buckets || 0) + '（' + fmtClock(board.sample.from) + ' ~ ' + fmtClock(board.sample.to) + '）'
              + ' · token 未归属 ' + fmtNum(board.totals.tokensUnattributed) + ' · CPU 未归属 ' + fmtNum(board.totals.cpuUnattributedMs) + ' ms'
              + (board.tax && board.tax.known ? ' · schema 税按 ' + board.tax.tools + ' 个工具的注册定义估算' : ' · schema 税不可用（拿不到工具定义）')
              + (board.compute && board.compute.via ? ' · ' + (board.compute.via === 'worker' ? '工作线程计算' : '主线程计算（降级）') : '')),

            h('div', { key: 'sort', style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', margin: '0 0 6px' } }, [
              h('span', { key: 'l', style: { fontSize: 11, color: C.weak } }, '排名依据'),
              ...SORTS.map((s) => h('button', {
                key: s.key,
                onClick: () => setSortKey(s.key),
                style: Object.assign({}, btnStyle(sortKey === s.key), { padding: '3px 10px', fontSize: 11 }),
                title: '按' + s.label + '从高到低排',
              }, s.label)),
              h('span', { key: 'sp', style: { flex: 1 } }),
              h('span', { key: 'h', style: { fontSize: 11, color: C.weak } }, '从高到低'),
            ]),

            h('div', { key: 'th', style: { display: 'flex', gap: 8, padding: '6px 10px', fontSize: 11, color: C.weak, borderBottom: '1px solid ' + C.line } }, [
              h('span', { key: 'i', style: { width: 22 } }, '#'),
              h('span', { key: 'n', style: { flex: 1 } }, '插件'),
              h('span', { key: 'x', style: { width: 52, textAlign: 'right' } }, '指数'),
              h('span', { key: 'c', style: { width: 48, textAlign: 'right' } }, '调用'),
              h('span', { key: 't', style: { width: 116, textAlign: 'right' } }, 'token（占比）'),
              h('span', { key: 'p', style: { width: 98, textAlign: 'right' } }, 'CPU ms（占比）'),
              h('span', { key: 'm', style: { width: 104, textAlign: 'right' } }, '内存 KB（占比）'),
            ]),
            h('div', { key: 'rows', style: { maxHeight: 460, overflowY: 'auto' } },
              sortedRows.length ? sortedRows.map((r, i) => h('div', {
                key: r.name,
                style: { display: 'flex', gap: 8, padding: '6px 10px', alignItems: 'baseline', fontSize: 12, color: C.text, borderBottom: '1px solid ' + C.line },
              }, [
                h('span', { key: 'i', style: { width: 22, color: C.weak } }, String(i + 1)),
                h('span', { key: 'n', style: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: r.name }, r.name + (r.uiOnly ? ' · 界面' : '')),
                h('span', { key: 'x', style: { width: 52, textAlign: 'right', color: C.accent, fontWeight: 600 } }, String(r.index)),
                h('span', { key: 'c', style: { width: 48, textAlign: 'right', color: r.calls ? C.text : C.weak } }, fmtNum(r.calls)),
                h('span', { key: 't', style: { width: 116, textAlign: 'right' } }, fmtNum(r.token) + ' (' + pct(r.tokenShare) + ')'),
                h('span', { key: 'p', style: { width: 98, textAlign: 'right' } }, fmtNum(r.cpuMs) + ' (' + pct(r.cpuShare) + ')'),
                h('span', { key: 'm', style: { width: 104, textAlign: 'right' } }, fmtNum(r.memKB) + ' (' + pct(r.memShare) + ')'),
              ])) : h('div', { key: 'none', style: { fontSize: 12, color: C.weak, padding: '16px 10px' } }, '窗口里没有数据：先用一会儿，或把手动采样的天数调大。')),
            h('div', { key: 'notes', style: { marginTop: 10, fontSize: 11, color: C.weak, lineHeight: 1.7 } },
              (board.notes || []).map((n, i) => h('div', { key: 'n' + i }, '· ' + n))),
          ]) : null,

          h('div', { key: 'adv', style: { marginTop: 18 } }, [
            h('div', { key: 'ah', style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } }, [
              h('span', { key: 't', style: { fontSize: 13, fontWeight: 600, color: C.text } }, '优化方案（问默认模型）'),
              h('button', {
                key: 'g', onClick: genAdvice, disabled: adviceBusy || loading || !board,
                style: { padding: '6px 14px', borderRadius: 8, cursor: adviceBusy ? 'default' : 'pointer', border: '1px solid ' + C.accent, background: 'rgba(61,214,196,0.12)', color: C.text, fontSize: 12 },
              }, genLabel),
              h('span', { key: 's', style: { flex: 1 } }),
              advice && advice.at ? h('span', { key: 'w', style: { fontSize: 11, color: C.weak } }, '上次生成 ' + fmtClock(advice.at)) : null,
            ]),
            adviceErr ? h('div', { key: 'ae', style: { fontSize: 12, color: '#f08a8a', marginTop: 6 } }, adviceErr) : null,
            advice ? h('div', { key: 'a', style: { marginTop: 8, padding: '12px 14px', borderRadius: 10, border: '1px solid ' + C.line, background: C.card } }, [
              h('div', { key: 'm', style: { fontSize: 11, color: C.weak, marginBottom: 6 } },
                '模型 ' + (advice.model || '—') + (advice.provider ? ' / ' + advice.provider : '')
                + (advice.usage && advice.usage.totalTokens ? ' · ' + fmtNum(advice.usage.totalTokens) + ' tokens' : '')
                + (advice.mode ? ' · 基于' + (advice.mode === 'realtime' ? '实时' : '手动') + '采样的榜单' : '')),
              h('div', { key: 'x', style: { fontSize: 12, color: C.text, lineHeight: 1.8, whiteSpace: 'pre-wrap' } }, advice.text),
            ]) : null,
          ]),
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
              ctx.slots.inject('plugins.tab', () => ctx.slots.register({
                name: 'plugins.tab',
                id: 'plugin-usage-slack',
                order: 23,
                label: '摸鱼榜',
              }, (props) => h(Boundary, { label: '摸鱼榜' }, h(SlackTab, props))));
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
