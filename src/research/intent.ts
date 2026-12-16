import "server-only";
import type Anthropic from "@anthropic-ai/sdk";
import { anthropic } from "@/lib/anthropic";
import type { ResearchRequest } from "./types";

// Cheap model for turning a chat message into a structured request.
export const ROUTER_MODEL = process.env.RESEARCH_ROUTER_MODEL || "claude-haiku-4-5-20251001";

const POC_SCHEMA = {
  type: "object",
  description: "Only when the user asks for POCs/contacts/emails/people. Omit otherwise.",
  properties: {
    count: { type: "integer", description: "Contacts per brand. Default 1 if they ask for 'a POC', 2 if just 'POCs'." },
    titles: { type: "array", items: { type: "string" }, description: "Job titles in priority order, e.g. ['Founder','CEO','Head of Marketing']. Empty = default buying committee." },
  },
  required: ["count", "titles"],
};

const ROUTE_TOOL = {
  name: "route_request",
  description: "Classify the user's message into exactly one research-tool action with its parameters.",
  input_schema: {
    type: "object" as const,
    properties: {
      kind: {
        type: "string",
        enum: ["find_brands", "research_brands", "reprospect", "exclusions", "config", "job_status", "get_results", "help"],
        description: `find_brands = discover NEW brands by category/criteria and quantity.
research_brands = look up SPECIFIC named brands (IG link, POCs, emails, TikTok Shop status).
reprospect = pull brands from our existing prior-prospect database to re-contact.
exclusions = add/remove/check brands on the do-not-prospect exclusion list.
config = view or change the research prompt / qualification criteria.
job_status = ask how running requests are going.
get_results = asks for the file, link, list, spreadsheet or results of an EARLIER request ("where is the file", "send the link", "you never sent the list", "send the X list to name@company.com", "email me the results"). Never start a new search for these.
help = greeting, unclear, or asks what the bot can do.`,
      },
      category: { type: "string", description: "find_brands: product category, e.g. 'beauty', 'pet supplements'." },
      criteria: { type: "string", description: "find_brands: any extra criteria stated in this message (revenue, region, channel, etc.)." },
      count: { type: "integer", description: "Number of brands wanted (find_brands/reprospect). Default 20 if unstated." },
      brands: { type: "array", items: { type: "string" }, description: "Brand names the user listed (research_brands, reprospect, exclusions)." },
      seedBrands: { type: "array", items: { type: "string" }, description: "find_brands: 'brands like X' references." },
      nameFilter: { type: "string", description: "reprospect: optional name filter." },
      includeIg: { type: "boolean", description: "Wants Instagram links. Default true for find_brands; for research_brands true unless they ONLY asked for POCs/emails." },
      checkTiktokShop: { type: "boolean", description: "Check TikTok Shop status. Default true for find_brands, false otherwise unless asked." },
      pocs: POC_SCHEMA,
      emailTo: { type: "string", description: "Email address to send results to, if they asked for results by email." },
      resultsQuery: { type: "string", description: "get_results: words naming which earlier request they mean (e.g. '50 cmo leads'), if they said." },
      exclusionAction: { type: "string", enum: ["add", "remove", "check", "count"] },
      configAction: { type: "string", enum: ["get", "set", "append", "reset"], description: "set = replace text; append = add a line/rule to existing text." },
      configKey: { type: "string", enum: ["qualification_criteria", "research_prompt"], description: "Criteria = what qualifies a brand; prompt = the overall research instructions/persona. Default qualification_criteria." },
      configValue: { type: "string", description: "New text (set) or the rule to add (append), in the user's words, cleaned up." },
      reason: { type: "string", description: "help: if unclear, ONE short question addressed directly to the user (e.g. 'Which brands should I look up?'). Never describe the user in the third person." },
    },
    required: ["kind"],
  },
};

type Raw = {
  kind: ResearchRequest["kind"];
  category?: string; criteria?: string; count?: number; brands?: string[]; seedBrands?: string[];
  nameFilter?: string; includeIg?: boolean; checkTiktokShop?: boolean;
  pocs?: { count: number; titles: string[] }; emailTo?: string;
  exclusionAction?: "add" | "remove" | "check" | "count";
  configAction?: "get" | "set" | "append" | "reset"; configKey?: "qualification_criteria" | "research_prompt"; configValue?: string;
  reason?: string; resultsQuery?: string;
};

const clampCount = (n: number | undefined, d = 20) => Math.max(1, Math.min(Math.round(n || d), 200));
const cleanPocs = (p?: Raw["pocs"]) =>
  p && p.count > 0 ? { count: Math.min(Math.round(p.count), 10), titles: (p.titles ?? []).filter(Boolean).slice(0, 15) } : null;
const validEmail = (e?: string) => (e && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e.trim()) ? e.trim() : null);

// `context.previousRequest`: the latest research request in the same Slack
// thread/channel, so follow-ups like "where is the file?" route to get_results.
export async function parseRequest(
  text: string,
  context?: { previousRequest?: { text: string; status: string } | null }
): Promise<ResearchRequest> {
  const prev = context?.previousRequest;
  const msg = await anthropic.messages.create({
    model: ROUTER_MODEL,
    max_tokens: 1500,
    system:
      "You route messages sent to DGA's brand research bot (DGA runs TikTok Shop for consumer brands). Pick exactly one action and fill its parameters from the message. Don't invent brands or emails the user didn't write." +
      (prev
        ? `\n\nContext: the bot's most recent research request in this conversation was "${prev.text.slice(0, 200)}" (status: ${prev.status}). Follow-ups about that request's file, link, list or results, or asking to send/email them, are get_results. Short nudges like "?" or "progress?" are job_status.`
        : ""),
    tools: [ROUTE_TOOL],
    tool_choice: { type: "tool", name: "route_request" },
    messages: [{ role: "user", content: text }],
  });
  const tu = msg.content.find((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
  const r = (tu?.input ?? { kind: "help" }) as Raw;

  switch (r.kind) {
    case "find_brands":
      return {
        kind: "find_brands", category: r.category || null, criteria: r.criteria || null, count: clampCount(r.count),
        includeIg: r.includeIg ?? true, checkTiktokShop: r.checkTiktokShop ?? true, pocs: cleanPocs(r.pocs),
        seedBrands: r.seedBrands ?? [], emailTo: validEmail(r.emailTo),
      };
    case "research_brands":
      if (!r.brands?.length) return { kind: "help", reason: "Which brands should I look up?" };
      return {
        kind: "research_brands", brands: r.brands.slice(0, 200), includeIg: r.includeIg ?? true,
        checkTiktokShop: r.checkTiktokShop ?? false, pocs: cleanPocs(r.pocs), emailTo: validEmail(r.emailTo),
      };
    case "reprospect":
      return {
        kind: "reprospect", brands: r.brands ?? [], nameFilter: r.nameFilter || null, count: clampCount(r.count),
        includeIg: r.includeIg ?? true, pocs: cleanPocs(r.pocs) ?? { count: 2, titles: [] }, emailTo: validEmail(r.emailTo),
      };
    case "exclusions":
      return { kind: "exclusions", action: r.exclusionAction ?? (r.brands?.length ? "check" : "count"), brands: r.brands ?? [] };
    case "config":
      return { kind: "config", action: r.configAction ?? "get", key: r.configKey, value: r.configValue };
    case "job_status":
      return { kind: "job_status" };
    case "get_results":
      return { kind: "get_results", query: r.resultsQuery || null, emailTo: validEmail(r.emailTo) };
    default:
      return { kind: "help", reason: r.reason };
  }
}
