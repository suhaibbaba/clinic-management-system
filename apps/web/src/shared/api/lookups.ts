import type {
  CreateLookupOptionInput,
  LookupBundle,
  LookupListKey,
  LookupOption,
  ReorderLookupOptionsInput,
  SetLookupOptionsActiveInput,
  UpdateLookupOptionInput,
} from "@clinic/shared";
import { apiRequest } from "@web/shared/lib/api-client";

export const lookupsApi = {
  bundle: (includeInactive = false): Promise<LookupBundle> =>
    apiRequest("/lookups", { query: { includeInactive: includeInactive || undefined } }),
  create: (body: CreateLookupOptionInput): Promise<LookupOption> =>
    apiRequest("/lookups", { method: "POST", body }),
  update: (id: string, body: UpdateLookupOptionInput): Promise<LookupOption> =>
    apiRequest(`/lookups/${id}`, { method: "PATCH", body }),
  reorder: (body: ReorderLookupOptionsInput): Promise<LookupOption[]> =>
    apiRequest("/lookups/reorder", { method: "PATCH", body }),
  setActive: (body: SetLookupOptionsActiveInput): Promise<LookupOption[]> =>
    apiRequest("/lookups/active", { method: "PATCH", body }),
  remove: (id: string): Promise<void> => apiRequest(`/lookups/${id}`, { method: "DELETE" }),
  deleted: (listKey: LookupListKey): Promise<LookupOption[]> =>
    apiRequest("/lookups/deleted", { query: { listKey } }),
  restore: (id: string): Promise<LookupOption> =>
    apiRequest(`/lookups/${id}/restore`, { method: "POST", body: {} }),
};
