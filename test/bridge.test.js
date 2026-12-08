import test from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import worker,{MuseQueue} from "../src/index.js";

function setup(extra={}) {
  const db = new DatabaseSync(":memory:");
  const sql = {exec(query,...args) {
    const stmt=db.prepare(query);
    const rows=stmt.columns().length?stmt.all(...args):(stmt.run(...args),[]);
    rows.one=()=>{assert.equal(rows.length,1); return rows[0]};
    rows.toArray=()=>rows;
    return rows;
  }};
  const secrets={API_KEY:"client",MUSE_KEY:"worker",...extra};
  const queue=new MuseQueue({storage:{sql,setAlarm:async()=>{}},waitUntil:()=>{}},secrets);
  const env={...secrets,QUEUE:{idFromName:x=>x,get:()=>queue}};
  const call=(path,key,data,signal)=>worker.fetch(new Request("https://test"+path,{
    method:data===undefined?"GET":"POST",headers:{Authorization:"Bearer "+key},signal,
    ...(data===undefined?{}:{body:JSON.stringify(data)})
  }),env);
  const chat=(extra={},signal)=>call("/v1/chat/completions","client",{model:"muse",messages:[{role:"user",content:"Hi"}],...extra},signal);
  const claim=async(limit=1)=>(await (await call("/worker/claim","worker",{limit})).json()).jobs;
  const next=async(limit=1)=>{for(let i=0;i<100;i++){const jobs=await claim(limit); if(jobs.length)return jobs;await new Promise(r=>setTimeout(r,5));}throw Error("no jobs")};
  const complete=(job,answer)=>call("/worker/complete","worker",{id:job.id,token:job.token,answer});
  const admin=async(path,key,data)=>{const res=await call("/admin/api/"+path,key,data); return {status:res.status,body:await res.json()};};
  const count=()=>db.prepare("SELECT COUNT(*) n FROM jobs").get().n;
  return {call,chat,next,claim,complete,db,admin,count};
}
test("auth separation and aliases",async()=>{
  const {call}=setup();
  assert.equal((await call("/v1/models","worker")).status,401);
  assert.equal((await call("/worker/status","client")).status,401);
  assert.deepEqual((await (await call("/v1/models","client")).json()).data.map(x=>x.id),["muse","ms/muse"]);
});
test("normal reply, distinct claims, and wrong token rejection",async()=>{
  const {chat,next,claim,complete}=setup();
  const pending=chat();
  const [job]=await next();
  assert.equal(job.request.messages[0].content,"Hi");
  assert.deepEqual(await claim(),[]);
  assert.equal((await complete({...job,token:"wrong"},{content:"bad"})).status,409);
  assert.equal((await complete(job,{content:"你好"})).status,200);
  const response=await pending;
  assert.equal(response.status,200);
  assert.equal((await response.json()).choices[0].message.content,"你好");
});
test("SSE tool calls and usage; reject unoffered tools",async()=>{
  const {chat,next,complete}=setup();
  const response=await chat({stream:true,stream_options:{include_usage:true},tools:[{type:"function",function:{name:"read"}}],tool_choice:"required"});
  assert.match(response.headers.get("content-type"),/text\/event-stream/);
  const [job]=await next();
  assert.equal((await complete(job,{content:"no"})).status,400);
  assert.equal((await complete(job,{tool_calls:[{function:{name:"write",arguments:{}}}]})).status,400);
  assert.equal((await complete(job,{tool_calls:[{function:{name:"read",arguments:{path:"a"}}}]})).status,200);
  const body=await response.text();
  assert.match(body,/: connected/);
  assert.match(body,/"finish_reason":"tool_calls"/);
  assert.match(body,/"usage":/);
  assert.match(body,/data: \[DONE\]/);
});
test("concurrent requests stay isolated",async()=>{
  const {chat,next,complete}=setup();
  const a=chat({messages:[{role:"user",content:"a"}]});
  const b=chat({messages:[{role:"user",content:"b"}]});
  let jobs=await next(2);
  if(jobs.length===1)jobs.push(...await next(1));
  for(const job of jobs.reverse()) await complete(job,{content:job.request.messages[0].content});
  assert.equal((await (await a).json()).choices[0].message.content,"a");
  assert.equal((await (await b).json()).choices[0].message.content,"b");
});
test("stream unicode and whitespace preserved",async()=>{
  const {chat,next,complete}=setup();
  const res=await chat({stream:true});
  const [job]=await next();
  const content="😀  你好\n".repeat(100);
  await complete(job,{content});
  const lines=(await res.text()).split("\n").filter(l=>l.startsWith("data: {")).map(l=>JSON.parse(l.slice(6)));
  assert.equal(lines.map(l=>l.choices[0]?.delta.content||"").join(""),content);
});
test("queue cap, cancel, and cleanup",async()=>{
  const {chat,db}=setup();
  const streams=await Promise.all(Array.from({length:20},()=>chat({stream:true})));
  assert.equal((await chat()).status,429);
  await Promise.all(streams.map(r=>r.body.cancel()));
  assert.equal(db.prepare("SELECT COUNT(*) n FROM jobs").get().n,0);
});
test("invalid request and oversized request",async()=>{
  const {chat}=setup();
  assert.equal((await chat({model:"gpt"})).status,400);
  assert.equal((await chat({messages:[{role:"user",content:"x".repeat(800000)}]})).status,413);
});
test("timeout returns 504 and SSE timeout error",async()=>{
  const {chat,db}=setup({WAIT_MS:30});
  const res=await chat();
  assert.equal(res.status,504);
  const body=await (await chat({stream:true})).text();
  assert.match(body,/"type":"timeout"/);
  assert.match(body,/data: \[DONE\]/);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM jobs").get().n,0);
});
test("client abort frees a non-stream job before Muse claims it",async()=>{
  const {chat,claim,db}=setup();
  const ac=new AbortController();
  const pending=chat({},ac.signal).catch(()=>null);
  for(let i=0;i<100&&!db.prepare("SELECT COUNT(*) n FROM jobs").get().n;i++) await new Promise(r=>setTimeout(r,5));
  assert.equal(db.prepare("SELECT COUNT(*) n FROM jobs").get().n,1);
  ac.abort();
  await pending;
  assert.equal(db.prepare("SELECT COUNT(*) n FROM jobs").get().n,0);
  assert.deepEqual(await claim(),[]);
});
test("tool_choice none and parallel_tool_calls=false are enforced",async()=>{
  const {chat,next,complete}=setup();
  const tools=[{type:"function",function:{name:"read"}}];
  const call={function:{name:"read",arguments:{path:"a"}}};
  const a=chat({tools,tool_choice:"none"});
  let [job]=await next();
  assert.equal((await complete(job,{tool_calls:[call]})).status,400);
  assert.equal((await complete(job,{content:"ok"})).status,200);
  assert.equal((await (await a).json()).choices[0].finish_reason,"stop");
  const b=chat({tools,parallel_tool_calls:false});
  [job]=await next();
  assert.equal((await complete(job,{tool_calls:[call,{...call,id:"call_2"}]})).status,400);
  assert.equal((await complete(job,{tool_calls:[call]})).status,200);
  assert.equal((await (await b).json()).choices[0].finish_reason,"tool_calls");
});
test("admin page is served with a strict CSP",async()=>{
  const {call}=setup();
  const res=await call("/admin");
  assert.equal(res.status,200);
  assert.match(res.headers.get("content-type"),/text\/html/);
  assert.match(res.headers.get("content-security-policy"),/frame-ancestors 'none'/);
  assert.match(await res.text(),/Muse Bridge 管理/);
});
test("first visit generates ADMIN_KEY once",async()=>{
  const {admin}=setup();
  assert.deepEqual((await admin("setup")).body,{initialized:false,source:"generated"});
  assert.equal((await admin("overview","anything")).status,401);
  const first=await admin("setup",undefined,{});
  assert.equal(first.status,201);
  assert.match(first.body.key,/^mba_[0-9a-f]{64}$/);
  assert.equal((await admin("setup",undefined,{})).status,409);
  assert.equal((await admin("setup")).body.initialized,true);
  assert.equal((await admin("overview",first.body.key)).status,200);
  assert.equal((await admin("overview","client")).status,401);
  assert.equal((await admin("overview","worker")).status,401);
});
test("ADMIN_KEY secret overrides the generated key",async()=>{
  const {admin}=setup({ADMIN_KEY:"admin"});
  assert.equal((await admin("setup")).body.initialized,true);
  assert.equal((await admin("setup",undefined,{})).status,409);
  assert.equal((await admin("overview","admin")).status,200);
  assert.equal((await admin("admin-key/rotate","admin",{})).status,400);
  assert.equal((await setup({ADMIN_KEY:"client"}).admin("overview","client")).status,503);
});
async function adminKey(admin){return (await admin("setup",undefined,{})).body.key;}
test("queue view shows claim state and admin cancel ends the request",async()=>{
  const {chat,next,admin,count}=setup();
  const ak=await adminKey(admin);
  const pending=chat();
  const [job]=await next();
  const view=(await admin("overview",ak)).body;
  assert.equal(view.jobs.length,1);
  assert.equal(view.jobs[0].status,"claimed");
  assert.equal(view.jobs[0].caller,"API_KEY");
  assert.equal(view.jobs[0].preview,"Hi");
  assert.ok(view.jobs[0].deadline>view.now);
  assert.ok(view.last_claim && view.worker_seen);
  assert.equal((await admin("cancel",ak,{id:job.id})).status,200);
  const res=await pending;
  assert.equal(res.status,503);
  assert.match((await res.json()).error.message,/canceled/);
  assert.equal(count(),0);
  assert.equal((await admin("cancel",ak,{id:job.id})).status,404);
  assert.equal((await admin("history",ak)).body.history[0].status,"canceled");
});
test("history and usage are tracked per caller",async()=>{
  const {call,chat,next,complete,admin}=setup();
  const ak=await adminKey(admin);
  const created=await admin("keys",ak,{role:"client",name:"laptop"});
  assert.equal(created.status,201);
  const ck=created.body.key;
  const a=call("/v1/chat/completions",ck,{model:"muse",messages:[{role:"user",content:"from laptop"}]});
  let [job]=await next();
  await complete(job,{content:"hello there"});
  assert.equal((await a).status,200);
  assert.equal((await chat({model:"gpt"})).status,400);
  const history=(await admin("history",ak)).body.history;
  assert.deepEqual(history.map(h=>[h.caller_name,h.status]),[["API_KEY","invalid"],["laptop","ok"]]);
  assert.equal(history[1].preview,"from laptop");
  assert.ok(history[1].completion_tokens>0);
  const filtered=(await admin("history?caller="+created.body.id,ak)).body.history;
  assert.equal(filtered.length,1);
  const usage=(await admin("usage?days=7",ak)).body;
  const by=Object.fromEntries(usage.callers.map(c=>[c.caller_name,c]));
  assert.equal(by.laptop.requests,1); assert.equal(by.laptop.ok,1);
  assert.equal(by.API_KEY.errors,1);
  assert.equal(usage.daily.length,1);
  assert.equal(usage.daily[0].requests,2);
});
test("online key rotation: create, revoke, disable env keys, rotate admin",async()=>{
  const {call,admin}=setup();
  const ak=await adminKey(admin);
  const client=(await admin("keys",ak,{role:"client",name:"new"})).body;
  const worker=(await admin("keys",ak,{role:"worker",name:"muse-2"})).body;
  assert.equal((await call("/v1/models",client.key)).status,200);
  assert.equal((await call("/worker/status",worker.key)).status,200);
  assert.equal((await call("/worker/status",client.key)).status,401);
  assert.equal((await call("/v1/models",worker.key)).status,401);
  // retire the env API_KEY, then bring it back
  assert.equal((await admin("keys/update",ak,{id:"env:client",revoked:true})).status,200);
  assert.equal((await call("/v1/models","client")).status,401);
  assert.equal((await admin("keys/update",ak,{id:"env:client",revoked:false})).status,200);
  assert.equal((await call("/v1/models","client")).status,200);
  // admin-created keys are revoked for good
  assert.equal((await admin("keys/update",ak,{id:client.id,revoked:true})).status,200);
  assert.equal((await call("/v1/models",client.key)).status,401);
  assert.equal((await admin("keys/update",ak,{id:client.id,revoked:false})).status,400);
  const keys=(await admin("keys",ak)).body;
  assert.equal(keys.admin_key_source,"generated");
  assert.ok(keys.keys.every(k=>k.role!=="admin"));
  assert.ok(keys.keys.find(k=>k.id==="env:client").last_used);
  assert.ok(!JSON.stringify(keys).includes(worker.key));
  // admin key rotation
  const rotated=(await admin("admin-key/rotate",ak,{})).body.key;
  assert.equal((await admin("overview",ak)).status,401);
  assert.equal((await admin("overview",rotated)).status,200);
  assert.equal((await admin("keys/update",rotated,{id:keys.keys.find(k=>k.role==="admin")?.id??"x",revoked:true})).status,404);
});
test("ADMIN_PREVIEW=false keeps message text out of the panel",async()=>{
  const {chat,next,complete,admin}=setup({ADMIN_PREVIEW:"false"});
  const ak=await adminKey(admin);
  const pending=chat();
  const [job]=await next();
  assert.equal((await admin("overview",ak)).body.jobs[0].preview,null);
  await complete(job,{content:"x"});
  await pending;
  assert.equal((await admin("history",ak)).body.history[0].preview,null);
});
test("works without any secrets: set up in /admin, then create keys",async()=>{
  const {call,admin,next,complete}=setup({API_KEY:undefined,MUSE_KEY:undefined});
  const health=await (await call("/health")).json();
  assert.equal(health.ok,true);
  const models=await call("/v1/models","anything");
  assert.equal(models.status,503);
  assert.match((await models.json()).error.message,/create one at \/admin/);
  assert.equal((await call("/worker/status","anything")).status,503);
  const ak=await adminKey(admin);
  let view=(await admin("overview",ak)).body;
  assert.deepEqual(view.ready,{client:false,worker:false});
  const keys=(await admin("keys",ak)).body;
  assert.deepEqual(keys.keys,[]);
  assert.equal((await admin("keys/update",ak,{id:"env:client",revoked:true})).status,404);
  const ck=(await admin("keys",ak,{role:"client",name:"app"})).body.key;
  const wk=(await admin("keys",ak,{role:"worker",name:"muse"})).body.key;
  assert.deepEqual((await admin("overview",ak)).body.ready,{client:true,worker:true});
  assert.equal((await call("/v1/models","wrong")).status,401);
  const pending=call("/v1/chat/completions",ck,{model:"muse",messages:[{role:"user",content:"Hi"}]});
  let job;
  for(let i=0;i<100&&!job;i++){[job]=(await (await call("/worker/claim",wk,{limit:1})).json()).jobs; if(!job) await new Promise(r=>setTimeout(r,5));}
  assert.equal((await call("/worker/complete",wk,{id:job.id,token:job.token,answer:{content:"ok"}})).status,200);
  assert.equal((await pending).status,200);
});
test("secrets that are set must differ",async()=>{
  assert.equal((await setup({MUSE_KEY:"client"}).call("/v1/models","client")).status,503);
  assert.equal((await setup({API_KEY:undefined,MUSE_KEY:"same",ADMIN_KEY:"same"}).call("/admin/api/setup")).status,503);
});
test("generated keys: sk- for clients by default, prefixed on request",async()=>{
  const {call,admin}=setup();
  const ak=await adminKey(admin);
  const make=async body=>(await admin("keys",ak,body));
  const sk=(await make({role:"client",name:"a"})).body.key;
  assert.match(sk,/^sk-[0-9A-Za-z]{48}$/);
  assert.equal((await call("/v1/models",sk)).status,200);
  assert.match((await make({role:"client",name:"b",format:"prefixed"})).body.key,/^mbc_[0-9a-f]{64}$/);
  assert.match((await make({role:"worker",name:"c"})).body.key,/^mbw_[0-9a-f]{64}$/);
  const wsk=(await make({role:"worker",name:"d",format:"sk"})).body.key;
  assert.match(wsk,/^sk-/);
  assert.equal((await call("/worker/status",wsk)).status,200);
  assert.equal((await call("/v1/models",wsk)).status,401);
  assert.equal((await make({role:"client",name:"e",format:"bad"})).status,400);
});
test("admin page embeds the Muse prompt and file checksums, kept in sync",async()=>{
  const {readFile}=await import("node:fs/promises");
  const {render}=await import("../scripts/sync-muse.mjs");
  const current=await readFile(new URL("../src/muse-prompt.js",import.meta.url),"utf8");
  assert.equal(current.replace(/\r\n/g,"\n"),await render(),"src/muse-prompt.js is stale: run npm run sync-muse");
  const {MUSE_FILE_SHA256}=await import("../src/muse-prompt.js");
  const html=await (await setup().call("/admin")).text();
  assert.match(html,/claim --limit 8/);
  assert.ok(!/<!--(MUSE|SHA)_/.test(html),"all placeholders replaced");
  assert.ok(html.includes('\\&quot;key\\&quot;'),"prompt is HTML-escaped");
  assert.ok(html.includes("raw.githubusercontent.com/zhugeyufeng/muse-bridge-cfworkers/main/muse/"));
  for (const digest of Object.values(MUSE_FILE_SHA256)) assert.ok(html.includes(digest));
});
