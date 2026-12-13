// The best matches for what was typed after "@": the name first, then anywhere in the path, then
// the letters in order (fuzzy).
export function matchFiles(files, query, limit = 30) {
  const q = query.toLowerCase();
  const scored = [];
  for (const f of files) {
    const path = f.toLowerCase();
    const name = path.replace(/\/$/, "").split("/").pop();
    let score;
    if (!q) score = 0;
    else if (name.startsWith(q)) score = 0;
    else if (path.includes(q)) score = 1;
    else {
      let i = 0;
      for (const ch of path) if (ch === q[i]) i++;
      if (i < q.length) continue;
      score = 2;
    }
    scored.push([score, f.length, f]);
  }
  scored.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return scored.slice(0, limit).map((s) => s[2]);
}
