import { NextResponse } from "next/server";
import { getJob, jobProgress } from "@/research/jobs";
import { resultsLink, workbookForJob } from "@/research/deliver";
import { resumeStalledJobs } from "@/research/runner";
import { apiKeyOk } from "@/research/api-auth";

// Job status/results. Auth: x-api-key header, or the job's own download
// token (used in emailed links). ?format=xlsx returns the Excel file.
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const url = new URL(request.url);
  const job = await getJob(id);
  if (!job) return NextResponse.json({ error: "Not found." }, { status: 404 });
  if (!apiKeyOk(request) && url.searchParams.get("token") !== job.accessToken) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }
  if (job.status === "queued" || job.status === "running") await resumeStalledJobs();

  if (url.searchParams.get("format") === "xlsx") {
    const { buffer } = await workbookForJob(id);
    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="DGA_research_${job.id.slice(-6)}.xlsx"`,
      },
    });
  }
  return NextResponse.json({
    id: job.id,
    status: job.status,
    kind: job.kind,
    request: job.requestText,
    progress: jobProgress(job),
    summary: job.summary,
    error: job.error,
    results: job.status === "done" ? job.results : undefined,
    excelUrl: resultsLink(job),
    createdAt: job.createdAt,
    finishedAt: job.finishedAt,
  });
}
