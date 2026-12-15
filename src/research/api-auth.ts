import { timingSafeEqual } from "node:crypto";

// API key for non-Slack callers (e.g. Cameron's AI system). Disabled until
// RESEARCH_API_KEY is set.
export function apiKeyOk(request: Request): boolean {
  const key = process.env.RESEARCH_API_KEY;
  const got = request.headers.get("x-api-key");
  if (!key || !got) return false;
  const a = Buffer.from(key);
  const b = Buffer.from(got);
  return a.length === b.length && timingSafeEqual(a, b);
}
