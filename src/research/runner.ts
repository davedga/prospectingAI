import "server-only";
import { prisma } from "@/lib/prisma";
import { postMessage } from "@/lib/slack";
import { appBaseUrl, deliverJob } from "./deliver";
import { jobProgress, runJobStep } from "./jobs";

export function internalSecret() {
  return process.env.RESEARCH_INTERNAL_SECRET || process.env.CRON_SECRET || "";
}

// Fire the next step as its own function invocation. The step route
// acknowledges immediately and does its work in after(), so this returns
// fast and each step gets a fresh time budget.
export async function kickStep(jobId: string) {
  await fetch(`${appBaseUrl()}/api/research/jobs/${jobId}/step`, {
    method: "POST",
    headers: { Authorization: `Bearer ${internalSecret()}` },
    signal: AbortSignal.timeout(8000),
  }).catch((e) => console.error(`kickStep ${jobId} failed`, e));
}

// One step + chain. Called from inside after() in the step route.
export async function stepAndContinue(jobId: string) {
  const outcome = await runJobStep(jobId);
  if (!outcome.claimed) return outcome; // another step is already running it
  if (outcome.done) {
    await deliverJob(jobId).catch((e) => console.error(`deliverJob ${jobId} failed`, e));
    return outcome;
  }
  const job = await prisma.researchJob.findUnique({ where: { id: jobId } });
  if (job?.slackChannel && job.steps % 3 === 0) {
    await postMessage(job.slackChannel, `Progress: ${jobProgress(job)}…`, job.slackThread).catch(() => null);
  }
  await kickStep(jobId);
  return outcome;
}

// Safety net: restart any job whose chain broke (no step for 2+ minutes).
export async function resumeStalledJobs() {
  const stale = await prisma.researchJob.findMany({
    where: {
      status: { in: ["queued", "running"] },
      updatedAt: { lt: new Date(Date.now() - 120_000) },
      OR: [{ lockedUntil: null }, { lockedUntil: { lt: new Date() } }],
    },
    select: { id: true },
    take: 5,
  });
  await Promise.all(stale.map((j) => kickStep(j.id)));
  return stale.length;
}
