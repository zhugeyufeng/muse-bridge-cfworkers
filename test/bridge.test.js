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
  // Muse's side goes through the MCP connector.
  const tool=async(name,args={},key="worker")=>{
    const res=await call("/mcp",key,{jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args}});
    return res.ok?(await res.json()).result:{status:res.status};
  };
  const claim=async(limit=1,key="worker")=>(await tool("wait_for_requests",{limit,wait_seconds:0},key)).structuredContent.jobs;
  const next=async(limit=1)=>{for(let i=0;i<100;i++){const jobs=await claim(limit); if(jobs.length)return jobs;await new Promise(r=>setTimeout(r,5));}throw Error("no jobs")};
  // submit_answer reported as an HTTP-like status: 200 ok, 400 fixable answer, 409 expired/invalid claim
  const complete=async(job,answer,key="worker")=>{
    const out=await tool("submit_answer",{id:job.id,token:job.token,...answer},key);
    return {status:!out.isError?200:out.structuredContent.retry?400:409};
  };
  call.env=env;
  const admin=async(path,key,data)=>{const res=await call("/admin/api/"+path,key,data); return {status:res.status,body:await res.json()};};
  const count=()=>db.prepare("SELECT COUNT(*) n FROM jobs").get().n;
  return {call,chat,next,claim,complete,tool,db,admin,count};
}
test("auth separation and aliases",async()=>{
  const {call}=setup();
  assert.equal((await call("/v1/models","worker")).status,401);
  assert.equal((await call("/mcp","client",{jsonrpc:"2.0",id:1,method:"ping"})).status,401);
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
  assert.ok(!/^:/m.test(body),"no SSE comment lines");
  assert.match(body,/"delta":{"role":"assistant","content":""}/);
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
  assert.deepEqual(history.map(h=>h.answer),[null,"hello there"]);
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
  assert.equal((await call("/mcp",worker.key,{jsonrpc:"2.0",id:1,method:"ping"})).status,200);
  assert.equal((await call("/mcp",client.key,{jsonrpc:"2.0",id:1,method:"ping"})).status,401);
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
  assert.equal((await admin("history",ak)).body.history[0].answer,null);
});
test("works without any secrets: set up in /admin, then create keys",async()=>{
  const {call,admin,claim,complete}=setup({API_KEY:undefined,MUSE_KEY:undefined});
  const health=await (await call("/health")).json();
  assert.equal(health.ok,true);
  const models=await call("/v1/models","anything");
  assert.equal(models.status,503);
  assert.match((await models.json()).error.message,/create one at \/admin/);
  assert.equal((await call("/mcp","anything",{jsonrpc:"2.0",id:1,method:"ping"})).status,503);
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
  for(let i=0;i<100&&!job;i++){[job]=await claim(1,wk); if(!job) await new Promise(r=>setTimeout(r,5));}
  assert.equal((await complete(job,{content:"ok"},wk)).status,200);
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
  assert.equal((await call("/mcp",wsk,{jsonrpc:"2.0",id:1,method:"ping"})).status,200);
  assert.equal((await call("/v1/models",wsk)).status,401);
  assert.equal((await make({role:"client",name:"e",format:"bad"})).status,400);
});
test("admin page shows the connector setup with no Python path",async()=>{
  const html=await (await setup().call("/admin")).text();
  assert.match(html,/用连接器接入 Muse/);
  assert.match(html,/wait_for_requests/);
  assert.ok(!/python|bridge\.py|prompt\.txt/i.test(html));
});
test("MCP connector: auth, initialize, tools/list",async()=>{
  const {call}=setup();
  const rpc=(key,msg)=>worker.fetch(new Request("https://test/mcp",{method:"POST",headers:{...(key?{Authorization:"Bearer "+key}:{}),"Content-Type":"application/json",Accept:"application/json, text/event-stream"},body:typeof msg==="string"?msg:JSON.stringify(msg)}),call.env);
  const none=await rpc(null,{jsonrpc:"2.0",id:1,method:"initialize",params:{}});
  assert.equal(none.status,401);
  assert.match(none.headers.get("www-authenticate"),/^Bearer/);
  assert.equal((await rpc("client",{jsonrpc:"2.0",id:1,method:"tools/list"})).status,401);
  const init=await (await rpc("worker",{jsonrpc:"2.0",id:1,method:"initialize",params:{protocolVersion:"2025-06-18",capabilities:{},clientInfo:{name:"t",version:"1"}}})).json();
  assert.equal(init.result.protocolVersion,"2025-06-18");
  assert.equal(init.result.serverInfo.name,"muse-bridge");
  assert.match(init.result.instructions,/wait_for_requests/);
  assert.equal((await rpc("worker",{jsonrpc:"2.0",method:"notifications/initialized"})).status,202);
  const list=await (await rpc("worker",{jsonrpc:"2.0",id:2,method:"tools/list"})).json();
  assert.deepEqual(list.result.tools.map(t=>t.name),["wait_for_requests","submit_answer","bridge_status"]);
  assert.equal((await (await rpc("worker",{jsonrpc:"2.0",id:3,method:"nope"})).json()).error.code,-32601);
  assert.equal((await (await rpc("worker","{bad json")).json()).error.code,-32700);
  assert.equal((await (await rpc("worker",{jsonrpc:"2.0",id:4,method:"tools/call",params:{name:"x"}})).json()).error.code,-32602);
});
test("MCP connector: Muse serves a request with wait_for_requests and submit_answer",async()=>{
  const {call,chat,admin}=setup();
  const tool=async(name,args={})=>(await (await worker.fetch(new Request("https://test/mcp",{method:"POST",headers:{Authorization:"Bearer worker","Content-Type":"application/json"},
    body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args}})}),call.env)).json()).result;
  assert.equal((await tool("bridge_status")).structuredContent.pending,0);
  // long poll: the wait starts before the request exists and returns as soon as it arrives
  const started=Date.now();
  const waiting=tool("wait_for_requests",{wait_seconds:5});
  await new Promise(r=>setTimeout(r,50));
  const pending=chat({tools:[{type:"function",function:{name:"read"}}]});
  const {jobs}=(await waiting).structuredContent;
  assert.ok(Date.now()-started<2000);
  assert.equal(jobs.length,1);
  assert.equal(jobs[0].request.messages[0].content,"Hi");
  assert.ok(jobs[0].seconds_left>200);
  const bad=await tool("submit_answer",{id:jobs[0].id,token:jobs[0].token,tool_calls:[{function:{name:"write",arguments:{}}}]});
  assert.equal(bad.isError,true);
  assert.equal(bad.structuredContent.retry,true);
  assert.equal((await tool("submit_answer",{id:jobs[0].id,token:"wrong",content:"x"})).structuredContent.retry,false);
  assert.equal((await tool("submit_answer",{id:jobs[0].id,token:jobs[0].token,content:"来自连接器"})).isError,false);
  assert.equal((await (await pending).json()).choices[0].message.content,"来自连接器");
  assert.deepEqual((await tool("wait_for_requests",{wait_seconds:0})).structuredContent.jobs,[]);
  const ak=await adminKey(admin);
  assert.ok((await admin("overview",ak)).body.worker_seen);
});
test("streamed replies always report usage",async()=>{
  const {chat,next,complete}=setup();
  const parse=async res=>(await res.text()).split("\n").filter(l=>l.startsWith("data: {")).map(l=>JSON.parse(l.slice(6)));
  // no stream_options: usage rides on the finish chunk
  let res=chat({stream:true}); let [job]=await next();
  await complete(job,{content:"hello world, this is muse"});
  let chunks=await parse(await res);
  const last=chunks.at(-1);
  assert.equal(last.choices[0].finish_reason,"stop");
  assert.ok(last.usage.completion_tokens>0);
  assert.equal(last.usage.total_tokens,last.usage.prompt_tokens+last.usage.completion_tokens);
  assert.equal(chunks.filter(c=>c.usage).length,1);
  // include_usage: OpenAI layout, finish chunk without usage then a usage-only chunk
  res=chat({stream:true,stream_options:{include_usage:true}}); [job]=await next();
  await complete(job,{content:"hi"});
  chunks=await parse(await res);
  assert.equal(chunks.at(-2).choices[0].finish_reason,"stop");
  assert.equal(chunks.at(-2).usage,undefined);
  assert.deepEqual(chunks.at(-1).choices,[]);
  assert.ok(chunks.at(-1).usage.completion_tokens>0);
});
test("history shows whether Muse claimed, was rejected, or answered too late",async()=>{
  const {chat,tool,admin}=setup({WAIT_MS:200});
  const ak=await adminKey(admin);
  const history=async()=>(await admin("history",ak)).body.history;
  // tool results always tell the model the reply must go through submit_answer
  const list=await (await (await worker.fetch(new Request("https://test/mcp",{method:"POST",headers:{Authorization:"Bearer worker"},body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/list"})}),setup().call.env)).json());
  assert.match(list.result.tools[0].description,/only receives what you pass to submit_answer/);
  // 1) claimed, one rejected answer, then delivered
  let pending=chat({tools:[{type:"function",function:{name:"read"}}]});
  await new Promise(r=>setTimeout(r,10));
  let res=(await tool("wait_for_requests",{wait_seconds:1})).structuredContent;
  assert.match(res.next_step,/submit_answer/);
  let [job]=res.jobs;
  await tool("submit_answer",{id:job.id,token:job.token,tool_calls:[{function:{name:"write",arguments:{}}}]});
  await tool("submit_answer",{id:job.id,token:job.token,content:"ok"});
  await pending;
  let [h]=await history();
  assert.equal(h.status,"ok"); assert.ok(h.claimed_at>=h.created); assert.equal(h.rejected,1); assert.match(h.last_error,/tool not allowed/);
  // 2) never claimed: times out with claimed_at empty
  await chat();
  [h]=await history();
  assert.equal(h.status,"timeout"); assert.equal(h.claimed_at,null);
  // 3) claimed, but the answer arrives after the caller timed out
  pending=chat();
  await new Promise(r=>setTimeout(r,10));
  [job]=(await tool("wait_for_requests",{wait_seconds:1})).structuredContent.jobs;
  await pending;
  const late=await tool("submit_answer",{id:job.id,token:job.token,content:"too late"});
  assert.equal(late.isError,true); assert.match(late.structuredContent.error,/timed out or disconnected/);
  [h]=await history();
  assert.equal(h.status,"timeout"); assert.ok(h.claimed_at); assert.ok(h.late_answer>=h.finished);
});
test("admin can change how long requests wait for Muse",async()=>{
  const {chat,next,admin}=setup({WAIT_MS:undefined});
  const ak=await adminKey(admin);
  assert.equal((await admin("overview",ak)).body.wait_ms,600000);
  assert.equal((await admin("settings",ak,{wait_seconds:30})).status,400);
  assert.equal((await admin("settings",ak,{wait_seconds:4000})).status,400);
  assert.equal((await admin("settings",ak,{wait_seconds:900})).body.wait_ms,900000);
  const pending=chat({stream:true});
  const [job]=await next();
  const created=(await admin("overview",ak)).body.jobs[0];
  assert.equal(created.deadline-created.created,900000);
  assert.ok(job.seconds_left>=895);
  (await pending).body.cancel();
});
test("streamed thinking progress is off by default and can be turned on in the panel",async()=>{
  const {chat,next,complete,admin}=setup();
  const ak=await adminKey(admin);
  const parse=async res=>(await res.text()).split("\n").filter(l=>l.startsWith("data: {")).map(l=>JSON.parse(l.slice(6)));
  assert.equal((await admin("overview",ak)).body.stream_progress,false);
  let res=chat({stream:true}); let [job]=await next();
  await complete(job,{content:"answer"});
  let chunks=await parse(await res);
  assert.equal(chunks.filter(c=>c.choices[0]?.delta.reasoning_content).length,0);
  assert.equal(chunks.map(c=>c.choices[0]?.delta.content||"").join(""),"answer");
  assert.equal((await admin("settings",ak,{stream_progress:"no"})).status,400);
  assert.equal((await admin("settings",ak,{stream_progress:true})).body.stream_progress,true);
  res=chat({stream:true}); [job]=await next();
  await new Promise(r=>setTimeout(r,10));
  await complete(job,{content:"answer"});
  chunks=await parse(await res);
  const thinking=chunks.map(c=>c.choices[0]?.delta.reasoning_content).filter(Boolean);
  assert.match(thinking[0],/已加入队列/);
  assert.ok(thinking.some(t=>/已领取/.test(t)));
  assert.match(thinking.at(-1),/已回答/);
  assert.equal(chunks.map(c=>c.choices[0]?.delta.content||"").join(""),"answer");
  assert.equal((await admin("overview",ak)).body.stream_progress,true);
});
test("admin page and MCP report the same version as package.json, with a GitHub link",async()=>{
  const {VERSION,REPO_URL}=await import("../src/version.js");
  const {readFileSync}=await import("node:fs");
  assert.equal(JSON.parse(readFileSync(new URL("../package.json",import.meta.url))).version,VERSION);
  const {call}=setup();
  const html=await (await call("/admin")).text();
  assert.ok(html.includes(">"+VERSION+" · GitHub<"));
  assert.ok(html.includes('href="'+REPO_URL+'"'));
  assert.ok(!html.includes("__VERSION__")&&!html.includes("__REPO_URL__"));
  const {MCP_SERVER}=await import("../src/mcp.js");
  assert.equal(MCP_SERVER.version,VERSION);
});
test("Towery members: the bridge runs towery read/send and Muse only gets the task",async()=>{
  const {chat,next,complete,admin,count}=setup();
  const ak=await adminKey(admin);
  const bash={type:"function",function:{name:"bash",description:"Run a shell command",
    parameters:{type:"object",properties:{command:{type:"string"},description:{type:"string"}},required:["command","description"]}}};
  const read={type:"function",function:{name:"read",parameters:{type:"object",properties:{path:{type:"string"}}}}};
  const notice="[towery] #总裁办: 3 unread (latest msg#737 from kenge, you were mentioned). Run: towery read";
  const base=[{role:"system",content:"agent prompt <towery-context>guide</towery-context>"},{role:"user",content:notice}];
  const args=r=>JSON.parse(r.choices[0].message.tool_calls[0].function.arguments);
  // 1. the notification: the bridge asks the agent to read, Muse is not asked
  let r=await (await chat({tools:[bash,read],messages:base})).json();
  assert.equal(count(),0);
  assert.equal(r.choices[0].finish_reason,"tool_calls");
  assert.deepEqual(args(r),{command:"towery read --max-bytes 12000",description:"Towery relay (muse-bridge)"});
  // streamed, the same step comes as tool-call chunks
  const sse=await (await chat({stream:true,tools:[bash,read],messages:base})).text();
  assert.match(sse,/"tool_calls"/); assert.match(sse,/towery read --max-bytes 12000/); assert.match(sse,/data: \[DONE\]/);
  // 2. the read output: Muse gets the messages as its task, with only the shell tool
  const readCall={role:"assistant",content:null,tool_calls:[{id:"c1",type:"function",function:{name:"bash",arguments:JSON.stringify({command:"towery read --max-bytes 12000"})}}]};
  const withRead=[...base,readCall,{role:"tool",tool_call_id:"c1",content:"msg#737 kenge: 帮我总结一下今天的进展"}];
  const pending=chat({tools:[bash,read],messages:withRead});
  const [job]=await next();
  assert.equal(job.request.messages.length,1);
  assert.match(job.request.messages[0].content,/msg#737 kenge: 帮我总结一下今天的进展/);
  assert.doesNotMatch(job.request.messages[0].content,/towery-context|agent prompt/);
  assert.deepEqual(job.request.tools.map(t=>t.function.name),["bash"]);
  // Muse answers in text; the agent is asked to post it with towery send
  assert.equal((await complete(job,{content:"reply-to: 737\n今天完成了接入。"})).status,200);
  r=await (await pending).json();
  assert.equal(args(r).command,"towery send --reply-to 737 - <<'MUSE_BRIDGE_EOF'\n今天完成了接入。\nMUSE_BRIDGE_EOF");
  // 3. the send output: the bridge ends the turn
  const sendCall={role:"assistant",content:null,tool_calls:[{id:"c2",type:"function",function:{name:"bash",arguments:JSON.stringify(args(r))}}]};
  r=await (await chat({tools:[bash,read],messages:[...withRead,sendCall,{role:"tool",tool_call_id:"c2",content:"sent msg#738"}]})).json();
  assert.equal(r.choices[0].message.content,"Posted the result to Towery.");
  assert.equal(count(),0);
  const statuses=(await admin("history",ak)).body.history.map(h=>h.status);
  assert.deepEqual(statuses,["relay","ok","relay","relay"]);
  // a normal request with a shell tool is not touched
  const plain=chat({tools:[bash]});
  const [j2]=await next();
  assert.equal(j2.request.messages[0].content,"Hi");
  await complete(j2,{content:"hello"});
  assert.equal((await (await plain).json()).choices[0].message.content,"hello");
});
