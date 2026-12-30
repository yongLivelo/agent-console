// Agent Console client. Views, by URL hash: #agents (running agents and a Neovim's sessions),
// #chat/<pid>-<bufnr> (a Neovim chat), #chat/p<pane> (an agent CLI in tmux), #term (the tmux
// session). esc() and md() are in md.js, the mic button in mic.js.
const view = document.getElementById("view");
const tabs = document.getElementById("tabs");
const base = (p) => String(p || "").replace(/\/+$/, "").split("/").pop();
const clamp = (n, lo, hi) => Math.min(Math.max(n, lo), hi);
const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

// An open app keeps its code until reloaded: when the server restarts with a new version (its build
// id changes), reload so the phone never runs old code against the new server. Drafts are saved.
let build;
let read = {}; // the last one, { p, tag, data }: an open chat is asked for every 1.5 s, and sent only when something changed
async function api(p, body, id) {
  // X-Id: Chrome sends a POST again by itself when the connection breaks before the answer; the server runs the copy only once.
  // id: a message's own, kept when it is sent again (see composer())
  const had = body === undefined && read.p === p && read;
  const opts = body === undefined ? { headers: had ? { "If-None-Match": had.tag } : {} } : { method: "POST", headers: { "Content-Type": "application/json", "X-Id": id || crypto.randomUUID() }, body: JSON.stringify(body) };
  // reads and messages end after 25 s (a PC gone to sleep never answers; a hung tmux makes the server take 20 s);
  // actions have no limit: opening a project can take 50 s
  if (body === undefined || id) opts.signal = AbortSignal.timeout(25000);
  const lost = () => Promise.reject(new DOMException("Desktop unreachable", "NetworkError"));
  const res = await fetch("/api/" + p, opts).catch(lost);
  const b = res.headers.get("X-Build");
  if (b && build && b !== build) location.reload();
  build ||= b;
  if (res.status === 304) return had.data;
  const data = await res.json().catch(() => res.ok && lost()); // it broke off halfway
  if (!res.ok) throw new Error(data?.error || "Agent Console isn't running on the PC"); // without a reason, it is Tailscale's answer
  if (body === undefined) read = { p, tag: res.headers.get("ETag"), data };
  return data;
}

// The phone's storage, which can be blocked or full
const saved = (key) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const save = (key, value) => {
  try {
    value ? localStorage.setItem(key, value) : localStorage.removeItem(key);
  } catch {}
};

// The current view's refresh: one at a time (a slow desktop must not pile up requests ahead of your
// taps), paused while the app is in the background.
let timer;
function poll(fn, ms) {
  clearInterval(timer);
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await fn();
    } finally {
      running = false;
    }
  };
  tick();
  timer = setInterval(() => document.visibilityState === "visible" && tick(), ms);
}

const ICONS = {
  back: '<path d="M15 18l-6-6 6-6"/>',
  term: '<path d="M4 17l6-5-6-5M12 19h8"/>',
  send: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
  inbox: '<path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
  keyboard: '<rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  mic: '<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v4"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/>',
  more: '<circle cx="12" cy="5" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="12" cy="19" r="1"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 11v6M14 11v6"/>',
};
const icon = (name) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;

const BADGES = { claude_code: ["CC", "var(--orange)"], opencode: ["OC", "var(--cyan)"], codex: ["CX", "var(--magenta)"], agy: ["AG", "var(--teal)"] };
const badge = (adapter, agent) => BADGES[adapter] || [String(agent || "?").slice(0, 2).toUpperCase(), "var(--fg)"];
const STATUS = { waiting: ["Needs you", "var(--yellow)"], working: ["Working", "var(--blue)"], done: ["Done", "var(--green)"] };

// Short messages over the bottom of the screen; they go after 4 s. action: { label, run }.
function toast(text, { error = false, action } = {}) {
  const box = document.getElementById("toasts");
  const t = document.createElement("div");
  t.className = "toast" + (error ? " error" : "");
  t.setAttribute("role", error ? "alert" : "status");
  t.innerHTML = `<span>${esc(text)}</span>`;
  if (action) {
    const b = document.createElement("button");
    b.className = "toast-action";
    b.textContent = action.label;
    b.onclick = () => (t.remove(), action.run());
    t.append(b);
  }
  box.append(t);
  setTimeout(() => t.classList.add("leaving"), action ? 6000 : 4000);
  setTimeout(() => t.remove(), action ? 6300 : 4300);
}

// A bottom sheet over the screen (a modal <dialog>: Back, Esc or a tap outside closes it). Each
// action is a full-width button that closes the sheet and runs; Cancel is always last.
// actions: [{ label, kind: "primary" | "danger", run, data }]; onOpen(dialog) wires up body.
function sheet({ title, text, body = "", actions, onOpen }) {
  const d = document.createElement("dialog");
  d.className = "sheet";
  d.setAttribute("aria-label", title);
  d.innerHTML = `<h2 tabindex="-1" autofocus>${esc(title)}</h2>${text ? `<p>${esc(text)}</p>` : ""}${body}<div class="sheet-actions"></div>`;
  const box = d.querySelector(".sheet-actions");
  for (const a of [...actions, { label: "Cancel", run() {} }]) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "btn" + (a.kind ? " " + a.kind : "");
    b.textContent = a.label;
    if (a.data) Object.assign(b.dataset, a.data);
    b.onclick = () => (d.close(), a.run());
    box.append(b);
  }
  d.addEventListener("close", () => d.remove());
  d.addEventListener("click", (e) => e.target === d && d.close()); // the backdrop
  document.body.append(d);
  onOpen?.(d);
  d.showModal();
}

// Confirm, then tmux kill-session (the bins in the Terminal tab and next to the Neovim picker)
function killSheet(name, done) {
  sheet({
    title: `Kill ${name}?`,
    text: "Closes the tmux session and every window in it, on the desktop too: Neovims, agent CLIs (a turn in progress stops) and shells. Unsaved files in its Neovims are lost.",
    actions: [
      {
        label: "Kill the session",
        kind: "danger",
        run: () =>
          api("tmux/kill", { session: name })
            .then(() => (toast(`Killed ${name}`), done()))
            .catch((e) => toast(e.message, { error: true })),
      },
    ],
  });
}

// agents send UTC times; today's show the time, older ones the date too
function when(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return "";
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString([], { month: "short", day: "numeric" })} ${time}`;
}

// ---- Agents ----

// One tab: the agents running now (every Neovim chat and CLI), then the sessions of one Neovim's
// project (sessionsSection), which also starts new ones.
function agentsView() {
  view.innerHTML = `
    <header class="head">
      <h1>Agents</h1>
      <span class="pill" id="conn"><span class="dot pulse"></span><span id="conn-text">Connecting</span></span>
      <button class="btn primary new-btn" id="new" disabled>${icon("plus")}New</button>
    </header>
    <div class="list" id="list">
      <div id="alerts"></div>
      <div class="term-head" id="live-filter" hidden><label class="sr-only" for="live-cwd">Show the agents of</label><select id="live-cwd"></select></div>
      <div class="stack" id="live" aria-busy="true">${'<div class="row skel"></div>'.repeat(3)}</div>
      <div class="section-head"><h2 class="group">Sessions</h2>
        <button class="icon-btn" id="refresh" aria-label="Refresh the sessions">${icon("refresh")}</button></div>
      <div class="term-head"><label class="sr-only" for="nvim">Neovim</label><select id="nvim" disabled><option>Looking for Neovim…</option></select>
        <button class="icon-btn" id="kill-nvim" aria-label="Kill this Neovim's tmux session" disabled>${icon("trash")}</button>
        <button class="btn icon-label" id="open-proj">${icon("folder")}Open project</button></div>
      <div class="stack" id="rows" aria-busy="true">${'<div class="row skel"></div>'.repeat(3)}</div>
    </div>`;
  alertsCard();
  const { chatSheet } = sessionsSection();
  let live = [];
  const filterSel = document.getElementById("live-cwd");
  filterSel.onchange = () => ((liveCwd = filterSel.value), draw());
  // The running list, of one project when the filter picks one (shown once agents run in two)
  function draw() {
    const rows = document.getElementById("live");
    if (!rows) return;
    const cwds = [...new Set(live.map((a) => a.cwd))].sort((a, b) => base(a).localeCompare(base(b)));
    if (!cwds.includes(liveCwd)) liveCwd = "";
    const opts =
      `<option value="">All projects · ${live.length}</option>` +
      cwds.map((c) => `<option value="${esc(c)}"${c === liveCwd ? " selected" : ""}>${esc(base(c))} · ${live.filter((a) => a.cwd === c).length}</option>`).join("");
    // rebuilt only when it changes: a rebuild every poll would close it while you pick
    if (filterSel.dataset.opts !== opts) (filterSel.innerHTML = filterSel.dataset.opts = opts);
    document.getElementById("live-filter").hidden = cwds.length < 2;
    const list = liveCwd ? live.filter((a) => a.cwd === liveCwd) : live;
    const row = (a) => {
      const [code, color] = badge(a.adapter, a.agent);
      const [label, scolor, chip] = notSent(a) ? ["Not sent", "var(--red)", "unsent"] : [...STATUS[a.status], a.status];
      const name = a.title || "New session";
      const link = `<a class="row${a.kind === "nvim" ? " has-more" : ""}" href="#chat/${esc(a.id)}" style="--status:${scolor}">
        <span class="badge" style="color:${color}">${esc(code)}</span>
        <span class="body"><span class="name">${esc(name)}</span>
        <span class="meta">${esc(base(a.cwd))} · ${esc(a.agent)} · ${a.kind === "cli" ? "CLI" : "Neovim"}</span></span>
        <span class="chip ${chip}">${label}</span></a>`;
      // a Neovim chat's actions (open, close, delete); a CLI's are in its session below
      return a.kind === "nvim"
        ? `<div class="row-wrap">${link}<button type="button" class="icon-btn more" data-id="${esc(a.id)}" aria-label="Actions for ${esc(name)}">${icon("more")}</button></div>`
        : link;
    };
    const group = (status) => {
      const items = list.filter((a) => a.status === status);
      const [label, color] = STATUS[status];
      return items.length ? `<h2 class="group" style="color:${color}">${label} · ${items.length}</h2>${items.map(row).join("")}` : "";
    };
    rows.innerHTML = list.length
      ? group("waiting") + group("working") + group("done")
      : `<div class="empty">${icon("inbox")}<p>No agents running.</p><p class="hint">Start one with <b>New</b>, open a session below, or start claude, opencode, codex or agy in tmux.</p></div>`;
    rows.querySelectorAll(".more").forEach((b) => (b.onclick = () => chatSheet(live.find((a) => a.id === b.dataset.id))));
  }
  poll(async () => {
    if (!document.getElementById("live")) return;
    const conn = document.getElementById("conn");
    try {
      live = await api("agents");
      conn.className = "pill ok";
      document.getElementById("conn-text").textContent = "Desktop";
      document.getElementById("live").removeAttribute("aria-busy");
      draw();
    } catch {
      conn.className = "pill off";
      document.getElementById("conn-text").textContent = "Offline";
    }
  }, 3000);
}

async function alertsCard() {
  const box = document.getElementById("alerts");
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) return;
  const reg = await navigator.serviceWorker.ready;
  const old = Notification.permission === "granted" && (await reg.pushManager.getSubscription());
  if (old) {
    // the server may have lost it (its state files deleted): alerts are off then, start over
    const { known } = await api("push/known", { endpoint: old.endpoint }).catch(() => ({ known: true })); // offline: can't tell
    if (known) return;
    await old.unsubscribe().catch(() => {});
  }
  if (!document.body.contains(box)) return;
  box.innerHTML = `<div class="card">${icon("bell")}<div><b>Phone alerts</b><p>Get a notification when an agent needs you or finishes.</p></div>
    <button class="btn primary" id="alerts-on">Turn on</button></div>`;
  document.getElementById("alerts-on").onclick = async () => {
    try {
      if ((await Notification.requestPermission()) !== "granted") throw new Error("Notifications are blocked: allow them for this site in Chrome's settings");
      const { key } = await api("push/key");
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      // refused (its test alert failed): drop it here too, or the card stays hidden and you can't retry
      await api("push/subscribe", sub.toJSON()).catch(async (e) => (await sub.unsubscribe().catch(() => {}), Promise.reject(e)));
      box.innerHTML = "";
      toast("Phone alerts are on");
    } catch (e) {
      toast(e.message, { error: true });
    }
  };
}

// ---- The message box (Neovim chats and CLI agents) ----

// A message Send was tapped for is saved ({ id, text }) until its agent is known to have it: the answer can get lost, or the app be
// closed before it comes. Sent again it keeps its id, so the agent gets it once; each agent tells the last id it got (sent).
const asking = new Set(); // the ids whose answer may still come
const lastSent = (agent) => JSON.parse(saved("sending:" + agent));
const notSent = (a) => {
  const last = lastSent(a.id);
  return last && last.id !== a.sent && !asking.has(last.id);
};

// A textarea that grows, plus menus for what a trigger at the start of a word offers:
// "/" the agent's commands, "@" files and folders, "\" CodeCompanion's commands (Neovim chats).
// sources: { "/": async (q) => [{ name, description }], "@": …, "\\": … }; pick(trigger, item)
// returns the text that replaces the trigger and what was typed after it. onSend(text, message id) returns
// false when you chose not to send it after all: the text stays in the box. id: the agent the unsent text is saved for.
// folder(): the agent's, a word the mic should know. Its settle(sent) is for the agent's poll.
function composer(form, { id, sources, pick, onSend, folder }) {
  const box = form.querySelector("textarea");
  const btn = form.querySelector(".send");
  const note = form.querySelector(".unsent");
  const menu = form.querySelector(".suggest");
  const grow = () => {
    box.style.height = "auto";
    box.style.height = box.scrollHeight + box.offsetHeight - box.clientHeight + "px"; // + its borders
  };
  let token = null;
  let seq = 0;
  const hide = () => ((menu.hidden = true), (token = null));
  async function update() {
    grow();
    const before = box.value.slice(0, box.selectionStart);
    const m = /(?:^|\s)([/@\\])([^\s]*)$/.exec(before);
    if (!m || !sources[m[1]]) return hide();
    const mine = ++seq;
    token = { trigger: m[1], query: m[2], start: before.length - m[2].length - 1 };
    if (m[1] === "@") await new Promise((r) => setTimeout(r, 200)); // each search reads the whole folder: not one per key of a quick word
    if (mine !== seq || !token) return;
    let items = [];
    try {
      items = await sources[m[1]](m[2]);
    } catch {}
    if (mine !== seq || !token) return;
    if (!items.length) return hide();
    menu.innerHTML = items
      .slice(0, 50)
      .map((it, i) => `<li role="option"><button type="button" data-i="${i}"><span class="s-name">${esc(token.trigger + it.name)}</span>${it.description ? `<span class="s-desc">${esc(it.description)}</span>` : ""}</button></li>`)
      .join("");
    menu.hidden = false;
    menu.scrollTop = 0;
    menu.querySelectorAll("button").forEach((b) => {
      b.onpointerdown = (e) => e.preventDefault(); // keep the keyboard up
      b.onclick = async () => {
        const t = token;
        hide();
        const insert = await pick(t.trigger, items[b.dataset.i]);
        const end = t.start + 1 + t.query.length;
        box.value = box.value.slice(0, t.start) + insert + box.value.slice(end);
        box.selectionStart = box.selectionEnd = t.start + insert.length;
        box.focus();
        box.dispatchEvent(new Event("input"));
      };
    });
  }
  box.addEventListener("input", update);
  box.addEventListener("click", update);
  box.addEventListener("blur", () => setTimeout(hide, 150));
  form.querySelectorAll("[data-insert]").forEach((b) => {
    b.onpointerdown = (e) => e.preventDefault();
    b.onclick = () => {
      const at = box.selectionStart;
      const pad = at > 0 && !/\s/.test(box.value[at - 1]) ? " " : "";
      box.value = box.value.slice(0, at) + pad + b.dataset.insert + box.value.slice(box.selectionEnd);
      box.selectionStart = box.selectionEnd = at + pad.length + 1;
      box.focus();
      box.dispatchEvent(new Event("input"));
    };
  });
  const show = (busy, text = "") => {
    btn.classList.toggle("busy", busy);
    note.hidden = !text;
    if (note.textContent !== text) note.textContent = text; // it is read out at each change
  };
  const UNKNOWN = "No answer yet: this may not be sent";
  let last = lastSent(id);
  const keep = (message) => ((last = message), save("sending:" + id, message && JSON.stringify(message)));
  const arrived = () => {
    const { id, text } = last;
    asking.delete(id);
    keep(null);
    show(false);
    if (box.value.startsWith(text)) box.value = box.value.slice(text.length); // keep what was typed meanwhile
    box.dispatchEvent(new Event("input"));
  };
  // sent: the id of the last message the agent got. Until it tells, Send stays busy: changed, the text would go in as another message
  const settle = (sent) => {
    if (!last) return;
    if (last.id === sent) arrived();
    else if (!asking.has(last.id)) show(false, "Not sent: tap Send to try again");
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (!box.value.trim() || btn.disabled || btn.classList.contains("busy")) return; // busy: a double tap
    micOff(); // first: it writes the words it held back while you typed
    const text = box.value.trim();
    hide();
    const message = { id: last?.text.trim() === text ? last.id : crypto.randomUUID(), text: box.value };
    keep(message);
    asking.add(message.id);
    show(true);
    try {
      const sent = await onSend(text, message.id);
      if (!asking.has(message.id)) return; // the poll told first, here or in a later visit to the chat
      if (sent !== false) return arrived();
      keep(null);
      show(false);
    } catch (e) {
      if (!asking.has(message.id)) return;
      show(true, UNKNOWN);
      if (!form.isConnected) toast("Not sent yet: " + e.message, { error: true });
      else if (e.name !== "NetworkError") toast(e.message, { error: true }); // the note says that one
    } finally {
      asking.delete(message.id);
    }
  };
  grow();
  box.value = saved("draft:" + id) || "";
  box.dispatchEvent(new Event("input"));
  if (last) show(true, asking.has(last.id) ? "" : UNKNOWN);
  box.addEventListener("input", () => {
    save("draft:" + id, box.value);
    if (last && !box.value.trim() && !asking.has(last.id)) keep(null), show(false); // you gave it up
  });
  micButton(form, box, folder);
  return { box, settle };
}

const micHtml = (what) => `<button type="button" class="mic" aria-label="Speak your ${what}" aria-pressed="false">${icon("mic")}${icon("stop")}</button>`;
const composerHtml = (triggers) => `
    <form class="composer" id="form">
      <ul class="suggest" role="listbox" aria-label="Suggestions" hidden></ul>
      <p class="unsent" id="unsent" role="alert" hidden></p>
      <div class="triggers">${triggers.map(([t, label]) => `<button type="button" class="trig" data-insert="${esc(t)}" aria-label="${label}">${esc(t)}</button>`).join("")}<span class="mic-state" role="status"></span></div>
      <div class="input-row">
        <label for="prompt" class="sr-only">Message</label>
        <textarea id="prompt" rows="1" placeholder="Message the agent…" enterkeyhint="enter"></textarea>
        ${micHtml("message")}
        <button class="send" id="send" aria-label="Send">${icon("send")}</button>
      </div>
    </form>`;

const fileItems = (paths) => paths.map((p) => ({ name: p }));
// a markdown link can't hold a bare space or bracket: such paths go in <>, as in Neovim
const fileLink = (p) => `[@${p}](${/[\s()<>]/.test(p) ? `<${p}>` : p}) `;

// ---- A Neovim chat ----

const statusBar = `<div class="status" id="status" hidden><span class="status-text"><span class="dots" aria-hidden="true"><i></i><i></i><i></i></span><span id="status-text"></span></span><button class="btn" id="answer" hidden>Answer</button><button class="btn danger" id="stop" hidden>Stop</button></div>`;

function chatHead() {
  return `<header class="chat-head">
      <a class="icon-btn" href="#agents" aria-label="Back to agents">${icon("back")}</a>
      <div class="t"><h1 id="title">…</h1><div class="a" id="agent"></div></div>
      <button class="icon-btn" id="to-term" aria-label="Open in the Terminal tab">${icon("term")}</button>
    </header>`;
}

function chatView(id) {
  askShown = null; // a fresh view has an empty card
  view.innerHTML = `${chatHead()}
    <div class="msgs" id="msgs" aria-live="polite"><div class="msg llm skel"></div><div class="msg user skel"></div></div>
    <section class="ask" id="ask" aria-live="assertive" hidden></section>
    <div class="queued" id="queued" aria-live="polite" hidden></div>
    ${statusBar}
    ${composerHtml([["/", "Agent commands"], ["@", "Files"], ["\\", "Neovim commands"]])}`;
  const page = view.firstElementChild;
  const here = () => view.firstElementChild === page;
  const msgs = document.getElementById("msgs");
  let commands = null;
  let cwd = "";
  const back = "back:" + id; // saved: what Stop gave back. It is still in Neovim's prompt, until the next message, also after leaving
  // kept once the agent's are in: a new chat's arrive a few seconds after it connects
  const loadCommands = async () => {
    const c = commands || (await api(`chat/${id}/commands`));
    if (c.agent.length) commands = c;
    return c;
  };
  const filter = (list, q) => list.filter((c) => c.name.toLowerCase().includes(q.toLowerCase()));
  const folder = () => base(cwd);
  const { box, settle } = composer(document.getElementById("form"), {
    id,
    folder,
    sources: {
      "/": async (q) => filter((await loadCommands()).agent, q),
      "\\": async (q) => filter((await loadCommands()).neovim, q),
      "@": async (q) => fileItems(await api(`chat/${id}/files?q=${encodeURIComponent(q)}`)),
    },
    async pick(trigger, item) {
      if (trigger === "/") return `/${item.name} `;
      if (trigger === "@") return fileLink(item.name);
      // "\": runs in Neovim; text it adds comes back here, a picker it opens is finished there
      try {
        const r = await api(`chat/${id}/slash`, { name: item.name });
        if (r.result !== "ok") throw new Error(r.result === "gone" ? "This chat was closed in Neovim" : `\\${item.name} is not available`);
        if (r.waiting) toast(`\\${item.name} is waiting in Neovim`, { action: { label: "Finish it", run: () => openInTerminal(`chat/${id}/focus`) } });
        else if (!r.text && !r.card) toast(`Ran \\${item.name}`); // a card shows by itself
        return r.text ? r.text + " " : "";
      } catch (e) {
        toast(e.message, { error: true });
        return "";
      }
    },
    async onSend(text, message) {
      const { result } = await api(`chat/${id}/send`, { text, back: saved(back) }, message);
      if (["ok", "queued"].includes(result)) save(back, "");
      if (result === "queued") return toast("Queued: it's sent when the agent finishes");
      if (result === "ok") return;
      const why = { busy: "The agent is running tools: send again in a moment", loading: "Wait until the session has loaded", gone: "This chat was closed in Neovim", refused: "CodeCompanion didn't take it: Neovim may say why" };
      throw new Error(why[result] || result);
    },
  });
  let last = null; // not "": an empty chat must replace the loading placeholders too
  let count = 0;
  let failing = false;
  poll(async () => {
    if (!here()) return;
    try {
      const c = await api("chat/" + id);
      if (!here()) return; // left meanwhile
      cwd = c.cwd;
      const [, color] = badge(c.adapter, c.agent);
      document.getElementById("title").textContent = c.title || "New session";
      Object.assign(document.getElementById("agent"), { textContent: `${c.agent} · ${base(c.cwd)}`, style: `color:${color}` });
      showStatus(c);
      settle(c.sent);
      showAsk(id, c.popup, folder);
      if (c.popup) document.getElementById("answer").hidden = true; // the card is the answer
      // while it works, a message is queued (as in Neovim) and shown over the message box
      box.placeholder = c.working ? "Queue a message for when it finishes…" : "Message the agent…";
      const queued = document.getElementById("queued");
      queued.hidden = !c.queued;
      const texts = JSON.stringify(c.queued);
      if (c.queued && queued.dataset.text !== texts) {
        queued.dataset.text = texts;
        const list = [].concat(c.queued); // a server not restarted since this page changed sends one text
        const count = list.length > 1 ? `${list.length} queued` : "Queued";
        queued.innerHTML = `<span class="queued-label">${count}, sent when ${esc(c.agent)} finishes</span>${list.map((q) => `<span class="queued-text">${esc(q)}</span>`).join("")}`;
      }
      const shown = c.messages.filter((m) => m.text);
      const lost = c.down && shown.at(-1)?.role === "user" ? `<p class="unsent">${esc(c.agent)} isn't running and didn't answer this: send it again</p>` : "";
      const html =
        shown
          .map((m) => (m.role === "user" ? `<div class="msg user">${esc(m.text)}</div>` : `<div class="msg llm"><span class="who" style="color:${color}">${esc(c.agent)}</span>${md(m.text)}</div>`))
          .join("") + lost || (c.loading ? `<div class="empty"><span class="dots" aria-hidden="true"><i></i><i></i><i></i></span><p>Loading the session…</p></div>` : "");
      if (html !== last) {
        const atBottom = msgs.scrollHeight - msgs.scrollTop - msgs.clientHeight < 80;
        msgs.querySelector(".enter")?.classList.remove("enter");
        patch(msgs, html || `<div class="empty">${icon("inbox")}<p>No messages yet.</p></div>`);
        if (last && shown.length > count) msgs.lastElementChild?.classList.add("enter");
        if (atBottom || !last) msgs.scrollTop = msgs.scrollHeight;
        last = html;
        count = shown.length;
      }
      failing = false;
    } catch (e) {
      if (!here()) return;
      if (!failing) toast(["chat closed", "Neovim closed"].includes(e.message) ? "This chat was closed in Neovim" : "Desktop unreachable", { error: true });
      failing = true;
    }
  }, 1500);
  // {}: a body makes api() POST, which the server wants for actions
  document.getElementById("stop").onclick = () =>
    api(`chat/${id}/stop`, {})
      .then(({ result, queued }) => {
        if (queued) {
          save(back, queued);
          box.value = box.value ? `${queued}\n\n${box.value}` : queued;
          box.dispatchEvent(new Event("input"));
        }
        toast(result !== "ok" ? "This chat was closed in Neovim" : queued ? "Stopped: what was queued is in the message box again" : "Stopped", { error: result !== "ok" });
      })
      .catch((e) => toast(e.message, { error: true }));
  document.getElementById("to-term").onclick = () => openInTerminal(`chat/${id}/focus`);
  // the popup's card answers it here. Without one, look again (the popup may have just opened);
  // the terminal only on request: it can't be answered here (not a vim.ui popup)
  document.getElementById("answer").onclick = async () => {
    const ask = document.getElementById("ask");
    if (ask.hidden) {
      try {
        const c = await api("chat/" + id);
        showStatus(c);
        showAsk(id, c.popup, folder);
      } catch {}
    }
    if (!ask.hidden) return ask.querySelector("button, textarea")?.focus();
    toast("Nothing to answer here: it's waiting in Neovim", { action: { label: "Open terminal", run: () => openInTerminal(`chat/${id}/focus`) } });
  };
}

// Draw html in el, keeping the elements that didn't change: text selected in them, and code and tables
// scrolled sideways, survive the agent writing on. A growing answer keeps its finished blocks.
function patch(el, html) {
  const template = document.createElement("template");
  template.innerHTML = html;
  const next = [...template.content.childNodes];
  // only the last messages are sent: drop those that left at the top, or every one would differ. Two in
  // a row must match: the same question ("continue") can come again and again
  const first = [...el.children].findIndex((c) => c.isEqualNode(next[0]) && c.nextSibling?.isEqualNode(next[1]));
  for (let i = 0; i < first; i++) el.firstElementChild.remove();
  next.forEach((n, i) => {
    const old = el.childNodes[i];
    if (!old) el.append(n);
    else if (old.isEqualNode(n)) return;
    else if (old.className === "msg llm" && n.className === "msg llm") patch(old, n.innerHTML);
    else old.replaceWith(n);
  });
  while (el.childNodes.length > next.length) el.lastChild.remove();
}

// Neovim's open popup (an approval, an agent's question, a choice) as a card over the message box:
// a button per choice, or a text box. Redrawn only when another popup opens, so typing survives polls.
let askShown = null;
function showAsk(id, p, folder) {
  const ask = document.getElementById("ask");
  const key = p ? `${id}:${p.id}` : null;
  if (key === askShown) return;
  if (ask.querySelector(".mic")) micOff(); // it wrote into this card
  if (askShown) save("draft:" + askShown, "");
  askShown = key;
  ask.hidden = !p;
  if (!p) return (ask.innerHTML = "");
  // a long question comes in full in p.question; p.prompt is then only its cut-off start
  const title = p.question ? "Question" : p.prompt.replace(/[\s:]+$/, "");
  const question = p.question ? `<p class="ask-q">${esc(p.question)}</p>` : "";
  // codecompanion-agents writes "label  — description", and an approval "Accept  (g2)": the Neovim
  // key is no use here
  const choice = (c) => {
    const [name, ...desc] = c.label.replace(/ {2}\([^()]+\)$/, "").split("  — ");
    return `<button type="button" class="choice" data-index="${c.index}"><span class="s-name">${esc(name)}</span>${desc.length ? `<span class="s-desc">${esc(desc.join("  — "))}</span>` : ""}</button>`;
  };
  const body =
    p.kind === "select"
      ? `<div class="ask-choices">${p.choices.map(choice).join("")}</div>`
      : `<div class="input-row"><label class="sr-only" for="ask-text">Your answer</label><textarea id="ask-text" rows="2" placeholder="Your answer…"></textarea>${micHtml("answer")}</div>`;
  ask.innerHTML = `<div class="ask-head"><span class="ask-dot" aria-hidden="true"></span><h2>${esc(title)}</h2></div>
    ${question}${body}
    <div class="ask-actions"><span class="mic-state" role="status"></span><button type="button" class="btn" data-cancel>Cancel</button>${p.kind === "input" ? '<button type="button" class="btn primary" data-send>Send</button>' : ""}</div>`;
  const answer = async (btn, body) => {
    ask.querySelectorAll("button").forEach((b) => (b.disabled = true));
    btn.classList.add("busy");
    try {
      const { result } = await api(`chat/${id}/answer`, { popup: p.id, ...body });
      if (result === "stale") toast("Already answered in Neovim");
      else if (result !== "ok") throw new Error("Neovim refused that answer");
      ask.hidden = true; // the next poll shows the following question, if any
    } catch (e) {
      toast(e.message, { error: true });
      ask.querySelectorAll("button").forEach((b) => (b.disabled = false));
    } finally {
      btn.classList.remove("busy");
    }
  };
  ask.querySelectorAll(".choice").forEach((b) => (b.onclick = () => answer(b, { index: Number(b.dataset.index) })));
  const box = ask.querySelector("textarea");
  ask.querySelector("[data-cancel]").onclick = (e) => (box && micOff(), answer(e.currentTarget, {}));
  if (!box) return;
  box.value = saved("draft:" + key) || p.default || "";
  box.oninput = () => save("draft:" + key, box.value);
  micButton(ask, box, folder);
  const send = ask.querySelector("[data-send]");
  send.onclick = () => (micOff(), answer(send, { text: box.value })); // off first, as in composer()
}

// The bar over the message box: working (Stop) or waiting on you (Answer).
function showStatus(c) {
  const bar = document.getElementById("status");
  bar.hidden = c.status === "done";
  bar.className = "status " + c.status;
  document.getElementById("status-text").textContent = c.status === "waiting" ? `${c.agent} needs you` : `${c.agent} is working`;
  document.getElementById("answer").hidden = c.status !== "waiting";
  document.getElementById("stop").hidden = c.status !== "working";
}

async function openInTerminal(focusPath) {
  try {
    const { session } = await api(focusPath, {});
    termSession = session;
    location.hash = "#term";
  } catch (e) {
    toast(e.message, { error: true });
  }
}

// ---- Sessions (one Neovim's project, as <leader>as lists them) ----

// What a { result } from the sessions API means, when it isn't "ok"
const RESULTS = {
  nvim_stays: "Neovim didn't quit: close it on the desktop",
  no_plugin: "codecompanion-agents.nvim isn't loaded in that Neovim",
  unknown_project: "sesh doesn't list that project anymore",
  plugin_changed: "codecompanion-agents.nvim changed: agent-console's sessions need an update",
  unknown_agent: "That agent isn't set up in Neovim",
  failed: "Couldn't open that session",
  occupied: "That Neovim's chat is busy",
  no_start: "The agent didn't start",
  no_tmux: "That Neovim isn't in tmux: no terminal to open",
  no_cli: "That agent has no CLI to open",
  unsupported: "This agent can't delete sessions over ACP: delete it in its own CLI",
  in_terminal: "It's open in a terminal: exit the CLI there first",
  cli_stays: "The CLI didn't quit: close it in its terminal",
  unchecked: "Couldn't check if it's open somewhere else (a Neovim or tmux didn't answer): try again",
  in_use: "agy still has it open somewhere: close it there first",
  restart_nvim: "This Neovim runs an older codecompanion-agents.nvim: restart it to delete from here",
  gone: "Neovim lost track of that",
  timeout: "Neovim is taking too long",
  error: "Something went wrong in Neovim",
};
const resultText = (r) => RESULTS[r?.result] || r?.error || "Something went wrong";

let sessionsPid = null; // the Neovim picked, kept across visits
let liveCwd = ""; // the project the running agents are filtered to ("" all), kept across visits
const sessionsCache = new Map(); // pid -> its last list, shown at once while it reloads

// What <leader>as does in Neovim, for one Neovim's project, in agentsView's markup: its sessions
// (the ones open in a Neovim chat are in the running list above), New and Open project.
// Returns chatSheet(agent), the actions of a running Neovim chat.
function sessionsSection() {
  const page = view.firstElementChild;
  const here = () => view.firstElementChild === page;
  const sel = document.getElementById("nvim");
  const rows = document.getElementById("rows");
  const refreshBtn = document.getElementById("refresh");
  const newBtn = document.getElementById("new");
  const projBtn = document.getElementById("open-proj");
  const killBtn = document.getElementById("kill-nvim");
  let nvimList = [];
  let data = null;
  let busy = false; // one action at a time: a second tap while one runs does nothing

  const empty = (text, hint = "") => `<div class="empty">${icon("history")}<p>${esc(text)}</p>${hint ? `<p class="hint">${hint}</p>` : ""}</div>`;
  const current = () => nvimList.find((n) => n.pid === sessionsPid);
  // a Neovim outside tmux has no session to kill: the bin quits that Neovim instead
  const syncKill = () => {
    killBtn.disabled = !current();
    killBtn.setAttribute("aria-label", current() && !current().session ? "Quit this Neovim" : "Kill this Neovim's tmux session");
  };

  async function loadNvims() {
    const list = await api("nvims").catch(() => null);
    if (!here()) return;
    if (!list) return (rows.innerHTML = empty("Desktop unreachable"));
    nvimList = list;
    if (!list.length) {
      sel.innerHTML = "<option>No Neovim</option>";
      newBtn.disabled = true;
      syncKill();
      rows.innerHTML = empty("No Neovim with the AI chat is open.", "Open a project: sesh starts its tmux session with Neovim, as <kbd>C-a C-a</kbd> does.");
      rows.firstElementChild.insertAdjacentHTML("beforeend", '<button class="btn primary" id="empty-proj">Open a project</button>');
      document.getElementById("empty-proj").onclick = projectSheet;
      return;
    }
    if (sessionsPid !== "all" && !current()) sessionsPid = list[0].pid;
    sel.innerHTML =
      list.map((n) => `<option value="${esc(n.pid)}"${n.pid === sessionsPid ? " selected" : ""}>${esc(base(n.cwd))}${n.session ? ` · ${esc(n.session)}` : ""}</option>`).join("") +
      `<option value="all"${sessionsPid === "all" ? " selected" : ""}>All projects</option>`;
    sel.disabled = false;
    syncKill();
    await loadSessions();
  }

  async function loadSessions() {
    const pid = sessionsPid;
    const cached = sessionsCache.get(pid);
    if (!cached) (data = null), (newBtn.disabled = true); // New would still start in the last Neovim's project
    cached ? render(cached) : ((rows.innerHTML = '<div class="row skel"></div>'.repeat(3)), rows.setAttribute("aria-busy", "true"));
    refreshBtn.classList.add("busy");
    const one = (p) => api(`nvim/${p}/sessions`).then((d) => (d.result === "ok" ? { ...d, pid: p } : Promise.reject(new Error(resultText(d)))));
    try {
      const d = pid === "all" ? await allSessions(one) : await one(pid);
      if (!here() || pid !== sessionsPid) return;
      sessionsCache.set(pid, d);
      render(d);
    } catch (e) {
      if (!here() || pid !== sessionsPid) return;
      toast(e.message === "Neovim closed" ? "That Neovim was closed" : e.message, { error: true });
      if (!cached) rows.innerHTML = empty("Couldn't list the sessions.");
    } finally {
      refreshBtn.classList.remove("busy");
      rows.removeAttribute("aria-busy");
    }
  }

  // Every Neovim's sessions in one list, newest first, each with the Neovim it opens in. No New
  // (no agents): it needs one project.
  async function allSessions(one) {
    // one Neovim per folder: two in the same folder list the same sessions
    const nvims = nvimList.filter((n, i) => nvimList.findIndex((o) => o.cwd === n.cwd) === i);
    const got = (await Promise.allSettled(nvims.map((n) => one(n.pid)))).flatMap((r, i) => (r.status === "fulfilled" ? [[nvims[i], r.value]] : []));
    if (!got.length) throw new Error("Couldn't list the sessions");
    const sessions = got.flatMap(([n, d]) =>
      d.sessions.map((x) => ({ ...x, pid: n.pid, cwd: d.cwd, deletable: d.agents.find((a) => a.name === x.agent)?.deletable })),
    );
    sessions.sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0));
    return { result: "ok", all: true, agents: [], terminal: got[0][1].terminal, sessions };
  }

  function render(d) {
    data = d;
    newBtn.disabled = !d.agents.length;
    const row = (x, i) => {
      const [code, color] = badge(x.agent, x.label);
      // open chats are in the running list
      const [label, cls, scolor] = x.pane ? ["Terminal", "term", "var(--cyan)"] : x.outside ? ["Outside tmux", "waiting", "var(--yellow)"] : [];
      return `<button type="button" class="row" data-i="${i}" style="--status:${scolor || "transparent"}">
        <span class="badge" style="color:${color}">${esc(code)}</span>
        <span class="body"><span class="name">${esc(x.title || "Untitled")}</span>
        <span class="meta">${x.cwd ? `${esc(base(x.cwd))} · ` : ""}${esc(x.label)}${x.updatedAt ? ` · ${esc(when(x.updatedAt))}` : ""}</span></span>
        ${label ? `<span class="chip ${cls}">${label}</span>` : ""}</button>`;
    };
    const shown = d.sessions.filter((x) => x.bufnr == null);
    const where = d.all ? "your projects" : base(d.cwd);
    rows.innerHTML = shown.length
      ? shown.map(row).join("")
      : d.sessions.length
        ? empty(`Every session in ${where} is open above.`)
        : empty(`No sessions in ${where} yet.`, d.all ? "" : "Start one with <b>New</b>.");
    rows.querySelectorAll("[data-i]").forEach((b) => (b.onclick = () => sessionSheet(shown[b.dataset.i])));
  }

  // Run a sessions API call (one at a time), then go where it says or explain why not
  async function act(path, body, { done, where, pid }) {
    if (busy) return;
    busy = true;
    toast(path === "delete" ? "Deleting…" : path === "close" ? "Closing…" : "Opening…");
    try {
      const r = await api(`nvim/${pid}/${path}`, body);
      if (r.result === "ok" && done) return done(r);
      if (r.result === "ok" || (r.result === "timeout" && r.chat)) return void (location.hash = "#chat/" + (r.chat || r.pane));
      // no pane: its CLI runs outside tmux, so there's nothing to show, only to close
      if (r.result === "in_terminal")
        return sheet({
          title: r.pane ? "Open in a terminal" : "Running outside tmux",
          text: `Close its CLI and ${path === "delete" ? "delete the session" : where === "terminal" ? "open the session in a terminal" : "open the session as a Neovim chat"}? A turn in progress stops.`,
          actions: [
            { label: path === "delete" ? "Close the CLI and delete" : "Close the CLI and open", kind: path === "delete" ? "danger" : "primary", run: () => act(path, { ...body, close: true }, { done, where, pid }) },
            r.pane && { label: "Show terminal", run: () => (location.hash = "#chat/" + r.pane) },
          ].filter(Boolean),
        });
      if (r.result === "other_nvim")
        return sheet({
          title: "Open in another Neovim",
          text: `This session is a chat in another Neovim. Close it there first to ${path === "delete" ? "delete it" : "open it here"}.`,
          actions: [{ label: "Go to the chat", kind: "primary", run: () => (location.hash = "#chat/" + r.chat) }],
        });
      if (r.result === "in_neovim")
        return sheet({
          title: "Open as a Neovim chat",
          text: "Close the chat in Neovim and open the session in a terminal? A turn in progress stops.",
          actions: [
            { label: "Close it and open in terminal", kind: "primary", run: () => act(path, { ...body, close: true }, { done, where, pid }) },
            { label: "Go to the chat", run: () => (location.hash = "#chat/" + r.chat) },
          ],
        });
      if (r.result === "no_start" && where === "terminal") throw new Error("The CLI didn't start in tmux");
      if (r.result === "failed" && r.why === "no_start") throw new Error(RESULTS.no_start);
      // one chat per Neovim: the plugin says why its chat can't make way (working, an unsent prompt)
      if (r.result === "occupied" && r.why) throw new Error(r.why);
      throw new Error(resultText(r));
    } catch (e) {
      toast(e.message === "Neovim closed" ? "That Neovim was closed" : e.message, { error: true });
    } finally {
      busy = false;
    }
  }

  function sessionSheet(x) {
    // the Neovim that listed it, not sessionsPid: Open project may have picked another meanwhile
    const pid = x.pid ?? data.pid;
    const open = (where) => act("open", { agent: x.agent, sessionId: x.sessionId, title: x.title, where }, { where, pid });
    const meta = `${x.cwd ? `${base(x.cwd)} · ` : ""}${x.label}${x.updatedAt ? ` · ${when(x.updatedAt)}` : ""}`;
    // an agent that can't delete gets no Delete (it would close the CLI for nothing)
    const deletable = x.deletable ?? data.agents.find((a) => a.name === x.agent)?.deletable;
    const remove = (close) =>
      act("delete", { agent: x.agent, sessionId: x.sessionId, title: x.title, close }, { pid, done: () => (toast("Deleted"), loadSessions()) });
    const inTmux = data.terminal.includes(x.agent) && nvimList.find((n) => n.pid === pid)?.pane;
    if (x.pane || x.outside)
      return sheet({
        title: x.title || "Untitled",
        text: `${meta} · ${x.pane ? "open in a terminal" : "running in a terminal outside tmux"}`,
        actions: [
          x.pane && { label: "Show terminal", kind: "primary", run: () => (location.hash = "#chat/" + x.pane) },
          // outside tmux the phone can't show it: resume it in tmux instead
          x.outside && inTmux && {
            label: "Open in terminal",
            kind: "primary",
            run: () =>
              sheet({
                title: "Close the CLI?",
                text: "Its CLI outside tmux is closed so the session can resume in a tmux window. A turn in progress stops.",
                actions: [{ label: "Close the CLI and open", kind: "primary", run: () => act("open", { agent: x.agent, sessionId: x.sessionId, title: x.title, where: "terminal", close: true }, { where: "terminal", pid }) }],
              }),
          },
          {
            label: "Open as a Neovim chat",
            run: () =>
              sheet({
                title: "Close the CLI?",
                text: "Its CLI is closed so the session can open as a Neovim chat. A turn in progress stops.",
                actions: [{ label: "Close the CLI and open", kind: "primary", run: () => act("open", { agent: x.agent, sessionId: x.sessionId, title: x.title, where: "nvim", close: true }, { pid }) }],
              }),
          },
          deletable && {
            label: "Delete…",
            kind: "danger",
            run: () =>
              sheet({
                title: "Delete this session?",
                text: `${x.title || "Untitled"} (${x.label}) is deleted for good. Its CLI is closed first; a turn in progress stops.`,
                actions: [{ label: "Close the CLI and delete", kind: "danger", run: () => remove(true) }],
              }),
          },
        ].filter(Boolean),
      });
    const actions = [{ label: "Open chat", kind: "primary", run: () => open("nvim") }];
    if (inTmux) actions.push({ label: "Open in terminal", run: () => open("terminal") });
    if (deletable) actions.push({
      label: "Delete…",
      kind: "danger",
      run: () =>
        sheet({
          title: "Delete this session?",
          text: `${x.title || "Untitled"} (${x.label}) is deleted for good, in Neovim and in its CLI.`,
          actions: [{ label: "Delete", kind: "danger", run: () => remove(false) }],
        }),
    });
    sheet({ title: x.title || "Untitled", text: meta, actions });
  }

  // sesh's projects, searchable; picking one starts its session (or finds it) and selects its Neovim
  async function projectSheet() {
    if (busy) return;
    let list;
    try {
      list = await api("projects");
    } catch (e) {
      return toast(e.message, { error: true });
    }
    if (!here()) return;
    sheet({
      title: "Open a project",
      text: "Starts its tmux session with sesh, as C-a C-a does, without switching the PC to it.",
      body: `<label class="sr-only" for="proj-q">Search projects</label><input id="proj-q" type="search" placeholder="Search projects…" autocomplete="off" enterkeyhint="search"><div class="proj-list" id="proj-list"></div>`,
      actions: [],
      onOpen(d) {
        const q = d.querySelector("#proj-q");
        const box = d.querySelector("#proj-list");
        const draw = () => {
          const t = q.value.trim().toLowerCase();
          const hits = list.filter((p) => `${p.name} ${p.path}`.toLowerCase().includes(t)).slice(0, 50);
          box.innerHTML =
            hits.map((p, i) => `<button type="button" class="choice" data-i="${i}"><span class="s-name">${esc(p.name)}${p.open ? ' <span class="chip open">Open</span>' : ""}</span><span class="s-desc">${esc(p.path)}</span></button>`).join("") ||
            "<p>No project matches.</p>";
          box.querySelectorAll("[data-i]").forEach((b) => (b.onclick = () => (d.close(), openProject(hits[b.dataset.i]))));
        };
        q.oninput = draw;
        draw();
      },
    });
  }

  async function openProject(p) {
    if (busy) return;
    busy = true;
    projBtn.classList.add("busy");
    toast(p.open ? `Opening ${p.name}…` : `Starting ${p.name}…`);
    try {
      const r = await api("projects/open", { name: p.name });
      if (!here()) return;
      if (r.result === "ok") {
        sessionsPid = r.pid;
        return await loadNvims();
      }
      if (r.result === "no_nvim")
        return toast(`${r.session} is open, but no Neovim with the AI chat started in it`, { error: true, action: { label: "Terminal", run: () => ((termSession = r.session), (location.hash = "#term")) } });
      throw new Error(r.result === "failed" ? "sesh couldn't start that project" : resultText(r));
    } catch (e) {
      toast(e.message, { error: true });
    } finally {
      busy = false;
      projBtn.classList.remove("busy");
    }
  }

  function newSheet() {
    const { pid, cwd, agents, terminal } = data; // the list shown, even if another Neovim is picked meanwhile
    let where = "nvim";
    const inTmux = !!nvimList.find((n) => n.pid === pid)?.pane;
    const seg = `<div class="seg" role="group" aria-label="Where">
      <button type="button" data-where="nvim" aria-pressed="true">Neovim chat</button>
      <button type="button" data-where="terminal" aria-pressed="false"${inTmux ? "" : " disabled"}>Terminal</button></div>`;
    sheet({
      title: "New chat",
      text: `In ${base(cwd)}. Pick an agent.`,
      body: seg,
      actions: agents.map((a) => ({ label: a.label, data: { agent: a.name }, run: () => act("new", { agent: a.name, where }, { where, pid }) })),
      onOpen(d) {
        d.querySelectorAll("[data-where]").forEach(
          (b) =>
            (b.onclick = () => {
              where = b.dataset.where;
              d.querySelectorAll("[data-where]").forEach((o) => o.setAttribute("aria-pressed", String(o === b)));
              // only agents with a CLI open in a terminal
              d.querySelectorAll("[data-agent]").forEach((o) => (o.disabled = where === "terminal" && !terminal.includes(o.dataset.agent)));
            }),
        );
      },
    });
  }

  // A running Neovim chat: open it, close it, or delete its session. An empty chat (LIST in
  // server.js: a New you changed your mind about) is deleted without a confirm: there's nothing to lose.
  function chatSheet(a) {
    if (!a) return;
    const name = a.title || "New session";
    const after = (msg) => () => (toast(msg), (a.pid === sessionsPid || sessionsPid === "all") && loadSessions());
    const close = (msg) => act("close", { bufnr: Number(a.id.split("-")[1]) }, { pid: a.pid, done: after(msg) });
    // a New whose agent hasn't made a session yet: closing the chat leaves nothing behind
    const remove = () => (a.sessionId ? act("delete", { agent: a.adapter, sessionId: a.sessionId, title: a.title }, { pid: a.pid, done: after("Deleted") }) : close("Deleted"));
    const actions = [
      { label: "Open chat", kind: "primary", run: () => (location.hash = "#chat/" + a.id) },
      {
        label: "Close the chat in Neovim",
        run: !(a.working || a.unsent)
          ? () => close("Chat closed")
          : () =>
              sheet({
                title: "Close this chat?",
                text: `${name} (${a.agent}) stays with its agent, but ${[a.working && "the turn in progress stops", a.unsent && "its unsent or queued text in Neovim is lost"].filter(Boolean).join(" and ")}.`,
                actions: [{ label: "Close the chat", kind: "danger", run: () => close("Chat closed") }],
              }),
      },
    ];
    if (a.sessionId || a.empty)
      actions.push({
        label: a.empty ? "Delete" : "Delete…",
        kind: "danger",
        run: a.empty
          ? remove
          : () =>
              sheet({
                title: "Delete this session?",
                text: `${name} (${a.agent}) is deleted for good, in Neovim and in its CLI.`,
                actions: [{ label: "Delete", kind: "danger", run: remove }],
              }),
      });
    sheet({ title: name, text: `${a.agent} · ${base(a.cwd)}${a.empty ? " · nothing sent yet" : ""}`, actions });
  }

  sel.onchange = () => ((sessionsPid = sel.value), syncKill(), loadSessions());
  killBtn.onclick = () => {
    const n = current();
    if (!n) return;
    if (n.session) return killSheet(n.session, () => here() && loadNvims());
    sheet({
      title: `Quit Neovim in ${base(n.cwd)}?`,
      text: "It runs outside tmux, so there's no session to kill: this quits that Neovim, on the desktop too, and any :terminal shells in it. Its chats' sessions stay with their agents. Refused while a file has unsaved changes.",
      actions: [
        {
          label: "Quit Neovim",
          kind: "danger",
          run: () =>
            api(`nvim/${n.pid}/quit`, {})
              .then((r) => {
                if (r.result === "unsaved") throw new Error(`Unsaved changes: ${r.files.join(", ")}`);
                if (r.result !== "ok") throw new Error(resultText(r));
                toast(`Quit Neovim in ${base(n.cwd)}`);
                if (here()) loadNvims();
              })
              .catch((e) => toast(e.message === "Neovim closed" ? "That Neovim was closed" : e.message, { error: true })),
        },
      ],
    });
  };
  refreshBtn.onclick = () => !refreshBtn.classList.contains("busy") && loadNvims();
  newBtn.onclick = () => data && newSheet();
  projBtn.onclick = projectSheet;
  loadNvims();
  return { chatSheet };
}

// ---- An agent CLI (claude, opencode, codex, agy in a tmux pane) ----

// The CLI itself, drawn by xterm.js as on the desktop: its window is shown in its tmux session (the
// desktop too, as the Terminal tab does) and a client of that session is attached here. Tap it to
// type into the CLI; swipe to scroll; the message box and keys below work without the keyboard.
function cliView(id) {
  view.innerHTML = `${chatHead()}
    <div class="cli-term" id="cli-term"></div>
    ${statusBar}
    <div class="quick" role="group" aria-label="Keys for the agent">
      <button data-key="1">1</button><button data-key="2">2</button><button data-key="3">3</button>
      <button data-key="Up" aria-label="Up">↑</button><button data-key="Down" aria-label="Down">↓</button>
      <button data-key="Enter">Enter</button><button data-key="Esc">Esc</button>
    </div>
    ${composerHtml([["/", "Commands"], ["@", "Files"]])}`;
  const page = view.firstElementChild;
  const here = () => view.firstElementChild === page;
  // one at a time: Enter must not overtake the ↓ before it. When a key fails, those tapped after it
  // aren't sent: Enter without its ↓ picks the wrong choice.
  let lastKey = Promise.resolve();
  const key = (k) => {
    const sent = (lastKey = lastKey.then(() => api(`pane/${id}/keys`, { key: k })));
    sent.catch((e) => {
      toast(e.message, { error: true });
      if (lastKey === sent) lastKey = Promise.resolve();
    });
  };
  let cwd = "";
  const { settle } = composer(document.getElementById("form"), {
    id,
    folder: () => base(cwd),
    // the CLI shows its own "/" menu in the terminal; "@" files come from the pane's folder
    sources: { "@": async (q) => fileItems(await api(`pane/${id}/files?q=${encodeURIComponent(q)}`)) },
    pick: (trigger, item) => `@${item.name} `,
    async onSend(text, message) {
      const { result } = await api(`pane/${id}/send`, { text }, message);
      if (result !== "waiting") return;
      const anyway = await new Promise((resolve) =>
        sheet({
          title: "It's waiting for an answer. Send anyway?",
          text: "Sending presses Enter, which can pick the selected choice of its question, a permission's Yes too. Answer it first with the keys or in the terminal.",
          actions: [{ label: "Send anyway", kind: "danger", run: () => resolve(true) }],
          onOpen: (d) => d.addEventListener("close", () => resolve(false)), // Cancel, Back; after run()
        }),
      );
      if (!anyway) return false;
      await api(`pane/${id}/send`, { text, anyway: true }, message);
    },
  });
  (async () => {
    try {
      const { session } = await api(`pane/${id}/focus`, {});
      const attached = await attachTerm(document.getElementById("cli-term"), session);
      if (!here()) return attached.close(); // left meanwhile
      leave = attached.close;
    } catch (e) {
      toast(e.message === "agent gone" ? "This agent has exited" : e.message, { error: true });
    }
  })();
  let failing = false;
  poll(async () => {
    if (!here()) return;
    try {
      const a = await api("pane/" + id);
      if (!here()) return; // left meanwhile
      cwd = a.cwd;
      const [, color] = badge(a.adapter, a.agent);
      document.getElementById("title").textContent = a.title || "New session";
      Object.assign(document.getElementById("agent"), { textContent: `${a.agent} · CLI · ${base(a.cwd)}`, style: `color:${color}` });
      showStatus(a);
      settle(a.sent);
      failing = false;
    } catch (e) {
      if (!here()) return;
      if (!failing) toast(e.message === "agent gone" ? "This agent has exited" : "Desktop unreachable", { error: true });
      failing = true;
    }
  }, 1500);
  document.querySelectorAll(".quick [data-key]").forEach((b) => (b.onclick = () => key(b.dataset.key)));
  document.getElementById("stop").onclick = () => key("Esc");
  document.getElementById("to-term").onclick = document.getElementById("answer").onclick = () => openInTerminal(`pane/${id}/focus`);
}

// ---- Terminals ----

const TERM_OPTS = {
  fontFamily: '"JetBrains Mono", "Nerd Symbols", monospace',
  fontSize: 12,
  theme: { background: "#16161e", foreground: "#c0caf5", cursor: "#c0caf5", selectionBackground: "#283457" },
};
// xterm.js runs after this file (see index.html). It measures the cell size once: the fonts must be in before a terminal opens
const scripts = new Promise((resolve) => addEventListener("DOMContentLoaded", resolve));
const termReady = () => Promise.all([scripts, ...['12px "JetBrains Mono"', '12px "Nerd Symbols"'].map((f) => document.fonts.load(f).catch(() => {}))]);

// Swipes scroll: as mouse-wheel events while the terminal reports the mouse (tmux with `mouse on`
// does; it scrolls the pane's history or passes them to the program under the finger, as a wheel
// on the desktop), else the terminal's own scrollback. A flick keeps going and slows down.
function touchScroll(t, el, sendInput) {
  let lastY = null;
  let lastX = 0;
  let acc = 0;
  let velocity = 0;
  let lastT = 0;
  let glide = 0;
  const scrollBy = (dy, x, y) => {
    const screen = t.element?.querySelector(".xterm-screen");
    if (!screen) return;
    const rect = screen.getBoundingClientRect();
    const cell = rect.height / t.rows;
    acc += dy;
    const lines = Math.trunc(acc / cell);
    if (!lines) return;
    acc -= lines * cell;
    if (t.modes.mouseTrackingMode !== "none") {
      const col = clamp(Math.floor((x - rect.left) / (rect.width / t.cols)) + 1, 1, t.cols);
      const row = clamp(Math.floor((y - rect.top) / cell) + 1, 1, t.rows);
      // the finger moving down shows earlier lines: wheel up (64)
      sendInput(`\x1b[<${lines > 0 ? 64 : 65};${col};${row}M`.repeat(Math.abs(lines)));
    } else t.scrollLines(-lines);
  };
  el.addEventListener("touchstart", (e) => {
    cancelAnimationFrame(glide);
    if (e.touches.length !== 1) return (lastY = null);
    lastY = e.touches[0].clientY;
    lastX = e.touches[0].clientX;
    lastT = performance.now();
    acc = 0;
    velocity = 0;
  }, { passive: true, capture: true });
  el.addEventListener("touchmove", (e) => {
    if (lastY === null || e.touches.length !== 1) return;
    e.preventDefault();
    e.stopPropagation();
    const { clientX, clientY } = e.touches[0];
    const now = performance.now();
    velocity = (clientY - lastY) / Math.max(now - lastT, 1);
    scrollBy(clientY - lastY, clientX, clientY);
    lastY = clientY;
    lastX = clientX;
    lastT = now;
  }, { passive: false, capture: true });
  el.addEventListener("touchend", () => {
    if (lastY === null) return;
    const y = lastY;
    lastY = null;
    if (reducedMotion() || Math.abs(velocity) < 0.3) return;
    let prev = performance.now();
    const step = (now) => {
      const dt = now - prev;
      prev = now;
      velocity *= Math.pow(0.95, dt / 16);
      if (Math.abs(velocity) < 0.05) return;
      scrollBy(velocity * dt, lastX, y);
      glide = requestAnimationFrame(step);
    };
    glide = requestAnimationFrame(step);
  }, { passive: true, capture: true });
}

// The terminal protocol, one JSON message each way in: { t: "in", d } types, { t: "resize", cols,
// rows } follows the terminal's size; the server sends the tmux client's output as is.
function openSocket(t, session) {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  const sock = new WebSocket(`${proto}://${location.host}/term?session=${encodeURIComponent(session)}&cols=${t.cols}&rows=${t.rows}`);
  sock.onmessage = (e) => t.write(e.data);
  return sock;
}
const sendTo = (sock, msg) => sock?.readyState === 1 && sock.send(JSON.stringify(msg));

// A terminal of its own in el, a tmux client of session; close() detaches it.
async function attachTerm(el, session) {
  await termReady();
  const t = new Terminal(TERM_OPTS);
  const f = new FitAddon.FitAddon();
  t.loadAddon(f);
  t.open(el);
  f.fit();
  const sock = openSocket(t, session);
  const input = (d) => sendTo(sock, { t: "in", d });
  sock.onclose = () => t.write("\r\n\x1b[31m[disconnected: go back and open the agent again]\x1b[0m\r\n");
  t.onData(input);
  t.onResize(({ cols, rows }) => sendTo(sock, { t: "resize", cols, rows }));
  touchScroll(t, el, input);
  const ro = new ResizeObserver(() => f.fit());
  ro.observe(el);
  return {
    close() {
      ro.disconnect();
      sock.onclose = null;
      sock.close();
      t.dispose();
    },
  };
}

// The Terminal tab: one terminal kept across visits, a tmux client of the chosen session.
let term, fit, ws, termSession, ctrlArmed = false, told = ""; // why there is no terminal, as last written on it
const send = (d) => sendTo(ws, { t: "in", d });

function connect() {
  ws?.close();
  if (!termSession) return;
  ws = openSocket(term, termSession);
  const sock = ws;
  ws.onclose = () => sock === ws && term.write("\r\n\x1b[31m[disconnected: tap the terminal to reconnect]\x1b[0m\r\n");
}

async function termView() {
  view.innerHTML = `
    <div class="term-head"><label class="sr-only" for="session">tmux session</label><select id="session"></select><div class="chips" id="chips"></div><button class="icon-btn" id="kill" aria-label="Kill this tmux session">${icon("trash")}</button></div>
    <div id="term"></div>
    <div class="keys" role="group" aria-label="Keys">
      <button data-k="\x1b">Esc</button><button data-k="\x1b\x1b">Esc×2</button><button data-k="\x01">C-a</button>
      <button id="ctrl" aria-pressed="false">Ctrl</button><button data-k="\t">Tab</button><button data-k=" " aria-label="Space (leader)">Spc</button>
      <button data-k="\x1b[D" aria-label="Left">←</button><button data-k="\x1b[B" aria-label="Down">↓</button><button data-k="\x1b[A" aria-label="Up">↑</button>
      <button data-k="\x1b[C" aria-label="Right">→</button><button data-k="\r">Enter</button><button id="kbd" aria-label="Show keyboard">${icon("keyboard")}</button>
    </div>`;
  const el = document.getElementById("term");
  if (!term) {
    await termReady();
    if (!el.isConnected) return; // left the tab meanwhile (or left and came back: that visit opens it)
    term = new Terminal(TERM_OPTS);
    fit = new FitAddon.FitAddon();
    term.loadAddon(fit);
    term.onData((d) => {
      if (ctrlArmed && d.length === 1) {
        d = String.fromCharCode(d.toUpperCase().charCodeAt(0) & 0x1f);
        ctrlArmed = false;
        document.getElementById("ctrl")?.setAttribute("aria-pressed", "false");
      }
      send(d);
    });
    term.onResize(({ cols, rows }) => sendTo(ws, { t: "resize", cols, rows }));
    new ResizeObserver(() => document.getElementById("term")?.contains(term.element) && fit.fit()).observe(document.body);
  }
  term.element ? el.appendChild(term.element) : term.open(el);
  touchScroll(term, el, send); // el is new on every visit
  fit.fit();
  el.onclick = () => (ws?.readyState !== 1 ? connect() : term.focus());

  document.querySelectorAll(".keys [data-k]").forEach((b) => (b.onclick = () => (send(b.dataset.k), term.focus())));
  document.getElementById("ctrl").onclick = (e) => {
    ctrlArmed = !ctrlArmed;
    e.currentTarget.setAttribute("aria-pressed", String(ctrlArmed));
    term.focus();
  };
  document.getElementById("kbd").onclick = () => term.focus();

  const sel = document.getElementById("session");
  let opened = false; // in this visit: by the first list that comes, which can be a later poll's
  const refresh = async () => {
    const list = await api("tmux").catch(() => null);
    if (!sel.isConnected) return; // left the tab meanwhile
    if (!list?.length) {
      // a lost request says nothing about the sessions: nothing is written over a terminal that works
      const why = list ? "No tmux sessions on the desktop." : ws?.readyState === 1 ? "" : "Desktop unreachable.";
      if (why && why !== told) term.write(`\r\n${why}\r\n`), (told = why); // once, not every poll
      return;
    }
    told = "";
    if (!list.some((s) => s.name === termSession)) (termSession = list[0].name), connect(); // renamed or ended: show the one now named
    else if (!opened && (!(ws?.readyState <= 1) || new URL(ws.url).searchParams.get("session") !== termSession)) connect();
    opened = true;
    const opts = list.map((s) => `<option${s.name === termSession ? " selected" : ""}>${esc(s.name)}</option>`).join("");
    if (sel.dataset.opts !== opts) sel.innerHTML = sel.dataset.opts = opts; // a rebuild every poll would close it while you pick
    const s = list.find((x) => x.name === termSession);
    document.getElementById("chips").innerHTML = s.windows
      .map((w) => `<button class="chip-btn${w.active ? " on" : ""}" data-i="${w.index}" aria-pressed="${w.active}">${w.index} ${esc(w.name)}</button>`)
      .join("");
    document.querySelectorAll(".chip-btn").forEach((c) => (c.onclick = () => api("tmux/select", { session: termSession, index: Number(c.dataset.i) }).then(refresh, (e) => toast(e.message, { error: true }))));
  };
  sel.onchange = () => ((termSession = sel.value), connect(), refresh());
  document.getElementById("kill").onclick = () =>
    termSession &&
    killSheet(termSession, () => {
      termSession = null;
      refresh();
    });
  await refresh();
  if (!el.isConnected) return; // left the tab meanwhile: the next view's poll must stay
  poll(refresh, 3000);
}

// ---- Router ----

// what the current view must undo when another opens (a CLI view's terminal)
let leave = null;

function route() {
  let [name, id] = (location.hash.slice(1) || "agents").split("/");
  if (name === "sessions") name = "agents"; // the old Sessions tab is part of Agents now
  clearInterval(timer);
  micOff();
  leave?.();
  leave = null;
  tabs.classList.toggle("hidden", name === "chat");
  tabs.querySelectorAll("a").forEach((a) => {
    const on = a.dataset.tab === name;
    a.classList.toggle("on", on);
    on ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current");
  });
  if (name === "chat" && id) (id.startsWith("p") ? cliView : chatView)(id);
  else if (name === "term") termView();
  else agentsView();
}
addEventListener("hashchange", route);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && location.hash === "#term" && ws?.readyState !== 1) connect();
});
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js");
route();
