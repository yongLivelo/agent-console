// Which agent CLIs run on the PC and which sessions they hold, from what ps, tmux and the CLIs' own
// traces say. No I/O: server.js gathers the input. The answer decides which program is closed
// before a session is opened elsewhere or deleted.
import { cliTitle } from "./titles.js";

export const KINDS = { claude: ["claude_code", "Claude Code"], opencode: ["opencode", "OpenCode"], codex: ["codex", "Codex"], agy: ["agy", "Antigravity"] };

// The process table (`ps -eo pid=,ppid=,comm=`): children (ppid -> [{ pid, comm }]), comms (pid ->
// comm), parents (pid -> ppid), and tree(pid): it and every process under it.
export function psTable(ps) {
  const children = new Map();
  const comms = new Map();
  const parents = new Map();
  for (const line of ps.split("\n")) {
    const [pid, ppid, comm] = line.trim().split(/\s+/);
    if (!children.has(ppid)) children.set(ppid, []);
    children.get(ppid).push({ pid, comm });
    comms.set(pid, comm);
    parents.set(pid, ppid);
  }
  const tree = (pid) => [Number(pid), ...(children.get(pid) || []).flatMap((c) => tree(c.pid))];
  return { children, comms, parents, tree };
}

// tmux panes (server.js's list-panes format) running an agent CLI: { pane_id, workdir, session
// (@agent_session), saved_title, sent (@agent_sent, the last message from the phone), pane_title, kind
// (its command), cli (its pid), procs (it and the processes under it) }.
export function paneClis(panes, { children, comms, tree }) {
  // the CLI under a pane's shell, maybe behind a launcher (node, fish -c); a few levels deep is enough.
  // Never inside Neovim: the agents its chats start are not CLIs you typed into.
  const cliUnder = (pid, depth = 0) => {
    for (const c of children.get(pid) || []) {
      if (c.comm === "nvim") continue;
      if (Object.hasOwn(KINDS, c.comm)) return c;
      const found = depth < 3 && cliUnder(c.pid, depth + 1);
      if (found) return found;
    }
  };
  const once = new Set(); // grouped sessions list a pane once per session
  return panes
    .split("\n")
    .map((l) => l.split("\t"))
    .filter(([pane]) => /^%\d+$/.test(pane || "") && !once.has(pane) && once.add(pane))
    .flatMap(([pane_id, pid, workdir, session, saved_title, sent, ...title]) => {
      // the pane's own process is the CLI in a window the phone started (startCli)
      const cli = Object.hasOwn(KINDS, comms.get(pid)) ? { pid, comm: comms.get(pid) } : cliUnder(pid);
      // pane_title last: a title may hold a tab
      return cli ? [{ pane_id, workdir, session, saved_title, sent, pane_title: title.join("\t"), kind: cli.comm, cli: Number(cli.pid), procs: tree(cli.pid) }] : [];
    });
}

// Agent CLIs outside tmux (a plain terminal window): { kind, cli, procs }, as paneClis has them.
// Not under tmux, Neovim (its chats' agents) or another CLI (its own helpers).
export function outsideClis({ comms, parents, tree }) {
  const inside = (pid) => {
    for (let p = parents.get(pid); p && p !== "0"; p = parents.get(p)) if (comms.get(p) === "nvim" || comms.get(p)?.startsWith("tmux") || Object.hasOwn(KINDS, comms.get(p))) return true;
    return false;
  };
  return [...comms].filter(([pid, comm]) => Object.hasOwn(KINDS, comm) && !inside(pid)).map(([pid, comm]) => ({ kind: comm, cli: Number(pid), procs: tree(pid) }));
}

// OpenCode cuts a name over 40 characters in its pane title (2.6.7)
const openCodeName = (title) => (title.length > 40 ? title.slice(0, 37) + "…" : title);

// Which of these sessions ({ agent, sessionId, title }) run in these CLIs: sessionId -> { pane: the
// CLI view's id ("p12"), or null for a CLI outside tmux; pid: the CLI's process }. traces: pid -> {
// claude: its ~/.claude/sessions/<pid>.json, files: the paths it holds open }.
// The pane's @agent_session, set when the phone opened it, goes stale once you switch sessions in the
// CLI: Claude Code's own file, which follows /clear, comes first, and without the paths it holds open (a
// background task's output keeps the old session's id).
// shortcut: another CLI's label is still trusted after a switch; use its own traces first once one is
// known to follow the switch.
export function matchSessions(clis, sessions, traces, host) {
  const map = new Map();
  for (const p of clis) {
    const mine = sessions.filter((x) => x.agent === KINDS[p.kind][0]);
    const own = p.kind === "claude" && traces.get(p.cli)?.claude;
    let found = [];
    if (p.session && !own) found = [p.session];
    else {
      const text = p.procs.flatMap((pid) => [traces.get(pid)?.claude, ...((!own && traces.get(pid)?.files) || [])]).join("\n");
      found = mine.filter((x) => text.includes(x.sessionId)).map((x) => x.sessionId);
      const title = !found.length && p.kind === "opencode" && cliTitle(p.pane_title, "", KINDS.opencode, host);
      if (title) found = mine.filter((x) => openCodeName(x.title) === title).map((x) => x.sessionId);
    }
    for (const id of found) map.set(id, { pane: p.pane_id ? "p" + p.pane_id.slice(1) : null, pid: p.cli });
  }
  return map;
}
