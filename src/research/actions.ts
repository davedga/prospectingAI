import "server-only";
import { prisma } from "@/lib/prisma";
import { buildDedupeIndex, normalizeBrand } from "@/lib/ig-lead-dedupe";
import { CONFIG_LABELS, getAllConfig, getConfig, resetConfig, setConfig } from "./config";
import { createJob, jobProgress } from "./jobs";
import type { ConfigKey, JobRequest, ResearchRequest } from "./types";

export const HELP_TEXT = `I research brands for DGA. Try:
• *Find brands:* "Find 50 beauty brands with Instagram links" / "Find 20 pet brands doing $5M+, with 2 POCs each (Founder, Head of Marketing)"
• *Look up brands:* "Get IG links and the CEO's email for Olaplex, Glossier, Saie"
• *Re-prospect:* "Re-prospect 30 brands from our database with 2 POCs each"
• *Exclusions:* "Add Brand X, Brand Y to the exclusion list" / "Remove Brand X from exclusions" / "Is Brand X excluded?"
• *Criteria & prompt:* "Show the qualification criteria" / "Add to the criteria: must sell on Amazon" / "Reset the criteria"
• *Status:* "How are my requests going?"
Results come back here as an Excel file. Add "email it to name@company.com" to also get a link by email.`;

export type ActionResult =
  | { type: "message"; text: string }
  | { type: "job"; jobId: string; text: string };

function describe(r: JobRequest): string {
  const pocs = r.pocs ? `, ${r.pocs.count} POC${r.pocs.count > 1 ? "s" : ""} each${r.pocs.titles.length ? ` (${r.pocs.titles.join(", ")})` : ""}` : "";
  if (r.kind === "find_brands")
    return `finding ${r.count} ${r.category ? `${r.category} ` : ""}brands${r.criteria ? ` (${r.criteria})` : ""}${r.includeIg ? " with verified Instagram links" : ""}${r.checkTiktokShop ? " + TikTok Shop status" : ""}${pocs}`;
  if (r.kind === "research_brands") return `looking up ${r.brands.length} brand${r.brands.length > 1 ? "s" : ""}${r.includeIg ? " (Instagram links" : " ("}${pocs ? pocs.replace(/^, /, r.includeIg ? ", " : "") : ""})`;
  return `re-prospecting ${r.brands?.length || r.count} prior prospect${(r.brands?.length || r.count) > 1 ? "s" : ""}${r.includeIg ? " with IG links checked" : ""}${pocs}`;
}

export function estimateMinutes(r: JobRequest) {
  const n = r.kind === "research_brands" ? r.brands.length : r.kind === "reprospect" ? (r.brands?.length || r.count) : r.count * 1.6;
  return Math.max(1, Math.round((n / 6) * 0.45 + 0.5));
}

export async function handleRequest(
  req: ResearchRequest,
  ctx: { requestText: string; source: "slack" | "api"; requestedBy?: string | null; slackChannel?: string | null; slackThread?: string | null }
): Promise<ActionResult> {
  switch (req.kind) {
    case "find_brands":
    case "research_brands":
    case "reprospect": {
      const job = await createJob({ request: req, ...ctx });
      return {
        type: "job",
        jobId: job.id,
        text: `On it: ${describe(req)}. Estimated ~${estimateMinutes(req)} min; I'll post progress and the Excel file here.${req.emailTo ? ` I'll also email a link to ${req.emailTo}.` : ""}`,
      };
    }
    case "exclusions":
      return { type: "message", text: await exclusions(req, ctx.requestedBy) };
    case "config":
      return { type: "message", text: await config(req, ctx.requestedBy) };
    case "job_status":
      return { type: "message", text: await status(ctx) };
    default:
      return { type: "message", text: (req.reason ? `${req.reason}\n\n` : "") + HELP_TEXT };
  }
}

async function exclusions(req: Extract<ResearchRequest, { kind: "exclusions" }>, by?: string | null) {
  const names = [...new Set(req.brands.map((b) => b.trim()).filter(Boolean))];
  if (req.action === "count" || !names.length) {
    const rows = await prisma.excludedBrand.groupBy({ by: ["category"], _count: true });
    return `Exclusion list: ${rows.map((r) => `${r._count} ${r.category}`).join(", ")}. New research never returns these, or brands already in the IG list or email pipeline.`;
  }
  if (req.action === "add") {
    for (const name of names)
      await prisma.excludedBrand.upsert({
        where: { name },
        update: { category: "do-not-contact", source: `slack:${by ?? "unknown"}` },
        create: { name, category: "do-not-contact", source: `slack:${by ?? "unknown"}` },
      });
    return `Added ${names.length} to the do-not-prospect list: ${names.join(", ")}.`;
  }
  if (req.action === "remove") {
    const all = await prisma.excludedBrand.findMany({ select: { id: true, name: true } });
    const keys = new Set(names.map(normalizeBrand));
    const hits = all.filter((r) => keys.has(normalizeBrand(r.name)));
    if (hits.length) await prisma.excludedBrand.deleteMany({ where: { id: { in: hits.map((h) => h.id) } } });
    const missed = names.filter((n) => !hits.some((h) => normalizeBrand(h.name) === normalizeBrand(n)));
    return `Removed ${hits.length} from the exclusion list${hits.length ? `: ${hits.map((h) => h.name).join(", ")}` : ""}.${missed.length ? ` Not on the list: ${missed.join(", ")}.` : ""}`;
  }
  const idx = await buildDedupeIndex();
  const excl = await prisma.excludedBrand.findMany({ select: { name: true, category: true } });
  const byKey = new Map(excl.map((e) => [normalizeBrand(e.name), e]));
  return names
    .map((n) => {
      const e = byKey.get(normalizeBrand(n));
      if (e) return `• ${n}: on the exclusion list (${e.category})`;
      return idx.has(n) ? `• ${n}: already in our database (IG list or email pipeline)` : `• ${n}: not excluded`;
    })
    .join("\n");
}

async function config(req: Extract<ResearchRequest, { kind: "config" }>, by?: string | null) {
  const key: ConfigKey = req.key ?? "qualification_criteria";
  if (req.action === "get" || (!req.value && req.action !== "reset")) {
    const all = await getAllConfig();
    return all
      .map((c) => `*${c.label}*${c.isDefault ? " (default)" : ` (edited by ${c.updatedBy ?? "someone"})`}:\n\`\`\`${c.value}\`\`\``)
      .join("\n\n");
  }
  if (req.action === "reset") {
    await resetConfig(key);
    return `${CONFIG_LABELS[key]} reset to the default:\n\`\`\`${await getConfig(key)}\`\`\``;
  }
  const value = req.action === "append" ? `${await getConfig(key)}\n- ${req.value!.replace(/^[-•]\s*/, "")}` : req.value!;
  await setConfig(key, value, by);
  return `${CONFIG_LABELS[key]} updated. New version:\n\`\`\`${value}\`\`\`\nSay "reset the ${key === "qualification_criteria" ? "criteria" : "research prompt"}" to undo.`;
}

async function status(ctx: { slackChannel?: string | null; requestedBy?: string | null }) {
  const jobs = await prisma.researchJob.findMany({
    where: ctx.slackChannel ? { slackChannel: ctx.slackChannel } : {},
    orderBy: { createdAt: "desc" },
    take: 5,
  });
  if (!jobs.length) return "No research requests yet.";
  return jobs
    .map((j) => `• ${j.status === "done" ? "✅" : j.status === "failed" ? "❌" : "⏳"} "${j.requestText.slice(0, 80)}": ${j.status}${j.status === "running" || j.status === "queued" ? ` (${jobProgress(j)})` : ""}`)
    .join("\n");
}
