import { test } from "node:test";
import assert from "node:assert/strict";
import { matchFiles } from "../files.js";

const files = ["README.md", "src/", "src/server.js", "src/readme-notes.md", "test/guard.test.js", "docs/really-deep/rm.md"];

test("a name that starts with the query comes first, shorter paths before longer", () => {
  assert.deepEqual(matchFiles(files, "read").slice(0, 2), ["README.md", "src/readme-notes.md"]);
});

test("then paths that contain it, then letters in order", () => {
  assert.deepEqual(matchFiles(files, "guard"), ["test/guard.test.js"]);
  assert.deepEqual(matchFiles(files, "srvjs"), ["src/server.js"]);
});

test("folders match by name, no query lists everything up to the limit", () => {
  assert.ok(matchFiles(files, "src").includes("src/"));
  assert.equal(matchFiles(files, "").length, files.length);
  assert.equal(matchFiles(files, "", 2).length, 2);
  assert.deepEqual(matchFiles(files, "zzz"), []);
});
