/**
 * robots.txt parsing — spec §8.1: fetch only if robots.txt allows it.
 *
 * Rules implemented (the subset that matters for a single-purpose
 * crawler):
 * - Groups start at `User-agent:` lines; several agent lines may belong
 *   to one group. A group applies when any of its agent tokens is `*`
 *   or matches our user-agent (case-insensitive, token is a prefix of
 *   the agent string, e.g. `rarehaulbot` matches `RarehaulBot/1.0 ...`).
 * - `Disallow:` / `Allow:` paths support `*` (any run of characters)
 *   and a trailing `$` (end of path). An empty `Disallow:` allows all.
 * - When several rules match a path, the LONGEST match wins; on a tie,
 *   Allow wins over Disallow (Google's interpretation).
 * - A path with no matching rule is allowed.
 */

interface RobotsRule {
  pattern: string;
  allow: boolean;
}

interface RobotsGroup {
  agents: string[];
  rules: RobotsRule[];
}

function parseRobotsTxt(text: string): RobotsGroup[] {
  const groups: RobotsGroup[] = [];
  let current: RobotsGroup | null = null;
  let seenRule = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.split("#")[0].trim();
    if (!line) continue;
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const field = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (field === "user-agent") {
      // A new agent line after rules starts a new group; consecutive
      // agent lines belong to the same group.
      if (!current || seenRule) {
        current = { agents: [], rules: [] };
        groups.push(current);
        seenRule = false;
      }
      current.agents.push(value.toLowerCase());
    } else if (field === "disallow" || field === "allow") {
      if (!current) continue; // rules before any agent are ignored
      seenRule = true;
      current.rules.push({ pattern: value, allow: field === "allow" });
    }
    // Other fields (Sitemap, Crawl-delay, ...) are ignored.
  }
  return groups;
}

function patternToRegExp(pattern: string): RegExp {
  // `*` → `.*`, trailing `$` anchors the end, otherwise prefix match.
  let body = "";
  for (const ch of pattern) {
    if (ch === "*") body += ".*";
    else if (ch === "$") body += "$";
    else body += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${body}`);
}

/**
 * True when the robots.txt allows `userAgent` to fetch `urlPath`
 * (pathname + query, e.g. "/products/tee?x=1").
 */
export function isAllowedByRobotsTxt(robotsTxt: string, userAgent: string, urlPath: string): boolean {
  const groups = parseRobotsTxt(robotsTxt);
  const ua = userAgent.trim().toLowerCase();
  // The agent token is the first word of our UA ("rarehaulbot").
  const uaToken = ua.split(/[\s/]/)[0];
  const matches = (token: string) => token === "*" || ua.startsWith(token) || uaToken === token;
  // The most specific group wins: when a named-agent group matches us,
  // the wildcard group does not apply (standard robots.txt behaviour).
  const named = groups.filter((g) => g.agents.some((token) => token !== "*" && matches(token)));
  const applicable = named.length > 0 ? named : groups.filter((g) => g.agents.some(matches));
  if (applicable.length === 0) return true; // no rules for us at all
  let best: { length: number; allow: boolean } | null = null;
  for (const group of applicable) {
    for (const rule of group.rules) {
      if (rule.pattern === "") continue; // empty Disallow = allow all
      if (!patternToRegExp(rule.pattern).test(urlPath)) continue;
      const length = rule.pattern.replace(/\*/g, "").length;
      if (!best || length > best.length || (length === best.length && rule.allow)) {
        best = { length, allow: rule.allow };
      }
    }
  }
  return best ? best.allow : true;
}
