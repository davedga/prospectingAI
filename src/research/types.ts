// Request/response shapes for the research tool. Nothing here knows about
// Slack: the Slack bot, the HTTP API and any other caller (e.g. Cameron's
// system) all speak these types.

export type PocSpec = {
  count: number; // contacts per brand
  titles: string[]; // empty = default buying-committee titles
};

export type Delivery = {
  emailTo?: string | null; // also email a results link here
};

export type FindBrandsRequest = {
  kind: "find_brands";
  category?: string | null;
  criteria?: string | null; // extra ad-hoc criteria for this request only
  count: number;
  includeIg: boolean; // require a verified Instagram link
  checkTiktokShop: boolean;
  pocs: PocSpec | null;
  seedBrands?: string[];
} & Delivery;

export type ResearchBrandsRequest = {
  kind: "research_brands";
  brands: string[];
  includeIg: boolean;
  checkTiktokShop: boolean;
  pocs: PocSpec | null;
} & Delivery;

export type ReprospectRequest = {
  kind: "reprospect";
  brands?: string[]; // specific prior prospects; empty = pick from the pool
  nameFilter?: string | null;
  count: number;
  includeIg: boolean;
  pocs: PocSpec | null;
} & Delivery;

export type ExclusionsRequest = {
  kind: "exclusions";
  action: "add" | "remove" | "check" | "count";
  brands: string[];
  listType?: "do-not-contact" | "prior-prospect";
};

export type ConfigRequest = {
  kind: "config";
  action: "get" | "set" | "append" | "reset";
  key?: ConfigKey;
  value?: string;
};

export type JobStatusRequest = { kind: "job_status" };
export type HelpRequest = { kind: "help"; reason?: string };
// Re-send the file/link of an earlier request (e.g. "where is the file?",
// "email the results to x@y.com").
export type GetResultsRequest = {
  kind: "get_results";
  query?: string | null; // words identifying which earlier request, if given
  emailTo?: string | null;
};

export type ConfigKey = "qualification_criteria" | "research_prompt";

export type ResearchRequest =
  | FindBrandsRequest
  | ResearchBrandsRequest
  | ReprospectRequest
  | ExclusionsRequest
  | ConfigRequest
  | JobStatusRequest
  | GetResultsRequest
  | HelpRequest;

export type JobKind = "find_brands" | "research_brands" | "reprospect";
export type JobRequest = FindBrandsRequest | ResearchBrandsRequest | ReprospectRequest;

export type Poc = {
  name: string;
  title: string;
  email: string | null;
  emailStatus: string | null; // verified | extrapolated | unavailable | ...
  linkedin: string | null;
  location: string | null;
  qc: string; // e.g. "OK" or a warning
};

export type BrandResult = {
  brand: string;
  website: string | null;
  category: string | null;
  instagramUrl: string | null;
  igCheck: "confirmed" | "corrected" | "not_found" | "not_checked";
  igNote: string | null;
  tiktokShop: string | null;
  tiktokEvidence: string | null;
  revenueBasis: string | null;
  revenueConfidence: string | null;
  usHq: string | null;
  pocs: Poc[];
  pocNote: string | null;
  source: string; // "new research" | "prior prospect" | "requested"
};

export type RejectedBrand = { brand: string; reason: string };
