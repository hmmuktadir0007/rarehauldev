/**
 * Server-only catalogue access. Reads the FULL seed file, which contains
 * the seeded staff users (including the Argon2id password hash).
 * NEVER import this module (or seed-data.json) from client components —
 * the hash would be bundled into browser JavaScript.
 */
import seedData from "@ecommerce/db/seed/seed-data.json";

export interface SeedUser {
  id: string;
  email: string;
  name: string;
  role: string;
  passwordHash: string;
}

export const users = seedData.users as SeedUser[];
