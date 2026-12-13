// A CLI's session name: the title it gives its pane (Claude: "✳ Running Claude here", OpenCode:
// "OC | Saying hi"), without the leading status mark, spinner or "OC | "; not a shell's or tmux's
// default (a folder, the hostname, user@host) nor the CLI's bare name (names: the agent's label,
// adapter and command). Else saved: the session name the phone opened it with. agy never names its
// pane.
export function cliTitle(paneTitle, saved, names, host) {
  const raw = String(paneTitle || "");
  const t = raw.replace(/^[^\p{L}\p{N}]+/u, "").replace(/^OC \|\s*/, "").trim();
  const generic = !t || t === host || /^[~/]|^\S+@\S+/.test(raw) || names.some((n) => n && t.toLowerCase() === n.toLowerCase());
  return generic ? saved || "" : t;
}
