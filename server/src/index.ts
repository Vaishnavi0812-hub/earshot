import { buildServer } from "./app.js";
import { config, features, securityProblems } from "./config.js";
import { pruneDemoCalls } from "./db.js";
import { logger } from "./log.js";
import { applySeed } from "./seed.js";

const log = logger("server");

async function main() {
  const problems = securityProblems();
  if (problems.length) {
    for (const p of problems) log.error(p);
    throw new Error("Refusing to start with unsafe settings (see above).");
  }
  const app = await buildServer();
  applySeed();
  const prune = () => {
    const n = pruneDemoCalls(24 * 60 * 60_000);
    if (n) log.info(`pruned ${n} old public demo calls`);
  };
  prune();
  setInterval(prune, 60 * 60_000).unref();
  await app.listen({ port: config.PORT, host: config.HOST });
  log.info(`Earshot listening on :${config.PORT}`);
  const off = Object.entries({
    "Twilio credentials": features.twilio,
    "public https URL": features.publicUrl,
    "Twilio Verify": features.verify,
    "language model": features.llm,
    "dashboard access code": features.auth,
  })
    .filter(([, on]) => !on)
    .map(([name]) => name);
  if (off.length) log.warn(`Not configured: ${off.join(", ")}. Related features run in clearly labelled fallback modes.`);
}

main().catch((err) => {
  log.error("failed to start", err);
  process.exit(1);
});
