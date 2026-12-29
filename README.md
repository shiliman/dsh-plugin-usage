# dsh-plugin-usage

给 DSH 的「插件」页加四个标签：**活跃度**、**子代理**、**升级预演**、**摸鱼榜**。前三个纯只读；摸鱼榜里「生成优化方案」会调一次默认模型（按钮上标明预计 token），同样不禁用任何插件、不装任何包、不改 `node_modules`。

## 界面

侧栏「插件」页，和「已安装」「发现」并排：

### 活跃度

- 顶部数字：插件数 / 有调用 / 零调用 / 工具调用次数 / 扫描的会话日志数；
- 三个分区：有调用、零调用·工具型（附静态工具数、包体积）、零调用·界面或网关；
- 右上角「重新扫描」现场跑一遍（约 30–60 秒）。

### 子代理

- 每个子代理的 tokens（含缓存读/写）、工具调用数、耗时、费用、状态；
- 费用优先读 [dsh-cost-meter](https://www.npmjs.com/package/dsh-cost-meter) 的账本（真实峰谷价与缓存计费）；没装时回退成「未缓存输入 ¥2/百万 + 输出 ¥8/百万」的估算，并标明来源；
- 状态来自宿主 `subagent/start` / `subagent/end` 事件，实时落盘到 `subagent-live.json`，插件重载后仍在；事件丢了才退回到「日志 mtime + 末条 turn 结果」的推定，并标「（推定）」；
- fork/seed 出来的子代理会复制父会话历史事件，这里按 `createdAt` 丢掉继承部分，只算本回合。

### 升级预演

选一个包点「预演」，只读地回答四件事：

1. **哪些包有新版本** —— 读 profile 依赖，npm 规格查 registry latest，`link:` / `file:` 的本地包单列（本地包比的是「本机副本 vs npm 上游」，不是升级前后）；
2. **本地补丁会怎样** —— 调 [plugin-patch-kit](https://github.com/shiliman/dsh-tool-budget-suite) 的 `rebase.ps1 -Json`，按台账逐条给 `drop` / `replay` / `upstream-missing`；结构差异超过 30% 标「只能人工重放」；
3. **台账准不准** —— 调 `verify.ps1 -Json`，状态不是 `APPLIED` 就整份结论降为「无法判定」；
4. **升级会坏掉谁** —— 比两端 `parameters:` 字面量找被删参数，再去 `%DSH_HOME%\skills` 搜调用点（文件:行号 + 原文），只认「同文件里提过工具名」的疑似调用。

结论只有四值：**能升** / **能升·要改调用** / **升前要重打** / **无法判定**。

预演全程只读：tarball 下到 `%DSH_HOME%\storages\plugin-usage\upgrade-dry-run\<包>@<版本>\`，`tar` 解包后做文件 diff，不执行 `npm install`、不跑包里脚本、不改 `node_modules`、不 `set_plugin`。真正升级仍然走 `plugin_manager` 或你自己点。

### 摸鱼榜

给插件排一个「谁吃资源多、干活少」的榜。两种采样档：

- **实时采样**：本次启动以来。宿主进程每 1 秒测一次 CPU 与内存；工具执行期间的 CPU 按在飞调用数均摊给所属插件，内存是调用前后的堆内存差；token 取会话日志里这轮请求的 `usage`。采样桶落盘，保留 10 天。
- **手动采样**：填近 N 天，或填起止时间（`from`/`to`，毫秒时间戳）。只算会话日志口径（token / 调用 / schema 税），不混入实时采样桶。

排名：`指数 = 100 × 资源占比 ÷ max(调用次数占比, 1/N)`，资源占比 = `0.3×CPU占比 + 0.3×内存占比 + 0.4×token占比`。指数越高越「摸鱼」。token 口径：`totalTokens`（缺省时 `input + output + cacheRead + cacheWrite` 四项相加）；schema 税是每轮重复带上的工具定义（名字+描述+参数）估算 token × 请求数。表格上方有「排名依据」切换：摸鱼指数 / CPU / 内存 / token / 调用次数（都按从高到低，名次跟着重排）。

「生成优化方案」按钮：把榜单事实表交给默认模型，要最多 6 条可执行建议；按钮上标「约 N tokens」（prompt 估算 + 800 预留）。生成绑定到当时看的那一版榜单（`board.id` = 模式+窗口），换模式/窗口后旧榜单失效，不会拿错榜：取榜接口只回 `boardId` 等于当前榜单的方案，前端在切榜/刷新后也会丢弃对不上的旧方案。超时 180 秒，到点中止模型请求。

榜单计算在工作线程里跑（近 1 天约 60MB 会话日志要扫近 9 秒），不卡宿主事件循环；传给工作线程的工具定义会先剥成纯数据（name/description/parameters，不带 `output.render` 这类函数，否则 `workerData` 克隆会直接抛错）。工作线程起不来时退回主线程算，当次榜单的 `compute.via` 会写 `main-thread` 并在榜单底部 notes 里注明；正常情况下是 `compute.via = worker`。

## 工具

- `plugin_usage({ days })`：扫 `%DSH_HOME%\sessions` 下的会话日志（zstd 多帧解压），统计 `tool/call`，按插件汇总；报告写到 `%DSH_HOME%\storages\plugin-usage\report-<时间>.md`。
- `plugin_usage_report()`：读上一次的结果，不重扫。

## HTTP 路由

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET | `/plugin-usage/report` | 上次的插件活跃度结果 |
| POST | `/plugin-usage/scan` | 重扫插件活跃度 |
| GET | `/plugin-usage/subagents` | 上次的子代理账本 |
| POST | `/plugin-usage/subagents-scan` | 重扫子代理账本 |
| GET | `/plugin-usage/upgrade-list` | 有哪些包可升级（registry latest） |
| POST | `/plugin-usage/upgrade-dry-run` | `{name, version?}`，对单个包跑预演 |
| GET | `/plugin-usage/slack?mode=realtime` | 摸鱼榜·实时（本次启动以来） |
| GET | `/plugin-usage/slack?mode=manual&days=N` 或 `&from=ms&to=ms` | 摸鱼榜·手动（会话日志口径） |
| POST | `/plugin-usage/slack-advice` | `{id}`（榜单 id），调默认模型生成优化方案 |

## 已知边界

- **活跃度为 0 ≠ 没用**：面板、挂件、设置页、命令网关这类插件不走工具调用，报告里标「界面/网关」。
- **子代理费用**：没装 dsh-cost-meter 时是估算（未缓存输入 + 输出），缓存读/写不计价，会比真实账单偏高。
- **升级预演**：只对比 npm 分发的文件；台账没登记的本地改动查不出来；参数面只用正则扫 `parameters:` 字面量，动态拼的 schema 扫不到；调用点扫描按参数名匹配，通用词（`quality`、`maxFrames`）会撞到别的库，所以只有「同文件提过工具名」才计入结论。
- **摸鱼榜**：① CPU 是整进程采样后按在飞工具均摊，多插件同时调用时分不精确；内存是堆增量，可能为负（按 0 计）。② 手动采样不含 CPU/内存（只有日志口径），要与实时档对比时注意两档口径不同。③ schema 税是估算（CJK 1 token/字、ASCII 3.5 字符/token），只用于排序，不做计费。④ 生成优化方案消耗默认模型的 token，是否生成由你点按钮决定。

## 数据目录

`%DSH_HOME%\storages\plugin-usage\`：

- `last.json`、`report-*.md`：插件活跃度
- `subagents-last.json`：子代理账本
- `subagent-live.json`：运行中/最近结束的子代理（宿主事件实时写）
- `upgrade-dry-run\`：预演下载与解包缓存，可随时删
- `slack-samples.json`：摸鱼榜实时采样桶（保留 10 天）
- `slack-advice.json`：上一次生成的优化方案

删除整个目录即清空，不影响任何插件本身。

## 安装

```powershell
# 在 DSH 里（宿主的 plugin_manager 工具）
install_bundle { "target": "E:\\dsh-plugins\\dsh-plugin-usage" }
```

或先把目录链进 profile 的 `node_modules`，再用 `set_bundle` 挂 `include:dsh-plugin-usage`。改完 `client.js` 要刷新页面才装配；改主进程侧代码用 `set_plugin false → true` 重载即可。

## License

MIT
