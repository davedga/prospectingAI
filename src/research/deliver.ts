import "server-only";
import { prisma } from "@/lib/prisma";
import { postMessage, uploadFile } from "@/lib/slack";
import { sendGmailMessage } from "@/lib/gmail";
import { buildResultsWorkbook } from "./excel";
import type { BrandResult, RejectedBrand } from "./types";

export function appBaseUrl() {
  const u = process.env.APP_URL || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : "http://localhost:3000");
  return u.replace(/\/$/, "");
}

export function resultsLink(job: { id: string; accessToken: string }) {
  return `${appBaseUrl()}/api/research/jobs/${job.id}?format=xlsx&token=${job.accessToken}`;
}

export function resultsFilename(job: { kind: string; createdAt: Date; id: string }) {
  return `DGA_research_${job.kind}_${job.createdAt.toISOString().slice(0, 10)}_${job.id.slice(-5)}.xlsx`;
}

// Attach the Excel file in a Slack thread. Never throws: every results
// message also carries a download link, so a failed upload (e.g. a missing
// files:write scope) can't leave the user without the file again.
export async function attachResultsFile(jobId: string, channel: string, threadTs?: string | null) {
  try {
    const { job, results, buffer } = await workbookForJob(jobId);
    if (!results.length) return false;
    await uploadFile({ channel, threadTs, filename: resultsFilename(job), data: buffer });
    return true;
  } catch (e) {
    console.error(`Slack file upload for research job ${jobId} failed`, e);
    return false;
  }
}

export async function emailResults(job: { id: string; accessToken: string; requestText: string }, to: string, text: string) {
  if (!process.env.ADMIN_EMAIL) throw new Error("ADMIN_EMAIL is not set, so results can't be emailed.");
  await sendGmailMessage({
    from: process.env.ADMIN_EMAIL,
    to,
    subject: `Research results: ${job.requestText.slice(0, 70)}`,
    text: `${text.replace(/\*/g, "")}\n\nDownload the Excel file: ${resultsLink(job)}`,
  });
}

export async function workbookForJob(jobId: string) {
  const job = await prisma.researchJob.findUniqueOrThrow({ where: { id: jobId } });
  const state = (job.state ?? {}) as { rejected?: RejectedBrand[]; notes?: string[] };
  const results = ((job.results ?? (job.state as { results?: BrandResult[] })?.results) ?? []) as BrandResult[];
  return {
    job,
    results,
    buffer: buildResultsWorkbook({ request: job.requestText, results, rejected: state.rejected ?? [], notes: state.notes ?? [] }),
  };
}

function summarize(results: BrandResult[], rejected: RejectedBrand[], notes: string[]) {
  const ig = results.filter((r) => r.instagramUrl).length;
  const pocs = results.reduce((n, r) => n + r.pocs.length, 0);
  const emails = results.reduce((n, r) => n + r.pocs.filter((p) => p.email).length, 0);
  const lines = results.slice(0, 15).map((r) => {
    const p = r.pocs[0];
    return `• *${r.brand}*${r.instagramUrl ? ` — ${r.instagramUrl}` : r.igCheck === "not_found" ? " — IG not found" : ""}${r.tiktokShop ? ` · ${r.tiktokShop}` : ""}${p ? ` · ${p.name} (${p.title})${p.email ? ` ${p.email}` : ""}` : ""}`;
  });
  return [
    `Done: ${results.length} brand${results.length === 1 ? "" : "s"}, ${ig} with a verified Instagram link${pocs ? `, ${pocs} POCs (${emails} with email)` : ""}.${rejected.length ? ` ${rejected.length} candidates left out (see the "Left out" tab).` : ""}`,
    ...notes.map((n) => `_${n}_`),
    ...lines,
    results.length > 15 ? `…and ${results.length - 15} more in the file.` : "",
  ].filter(Boolean).join("\n");
}

// Post the finished job back to wherever it came from.
export async function deliverJob(jobId: string) {
  const { job, results } = await workbookForJob(jobId);
  const state = (job.state ?? {}) as { rejected?: RejectedBrand[]; notes?: string[] };
  const text =
    job.status === "failed"
      ? `Sorry, that request failed: ${job.error?.slice(0, 300)}${results.length ? `\nPartial results (${results.length} brands) attached.` : ""}`
      : summarize(results, state.rejected ?? [], state.notes ?? []);
  await prisma.researchJob.update({ where: { id: jobId }, data: { summary: text } });

  // Email first so a Slack problem can't block it.
  if (job.emailTo) await emailResults(job, job.emailTo, text).catch((e) => console.error("Results email failed", e));
  if (job.slackChannel) {
    // Download link right under the headline, so it survives Slack's length cap
    // and works even if the file upload below fails.
    const [head, ...rest] = text.split("\n");
    const withLink = results.length ? [head, `📎 <${resultsLink(job)}|Download the Excel file>`, ...rest].join("\n") : text;
    await postMessage(job.slackChannel, withLink, job.slackThread);
    if (results.length) await attachResultsFile(job.id, job.slackChannel, job.slackThread);
  }
}
