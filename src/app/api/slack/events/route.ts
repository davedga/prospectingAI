import { after, NextResponse } from "next/server";
import { postMessage, verifySlackSignature } from "@/lib/slack";
import { parseRequest } from "@/research/intent";
import { findJobFor, handleRequest, HELP_TEXT } from "@/research/actions";
import { attachResultsFile } from "@/research/deliver";
import { kickStep, resumeStalledJobs } from "@/research/runner";

export const maxDuration = 60;

type SlackEvent = {
  type: string;
  subtype?: string;
  user?: string;
  bot_id?: string;
  text?: string;
  channel: string;
  channel_type?: string;
  ts: string;
  thread_ts?: string;
};

// Slack Events API: answers @mentions in channels and direct messages.
// Must ack within 3s, so all work happens in after().
export async function POST(request: Request) {
  const raw = await request.text();
  if (!verifySlackSignature(raw, request.headers.get("x-slack-request-timestamp"), request.headers.get("x-slack-signature"))) {
    return NextResponse.json({ error: "Bad signature." }, { status: 401 });
  }
  const body = JSON.parse(raw) as { type: string; challenge?: string; event?: SlackEvent };
  if (body.type === "url_verification") return NextResponse.json({ challenge: body.challenge });
  // Slack retries if we were slow; the first delivery is already being handled.
  if (request.headers.get("x-slack-retry-num")) return NextResponse.json({ ok: true });

  const ev = body.event;
  const isMention = ev?.type === "app_mention";
  const isDm = ev?.type === "message" && ev.channel_type === "im" && !ev.subtype && !ev.bot_id;
  if (!ev || !(isMention || isDm) || ev.bot_id) return NextResponse.json({ ok: true });

  const text = (ev.text ?? "").replace(/<@[A-Z0-9]+>/g, "").trim();
  const thread = ev.thread_ts ?? ev.ts;

  after(async () => {
    try {
      if (!text) return void (await postMessage(ev.channel, HELP_TEXT, thread));
      // Give the router the latest request in this thread/channel so
      // follow-ups ("where is the file?", "email it to …") resolve to it.
      const prev = await findJobFor({ slackChannel: ev.channel, slackThread: thread }).catch(() => null);
      const parsed = await parseRequest(text, { previousRequest: prev ? { text: prev.requestText, status: prev.status } : null });
      const result = await handleRequest(parsed, {
        requestText: text,
        source: "slack",
        requestedBy: ev.user ?? null,
        slackChannel: ev.channel,
        slackThread: thread,
      });
      await postMessage(ev.channel, result.text, thread);
      if (result.type === "job") await kickStep(result.jobId);
      else {
        if (result.type === "results") await attachResultsFile(result.jobId, ev.channel, thread);
        await resumeStalledJobs();
      }
    } catch (e) {
      console.error("Slack request failed", e);
      await postMessage(ev.channel, `Sorry, something went wrong: ${String(e).slice(0, 200)}`, thread).catch(() => null);
    }
  });
  return NextResponse.json({ ok: true });
}
