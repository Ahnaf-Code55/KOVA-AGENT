import test from "node:test";
import assert from "node:assert/strict";
import { trimOutput } from "../trim.mjs";

test("strips ANSI, trims trailing spaces and collapses consecutive duplicates", () => {
  const raw = [
    "\x1b[31merror[E0425]: cannot find value `x`\x1b[0m   ",
    "Compiling dep v1.0.0",
    "Compiling dep v1.0.0",
    "Compiling dep v1.0.0",
    "",
    "   ",
    "\x1b]0;build title\x07warning: unused variable  ",
    "warning: unused variable",
  ].join("\r\n");
  assert.equal(
    trimOutput(raw),
    "error[E0425]: cannot find value `x`\nCompiling dep v1.0.0 [x3]\nwarning: unused variable [x2]"
  );
});

test("keeps short logs in original order", () => {
  assert.equal(trimOutput("first\nsecond\nfirst\n"), "first\nsecond\nfirst");
  assert.equal(trimOutput(null), "");
  assert.equal(trimOutput(undefined), "");
});

test("prioritizes diagnostics when over the cap and reports omitted count", () => {
  const raw = ["info a", "warn one", "info b", "error two", "info c", "info d"].join("\n");
  assert.equal(
    trimOutput(raw, { maxLines: 3 }),
    "warn one\nerror two\n--- other lines ---\ninfo a\n... (3 more lines omitted)"
  );
});

test("handles cap smaller than the number of diagnostics", () => {
  const raw = ["info a", "error one", "warn two", "fail three", "info b"].join("\n");
  assert.equal(
    trimOutput(raw, { maxLines: 2 }),
    "error one\nwarn two\n... (3 more lines omitted)"
  );
});

test("sanitizes maxLines and caps large logs", () => {
  const raw = ["ok 1", "ERROR boom", ...Array.from({ length: 10 }, (_, i) => `ok ${i + 2}`)].join("\n");
  assert.equal(
    trimOutput(raw, { maxLines: 0 }),
    "ERROR boom\n... (11 more lines omitted)"
  );
  const many = Array.from({ length: 80 }, (_, i) => `line ${i}`).join("\n");
  const out = trimOutput(many);
  assert.ok(out.startsWith("line 0\nline 1\n"));
  assert.ok(out.endsWith("... (20 more lines omitted)"));
  assert.equal(out.split("\n").length, 61);
});
