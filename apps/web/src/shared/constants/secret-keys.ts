import { AI_SECRET_KINDS, MESSAGE_SECRET_KINDS, type ClinicSecretKind } from "@clinic/shared";

export interface SecretKeyGroup {
  readonly id: string;
  readonly kinds: readonly ClinicSecretKind[];
}

export const AI_KEY_GROUPS: readonly SecretKeyGroup[] = [{ id: "openai", kinds: AI_SECRET_KINDS }];

export const MESSAGE_KEY_GROUPS: readonly SecretKeyGroup[] = [
  { id: "whatsapp", kinds: MESSAGE_SECRET_KINDS },
];
