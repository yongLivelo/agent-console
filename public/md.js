// HTML from text, loaded before app.js (and by test/md.test.js): esc() for anything shown, md() for
// agent answers. Nothing in a message may become HTML: the app can type into your terminal.
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// Escaped first, so nothing in a message becomes HTML. Fences, headings, lists, quotes, inline
// code, bold and http(s) links.
function inline(text) {
  const codes = [];
  let s = esc(text).replace(/`([^`\n]+)`/g, (_, c) => `\u0000${codes.push(c) - 1}\u0000`);
  s = s.replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>");
  s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[i]}</code>`);
}

function md(text) {
  const out = [];
  let list = null;
  const close = () => list && (out.push(`</${list}>`), (list = null));
  text.split(/^```.*$/m).forEach((part, i) => {
    if (i % 2) return close(), out.push(`<pre>${esc(part.replace(/^\n|\n$/g, ""))}</pre>`);
    let para = [];
    const flush = () => para.length && (out.push(`<p>${para.map(inline).join("<br>")}</p>`), (para = []));
    for (const line of part.split("\n")) {
      let m;
      if (!line.trim()) flush(), close();
      else if ((m = /^#{1,6}\s+(.*)/.exec(line))) flush(), close(), out.push(`<h3>${inline(m[1])}</h3>`);
      else if ((m = /^\s*(?:[-*]|(\d+)\.)\s+(.*)/.exec(line))) {
        flush();
        const kind = m[1] ? "ol" : "ul";
        if (list !== kind) close(), out.push(`<${kind}>`), (list = kind);
        out.push(`<li${m[1] ? ` value="${m[1]}"` : ""}>${inline(m[2])}</li>`); // the agent's own number: a blank line or code ends the list
      } else if ((m = /^>\s?(.*)/.exec(line))) flush(), close(), out.push(`<blockquote>${inline(m[1])}</blockquote>`);
      else close(), para.push(line);
    }
    flush();
    close();
  });
  return out.join("");
}
