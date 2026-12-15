import "server-only";
import { prisma } from "@/lib/prisma";
import { buildDedupeIndex, normalizeBrand } from "@/lib/ig-lead-dedupe";
import type { Prisma } from "@/generated/prisma/client";
import { brainstormBrands, researchBrand, type Candidate } from "./pipeline";
import type { BrandResult, JobRequest, RejectedBrand } from "./types";

// A job runs as a chain of short steps (each well under Vercel's 60s
// limit). `state` carries everything between steps.
type JobState = {
  queue: Candidate[];
  results: BrandResult[];
  rejected: RejectedBrand[];
  brainstormRounds: number;
  seen: string[]; // normalized names already considered this job
  notes: string[];
};

export const MAX_BRANDS_PER_JOB = 200;
const STEP_BUDGET_MS = 42_000;
const PER_BRAND_RESERVE_MS = 24_000; // don't start a brand unless this much time is left
const CONCURRENCY = 6;

export async function createJob(opts: {
  request: JobRequest;
  requestText: string;
  source: "slack" | "api";
  requestedBy?: string | null;
  slackChannel?: string | null;
  slackThread?: string | null;
}) {
  const r = opts.request;
  const state: JobState = { queue: [], results: [], rejected: [], brainstormRounds: 0, seen: [], notes: [] };

  if (r.kind === "research_brands") {
    state.queue = r.brands.slice(0, MAX_BRANDS_PER_JOB).map((b) => ({ brand: b.trim() }));
  } else if (r.kind === "reprospect") {
    state.queue = await pickPriorProspects(r);
    if (!state.queue.length) state.notes.push("No matching prior prospects found in the database.");
  }

  return prisma.researchJob.create({
    data: {
      source: opts.source,
      requestedBy: opts.requestedBy ?? null,
      requestText: opts.requestText,
      kind: r.kind,
      params: r as unknown as Prisma.InputJsonValue,
      state: state as unknown as Prisma.InputJsonValue,
      slackChannel: opts.slackChannel ?? null,
      slackThread: opts.slackThread ?? null,
      emailTo: r.emailTo ?? null,
    },
  });
}

// Prior prospects = ExcludedBrand rows with category "prior-prospect" (the
// re-outreach-eligible list). Named brands are matched loosely; otherwise
// pick ones not already re-prospected, optionally filtered by name.
async function pickPriorProspects(r: Extract<JobRequest, { kind: "reprospect" }>): Promise<Candidate[]> {
  const count = Math.max(1, Math.min(r.count || 20, MAX_BRANDS_PER_JOB));
  if (r.brands?.length) {
    const out: Candidate[] = [];
    for (const name of r.brands.slice(0, MAX_BRANDS_PER_JOB)) {
      const row = await prisma.excludedBrand.findFirst({
        where: { name: { equals: name.trim(), mode: "insensitive" } },
      });
      out.push({ brand: row?.name ?? name.trim(), instagramUrl: row?.instagramUrl ?? undefined });
    }
    return out;
  }
  const already = new Set(
    (await prisma.company.findMany({ select: { name: true } })).map((c) => normalizeBrand(c.name))
  );
  const pool = await prisma.excludedBrand.findMany({
    where: {
      category: "prior-prospect",
      ...(r.nameFilter ? { name: { contains: r.nameFilter, mode: "insensitive" as const } } : {}),
    },
    select: { name: true, instagramUrl: true },
    orderBy: { addedAt: "asc" },
    take: 4000,
  });
  return pool
    .filter((p) => !already.has(normalizeBrand(p.name)))
    .slice(0, count)
    .map((p) => ({ brand: p.name, instagramUrl: p.instagramUrl ?? undefined }));
}

function targetCount(r: JobRequest, s: JobState) {
  if (r.kind === "find_brands") return Math.max(1, Math.min(r.count || 20, MAX_BRANDS_PER_JOB));
  return s.queue.length + s.results.length + s.rejected.length; // fixed list
}

// Try to take the job's lock so two steps never run at once.
async function claim(id: string) {
  const now = new Date();
  const res = await prisma.researchJob.updateMany({
    where: {
      id,
      status: { in: ["queued", "running"] },
      OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }],
    },
    data: { status: "running", lockedUntil: new Date(now.getTime() + 70_000), steps: { increment: 1 } },
  });
  return res.count === 1;
}

export type StepOutcome = { id: string; done: boolean; claimed: boolean; progress: string };

// Run one time-boxed step. Returns done=true when the job is finished
// (results stored); the caller then delivers and stops chaining.
export async function runJobStep(id: string): Promise<StepOutcome> {
  if (!(await claim(id))) {
    const j = await prisma.researchJob.findUnique({ where: { id }, select: { status: true } });
    return { id, done: j?.status === "done" || j?.status === "failed", claimed: false, progress: "" };
  }
  const job = await prisma.researchJob.findUniqueOrThrow({ where: { id } });
  const r = job.params as unknown as JobRequest;
  const s = job.state as unknown as JobState;
  const started = Date.now();
  const left = () => STEP_BUDGET_MS - (Date.now() - started);
  const save = () =>
    prisma.researchJob.update({ where: { id }, data: { state: s as unknown as Prisma.InputJsonValue } });

  try {
    const target = targetCount(r, s);
    const opts = {
      includeIg: r.includeIg,
      checkTiktokShop: r.kind === "reprospect" ? false : r.checkTiktokShop,
      pocs: r.pocs,
      source: r.kind === "find_brands" ? "New research" : r.kind === "reprospect" ? "Prior prospect" : "Requested",
    };
    const seen = new Set(s.seen);
    let dedupe: Awaited<ReturnType<typeof buildDedupeIndex>> | null = null;

    while (left() > PER_BRAND_RESERVE_MS && s.results.length < target) {
      if (!s.queue.length) {
        if (r.kind !== "find_brands") break;
        if (s.brainstormRounds >= Math.ceil(target / 8) + 4) {
          s.notes.push(`Stopped at ${s.results.length} — ran out of new brands that pass the criteria and aren't already in the database.`);
          break;
        }
        dedupe ??= await buildDedupeIndex();
        const need = target - s.results.length;
        const fresh = await brainstormBrands({
          want: Math.min(30, Math.ceil(need * 1.6) + 4),
          category: r.category,
          criteria: r.criteria,
          seedBrands: r.seedBrands,
          avoid: [...s.seen, ...[...dedupe.keys].slice(0, 400)],
        });
        s.brainstormRounds++;
        for (const c of fresh) {
          const k = normalizeBrand(c.brand);
          if (!k || seen.has(k)) continue;
          seen.add(k);
          if (dedupe.has(c.brand)) {
            s.rejected.push({ brand: c.brand, reason: "Already in the database / exclusion list" });
            continue;
          }
          s.queue.push(c);
        }
        s.seen = [...seen];
        await save();
        continue;
      }

      const room = r.kind === "find_brands" ? target - s.results.length : s.queue.length;
      const batch = s.queue.splice(0, Math.min(CONCURRENCY, room));
      const done = await Promise.all(batch.map((c) => researchBrand(c, opts).catch((e) => ({ error: String(e), c }))));
      for (const d of done) {
        if ("error" in d) {
          if (r.kind === "find_brands") s.rejected.push({ brand: d.c.brand, reason: `Research failed: ${d.error.slice(0, 120)}` });
          else s.results.push(emptyRow(d.c, opts.source, d.error));
          continue;
        }
        if (r.kind === "find_brands") {
          if (r.includeIg && !d.instagramUrl) { s.rejected.push({ brand: d.brand, reason: "No official Instagram account could be verified" }); continue; }
          if (d.tiktokShop === "Scaled TikTok Shop") { s.rejected.push({ brand: d.brand, reason: "Already runs a scaled TikTok Shop" }); continue; }
          if (s.results.length >= target) { s.queue.unshift({ brand: d.brand }); continue; }
        }
        s.results.push(d);
      }
      await save();
    }

    const finished =
      s.results.length >= target ||
      (r.kind !== "find_brands" && !s.queue.length) ||
      s.notes.some((n) => n.startsWith("Stopped at"));

    if (finished) {
      await prisma.researchJob.update({
        where: { id },
        data: {
          status: "done",
          finishedAt: new Date(),
          lockedUntil: null,
          results: s.results as unknown as Prisma.InputJsonValue,
          state: s as unknown as Prisma.InputJsonValue,
        },
      });
      if (r.kind === "find_brands") await saveFoundBrands(s.results);
      return { id, done: true, claimed: true, progress: `${s.results.length}/${target}` };
    }
    await prisma.researchJob.update({ where: { id }, data: { lockedUntil: null } });
    return { id, done: false, claimed: true, progress: `${s.results.length}/${target}` };
  } catch (e) {
    await prisma.researchJob.update({
      where: { id },
      data: { status: "failed", error: String(e).slice(0, 2000), lockedUntil: null, finishedAt: new Date(), state: s as unknown as Prisma.InputJsonValue },
    });
    return { id, done: true, claimed: true, progress: "failed" };
  }
}

function emptyRow(c: Candidate, source: string, error: string): BrandResult {
  return {
    brand: c.brand, website: c.website ?? null, category: c.category ?? null, instagramUrl: null,
    igCheck: "not_checked", igNote: `Research failed: ${error.slice(0, 120)}`, tiktokShop: null, tiktokEvidence: null,
    revenueBasis: null, revenueConfidence: null, usHq: null, pocs: [], pocNote: null, source,
  };
}

// New brands found by the tool go into the IG lead table, so later searches
// never return them again and they show up in the dashboard.
async function saveFoundBrands(results: BrandResult[]) {
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
  for (const r of results) {
    const dedupeKey = (r.instagramUrl?.toLowerCase() || `brand:${r.brand.toLowerCase()}`).slice(0, 500);
    const handle = r.instagramUrl?.match(/instagram\.com\/([^/?]+)/i)?.[1];
    const data = {
      brand: r.brand, category: r.category, website: r.website, igHandle: handle ? `@${handle}` : null,
      igUrl: r.instagramUrl, ttsStatus: r.tiktokShop, ttsEvidence: r.tiktokEvidence, revenueBasis: r.revenueBasis,
      revenueConfidence: r.revenueConfidence, usHq: r.usHq, igVerified: r.igCheck === "confirmed" || r.igCheck === "corrected",
      igVerifyNote: r.igNote, batchDate: date, source: "research-tool",
    };
    await prisma.igDmLead.upsert({ where: { dedupeKey }, update: {}, create: { dedupeKey, ...data } }).catch(() => null);
  }
}

export async function getJob(id: string) {
  return prisma.researchJob.findUnique({ where: { id } });
}

export function jobProgress(job: { state: unknown; params: unknown; status: string }) {
  const s = job.state as JobState | null;
  const r = job.params as JobRequest;
  if (!s) return "";
  return `${s.results.length}/${targetCount(r, s)} brands done`;
}
