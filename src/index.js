import {ADMIN_PAGE} from "./admin-page.js";
import {handleMcp} from "./mcp.js";
import {planTowery} from "./towery.js";

// How long a request waits for Muse's answer. Muse agents often need several minutes,
// so the default is 10 minutes; the admin panel can set 60 s - 30 min.
const WAIT = 600_000, MIN_WAIT = 60_000, MAX_WAIT = 1_800_000, LIMIT = 20, MAX_BODY = 768 * 1024;
const MAX_CLAIM_WAIT = 25;
const PROGRESS_EVERY = 30_000; // how often a streamed request repeats "still waiting" // seconds; stays well under proxy idle timeouts
const HISTORY_KEEP = 1000, USAGE_DAYS = 90, MAX_KEYS = 50;
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Mcp-Protocol-Version, Mcp-Session-Id",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Cache-Control": "no-store"
};
const PAGE_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff"
};
// path -> [role, ...allowed methods]. client = API callers, worker = Muse (MCP connector), admin = ADMIN_KEY,
// setup = unauthenticated first-visit ADMIN_KEY generation.
const ROUTES = {
  "/v1/models": ["client","GET"],
  "/v1/chat/completions": ["client","POST"],
  "/mcp": ["worker","POST"],
  "/admin/api/setup": ["setup","GET","POST"],
  "/admin/api/admin-key/rotate": ["admin","POST"],
  "/admin/api/overview": ["admin","GET"],
  "/admin/api/cancel": ["admin","POST"],
  "/admin/api/history": ["admin","GET"],
  "/admin/api/usage": ["admin","GET"],
  "/admin/api/keys": ["admin","GET","POST"],
  "/admin/api/keys/update": ["admin","POST"],
  "/admin/api/settings": ["admin","POST"]
};
const ENV_KEY_NAMES = {client:"API_KEY", worker:"MUSE_KEY", admin:"ADMIN_KEY"};
const KEY_PREFIX = {client:"mbc_", worker:"mbw_", admin:"mba_"};
const json = (obj, status = 200) => Response.json(obj, {status, headers: CORS});
const error = (message, status, type = "invalid_request_error") => json({error:{message,type}},status);
const now = () => Date.now();
const uuid = () => crypto.randomUUID().replaceAll("-", "");
const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2,"0")).join("");
const sha256 = async s => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
const day = t => new Date(t).toISOString().slice(0,10);
const models = ["muse", "ms/muse"];
const route = path => Object.hasOwn(ROUTES,path) ? ROUTES[path] : null;
// All three secrets are optional (keys can be created in /admin), but any that are set must differ.
const secretsOk = env => {
  const set = [env.API_KEY, env.MUSE_KEY, env.ADMIN_KEY].filter(Boolean);
  return new Set(set).size === set.length;
};
const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
// 48 unbiased base62 chars (~285 bits), for OpenAI-style "sk-..." keys that some clients expect.
function base62(n) {
  let out = "";
  while (out.length < n) for (const b of crypto.getRandomValues(new Uint8Array(n))) if (b < 248 && out.length < n) out += BASE62[b % 62];
  return out;
}
const KEY_FORMATS = ["sk","prefixed"];
const newKey = (role, format = "prefixed") => format === "sk" ? "sk-" + base62(48) : KEY_PREFIX[role] + hex(crypto.getRandomValues(new Uint8Array(32)));
function same(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0; for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}
async function body(req) {
  if (Number(req.headers.get("Content-Length")) > MAX_BODY) throw new Error("body too large");
  const reader = req.body?.getReader();
  if (!reader) throw new Error("missing body");
  let size = 0; const chunks = [];
  for (;;) {
    const {done,value} = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY) { await reader.cancel(); throw new Error("body too large"); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const c of chunks) { bytes.set(c,offset); offset += c.byteLength; }
  return JSON.parse(new TextDecoder().decode(bytes));
}
const bodyError = e => e.message === "body too large" ? error("body too large",413) : error("invalid JSON",400);
function validate(req) {
  if (!req || !models.includes(req.model)) return "model must be muse or ms/muse";
  if (!Array.isArray(req.messages) || !req.messages.length || req.messages.some(m => !m || typeof m.role !== "string")) return "messages must be a nonempty array";
  if (req.n !== undefined && req.n !== 1) return "only n=1 is supported";
  if (req.stream !== undefined && typeof req.stream !== "boolean") return "stream must be boolean";
  if (req.tools !== undefined && (!Array.isArray(req.tools) || req.tools.some(t => t?.type !== "function" || typeof t.function?.name !== "string"))) return "only function tools are supported";
  const choice = req.tool_choice;
  if (choice !== undefined && !["none","auto","required"].includes(choice) && !(choice?.type === "function" && req.tools?.some(t=>t.function.name===choice.function?.name))) return "invalid tool_choice";
  if (choice === "required" && !req.tools?.length) return "required tool_choice needs tools";
}
function normalize(answer, req) {
  if (!answer || typeof answer !== "object") throw new Error("invalid answer");
  const choice = req.tool_choice;
  if (Array.isArray(answer.tool_calls) && answer.tool_calls.length) {
    if (choice === "none") throw new Error("tool calls disabled");
    if (req.parallel_tool_calls === false && answer.tool_calls.length > 1) throw new Error("parallel tool calls disabled");
    const ids = new Set();
    const calls = answer.tool_calls.map(c => {
      const name = c?.function?.name;
      if (!req.tools?.some(t => t.function.name === name) || (choice?.type === "function" && name !== choice.function.name)) throw new Error("tool not allowed");
      const args = typeof c.function.arguments === "string" ? JSON.parse(c.function.arguments) : c.function.arguments;
      if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("arguments must be a JSON object");
      const id = typeof c.id === "string" && c.id ? c.id : "call_" + uuid();
      if (ids.has(id)) throw new Error("duplicate tool call id");
      ids.add(id);
      return {id,type:"function",function:{name,arguments:JSON.stringify(args)}};
    });
    return {content:null,tool_calls:calls};
  }
  if (choice === "required" || choice?.type === "function") throw new Error("tool call required");
  if (typeof answer.content !== "string") throw new Error("content must be a string");
  return {content:answer.content};
}
const estimate = s => Math.max(1,Math.floor(s.length/4));
const promptTokens = req => estimate(JSON.stringify(req.messages)+JSON.stringify(req.tools||[]));
function usage(req, answer) {
  const prompt_tokens = promptTokens(req);
  const completion_tokens = estimate(answer.tool_calls ? JSON.stringify(answer.tool_calls) : answer.content);
  return {prompt_tokens,completion_tokens,total_tokens:prompt_tokens+completion_tokens,
    prompt_tokens_details:{cached_tokens:0},completion_tokens_details:{reasoning_tokens:0}};
}
// Short text of the last user message, for the admin queue/history views.
function preview(req) {
  const messages = Array.isArray(req?.messages) ? req.messages : [];
  const m = messages.findLast(m => m?.role === "user") ?? messages.at(-1);
  let c = m?.content;
  if (Array.isArray(c)) c = c.map(p => p?.type === "text" ? p.text : "[" + (p?.type || "part") + "]").join(" ");
  if (typeof c !== "string") c = "";
  const chars = Array.from(c.replace(/\s+/g," ").trim());
  return chars.length > 120 ? chars.slice(0,120).join("") + "…" : chars.join("");
}
// Short text of Muse's answer for the history view: the reply text, or the names of the tools it called.
const ANSWER_PREVIEW = 500;
function answerPreview(answer) {
  if (!answer) return null;
  if (answer.tool_calls) return "[调用工具] " + answer.tool_calls.map(c => c?.function?.name ?? "?").join(", ");
  const chars = Array.from(typeof answer.content === "string" ? answer.content.trim() : "");
  return chars.length > ANSWER_PREVIEW ? chars.slice(0,ANSWER_PREVIEW).join("") + "…" : chars.join("");
}
function completion(req, answer, id, created) {
  return {id,object:"chat.completion",created,model:req.model,choices:[{index:0,message:{role:"assistant",...answer},finish_reason:answer.tool_calls?"tool_calls":"stop"}],usage:usage(req,answer)};
}
function* chunks(req, answer, id, created) {
  const base = {id,object:"chat.completion.chunk",created,model:req.model};
  const make = (delta,finish_reason=null) => ({...base,choices:[{index:0,delta,finish_reason,logprobs:null}]});
  yield make({role:"assistant",content:""});
  if (answer.tool_calls) yield make({tool_calls:answer.tool_calls.map((c,index)=>({index,...c}))});
  else {
    const chars = Array.from(answer.content);
    for (let i=0;i<chars.length;i+=120) yield make({content:chars.slice(i,i+120).join("")});
  }
  const finish = make({},answer.tool_calls?"tool_calls":"stop");
  // With stream_options.include_usage follow OpenAI: a final chunk with empty choices carries usage.
  // Without it many CLIs still read usage from the last chunk, so attach it to the finish chunk.
  if (req.stream_options?.include_usage) { yield finish; yield {...base,choices:[],usage:usage(req,answer)}; }
  else yield {...finish,usage:usage(req,answer)};
}
const FAILURES = {
  canceled: ["request canceled by bridge admin",503,"server_error"],
  timeout: ["Muse did not answer in time",504,"timeout"]
};
export default {
  async fetch(req, env) {
    const path = new URL(req.url).pathname.replace(/\/$/,"") || "/";
    if (req.method === "OPTIONS") return new Response(null,{status:204,headers:CORS});
    if (path === "/health" && req.method === "GET") return json({ok:true,service:"muse-bridge"});
    if (path === "/admin" && req.method === "GET") return new Response(ADMIN_PAGE,{headers:PAGE_HEADERS});
    const r = route(path);
    if (!r) return error("not found",404);
    if (!secretsOk(env)) return error("API_KEY, MUSE_KEY and ADMIN_KEY must all differ",503,"server_error");
    const [role,...methods] = r;
    if (!methods.includes(req.method)) return error("method not allowed",405);
    // Keys are checked in the Durable Object, which also holds keys created or generated through the admin panel.
    return env.QUEUE.get(env.QUEUE.idFromName("default")).fetch(req);
  }
};

export class MuseQueue {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env || {};
    this.defaultWaitMs = Number(this.env.WAIT_MS) > 0 ? Number(this.env.WAIT_MS) : WAIT;
    this.preview = !["0","false","off","no"].includes(String(this.env.ADMIN_PREVIEW ?? "").trim().toLowerCase());
    this.sql = ctx.storage.sql;
    this.waiters = new Map();
    this.claimers = new Set(); // long-polling wait_for_requests calls waiting for a new job
    this.ended = new Map();   // job id -> why it left the queue early (canceled / aborted)
    this.touched = new Map(); // throttles meta timestamp writes
    this.claimedAt = new Map(); // job id -> when Muse claimed it (kept for the history row)
    this.rejects = new Map();   // job id -> {count, last} rejected submit_answer attempts
    for (const q of [
      "CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, created INTEGER NOT NULL, deadline INTEGER NOT NULL, request TEXT NOT NULL, token TEXT, answer TEXT, claimed_at INTEGER, caller_id TEXT, caller_name TEXT)",
      "CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v INTEGER)",
      "CREATE TABLE IF NOT EXISTS keys(id TEXT PRIMARY KEY, role TEXT NOT NULL, name TEXT NOT NULL, hash TEXT NOT NULL UNIQUE, created INTEGER NOT NULL, revoked INTEGER)",
      "CREATE TABLE IF NOT EXISTS history(id TEXT PRIMARY KEY, created INTEGER NOT NULL, finished INTEGER NOT NULL, caller_id TEXT, caller_name TEXT, model TEXT, stream INTEGER, messages INTEGER, status TEXT NOT NULL, prompt_tokens INTEGER, completion_tokens INTEGER, preview TEXT, claimed_at INTEGER, rejected INTEGER, last_error TEXT, late_answer INTEGER, answer TEXT)",
      "CREATE INDEX IF NOT EXISTS history_created ON history(created)",
      "CREATE TABLE IF NOT EXISTS usage(day TEXT NOT NULL, caller_id TEXT NOT NULL, caller_name TEXT, requests INTEGER NOT NULL DEFAULT 0, ok INTEGER NOT NULL DEFAULT 0, errors INTEGER NOT NULL DEFAULT 0, prompt_tokens INTEGER NOT NULL DEFAULT 0, completion_tokens INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(day,caller_id))"
    ]) this.sql.exec(q);
    // Upgrade a jobs table created by v1.0.0.
    for (const col of ["claimed_at INTEGER","caller_id TEXT","caller_name TEXT"]) {
      try { this.sql.exec("ALTER TABLE jobs ADD COLUMN " + col); } catch {}
    }
    // Delivery diagnostics added to history later.
    for (const col of ["claimed_at INTEGER","rejected INTEGER","last_error TEXT","late_answer INTEGER","answer TEXT"]) {
      try { this.sql.exec("ALTER TABLE history ADD COLUMN " + col); } catch {}
    }
  }
  prune() { this.sql.exec("DELETE FROM jobs WHERE deadline <= ?",now()); }
  async schedule() {
    const row = this.sql.exec("SELECT MIN(deadline) AS next FROM jobs").one();
    if (row.next !== null) await this.ctx.storage.setAlarm(row.next);
  }
  async alarm() { this.prune(); await this.schedule(); }
  getMeta(k) { return this.sql.exec("SELECT v FROM meta WHERE k=?",k).toArray()[0]?.v ?? null; }
  setMeta(k, v) { this.sql.exec("INSERT INTO meta(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v",k,v); }
  touch(k, gap = 0) {
    const t = now();
    if (gap && t - (this.touched.get(k) ?? 0) < gap) return;
    this.touched.set(k,t);
    this.setMeta(k,t);
  }
  async auth(req, role) {
    const h = await sha256(req.headers.get("Authorization") || "");
    const secret = this.env[ENV_KEY_NAMES[role]];
    // An ADMIN_KEY secret replaces the generated admin key (recovery path if it was lost or taken).
    if (role === "admin" && secret) return same(h, await sha256("Bearer " + secret)) ? {id:"env:admin",name:"ADMIN_KEY"} : null;
    let caller = null;
    if (role !== "admin" && typeof secret === "string" && secret && !this.getMeta("env_disabled:"+role) && same(h, await sha256("Bearer " + secret))) {
      caller = {id:"env:"+role,name:ENV_KEY_NAMES[role]};
    } else {
      const row = this.sql.exec("SELECT id,name FROM keys WHERE hash=? AND role=? AND revoked IS NULL",hex(h),role).toArray()[0];
      if (row) caller = {id:row.id,name:row.name};
    }
    if (caller) this.touch("used:"+caller.id,60000);
    return caller;
  }
  async fetch(req) {
    const path = new URL(req.url).pathname.replace(/\/$/,"");
    const role = route(path)?.[0];
    this.prune();
    if (!role) return error("not found",404);
    if (role === "setup") return this.setup(req);
    if (role === "admin") {
      if (!await this.auth(req,"admin")) return error("invalid API key",401,"authentication_error");
      return this.admin(req,path);
    }
    const caller = await this.auth(req,role);
    if (!caller) {
      if (!this.hasKey(role)) return error("no "+(role === "client" ? "client" : "worker")+" key configured; create one at /admin",503,"server_error");
      if (path === "/mcp") return new Response(JSON.stringify({error:{message:"worker key required: Authorization: Bearer <worker key>",type:"authentication_error"}}),
        {status:401,headers:{...CORS,"Content-Type":"application/json","WWW-Authenticate":'Bearer realm="muse-bridge"'}});
      return error("invalid API key",401,"authentication_error");
    }
    if (path === "/v1/models") return json({object:"list",data:models.map(id=>({id,object:"model",created:0,owned_by:"muse"}))});
    if (role === "worker") this.touch("worker_seen",30000);
    let data;
    try { data = await body(req); } catch(e) {
      if (path === "/mcp" && e.message !== "body too large") return json({jsonrpc:"2.0",id:null,error:{code:-32700,message:"parse error"}},400);
      return bodyError(e);
    }
    if (path === "/mcp") {
      const reply = await handleMcp(this,req,data);
      return reply === null ? new Response(null,{status:202,headers:CORS}) : json(reply);
    }
    return this.chat(req,data,caller);
  }
  // The admin setting (meta wait_ms) wins over the WAIT_MS variable and the built-in default.
  waitMs() { return this.getMeta("wait_ms") ?? this.defaultWaitMs; }
  // Streamed waiting progress (sent as thinking) is off unless turned on in the panel.
  streamProgress() { return this.getMeta("stream_progress") === 1; }
  pendingCount() { return this.sql.exec("SELECT COUNT(*) AS n FROM jobs WHERE token IS NULL").one().n; }
  // Claim up to `limit` (1-8) pending jobs. With waitSeconds (max 25) this long-polls until a job
  // arrives, so a Muse agent can stay in a claim loop without a hook. Returns null if the caller left.
  async claimJobs(limit, waitSeconds, signal) {
    const count = Math.max(1,Math.min(8,Math.floor(limit) || 1));
    const select = () => [...this.sql.exec("SELECT id,created,deadline,request FROM jobs WHERE token IS NULL ORDER BY created LIMIT ?",count)];
    let rows = select();
    const wait = Math.max(0,Math.min(MAX_CLAIM_WAIT,Number(waitSeconds) || 0)) * 1000;
    if (!rows.length && wait) {
      await new Promise(resolve => {
        const done = () => { clearTimeout(timer); this.claimers.delete(done); resolve(); };
        const timer = setTimeout(done,wait);
        this.claimers.add(done);
        signal?.addEventListener("abort",done,{once:true});
      });
      if (signal?.aborted) return null;
      this.prune();
      rows = select();
    }
    const t = now();
    const jobs = rows.map(row => {
      const token = uuid();
      this.sql.exec("UPDATE jobs SET token=?, claimed_at=? WHERE id=?",token,t,row.id);
      this.claimedAt.set(row.id,t);
      this.waiters.get(row.id)?.(); // lets a streaming caller report the claim right away
      return {id:row.id,received_at:row.created/1000,deadline:row.deadline/1000,token,request:JSON.parse(row.request)};
    });
    if (jobs.length) this.touch("last_claim");
    return jobs;
  }
  // Store Muse's answer for a claimed job. Returns [httpStatus, errorMessage].
  completeJob(id, token, rawAnswer) {
    const row = this.sql.exec("SELECT request,token,answer FROM jobs WHERE id=?",id).toArray()[0];
    if (!row) {
      // Muse answered after the caller timed out or disconnected: note it on the finished history row.
      this.sql.exec("UPDATE history SET late_answer=? WHERE id=? AND late_answer IS NULL",now(),id);
      return [409,"job expired: the caller already timed out or disconnected"];
    }
    if (row.token !== token) return [409,"invalid claim token"];
    if (row.answer !== null) return [200,null];
    let answer;
    try { answer = normalize(rawAnswer,JSON.parse(row.request)); } catch(e) {
      const r = this.rejects.get(id) ?? {count:0};
      this.rejects.set(id,{count:r.count+1,last:String(e.message).slice(0,200)});
      return [400,e.message];
    }
    this.sql.exec("UPDATE jobs SET answer=? WHERE id=?",JSON.stringify(answer),id);
    this.touch("last_complete");
    this.waiters.get(id)?.();
    return [200,null];
  }
  async chat(req, data, caller) {
    const id = uuid(), created = now();
    const record = (status, answer = null) => this.record(id,created,caller,data,status,answer);
    const invalid = validate(data);
    if (invalid) { record("invalid"); return error(invalid,400); }
    // Towery members: the bridge runs `towery read` / `towery send` through the agent's shell tool
    // and only the task itself goes to Muse (see towery.js).
    const towery = planTowery(data);
    if (towery && towery.kind !== "task") {
      const answer = towery.kind === "call" ? {content:null,tool_calls:[towery.call]} : {content:towery.text};
      record("relay",answer);
      return this.local(data,answer,"chatcmpl-"+id,Math.floor(created/1000));
    }
    const finish = answer => towery && answer && !answer.tool_calls ? {content:null,tool_calls:[towery.wrap(answer.content)]} : answer;
    if (this.sql.exec("SELECT COUNT(*) AS n FROM jobs").one().n >= LIMIT) { record("busy"); return error("Muse bridge busy",429,"rate_limit_error"); }
    if (req.signal?.aborted) { record("aborted"); return error("client disconnected",499); }
    const deadline = created+this.waitMs();
    this.sql.exec("INSERT INTO jobs(id,created,deadline,request,caller_id,caller_name) VALUES(?,?,?,?,?,?)",id,created,deadline,JSON.stringify(towery ? towery.request : data),caller.id,caller.name);
    await this.schedule();
    for (const wake of [...this.claimers]) wake();
    const cid = "chatcmpl-"+id;
    const done = (status, answer) => { record(status,answer); this.ended.delete(id); this.remove(id); };
    // Client disconnects (non-stream timeouts included) free the slot so Muse never answers an abandoned job.
    req.signal?.addEventListener("abort",() => this.remove(id,"aborted"),{once:true});
    if (!data.stream) {
      let status = "error", answer = null;
      try {
        answer = finish(await this.wait(id,deadline));
        status = answer ? "ok" : this.ended.get(id) ?? "timeout";
        if (answer) return json(completion(data,answer,cid,Math.floor(created/1000)));
        const [message,code,type] = FAILURES[status] ?? FAILURES.timeout;
        return error(message,code,type);
      } finally { done(status,answer); }
    }
    const encoder = new TextEncoder();
    let canceled = false;
    const stream = new ReadableStream({
      start: controller => {
        const send = s => {
          if (canceled) return;
          try { controller.enqueue(encoder.encode(s)); } catch { canceled = true; this.remove(id,"aborted"); }
        };
        // Everything is sent as standard data chunks, never SSE comments (": ping"): some clients' SSE
        // parsers choke on comment-only events. An empty delta keeps the connection alive instead.
        const emit = delta => send("data: "+JSON.stringify({id:cid,object:"chat.completion.chunk",created:Math.floor(created/1000),model:data.model,
          choices:[{index:0,delta,finish_reason:null,logprobs:null}]})+"\n\n");
        emit({role:"assistant",content:""});
        // Waiting progress goes out as reasoning_content: clients like opencode show it as thinking,
        // so it never becomes part of the answer or of the next request's history.
        const progress = this.streamProgress();
        const note = text => emit({reasoning_content:text});
        const limit = Math.round((deadline-created)/1000);
        let claimed = false, lastNote = now();
        const tick = () => {
          const row = progress ? this.sql.exec("SELECT token FROM jobs WHERE id=?",id).toArray()[0] : null;
          if (!row) return emit({}); // keepalive only
          const t = now(), waited = Math.round((t-created)/1000);
          if (!claimed && row.token !== null) { claimed = true; lastNote = t; note("Muse 已领取请求，正在作答…\n"); }
          else if (t-lastNote >= PROGRESS_EVERY) {
            lastNote = t;
            note("仍在等待 Muse "+(claimed?"回答":"领取")+"（已等待 "+waited+" 秒，最长 "+limit+" 秒）…\n");
          }
          else emit({});
        };
        if (progress) note("已加入队列，等待 Muse 领取…\n");
        const task = (async () => {
          let status = "error", answer = null;
          try {
            answer = finish(await this.wait(id,deadline,tick));
            if (canceled) { status = this.ended.get(id) ?? "aborted"; return; }
            if (!answer) {
              status = this.ended.get(id) ?? "timeout";
              const [message,,type] = FAILURES[status] ?? FAILURES.timeout;
              send("data: "+JSON.stringify({error:{message,type}})+"\n\n");
            } else {
              status = "ok";
              if (progress) note("Muse 已回答（用时 "+Math.round((now()-created)/1000)+" 秒）。\n");
              for (const chunk of chunks(data,answer,cid,Math.floor(created/1000))) send("data: "+JSON.stringify(chunk)+"\n\n");
            }
            send("data: [DONE]\n\n");
          } catch { status = "error"; if (!canceled) send("data: "+JSON.stringify({error:{message:"Bridge failed",type:"server_error"}})+"\n\ndata: [DONE]\n\n"); }
          finally { done(status,answer); if (!canceled) try { controller.close(); } catch {} }
        })();
        this.ctx.waitUntil(task);
      },
      cancel: () => { canceled = true; this.remove(id,"aborted"); }
    });
    return new Response(stream,{headers:{...CORS,"Content-Type":"text/event-stream; charset=utf-8","X-Accel-Buffering":"no"}});
  }
  // Request history (metadata only, plus an optional short preview) and per-caller daily usage.
  record(id, created, caller, data, status, answer) {
    try {
      const req = data && typeof data === "object" && !Array.isArray(data) ? data : {};
      const hasMessages = Array.isArray(req.messages);
      const t = now();
      const prompt_tokens = hasMessages ? promptTokens(req) : 0;
      const completion_tokens = answer ? usage(req,answer).completion_tokens : 0;
      const rejected = this.rejects.get(id);
      this.sql.exec("INSERT INTO history(id,created,finished,caller_id,caller_name,model,stream,messages,status,prompt_tokens,completion_tokens,preview,claimed_at,rejected,last_error,answer) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        id,created,t,caller.id,caller.name,typeof req.model === "string" ? req.model.slice(0,64) : null,req.stream === true ? 1 : 0,
        hasMessages ? req.messages.length : 0,status,prompt_tokens,completion_tokens,this.preview && hasMessages ? preview(req) : null,
        this.claimedAt.get(id) ?? null,rejected?.count ?? 0,rejected?.last ?? null,this.preview ? answerPreview(answer) : null);
      this.sql.exec("DELETE FROM history WHERE created < (SELECT created FROM history ORDER BY created DESC LIMIT 1 OFFSET ?)",HISTORY_KEEP-1);
      const ok = status === "ok" || status === "relay" ? 1 : 0;
      this.sql.exec("INSERT INTO usage(day,caller_id,caller_name,requests,ok,errors,prompt_tokens,completion_tokens) VALUES(?,?,?,1,?,?,?,?) ON CONFLICT(day,caller_id) DO UPDATE SET caller_name=excluded.caller_name, requests=requests+1, ok=ok+excluded.ok, errors=errors+excluded.errors, prompt_tokens=prompt_tokens+excluded.prompt_tokens, completion_tokens=completion_tokens+excluded.completion_tokens",
        day(t),caller.id,caller.name,ok,1-ok,prompt_tokens,completion_tokens);
      this.sql.exec("DELETE FROM usage WHERE day < ?",day(t-USAGE_DAYS*86400000));
    } catch {} finally { this.claimedAt.delete(id); this.rejects.delete(id); }
  }
  async admin(req, path) {
    const q = new URL(req.url).searchParams;
    const int = (name, def, min, max) => { const n = Number.parseInt(q.get(name) ?? "",10); return Number.isFinite(n) ? Math.max(min,Math.min(max,n)) : def; };
    if (path === "/admin/api/overview") return json(this.overview());
    if (path === "/admin/api/history") {
      const where = [], args = [];
      for (const [col,param] of [["caller_id","caller"],["status","status"]]) if (q.get(param)) { where.push(col+"=?"); args.push(q.get(param)); }
      if (q.get("before")) { where.push("created<?"); args.push(int("before",0,0,Number.MAX_SAFE_INTEGER)); }
      const rows = [...this.sql.exec("SELECT * FROM history"+(where.length?" WHERE "+where.join(" AND "):"")+" ORDER BY created DESC LIMIT ?",...args,int("limit",100,1,500))];
      return json({history:rows.map(r => ({...r,stream:!!r.stream}))});
    }
    if (path === "/admin/api/usage") {
      const days = int("days",7,1,USAGE_DAYS), since = day(now()-(days-1)*86400000);
      const totals = "SUM(requests) AS requests, SUM(ok) AS ok, SUM(errors) AS errors, SUM(prompt_tokens) AS prompt_tokens, SUM(completion_tokens) AS completion_tokens";
      return json({
        days, since,
        callers:[...this.sql.exec("SELECT caller_id, MAX(caller_name) AS caller_name, "+totals+" FROM usage WHERE day>=? GROUP BY caller_id ORDER BY requests DESC",since)],
        daily:[...this.sql.exec("SELECT day, "+totals+" FROM usage WHERE day>=? GROUP BY day ORDER BY day",since)]
      });
    }
    if (path === "/admin/api/keys" && req.method === "GET") return json({keys:this.keys(),admin_key_source:this.env.ADMIN_KEY ? "env" : "generated",ready:{client:this.hasKey("client"),worker:this.hasKey("worker")}});
    if (path === "/admin/api/admin-key/rotate") {
      if (this.env.ADMIN_KEY) return error("ADMIN_KEY is set as a secret; rotate it with wrangler secret put ADMIN_KEY",400);
      const key = newKey("admin"), hash = hex(await sha256("Bearer " + key)), t = now();
      this.sql.exec("UPDATE keys SET revoked=? WHERE role='admin' AND revoked IS NULL",t);
      this.sql.exec("INSERT INTO keys(id,role,name,hash,created) VALUES(?,?,?,?,?)","key_"+uuid().slice(0,12),"admin","ADMIN_KEY",hash,t);
      return json({key});
    }
    let data;
    try { data = await body(req); } catch(e) { return bodyError(e); }
    if (path === "/admin/api/cancel") {
      if (typeof data?.id !== "string") return error("id required",400);
      if (!this.sql.exec("SELECT id FROM jobs WHERE id=?",data.id).toArray().length) return error("job not found",404);
      this.remove(data.id,"canceled");
      return json({ok:true});
    }
    if (path === "/admin/api/keys") {
      const role = data?.role, name = typeof data?.name === "string" ? data.name.trim().slice(0,40) : "";
      if (role !== "client" && role !== "worker") return error("role must be client or worker",400);
      // Client keys default to the sk- format OpenAI-compatible clients often require.
      const format = data.format ?? (role === "client" ? "sk" : "prefixed");
      if (!KEY_FORMATS.includes(format)) return error("format must be sk or prefixed",400);
      if (!name) return error("name required",400);
      if (this.sql.exec("SELECT COUNT(*) AS n FROM keys WHERE revoked IS NULL AND role!='admin'").one().n >= MAX_KEYS) return error("too many active keys",400);
      const key = newKey(role,format);
      const id = "key_" + uuid().slice(0,12), created = now();
      this.sql.exec("INSERT INTO keys(id,role,name,hash,created) VALUES(?,?,?,?,?)",id,role,name,hex(await sha256("Bearer " + key)),created);
      return json({id,role,name,created,key},201);
    }
    if (path === "/admin/api/settings") {
      const sec = data?.wait_seconds, progress = data?.stream_progress;
      if (sec === undefined && progress === undefined) return error("wait_seconds or stream_progress required",400);
      if (sec !== undefined && (!Number.isFinite(sec) || sec*1000 < MIN_WAIT || sec*1000 > MAX_WAIT)) return error("wait_seconds must be between "+MIN_WAIT/1000+" and "+MAX_WAIT/1000,400);
      if (progress !== undefined && typeof progress !== "boolean") return error("stream_progress must be a boolean",400);
      // A new wait applies to new requests; ones already queued keep their deadline.
      if (sec !== undefined) this.setMeta("wait_ms",Math.round(sec)*1000);
      if (progress !== undefined) this.setMeta("stream_progress",progress ? 1 : 0);
      return json({ok:true,wait_ms:this.waitMs(),stream_progress:this.streamProgress()});
    }
    if (path === "/admin/api/keys/update") {
      const {id, revoked} = data ?? {};
      if (typeof id !== "string" || typeof revoked !== "boolean") return error("id and revoked required",400);
      const envRole = {"env:client":"client","env:worker":"worker"}[id];
      if (envRole && !this.env[ENV_KEY_NAMES[envRole]]) return error("key not found",404);
      if (envRole) { this.setMeta("env_disabled:"+envRole,revoked ? now() : null); return json({ok:true}); }
      const row = this.sql.exec("SELECT role,revoked FROM keys WHERE id=?",id).toArray()[0];
      if (!row || row.role === "admin") return error("key not found",404);
      if (!revoked) return error("revoked keys cannot be restored; create a new key",400);
      if (row.revoked === null) this.sql.exec("UPDATE keys SET revoked=? WHERE id=?",now(),id);
      return json({ok:true});
    }
    return error("not found",404);
  }
  // Whether any usable key exists for a role (an enabled env secret or an active panel key).
  hasKey(role) {
    if (this.env[ENV_KEY_NAMES[role]] && !this.getMeta("env_disabled:"+role)) return true;
    return this.sql.exec("SELECT COUNT(*) AS n FROM keys WHERE role=? AND revoked IS NULL",role).one().n > 0;
  }
  hasAdminKey() {
    return !!this.env.ADMIN_KEY || this.sql.exec("SELECT COUNT(*) AS n FROM keys WHERE role='admin' AND revoked IS NULL").one().n > 0;
  }
  // First /admin visit: generate the admin key and show it once. Whoever calls this first owns the panel.
  async setup(req) {
    if (req.method === "GET") return json({initialized:this.hasAdminKey(),source:this.env.ADMIN_KEY ? "env" : "generated"});
    const key = newKey("admin"), hash = hex(await sha256("Bearer " + key));
    // Check and insert with no await in between, so two concurrent first visits cannot both get a key.
    if (this.hasAdminKey()) return error("admin key already issued",409);
    this.sql.exec("INSERT INTO keys(id,role,name,hash,created) VALUES(?,?,?,?,?)","key_"+uuid().slice(0,12),"admin","ADMIN_KEY",hash,now());
    return json({key},201);
  }
  overview() {
    const jobs = [...this.sql.exec("SELECT id,created,deadline,request,token IS NOT NULL AS claimed,claimed_at,answer IS NOT NULL AS answered,caller_name FROM jobs ORDER BY created")].map(r => {
      const q = JSON.parse(r.request);
      return {id:r.id,status:r.answered?"answered":r.claimed?"claimed":"pending",created:r.created,deadline:r.deadline,claimed_at:r.claimed_at,
        caller:r.caller_name,model:q.model,stream:!!q.stream,messages:q.messages.length,tools:q.tools?.length || 0,preview:this.preview ? preview(q) : null};
    });
    return {now:now(),limit:LIMIT,wait_ms:this.waitMs(),stream_progress:this.streamProgress(),wait_range:[MIN_WAIT,MAX_WAIT],preview:this.preview,
      worker_seen:this.getMeta("worker_seen"),last_claim:this.getMeta("last_claim"),last_complete:this.getMeta("last_complete"),
      ready:{client:this.hasKey("client"),worker:this.hasKey("worker")},jobs};
  }
  keys() {
    const used = id => this.getMeta("used:"+id);
    const env = ["client","worker"].filter(role => this.env[ENV_KEY_NAMES[role]]).map(role => ({id:"env:"+role,role,name:ENV_KEY_NAMES[role],source:"env",created:null,
      revoked:this.getMeta("env_disabled:"+role),last_used:used("env:"+role)}));
    const db = [...this.sql.exec("SELECT id,role,name,created,revoked FROM keys WHERE role!='admin' ORDER BY created DESC")].map(r => ({...r,source:"admin",last_used:used(r.id)}));
    return [...env,...db];
  }
  remove(id, reason) {
    if (reason && !this.ended.has(id) && this.sql.exec("SELECT id FROM jobs WHERE id=?",id).toArray().length) this.ended.set(id,reason);
    this.sql.exec("DELETE FROM jobs WHERE id=?",id);
    this.waiters.get(id)?.();
  }
  // A reply the bridge makes itself (Towery relay steps), without queueing a job for Muse.
  local(data, answer, cid, created) {
    if (!data.stream) return json(completion(data,answer,cid,created));
    let body = "";
    for (const chunk of chunks(data,answer,cid,created)) body += "data: "+JSON.stringify(chunk)+"\n\n";
    return new Response(body+"data: [DONE]\n\n",{headers:{...CORS,"Content-Type":"text/event-stream; charset=utf-8","X-Accel-Buffering":"no"}});
  }
  async wait(id,deadline,ping) {
    while (now() < deadline) {
      const row = this.sql.exec("SELECT answer FROM jobs WHERE id=?",id).toArray()[0];
      if (!row) return null;
      if (row.answer !== null) return JSON.parse(row.answer);
      await new Promise(resolve => {
        const finish = () => { clearTimeout(timer); this.waiters.delete(id); resolve(); };
        const timer = setTimeout(finish,Math.min(15000,Math.max(1,deadline-now())));
        this.waiters.set(id,finish);
      });
      if (now()<deadline) ping?.();
    }
    return null;
  }
}
export {normalize,validate,chunks,completion,preview};
