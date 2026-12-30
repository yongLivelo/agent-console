// Which alerts a new look at the agents calls for: an agent that starts waiting needs you, one that
// goes from working or waiting to done has finished; not a chat that began to wait with no turn
// running (a background subagent's approval: idle). last (id -> { status, idle, seen }) remembers each
// agent's status; an agent gone for a minute is forgotten: tmux reuses pane ids after a restart, and
// a new agent must not inherit an old one's status. Not sooner: a busy Neovim misses a check now and
// then, and its chats must keep their status across it.
// sent (key -> time) drops the same alert again within REPEAT_MS: a check that lands between two
// parts of a question (or on a flicker) would buzz the phone twice. A Neovim's open popup makes each
// of its busy chats wait, so "needs you" is keyed by the Neovim, not the chat.
// A dropped "needs you" is only late: the agent stays "working" here, so it alerts after REPEAT_MS if
// it still waits. Not when another chat was already waiting on the same popup: that one stands for it.
const REPEAT_MS = 20000;
const alertKey = (a, kind) => `${kind === "waiting" && a.kind === "nvim" ? "nvim " + String(a.id).split("-")[0] : a.id} ${kind}`;

export function alertsFor(last, list, now, sent = new Map()) {
  const alerts = [];
  for (const a of list) {
    const { status: prev, idle } = last.get(a.id) ?? {};
    const kind =
      a.status === "waiting" && prev && prev !== "waiting" ? "waiting" : a.status === "done" && !idle && (prev === "working" || prev === "waiting") ? "done" : null;
    const key = kind && alertKey(a, kind);
    const repeat = kind && now - (sent.get(key) ?? -Infinity) < REPEAT_MS;
    if (kind && !repeat) {
      alerts.push({ agent: a, kind });
      sent.set(key, now);
    }
    const late =
      repeat && kind === "waiting" && !list.some((b) => b !== a && b.status === "waiting" && last.get(b.id)?.status === "waiting" && alertKey(b, kind) === key);
    last.set(a.id, { status: late ? "working" : a.status, idle: a.working === false && (prev === "done" || idle === true), seen: now });
  }
  for (const [id, { seen }] of last) if (now - seen > 60000) last.delete(id);
  for (const [key, at] of sent) if (now - at >= REPEAT_MS) sent.delete(key);
  return alerts;
}
