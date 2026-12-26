import { z } from "zod";
import { config } from "./config.js";
import { getHousehold, hasSavedHousehold, listContacts, saveHousehold, upsertContact } from "./db.js";
import { logger } from "./log.js";

const log = logger("seed");

/**
 * The household setup as portable JSON. Free hosting plans often wipe the disk on restart;
 * putting this in EARSHOT_SEED restores the setup automatically. Safe words are left out,
 * so the seed never carries a secret the family hasn't chosen to put in their host settings.
 */
const phone = z.string().regex(/^\+[1-9]\d{6,14}$/);
const SeedSchema = z.object({
  household: z
    .object({
      protectedName: z.string().min(1).max(60),
      protectedPhone: phone.nullable().optional(),
      bankName: z.string().max(80).nullable().optional(),
      bankPhone: phone.nullable().optional(),
      announceProtection: z.boolean().optional(),
    })
    .optional(),
  contacts: z
    .array(
      z.object({
        name: z.string().min(1).max(80),
        relationship: z.string().max(40).default(""),
        phone,
        notify: z.boolean().default(true),
        verifier: z.boolean().default(true),
      }),
    )
    .max(20)
    .default([]),
});

export type Seed = z.infer<typeof SeedSchema>;

export function exportSeed(): Seed {
  const h = getHousehold();
  return {
    household: { protectedName: h.protectedName, protectedPhone: h.protectedPhone, bankName: h.bankName, bankPhone: h.bankPhone, announceProtection: h.announceProtection },
    contacts: listContacts().map(({ name, relationship, phone, notify, verifier }) => ({ name, relationship, phone, notify, verifier })),
  };
}

/** Restores EARSHOT_SEED into an empty database. Never overwrites a setup made in the dashboard. */
export function applySeed(): void {
  if (!config.EARSHOT_SEED) return;
  if (hasSavedHousehold() || listContacts().length) return;
  let raw: unknown;
  try {
    raw = JSON.parse(config.EARSHOT_SEED);
  } catch {
    log.error("EARSHOT_SEED is not valid JSON; ignoring it");
    return;
  }
  const parsed = SeedSchema.safeParse(raw);
  if (!parsed.success) {
    log.error("EARSHOT_SEED doesn't match the expected shape; ignoring it", parsed.error.issues.slice(0, 3));
    return;
  }
  if (parsed.data.household) saveHousehold(parsed.data.household);
  for (const c of parsed.data.contacts) upsertContact(c);
  log.info(`restored household setup from EARSHOT_SEED (${parsed.data.contacts.length} contacts)`);
}
