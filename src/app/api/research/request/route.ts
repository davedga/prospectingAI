import { NextResponse } from "next/server";
import { parseRequest } from "@/research/intent";
import { handleRequest } from "@/research/actions";
import { kickStep } from "@/research/runner";
import { apiKeyOk } from "@/research/api-auth";
import { appBaseUrl } from "@/research/deliver";
import type { ResearchRequest } from "@/research/types";

export const maxDuration = 60;

// Plain HTTP entry point, independent of Slack.
//   POST { "text": "Find 50 beauty brands with IG links" }        natural language
//   POST { "request": { "kind": "research_brands", ... } }          structured (see src/research/types.ts)
// Long requests return { jobId, statusUrl }; poll statusUrl (GET, same x-api-key).
export async function POST(request: Request) {
  if (!apiKeyOk(request)) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  const body = (await request.json().catch(() => ({}))) as { text?: string; request?: ResearchRequest; requestedBy?: string };
  if (!body.text && !body.request) return NextResponse.json({ error: "Send { text } or { request }." }, { status: 400 });

  const parsed = body.request ?? (await parseRequest(body.text!));
  const result = await handleRequest(parsed, {
    requestText: body.text ?? JSON.stringify(body.request),
    source: "api",
    requestedBy: body.requestedBy ?? "api",
  });
  if (result.type === "job") {
    await kickStep(result.jobId);
    return NextResponse.json({ ...result, parsed, statusUrl: `${appBaseUrl()}/api/research/jobs/${result.jobId}` }, { status: 202 });
  }
  return NextResponse.json({ ...result, parsed });
}
