/**
 * Hosting support: Render's own address is used when PUBLIC_BASE_URL is empty, and the
 * household setup restores itself from EARSHOT_SEED into an empty database, once.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_PATH = ":memory:";
process.env.PUBLIC_BASE_URL = "";
process.env.RENDER_EXTERNAL_URL = "https://earshot-test.onrender.com/";
process.env.LOG_LEVEL = "error";
process.env.EARSHOT_SEED = JSON.stringify({
  household: { protectedName: "Asha", protectedPhone: "+919800000001", bankName: "Community Bank", bankPhone: "+18005550100" },
  contacts: [{ name: "Ravi Rao", relationship: "son", phone: "+919800000002" }],
});

const { config, publicHttpUrl } = await import("./config.js");
const { getHousehold, listContacts, saveHousehold } = await import("./db.js");
const { applySeed, exportSeed } = await import("./seed.js");

test("Render's address is used when PUBLIC_BASE_URL is empty", () => {
  assert.equal(config.PUBLIC_BASE_URL, "https://earshot-test.onrender.com");
  assert.equal(publicHttpUrl("/twilio/voice/inbound"), "https://earshot-test.onrender.com/twilio/voice/inbound");
});

test("the seed restores an empty database once, and round-trips", () => {
  applySeed();
  assert.equal(getHousehold().protectedName, "Asha");
  assert.equal(getHousehold().protectedPhone, "+919800000001");
  assert.deepEqual(listContacts().map((c) => [c.name, c.relationship, c.notify, c.verifier]), [["Ravi Rao", "son", true, true]]);

  // A setup changed in the dashboard is never overwritten by the seed.
  saveHousehold({ protectedName: "Asha R" });
  applySeed();
  assert.equal(getHousehold().protectedName, "Asha R");
  assert.equal(listContacts().length, 1);

  const out = exportSeed();
  assert.equal(out.household?.protectedName, "Asha R");
  assert.equal(out.contacts[0]?.phone, "+919800000002");
  assert.ok(!("safeWord" in (out.household ?? {})), "safe words are never exported");
});
