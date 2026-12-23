// HTML from text, loaded before app.js (and by test/md.test.js): esc() for anything shown, md() for
// agent answers. Nothing in a message may become HTML: the app can type into your terminal.
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// Escaped first, so nothing in a message becomes HTML. Fences, tables, headings, lists, quotes,
// inline code, bold and http(s) links.
function inline(text) {
  const codes = [];
  let s = esc(text).replace(/`([^`\n]+)`/g, (_, c) => `\u0000${codes.push(c) - 1}\u0000`);
  s = s.replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>");
  s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[i]}</code>`);
}

// A table row's cells; "\|" is a bar inside one
const cells = (row) => row.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "").split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));

function md(text) {
  const out = [];
  let list = null;
  let para = [];
  let fence = null; // the open one: { indent, ticks, code }
  const close = () => list && (out.push(`</${list}>`), (list = null));
  const flush = () => para.length && (out.push(`<p>${para.map(inline).join("<br>")}</p>`), (para = []));
  const pre = () => (close(), out.push(`<pre>${esc(fence.code.join("\n"))}</pre>`), (fence = null));
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    let m;
    if (fence) {
      // closed by a bare one at least as long and no deeper: a fence shown inside the code stays code
      if ((m = /^([ \t]*)(`{3,})\s*$/.exec(line)) && m[1].length <= fence.indent && m[2].length >= fence.ticks) pre();
      else fence.code.push(line.slice(Math.min(fence.indent, line.search(/\S|$/)))); // without the fence's own indent
      continue;
    }
    // under a list item it is indented, or follows the item's marker ("1. ```sh")
    if ((m = /^([ \t]*(?:(?:[-*]|\d+\.)[ \t]+)?)(`{3,})[^`]*$/.exec(line))) {
      fence = { indent: m[1].length, ticks: m[2].length, code: [] };
      line = m[1]; // the marker, if any, is an item of its own
    }
    // a table: its header row, then a row of dashes with as many cells (":" sets a column's side)
    const dashes = line.includes("|") && lines[i + 1]?.includes("|") ? cells(lines[i + 1]) : [];
    if (dashes.length && dashes.every((c) => /^:?-+:?$/.test(c)) && cells(line).length === dashes.length) {
      flush();
      close();
      const side = dashes.map((c) => (!c.endsWith(":") ? "" : c[0] === ":" ? ' class="mid"' : ' class="right"'));
      const row = (l, tag) => {
        const all = cells(l); // short rows are filled, extra cells dropped
        return `<tr>${side.map((s, n) => `<${tag}${s}>${(all[n] ?? "").split(/<br\s*\/?>/i).map(inline).join("<br>")}</${tag}>`).join("")}</tr>`;
      };
      let rows = "";
      const head = row(line, "th");
      for (i += 2; lines[i]?.includes("|"); i++) rows += row(lines[i], "td");
      i--;
      out.push(`<div class="table"><table><thead>${head}</thead><tbody>${rows}</tbody></table></div>`);
    } else if (!line.trim()) flush(), close();
    else if ((m = /^#{1,6}\s+(.*)/.exec(line))) flush(), close(), out.push(`<h3>${inline(m[1])}</h3>`);
    else if ((m = /^\s*(?:[-*]|(\d+)\.)\s+(.*)/.exec(line))) {
      flush();
      const kind = m[1] ? "ol" : "ul";
      if (list !== kind) close(), out.push(`<${kind}>`), (list = kind);
      out.push(`<li${m[1] ? ` value="${m[1]}"` : ""}>${inline(m[2])}</li>`); // the agent's own number: a blank line or code ends the list
    } else if ((m = /^>\s?(.*)/.exec(line))) flush(), close(), out.push(`<blockquote>${inline(m[1])}</blockquote>`);
    else close(), para.push(line);
  }
  if (fence) pre(); // still being written
  flush();
  close();
  return out.join("");
}
