// The real server.js on a free port, with its own home, state and runtime folders, stand-ins for tmux,
// workmux and ps first on its PATH, and fake Neovims that answer every call with their chat list.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const ROOT = path.join(import.meta.dirname, "..");
const skip = !fs.existsSync(path.join(ROOT, "node_modules")) && "run npm install first";
const PID = 4194999; // over Linux's highest pid: no real process has it
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ac-"));
const file = (name) => path.join(dir, name);
const servers = [];
let child, port;

const api = async (p, body) => {
  const res = await fetch(`http://127.0.0.1:${port}/api/${p}`, body && { method: "POST", body: JSON.stringify(body) });
  return res.json();
};
const listen = (server, where) => new Promise((r) => server.listen(where, r));

async function fakeNvim(pid, chats) {
  const { encode } = await import("@msgpack/msgpack");
  const server = net.createServer((s) => (s.on("error", () => {}), s.once("data", () => s.write(encode([1, 1, null, { pane: "", chats }])))));
  servers.push(server);
  await listen(server, file(`run/nvim.${pid}.0`));
}

before(async () => {
  if (skip) return;
  for (const d of ["bin", "home", "run", "state/agent-console"]) fs.mkdirSync(file(d), { recursive: true });
  const stub = (name, body) => fs.writeFileSync(file(`bin/${name}`), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  stub("ps", `echo "${PID} 1 claude"`);
  stub("workmux", `[ -e "${file("workmux-down")}" ] && exit 1\necho '{"agents":[{"pane_id":"%7","agent_kind":"claude","status":"waiting","workdir":"/p"}]}'`);
  stub("tmux", `echo "$*" >> "${file("tmux.log")}"
case "$1" in
  list-panes) printf '%%7\\t${PID}\\t/p\\t\\t\\ttopic\\n' ;;
  list-windows) sleep 0.5; printf 'main\\t1\\tsh\\t1\\n' ;;
  load-buffer) cat > /dev/null ;;
esac`);
  // nothing listens there: an alert sent by mistake stays on this machine
  fs.writeFileSync(file("state/agent-console/subscriptions.json"), JSON.stringify([{ endpoint: "https://127.0.0.1:1/known", keys: {} }]));
  await fakeNvim(11, []);
  await fakeNvim(22, [{ bufnr: 5, sessionId: "s1", working: false }]);
  const probe = net.createServer();
  await listen(probe, 0);
  port = probe.address().port;
  await new Promise((r) => probe.close(r));
  const env = { ...process.env, PORT: port, HOME: file("home"), XDG_STATE_HOME: file("state"), XDG_RUNTIME_DIR: file("run"), PATH: `${file("bin")}:${process.env.PATH}` };
  child = spawn(process.execPath, ["server.js"], { cwd: ROOT, env, stdio: ["ignore", "pipe", "inherit"] });
  await once(child.stdout, "data"); // it listens
});

after(async () => {
  if (child && child.exitCode === null) {
    child.kill();
    await once(child, "exit");
  }
  for (const s of servers) s.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a session open in another Neovim is neither opened nor deleted", { skip }, async () => {
  const session = { agent: "claude_code", sessionId: "s1" };
  for (const [path, body] of [["open", session], ["delete", session], ["open", { ...session, where: "terminal", close: true }]])
    assert.deepEqual(await api(`nvim/11/${path}`, body), { result: "other_nvim", chat: "22-5" });
  assert.notEqual((await api("nvim/22/delete", session)).result, "other_nvim"); // its own Neovim may
});

test("a message to a CLI that waits for an answer is pasted only when sent anyway", { skip }, async () => {
  const pasted = () => /paste-buffer|send-keys/.test(fs.readFileSync(file("tmux.log"), "utf8"));
  assert.deepEqual(await api("pane/p7/send", { text: "no, don't" }), { result: "waiting" });
  assert.equal(pasted(), false);
  assert.deepEqual(await api("pane/p7/send", { text: "no, don't", anyway: true }), { result: "ok" });
  assert.equal(pasted(), true);
});

test("a failed workmux call keeps the last statuses", { skip }, async () => {
  assert.equal((await api("pane/p7")).status, "waiting");
  fs.writeFileSync(file("workmux-down"), "");
  assert.equal((await api("pane/p7")).status, "waiting");
});

test("a chat whose Neovim quit is closed, not unreachable", { skip }, async () => {
  assert.deepEqual(await api("chat/33-1"), { error: "Neovim closed" });
});

test("the phone can ask whether its push subscription is still known", { skip }, async () => {
  assert.deepEqual(await api("push/known", { endpoint: "https://127.0.0.1:1/known" }), { known: true });
  assert.deepEqual(await api("push/known", { endpoint: "https://127.0.0.1:1/lost" }), { known: false });
});

test("a connection reset while a terminal opens doesn't stop the server", { skip }, async () => {
  const s = net.connect(port, "127.0.0.1");
  s.write(`GET /term?session=main HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`);
  await new Promise((r) => setTimeout(r, 200)); // tmux takes 0.5 s to list its sessions
  s.resetAndDestroy();
  await new Promise((r) => setTimeout(r, 600));
  assert.equal(child.exitCode, null);
  assert.deepEqual(await api("push/known", { endpoint: "" }), { known: false });
});
