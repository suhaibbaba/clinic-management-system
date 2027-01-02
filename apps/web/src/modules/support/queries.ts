import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import type { SupportAccess } from "@clinic/shared";
import { supportApi } from "@web/modules/support/api";

export function useSupportAccess(): UseQueryResult<SupportAccess> {
  return useQuery({ queryKey: ["support-access"], queryFn: supportApi.get });
}
