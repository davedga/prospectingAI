import { prisma } from "@/lib/prisma";
import type { ConfigKey } from "./types";

// Defaults mirror the criteria the IG-DM generator has been using, so the
// tool behaves the same until someone edits them from Slack.
export const DEFAULT_CONFIG: Record<ConfigKey, string> = {
  research_prompt: `You source prospect brands for Dallas Global Agency (DGA). DGA runs TikTok Shop for consumer brands, so good targets are brands that would BENEFIT from a TikTok Shop and don't run one at scale yet. Favor less-obvious mid-size brands over household names.`,
  qualification_criteria: `- Consumer product brand. Shelf-stable food/beverage OK; NO frozen/refrigerated goods; NO CBD/cannabinoids.
- Likely 7-figure+ revenue (infer from national retail presence, store count, funding, social following; never invent a sales number).
- US-based entity/HQ.
- Not owned by a large corporation (L'Oréal, Henkel, Mondelez, SC Johnson, etc.); not shut down or just launched.
- Has an active Instagram presence.`,
};

export const CONFIG_LABELS: Record<ConfigKey, string> = {
  research_prompt: "Research prompt",
  qualification_criteria: "Qualification criteria",
};

export async function getConfig(key: ConfigKey): Promise<string> {
  const row = await prisma.researchConfig.findUnique({ where: { key } });
  return row?.value ?? DEFAULT_CONFIG[key];
}

export async function getAllConfig() {
  const rows = await prisma.researchConfig.findMany();
  const byKey = new Map(rows.map((r) => [r.key, r]));
  return (Object.keys(DEFAULT_CONFIG) as ConfigKey[]).map((key) => ({
    key,
    label: CONFIG_LABELS[key],
    value: byKey.get(key)?.value ?? DEFAULT_CONFIG[key],
    isDefault: !byKey.has(key),
    updatedBy: byKey.get(key)?.updatedBy ?? null,
    updatedAt: byKey.get(key)?.updatedAt ?? null,
  }));
}

export async function setConfig(key: ConfigKey, value: string, updatedBy?: string | null) {
  return prisma.researchConfig.upsert({
    where: { key },
    update: { value, updatedBy: updatedBy ?? null },
    create: { key, value, updatedBy: updatedBy ?? null },
  });
}

export async function resetConfig(key: ConfigKey) {
  await prisma.researchConfig.deleteMany({ where: { key } });
}
