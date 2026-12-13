import { test } from "node:test";
import assert from "node:assert/strict";
import { cliTitle } from "../titles.js";

const claude = ["Claude Code", "claude_code", "claude"];
const opencode = ["OpenCode", "opencode", "opencode"];

test("a CLI's pane title is its session name, without its status mark or prefix", () => {
  assert.equal(cliTitle("✳ Running Claude here", "", claude, "pc"), "Running Claude here");
  assert.equal(cliTitle("⠐ Fixing the bug", "", claude, "pc"), "Fixing the bug"); // spinner while working
  assert.equal(cliTitle("OC | Saying the word", "", opencode, "pc"), "Saying the word");
});

test("defaults are not names: the CLI's own name, a shell's folder, the hostname", () => {
  assert.equal(cliTitle("✳ Claude Code", "", claude, "pc"), "");
  assert.equal(cliTitle("OpenCode", "", opencode, "pc"), "");
  assert.equal(cliTitle("pc", "", claude, "pc"), "");
  assert.equal(cliTitle("~/dotfiles", "", claude, "pc"), "");
  assert.equal(cliTitle("julio@pc:~", "", claude, "pc"), "");
  assert.equal(cliTitle("", "", claude, "pc"), "");
});

test("without a name of its own, the session name it was opened with", () => {
  assert.equal(cliTitle("pc", "Touch approved.txt", ["Antigravity", "agy", "agy"], "pc"), "Touch approved.txt");
  assert.equal(cliTitle("✳ Claude Code", "History of tea", claude, "pc"), "History of tea");
  assert.equal(cliTitle("✳ Newer topic", "History of tea", claude, "pc"), "Newer topic"); // the CLI's own name wins
});
