# Muse Bridge for Cloudflare Workers（独立版）

基于上游 [muse-bridge](https://github.com/pooops15/muse-bridge)（MIT），无需 9Router、VPS、SSH、D1 或外部服务器。
Workers 提供 OpenAI Chat Completions API，SQLite Durable Object 存储队列。
**Muse 本身仍需运行，并允许 Hook 唤醒 Agent**。这不是 Muse 官方推理 API，也不在 Workers 内运行 Muse 模型。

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

**最简单：在 muse.ai 对话中直接接入。** 打开 `/admin` →“接入 Muse”页，点“生成 Worker 密钥并填入”，
复制整段 prompt 发到 muse.ai 对话即可。Muse 会从本仓库
（https://github.com/zhugeyufeng/muse-bridge-cfworkers ）下载 `muse/bridge.py` 与 `muse/prompt.txt`，
按页面内置的 SHA-256 校验（不一致即停止），写入配置并设置 Hook。页面顶部显示“Muse 已连接”即完成。
校验值对应当前部署的版本：更新这两个文件并推送后，请重新部署再复制 prompt。

也可以手动配置：
将 muse/bridge.py 与 muse/prompt.txt 放到 Muse 环境的 ~/muse-bridge/。
Python 3 标准库即可，不需 pip。创建密钥文件，替换示例值：

```sh
mkdir -p ~/.config/muse-bridge ~/muse-bridge
chmod 700 ~/.config/muse-bridge
umask 077
cat > ~/.config/muse-bridge/config.json <<'JSON'
{"url":"https://muse-bridge.YOUR-SUBDOMAIN.workers.dev","key":"YOUR_MUSE_KEY"}
JSON
chmod 600 ~/.config/muse-bridge/config.json
python3 ~/muse-bridge/bridge.py status
```

将原 Muse Hook 的 SSH 队列检查命令换为：
```sh
python3 ~/muse-bridge/bridge.py hook
```

按 Muse 实际 Hook 配置方式设为每 5–15 秒执行一次；仅 stdout 非空时唤醒 Agent，
空输出则不唤醒。用 muse/prompt.txt 的内容替换旧的 Worker prompt。
若 Muse 的 Hook 不支持 stdout 触发，请在其现有唤醒脚本中判断上述命令输出。
上游仓库未提供 Muse 平台的自动注册接口，因此这一步需在现有 Muse 环境配置。
建议避免多个协调器同时唤醒；队列 claim 本身是原子的，不会重复派发。
空轮询也会消耗 Workers/DO 请求额度，建议根据实际用量调整间隔。

## 3. 客户端配置

| 参数 | 值 |
|---|---|
| Provider | OpenAI-compatible |
| Base URL | https://muse-bridge.YOUR-SUBDOMAIN.workers.dev/v1 |
| API Key | API_KEY 的值 |
| Model | muse（也接受 ms/muse） |
| Timeout | 至少 250 秒 |

```sh
export BASE=https://muse-bridge.YOUR-SUBDOMAIN.workers.dev
export API_KEY=YOUR_API_KEY
curl "$BASE/health"
curl "$BASE/v1/models" -H "Authorization: Bearer $API_KEY"
curl "$BASE/v1/chat/completions" -H "Authorization: Bearer $API_KEY" \
 -H 'Content-Type: application/json' -d '{"model":"muse","messages":[{"role":"user","content":"你好"}],"stream":false}'
```

Streaming 将 stream 改为 true，curl 添加 -N。服务立即发 SSE 注释，等待 Muse
完整答案后切片输出（非真正的逐 token 推理），结束时发送 [DONE]。

## 4. 协议与限制

- GET /health（公开，仅代表 bridge 可访问，不证明 Muse 在线；密钥状态请看 /admin）
- GET /v1/models、POST /v1/chat/completions（API_KEY）
- GET /worker/status、POST /worker/claim、POST /worker/complete（MUSE_KEY）
- GET /admin 管理页面；/admin/api/*（ADMIN_KEY）
- 保留 messages、tools、tool_choice、多轮历史和多模态内容，不静默截断。
- 支持函数工具调用及 SSE、stream_options.include_usage；usage 为字符数估算。
- 20 个并发待处理请求、每次最多 claim 8 个，单轮等待最多 240 秒。
- 768 KiB JSON 请求/回包限制，超出返回 413；大图片请使用可信公开 HTTPS 地址。
- 已 claim 的任务不会被再次派发；Muse 崩溃时该轮会超时，客户端需重试。
- 过期任务由 Durable Object alarm 清理；正常完成立即删除存储。
- 工具执行在客户端，不在 Workers 或 Muse 环境；客户端仍应保留工具执行审批。
- 不支持 Responses API、embeddings、音频端点、真实 token 计数或 n>1。
- Workers 会临时持有完整请求，Muse 也会读取；请勿发送不必要的敏感数据。
- 客户端断开（含非流式请求超时）时任务立即从队列移除，不再派发给 Muse；
  依赖 `Request.signal`，compatibility_date ≥ 2026-11-17 默认开启。
- **提示注入风险**：持有 API_KEY 的调用方可在 messages 中写入指令，诱导 Muse Agent
  读取并泄露 MUSE_KEY 或本机文件。prompt.txt 只是软约束：请让 Agent 运行在权限受限、
  没有其他敏感数据的环境中，只把 API_KEY 发给可信调用方，并定期轮换两把密钥。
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
本地测试可使用另一个终端模拟 Muse claim 与 complete（不消耗 Muse 推理），
例如设置 `MUSE_BRIDGE_URL=http://localhost:8787` 与 `MUSE_KEY` 后运行 bridge.py。
真实 Muse Hook 唤醒及云端部署需要有你的账号权限才能验证。

## 6. 管理面板

打开 `/admin`（同一个 Worker，无需额外服务）。功能：

- **队列**：每个任务的状态（等待中 / Muse 处理中 / 已回答）、调用方、剩余时间、请求概要与内容预览；
  可手动取消任务（调用方收到 503）。顶部显示 Muse 最后联系、最后领取、最后提交的时间，
  90 秒内有联系即视为在线（记录间隔约 30 秒，避免每次轮询都写存储）。
- **请求历史**：保留最近 1000 条，记录时间、调用方、模型、状态（成功 / 超时 / 已取消 /
  客户端断开 / 队列满 / 无效请求 / 错误）、耗时、估算 token 与预览；可按状态、调用方筛选。
  不保存完整请求或回答。
- **用量**：按调用方、按 UTC 日期汇总请求数、成功率、估算 token，保留 90 天。
- **接入 Muse**：分步说明（创建 Worker 密钥、放置 bridge.py、写入已填好地址的 config.json、
  Hook 命令、Agent prompt、客户端设置），每段都可一键复制，并显示 Muse 是否已连接。
  页面上的 prompt 与文件校验值来自 `src/muse-prompt.js`；修改 `muse/prompt.txt` 或 `muse/bridge.py`
  后运行 `npm run sync-muse` 重新生成（`npm test` 会检查是否过期）。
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
