import {
  clinicSecretsSchema,
  type ClinicSecrets,
  type UpdateClinicSecretsInput,
} from "@clinic/shared";
import { apiRequest } from "@web/shared/lib/api-client";

export const notificationsApi = {
  secrets: async (): Promise<ClinicSecrets> =>
    clinicSecretsSchema.parse(await apiRequest("/notifications/secrets")),

  saveSecrets: async (body: UpdateClinicSecretsInput): Promise<ClinicSecrets> =>
    clinicSecretsSchema.parse(await apiRequest("/notifications/secrets", { method: "PUT", body })),
};
