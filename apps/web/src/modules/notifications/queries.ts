import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { ClinicSecrets, UpdateClinicSecretsInput } from "@clinic/shared";
import { notificationsApi } from "@web/modules/notifications/api";

export const MESSAGE_SECRETS_KEY = "message-secrets";

export function useMessageSecrets(): UseQueryResult<ClinicSecrets> {
  return useQuery({ queryKey: [MESSAGE_SECRETS_KEY], queryFn: () => notificationsApi.secrets() });
}

export function useSaveMessageSecrets(): UseMutationResult<
  ClinicSecrets,
  Error,
  UpdateClinicSecretsInput
> {
  const client = useQueryClient();

  return useMutation({
    mutationFn: (body: UpdateClinicSecretsInput) => notificationsApi.saveSecrets(body),
    onSuccess: (saved) => client.setQueryData([MESSAGE_SECRETS_KEY], saved),
  });
}
