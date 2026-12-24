import { test } from "node:test";
import assert from "node:assert/strict";
import { containsSafeWord, detectDisclosure, detectTactics, isWakeWord, normalizeSpokenDigits, redact, scoreTactics, wantsToContinue, wantsToEnd } from "./rules.js";

test("normalizes spoken digits into numerals", () => {
  assert.equal(normalizeSpokenDigits("four one two two"), "4122");
  assert.equal(normalizeSpokenDigits("it is 4 1 2 2-3 3"), "it is 412233");
  assert.equal(normalizeSpokenDigits("I went to the store for milk"), "I went to the store for milk");
  assert.equal(normalizeSpokenDigits("five oh two"), "502");
});

test("detects a disclosure lead-in before any digits are spoken", () => {
  assert.deepEqual(detectDisclosure("okay my social security number is"), { kind: "ssn", digitCount: 0 });
  assert.equal(detectDisclosure("the code is four four")?.kind, "code");
  assert.equal(detectDisclosure("four one two two three three four four")?.kind, "digits");
  assert.equal(detectDisclosure("I have two grandchildren and one dog"), null);
});

test("redacts long digit runs, spoken or written", () => {
  assert.equal(redact("my card is 4111 1111 1111 1111"), "my card is [16 digits redacted]");
  assert.equal(redact("it's five five five one two three four"), "it's [7 digits redacted]");
  assert.equal(redact("call me at 9 tomorrow"), "call me at 9 tomorrow");
});

test("detects classic scam tactics", () => {
  const ids = detectTactics("You need to buy Apple gift cards right now and don't tell anyone at the bank").map((h) => h.id);
  assert.ok(ids.includes("payment_gift_card"));
  assert.ok(ids.includes("urgency"));
  assert.ok(ids.includes("secrecy"));
  assert.equal(detectTactics("Hi Mom, just calling to say I'll be home for dinner").length, 0);
});

test("scores tactics with diminishing returns", () => {
  assert.equal(scoreTactics([]), 0);
  const one = scoreTactics(["payment_gift_card"]);
  const two = scoreTactics(["payment_gift_card", "secrecy"]);
  assert.ok(two > one && two < 100);
  assert.equal(scoreTactics(["urgency", "urgency"]), scoreTactics(["urgency"]));
});

test("recognises guardian controls and safe words", () => {
  assert.ok(isWakeWord("Guardian, is this real?"));
  assert.ok(wantsToContinue("okay put them back on"));
  assert.ok(wantsToEnd("please hang up on them"));
  assert.ok(containsSafeWord("Grandma the word is Blue Pelican, I promise", "blue pelican"));
  assert.ok(!containsSafeWord("blue", "blue pelican"));
});

test("detects offers to hand over codes and numbers", () => {
  assert.equal(detectDisclosure("Should I read you the code you just texted?")?.kind, "code");
  assert.equal(detectDisclosure("let me give you my card number")?.kind, "card");
  assert.equal(detectDisclosure("I can tell you my social security number")?.kind, "ssn");
  assert.equal(detectDisclosure("okay, here's my pin")?.kind, "pin");
  // Ordinary talk about codes or cards is not an offer.
  assert.equal(detectDisclosure("I never give out my details on the phone"), null);
  assert.equal(detectDisclosure("what code are you talking about?"), null);
  assert.equal(detectDisclosure("I'll give you a call back"), null);
});
