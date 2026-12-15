import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";

// Minimal Slack Web API client (no SDK dependency).
const API = "https://slack.com/api";

function token() {
  const t = process.env.SLACK_BOT_TOKEN;
  if (!t) throw new Error("SLACK_BOT_TOKEN is not set.");
  return t;
}

async function call<T = Record<string, unknown>>(method: string, body: Record<string, unknown>): Promise<T> {
  const res = await fetch(`${API}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8", Authorization: `Bearer ${token()}` },
    body: JSON.stringify(body),
  });
  const data = (await res.json()) as { ok: boolean; error?: string } & T;
  if (!data.ok) throw new Error(`Slack ${method} failed: ${data.error}`);
  return data;
}

// Verify Slack's request signature (v0 scheme), rejecting replays > 5 min.
export function verifySlackSignature(rawBody: string, timestamp: string | null, signature: string | null): boolean {
  const secret = process.env.SLACK_SIGNING_SECRET;
  if (!secret || !timestamp || !signature) return false;
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
  const expected = "v0=" + createHmac("sha256", secret).update(`v0:${timestamp}:${rawBody}`).digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function postMessage(channel: string, text: string, threadTs?: string | null) {
  return call<{ ts: string }>("chat.postMessage", {
    channel,
    text: text.length > 3900 ? text.slice(0, 3900) + "…" : text,
    thread_ts: threadTs ?? undefined,
    unfurl_links: false,
    unfurl_media: false,
  });
}

// Upload a file into a channel/thread (files.getUploadURLExternal flow).
export async function uploadFile(opts: {
  channel: string;
  threadTs?: string | null;
  filename: string;
  data: Buffer;
  title?: string;
  comment?: string;
}) {
  const up = await call<{ upload_url: string; file_id: string }>("files.getUploadURLExternal", {
    filename: opts.filename,
    length: opts.data.length,
  });
  // This step takes form/multipart, not JSON.
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(opts.data)]), opts.filename);
  const put = await fetch(up.upload_url, { method: "POST", body: form });
  if (!put.ok) throw new Error(`Slack file upload failed (${put.status})`);
  return call("files.completeUploadExternal", {
    files: [{ id: up.file_id, title: opts.title ?? opts.filename }],
    channel_id: opts.channel,
    thread_ts: opts.threadTs ?? undefined,
    initial_comment: opts.comment,
  });
}
