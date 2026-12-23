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

test("numbered items keep the agent's numbers across blank lines, sub-lists and code", () => {
  const numbers = [...md("1. a\n\n2. b\n   - sub\n3. c\n```\nx\n```\n4. d").matchAll(/<li value="(\d+)">/g)].map((m) => m[1]);
  assert.deepEqual(numbers, ["1", "2", "3", "4"]);
});
