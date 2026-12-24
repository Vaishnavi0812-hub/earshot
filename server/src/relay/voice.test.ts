import { test } from "node:test";
import assert from "node:assert/strict";
import { TagFilter } from "./voice.js";
import { classifyAnswer } from "../guardian/verification.js";

test("control tags are stripped from streamed speech, even when split across fragments", () => {
  const f = new TagFilter();
  const out = ["Okay fine, I'll go. [HAN", "GUP]"].map((x) => f.push(x)).join("") + f.flush();
  assert.equal(out, "Okay fine, I'll go. ");
  assert.ok(f.tags.has("HANGUP"));
});

test("ordinary brackets are spoken, not swallowed", () => {
  const f = new TagFilter();
  assert.equal(f.push("Press [one] now") + f.flush(), "Press [one] now");
  assert.equal(f.tags.size, 0);
});

test("verification answers: negations win over affirmations", () => {
  assert.equal(classifyAnswer("Yes, that's me"), "yes");
  assert.equal(classifyAnswer("No, it's not me, I'm at work"), "no");
  assert.equal(classifyAnswer("what? who is this"), "unclear");
  assert.equal(classifyAnswer("1"), "yes");
  assert.equal(classifyAnswer("NO"), "no");
});
