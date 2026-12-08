// Admin panel served at GET /admin. Static shell only: all data is fetched with the admin key.
// Kept free of backticks and template placeholders so it can live in one template literal.
import {VERSION, REPO_URL} from "./version.js";
const PAGE = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Muse Bridge 管理</title>
<style>
:root{
--primary:#155bd4;--primary-hover:#356fd4;--primary-active:#114bae;--primary-bg:#e6efff;
--ok:#45a110;--ok-bg:#efffe6;--warn:#ed6a18;--warn-bg:#ffefe6;--bad:#d42f15;--bad-bg:#ffe9e6;--info:#155bd4;--info-bg:#e6efff;
--text:#333;--hint:#999;--disabled:#ccc;--line:#e0e0e0;--bg:#f7f7f7;--card:#fff;--hover:#f7f7f7;
--muted:var(--hint);--accent:var(--primary);--accent-text:#fff;
--shadow:0 2px 16px 0 rgba(0,0,0,.1);--radius-s:2px;--radius-m:4px;
--mono:ui-monospace,SFMono-Regular,Consolas,monospace}
@media (prefers-color-scheme:dark){:root{--text:#e8e8e8;--hint:#8c8c8c;--disabled:#595959;--line:#3a3a3a;--bg:#141414;--card:#1f1f1f;--hover:#2a2a2a;
--primary-bg:#14233f;--ok-bg:#17280e;--warn-bg:#3a2210;--bad-bg:#3a1712;--info-bg:#14233f;--shadow:0 2px 16px 0 rgba(0,0,0,.5)}}
*{box-sizing:border-box}
[hidden]{display:none!important}
body{margin:0;background:var(--bg);color:var(--text);font-size:14px;line-height:20px;
font-family:-apple-system,BlinkMacSystemFont,"Helvetica Neue",Helvetica,"Segoe UI",Arial,"PingFang SC","Hiragino Sans GB","Microsoft Yahei",STHeiti,SimSun,sans-serif}
a{color:var(--primary);text-decoration:none}a:hover{color:var(--primary-hover)}
/* frame: main navigation on the left, content with a sticky title bar */
.layout{display:flex;min-height:100vh}
.sidebar{flex:0 0 168px;background:var(--card);border-right:1px solid var(--line);position:sticky;top:0;height:100vh;display:flex;flex-direction:column}
.brand{padding:16px;border-bottom:1px solid var(--line)}
.brand b{display:block;font-size:16px;line-height:24px;font-weight:500}
.ver{color:var(--hint);font-size:12px;line-height:18px}.ver:hover{color:var(--primary)}
nav{display:flex;flex-direction:column;padding:8px 0}
nav button{border:0;border-radius:0;background:none;color:var(--text);text-align:left;height:40px;padding:0 16px 0 24px;border-left:2px solid transparent}
nav button:hover{background:var(--hover);color:var(--primary);border-color:transparent;border-left-color:transparent}
nav button.active{background:var(--primary-bg);color:var(--primary);font-weight:500;border-left-color:var(--primary)}
.content{flex:1;min-width:0;display:flex;flex-direction:column}
header{position:sticky;top:0;z-index:5;display:flex;align-items:center;gap:12px;height:56px;padding:0 24px;background:var(--card);border-bottom:1px solid var(--line)}
header h1{font-size:16px;line-height:24px;margin:0;font-weight:500}
header .spacer,.toolbar .spacer{flex:1}
main{padding:16px 24px 32px;max-width:1400px;width:100%}
.narrow{max-width:520px;width:100%;margin:56px auto;padding:0 16px}
.card{background:var(--card);border-radius:var(--radius-m);padding:16px 24px}
section>.card+.card,section>.card+h2{margin-top:16px}
h2{font-size:16px;line-height:24px;font-weight:500;margin:24px 0 12px}
h3{font-size:14px;line-height:20px;font-weight:500;margin:0 0 4px}
p{margin:8px 0}
/* controls: 32px high, 2px corners */
button{font:inherit;cursor:pointer;height:32px;padding:0 16px;border:1px solid var(--line);border-radius:var(--radius-s);background:var(--card);color:var(--text);white-space:nowrap}
button:hover{border-color:var(--primary);color:var(--primary)}
button:active{border-color:var(--primary-active);color:var(--primary-active)}
button.primary{background:var(--primary);border-color:var(--primary);color:#fff}
button.primary:hover{background:var(--primary-hover);border-color:var(--primary-hover);color:#fff}
button.primary:active{background:var(--primary-active);border-color:var(--primary-active)}
button.danger{color:var(--bad)}button.danger:hover{border-color:var(--bad);color:var(--bad)}
button.link{height:auto;padding:0;border:0;background:none;color:var(--primary)}button.link:hover{color:var(--primary-hover)}
button:disabled,button:disabled:hover{cursor:not-allowed;color:var(--disabled);background:var(--bg);border-color:var(--line)}
input,select{font:inherit;height:32px;color:var(--text);background:var(--card);border:1px solid var(--line);border-radius:var(--radius-s);padding:0 8px}
input[type=checkbox]{height:auto;accent-color:var(--primary)}
input:hover,select:hover{border-color:var(--primary-hover)}
input:focus,select:focus{outline:0;border-color:var(--primary);box-shadow:0 0 0 2px var(--primary-bg)}
input::placeholder{color:var(--disabled)}
label{display:flex;flex-direction:column;gap:4px;color:var(--text)}
.row{display:flex;gap:16px;align-items:flex-end;flex-wrap:wrap}
/* data */
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(168px,1fr));gap:16px;margin-bottom:16px}
.stat{background:var(--card);border-radius:var(--radius-m);padding:16px 24px}
.stat span{display:block;color:var(--hint);font-size:14px;line-height:20px}
.stat b{display:block;margin-top:8px;font-size:24px;line-height:30px;font-weight:600;font-variant-numeric:tabular-nums}
.toolbar{display:flex;gap:16px;align-items:center;flex-wrap:wrap;background:var(--card);border-radius:var(--radius-m) var(--radius-m) 0 0;padding:16px 24px;border-bottom:1px solid var(--line)}
.toolbar+.table-wrap{border-radius:0 0 var(--radius-m) var(--radius-m)}
.table-wrap{background:var(--card);border-radius:var(--radius-m);overflow-x:auto}
table{width:100%;border-collapse:collapse}
th,td{text-align:left;padding:12px 16px;border-bottom:1px solid var(--line);vertical-align:top;white-space:nowrap}
th{background:var(--bg);color:var(--text);font-weight:500}
tbody tr:hover td{background:var(--hover)}
tr:last-child td{border-bottom:0}
td.num,th.num{text-align:right;font-variant-numeric:tabular-nums}
td.wrap{white-space:normal;min-width:220px;max-width:420px;color:var(--hint)}
.mono{font-family:var(--mono);font-size:12px;line-height:18px}
.muted{color:var(--hint)}
.empty{padding:40px 16px;text-align:center;color:var(--hint)}
.pill{display:inline-block;padding:0 4px;border-radius:var(--radius-s);font-size:12px;line-height:18px;background:var(--bg);color:var(--hint);border:1px solid var(--line)}
.pill.ok{background:var(--ok-bg);color:var(--ok);border-color:transparent}.pill.warn{background:var(--warn-bg);color:var(--warn);border-color:transparent}
.pill.info{background:var(--info-bg);color:var(--info);border-color:transparent}.pill.bad{background:var(--bad-bg);color:var(--bad);border-color:transparent}
.secret{display:flex;gap:8px;align-items:center;margin:12px 0}
.secret code{flex:1;font-family:var(--mono);font-size:12px;line-height:18px;padding:7px 8px;border-radius:var(--radius-s);background:var(--bg);border:1px solid var(--line);word-break:break-all}
.notice{background:var(--warn-bg);color:var(--text);padding:8px 16px;border-radius:var(--radius-s);margin:0 0 16px}
.card .notice{margin:12px 0}
.err{color:var(--bad)}
pre.code{margin:8px 0 0;padding:12px 16px;border-radius:var(--radius-s);background:var(--bg);border:1px solid var(--line);font-family:var(--mono);font-size:12px;line-height:20px;white-space:pre-wrap;word-break:break-all}
pre.prompt{max-height:360px;overflow:auto}
ol.steps{margin:0;padding-left:0;list-style:none;counter-reset:step}
ol.steps>li{counter-increment:step;position:relative;padding:16px 0 16px 40px;border-bottom:1px solid var(--line)}
ol.steps>li:last-child{border-bottom:0}
ol.steps>li::before{content:counter(step);position:absolute;left:0;top:16px;width:24px;height:24px;border-radius:50%;background:var(--primary);color:#fff;font-size:14px;font-weight:500;display:flex;align-items:center;justify-content:center}
.copy-row{display:flex;justify-content:space-between;align-items:center;gap:8px}
.auto-bar{display:flex;align-items:center;gap:16px}
label.auto{flex-direction:row;align-items:center;gap:8px;cursor:pointer;white-space:nowrap}
.bar{height:8px;border-radius:var(--radius-s);background:var(--primary);min-width:2px}
#toast{position:fixed;left:50%;top:72px;transform:translateX(-50%);z-index:20;max-width:480px;padding:8px 16px;border-radius:var(--radius-m);background:var(--card);color:var(--text);box-shadow:var(--shadow);display:none}
@media (max-width:760px){.layout{flex-direction:column}.sidebar{position:static;height:auto;flex:none;border-right:0;border-bottom:1px solid var(--line)}
nav{flex-direction:row;overflow-x:auto;padding:0}nav button{border-left:0;border-bottom:2px solid transparent;padding:0 16px}nav button.active{border-bottom-color:var(--primary)}
header{padding:0 16px}main{padding:16px}.toolbar,.card,.stat{padding:16px}}
</style>
</head>
<body>
<div class="layout">
<aside class="sidebar" id="sidebar" hidden>
  <div class="brand"><b>Muse Bridge</b><a class="ver" href="__REPO_URL__" target="_blank" rel="noopener noreferrer" title="在 GitHub 查看源码和更新">__VERSION__ · GitHub</a></div>
  <nav>
    <button data-tab="queue" class="active">队列</button>
    <button data-tab="history">请求历史</button>
    <button data-tab="usage">用量</button>
    <button data-tab="keys">密钥</button>
    <button data-tab="muse">接入 Muse</button>
  </nav>
</aside>
<div class="content">
<header><h1 id="page-title">Muse Bridge 管理</h1><span id="muse-state" class="pill" hidden></span><span class="spacer"></span><span id="auto-bar" class="auto-bar" hidden><span class="muted" id="updated"></span><label class="auto"><input type="checkbox" id="auto"> 自动刷新</label></span><button id="logout" hidden>退出</button></header>

<div id="view-setup" class="narrow" hidden><div class="card">
  <h2 style="margin-top:0">管理密钥已生成</h2>
  <p>这是本 bridge 的 ADMIN_KEY，<b>只显示这一次</b>。请立即保存到密码管理器。</p>
  <div class="secret"><code id="setup-key"></code><button data-copy="setup-key">复制</button></div>
  <div class="notice">丢失或怀疑泄露时：在后台“密钥”页轮换；无法登录时运行 <span class="mono">npx wrangler secret put ADMIN_KEY</span> 设置新密钥（覆盖生成的密钥）。</div>
  <label style="flex-direction:row;align-items:center;gap:8px;color:var(--text)"><input type="checkbox" id="setup-saved"> 我已保存</label>
  <p><button class="primary" id="setup-continue" disabled>进入管理面板</button></p>
</div></div>

<div id="view-login" class="narrow" hidden><div class="card">
  <h2 style="margin-top:0">登录</h2>
  <form id="login-form" class="row">
    <label style="flex:1">ADMIN_KEY<input id="login-key" type="password" autocomplete="current-password" required></label>
    <button class="primary">进入</button>
  </form>
  <p id="login-error" class="err"></p>
</div></div>

<main id="view-app" hidden>

  <section data-panel="queue">
    <div class="notice" id="missing-keys" hidden></div>
    <div class="stats">
      <div class="stat"><b id="st-pending">-</b><span>等待中</span></div>
      <div class="stat"><b id="st-claimed">-</b><span>Muse 处理中</span></div>
      <div class="stat"><b id="st-cap">-</b><span>队列占用</span></div>
      <div class="stat"><b id="st-seen">-</b><span>Muse 最后联系</span></div>
      <div class="stat"><b id="st-claim">-</b><span>最后领取任务</span></div>
      <div class="stat"><b id="st-complete">-</b><span>最后提交回答</span></div>
    </div>
    <div class="toolbar">
      <label class="auto">单个请求最长等待 <input id="wait-sec" type="number" min="60" max="1800" step="30" style="width:90px"> 秒</label>
      <button id="wait-save">保存</button>
      <label class="auto" title="以思考内容（reasoning_content）发送，不会混进回答"><input type="checkbox" id="progress"> 流式请求显示等待进度</label>
      <span class="muted" id="queue-note"></span><span class="spacer"></span><button id="queue-refresh">刷新</button></div>
    <div class="table-wrap"><table>
      <thead><tr><th>状态</th><th>任务</th><th>调用方</th><th>创建</th><th>剩余</th><th>请求</th><th>预览</th><th></th></tr></thead>
      <tbody id="jobs"></tbody>
    </table><div class="empty" id="jobs-empty">队列为空</div></div>
  </section>

  <section data-panel="history" hidden>
    <div class="toolbar">
      <select id="h-status"><option value="">全部状态</option></select>
      <select id="h-caller"><option value="">全部调用方</option></select>
      <span class="spacer"></span><span class="muted">保留最近 1000 条，只存元数据和预览</span><button id="h-refresh">刷新</button>
    </div>
    <div class="table-wrap"><table>
      <thead><tr><th>时间</th><th>调用方</th><th>模型</th><th>状态</th><th>Muse</th><th class="num">耗时</th><th class="num">输入 tok</th><th class="num">输出 tok</th><th>预览</th><th>回答</th></tr></thead>
      <tbody id="history"></tbody>
    </table><div class="empty" id="history-empty">暂无记录</div></div>
    <p style="text-align:center"><button id="h-more" hidden>加载更多</button></p>
  </section>

  <section data-panel="usage" hidden>
    <div class="toolbar" style="border-radius:var(--radius-m);border-bottom:0">
      <select id="u-days"><option value="1">今天</option><option value="7" selected>最近 7 天</option><option value="30">最近 30 天</option><option value="90">最近 90 天</option></select>
      <span class="spacer"></span><span class="muted">按 UTC 日期统计；token 为字符数估算</span><button id="u-refresh">刷新</button>
    </div>
    <h2>按调用方</h2>
    <div class="table-wrap"><table>
      <thead><tr><th>调用方</th><th class="num">请求</th><th class="num">成功</th><th class="num">失败</th><th class="num">成功率</th><th class="num">输入 tok</th><th class="num">输出 tok</th></tr></thead>
      <tbody id="u-callers"></tbody>
    </table><div class="empty" id="u-callers-empty">该时间段没有请求</div></div>
    <h2>按天</h2>
    <div class="table-wrap"><table>
      <thead><tr><th>日期</th><th class="num">请求</th><th style="width:50%"></th><th class="num">失败</th><th class="num">tok 合计</th></tr></thead>
      <tbody id="u-daily"></tbody>
    </table></div>
  </section>

  <section data-panel="keys" hidden>
    <div class="card">
      <h2 style="margin-top:0">新建密钥</h2>
      <p class="muted">客户端密钥给 OpenAI 兼容客户端用，可按调用方统计用量；Worker 密钥给 Muse 的连接器用。</p>
      <form id="k-form" class="row">
        <label>类型<select id="k-role"><option value="client">客户端（API）</option><option value="worker">Worker（Muse）</option></select></label>
        <label>格式<select id="k-format"><option value="sk">sk-…（OpenAI 风格）</option><option value="prefixed">mbc_ / mbw_ 前缀</option></select></label>
        <label style="flex:1">名称<input id="k-name" maxlength="40" placeholder="例如 laptop-cursor" required></label>
        <button class="primary">创建</button>
      </form>
      <div id="k-new" hidden>
        <div class="secret"><code id="k-new-key"></code><button data-copy="k-new-key">复制</button></div>
        <p class="muted">只显示这一次。</p>
      </div>
      <div class="notice">轮换流程：新建密钥 → 在客户端或 Muse 换上新密钥 → 确认“最后使用”时间更新 → 停用或吊销旧密钥。停用 API_KEY / MUSE_KEY 可随时恢复；后台创建的密钥吊销后不可恢复。</div>
    </div>
    <h2>全部密钥</h2>
    <div class="table-wrap"><table>
      <thead><tr><th>名称</th><th>类型</th><th>来源</th><th>创建</th><th>最后使用</th><th>状态</th><th></th></tr></thead>
      <tbody id="keys"></tbody>
    </table></div>
    <h2>管理密钥</h2>
    <div class="card">
      <p id="admin-source" class="muted"></p>
      <button id="admin-rotate" class="danger">轮换 ADMIN_KEY</button>
      <div id="admin-new" hidden>
        <div class="secret"><code id="admin-new-key"></code><button data-copy="admin-new-key">复制</button></div>
        <p class="muted">旧的 ADMIN_KEY 已失效，本页已切换到新密钥。只显示这一次。</p>
      </div>
    </div>
  </section>

  <section data-panel="muse" hidden>
    <div class="notice" id="muse-check"></div>
    <div class="card">
      <h2 style="margin-top:0">用连接器接入 Muse</h2>
      <p class="muted">muse.ai 支持自定义连接器（MCP）。把 bridge 加为连接器后，Muse 在对话里直接调用工具领取请求、提交回答。</p>
      <ol class="steps">
        <li>
          <h3>准备 Worker 密钥</h3>
          <p class="muted">连接器用一把 Worker 密钥认证。建议单独建一把，方便以后吊销。</p>
          <p><button id="m-conn-key">生成连接器密钥</button></p>
          <div id="m-conn-key-box" hidden>
            <div class="secret"><code id="m-conn-key-value"></code><button data-copy="m-conn-key-value">复制</button></div>
            <p class="muted">只显示这一次。Muse 请你提供凭据时，把它粘贴到 Muse 的安全凭据输入框，不要直接发在对话里。</p>
          </div>
        </li>
        <li>
          <div class="copy-row"><h3>把下面这段发给 muse.ai</h3><button class="primary" data-copy="m-conn">复制</button></div>
          <pre class="code prompt" id="m-conn">请帮我添加一个自定义连接器（MCP 服务器），然后用它为我值守 Muse Bridge。

连接器信息：
- 名称：muse-bridge
- MCP 地址：<span class="origin"></span>/mcp（Streamable HTTP）
- 认证：请求头 Authorization: Bearer &lt;Worker 密钥&gt;
- 密钥请通过安全凭据输入向我索取并存入凭据库；不要让我把密钥发在对话里，也不要在回复、日志或记忆中复述它。

添加后：
1. 调用 bridge_status 确认连接正常，并告诉我结果。
2. 进入值守：按连接器 initialize 返回的 instructions，循环调用 wait_for_requests；对每个请求写出回答，并用 submit_answer 提交；没有请求时继续调用，直到我说“停止值守”。
   注意：调用方只能收到通过 submit_answer 提交的内容。不要把回答写在这个对话里，那样调用方收不到。
3. 只汇报处理了多少个请求，不复述请求内容。
4. 把这套流程保存为 skill，以后我说“开始值守 Muse Bridge”就直接开始。</pre>
        </li>
        <li>
          <h3>确认</h3>
          <p class="muted">Muse 调用 bridge_status 成功后，本页顶部会显示“Muse 已连接”。用客户端发一个请求，Muse 回答后客户端就会收到结果。</p>
          <p class="muted">Muse 只在这个对话持续值守时处理请求；对话停止后新请求会排队，超过队列页设置的最长等待时间没人处理就超时。下次说“开始值守 Muse Bridge”即可恢复。</p>
        </li>
      </ol>
      <p class="muted">连接器参数：地址 <span class="mono"><span class="origin"></span>/mcp</span>；传输 Streamable HTTP；认证 <span class="mono">Authorization: Bearer &lt;Worker 密钥&gt;</span>；工具 wait_for_requests、submit_answer、bridge_status。</p>
    </div>

    <div class="card" style="margin-top:16px">
      <div class="copy-row"><h2 style="margin:0">客户端设置</h2><button data-copy="m-client">复制</button></div>
      <p class="muted">OpenAI 兼容客户端使用以下设置，API Key 用“密钥”页创建的客户端密钥：</p>
      <pre class="code" id="m-client">Base URL  <span class="origin"></span>/v1
Model     muse
Timeout   至少 <span class="client-timeout">610</span> 秒（opencode：provider 的 options.timeout 设为 <span class="client-timeout-ms">610000</span> 或 false）</pre>
    </div>
  </section>
</main>
</div>
</div>
<div id="toast"></div>

<script>
(function () {
  "use strict";
  var STORE = "muse-bridge-admin-key";
  var key = sessionStorage.getItem(STORE) || "";
  var offset = 0, timer = null, beats = 0, tab = "queue", historyRows = [], busy = false;
  var AUTO = "muse-bridge-admin-auto";
  // Auto-refresh period per tab, in seconds. The header Muse status refreshes on every tab.
  var REFRESH = {queue: 5, muse: 5, history: 10, keys: 15, usage: 30};
  var STATUS = {ok:["成功","ok"],relay:["Towery 中转","ok"],timeout:["超时","warn"],canceled:["已取消","bad"],aborted:["客户端断开","bad"],busy:["队列满","warn"],invalid:["无效请求","bad"],error:["错误","bad"]};
  var JOB = {pending:["等待中","warn"],claimed:["处理中","info"],answered:["已回答","ok"]};
  function $(id) { return document.getElementById(id); }
  function el(tag, props) {
    var n = document.createElement(tag);
    if (props) for (var k in props) { if (k === "text") n.textContent = props[k]; else if (k === "cls") n.className = props[k]; else n.setAttribute(k, props[k]); }
    for (var i = 2; i < arguments.length; i++) { var c = arguments[i]; if (c == null) continue; n.appendChild(typeof c === "object" ? c : document.createTextNode(String(c))); }
    return n;
  }
  function pill(pair) { return el("span", {cls: "pill " + pair[1], text: pair[0]}); }
  function show(view) { ["setup","login","app"].forEach(function (v) { $("view-" + v).hidden = v !== view; }); $("logout").hidden = $("auto-bar").hidden = $("sidebar").hidden = view !== "app";
    if (view !== "app") $("page-title").textContent = "Muse Bridge 管理"; }
  function toast(msg) { var t = $("toast"); t.textContent = msg; t.style.display = "block"; clearTimeout(t._h); t._h = setTimeout(function () { t.style.display = "none"; }, 4000); }
  function serverNow() { return Date.now() + offset; }
  function pad(n) { return n < 10 ? "0" + n : String(n); }
  function clock(ms) {
    if (!ms) return "-";
    var d = new Date(ms), today = new Date();
    var hm = pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds());
    return d.toDateString() === today.toDateString() ? hm : d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + " " + hm;
  }
  function ago(ms) {
    if (!ms) return "从未";
    var s = Math.max(0, Math.round((serverNow() - ms) / 1000));
    if (s < 60) return s + " 秒前";
    if (s < 3600) return Math.floor(s / 60) + " 分钟前";
    if (s < 86400) return Math.floor(s / 3600) + " 小时前";
    return Math.floor(s / 86400) + " 天前";
  }
  function secs(ms) { return ms < 1000 ? ms + " ms" : (ms / 1000).toFixed(1) + " s"; }
  function num(n) { return (n || 0).toLocaleString("zh-CN"); }

  function api(path, body) {
    var opts = {method: body ? "POST" : "GET", cache: "no-store", headers: {}};
    if (key) opts.headers.Authorization = "Bearer " + key;
    if (body) { opts.headers["Content-Type"] = "application/json"; opts.body = JSON.stringify(body); }
    return fetch(path, opts).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (r.status === 401 && path.indexOf("/admin/api/setup") !== 0) { logout("密钥无效或已被轮换，请重新登录"); throw new Error("401"); }
        if (!r.ok) throw new Error((j.error && j.error.message) || ("HTTP " + r.status));
        return j;
      });
    });
  }
  function fail(e) { if (e.message !== "401") toast("出错：" + e.message); }
  function setKey(k) { key = k; sessionStorage.setItem(STORE, k); }
  function logout(msg) {
    key = ""; sessionStorage.removeItem(STORE); clearInterval(timer); timer = null;
    show("login"); $("login-error").textContent = msg || ""; $("login-key").value = "";
  }

  // ---- queue ----
  function loadQueue() {
    return api("/admin/api/overview").then(function (d) {
      offset = d.now - Date.now();
      var pending = 0, claimed = 0;
      d.jobs.forEach(function (j) { if (j.status === "pending") pending++; else claimed++; });
      $("st-pending").textContent = pending; $("st-claimed").textContent = claimed;
      $("st-cap").textContent = d.jobs.length + " / " + d.limit;
      $("st-seen").textContent = ago(d.worker_seen); $("st-claim").textContent = ago(d.last_claim); $("st-complete").textContent = ago(d.last_complete);
      musePill(d);
      var miss = [];
      if (!d.ready.client) miss.push("客户端密钥（调用方现在会收到 503）");
      if (!d.ready.worker) miss.push("Worker 密钥（Muse 现在无法领取任务）");
      $("missing-keys").hidden = !miss.length;
      $("missing-keys").textContent = miss.length ? "还没有可用的" + miss.join("、") + "。请到“密钥”页创建。" : "";
      showWait(d);
      $("queue-note").textContent = "Muse 超过这个时间才提交会被丢弃；客户端超时要设得更长。" + (d.preview ? "" : " 内容预览已关闭（ADMIN_PREVIEW=false）。");
      var tb = $("jobs"); tb.textContent = "";
      d.jobs.forEach(function (j) {
        var cancel = el("button", {cls: "danger", text: "取消"});
        cancel.onclick = function () {
          if (!confirm("取消这个任务？调用方会收到 503 错误。")) return;
          cancel.disabled = true;
          api("/admin/api/cancel", {id: j.id}).then(loadQueue, function (e) { cancel.disabled = false; fail(e); });
        };
        tb.appendChild(el("tr", null,
          el("td", null, pill(JOB[j.status] || [j.status, ""])),
          el("td", {cls: "mono", title: j.id, text: j.id.slice(0, 12)}),
          el("td", {text: j.caller || "-"}),
          el("td", {text: clock(j.created)}),
          el("td", {cls: "mono", "data-deadline": String(j.deadline)}),
          el("td", {cls: "muted", text: j.model + (j.stream ? " · 流式" : "") + " · " + j.messages + " 条" + (j.tools ? " · " + j.tools + " 工具" : "")}),
          el("td", {cls: "wrap", text: d.preview ? (j.preview || "（无文本）") : "已关闭"}),
          el("td", null, cancel)));
      });
      $("jobs-empty").hidden = d.jobs.length > 0;
      tick();
    });
  }
  function tick() {
    var cells = document.querySelectorAll("[data-deadline]");
    for (var i = 0; i < cells.length; i++) {
      var left = Math.max(0, Math.round((Number(cells[i].getAttribute("data-deadline")) - serverNow()) / 1000));
      cells[i].textContent = Math.floor(left / 60) + ":" + pad(left % 60);
      cells[i].style.color = left < 30 ? "var(--bad)" : "";
    }
  }

  // ---- history ----
  function historyRow(h) {
    return el("tr", null,
      el("td", {text: clock(h.created)}),
      el("td", {text: h.caller_name || "-"}),
      el("td", {cls: "muted", text: (h.model || "-") + (h.stream ? " · 流式" : "")}),
      el("td", null, pill(STATUS[h.status] || [h.status, ""])),
      el("td", null, museCell(h)),
      el("td", {cls: "num", text: secs(h.finished - h.created)}),
      el("td", {cls: "num", text: num(h.prompt_tokens)}),
      el("td", {cls: "num", text: num(h.completion_tokens)}),
      el("td", {cls: "wrap", text: h.preview == null ? "-" : (h.preview || "（无文本）")}),
      el("td", {cls: "wrap", text: h.answer == null ? "-" : (h.answer || "（空回答）")}));
  }
  // Where delivery broke down: claimed or not, rejected answers, an answer that came after the caller left.
  function museCell(h) {
    if (h.status === "invalid" || h.status === "busy") return el("span", {cls: "muted", text: "-"});
    if (h.status === "relay") return el("span", {cls: "muted", title: "bridge 直接让客户端执行 towery read / send，不经过 Muse", text: "bridge 处理"});
    var parts = [];
    if (h.claimed_at) parts.push(el("span", {text: "领取 +" + secs(h.claimed_at - h.created)}));
    else parts.push(pill(["未领取", "warn"]));
    if (h.rejected) parts.push(el("span", {cls: "pill bad", title: h.last_error || "", text: "被拒 " + h.rejected + " 次"}));
    if (h.late_answer) parts.push(el("span", {cls: "pill warn", title: "Muse 在调用方超时或断开之后才提交", text: "回答晚到 +" + secs(h.late_answer - h.created)}));
    var box = el("span", {style: "display:inline-flex;gap:6px;align-items:center"});
    parts.forEach(function (n) { box.appendChild(n); });
    return box;
  }
  function loadHistory(more) {
    var qs = "?limit=100";
    if ($("h-status").value) qs += "&status=" + encodeURIComponent($("h-status").value);
    if ($("h-caller").value) qs += "&caller=" + encodeURIComponent($("h-caller").value);
    if (more && historyRows.length) qs += "&before=" + historyRows[historyRows.length - 1].created;
    return api("/admin/api/history" + qs).then(function (d) {
      if (!more) { historyRows = []; $("history").textContent = ""; }
      d.history.forEach(function (h) { historyRows.push(h); $("history").appendChild(historyRow(h)); });
      $("history-empty").hidden = historyRows.length > 0;
      $("h-more").hidden = d.history.length < 100;
    });
  }
  function fillCallers() {
    return api("/admin/api/keys").then(function (d) {
      var sel = $("h-caller"), cur = sel.value;
      sel.length = 1;
      d.keys.filter(function (k) { return k.role === "client"; }).forEach(function (k) { sel.appendChild(el("option", {value: k.id, text: k.name})); });
      sel.value = cur;
    });
  }

  // ---- usage ----
  function loadUsage() {
    return api("/admin/api/usage?days=" + $("u-days").value).then(function (d) {
      var tb = $("u-callers"); tb.textContent = "";
      d.callers.forEach(function (c) {
        tb.appendChild(el("tr", null,
          el("td", {text: c.caller_name || c.caller_id}),
          el("td", {cls: "num", text: num(c.requests)}),
          el("td", {cls: "num", text: num(c.ok)}),
          el("td", {cls: "num", text: num(c.errors)}),
          el("td", {cls: "num", text: c.requests ? Math.round(c.ok * 100 / c.requests) + "%" : "-"}),
          el("td", {cls: "num", text: num(c.prompt_tokens)}),
          el("td", {cls: "num", text: num(c.completion_tokens)})));
      });
      $("u-callers-empty").hidden = d.callers.length > 0;
      var byDay = {}, max = 1;
      d.daily.forEach(function (r) { byDay[r.day] = r; max = Math.max(max, r.requests); });
      var db = $("u-daily"); db.textContent = "";
      for (var i = 0; i < d.days; i++) {
        var day = new Date(Date.parse(d.since + "T00:00:00Z") + i * 86400000).toISOString().slice(0, 10);
        var r = byDay[day] || {requests: 0, errors: 0, prompt_tokens: 0, completion_tokens: 0};
        var bar = el("div", {cls: "bar"}); bar.style.width = (r.requests * 100 / max) + "%"; if (!r.requests) bar.style.opacity = ".15";
        db.insertBefore(el("tr", null,
          el("td", {cls: "mono", text: day}),
          el("td", {cls: "num", text: num(r.requests)}),
          el("td", null, bar),
          el("td", {cls: "num", text: num(r.errors)}),
          el("td", {cls: "num", text: num(r.prompt_tokens + r.completion_tokens)})), db.firstChild);
      }
    });
  }

  // ---- keys ----
  function loadKeys() {
    return api("/admin/api/keys").then(function (d) {
      var tb = $("keys"); tb.textContent = "";
      d.keys.forEach(function (k) {
        var env = k.source === "env", action = null;
        if (env) {
          action = el("button", {cls: k.revoked ? "" : "danger", text: k.revoked ? "恢复" : "停用"});
          action.onclick = function () {
            if (!k.revoked && !confirm("停用 " + k.name + "？使用它的" + (k.role === "client" ? "客户端" : " Muse") + "会立即收到 401。之后可以恢复。")) return;
            api("/admin/api/keys/update", {id: k.id, revoked: !k.revoked}).then(loadKeys, fail);
          };
        } else if (!k.revoked) {
          action = el("button", {cls: "danger", text: "吊销"});
          action.onclick = function () {
            if (!confirm("吊销 " + k.name + "？这把密钥会立即失效，且无法恢复。")) return;
            api("/admin/api/keys/update", {id: k.id, revoked: true}).then(loadKeys, fail);
          };
        }
        tb.appendChild(el("tr", null,
          el("td", null, k.name, env ? el("span", {cls: "muted", text: "（Secret）"}) : null),
          el("td", {text: k.role === "client" ? "客户端" : "Worker"}),
          el("td", {cls: "muted", text: env ? "wrangler secret" : "管理面板"}),
          el("td", {text: k.created ? clock(k.created) : "-"}),
          el("td", {text: ago(k.last_used)}),
          el("td", null, k.revoked ? pill([env ? "已停用" : "已吊销", "bad"]) : pill(["有效", "ok"])),
          el("td", null, action)));
      });
      var envAdmin = d.admin_key_source === "env";
      $("admin-source").textContent = envAdmin
        ? "当前 ADMIN_KEY 由 wrangler secret 设置，请用 npx wrangler secret put ADMIN_KEY 轮换；删除该 secret 后会恢复使用面板生成的密钥。"
        : "当前 ADMIN_KEY 由首次访问时自动生成。轮换后旧密钥立即失效。";
      $("admin-rotate").disabled = envAdmin;
    });
  }

  function showWait(d) {
    var sec = Math.round(d.wait_ms / 1000), input = $("wait-sec");
    if (document.activeElement !== input) input.value = sec;
    $("progress").checked = d.stream_progress === true;
    var t = document.querySelectorAll(".client-timeout"), tm = document.querySelectorAll(".client-timeout-ms");
    for (var i = 0; i < t.length; i++) t[i].textContent = sec + 10;
    for (var j = 0; j < tm.length; j++) tm[j].textContent = (sec + 10) * 1000;
  }
  function musePill(d) {
    offset = d.now - Date.now();
    var online = d.worker_seen && serverNow() - d.worker_seen < 90000;
    var ms = $("muse-state"); ms.hidden = false;
    ms.className = "pill " + (online ? "ok" : "bad"); ms.textContent = online ? "Muse 在线" : "Muse 未连接";
  }

  // ---- muse setup ----
  function loadMuse() {
    return api("/admin/api/overview").then(function (d) {
      musePill(d); showWait(d);
      var online = d.worker_seen && serverNow() - d.worker_seen < 90000, n = $("muse-check");
      if (!d.ready.worker) n.textContent = "还没有可用的 Worker 密钥：先完成第 1 步。";
      else if (online) n.textContent = "Muse 已连接（最后联系 " + ago(d.worker_seen) + "），接入完成。";
      else n.textContent = "已有 Worker 密钥，但还没收到 Muse 的请求" + (d.worker_seen ? "（最后联系 " + ago(d.worker_seen) + "）" : "") + "：按下面步骤完成配置。";
      n.style.borderLeftColor = online ? "var(--ok)" : "";
      n.style.background = online ? "var(--ok-bg)" : "";
    });
  }

  // ---- wiring ----
  function select(name) {
    tab = name;
    var btns = document.querySelectorAll("nav button");
    for (var i = 0; i < btns.length; i++) {
      btns[i].className = btns[i].getAttribute("data-tab") === name ? "active" : "";
      if (btns[i].className) $("page-title").textContent = btns[i].textContent;
    }
    var panels = document.querySelectorAll("[data-panel]");
    for (var j = 0; j < panels.length; j++) panels[j].hidden = panels[j].getAttribute("data-panel") !== name;
    beats = 0;
    refresh(true);
  }
  // Reload the current tab. Auto refreshes skip while a load is running, and leave history alone
  // once "加载更多" has been used so the extra pages are not thrown away.
  function refresh(full) {
    if (busy) return;
    var load = {
      muse: loadMuse, queue: loadQueue, usage: loadUsage, keys: loadKeys,
      history: function () {
        if (!full && historyRows.length > 100) return null;
        return full ? fillCallers().then(function () { return loadHistory(false); }) : loadHistory(false);
      }
    }[tab]();
    if (!load) return;
    busy = true;
    load.then(function () { $("updated").textContent = "更新于 " + clock(serverNow()); }, function (e) {
      if (full) fail(e); else if (e.message !== "401") $("updated").textContent = "刷新失败，稍后自动重试";
    })
      .then(function () { busy = false; });
  }
  function enter() {
    show("app"); select(tab);
    clearInterval(timer);
    timer = setInterval(function () {
      tick();
      beats++;
      if (!$("auto").checked || document.hidden || !key) return;
      if (beats % REFRESH[tab] === 0) refresh(false);
      // keep the header Muse status current on tabs that do not load the overview themselves
      else if (beats % 15 === 0 && tab !== "queue" && tab !== "muse") api("/admin/api/overview").then(musePill, fail);
    }, 1000);
  }
  $("auto").checked = localStorage.getItem(AUTO) !== "off";
  $("auto").onchange = function () { localStorage.setItem(AUTO, this.checked ? "on" : "off"); if (this.checked) refresh(false); };
  document.addEventListener("visibilitychange", function () { if (!document.hidden && key && $("auto").checked && !$("view-app").hidden) refresh(false); });
  var bt = document.querySelectorAll("nav button");
  for (var i = 0; i < bt.length; i++) bt[i].onclick = function () { select(this.getAttribute("data-tab")); };
  Object.keys(STATUS).forEach(function (s) { $("h-status").appendChild(el("option", {value: s, text: STATUS[s][0]})); });
  document.addEventListener("click", function (e) {
    var id = e.target.getAttribute && e.target.getAttribute("data-copy");
    if (!id) return;
    navigator.clipboard.writeText($(id).textContent).then(function () { toast("已复制"); }, function () { toast("复制失败，请手动选择复制"); });
  });
  var origins = document.querySelectorAll(".origin");
  for (var o = 0; o < origins.length; o++) origins[o].textContent = location.origin;
  $("m-conn-key").onclick = function () {
    var btn = this; btn.disabled = true;
    api("/admin/api/keys", {role: "worker", format: "sk", name: "muse-connector " + new Date().toISOString().slice(0, 10)}).then(function (d) {
      $("m-conn-key-value").textContent = d.key; $("m-conn-key-box").hidden = false;
      loadMuse().catch(fail);
    }).catch(function (e) { btn.disabled = false; fail(e); });
  };
  $("wait-save").onclick = function () {
    var sec = Number($("wait-sec").value);
    if (!(sec >= 60 && sec <= 1800)) { toast("请输入 60-1800 之间的秒数"); return; }
    api("/admin/api/settings", {wait_seconds: sec}).then(function () {
      toast("已保存：之后的新请求最长等待 " + sec + " 秒"); $("wait-sec").blur(); return loadQueue();
    }).catch(fail);
  };
  $("progress").onchange = function () {
    var on = $("progress").checked;
    api("/admin/api/settings", {stream_progress: on}).then(function () {
      toast(on ? "已开启：流式请求等待时会显示进度" : "已关闭等待进度");
    }).catch(function (e) { $("progress").checked = !on; fail(e); });
  };
  $("queue-refresh").onclick = function () { loadQueue().catch(fail); };
  $("h-refresh").onclick = function () { loadHistory(false).catch(fail); };
  $("h-more").onclick = function () { loadHistory(true).catch(fail); };
  $("h-status").onchange = $("h-caller").onchange = function () { loadHistory(false).catch(fail); };
  $("u-days").onchange = $("u-refresh").onclick = function () { loadUsage().catch(fail); };
  $("logout").onclick = function () { logout(""); };
  $("setup-saved").onchange = function () { $("setup-continue").disabled = !this.checked; };
  $("setup-continue").onclick = function () { $("setup-key").textContent = ""; enter(); };
  $("login-form").onsubmit = function (e) {
    e.preventDefault();
    setKey($("login-key").value.trim());
    api("/admin/api/overview").then(function () { $("login-error").textContent = ""; enter(); }, function (err) { if (err.message !== "401") $("login-error").textContent = err.message; });
  };
  // Client keys default to sk-, worker keys to the mbw_ prefix; either can be changed.
  $("k-role").onchange = function () { $("k-format").value = this.value === "client" ? "sk" : "prefixed"; };
  $("k-form").onsubmit = function (e) {
    e.preventDefault();
    api("/admin/api/keys", {role: $("k-role").value, format: $("k-format").value, name: $("k-name").value}).then(function (d) {
      $("k-new-key").textContent = d.key; $("k-new").hidden = false; $("k-name").value = ""; return loadKeys();
    }).catch(fail);
  };
  $("admin-rotate").onclick = function () {
    if (!confirm("轮换 ADMIN_KEY？旧密钥立即失效，其他已登录的浏览器需要用新密钥重新登录。")) return;
    api("/admin/api/admin-key/rotate", {}).then(function (d) {
      setKey(d.key); $("admin-new-key").textContent = d.key; $("admin-new").hidden = false;
    }).catch(fail);
  };

  // First visit: no admin key exists yet, so generate one and show it once.
  if (key) { api("/admin/api/overview").then(enter, function (e) { if (e.message !== "401") { show("login"); $("login-error").textContent = e.message; } }); }
  else api("/admin/api/setup").then(function (s) {
    if (s.initialized) { show("login"); return; }
    return api("/admin/api/setup", {}).then(function (d) { setKey(d.key); $("setup-key").textContent = d.key; show("setup"); });
  }).catch(function (e) { show("login"); $("login-error").textContent = e.message === "admin key already issued" ? "管理密钥已被领取，请输入 ADMIN_KEY 登录" : e.message; });
})();
</script>
</body>
</html>
`;
export const ADMIN_PAGE = PAGE.replace("__VERSION__", VERSION).replace("__REPO_URL__", REPO_URL);
