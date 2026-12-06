/**
 * Secret scanner — spec §14 (no CI pipeline exists for this repo, so the
 * scanner runs as a pre-commit hook and as `npm run secret-scan`).
 * Scans git-tracked files (or the files given as arguments) for secret
 * patterns: cloud keys, private keys, tokens, and real credential values
 * in env files. Exits 1 and lists every hit.
 *
 * This is a pattern scanner, not a guarantee: it catches the common
 * shapes. The allowlist in .gitleaks.toml covers the deliberate
 * non-secrets (dev seed email, .env.example placeholders, test fixtures).
 */
import { readFile, readdir } from "node:fs/promises";
import { execSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(fileURLToPath(import.meta.url), "..", "..");

const PATTERNS = [
  { name: "AWS access key", re: /AKIA[0-9A-Z]{16}/ },
  { name: "AWS secret key (40-char base64)", re: /(?<![A-Za-z0-9/+=])[A-Za-z0-9/+=]{40}(?![A-Za-z0-9/+=])/ },
  { name: "Private key block", re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  { name: "GitHub token", re: /gh[pousr]_[A-Za-z0-9]{36,}/ },
  { name: "Slack token", re: /xox[baprs]-[A-Za-z0-9-]{10,}/ },
  { name: "Stripe live secret key", re: /sk_live_[A-Za-z0-9]{16,}/ },
  // A quoted value after a key/token/secret name must look high-entropy
  // (mixed case and/or digits) — plain words like "different-secret-key"
  // in test fixtures are not secrets. The value test is case-SENSITIVE
  // (the name match is not), so it lives in `valueTest`, not the regex.
  { name: "Generic bearer/API token assignment", re: /(?:api[_-]?key|access[_-]?token|secret[_-]?key)\s*[:=]\s*['"]([A-Za-z0-9_\-]{20,})['"]/i, valueTest: (v) => /[a-z]/.test(v) && /[A-Z\d]/.test(v) },
  { name: "ENCRYPTION_KEY with a real value", re: /^ENCRYPTION_KEY=["']?[0-9a-f]{32,}["']?\s*$/m },
  { name: "NEXTAUTH_SECRET with a real value", re: /^NEXTAUTH_SECRET=["']?[A-Za-z0-9+/=]{32,}["']?\s*$/m },
  // A `$VARIABLE` reference is not a value — only a literal is a secret.
  // Anchored to the start of the line (env assignments live there); a
  // mid-line occurrence such as the sed extraction in the README is not
  // an assignment.
  { name: "Password in a .env file", re: /^\s*(?:\*\s*)?(?:ADMIN_SEED_PASSWORD|[A-Z0-9_]*_PASSWORD)=["']?(?!\$)(?!"\$).{8,}["']?\s*$/m },
];

const SKIP_DIRS = new Set(["node_modules", ".git", ".next", "coverage", "backups"]);
const SKIP_FILES = new Set(["package-lock.json", ".gitleaks.toml", "secret-scan.mjs"]);
const SKIP_EXTS = new Set([".map", ".png", ".jpg", ".jpeg", ".webp", ".avif", ".svg", ".pdf", ".woff", ".woff2"]);

function listFiles(dir) {
  const out = [];
  return (async function walk(d) {
    for (const entry of await readdir(d, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) await walk(join(d, entry.name));
      } else {
        const name = entry.name;
        if (SKIP_FILES.has(name)) continue;
        if ([...SKIP_EXTS].some((ext) => name.endsWith(ext))) continue;
        out.push(join(d, name));
      }
    }
    return out;
  })(dir);
}

function isSkippable(file) {
  const name = file.split("/").pop();
  if (SKIP_FILES.has(name)) return true;
  if ([...SKIP_EXTS].some((ext) => name.endsWith(ext))) return true;
  return false;
}

function trackedFiles() {
  try {
    const out = execSync("git ls-files", { cwd: ROOT, encoding: "utf-8" });
    return out.split("\n").filter(Boolean).map((f) => join(ROOT, f)).filter((f) => !isSkippable(f));
  } catch {
    return null;
  }
}

const targets = process.argv.slice(2);
let files;
if (targets.length > 0) {
  files = targets.map((t) => join(ROOT, t));
} else {
  // Default: only git-tracked files — what could actually be committed.
  // .env files are git-ignored; scan them explicitly when needed:
  //   node scripts/secret-scan.mjs .env apps/storefront/.env
  files = trackedFiles() ?? (await listFiles(ROOT));
}

const hits = [];
for (const file of files) {
  let text;
  try {
    text = await readFile(file, "utf-8");
  } catch {
    continue; // binary / unreadable — skipped, not a secret carrier we can read
  }
  // .env.example holds placeholders by design; scan it only for real-looking values.
  const isExample = file.endsWith(".env.example");
  for (const { name, re, valueTest } of PATTERNS) {
    if (isExample && (name.includes("ENCRYPTION_KEY") || name.includes("NEXTAUTH_SECRET") || name.includes("Password"))) continue;
    const m = text.match(re);
    // AWS documentation example keys (AKIAIOSFODNN7EXAMPLE /
    // wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY) are not secrets.
    if (m && m[0].includes("EXAMPLE")) continue;
    if (m && valueTest && !valueTest(m[1] ?? m[0])) continue;
    if (m) {
      hits.push({ file: file.slice(ROOT.length + 1), pattern: name, sample: m[0].slice(0, 40) });
    }
  }
}

if (hits.length > 0) {
  console.log(`SECRET SCAN: ${hits.length} hit(s) — refusing to proceed:`);
  for (const h of hits) console.log(` - ${h.file}: ${h.pattern} (${h.sample}…)`);
  process.exit(1);
}
console.log(`SECRET SCAN: clean (${files.length} files checked).`);
