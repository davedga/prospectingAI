import { after, NextResponse } from "next/server";
import { internalSecret, stepAndContinue } from "@/research/runner";

export const maxDuration = 60;

// Internal: run one time-boxed step of a research job, then chain the next.
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const secret = internalSecret();
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }
  const { id } = await params;
  after(() => stepAndContinue(id).catch((e) => console.error(`Research step ${id} failed`, e)));
  return NextResponse.json({ accepted: true, id }, { status: 202 });
}
