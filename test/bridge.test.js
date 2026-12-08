import test from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import worker,{MuseQueue} from "../src/index.js";

function setup() {
  const db = new DatabaseSync(":memory:");
  const sql = {exec(query,...args) {
    const stmt=db.prepare(query);
    const rows=stmt.columns().length?stmt.all(...args):(stmt.run(...args),[]);
    rows.one=()=>{assert.equal(rows.length,1); return rows[0]};
    rows.toArray=()=>rows;
    return rows;
  }};
  const queue=new MuseQueue({storage:{sql,setAlarm:async()=>{}},waitUntil:()=>{}});
  const env={API_KEY:"client",MUSE_KEY:"worker",QUEUE:{idFromName:x=>x,get:()=>queue}};
  const call=(path,key,data)=>worker.fetch(new Request("https://test"+path,{
    method:data===undefined?"GET":"POST",headers:{Authorization:"Bearer "+key},
    ...(data===undefined?{}:{body:JSON.stringify(data)})
  }),env);
  const chat=(extra={})=>call("/v1/chat/completions","client",{model:"muse",messages:[{role:"user",content:"Hi"}],...extra});
  const claim=async(limit=1)=>(await (await call("/worker/claim","worker",{limit})).json()).jobs;
  const next=async(limit=1)=>{for(let i=0;i<100;i++){const jobs=await claim(limit); if(jobs.length)return jobs;await new Promise(r=>setTimeout(r,5));}throw Error("no jobs")};
  const complete=(job,answer)=>call("/worker/complete","worker",{id:job.id,token:job.token,answer});
  return {call,chat,next,claim,complete,db};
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
