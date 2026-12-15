import "server-only";
import {
  BUYING_COMMITTEE_TITLES,
  enrichPerson,
  searchOrganization,
  type ApolloPerson,
} from "@/lib/apollo";
import type { Poc, PocSpec } from "./types";

const APOLLO_BASE_URL = "https://api.apollo.io/api/v1";

async function searchPeopleByTitles(organizationId: string, titles: string[]) {
  const res = await fetch(`${APOLLO_BASE_URL}/mixed_people/api_search`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-api-key": process.env.APOLLO_API_KEY ?? "" },
    body: JSON.stringify({
      organization_ids: [organizationId],
      person_titles: titles,
      include_similar_titles: true,
      page: 1,
      per_page: 25,
    }),
  });
  if (!res.ok) throw new Error(`Apollo people search failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
  const data = (await res.json()) as { people: ApolloPerson[] };
  return data.people ?? [];
}

// Rank people by how early their title matches in the requested list, so
// "CEO, then Head of Marketing" means CEOs first.
function titleRank(title: string, titles: string[]): number {
  const t = title.toLowerCase();
  const i = titles.findIndex((x) => t.includes(x.toLowerCase()));
  return i === -1 ? titles.length : i;
}

function rootDomain(d: string | null | undefined) {
  return (d ?? "").toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
}

// Find up to spec.count POCs at a brand via Apollo and reveal their work
// emails (1 Apollo credit per person revealed). QC: flags emails whose
// domain doesn't match the brand's domain.
export async function findPocs(
  brand: { name: string; domain: string | null },
  spec: PocSpec
): Promise<{ pocs: Poc[]; note: string | null }> {
  if (!brand.domain) return { pocs: [], note: "No website found, so POCs couldn't be looked up." };
  const org = await searchOrganization(brand.domain);
  if (!org) return { pocs: [], note: `Apollo has no company for ${brand.domain}.` };

  const titles = spec.titles.length ? spec.titles : BUYING_COMMITTEE_TITLES;
  const people = await searchPeopleByTitles(org.id, titles);
  if (!people.length) return { pocs: [], note: `No one at ${org.name} matched: ${titles.slice(0, 6).join(", ")}${titles.length > 6 ? "…" : ""}.` };

  const picked = people
    .map((p) => ({ p, r: titleRank(p.title ?? "", titles) }))
    .sort((a, b) => a.r - b.r)
    .slice(0, Math.max(1, Math.min(spec.count, 10)))
    .map((x) => x.p);

  const domain = rootDomain(brand.domain);
  const pocs = await Promise.all(
    picked.map(async (p): Promise<Poc> => {
      const full = await enrichPerson({ apolloId: p.id }).catch(() => null);
      const person = full ?? p;
      const email = person.email ?? null;
      const emailDomain = email?.split("@")[1]?.toLowerCase() ?? "";
      let qc = "OK";
      if (!email) qc = "No email found";
      else if (domain && !emailDomain.endsWith(domain) && !domain.endsWith(emailDomain))
        qc = `Email domain (${emailDomain}) differs from brand site (${domain}) — check`;
      else if (person.email_status && person.email_status !== "verified") qc = `Email ${person.email_status}, not verified`;
      return {
        name: person.name ?? [person.first_name, person.last_name].filter(Boolean).join(" "),
        title: person.title ?? "",
        email,
        emailStatus: person.email_status ?? null,
        linkedin: person.linkedin_url ?? null,
        location: [person.city, person.state].filter(Boolean).join(", ") || null,
        qc,
      };
    })
  );
  return { pocs, note: null };
}
