const WAIT = 240_000, LIMIT = 20, MAX_BODY = 768 * 1024;
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Cache-Control": "no-store"
};
const json = (obj, status = 200) => Response.json(obj, {status, headers: CORS});
const error = (message, status, type = "invalid_request_error") => json({error:{message,type}},status);
const now = () => Date.now();
const uuid = () => crypto.randomUUID().replaceAll("-", "");
const models = ["muse", "ms/muse"];
async function authorized(req, secret) {
  if (typeof secret !== "string" || !secret) return false;
  const hash = async s => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  const a = await hash(req.headers.get("Authorization") || ""), b = await hash("Bearer " + secret);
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
function usage(req, answer) {
  const estimate = s => Math.max(1,Math.floor(s.length/4));
  const prompt_tokens = estimate(JSON.stringify(req.messages)+JSON.stringify(req.tools||[]));
  const completion_tokens = estimate(answer.tool_calls ? JSON.stringify(answer.tool_calls) : answer.content);
  return {prompt_tokens,completion_tokens,total_tokens:prompt_tokens+completion_tokens};
}
function completion(req, answer, id, created) {
  return {id,object:"chat.completion",created,model:req.model,choices:[{index:0,message:{role:"assistant",...answer},finish_reason:answer.tool_calls?"tool_calls":"stop"}],usage:usage(req,answer)};
}
function* chunks(req, answer, id, created) {
  const base = {id,object:"chat.completion.chunk",created,model:req.model};
  const make = (delta,finish_reason=null) => ({...base,choices:[{index:0,delta,finish_reason}]});
  yield make({role:"assistant",content:""});
  if (answer.tool_calls) yield make({tool_calls:answer.tool_calls.map((c,index)=>({index,...c}))});
  else {
    const chars = Array.from(answer.content);
    for (let i=0;i<chars.length;i+=120) yield make({content:chars.slice(i,i+120).join("")});
  }
  yield make({},answer.tool_calls?"tool_calls":"stop");
  if (req.stream_options?.include_usage) yield {...base,choices:[],usage:usage(req,answer)};
}
export default {
  async fetch(req, env) {
    const path = new URL(req.url).pathname.replace(/\/$/,"") || "/";
    if (req.method === "OPTIONS") return new Response(null,{status:204,headers:CORS});
    if (path === "/health" && req.method === "GET") return json({ok:true,service:"muse-bridge",configured:!!(env.API_KEY && env.MUSE_KEY && env.API_KEY!==env.MUSE_KEY)});
    const client = path === "/v1/models" || path === "/v1/chat/completions";
    const worker = ["/worker/status","/worker/claim","/worker/complete"].includes(path);
    if (!client && !worker) return error("not found",404);
    if (!env.API_KEY || !env.MUSE_KEY || env.API_KEY===env.MUSE_KEY) return error("bridge secrets not configured",503,"server_error");
    if (!await authorized(req,client?env.API_KEY:env.MUSE_KEY)) return error("invalid API key",401,"authentication_error");
    if (path === "/v1/models" && req.method === "GET") return json({object:"list",data:models.map(id=>({id,object:"model",created:0,owned_by:"muse"}))});
    const expected = path === "/worker/status" ? "GET" : "POST";
    if (req.method !== expected || path === "/v1/models") return error("method not allowed",405);
    return env.QUEUE.get(env.QUEUE.idFromName("default")).fetch(req);
  }
};

export class MuseQueue {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.waitMs = Number(env?.WAIT_MS) > 0 ? Number(env.WAIT_MS) : WAIT;
    this.sql = ctx.storage.sql;
    this.waiters = new Map();
    this.sql.exec("CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, created INTEGER NOT NULL, deadline INTEGER NOT NULL, request TEXT NOT NULL, token TEXT, answer TEXT)");
  }
  prune() { this.sql.exec("DELETE FROM jobs WHERE deadline <= ?",now()); }
  async schedule() {
    const row = this.sql.exec("SELECT MIN(deadline) AS next FROM jobs").one();
    if (row.next !== null) await this.ctx.storage.setAlarm(row.next);
  }
  async alarm() { this.prune(); await this.schedule(); }
  async fetch(req) {
    const path = new URL(req.url).pathname.replace(/\/$/,"");
    this.prune();
    if (path === "/worker/status") {
      return json({pending:this.sql.exec("SELECT COUNT(*) AS n FROM jobs WHERE token IS NULL").one().n});
    }
    let data;
    try { data = await body(req); } catch(e) { return error(e.message === "body too large" ? "body too large" : "invalid JSON",e.message === "body too large"?413:400); }
    if (path === "/worker/claim") {
      const count = Number.isInteger(data?.limit) ? Math.max(1,Math.min(8,data.limit)) : 1;
      const rows = [...this.sql.exec("SELECT id,created,deadline,request FROM jobs WHERE token IS NULL ORDER BY created LIMIT ?",count)];
      const jobs = rows.map(row => {
        const token = uuid();
        this.sql.exec("UPDATE jobs SET token=? WHERE id=?",token,row.id);
        return {id:row.id,received_at:row.created/1000,deadline:row.deadline/1000,token,request:JSON.parse(row.request)};
      });
      return json({jobs});
    }
    if (path === "/worker/complete") {
      if (typeof data?.id !== "string" || typeof data.token !== "string") return error("id and token required",400);
      const row = this.sql.exec("SELECT request,token,answer FROM jobs WHERE id=?",data.id).toArray()[0];
      if (!row || row.token !== data.token) return error("job expired or invalid claim",409);
      if (row.answer !== null) return json({ok:true});
      let answer;
      try { answer = normalize(data.answer,JSON.parse(row.request)); } catch(e) { return error(e.message,400); }
      this.sql.exec("UPDATE jobs SET answer=? WHERE id=?",JSON.stringify(answer),data.id);
      this.waiters.get(data.id)?.();
      return json({ok:true});
    }
    if (path !== "/v1/chat/completions") return error("not found",404);
    const invalid = validate(data); if (invalid) return error(invalid,400);
    if (this.sql.exec("SELECT COUNT(*) AS n FROM jobs").one().n >= LIMIT) return error("Muse bridge busy",429,"rate_limit_error");
    if (req.signal?.aborted) return error("client disconnected",499);
    const id = uuid(), created = now(), deadline = created+this.waitMs;
    this.sql.exec("INSERT INTO jobs(id,created,deadline,request) VALUES(?,?,?,?)",id,created,deadline,JSON.stringify(data));
    await this.schedule();
    const cid = "chatcmpl-"+id;
    // Client disconnects (non-stream timeouts included) free the slot so Muse never answers an abandoned job.
    req.signal?.addEventListener("abort",() => this.remove(id),{once:true});
    if (!data.stream) {
      try {
        const answer = await this.wait(id,deadline);
        return answer ? json(completion(data,answer,cid,Math.floor(created/1000))) : error("Muse did not answer in time",504,"timeout");
      } finally { this.remove(id); }
    }
    const encoder = new TextEncoder();
    let canceled = false;
    const stream = new ReadableStream({
      start: controller => {
        const send = s => {
          if (canceled) return;
          try { controller.enqueue(encoder.encode(s)); } catch { canceled = true; this.remove(id); }
        };
        send(": connected\n\n");
        const task = (async () => {
          try {
            const answer = await this.wait(id,deadline,()=>send(": ping\n\n"));
            if (canceled) return;
            if (!answer) send("data: "+JSON.stringify({error:{message:"Muse did not answer in time",type:"timeout"}})+"\n\n");
            else for (const chunk of chunks(data,answer,cid,Math.floor(created/1000))) send("data: "+JSON.stringify(chunk)+"\n\n");
            send("data: [DONE]\n\n");
          } catch { if (!canceled) send("data: "+JSON.stringify({error:{message:"Bridge failed",type:"server_error"}})+"\n\ndata: [DONE]\n\n"); }
          finally { this.remove(id); if (!canceled) try { controller.close(); } catch {} }
        })();
        this.ctx.waitUntil(task);
      },
      cancel: () => { canceled = true; this.remove(id); }
    });
    return new Response(stream,{headers:{...CORS,"Content-Type":"text/event-stream; charset=utf-8","X-Accel-Buffering":"no"}});
  }
  remove(id) { this.sql.exec("DELETE FROM jobs WHERE id=?",id); this.waiters.get(id)?.(); }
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
export {normalize,validate,chunks,completion};
