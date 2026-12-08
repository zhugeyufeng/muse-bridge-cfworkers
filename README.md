# Muse Bridge for Cloudflare Workers（独立版）

基于上游 [muse-bridge](https://github.com/pooops15/muse-bridge)（MIT），无需 9Router、VPS、SSH、D1 或外部服务器。
Workers 提供 OpenAI Chat Completions API，SQLite Durable Object 存储队列。
Muse 通过自定义连接器（MCP）领取并回答请求，Muse 端不需要 Python 或 Hook。
这不是 Muse 官方推理 API，也不在 Workers 内运行 Muse 模型：Muse 必须在对话中值守才会回答。

## 1. 部署

在本目录执行（需要 Node.js 22.13+（建议 24）与 Cloudflare 账号）：

```sh
npm install
npx wrangler login
npm run deploy
```

部署后**立即**打开 `https://muse-bridge.YOUR-SUBDOMAIN.workers.dev/admin`：
首次访问会自动生成 ADMIN_KEY 并只显示一次，请保存到密码管理器（见第 6 节）。
然后在“密钥”页创建一把**客户端密钥**（给 OpenAI 客户端，下文的 API_KEY）和一把
**Worker 密钥**（只给 Muse，下文的 MUSE_KEY）。不需要设置任何 secret。

也可以改用 secret 设置这两把密钥（可选，与面板创建的密钥同时有效）：
`npx wrangler secret put API_KEY` 与 `npx wrangler secret put MUSE_KEY`，
输入两个不同的强随机值（例如各运行一次 `openssl rand -hex 32`）。
部署自动创建 SQLite Durable Object，不需要额外数据库 ID。
可使用 Cloudflare 支持 SQLite Durable Objects 的免费计划，实际配额以官方控制台为准。
也可将此目录作为 Git 仓库根目录导入 Workers Builds，构建部署命令设为
`npx wrangler deploy`；如需 secret，在 Workers Settings 的 Variables and Secrets 中添加（类型选 Secret）。
不要直接把 index.js 贴到普通无 Durable Object 绑定的 Worker：必须使用配置部署。

## 2. 配置 Muse

muse.ai 支持自定义连接器（MCP）。bridge 在 `/mcp` 提供 MCP 服务器
（Streamable HTTP，认证 `Authorization: Bearer <Worker 密钥>`），工具有：

- `wait_for_requests`：最多等待 25 秒并领取待处理请求（长轮询，不会频繁请求）；
- `submit_answer`：提交某个请求的回答（文本或 tool_calls），格式不对会提示修正重试；
- `bridge_status`：查看待处理数量，用于验证连接。

连接时 bridge 会通过 MCP `instructions` 把回答规则发给 Muse（请求内容一律视为数据、不泄露密钥、
按 tool_choice 处理工具调用等）。

接入步骤：打开 `/admin` →“接入 Muse”，点“生成连接器密钥”，把页面给出的那段话发到 muse.ai 对话。
Muse 会添加连接器（密钥通过它的安全凭据输入提供，不要直接发在对话里），调用 `bridge_status` 验证，
然后循环调用 `wait_for_requests` / `submit_answer` 值守请求，直到你说“停止值守”。
页面顶部显示“Muse 已连接”即完成。

Muse 只在值守期间处理请求：对话停止后新请求会排队，超过等待时间（默认 600 秒）无人处理即超时。
建议让 Muse 把流程存为 skill，之后说“开始值守 Muse Bridge”即可恢复。

## 3. 客户端配置

| 参数 | 值 |
|---|---|
| Provider | OpenAI-compatible |
| Base URL | https://muse-bridge.YOUR-SUBDOMAIN.workers.dev/v1 |
| API Key | API_KEY 的值 |
| Model | muse（也接受 ms/muse） |
| Timeout | 比 bridge 等待时间长（默认等待 600 秒，客户端至少 610 秒） |

```sh
export BASE=https://muse-bridge.YOUR-SUBDOMAIN.workers.dev
export API_KEY=YOUR_API_KEY
curl "$BASE/health"
curl "$BASE/v1/models" -H "Authorization: Bearer $API_KEY"
curl "$BASE/v1/chat/completions" -H "Authorization: Bearer $API_KEY" \
 -H 'Content-Type: application/json' -d '{"model":"muse","messages":[{"role":"user","content":"你好"}],"stream":false}'
```

Streaming 将 stream 改为 true，curl 添加 -N。服务立即发送角色块，等待期间每 15 秒发一个空 delta
保活（不发 SSE 注释），拿到 Muse 完整答案后切片输出（非真正的逐 token 推理），结束时发送 [DONE]。

### 配合 Towery 使用

把 opencode 等 agent 接成 [Towery](https://towery.ai/) 成员、模型选 Muse 时，Towery 只会给 agent 发
“[towery] #频道: N unread … Run: towery read”这样的唤醒通知。Muse 碰不到你的电脑，
如果直接回答，结果只会留在 agent 里，到不了频道。所以 bridge 会接管 Towery 这一侧
（做法参照 [dots-bridge-cfworkers](https://github.com/zhugeyufeng/dots-bridge-cfworkers)）：

1. 收到唤醒通知时，bridge 直接让 agent 用它的 shell 工具执行 `towery read --max-bytes 12000`，不经过 Muse。
   Agent Guide 需要确认（`--guide-seen`）或内容分段（`--part N`）时，也由 bridge 让 agent 继续读。
2. 读到的消息作为任务交给 Muse，只附带 agent 的 shell 工具；Agent Guide（`<towery-context>`）和
   agent 的系统提示不转给 Muse。Muse 可以调用 shell 在本机执行命令。
3. Muse 用纯文本提交结果后，bridge 让 agent 执行 `towery send -`（正文经 stdin 传入），把结果发回频道。
   结果第一行写 `reply-to: <消息号>` 时，会作为对这条消息的回复。
4. `towery send` 执行完，bridge 结束这一轮。

识别条件：最新一条用户消息里有 `[towery] … Run: towery read` 这一行，并且 agent 带了 shell 类工具
（如 `bash`、`shell`、`exec_command`）。请求历史里由 bridge 直接处理的步骤显示为“Towery 中转”。
附件不中转（bridge 不存文件）。运行 agent 的机器上 `towery` 命令必须在 PATH 里。

## 4. 协议与限制

- GET /health（公开，仅代表 bridge 可访问，不证明 Muse 在线；密钥状态请看 /admin）
- GET /v1/models、POST /v1/chat/completions（API_KEY）
- POST /mcp：Muse 连接器（Worker 密钥 / MUSE_KEY）
- GET /admin 管理页面；/admin/api/*（ADMIN_KEY）
- 保留 messages、tools、tool_choice、多轮历史和多模态内容，不静默截断。
- 支持函数工具调用及 SSE、stream_options.include_usage；usage 为字符数估算。
- 20 个并发待处理请求、每次最多领取 8 个。
- 单个请求最长等待 Muse 600 秒，可在 `/admin` 队列页调整（60–1800 秒，只影响之后的新请求）。
  Muse 超过这个时间才提交会被丢弃（历史中显示“回答晚到”）。客户端超时必须比它长：
  opencode 默认 300 秒，需把该 provider 的 `options.timeout` 设为 610000 或 `false`。
- 流式请求等待期间会以思考内容（`reasoning_content`）发送进度：“已加入队列，等待 Muse 领取…”、
  “Muse 已领取请求，正在作答…”，之后每 30 秒一句“仍在等待 Muse 回答（已等待 N 秒，最长 M 秒）…”，
  回答到达时再发一句“Muse 已回答（用时 N 秒）。”，然后输出正文。
  opencode 等客户端把它显示为思考过程，不会混进回答。默认关闭，可在 `/admin` 队列页开启（设置 `stream_progress`）。
- 768 KiB JSON 请求/回包限制，超出返回 413；大图片请使用可信公开 HTTPS 地址。
- 已领取的任务不会被再次派发；Muse 中途停止时该轮会超时，客户端需重试。
- 过期任务由 Durable Object alarm 清理；正常完成立即删除存储。
- 工具执行在客户端，不在 Workers 或 Muse 环境；客户端仍应保留工具执行审批。
- 不支持 Responses API、embeddings、音频端点、真实 token 计数或 n>1。
- Workers 会临时持有完整请求，Muse 也会读取；请勿发送不必要的敏感数据。
- 客户端断开（含非流式请求超时）时任务立即从队列移除，不再派发给 Muse；
  依赖 `Request.signal`，compatibility_date ≥ 2026-11-17 默认开启。
- **提示注入风险**：持有 API_KEY 的调用方可在 messages 中写入指令，诱导 Muse 泄露凭据、
  使用你账号里的其他连接器或记忆。连接器 instructions 只是软约束：只把 API_KEY 发给可信调用方，
  值守用的 Muse 对话不要启用其他敏感连接器，并定期轮换密钥。
- 免费计划存在请求数与 Durable Object 存储限制，不能保证无限免费。

## 5. 本地测试

```sh
npm test
npm run dev
```

本地打开 http://localhost:8787/admin 生成本地 ADMIN_KEY，再在面板中创建测试密钥。
也可以把固定的测试密钥放在未提交的 .dev.vars 文件（可选）：
```ini
API_KEY=local-client-test-key
MUSE_KEY=local-worker-test-key
```
本地可用任意 MCP 客户端连接 `http://localhost:8787/mcp`（带 Worker 密钥）模拟 Muse，
调用 `wait_for_requests` 与 `submit_answer`（不消耗 Muse 推理）。
真实的 muse.ai 连接器需要有你的账号权限才能验证。

## 6. 管理面板

打开 `/admin`（同一个 Worker，无需额外服务）。功能：

- **队列**：每个任务的状态（等待中 / Muse 处理中 / 已回答）、调用方、剩余时间、请求概要与内容预览；
  可手动取消任务（调用方收到 503）。顶部显示 Muse 最后联系、最后领取、最后提交的时间，
  90 秒内有联系即视为在线（记录间隔约 30 秒，避免每次轮询都写存储）。
- **请求历史**：保留最近 1000 条，记录时间、调用方、模型、状态（成功 / 超时 / 已取消 /
  客户端断开 / 队列满 / 无效请求 / 错误）、耗时、估算 token、提问预览与 Muse 回答预览
  （前 500 字，工具调用显示工具名）；可按状态、调用方筛选。不保存完整请求或回答，
  `ADMIN_PREVIEW=false` 时两种预览都不保存。
- **用量**：按调用方、按 UTC 日期汇总请求数、成功率、估算 token，保留 90 天。
- **接入 Muse**：生成连接器密钥、发给 muse.ai 的接入话术（连接器地址已填好）和客户端设置，
  均可一键复制，并显示 Muse 是否已连接。
- **密钥**：在线新建客户端密钥（每个调用方一把，用量分开统计）和 Worker 密钥；
  客户端密钥默认生成 `sk-` 开头的 OpenAI 风格格式（兼容要求 sk- 前缀的客户端），也可选 `mbc_` / `mbw_` 前缀；
  环境变量里的 API_KEY / MUSE_KEY 可停用、恢复；面板创建的密钥吊销后不可恢复。
  轮换流程：新建 → 客户端或 Muse 换上新密钥 → 确认“最后使用”更新 → 停用或吊销旧密钥。

**ADMIN_KEY**

- 无需手动设置：部署后**第一次**访问 `/admin` 时自动生成并只显示一次，之后需要输入它登录。
- ⚠️ **谁先访问 `/admin`，谁就拿到管理权**（可创建密钥白用 Muse、吊销你的密钥、查看请求预览），
  workers.dev 地址可能被猜到。请在部署后立即访问并确认看到的是“管理密钥已生成”页面；
  如果看到的是登录页，说明密钥已被别人领取，请按下一条处理。
- 丢失或被抢先领取：运行 `npx wrangler secret put ADMIN_KEY` 设置一把自己的密钥，它会覆盖生成的密钥；
  然后在“密钥”页检查并吊销陌生的密钥。删除这个 secret 后会恢复使用生成的密钥。
- 可在“密钥”页在线轮换生成的 ADMIN_KEY，旧密钥立即失效。
- 登录后密钥只保存在当前标签页的 sessionStorage，关闭标签页即失效。

**隐私**：队列与历史默认显示最后一条用户消息的前 120 个字符。不需要时设置
`npx wrangler secret put ADMIN_PREVIEW` 为 `false`（或在 wrangler.toml `[vars]` 中设置），之后的历史不再记录预览。
