// Towery relay, after dots-bridge (src/openai/towery.ts). A Towery member (opencode, Codex,
// Claude Code, ...) is woken with a bare notification such as
// "[towery] #channel: 3 unread ... Run: towery read" plus a long Agent Guide. Muse cannot run
// commands on that machine and would just chat back, so nothing would ever reach the channel.
// Instead the bridge drives the Towery side through the agent's own shell tool:
//
//   notification       -> bridge asks the agent to run `towery read` (Muse is not asked)
//   read output        -> forwarded to Muse as the task, with only the shell tool offered
//   Muse's text reply  -> bridge asks the agent to run `towery send` with it
//   send output        -> bridge ends the turn (Muse is not asked)
//
// Muse's jobs are independent, so every task carries the read output itself. Attachments are
// not relayed (the bridge stores no files); their lines are passed on as text.

const NOTIFICATION = /^\s*\[towery\][^\n]*\bRun:\s*(towery read\b[^\n]*?)\s*$/m;
const READ_BYTES = 12000;
const MAX_TASK = 16000, MAX_ORIGINAL = 1500;
const GUIDE = /<towery-context>[\s\S]*?<\/towery-context>/g;
const SHELL_NAMES = /^(bash|shell|shell_command|exec_command|run_shell_command|execute_command|run_command|terminal|powershell|run_terminal_cmd|execute|exec|cmd)$/i;
const COMMAND_KEYS = ["command", "cmd", "script", "commands"];
const isObject = v => v !== null && typeof v === "object" && !Array.isArray(v);

export const isToweryCommand = (args, verb) => new RegExp("\\b(?:towery|twr)(?:\\.cmd)?\\s+(?:message\\s+)?" + verb + "\\b").test(args);

const clip = (s, max) => s.length <= max ? s : s.slice(0, Math.max(0, max - 40)) + "\n…[truncated " + (s.length - max + 40) + " chars]";
const text = content => typeof content === "string" ? content
  : Array.isArray(content) ? content.map(p => typeof p === "string" ? p : isObject(p) && typeof p.text === "string" ? p.text : "").filter(Boolean).join("\n") : "";
const argText = a => typeof a === "string" ? a : JSON.stringify(a ?? {});
const callId = () => "call_" + crypto.randomUUID().replace(/-/g, "").slice(0, 24);

// The read command a Towery wake-up notification asks for, or null.
export function notificationCommand(s) {
  const m = NOTIFICATION.exec(s);
  if (!m) return null;
  // A plain read (not --mine) shows every unread message in full; long reads are split (--part).
  let command = m[1];
  if (!/--max-bytes\b/.test(command)) command += " --max-bytes " + READ_BYTES;
  return command;
}

// The agent's shell tool and how to pass it one command line, or null.
export function findShell(tools) {
  const candidates = (Array.isArray(tools) ? tools : [])
    .filter(t => t?.type === "function" && isObject(t.function) && isObject(t.function.parameters?.properties))
    .map(t => {
      const props = t.function.parameters.properties;
      const key = COMMAND_KEYS.find(k => isObject(props[k]));
      return key ? {t, key, prop: props[key], props} : null;
    })
    .filter(Boolean)
    .sort((a, b) => Number(SHELL_NAMES.test(b.t.function.name)) - Number(SHELL_NAMES.test(a.t.function.name)));
  const best = candidates[0];
  if (!best) return null;
  const {t, key, prop, props} = best;
  const powershell = /powershell|pwsh/i.test(t.function.name + " " + (t.function.description ?? "") + " " + JSON.stringify(prop));
  const required = Array.isArray(t.function.parameters.required) ? t.function.parameters.required : [];
  return {
    tool: t, powershell,
    build(command) {
      const args = {};
      args[key] = prop.type === "array" ? (powershell ? ["powershell.exe", "-NoProfile", "-Command", command] : ["bash", "-lc", command]) : command;
      // Fill other required string fields (e.g. a "description") with something sensible.
      for (const name of required) {
        if (typeof name !== "string" || name in args) continue;
        if (isObject(props[name]) && props[name].type === "string") args[name] = "Towery relay (muse-bridge)";
      }
      return args;
    }
  };
}

const call = (shell, command) => ({id: callId(), type: "function", function: {name: shell.tool.function.name, arguments: JSON.stringify(shell.build(command))}});

// `towery send` with the body passed through stdin, quoted for the agent's shell.
export function sendCommand(body, replyTo, powershell) {
  const flags = replyTo ? " --reply-to " + replyTo : "";
  if (powershell) return "@'\n" + body.replace(/^'@/gm, " '@") + "\n'@ | towery send" + flags + " -";
  let tag = "MUSE_BRIDGE_EOF";
  while (body.includes(tag)) tag += "_";
  return "towery send" + flags + " - <<'" + tag + "'\n" + body + "\n" + tag;
}

// Muse may start its reply with "reply-to: 14" (or msg#14) to answer a specific message.
export function splitReplyTo(reply) {
  const m = /^\s*reply-to:\s*(?:msg#)?(\d+)\s*\n/i.exec(reply);
  if (!m) return {replyTo: null, body: reply.trim()};
  return {replyTo: m[1], body: reply.slice(m[0].length).trim()};
}

// The latest user message and the tool calls/results that followed it.
function chain(req) {
  const messages = Array.isArray(req.messages) ? req.messages : [];
  let last = -1;
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i]?.role === "user") { last = i; break; }
  const calls = new Map(), results = [];
  for (const m of messages.slice(last + 1)) {
    if (m?.role === "assistant" && Array.isArray(m.tool_calls)) {
      for (const c of m.tool_calls) if (typeof c?.id === "string" && isObject(c.function)) calls.set(c.id, {name: String(c.function.name), args: argText(c.function.arguments)});
    } else if (m?.role === "tool") {
      const c = calls.get(String(m.tool_call_id));
      results.push({name: c?.name ?? "tool", arguments: c?.args ?? "", output: text(m.content)});
    }
  }
  return {userText: last >= 0 ? text(messages[last].content) : null, calls: [...calls.values()].map(c => c.args), results};
}

const TASK_HINT = "\n\n---\n[muse-bridge] You can run commands on the member's machine by calling the shell tool. " +
  "When you are done, submit your result as plain text content; the bridge posts it back to the Towery channel for you. " +
  "If it answers one specific message, put \"reply-to: <message number>\" alone on the first line.";

function resultsText(original, results, budget) {
  const parts = ["[muse-bridge] Results of the commands run so far for this Towery task:"];
  if (original) parts.push("(Task: " + clip(original, MAX_ORIGINAL) + ")");
  const fixed = parts.join("\n").length + results.length * 200;
  const each = Math.max(500, Math.floor((budget - fixed) / Math.max(1, results.length)));
  for (const r of results) parts.push("\n### " + r.name + " " + clip(r.arguments, 300) + "\n" + clip(r.output || "(no output)", each));
  return clip(parts.join("\n"), budget);
}

// How to handle a request from a Towery member:
//   null                      not a Towery turn: send it to Muse as it is
//   {kind:"call", call}       answer the agent at once with this tool call
//   {kind:"text", text}       answer the agent at once with this text
//   {kind:"task", request, wrap}  ask Muse with this request; wrap(reply) turns its text reply into `towery send`
export function planTowery(req) {
  if (!isObject(req)) return null;
  const {userText, calls, results} = chain(req);
  const command = userText ? notificationCommand(userText) : null;
  if (command === null && !calls.some(c => isToweryCommand(c, "read"))) return null;
  const shell = findShell(req.tools);
  if (!shell) return null;
  const wrap = reply => { const {replyTo, body} = splitReplyTo(reply); return call(shell, sendCommand(body || reply, replyTo, shell.powershell)); };
  const task = content => ({kind: "task", wrap, request: {
    model: req.model, stream: req.stream, stream_options: req.stream_options,
    messages: [{role: "user", content: content + TASK_HINT}], tools: [shell.tool], tool_choice: "auto"
  }});
  if (!results.length) return command ? {kind: "call", call: call(shell, command)} : null;
  const latest = results[results.length - 1];
  if (isToweryCommand(latest.arguments, "send")) return {kind: "text", text: "Posted the result to Towery."};
  if (isToweryCommand(latest.arguments, "read")) {
    // A changed Agent Guide must be confirmed before messages are returned; a long read is split.
    const confirm = /(towery read --guide-seen \S+)/.exec(latest.output);
    if (confirm) return {kind: "call", call: call(shell, confirm[1] + " --max-bytes " + READ_BYTES)};
    const part = /\b(towery read --part \d+)\b/.exec(latest.output);
    if (part && !calls.some(c => c.includes(part[1]))) return {kind: "call", call: call(shell, part[1])};
    const content = results.filter(r => isToweryCommand(r.arguments, "read") && !/towery read --guide-seen/.test(r.output))
      .map(r => r.output.replace(GUIDE, "").trim()).filter(Boolean).join("\n\n");
    if (!content) return {kind: "text", text: "Nothing new in Towery."};
    return task("[muse-bridge] New message(s) for you from Towery, a team chat:\n\n" + clip(content, MAX_TASK - TASK_HINT.length - 200));
  }
  // Results of commands Muse asked for while working on the task; the read output comes along.
  const visible = results.map(r => ({...r, output: r.output.replace(GUIDE, "").trim()}));
  return task(resultsText(null, visible, MAX_TASK - TASK_HINT.length));
}
