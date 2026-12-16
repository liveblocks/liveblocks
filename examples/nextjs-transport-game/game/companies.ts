import {
  COMPANIES,
  type CompanyPreset,
  INITIAL_COMPANY_COUNT,
  MIN_FREE_COMPANIES,
} from "./constants";

export type { CompanyPreset };

export function companyPreset(id: string | null) {
  if (id === null) {
    return undefined;
  }
  return COMPANIES.find((company) => company.id === id);
}

// Companies a player may pick. The first `INITIAL_COMPANY_COUNT` are shown on
// a new map; more unlock from the list when too many are run at once, so at
// least `MIN_FREE_COMPANIES` are never taken.
export function offeredCompanies(
  founded: ReadonlySet<string>,
  managers: ReadonlyMap<string, string>
): CompanyPreset[] {
  const needed = new Set<string>([...founded, ...managers.keys()]);
  let count = INITIAL_COMPANY_COUNT;
  while (count <= COMPANIES.length) {
    const slice = COMPANIES.slice(0, count);
    const ids = new Set(slice.map((company) => company.id));
    let complete = true;
    for (const id of needed) {
      if (!ids.has(id)) {
        complete = false;
        break;
      }
    }
    const free = slice.filter((company) => !managers.has(company.id)).length;
    if (complete && free >= MIN_FREE_COMPANIES) {
      return slice;
    }
    count++;
  }
  return [...COMPANIES];
}