import type { SupportAccess } from "@clinic/shared";
import { apiRequest } from "@web/shared/lib/api-client";

export const supportApi = {
  get: (): Promise<SupportAccess> => apiRequest("/support-access"),
};
