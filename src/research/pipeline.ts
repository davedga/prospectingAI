import "server-only";
import type Anthropic from "@anthropic-ai/sdk";
import { anthropic, CLAUDE_MODEL } from "@/lib/anthropic";
import { runInstagramVerification } from "@/lib/verify-instagram";
import { resolveBrandDomain } from "@/lib/resolve-brand";
import { checkTikTokShopStatus } from "@/lib/tiktok-shop-status";
import { getConfig } from "./config";
import { findPocs } from "./pocs";
import type { BrandResult, PocSpec } from "./types";

export type Candidate = {
  brand: string;
  category?: string;
  website?: string;
  instagramUrl?: string;
  revenueBasis?: string;
  revenueConfidence?: string;
  usHq?: string;
};

const PROPOSE_TOOL = {
  name: "propose_brands",
  description: "Propose candidate consumer brands that meet the criteria.",
  input_schema: {
    type: "object" as const,
    properties: {
      brands: {
        type: "array",
        items: {
          type: "object",
          properties: {
            brand: { type: "string" },
            category: { type: "string" },
            website: { type: "string", description: "Official site URL if known, else empty." },
            instagramUrl: {
              type: "string",
              description: "Best guess at the official Instagram URL if known (it will be verified), else empty.",
            },
            revenueBasis: {
              type: "string",
              description: "Observable facts suggesting size (retailers, store count, funding, following). Never an invented dollar figure.",
            },
            revenueConfidence: { type: "string", enum: ["High", "Medium", "Low"] },
            usHq: { type: "string" },
          },
          required: ["brand", "category", "revenueBasis", "revenueConfidence"],
        },
      },
    },
    required: ["brands"],
  },
};

// Ask Claude for a batch of candidates. Capped at ~30 per call so the tool
// output never truncates; bigger requests just call this several times.
export async function brainstormBrands(opts: {
  want: number;
  category?: string | null;
  criteria?: string | null;
  seedBrands?: string[];
  avoid: string[];
}): Promise<Candidate[]> {
  const [prompt, criteria] = await Promise.all([getConfig("research_prompt"), getConfig("qualification_criteria")]);
  const want = Math.max(5, Math.min(opts.want, 30));
  const system = `${prompt}

Qualification criteria:
${criteria}
${opts.criteria ? `\nAdditional criteria for THIS request (these take priority):\n${opts.criteria}\n` : ""}${opts.category ? `\nCategory for this request: ${opts.category}. Every brand must fit it.\n` : ""}${opts.seedBrands?.length ? `\nBuild around / find brands similar to: ${opts.seedBrands.join(", ")}.\n` : ""}
Never propose any of these brands (already researched, already prospected, or excluded), even loosely matching:
${opts.avoid.slice(0, 600).join(", ") || "(none)"}

Call propose_brands with ~${want} real, currently operating brands. Don't fabricate facts; keep revenueConfidence honest.`;

  const msg = await anthropic.messages.create({
    model: CLAUDE_MODEL,
    max_tokens: 12000,
    system,
    tools: [PROPOSE_TOOL],
    tool_choice: { type: "tool", name: "propose_brands" },
    messages: [{ role: "user", content: `Propose ~${want} candidate brands.` }],
  });
  const tu = msg.content.find(
    (b): b is Anthropic.ToolUseBlock => b.type === "tool_use" && b.name === "propose_brands"
  );
  const brands = ((tu?.input as { brands?: Candidate[] })?.brands ?? []).filter((b) => b?.brand?.trim());
  return brands.map((b) => ({ ...b, brand: b.brand.trim() }));
}

function domainOf(url: string | null | undefined): string | null {
  if (!url) return null;
  const d = url.toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "").trim();
  return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d) ? d : null;
}

export type QualifyOptions = {
  includeIg: boolean;
  checkTiktokShop: boolean;
  pocs: PocSpec | null;
  source: string;
};

// Research one brand end to end: website -> verified Instagram -> TikTok
// Shop status -> POCs. Each step is independent and failures are recorded
// on the row instead of dropping it.
export async function researchBrand(c: Candidate, opts: QualifyOptions): Promise<BrandResult> {
  let website = c.website?.trim() || null;
  if (!domainOf(website)) {
    const resolved = await resolveBrandDomain({ name: c.brand, instagramUrl: c.instagramUrl ?? null }).catch(() => null);
    website = resolved?.websiteUrl ?? null;
  }

  const [ig, tts] = await Promise.all([
    opts.includeIg
      ? runInstagramVerification({
          name: c.brand,
          websiteUrl: website,
          proposedInstagramUrl: c.instagramUrl?.trim() || null,
        }).catch((e) => ({ instagramUrl: "", status: "not_found" as const, note: `Check failed: ${String(e).slice(0, 120)}` }))
      : Promise.resolve(null),
    opts.checkTiktokShop
      ? checkTikTokShopStatus({ name: c.brand, websiteUrl: website }).catch(() => ({
          status: "Unverified" as const,
          evidence: "",
          tiktokHandle: "",
        }))
      : Promise.resolve(null),
  ]);

  let pocs: BrandResult["pocs"] = [];
  let pocNote: string | null = null;
  if (opts.pocs) {
    try {
      const r = await findPocs({ name: c.brand, domain: domainOf(website) }, opts.pocs);
      pocs = r.pocs;
      pocNote = r.note;
    } catch (e) {
      pocNote = `POC lookup failed: ${String(e).slice(0, 160)}`;
    }
  }

  return {
    brand: c.brand,
    website,
    category: c.category ?? null,
    instagramUrl: ig && ig.status !== "not_found" ? ig.instagramUrl || null : opts.includeIg ? null : c.instagramUrl ?? null,
    igCheck: ig ? ig.status : "not_checked",
    igNote: ig?.note ?? null,
    tiktokShop: tts?.status ?? null,
    tiktokEvidence: tts?.evidence || null,
    revenueBasis: c.revenueBasis ?? null,
    revenueConfidence: c.revenueConfidence ?? null,
    usHq: c.usHq ?? null,
    pocs,
    pocNote,
    source: opts.source,
  };
}
