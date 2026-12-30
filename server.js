#!/usr/bin/env node
// Agent Console: a phone PWA for the agent chats in Neovim (CodeCompanion) and for tmux.
// Listens on 127.0.0.1 only; `tailscale serve` puts it on the tailnet with HTTPS. Never expose it
// with `tailscale funnel` or a public host: the terminal is a shell on this machine.
import http from "node:http";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { hash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import pty from "node-pty";
import * as webpush from "web-push";
import { encode, decodeMultiStream } from "@msgpack/msgpack";
import { allowed, peerUid, trusted, AGENT_NAME, SESSION_ID } from "./guard.js";
import { alertsFor } from "./alerts.js";
import { cliTitle } from "./titles.js";
import { KINDS, psTable, paneClis, outsideClis, matchSessions } from "./clis.js";
import { POPUP, ANSWER } from "./popup.js";
import * as SESSIONS from "./sessions.js";

const PORT = Number(process.env.PORT) || 7681;
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const RUNTIME = process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid()}`;
const STATE = path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local/state"), "agent-console");
const run = promisify(execFile);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- Neovim: each instance listens on $XDG_RUNTIME_DIR/nvim.<pid>.0 (msgpack-rpc) ----

function nvimLua(pid, code, args = []) {
  // a stuck Neovim runs what it was sent once it wakes: not after the phone was told it failed (then you'd send it twice)
  const inTime = `do local s, us = vim.uv.gettimeofday() if s * 1000 + us / 1000 > ${Date.now() + 3000} then error("too late") end end `;
  return new Promise((resolve, reject) => {
    const sock = net.connect(path.join(RUNTIME, `nvim.${pid}.0`));
    const timer = setTimeout(() => (sock.destroy(), reject(new Error("Neovim did not answer"))), 3000);
    const done = (fn, v) => (clearTimeout(timer), sock.destroy(), fn(v));
    // no socket, or one nobody listens on: that Neovim has quit
    sock.on("error", (e) => done(reject, ["ENOENT", "ECONNREFUSED"].includes(e.code) ? new Error("Neovim closed") : e));
    sock.on("connect", async () => {
      sock.write(encode([0, 1, "nvim_exec_lua", [inTime + code, args]]));
      try {
        for await (const msg of decodeMultiStream(sock)) {
          if (msg[0] !== 1 || msg[1] !== 1) continue; // only our response
          return msg[2] ? done(reject, new Error(String(msg[2][1] ?? msg[2]))) : done(resolve, msg[3]);
        }
        done(reject, new Error("Neovim closed")); // it quit before answering
      } catch (e) {
        done(reject, e);
      }
    });
  });
}

// Shared by the snippets below: the open chat for a buffer, and whether it is mid-turn.
const FIND = `
local function find(bufnr)
  if not package.loaded["codecompanion"] then return nil end
  for _, e in ipairs(require("codecompanion.interactions.chat").buf_get_chat()) do
    if e.chat.bufnr == bufnr then return e.chat end
  end
end
local function working(c) return (c.current_request or c._turn_in_progress or c.tool_orchestrator) and true or false end
-- an approval waits for you, also after the turn: a background subagent goes on and asks then
local function asking(c) return c.acp_permissions and c.acp_permissions.active or false end
`;

// Never require() CodeCompanion here: in a Neovim that hasn't loaded it, that would load it.
const LIST = `${FIND}${POPUP}
local out = {}
if package.loaded["codecompanion"] then
  for _, e in ipairs(require("codecompanion.interactions.chat").buf_get_chat()) do
    local c = e.chat
    local conn = c.acp_connection
    -- empty: nothing to lose, the phone deletes it without asking. Nothing sent or loaded, as
    -- codecompanion-agents.nvim's is_used() tells, no session still loading, no unsent text
    local sent = vim.iter(c.messages or {}):any(function(m) return m.role == "user" and m.content ~= "" end)
    local input = c.ui.input
    local typed = input and vim.api.nvim_buf_is_loaded(input.bufnr) and input:get_prompt() ~= ""
    -- a restored chat's draft goes into its prompt only once its history is drawn; codecompanion-agents.nvim holds it until then
    local restored = c._loaded or c._drawing or (c._loading and c._restore_entry) or {}
    table.insert(out, {
      bufnr = c.bufnr, adapter = c.adapter and c.adapter.name or "", agent = c.adapter and c.adapter.formatted_name or "Agent",
      title = c.title or "", cwd = conn and conn._cwd or vim.fn.getcwd(), working = working(c), asking = asking(c),
      -- lost when the chat closes: the phone asks first
      unsent = typed or c._btw ~= nil or (restored.draft or "") ~= "",
      sent = c._phone_sent and c._phone_sent.last, sessionId = conn and conn.session_id or vim.NIL, empty = not (sent or typed or c._loading or (conn and conn._loaded_session)),
    })
  end
end
return { pane = vim.env.TMUX_PANE or "", chats = out, popup = popup() }`;

// The chat's messages, split on CodeCompanion's role headers ("## Me", "## Claude Code"...).
const READ = `${FIND}${POPUP}${SESSIONS.DRAW}
local bufnr, max = ...
local c = find(bufnr)
if not c then return false end
draw_loaded(c)
local ui = c.ui
local llm = type(ui.roles.llm) == "function" and ui.roles.llm(ui.adapter) or ui.roles.llm
local uh, lh = ui:format_header(ui.roles.user), ui:format_header(llm)
local msgs = {}
for _, l in ipairs(vim.api.nvim_buf_get_lines(bufnr, 0, -1, false)) do
  if l == uh or l == lh then
    table.insert(msgs, { role = l == uh and "user" or "llm", lines = {} })
  elseif #msgs > 0 then
    table.insert(msgs[#msgs].lines, l)
  end
end
local out = {}
for i = math.max(1, #msgs - max + 1), #msgs do
  table.insert(out, { role = msgs[i].role, text = vim.trim(table.concat(msgs[i].lines, "\\n")) })
end
local loading = (c._loading or c._drawing or c._loaded) and true or false -- a session still loading or being drawn
local conn = c.acp_connection
local cwd = conn and conn._cwd or vim.fn.getcwd()
-- the agent couldn't start, or died: CodeCompanion shows a message as sent all the same, and only a toast on the PC says so
local down = c.adapter.type == "acp" and not (working(c) or loading or conn and conn.session_id)
-- queued: the prompts waiting for the turn to end, sent from here or typed in Neovim; one by one as
-- codecompanion-agents.nvim lists them (an older one: CodeCompanion's single joined text)
return { agent = c.adapter.formatted_name, adapter = c.adapter.name, title = c.title or "", cwd = cwd, working = working(c), asking = asking(c), loading = loading, down = down, queued = c._btw and (c._queued or { c._btw }), sent = c._phone_sent and c._phone_sent.last, pane = vim.env.TMUX_PANE or "", messages = out, popup = popup() }`;

// Type into the chat's prompt split and submit, as <C-s> would: it shows up in Neovim too. While the
// agent works, CodeCompanion queues it instead (chat._btw, sent when the turn ends), as in Neovim.
// id: the phone's for this message. It sends one again when no answer reached it: that goes in once.
// back: what the phone got back from Stop, which put it in the prompt too.
const SEND = `${FIND}
local bufnr, text, id, back = ...
local c = find(bufnr)
if not c then return "gone" end
local sent = c._phone_sent or {}
c._phone_sent = sent
if id and sent[id] then return sent[id] end
if c._loading or c._drawing or c._loaded then return "loading" end -- the plugin keeps the prompt until the history is in
local turn = (c._turn_in_progress or c.current_request) and true or false
if working(c) and not turn then return "busy" end -- tools running outside a turn: nothing queues
local draft = c.ui.input:get_prompt() -- unsent text typed in Neovim: put back after sending
if back and vim.startswith(draft, back) then draft = vim.trim(draft:sub(#back + 1)) end
c.ui.input:clear_prompt()
c.ui.input:add_prompt(text)
c:submit() -- moves the prompt split's text into the chat right away, or into the queue
local refused = c.ui.input:get_prompt() ~= "" -- it put the text back: too long, or a callback stopped it
c.ui.input:clear_prompt()
if draft ~= "" then c.ui.input:add_prompt(draft) end
if refused then return "refused" end
local result = turn and "queued" or "ok"
if id then sent[id], sent.last = result, id end
return result`;

// CodeCompanion puts what was queued back into its prompt, above a draft. The phone gets it for its message box too. It leaves the
// prompt only with the next message from there (see SEND): moved at once, it would be lost with the answer when the connection breaks.
const STOP = `${FIND}
local c = find(...)
if not c then return { result = "gone" } end
local queued = c._btw
c:stop()
return { result = "ok", queued = queued }`;

// The chat's commands, as its completion menus list them: "/" the agent's (sent as text; the agent
// runs them) and "\\" CodeCompanion's (they run in Neovim). Listed from the chat's buffer, where
// CodeCompanion looks up which ones the chat's adapter offers.
const COMMANDS = `${FIND}
local bufnr = ...
local c = find(bufnr)
if not c then return false end
local completion = require("codecompanion.providers.completion")
local agent, neovim = {}, {}
local function text(v) return type(v) == "string" and v or "" end
vim.api.nvim_buf_call(bufnr, function()
  for _, i in ipairs(completion.acp_commands(bufnr)) do
    table.insert(agent, { name = i.label:sub(2), description = text(i.detail) })
  end
  for _, i in ipairs(completion.slash_commands("chat")) do
    table.insert(neovim, { name = i.label:sub(2), description = text(i.detail) })
  end
end)
return { agent = agent, neovim = neovim }`;

// Run one of CodeCompanion's "\\" commands on the chat, as picking it from the menu does. Most open a
// picker or ask for input in Neovim, so it runs after this call has answered.
const SLASH = `${FIND}${POPUP}
local bufnr, name = ...
local c = find(bufnr)
if not c then return "gone" end
local item
vim.api.nvim_buf_call(bufnr, function()
  for _, i in ipairs(require("codecompanion.providers.completion").slash_commands("chat")) do
    if i.label:sub(2) == name then item = i end
  end
end)
if not item then return "unknown" end
c._phone_prompt, c._phone_seq = c.ui.input:get_prompt(), S.seq
vim.schedule(function() require("codecompanion.interactions.chat.slash_commands").run(item, c) end)
return "ok"`;

// After a "\\" command: the text it added to Neovim's prompt (\\now, a prompt from the library) goes to
// the phone's message box instead (taken out of Neovim's prompt, which gets back what it held), and
// whether Neovim now waits in a picker for the rest of the command (waiting), or in a popup that the
// phone shows as a card and answers itself (card).
const SLASH_RESULT = `${FIND}${POPUP}
local c = find(...)
if not c then return false end
local card = popup() ~= vim.NIL and S.pending.id > (c._phone_seq or 0) -- not one open from before
local waiting = not card and vim.api.nvim_win_get_config(0).relative ~= ""
local before, now = c._phone_prompt, c.ui.input:get_prompt()
c._phone_prompt = nil
local added = ""
if before and now ~= before and now:sub(1, #before) == before then
  added = vim.trim(now:sub(#before + 1))
  c.ui.input:clear_prompt()
  if before ~= "" then c.ui.input:add_prompt(before) end
end
return { text = added, waiting = waiting, card = card or nil }`;

// The folder the chat's agent works in, for "@" file completion
const CWD = `${FIND}
local c = find(...)
return c and (c.acp_connection and c.acp_connection._cwd or vim.fn.getcwd()) or false`;

async function nvimPids() {
  const names = await fs.promises.readdir(RUNTIME).catch(() => []);
  return names.map((n) => n.match(/^nvim\.(\d+)\.0$/)?.[1]).filter(Boolean);
}

// A sessions.js snippet. A slow one returns a job: wait for its result up to ms, else answer
// { result: "timeout" } plus what it told at once (an opening chat's bufnr).
async function nvimJob(pid, code, args, ms = 20000) {
  const r = await nvimLua(pid, `${FIND}${code}`, args);
  if (r?.job == null) return r;
  for (const end = Date.now() + ms; Date.now() < end; ) {
    await sleep(200);
    const j = await nvimLua(pid, SESSIONS.JOB, [r.job]);
    if (j.done) return j.result;
  }
  return { result: "timeout", ...r.info };
}

// Quit unless a file has unsaved changes (then: their names); scheduled so the answer goes out first.
const NVIM_QUIT = `
local unsaved = {}
for _, b in ipairs(vim.fn.getbufinfo({ bufmodified = 1 })) do
  if vim.bo[b.bufnr].buftype == "" then table.insert(unsaved, b.name ~= "" and vim.fn.fnamemodify(b.name, ":~") or "[No Name]") end
end
if #unsaved > 0 then return { result = "unsaved", files = unsaved } end
vim.schedule(function() pcall(vim.cmd, "qa") end)
return { result = "ok" }`;

// The Neovims whose sessions the phone can manage: those running codecompanion-agents.nvim (a
// Neovim started with your config), most chats first.
const NVIM_INFO = `
if not package.loaded["codecompanion_agents"] then return false end
local n = package.loaded["codecompanion"] and #require("codecompanion.interactions.chat").buf_get_chat() or 0
return { cwd = vim.fn.getcwd(), pane = vim.env.TMUX_PANE or "", chats = n }`;

async function nvims() {
  const pids = await nvimPids();
  const results = await Promise.allSettled(pids.map((pid) => nvimLua(pid, NVIM_INFO)));
  const list = results.flatMap((r, i) => (r.status === "fulfilled" && r.value ? [{ pid: pids[i], ...r.value }] : []));
  for (const n of list) n.session = n.pane ? await tmux("display-message", "-p", "-t", n.pane, "#{session_name}").catch(() => "") : "";
  return list.sort((a, b) => b.chats - a.chats);
}

// Each agent's own CLI, and how it resumes a session (its ACP session id is the CLI's).
const CLIS = {
  claude_code: ["claude", (id) => ["--resume", id]],
  opencode: ["opencode", (id) => ["--session", id]],
  codex: ["codex", (id) => ["resume", id]],
  agy: ["agy", (id) => ["--conversation", id]],
};

// Which of these sessions ({ agent, sessionId, title }) run in an agent CLI (matchSessions in clis.js).
// A pane the phone started carries @agent_session. Other CLIs leave traces: Claude Code writes
// ~/.claude/sessions/<pid>.json, agy keeps conversations/<id>.db open (any CLI holding a file named
// after its session shows in /proc/<pid>/fd), and OpenCode, which leaves neither, is matched by its
// pane title.
// shortcut: Codex is untested (not logged in here): found only if it holds a file named after its
// session open; check what it leaves once it is logged in.
// Throws when tmux or ps fails.
async function cliSessions(sessions) {
  const [panes, table] = await Promise.all([tmuxPanes(), processes()]);
  const clis = [...paneClis(panes, table), ...outsideClis(table)].filter((p) => sessions.some((x) => x.agent === KINDS[p.kind][0]));
  const traces = new Map();
  for (const pid of clis.flatMap((p) => p.procs)) {
    const claude = await fs.promises.readFile(path.join(os.homedir(), ".claude/sessions", `${pid}.json`), "utf8").catch(() => "");
    const files = [];
    for (const fd of await fs.promises.readdir(`/proc/${pid}/fd`).catch(() => [])) files.push(await fs.promises.readlink(`/proc/${pid}/fd/${fd}`).catch(() => ""));
    traces.set(pid, { claude, files });
  }
  return matchSessions(clis, sessions, traces, os.hostname());
}

// Quit a CLI (SIGTERM to the CLI only: a shell it runs in stays) and wait up to 5 s for it to go.
async function stopCli(pid) {
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    return true; // gone already
  }
  for (const end = Date.now() + 5000; Date.now() < end; await sleep(200)) if (!fs.existsSync(`/proc/${pid}`)) return true;
  return false;
}

// Start an agent's CLI (resuming sessionId, if given) in a new window of the Neovim's tmux session,
// in its folder, left in the background. The CLI is the window's command: it exits, the window goes.
async function startCli(nvimPane, cwd, adapter, sessionId, title) {
  const [bin, resume] = CLIS[adapter];
  const session = await tmux("display-message", "-p", "-t", nvimPane, "#{session_name}");
  // tmux expands the folder as a format: "C#Projects" opened in the home folder, and "#(…)" ran as a command. It keeps every "#" before a "[" as is
  const pane = await tmux("new-window", "-d", "-P", "-F", "#{pane_id}", "-t", `=${session}:`, "-c", cwd.replace(/#+(?![#[])/g, "$&$&"), bin, ...(sessionId ? resume(sessionId) : []));
  if (sessionId) await tmux("set-option", "-p", "-t", pane, "@agent_session", sessionId).catch(() => {});
  if (title) await tmux("set-option", "-p", "-t", pane, "@agent_title", title).catch(() => {}); // until the CLI names its pane
  await sleep(1500); // a CLI that can't start (session gone, not installed) exits at once, its window too
  const id = "p" + pane.slice(1);
  return (await cliAgent(id)) ? id : null;
}

// Open in a terminal: refused while the session is a chat in this Neovim, unless close (then the
// chat is closed first: two agents writing one session would mix it up).
async function inTerminal(pid, agent, sessionId, close, title = "") {
  if (!Object.hasOwn(CLIS, agent)) return { result: "no_cli" };
  const w = await nvimJob(pid, SESSIONS.WHERE, [sessionId]);
  if (w?.result !== "ok") return w;
  if (!w.pane) return { result: "no_tmux" };
  if (w.bufnr != null) {
    if (!close) return { result: "in_neovim", chat: `${pid}-${w.bufnr}` };
    const closed = await nvimJob(pid, SESSIONS.CLOSE, [w.bufnr]);
    if (closed?.result !== "ok") return closed;
  }
  const pane = await startCli(w.pane, w.cwd, agent, sessionId, title);
  return pane ? { result: "ok", pane } : { result: "no_start" };
}

// ---- sesh: start a project's tmux session from the phone, as the C-a C-a picker does ----

const SESH_ENV = { ...process.env, TMUX: "" };
const dirOf = (p) => String(p || "").replace(/\/+$/, "") || "/";

// sesh's projects (running tmux sessions, sesh.toml, zoxide), one per folder: a running session
// first, then a configured one (sesh lists them in that order). open = it has a tmux session.
async function projects() {
  // timeout(1): a hung tmux server would leave sesh and its tmux call stuck (see workmuxAgents)
  const { stdout } = await run("timeout", ["10", "sesh", "list", "-j"], { env: SESH_ENV, maxBuffer: 16 * 1024 * 1024 });
  const byDir = new Map();
  for (const e of JSON.parse(stdout) || []) {
    const dir = e.Path && dirOf(e.Path);
    if (dir && e.Name && !byDir.has(dir)) byDir.set(dir, { name: e.Name, path: dir, open: e.Src === "tmux" });
  }
  return [...byDir.values()];
}

// The tmux session started in dir
async function sessionAt(dir) {
  const out = await tmux("list-sessions", "-F", "#{session_name}\t#{session_path}").catch(() => "");
  return out.split("\n").map((l) => l.split("\t")).find(([, p]) => p && dirOf(p) === dir)?.[0];
}

// Start a project (by its name in sesh's list) with sesh, then wait for the Neovim its layout script
// opens (the editor window). sesh creates the session and runs the script, then fails to attach: the
// server has no terminal, which is what keeps the desktop where it is.
// sesh runs in a scope of its own (systemd-run --scope): when no tmux server is running, the one
// it starts belongs to your user session, not to this service, so restarting the service (which
// stops everything that is the service's) leaves tmux and its sessions alone.
async function openProject(name) {
  const p = (await projects()).find((x) => x.name === name);
  if (!p) return { result: "unknown_project" };
  let session = p.open ? await sessionAt(p.path) || p.name : null;
  if (!session) {
    const cmd = ["--user", "--scope", "--quiet", "--collect", "--", "sesh", "connect", p.name];
    await run("systemd-run", cmd, { env: SESH_ENV, timeout: 20000 }).catch(() => {}); // the attach error
    session = await sessionAt(p.path);
    if (!session) return { result: "failed" };
  }
  for (const end = Date.now() + (p.open ? 0 : 30000); ; await sleep(500)) {
    const n = (await nvims()).find((x) => x.session === session);
    if (n) return { result: "ok", pid: n.pid, session };
    if (Date.now() >= end) return { result: "no_nvim", session };
  }
}

const withChat = (pid, r) => (r?.bufnr != null ? { ...r, chat: `${pid}-${r.bufnr}` } : r);

// ---- workmux: its hooks report every agent CLI in tmux (claude, opencode, codex, agy) ----

let lastWorkmux = []; // the last answer: with none, a failed call would make every working CLI look finished
async function workmuxAgents() {
  try {
    // timeout(1), not execFile's: it kills workmux's own tmux calls too, which a hung tmux server would leave stuck
    const { stdout } = await run("timeout", ["10", "workmux", "status", "--all", "--json"], { env: { ...process.env, TMUX: "" } });
    return (lastWorkmux = JSON.parse(stdout).agents || []);
  } catch {
    return lastWorkmux;
  }
}

const statusOf = (s) => (s === "working" || s === "waiting" ? s : "done");

function toCli(a) {
  const [adapter, agent] = KINDS[a.agent_kind] || [a.agent_kind, a.agent_kind];
  const title = cliTitle(a.pane_title, a.saved_title, [agent, adapter, CLIS[adapter]?.[0]], os.hostname());
  return { kind: "cli", id: "p" + a.pane_id.slice(1), pane: a.pane_id, adapter, agent, title, cwd: a.workdir, sent: a.sent, status: statusOf(a.status) };
}

// The CLI agents: tmux panes with claude, opencode, codex or agy in their process tree, the status
// from workmux's hooks. workmux's own agent_kind isn't enough: it is empty when the CLI isn't the
// pane's foreground command (a launcher, `fish -c`), and workmux hears of a CLI only at its first
// prompt (until then it counts as done).
async function cliAgents(wm) {
  const byPane = new Map(wm.map((a) => [a.pane_id, a]));
  const found = await Promise.all([tmuxPanes(), processes()]).catch(() => ["", psTable("")]);
  return paneClis(...found).map((p) =>
    toCli({ status: "done", workdir: p.workdir, ...byPane.get(p.pane_id), pane_id: p.pane_id, sent: p.sent, saved_title: p.saved_title, pane_title: p.pane_title, agent_kind: p.kind }),
  );
}

// Both throw when they can't tell: before a delete, "no answer" must not read as "no CLIs". No tmux
// server running is an answer.
const tmuxPanes = () => tmux("list-panes", "-a", "-F", "#{pane_id}\t#{pane_pid}\t#{pane_current_path}\t#{@agent_session}\t#{@agent_title}\t#{@agent_sent}\t#{pane_title}").catch((e) => {
  if (/^no server running|^error connecting to .*No such file/.test(e.stderr)) return "";
  throw e;
});
const processes = () => run("ps", ["-eo", "pid=,ppid=,comm="]).then((r) => psTable(r.stdout));

async function cliAgent(id) {
  return (await cliAgents(await workmuxAgents())).find((a) => a.id === id);
}

// shortcut: workmux knows only that a Neovim waits on you, not which chat; its busy chats count as waiting.
const chatStatus = ({ working, asking }, pane, waitingPanes, popup) => (asking ? "waiting" : !working ? "done" : popup || waitingPanes.has(pane) ? "waiting" : "working");

async function agents() {
  const [pids, wm] = await Promise.all([nvimPids(), workmuxAgents()]);
  const waiting = new Set(wm.filter((a) => a.status === "waiting").map((a) => a.pane_id));
  const results = await Promise.allSettled(pids.map((pid) => nvimLua(pid, LIST)));
  const chats = results.flatMap((r, i) =>
    r.status !== "fulfilled"
      ? [] // a stale socket or a busy Neovim
      : (r.value.chats || []).map((c) => ({
          ...c,
          kind: "nvim",
          id: `${pids[i]}-${c.bufnr}`,
          pid: pids[i],
          pane: r.value.pane,
          status: chatStatus(c, r.value.pane, waiting, r.value.popup),
        })),
  );
  return [...chats, ...(await cliAgents(wm))];
}

// The id of the chat holding this session in a Neovim other than pid (the plugin only sees its own).
// Throws when one doesn't answer: it may hold it.
async function otherNvimChat(pid, sessionId) {
  const pids = (await nvimPids()).filter((p) => p !== pid);
  const results = await Promise.allSettled(pids.map((p) => nvimLua(p, LIST)));
  for (const [i, r] of results.entries()) {
    const chat = r.value?.chats?.find((c) => c.sessionId === sessionId);
    if (chat) return `${pids[i]}-${chat.bufnr}`;
  }
  const silent = results.find((r) => r.status === "rejected" && r.reason.message !== "Neovim closed");
  if (silent) throw silent.reason;
}

function parseId(id) {
  const m = /^(\d+)-(\d+)$/.exec(id || "");
  return m && { pid: m[1], bufnr: Number(m[2]) };
}

// ---- tmux ----

// timeout: a hung tmux server must not leave a new stuck child behind on every alert check
async function tmux(...args) {
  const { stdout } = await run("tmux", args, { env: { ...process.env, TMUX: "" }, timeout: 10000 });
  return stdout.trim();
}

async function sessions() {
  const out = await tmux("list-windows", "-a", "-F", "#{session_name}\t#{window_index}\t#{window_name}\t#{window_active}").catch(
    () => "",
  );
  const map = new Map();
  for (const line of out.split("\n").filter(Boolean)) {
    const [session, index, name, active] = line.split("\t");
    if (!map.has(session)) map.set(session, []);
    map.get(session).push({ index: Number(index), name, active: active === "1" });
  }
  return [...map].map(([name, windows]) => ({ name, windows }));
}

// "@" completion: files and folders under a chat's folder, as codecompanion-agents.nvim lists them:
// fd (.gitignore applies, folders end in "/"; the top level first, which is what a bare "@" shows),
// ranked by fzf in its own process, as a home folder has hundreds of thousands. -i: a phone keyboard
// types capitals on its own.
const FILES = `list() { fd --type f --type d --hidden --exclude .git --exclude .cache "$@"; }
{ list --max-depth 1; list --min-depth 2 --max-results 500000; } | fzf -i --scheme=path --filter="$1" | head -n 30`;
async function filesIn(cwd, query) {
  const { stdout } = await run("timeout", ["10", "sh", "-c", FILES, "sh", query], { cwd });
  return stdout.split("\n").filter(Boolean);
}

// Show a pane's window to every client of its session (the desktop too); returns the session.
async function showPane(pane) {
  const session = await tmux("display-message", "-p", "-t", pane, "#{session_name}");
  await tmux("select-window", "-t", pane);
  await tmux("select-pane", "-t", pane);
  return session;
}

// A swipe up leaves the pane in tmux's scroll mode, which would take the keys meant for the CLI.
const leaveScroll = (pane) => tmux("copy-mode", "-q", "-t", pane);

// Paste a prompt into a CLI and submit it. Bracketed paste (-p) keeps a multi-line prompt from
// being sent line by line. The pane keeps the message's id (see SEND).
let pastes = 0;
async function pasteInto(pane, text, id) {
  await leaveScroll(pane);
  const buffer = `agent-console-${++pastes}`; // its own buffer: two sends at once can't swap texts
  await new Promise((resolve, reject) => {
    const child = execFile("tmux", ["load-buffer", "-b", buffer, "-"], { env: { ...process.env, TMUX: "" }, timeout: 10000 }, (e) => (e ? reject(e) : resolve()));
    child.stdin.on("error", reject); // EPIPE when tmux exits before reading it all: unhandled, it would crash the server
    child.stdin.end(text);
  });
  await tmux("paste-buffer", "-p", "-d", "-b", buffer, "-t", pane);
  await sleep(150); // let the CLI take the paste before Enter
  await tmux("send-keys", "-t", pane, "Enter", ...(id ? [";", "set-option", "-p", "-t", pane, "@agent_sent", id] : []));
}

// The keys the phone may send to a CLI: answers to its menus, and Esc to interrupt.
const CLI_KEYS = { 1: "1", 2: "2", 3: "3", Enter: "Enter", Esc: "Escape", Up: "Up", Down: "Down" };

// ---- Push alerts (Web Push; keys and subscriptions stay in $XDG_STATE_HOME/agent-console) ----

fs.mkdirSync(STATE, { recursive: true, mode: 0o700 });
const vapidFile = path.join(STATE, "vapid.json");
const subsFile = path.join(STATE, "subscriptions.json");
// written aside, then renamed over: a crash mid-write must not leave a broken file the server can't start with
const saveJson = (file, data) => (fs.writeFileSync(file + ".tmp", JSON.stringify(data), { mode: 0o600 }), fs.renameSync(file + ".tmp", file));
if (!fs.existsSync(vapidFile)) saveJson(vapidFile, webpush.generateVAPIDKeys());
const vapid = JSON.parse(fs.readFileSync(vapidFile, "utf8"));
webpush.setVapidDetails("mailto:agent-console@localhost", vapid.publicKey, vapid.privateKey);
let subs = fs.existsSync(subsFile) ? JSON.parse(fs.readFileSync(subsFile, "utf8")) : [];
const saveSubs = () => saveJson(subsFile, subs);

// urgency: Android may hold back a normal one while the phone sleeps
async function push(payload) {
  const gone = [];
  await Promise.all(
    subs.map((s) =>
      webpush.sendNotification(s, JSON.stringify(payload), { urgency: "high" }).catch((e) => {
        if (e.statusCode === 404 || e.statusCode === 410) gone.push(s.endpoint); // unsubscribed
        else console.error("push:", e.statusCode || e.message);
      }),
    ),
  );
  if (gone.length) (subs = subs.filter((s) => !gone.includes(s.endpoint))), saveSubs();
}

// Alerts on status changes: waiting = needs you, working/waiting -> done = turn finished.
// shortcut: they fire even while you sit at the desk; reuse codecompanion-agents' on_screen() check
// (via agent-notify) if that gets annoying.
// Each alert is logged (journalctl --user -u agent-console) and has a tag of its own: a phone that
// gets one twice shows it once (the copy replaces it without buzzing), and a later one always buzzes.
const lastStatus = new Map();
const sentAlerts = new Map();
let checking = false; // a check can outlast 5 s (a hung tmux): never two at once, nor an old result after a new one
setInterval(async () => {
  if (checking) return;
  checking = true;
  const list = await agents().catch(() => null);
  checking = false;
  if (!list) return;
  for (const { agent: a, kind } of alertsFor(lastStatus, list, Date.now(), sentAlerts)) {
    const where = path.basename(a.cwd || "");
    const msg = { url: `/#chat/${a.id}`, tag: `${a.id} ${kind} ${Date.now()}` };
    if (kind === "waiting") Object.assign(msg, { title: `${a.agent} needs you · ${where}`, body: a.title || "Waiting for your answer" });
    else Object.assign(msg, { title: `${a.agent} finished · ${where}`, body: a.title || "Turn finished" });
    console.log(`alert: ${kind} ${a.id} ${a.agent} · ${where} · ${a.title || ""}`);
    push(msg).catch((e) => console.error("push:", e.message)); // unhandled, a failed save would crash the server
  }
}, 5000); // each check starts workmux, ps and tmux: every 2 s took about 10% of a CPU core all day

// ---- Mic: speech to text by Google (public/mic.js) ----

const GEMINI = process.env.GEMINI_URL || "https://generativelanguage.googleapis.com"; // another one: a stand-in, in the tests
const TERMS = ["Claude Code", "OpenCode", "Codex", "Antigravity", "Neovim", "CodeCompanion", "tmux", "workmux", "Yazi", "Tailscale"];

// Where the phone connects, with a token that opens one session within a minute, only for this model
// and these settings. Answers never quote Google's or Node's error, which could hold the key.
async function micSession(folder) {
  const key = (await fs.promises.readFile(path.join(os.homedir(), ".config/gemini-api-key"), "utf8").catch(() => "")).trim();
  if (!key) return { error: "No Gemini key on the PC: the README says how to add one" };
  const refused = { error: "Google refused the key on the PC" };
  if (!/^[\w.-]+$/.test(key)) return refused;
  const after = (minutes) => new Date(Date.now() + minutes * 60000).toISOString();
  const bidiGenerateContentSetup = {
    model: "models/gemini-transcribe-live-1",
    generationConfig: { responseModalities: ["TEXT"] },
    inputAudioTranscription: { languageCodes: [], customVocabulary: folder ? [...TERMS, folder] : TERMS },
  };
  try {
    const res = await fetch(`${GEMINI}/v1beta/auth_tokens`, {
      method: "POST",
      headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
      body: JSON.stringify({ uses: 1, newSessionExpireTime: after(1), expireTime: after(11), bidiGenerateContentSetup }),
      signal: AbortSignal.timeout(10000),
    });
    if ([400, 401, 403].includes(res.status)) return refused;
    if (res.status === 429) return { error: "Google's limit is reached: try again later" };
    const { name } = await res.json();
    if (!res.ok || !name) throw new Error();
    return { url: `${GEMINI.replace(/^http/, "ws")}/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained?access_token=${encodeURIComponent(name)}` };
  } catch {
    return { error: "Google didn't answer the PC: try again" };
  }
}

// ---- HTTP ----

const STATIC = {
  "/": "public/index.html",
  "/app.js": "public/app.js",
  "/md.js": "public/md.js",
  "/mic.js": "public/mic.js",
  "/mic-worklet.js": "public/mic-worklet.js",
  "/style.css": "public/style.css",
  "/sw.js": "public/sw.js",
  "/manifest.webmanifest": "public/manifest.webmanifest",
  "/icon.svg": "public/icon.svg",
  "/icon-192.png": "public/icon-192.png",
  "/icon-512.png": "public/icon-512.png",
  "/vendor/xterm.js": "node_modules/@xterm/xterm/lib/xterm.js",
  "/vendor/xterm.css": "node_modules/@xterm/xterm/css/xterm.css",
  "/vendor/addon-fit.js": "node_modules/@xterm/addon-fit/lib/addon-fit.js",
  // The phone lacks your fonts; Neovim's icons need a Nerd Font.
  // shortcut: Arch font paths from this machine, make them configurable if they move.
  "/fonts/mono.ttf": "/usr/share/fonts/TTF/JetBrainsMono-Regular.ttf",
  "/fonts/mono-bold.ttf": "/usr/share/fonts/TTF/JetBrainsMono-Bold.ttf",
  "/fonts/symbols.otf": "/usr/share/fonts/OTF/AtkynsonMonoNerdFontMono-Regular.otf",
};
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json", ".ttf": "font/ttf", ".otf": "font/otf" };

// a new id per server start: an open app reloads when it changes (see api() in public/app.js)
const BUILD = String(Date.now());
function send(res, status, body) {
  res.answer?.([status, body]); // for isCopy()
  end(res, status, { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Build": BUILD }, JSON.stringify(body));
}

// Mobile data: what the phone already has isn't sent again (an open chat is asked for every 1.5 s, the app's files at every start: it
// says which it has by its ETag), the rest goes gzipped. No req on handle()'s logging wrapper, which reads the text
function end(res, status, headers, data) {
  const { method, headers: asked } = res.req ?? { headers: {} };
  if (method === "GET" && status === 200) {
    headers.ETag = `W/"${hash("sha1", data, "base64")}"`;
    if (asked["if-none-match"] === headers.ETag) return res.writeHead(304, headers).end();
  }
  if (/\bgzip\b/.test(asked["accept-encoding"])) (data = gzipSync(data)), (headers["Content-Encoding"] = "gzip");
  res.writeHead(status, headers);
  res.end(data);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.setEncoding("utf8"); // a character split across two chunks stays whole
    req.on("data", (c) => {
      data += c;
      if (data.length > 256 * 1024) req.destroy(), reject(new Error("too large"));
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(data || "{}"));
      } catch (e) {
        reject(e);
      }
    });
  });
}

// A POST runs once: when the connection breaks before the answer, Chrome sends it again by itself (a key was pressed twice), and
// so does the app with a message, under the id it had. The copy gets the answer of the first; true when this is one.
const posts = new Map(); // id -> { req, answer }, the last 200
function isCopy(req, res) {
  const first = posts.get(req.id);
  if (first?.req.complete) return first.answer.then(([status, body]) => send(res, status, body)), true; // else it broke off halfway
  const answer = new Promise((resolve) => (res.answer = resolve));
  posts.set(req.id, { req, answer });
  // refused or failed: asked again, it may go through
  answer.then(([status, body]) => (status !== 200 || !["ok", "queued", undefined].includes(body?.result)) && posts.delete(req.id));
  if (posts.size > 200) posts.delete(posts.keys().next().value);
  return false;
}

async function handle(req, res) {
  const url = new URL(req.url, "http://x");
  const p = url.pathname;
  if (req.method === "GET" && STATIC[p]) {
    const file = path.resolve(ROOT, STATIC[p]);
    const data = await fs.promises.readFile(file).catch(() => null);
    if (!data) return send(res, 404, { error: "not found" });
    // no-cache: the phone asks at every start whether its copy is still the same, so it never runs old code; a font only once a week
    const cache = p.startsWith("/fonts/") ? "max-age=604800" : "no-cache";
    // DENY: another site could show the app in a frame and have you click or type into the terminal
    return end(res, 200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream", "Cache-Control": cache, "X-Frame-Options": "DENY" }, data);
  }
  if (req.method === "GET" && p === "/api/agents") return send(res, 200, await agents());
  if (req.method === "GET" && p === "/api/tmux") return send(res, 200, await sessions());
  if (req.method === "GET" && p === "/api/push/key") return send(res, 200, { key: vapid.publicKey });
  if (req.method === "GET" && p === "/api/nvims") return send(res, 200, await nvims());
  if (req.method === "GET" && p === "/api/projects") return send(res, 200, await projects());
  if (req.method === "POST" && p === "/api/mic") {
    const { folder } = await readJson(req);
    const r = await micSession(typeof folder === "string" ? folder.slice(0, 100) : "");
    return send(res, r.error ? 502 : 200, r);
  }
  if (req.method === "POST" && p === "/api/projects/open") {
    const { name } = await readJson(req);
    if (typeof name !== "string" || !name) return send(res, 400, { error: "no project" });
    return send(res, 200, await openProject(name));
  }

  // Quit a Neovim (the bin's job for one outside tmux, which has no session to kill); refused
  // while a file has unsaved changes
  const q = req.method === "POST" && /^\/api\/nvim\/(\d+)\/quit$/.exec(p);
  if (q) {
    if (!(await nvimPids()).includes(q[1])) return send(res, 404, { error: "Neovim closed" });
    const r = await nvimLua(q[1], NVIM_QUIT).catch(() => ({ result: "error" }));
    console.log(`session: quit-nvim ${q[1]} -> ${JSON.stringify(r)}`);
    if (r?.result !== "ok") return send(res, 200, r);
    for (const end = Date.now() + 3000; Date.now() < end; await sleep(200)) if (!fs.existsSync(`/proc/${q[1]}`)) return send(res, 200, { result: "ok" });
    return send(res, 200, { result: "nvim_stays" });
  }

  // Sessions of one Neovim's project (sessions.js); answers carry { result }, "ok" or what went wrong
  let s = /^\/api\/nvim\/(\d+)\/(sessions|open|new|close|delete)$/.exec(p);
  if (s) {
    const pid = s[1];
    if (!(await nvimPids()).includes(pid)) return send(res, 404, { error: "Neovim closed" });
    if (req.method === "GET" && s[2] === "sessions") {
      const list = await nvimJob(pid, SESSIONS.LIST, []);
      if (list?.result !== "ok") return send(res, 200, list ?? { result: "error" });
      // an empty Lua table arrives as {}, not []
      const listed = Object.values(list.sessions);
      const terms = await cliSessions(listed).catch(() => new Map());
      const sessions = listed.map((x) => ({ ...x, pane: terms.get(x.sessionId)?.pane ?? null, outside: terms.get(x.sessionId)?.pane === null }));
      return send(res, 200, { ...list, agents: Object.values(list.agents), sessions, terminal: Object.keys(CLIS) });
    }
    if (req.method !== "POST") return send(res, 405, { error: "method" });
    const body = await readJson(req);
    const { agent, sessionId, title = "", where = "nvim", close = false, bufnr } = body;
    // every action and its result in the journal (journalctl --user -u agent-console | grep session:)
    const reply = res;
    res = {
      answer: reply.answer,
      writeHead: (...a) => reply.writeHead(...a),
      end(data) {
        console.log(`session: ${s[2]} ${agent ?? ""} ${sessionId ?? bufnr ?? ""} "${title}" ${where}${close === true ? " close" : ""} -> ${String(data).slice(0, 120)}`);
        reply.end(data);
      },
    };
    if (s[2] === "close") {
      if (!Number.isInteger(bufnr)) return send(res, 400, { error: "bad chat" });
      return send(res, 200, await nvimJob(pid, SESSIONS.CLOSE, [bufnr]));
    }
    if (!AGENT_NAME.test(agent ?? "") || !["nvim", "terminal"].includes(where)) return send(res, 400, { error: "bad agent" });
    if (s[2] === "new") return send(res, 200, where === "nvim" ? withChat(pid, await nvimJob(pid, SESSIONS.NEW, [agent])) : await inTerminal(pid, agent, null, false));
    if (!SESSION_ID.test(sessionId ?? "") || typeof title !== "string") return send(res, 400, { error: "bad session" });
    let term, other;
    try {
      term = (await cliSessions([{ agent, sessionId, title }])).get(sessionId);
      if (where === "terminal" && term?.pane) return send(res, 200, { result: "ok", pane: term.pane });
      other = await otherNvimChat(pid, sessionId);
    } catch {
      return send(res, 200, { result: "unchecked" });
    }
    // a chat in another Neovim: never opened twice or deleted under it
    if (other) return send(res, 200, { result: "other_nvim", chat: other });
    // open in a CLI: refused, or with close the CLI is quit first (two agents on one session mix it up)
    // pane null: the CLI runs outside tmux, so the phone can't show it, only close it
    if (term && close !== true) return send(res, 200, { result: "in_terminal", pane: term.pane });
    // ask first whether Neovim can do its part: a refusal after the CLI quit would cost its turn for nothing
    if (term) {
      const w = await nvimJob(pid, SESSIONS.WHERE, [sessionId]);
      if (w?.result !== "ok") return send(res, 200, w);
      if (where === "terminal" && !w.pane) return send(res, 200, { result: "no_tmux" });
      if (s[2] === "open" && where === "nvim" && w.occupied) return send(res, 200, { result: "occupied", why: w.occupied });
    }
    if (term && !(await stopCli(term.pid))) return send(res, 200, { result: "cli_stays", pane: term.pane });
    if (where === "terminal") return send(res, 200, await inTerminal(pid, agent, sessionId, close === true, title.slice(0, 500)));
    if (s[2] === "delete") return send(res, 200, await nvimJob(pid, SESSIONS.DELETE, [agent, sessionId], 30000));
    return send(res, 200, withChat(pid, await nvimJob(pid, SESSIONS.OPEN, [agent, sessionId, title.slice(0, 500)])));
  }

  let m = /^\/api\/chat\/([\d-]+)(?:\/(send|stop|focus|commands|slash|files|answer))?$/.exec(p);
  if (m) {
    const id = parseId(m[1]);
    if (!id) return send(res, 400, { error: "bad id" });
    if (req.method === "GET" && m[2] === "commands") {
      const commands = await nvimLua(id.pid, COMMANDS, [id.bufnr]);
      return commands ? send(res, 200, commands) : send(res, 404, { error: "chat closed" });
    }
    if (req.method === "GET" && m[2] === "files") {
      const cwd = await nvimLua(id.pid, CWD, [id.bufnr]);
      if (!cwd) return send(res, 404, { error: "chat closed" });
      return send(res, 200, await filesIn(cwd, url.searchParams.get("q") || ""));
    }
    if (req.method === "GET" && !m[2]) {
      const chat = await nvimLua(id.pid, READ, [id.bufnr, 40]);
      if (!chat) return send(res, 404, { error: "chat closed" });
      const waiting = new Set((await workmuxAgents()).filter((a) => a.status === "waiting").map((a) => a.pane_id));
      return send(res, 200, { ...chat, status: chatStatus(chat, chat.pane, waiting, chat.popup) });
    }
    if (req.method !== "POST") return send(res, 405, { error: "method" });
    if (m[2] === "send") {
      const { text, back } = await readJson(req);
      if (typeof text !== "string" || !text.trim()) return send(res, 400, { error: "empty prompt" });
      return send(res, 200, { result: await nvimLua(id.pid, SEND, [id.bufnr, text, req.id ?? false, typeof back === "string" && back]) });
    }
    if (m[2] === "stop") return send(res, 200, await nvimLua(id.pid, STOP, [id.bufnr]));
    if (m[2] === "slash") {
      const { name } = await readJson(req);
      if (typeof name !== "string" || !name) return send(res, 400, { error: "no command" });
      const result = await nvimLua(id.pid, SLASH, [id.bufnr, name]);
      if (result !== "ok") return send(res, 200, { result });
      await sleep(400); // the command runs right after SLASH returns
      return send(res, 200, { result, ...(await nvimLua(id.pid, SLASH_RESULT, [id.bufnr])) });
    }
    if (m[2] === "answer") {
      const { popup, index, text } = await readJson(req);
      if (!Number.isInteger(popup) || !(index == null || Number.isInteger(index)) || !(text == null || typeof text === "string")) return send(res, 400, { error: "bad answer" });
      return send(res, 200, { result: await nvimLua(id.pid, ANSWER, [popup, index ?? null, text ?? null]) });
    }
    if (m[2] === "focus") {
      // show this Neovim's tmux window, for every client of the session (the desktop too)
      const { pane } = await nvimLua(id.pid, LIST);
      if (!pane) return send(res, 404, { error: "this Neovim is not in tmux" });
      return send(res, 200, { session: await showPane(pane) });
    }
  }
  m = /^\/api\/pane\/(p\d+)(?:\/(send|keys|focus|files))?$/.exec(p);
  if (m) {
    const a = await cliAgent(m[1]);
    if (!a) return send(res, 404, { error: "agent gone" });
    if (req.method === "GET" && !m[2]) return send(res, 200, a);
    if (req.method === "GET" && m[2] === "files") return send(res, 200, await filesIn(a.cwd, url.searchParams.get("q") || ""));
    if (req.method !== "POST") return send(res, 405, { error: "method" });
    if (m[2] === "send") {
      const { text, anyway } = await readJson(req);
      if (typeof text !== "string" || !text.trim()) return send(res, 400, { error: "empty prompt" });
      if (req.id && a.sent === req.id) return send(res, 200, { result: "ok" }); // before this server started
      // Enter would pick the selected choice of an open menu (a permission's "Yes"); not refused for
      // good, as the status can be out of date
      if (a.status === "waiting" && anyway !== true) return send(res, 200, { result: "waiting" });
      await pasteInto(a.pane, text, req.id);
      return send(res, 200, { result: "ok" });
    }
    if (m[2] === "keys") {
      const { key } = await readJson(req);
      if (!Object.hasOwn(CLI_KEYS, key)) return send(res, 400, { error: "key not allowed" });
      await leaveScroll(a.pane);
      await tmux("send-keys", "-t", a.pane, CLI_KEYS[key]);
      return send(res, 200, { result: "ok" });
    }
    if (m[2] === "focus") return send(res, 200, { session: await showPane(a.pane) });
  }
  if (req.method === "POST" && p === "/api/tmux/select") {
    const { session, index } = await readJson(req);
    const known = (await sessions()).find((s) => s.name === session);
    if (!known || !known.windows.some((w) => w.index === index)) return send(res, 404, { error: "no such window" });
    await tmux("select-window", "-t", `=${session}:${index}`);
    return send(res, 200, { ok: true });
  }
  if (req.method === "POST" && p === "/api/tmux/kill") {
    const { session } = await readJson(req);
    if (!(await sessions()).some((s) => s.name === session)) return send(res, 404, { error: "no such session" });
    await tmux("kill-session", "-t", `=${session}`);
    console.log(`session: kill-tmux "${session}"`);
    return send(res, 200, { ok: true });
  }
  if (req.method === "POST" && p === "/api/push/known") {
    const { endpoint } = await readJson(req);
    return send(res, 200, { known: subs.some((s) => s.endpoint === endpoint) });
  }
  if (req.method === "POST" && p === "/api/push/subscribe") {
    const sub = await readJson(req);
    if (!/^https:\/\//.test(sub?.endpoint) || typeof sub.keys?.p256dh !== "string" || typeof sub.keys?.auth !== "string") return send(res, 400, { error: "bad subscription" });
    // a test push to only the phone that turned them on; kept only if it gets through, so a broken one never fails every alert
    const failed = await webpush.sendNotification(sub, JSON.stringify({ title: "Agent Console", body: "Alerts are on", url: "/" })).then(() => null, (e) => e.statusCode || e.message);
    if (failed) return send(res, 400, { error: `Couldn't send a test alert (${failed})` });
    subs = [...subs.filter((s) => s.endpoint !== sub.endpoint), sub];
    saveSubs();
    return send(res, 200, { ok: true });
  }
  send(res, 404, { error: "not found" });
}

const server = http.createServer((req, res) => {
  if (!allowed(req.headers, PORT)) return send(res, 403, { error: "forbidden" });
  if (!fromOwner(req)) return send(res, 403, { error: `Only for the account it runs as and your other Tailscale devices. On this PC, open http://localhost:${PORT}` });
  if (req.method === "POST" && /^[\w-]{1,64}$/.test(req.headers["x-id"] ?? "")) req.id = req.headers["x-id"];
  if (req.id && isCopy(req, res)) return;
  handle(req, res).catch((e) => send(res, 500, { error: e.message }));
});

// looked up as it connects, before it can send anything and close
server.on("connection", (socket) => {
  const read = (file) => {
    try {
      return fs.readFileSync(file, "utf8");
    } catch {
      return ""; // tcp6: no IPv6 on this machine
    }
  };
  socket.uid = peerUid(read("/proc/net/tcp") + read("/proc/net/tcp6"), socket.remotePort, PORT);
});
function fromOwner(req) {
  const own = Object.values(os.networkInterfaces()).flat().map((a) => a.address);
  return trusted(req.socket.uid, process.getuid(), req.headers["x-forwarded-for"], own);
}

// ---- Terminal: a tmux client attached to an existing session, over a WebSocket ----

const MAX_UNSENT = 1024 * 1024;
const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
server.on("upgrade", (req, socket, head) => upgrade(req, socket, head).catch(() => socket.destroy())); // a bad URL must not crash the server
async function upgrade(req, socket, head) {
  socket.on("error", () => socket.destroy()); // reset while tmux is asked below: unhandled, it would crash the server
  if (!allowed(req.headers, PORT) || !fromOwner(req)) return socket.destroy();
  const url = new URL(req.url, "http://x");
  const session = url.searchParams.get("session");
  if (url.pathname !== "/term" || !(await sessions()).some((s) => s.name === session)) return socket.destroy();
  wss.handleUpgrade(req, socket, head, (ws) => {
    const size = (v, d) => Math.min(Math.max(Number(v) || d, 10), 500);
    const term = pty.spawn("tmux", ["attach-session", "-t", `=${session}`], {
      name: "xterm-256color",
      cols: size(url.searchParams.get("cols"), 80),
      rows: size(url.searchParams.get("rows"), 24),
      cwd: os.homedir(),
      env: { ...process.env, TMUX: "", TERM: "xterm-256color" },
    });
    // a slow or gone phone: stop reading tmux until it catches up, or the output piles up in memory
    term.onData((d) => {
      if (ws.readyState !== ws.OPEN) return;
      ws.send(d, () => ws.bufferedAmount < MAX_UNSENT && term.resume());
      if (ws.bufferedAmount >= MAX_UNSENT) term.pause();
    });
    term.onExit(() => ws.close());
    ws.on("message", (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw) ?? {}; // "null" is valid JSON: reading .t from it would crash the server
      } catch {
        return;
      }
      if (msg.t === "in" && typeof msg.d === "string") term.write(msg.d);
      if (msg.t === "resize") {
        try {
          term.resize(size(msg.cols, 80), size(msg.rows, 24));
        } catch {} // tmux attach already exited (EBADF); the socket is closing
      }
    });
    ws.on("error", () => {}); // a bad or oversized message: the socket closes, and so does the client
    // a phone that drops off the network never closes its socket: no pong for 30-60 s ends it
    let alive = true;
    ws.on("pong", () => (alive = true));
    const beat = setInterval(() => (alive ? ((alive = false), ws.ping()) : ws.terminate()), 30000);
    ws.on("close", () => (clearInterval(beat), term.kill())); // detaches this client; the session keeps running
  });
}

server.listen(PORT, "127.0.0.1", () => console.log(`agent-console on http://127.0.0.1:${PORT}`));
