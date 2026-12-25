# Agent Console

A phone app for my AI agents and my terminal. It lists the agents running on my PC, lets me chat
with them, answer their questions, open, start and delete their sessions, use the same tmux session
as the desktop, and sends a push notification when an agent needs me or finishes.

It is a PWA (a web app installed to the launcher, opening without browser bars), served by a small
Node server on the PC and reached only over my Tailscale network.

> **Built for my own setup.** It needs Linux with systemd, tmux and Tailscale. Some features also
> need other tools, two of them projects of mine:
>
> | Tool | Without it |
> | --- | --- |
> | [CodeCompanion](https://github.com/olimorris/codecompanion.nvim) in Neovim | no Neovim chats, only CLI agents and the terminal |
> | [codecompanion-agents.nvim](https://github.com/yongLivelo/codecompanion-agents.nvim) (mine) | open Neovim chats still show, but Sessions doesn't work |
> | [workmux](https://github.com/raine/workmux) | CLI agents still show, but always as "done" |
> | [sesh](https://github.com/joshmedeski/sesh) | Open project doesn't work |
> | Lockout (mine, private for now) | nothing changes: it is an Android blocker that can also open this app |
>
> How they connect: [dotfiles](https://github.com/yongLivelo/dotfiles#how-my-projects-fit-together).

## Contents

- [Features](#features)
- [How it fits the dotfiles](#how-it-fits-the-dotfiles)
- [Install from scratch](#install-from-scratch)
- [Everyday use](#everyday-use)
- [Configuration](#configuration)
- [Security](#security)
- [How it works](#how-it-works)
- [Troubleshooting](#troubleshooting)
- [Tests](#tests)
- [Known limits](#known-limits)

## Features

Every screen uses Tokyo Night (the "night" palette of tokyonight.nvim, as in the dotfiles), JetBrains
Mono for labels and code, and shows loading placeholders and short messages (toasts) for what
happened. Animations are short and turn off when the phone asks for reduced motion.

### Agents (home tab)

One tab for the agents running now and the sessions you can open (below them, see Sessions).

- Every agent on the PC, in one list:
  - **Neovim chats**: every open CodeCompanion chat in every running Neovim.
  - **Agent CLIs**: `claude`, `opencode`, `codex` or `agy` running in any tmux pane, found by
    process, so even one started a second ago shows up.
- A project filter above the list, once agents run in two projects or more: **All projects** or
  one project (by folder), each with its count; the choice stays while the app is open.
- Grouped as **Needs you** (yellow), **Working** (blue) and **Done** (green). Each row shows the
  session's name, then the project folder, the agent and Neovim or CLI, a status label and a
  matching stripe. A CLI's name is the title it gives its tmux pane (Claude Code and OpenCode name
  it after the topic once you've sent a prompt); agy names none, so an agy CLI shows the name only
  when it was opened from Sessions, else "New session". Chat and CLI screens show the
  same name in their header.
- A Neovim chat's **⋯** button: **Open chat**, **Close the chat in Neovim** (the session stays with
  the agent; while it works, or with unsent or queued text in Neovim, it asks first) and **Delete…** (after a confirm, as in Sessions). A chat with nothing sent yet (a
  **New** you changed your mind about) shows **Delete** with no confirm: there's nothing to lose,
  and if its agent hasn't made a session yet, closing the chat is all it takes. One whose session is
  still loading, or with unsent text in Neovim's prompt, isn't empty: it asks first.
- A connection pill (Desktop / Offline; a PC that goes silent shows Offline within about 30 s),
  **New** (see Sessions) and, until alerts are on, a card to turn them on.
- Refreshes every 3 s while the app is open.

### Chat (a Neovim chat)

- The chat's messages, read from the Neovim chat itself, as bubbles. Agent answers render Markdown:
  code blocks, tables (a wide one scrolls sideways), inline code, bold, headings, lists, quotes and http(s) links.
- **One chat on two screens**: a prompt sent here is typed into the chat's prompt split in Neovim
  and submitted there, so the desktop shows the same conversation. A draft typed on the PC is kept.
- An unsent draft on the phone is kept per chat, per CLI agent and per question (in the phone's browser storage).
- **A message goes in once**, to a chat or a CLI agent, also when the connection drops after Send. One
  that didn't arrive stays in the message box, with **Not sent** above it and in the Agents list
  (after closing the app too), and Send tries again. When a chat's agent couldn't start, or died
  before it answered, a line under the message says so.
- **Commands, with menus as in Neovim**. Type the trigger at the start of a word, or tap its button
  above the message box:
  - `/`: the agent's commands and skills (what Neovim's `/` lists). Picking one inserts `/name `;
    the agent runs it when the message is sent.
  - `@`: files and folders in the agent's folder (fd, so `.gitignore` applies; `.cache`
    folders are left out), the whole path fuzzy-matched by fzf, best first, as in Neovim. Picking one
    inserts `[@path](path)`, which attaches the file (a folder: every file in it) when the message
    is sent, as in Neovim.
  - `\`: CodeCompanion's own commands (`\file`, `\buffer`, `\fetch`, `\now`, `\help`, prompts from
    the library...). Picking one runs it in Neovim right away. Text it adds (`\now`, a library prompt)
    lands in the phone's message box. If it asks a choice or a line of text (`vim.ui.select` /
    `vim.ui.input`), that shows as a card (below). A file picker (`\file`) can't: a toast offers
    **Finish it**, which opens the Terminal tab on that Neovim.
- **Answer Neovim's popups here**: an agent's approval (Accept / Always accept / Reject), an agent's
  question (Claude's AskUserQuestion, OpenCode/agy/Codex questions: one choice, several choices
  with Done, "Type my own answer", free text) and any other choice or text box Neovim opens show as a
  card over the message box, with a button per choice or a text box, and Cancel. The popup stays open
  in Neovim too: whichever side answers first wins, and the other side's copy closes. A question
  with several parts comes one card at a time, as in Neovim. A long question shows in full. The
  "view the diff" choice of an approval is left out (it only works at the desk). Cancel on an
  approval tells the agent so (closing its popup in Neovim doesn't: the chat's `g1`-`g4` keys still
  answer it).
- **Queue a message while the agent works**: it is sent when the turn ends, as a prompt sent in
  Neovim during a turn is (CodeCompanion's queue). Every queued message, sent from here or typed
  in Neovim, shows over the message box until then, and in Neovim's prompt bar. Stop doesn't send
  them: they come back into the message box (and Neovim's prompt, until the next message from here).
- A status bar: **working** (with Stop, which interrupts the agent like `Esc Esc`) or **needs you**
  (with Answer, which jumps to the card; with no card, it opens the Terminal tab on that Neovim).
- The terminal button in the header opens that Neovim in the Terminal tab.
- A session opened from Sessions shows "Loading the session…" until its history is in.

### CLI agent (claude, opencode, codex, agy in tmux)

- **The CLI itself**, drawn as a terminal in its own colors and layout, reflowed to the phone's
  width. Opening it shows the CLI's window in its tmux session, on the desktop too (one session,
  mirrored). Tap the terminal to type into the CLI directly.
- **Swipe to scroll**; a flick keeps scrolling and slows down. Swipes go to the CLI as mouse-wheel
  input, like a mouse wheel on the desktop (needs tmux `mouse on`).
- Keys **1 2 3 ↑ ↓ Enter Esc** for the CLI's menus and permission prompts.
- A message box: the text is pasted into the CLI and Enter is pressed (multi-line prompts arrive
  as one). While the CLI needs you, the app asks before sending: Enter could pick the selected
  choice of its question. `@` offers files from the CLI's folder and inserts `@path`; `/` is inserted as is (the
  CLI shows its own command menu in the terminal above).
- Status from workmux (working / needs you / done), with Stop (Esc) and Answer.

### Speaking (the mic button)

Next to the message box, in Neovim chats and CLI agents, and next to the answer box of a question card.
Tap it and speak: the words appear at the
cursor while I talk; tap again to stop. Nothing is sent until I tap Send, and I can type meanwhile (words wait
until I pause for a second). The button is red and says **Listening** while the mic is on. The mic goes off
when I tap stop, send, leave the chat, lock the phone or lose the connection, and after 10 minutes at
most; the text stays. The language is detected.

It uses Google's `gemini-transcribe-live-1` and needs a Gemini API key on the PC; without one, only
this button doesn't work. Make one at <https://aistudio.google.com/apikey>, then save it (paste it, press Enter;
no restart needed):

```bash
(umask 077; read -rs key; printf '%s\n' "$key" > ~/.config/gemini-api-key)
```

It costs about $0.0064 per minute. **The audio goes to Google**, straight from the phone; on the free
tier Google also uses it to improve its products.

### Sessions (in the Agents tab, under the running agents)

What `<leader>as` does in Neovim, for one Neovim's project (pick the Neovim in the Sessions header
when several run; each is named by its folder and tmux session):

- **Every agent's sessions** for that folder, newest first, the ones started in the CLIs too,
  except those open as a Neovim chat: they are in the running list above (with their **⋯**). A
  **Terminal** chip marks a session open in a CLI, an **Outside tmux** chip one open in a CLI
  outside tmux (a plain terminal window): the phone can't show that one, only close it to open the
  session as a chat, in a tmux terminal, or delete it. Claude Code and agy only: an OpenCode CLI
  outside tmux isn't recognised.
- **All projects** (last in the Neovim picker): every open project's sessions in one list, newest
  first, each row naming its project; its actions run in that project's Neovim. No New there:
  pick a project for that.
- The bin next to the Neovim picker kills that Neovim's tmux session, with the same confirm as the
  Terminal tab's. A Neovim outside tmux (a plain terminal window) has none: the bin quits that
  Neovim instead, after a confirm, and refuses while a file in it has unsaved changes.
- Tap a session for its actions:
  - **Open chat** (the default): the session becomes that Neovim's chat, in the background, and
    the app opens it. One chat per Neovim: it replaces the chat there (whose session stays with its
    agent; a shown one's pane shows the new chat, the cursor stays put), unless that chat is
    working, still loading, or holds an unsent prompt: the app then says which, and nothing
    changes.
  - **Open in terminal**: the agent's own CLI resumes the session in a new window of that Neovim's
    tmux session, in the same folder, and the app opens it as a CLI agent. Only for Neovims in tmux.
  - **Delete…**, after a confirm: for good, through the same code as `<C-d>` in the picker, agy too
    (agy can't delete over ACP, so the plugin removes what agy's own delete, `f4` in its `/resume`
    picker, removes; refused while agy still has it open).
  - A session open in a CLI (**Terminal** chip) offers **Show terminal**, **Open as a Neovim chat**
    and **Delete…**; the last two close the CLI first, after a confirm (only the CLI quits: a shell
    you started it from stays). When that Neovim can't do its part (it doesn't answer, or its chat
    can't make way, see **Open chat**), the CLI stays open too.
- **Open project**: your sesh projects (running tmux sessions, `sesh.toml`, zoxide; searchable).
  Picking one that isn't running starts its tmux session with sesh, exactly as `C-a C-a` does (same
  session name, the console and editor windows, Neovim restoring its saved chats), but without
  switching the PC to it; the app then picks its Neovim. A running one is just picked. Back at the
  PC, the session is in the sesh picker with whatever you started from the phone. Works with no
  terminal open on the PC too (right after a reboot): it starts tmux.
- **New** (top of the tab, in the Neovim picked under Sessions): pick **Neovim chat** (the default)
  or **Terminal**, then the agent. A Neovim chat opens in the background, ready for a prompt from
  the phone, replacing that Neovim's chat as **Open chat** does (an unused chat of that agent is
  reused instead).
- **One place at a time**: a session open as a chat isn't opened in a terminal too, and one running
  in a CLI isn't opened as a chat or deleted while the CLI runs: the app offers to close the other
  one first (a turn in progress stops). One open as a chat in another Neovim is neither opened nor
  deleted: the app offers to go to that chat. When a Neovim or tmux doesn't answer, the app can't tell,
  so it refuses and asks you to try again. Two agents writing one session would mix it up. CLIs you
  started yourself count too: Claude Code is recognised by `~/.claude/sessions/<pid>.json` (it follows
  `/clear`), agy by the conversation file it keeps open, OpenCode by its pane title (the
  session's name).
- Resume commands: `claude --resume <id>`, `opencode --session <id>`, `codex resume <id>`,
  `agy --conversation <id>`.

### Terminal (tab)

- A tmux client attached to the desktop's session: what you do here shows on the PC and the other
  way round. While you type on the phone, tmux sizes the window to the phone; a key on the PC
  sizes it back.
- A session picker, and under it a row with a chip per tmux window (tap to switch windows, on the
  desktop too).
- **Kill the session** (the bin next to the session picker), after a confirm: `tmux kill-session`, so it is gone
  on the desktop too, with every window in it (Neovims, agent CLIs, shells). The tab moves on to
  another session, and the session's agents leave the Agents list.
- When the session shown is renamed or ends on the PC, the tab moves on to the first one listed.
- Keys: **Esc**, **Esc×2**, **C-a** (the tmux prefix), **Ctrl** (applies to the next key you type),
  **Tab**, **Spc** (the Neovim leader), arrows, **Enter**, and one to bring up the phone keyboard.
- Swipe to scroll: tmux's history in a shell (copy mode), Neovim's buffer in Neovim.
- Your fonts: JetBrains Mono and a Nerd Font are served from the PC, so Neovim's icons render.

### Alerts (push notifications)

- A notification when any agent (Neovim chat or CLI) starts **needing you**, and when one
  **finishes** its turn. Tapping it opens that agent in the app.
- One alert per event: the same alert for the same agent within 20 s is dropped (a question in
  several parts is one "needs you"; if the agent still needs you when the 20 s are over, it alerts
  then), a Neovim's open popup is one "needs you" however many of its
  chats are busy, and a copy of an alert that still arrives replaces the shown notification instead
  of stacking. A later alert is a notification of its own, so it buzzes even while an older one is
  still on the phone.
- Alerts are sent with high urgency, so Android doesn't hold them back while the phone sleeps.
- Web Push from the installed app itself: no extra app needed. Turned on once from the card on the
  Agents screen.

## How it fits the dotfiles

- Neovim chats come from CodeCompanion with
  [codecompanion-agents.nvim](https://github.com/yongLivelo/codecompanion-agents.nvim). The app
  reads and drives those chats through Neovim's own socket; nothing in Neovim needs to change. The
  Sessions list runs the plugin's own session picker code, so it lists and opens sessions exactly as
  `<leader>as` does.
- CLI agent status comes from workmux's hooks (`workmux setup`), the same status the workmux
  sidebar shows. Without workmux, CLIs are still listed, always as "done".
- The Terminal tab and CLI views use tmux; `set -g mouse on` (in `.tmux.conf`) makes swipe
  scrolling work.
- Neovim sends its own desktop alerts only while you're not looking at it on the PC
  (codecompanion-agents.nvim's `on_screen()`); this app's phone alerts are separate.
- **Neovim subagents**: the `nvim-subagents` skill (the dotfiles'
  `.agents/skills/nvim-subagents/SKILL.md`, the only copy, stowed for all four agents) makes an
  orchestrating agent (the workmux `coordinator` skill) dispatch each task as a CodeCompanion chat
  in a Neovim of its own workmux worktree, through this server's API (`/api/nvims`, `/api/nvim/<pid>/new`, `/api/chat/<id>/send`,
  `/api/chat/<id>`). Each subagent is then a chat you can watch and take over in Neovim or on the
  phone. Change the API here and the skill there together.

## Install from scratch

On an Arch machine with the dotfiles stowed. Steps 1 to 5 are on the PC, 6 and 7 on the phone.

1. **Packages.**

   ```bash
   sudo pacman -S --needed nodejs npm gcc make python tmux fd fzf tailscale ttf-jetbrains-mono otf-atkinsonhyperlegiblemono-nerd
   ```

   `gcc`, `make` and `python` build node-pty (the terminal). The two font packages are the fonts the
   app serves to the phone (their paths are in `server.js`, see [Configuration](#configuration)).
   Neovim with codecompanion-agents.nvim and workmux come from the dotfiles' README.

2. **The code and its dependencies.**

   ```bash
   cd ~/Projects
   git clone <this repo's remote> agent-console   # or copy the folder over
   cd agent-console
   npm install
   npm test
   ```

   npm blocks install scripts unless `package.json`'s `allowScripts` approves them. It approves
   `node-pty@1.1.0`; after upgrading node-pty, run `npm install-scripts approve node-pty` and
   `npm rebuild node-pty`, or `node server.js` fails with "Failed to load native module: pty.node".

3. **Start it at every login** (a systemd user service).

   ```bash
   systemctl --user link ~/Projects/agent-console/agent-console.service
   systemctl --user enable --now agent-console
   curl -s localhost:7681/api/agents   # a JSON list means it runs
   ```

   The service only listens on `127.0.0.1:7681`.

4. **Tailscale on the PC** (once; `tailscale up` prints a login link).

   ```bash
   sudo systemctl enable --now tailscaled
   sudo tailscale up
   ```

5. **Publish the app on the tailnet with HTTPS** (once; Tailscale keeps it across reboots).

   ```bash
   sudo tailscale serve --bg 7681
   tailscale serve status    # shows https://<pc>.<tailnet>.ts.net
   ```

   If it says HTTPS isn't enabled, it prints a link: turn on **HTTPS Certificates** in the
   Tailscale admin page and run it again. HTTPS is what lets the phone install the app and receive
   push notifications. Never use `tailscale funnel` for this (see [Security](#security)).

6. **On the phone**: install Tailscale, sign in to the same account, connect. In Chrome, open the
   `https://<pc>.<tailnet>.ts.net` address from step 5 (the first load can take a few seconds while
   Tailscale gets the certificate).

7. **Install the app**: Chrome menu (⋮) → **Add to Home screen** → **Install**. If Chrome says it
   can't be installed, choose **Create shortcut**: it opens the same way. Open it, then tap
   **Turn on** in the Phone alerts card and allow notifications.

## Everyday use

```bash
systemctl --user restart agent-console   # after changing server.js (files in public/ only need a reload)
systemctl --user status agent-console
journalctl --user -u agent-console -f    # its log
sudo tailscale serve --https=443 off     # take it off the tailnet; `--bg 7681` puts it back
```

On the phone, close and reopen the app (or pull to refresh) to load a new version.

## Configuration

| What | Where |
| --- | --- |
| Port (default 7681) | `PORT` environment variable: `systemctl --user edit agent-console` → `[Service]` `Environment=PORT=…`, then `tailscale serve --bg <port>` |
| Fonts sent to the phone | `STATIC` in `server.js` (`/usr/share/fonts/...` paths from `ttf-jetbrains-mono` and `otf-atkinsonhyperlegiblemono-nerd`) |
| Gemini API key, for the mic button | `~/.config/gemini-api-key` ([how to add it](#speaking-the-mic-button)); the words it should know are `TERMS` in `server.js` |
| Push keys and phones that turned alerts on | `~/.local/state/agent-console/` (`vapid.json`, `subscriptions.json`; delete them and restart the service to start over: the app then shows the **Turn on** card again) |
| Colors, spacing, motion | the variables at the top of `public/style.css` |
| Agent badges (CC, OC, CX, AG) | `BADGES` in `public/app.js` |
| Keys under a CLI and in the Terminal tab | `CLI_KEYS` in `server.js`, the `.quick` and `.keys` buttons in `public/app.js` |

## Security

The Terminal tab is a shell on the PC, so the server is locked down:

- It listens on `127.0.0.1` only. `tailscale serve` makes it reachable from my own devices on the
  tailnet, with HTTPS; it is never on the internet. Don't use `tailscale funnel`.
- `guard.js` refuses any request whose Host or Origin isn't this machine or the tailnet, so a web
  page open in the PC's browser can't reach the server (cross-site requests, DNS rebinding,
  WebSockets from another site). Nor can one show the app in a frame, to have me click or type into
  the terminal without knowing.
- Other accounts on the PC (a guest login) are refused, as the terminal runs as mine: the server looks
  up which account opened each connection. `tailscale serve` runs as root, so its requests count only
  when they come from another device; on the PC itself, open `http://localhost:7681`, not the
  `ts.net` address. Nothing to set up.
- CLI keys are limited to a fixed list; prompts, file paths and `@` searches are passed as
  arguments, never as part of a shell command.
- The Gemini key never leaves the PC, except to Google. For the mic, the phone gets a token that opens one
  session within a minute, only for that model; asking for one passes the same checks as everything else.
- Push goes through Google's push service (Web Push on Android). The content is encrypted end to
  end, but Google sees that a notification was sent.

## How it works

```
phone (PWA) ──https──> tailscale serve ──> server.js (127.0.0.1:7681)
                                              ├── Neovim sockets ($XDG_RUNTIME_DIR/nvim.<pid>.0): chats, sessions
                                              ├── tmux + workmux: CLI agents, windows, status
                                              ├── node-pty: `tmux attach` for the terminals
                                              └── Web Push: alerts
```

- **Neovim chats**: `server.js` finds each Neovim by its socket and runs small Lua snippets there
  over msgpack-rpc: list the chats, read one, type a prompt into its input and submit, stop, list
  its commands, run a `\` command, answer a popup. A Neovim that doesn't answer within 3 s counts as
  failed, and a snippet it only gets to later doesn't run.
- **Popups**: the first time the server looks at a Neovim, it wraps that Neovim's `vim.ui.select` and
  `vim.ui.input` (`popup.js`; again if something replaces them, as snacks does when it loads).
  The wrapper notes the open popup and still opens Neovim's own. An answer from the phone closes
  Neovim's copy and runs the popup's callback with the choice, as picking it in Neovim would; the
  callback runs once, whoever answers first. The wrappers only look the logic up, so a restarted
  server's newer logic takes over a running Neovim without wrapping twice. Nothing in Neovim's config or in
  codecompanion-agents.nvim changes: restarting Neovim removes the wrapper.
- **Sessions**: `sessions.js` runs the session picker's own helpers from codecompanion-agents.nvim
  (listing with its warm per-agent connections, opening into a hidden chat, closing, deleting over
  ACP). They are local functions of the plugin, reached through the picker's closure
  (`debug.getupvalue`), so the plugin needs no API; `test/sessions.test.js` checks the installed
  plugin still has them, and the app says "codecompanion-agents.nvim changed" if not. Slow calls
  (listing, loading, deleting) start a job in Neovim that the server asks about every 200 ms. A
  session the phone opens is loaded hidden, and its history is drawn when the phone first reads the
  chat (Neovim draws a hidden chat's history only when it is shown). "Open in terminal" runs the CLI
  as the command of a new tmux window (`new-window -d`, so the desktop stays where it is) and marks
  the pane with `@agent_session`. For CLIs started by hand, and Claude Code always, the app reads
  their own traces (see Features → Sessions); closing one sends SIGTERM to the CLI process only.
- **Deleting** runs the plugin's `delete_session` (codecompanion-agents.nvim 313fc91 or later):
  `session/delete` to the agent, or for agy its conversation files and `conversation_summaries.db`
  rows, as agy's `f4` does. A Neovim started before that plugin version answers "restart it".
- **Open project**: `sesh list -j`, one entry per folder; opening runs `sesh connect <name>` with no
  terminal, so sesh creates the session and runs its startup script (`general.fish`), then fails to
  attach, which is what keeps the PC where it is. The server then waits up to 30 s for a Neovim in
  that tmux session. sesh runs under `systemd-run --user --scope`, so a tmux server it has to start
  belongs to your user session instead of the service: restarting the service, which stops
  everything that is the service's, leaves tmux and its sessions alone.
- **CLI agents**: tmux panes with one of the CLIs in their process tree (under a shell or a
  launcher, or the pane's own command); status from `workmux status --all --json`. Prompts go in with `tmux paste-buffer -p`
  (bracketed paste) and `send-keys`, after leaving tmux's scroll mode, which would take the keys.
- **Sending once**: every POST has an id (`X-Id`), and the server runs an id once. When the connection
  breaks before the answer, Chrome sends the request again by itself, and that copy gets the first
  one's answer. A message sent again keeps its id, and its agent keeps the id of the last one it got (the
  Neovim chat, or the tmux pane's `@agent_sent`): the app reads it with everything else, so it knows
  what arrived when no answer did. A request without an id (`curl`) just runs.
- **Terminals**: `tmux attach` in a pty (node-pty) over a WebSocket, drawn by xterm.js. Swipes
  become SGR mouse-wheel sequences when tmux reports the mouse. While the phone is over 1 MB behind,
  the server stops reading tmux.
- **Updates**: every API answer carries the server's start time (`X-Build`); an open app that sees
  it change (the server was restarted with new code) reloads itself, so the phone never runs old
  code. Drafts are kept.
- **Data**: an open chat is read again every 1.5 s. What the phone already has, a chat where nothing
  changed or the app's files at a start, isn't sent again (it says which it has: `ETag`), and the
  rest is gzipped. The terminals' code (xterm.js, larger than all the rest) loads after the app's own.
- **Alerts**: every 5 s the server compares each agent's status with the last one and pushes on
  "needs you" and on "finished".

| File | What |
| --- | --- |
| `server.js` | the server: static files, the API, terminals, alerts |
| `guard.js` | which requests are allowed (Host/Origin, and which account or device sent them), and which agent names and session ids reach a CLI |
| `alerts.js` | which status changes send an alert |
| `clis.js` | which agent CLIs run, and which session each holds |
| `titles.js` | a CLI's session name from its pane title |
| `popup.js` | the Lua that shows Neovim's open popup to the phone and answers it |
| `sessions.js` | the Lua for Sessions (codecompanion-agents.nvim's picker helpers) |
| `public/index.html`, `app.js`, `style.css` | the app |
| `public/md.js` | `esc()` and the Markdown renderer for agent answers (escapes everything first) |
| `public/mic.js`, `public/mic-worklet.js` | The mic button: the sound to Google, and its text into the box next to it while you type |
| `public/sw.js` | service worker: shows push notifications, opens the app on tap |
| `public/manifest.webmanifest`, `icon*.png`, `icon.svg` | what makes it installable |
| `agent-console.service` | the systemd user service |
| `test/` | `npm test` |

## Troubleshooting

| Problem | Fix |
| --- | --- |
| The page says `{"error":"forbidden"}` | The guard refused the request's Host/Origin: open the app by its `https://<pc>.<tailnet>.ts.net` address, not the IP. |
| The page says "Only for the account it runs as…" | On the PC, open `http://localhost:7681` in your own account. On the phone, check that Tailscale is connected. |
| The page doesn't load at all | Is the phone connected in Tailscale? Does `systemctl --user status agent-console` show it running and `tailscale serve status` show the proxy? |
| "This app cannot be installed" | Chrome on Android builds an app package through Google, which can't reach a private address. Use **Add to Home screen → Create shortcut**. |
| "Notifications are blocked" | Allow notifications for the site (Chrome → ⋮ → Settings → Site settings → Notifications) and for Chrome (Android Settings → Apps → Chrome), then tap Turn on again. |
| An alert arrives twice | `journalctl --user -u agent-console \| grep alert:` lists every alert sent, with the agent and chat: two lines mean the server sent two (say which), one line means the phone showed it twice. |
| Alerts never arrive | Phones without Google Play services can't get Web Push. Check `journalctl --user -u agent-console` for `push:` errors. |
| An agent CLI is missing | Is it running inside tmux? The list only has CLIs in tmux panes. |
| A CLI always shows "done" | workmux hears of a CLI at its first prompt; check `workmux setup` was run for that agent. |
| A Neovim chat is missing | Neovim must be running with CodeCompanion loaded; its socket is in `$XDG_RUNTIME_DIR`. |
| Swiping doesn't scroll | tmux needs `set -g mouse on`. |
| A `\` command did nothing | It is waiting in a Neovim file picker: tap **Finish it**, or open the Terminal tab. |
| "Needs you" but no card | The popup opened in the first 5 s after Neovim started, before the server wrapped it, or it is not a `vim.ui` popup: tap **Answer** to finish it in the Terminal tab. |
| "Already answered in Neovim" | Someone answered it at the desk first; nothing to do. |
| "Not sent" | The agent doesn't have that message (the connection dropped, or the PC was off): open it and tap Send again. It can't go in twice. |
| Sessions: "No Neovim with the AI chat is open" | Sessions need a Neovim started with your config (codecompanion-agents.nvim loaded), e.g. a sesh session's editor window. |
| Sessions: "codecompanion-agents.nvim changed" | The plugin renamed a function the app uses: run `npm test` (`test/sessions.test.js` names it) and update `sessions.js`. |
| Sessions: an agent is missing from the list or from New | Codex is listed only once logged in (`~/.codex/auth.json`), as in Neovim. |
| Sessions: "The CLI didn't start in tmux" | The CLI exited at once: is it on tmux's `PATH`, and does it still have that session? Run the resume command (Features → Sessions) in a tmux window to see its error. |
| A session vanished or changed and you don't know why | `journalctl --user -u agent-console \| grep session:` lists every open, close, delete, new and tmux kill from the phone, with its result. |
| Open project: "…is open, but no Neovim with the AI chat started in it" | The session runs without a Neovim (it was started some other way, or Neovim was quit): tap **Terminal** and start `nvim` in its editor window. |
| Deleting an agy session: "agy still has it open somewhere" | An agy CLI or chat has that conversation open: close it there, or use the app's close-the-CLI option. |
| Deleting: "This Neovim runs an older codecompanion-agents.nvim" | That Neovim was started before the plugin could delete for the phone: restart it (its chats come back with `:CodeCompanionRestore`). |
| Sessions: "Couldn't check if it's open somewhere else" | tmux failed, or a Neovim is stuck (a running `:!` command, or paused with `Ctrl-Z`): free it on the PC, then try again. |
| Sessions: a terminal shows a trust question | The CLI asks once per folder it hasn't seen; answer it there (tap the terminal or use the keys under it). |
| Neovim's icons are boxes | The font files in `server.js`'s `STATIC` are missing: install the font packages from step 1. |
| The service won't start: `EADDRINUSE` | Something else uses port 7681 (an old `node server.js` in a terminal?). |

## Tests

```bash
npm test
```

`test/guard.test.js` checks which requests are allowed (also from which account) and that a session id can't become a CLI flag, `test/md.test.js` that nothing in an agent's
answer becomes HTML (and the Markdown it renders), `test/alerts.test.js` when an alert is sent, `test/titles.test.js` a CLI's session name, `test/clis.test.js` which CLI runs which session, `test/server.test.js` (needs `npm install`)
the real server with stand-ins for tmux, workmux and Neovim (and real Neovims: a paused one, ones with fake chats, one for `@` files, one running `\` commands, one sending through the installed CodeCompanion's own prompt and queue) and the chat view, a message whose answer gets lost and the mic button in a headless Chrome, with a stand-in for Google (skipped without `/usr/bin/google-chrome-stable`), `test/popup.test.js` (runs `nvim --headless --clean`)
that the phone sees Neovim's open popup and that an answer reaches it exactly once, and
`test/sessions.test.js` the Sessions Lua against a fake plugin and that the installed
codecompanion-agents.nvim (`~/.local/share/nvim/lazy/`) still has the helpers it uses.
The rest was checked by hand against real Neovim chats, CLIs and tmux.

## Known limits

- A chat shows its last 40 messages; the earlier ones are in Neovim.
- Alerts fire even while you're at the desk.
- A chat that finishes again within 20 s of its last "finished" alert (a quick follow-up) sends no
  second one.
- The server looks every 5 s: a turn that starts and ends between two looks sends no "finished", and
  an agent you answer that needs you again before the next look sends no second "needs you".
- A CLI counts as "done" until its first prompt (that's when workmux hears of it).
- Opening a CLI agent shows its window on the desktop too; a window with several panes shows them
  all.
- A popup that opens in the first 5 s after Neovim starts (before the server first looks at it)
  shows only in Neovim.
- An agent CLI's own questions and approvals stay in its terminal (Answer opens it there).
- The `/` menu lists Neovim chats' commands only; in a CLI, its own menu shows in the terminal.
- Sessions are listed per Neovim: a project with no Neovim open can't be managed from the phone.
- A Codex CLI's session is found only when the app started it (Codex wasn't logged in to check what
  it leaves), and an OpenCode CLI's only once its pane title matches the session name (after its
  first prompt).
- The Sessions list refreshes when you open the tab, tap its refresh button, or act on a
  session, not on its own (listing wakes every agent's process).
- Sessions rely on codecompanion-agents.nvim's internal function names (see How it works).
- Open project relies on sesh creating the session before it tries to attach (sesh 2.34).
