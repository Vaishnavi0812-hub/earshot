import { buildServer } from "./app.js";
import { config, features } from "./config.js";
import { logger } from "./log.js";

const log = logger("server");

async function main() {
  const app = await buildServer();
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
