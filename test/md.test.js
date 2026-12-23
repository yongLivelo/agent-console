import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

// public/md.js is a plain browser script: run it as the page does and take its functions
const ctx = {};
vm.runInNewContext(fs.readFileSync(new URL("../public/md.js", import.meta.url), "utf8") + ";this.md = md; this.esc = esc;", ctx);
const { md, esc } = ctx;

test("nothing in a message becomes HTML", () => {
  for (const evil of ["<img src=x onerror=alert(1)>", "<script>alert(1)</script>", "**<b onclick=x>**", "`<svg onload=x>`"]) {
    assert.doesNotMatch(md(evil), /<(img|script|svg)|<b onclick/, evil);
  }
  assert.equal(esc(`<"'&>`), "&lt;&quot;&#39;&amp;&gt;");
});

test("links: only http(s), and the address can't leave its attribute", () => {
  assert.doesNotMatch(md("[x](javascript:alert(1))"), /<a /);
  assert.doesNotMatch(md('[x](https://a.example/"onmouseover=alert(1))'), /"onmouseover/);
  assert.match(md("[docs](https://example.com/a)"), /<a href="https:\/\/example.com\/a" target="_blank" rel="noopener">docs<\/a>/);
});

test("fences, inline code, bold, headings, lists and quotes", () => {
  assert.equal(md("```js\nlet a = 1 < 2;\n```"), "<pre>let a = 1 &lt; 2;</pre>");
  assert.equal(md("use `**x**` and **bold**"), "<p>use <code>**x**</code> and <b>bold</b></p>");
  assert.equal(md("## Title"), "<h3>Title</h3>");
  assert.equal(md("- a\n- b\n\n1. c"), "<ul><li>a</li><li>b</li></ul><ol><li value=\"1\">c</li></ol>");
  assert.equal(md("> quoted"), "<blockquote>quoted</blockquote>");
  assert.equal(md("one\ntwo"), "<p>one<br>two</p>");
});

test("a fence under a list item is code, and only its own closing line ends it", () => {
  const li = (n, text) => `<ol><li value="${n}">${text}</li></ol>`;
  // its own indent goes, the code's stays
  assert.equal(md("1. x\n   ```sh\n   rm -rf build/**/x **y**\n     z\n   ```\n2. y"), li(1, "x") + "<pre>rm -rf build/**/x **y**\n  z</pre>" + li(2, "y"));
  assert.equal(md("1. ```sh\n   ls\n   ```\n**b**"), li(1, "") + "<pre>ls</pre><p><b>b</b></p>");
  assert.equal(md("```md\n1. x\n   ```sh\n   ls\n   ```\n```\n**b**"), "<pre>1. x\n   ```sh\n   ls\n   ```</pre><p><b>b</b></p>");
  assert.equal(md("````md\n```\nx\n```\n````\n**b**"), "<pre>```\nx\n```</pre><p><b>b</b></p>");
  assert.equal(md("text\n```js\nlet a"), "<p>text</p><pre>let a</pre>"); // still being written
});

test("numbered items keep the agent's numbers across blank lines, sub-lists and code", () => {
  const numbers = [...md("1. a\n\n2. b\n   - sub\n3. c\n```\nx\n```\n4. d").matchAll(/<li value="(\d+)">/g)].map((m) => m[1]);
  assert.deepEqual(numbers, ["1", "2", "3", "4"]);
});

test("tables", () => {
  const table = (head, ...rows) => `<div class="table"><table><thead>${head}</thead><tbody>${rows.join("")}</tbody></table></div>`;
  assert.equal(
    md("Before\n| A | B |\n|---|:-:|\n| **x** | `a \\| b`<br>c |\n| short |\n| 1 | 2 | extra |\nAfter"),
    "<p>Before</p>" +
      table(
        '<tr><th>A</th><th class="mid">B</th></tr>',
        '<tr><td><b>x</b></td><td class="mid"><code>a | b</code><br>c</td></tr>',
        '<tr><td>short</td><td class="mid"></td></tr>',
        '<tr><td>1</td><td class="mid">2</td></tr>',
      ) +
      "<p>After</p>",
  );
  // without outer bars, under a list item, and ending with the text
  assert.equal(md("- item\n\n  a | b\n  --- | --:\n  1 | 2"), "<ul><li>item</li></ul>" + table('<tr><th>a</th><th class="right">b</th></tr>', '<tr><td>1</td><td class="right">2</td></tr>'));
  // not tables: bars in a sentence, no row of dashes yet, a different number of cells, inside a fence
  assert.equal(md("a | b\nc | d"), "<p>a | b<br>c | d</p>");
  assert.doesNotMatch(md("| a | b |\n| - |") + md("```\n| a |\n|---|\n```"), /<table/);
  assert.doesNotMatch(md("| <img src=x> |\n|---|\n| <script>x</script> |"), /<(img|script)/);
});
