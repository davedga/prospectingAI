import * as XLSX from "xlsx";
import type { BrandResult, RejectedBrand } from "./types";

const IG_CHECK: Record<BrandResult["igCheck"], string> = {
  confirmed: "Verified",
  corrected: "Verified (corrected)",
  not_found: "Not found",
  not_checked: "Not checked",
};

// One row per POC (brand details repeated), or one row per brand when no
// POCs were requested/found, so the sheet filters and sorts cleanly.
export function buildResultsWorkbook(opts: {
  request: string;
  results: BrandResult[];
  rejected: RejectedBrand[];
  notes: string[];
}): Buffer {
  const rows: Record<string, string | number | null>[] = [];
  opts.results.forEach((r, i) => {
    const base = {
      "#": i + 1,
      Brand: r.brand,
      Website: r.website,
      Category: r.category,
      Instagram: r.instagramUrl,
      "IG link check": IG_CHECK[r.igCheck],
      "IG check note": r.igNote,
      "TikTok Shop": r.tiktokShop,
      "TikTok Shop evidence": r.tiktokEvidence,
      "Size signals": r.revenueBasis,
      "Size confidence": r.revenueConfidence,
      "US HQ": r.usHq,
      Source: r.source,
    };
    const pocs = r.pocs.length ? r.pocs : [null];
    for (const p of pocs) {
      rows.push({
        ...base,
        "POC name": p?.name ?? null,
        "POC title": p?.title ?? null,
        "POC email": p?.email ?? null,
        "Email status": p?.emailStatus ?? null,
        "POC LinkedIn": p?.linkedin ?? null,
        "POC QC": p ? p.qc : r.pocNote,
      });
    }
  });

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(rows);
  ws["!cols"] = [5, 26, 28, 18, 34, 18, 40, 20, 40, 40, 10, 14, 14, 22, 28, 30, 12, 34, 30].map((w) => ({ wch: w }));
  XLSX.utils.book_append_sheet(wb, ws, "Results");

  if (opts.rejected.length) {
    const rj = XLSX.utils.json_to_sheet(opts.rejected.map((r) => ({ Brand: r.brand, "Why left out": r.reason })));
    rj["!cols"] = [{ wch: 30 }, { wch: 70 }];
    XLSX.utils.book_append_sheet(wb, rj, "Left out");
  }

  const about = XLSX.utils.aoa_to_sheet([
    ["Request", opts.request],
    ["Generated", new Date().toISOString().replace("T", " ").slice(0, 16) + " UTC"],
    ["Brands", opts.results.length],
    ["POCs", opts.results.reduce((n, r) => n + r.pocs.length, 0)],
    ...opts.notes.map((n) => ["Note", n]),
    ["IG link check", "Verified = the official account was confirmed by live web search (usually the link on the brand's own site). Not found = no official account could be confirmed, so no link is given rather than a guess."],
    ["POC QC", "Emails come from Apollo. 'OK' = verified email on the brand's domain; anything else is flagged."],
  ]);
  about["!cols"] = [{ wch: 16 }, { wch: 110 }];
  XLSX.utils.book_append_sheet(wb, about, "About");

  return XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
}
