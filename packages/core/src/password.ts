/**
 * Passwords — spec §14: Argon2id, minimum 10 characters for admin accounts.
 */
import argon2 from "argon2";

export const MIN_ADMIN_PASSWORD_LENGTH = 10;

export function validateAdminPassword(password: string): string | null {
  if (password.length < MIN_ADMIN_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_ADMIN_PASSWORD_LENGTH} characters`;
  }
  return null;
}

export async function hashPassword(password: string): Promise<string> {
  const err = validateAdminPassword(password);
  if (err) throw new Error(err);
  return argon2.hash(password, { type: argon2.argon2id });
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, password);
  } catch {
    return false;
  }
}
