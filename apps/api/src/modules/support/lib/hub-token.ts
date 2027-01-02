import { createPublicKey, verify } from "node:crypto";
import { z } from "zod";
import { SUPPORT_MODES } from "@clinic/shared";
import {
  HUB_CLOCK_SKEW_SECONDS,
  HUB_TOKEN_MAX_SECONDS,
  SUPPORT_MAX_MINUTES,
} from "@api/modules/support/constants";

const hubClaimsSchema = z.object({
  iss: z.string(),
  aud: z.string(),
  sub: z.string().min(1).max(320),
  jti: z.uuid(),
  iat: z.number().int(),
  exp: z.number().int(),
});

export const hubEntrySchema = hubClaimsSchema.extend({
  client: z.uuid(),
  user: z.uuid(),
  mode: z.enum(SUPPORT_MODES),
  minutes: z.number().int().min(1).max(SUPPORT_MAX_MINUTES),
  reason: z.string().max(300),
});

export type HubClaims = z.infer<typeof hubClaimsSchema>;

export type HubEntry = z.infer<typeof hubEntrySchema>;

export interface HubTrust {
  readonly issuer: string;
  readonly audience: string;
  readonly publicKey: string;
}

const decode = (part: string): unknown => JSON.parse(Buffer.from(part, "base64url").toString());

export function readHubToken(
  token: string,
  type: string,
  trust: HubTrust,
  now: number = Date.now(),
): unknown {
  const [head, body, signature, ...rest] = token.split(".");

  if (!head || !body || !signature || rest.length > 0) {
    return null;
  }

  try {
    const key = createPublicKey({
      key: { kty: "OKP", crv: "Ed25519", x: trust.publicKey },
      format: "jwk",
    });

    if (!verify(null, Buffer.from(`${head}.${body}`), key, Buffer.from(signature, "base64url"))) {
      return null;
    }

    const header = z
      .object({ alg: z.literal("EdDSA"), typ: z.literal(type) })
      .safeParse(decode(head));
    const payload = decode(body);
    const claims = hubClaimsSchema.safeParse(payload);

    if (!header.success || !claims.success) {
      return null;
    }

    const { iss, aud, iat, exp } = claims.data;
    const seconds = now / 1000;
    const valid =
      iss === trust.issuer &&
      aud === trust.audience &&
      exp > seconds &&
      iat <= seconds + HUB_CLOCK_SKEW_SECONDS &&
      exp - iat <= HUB_TOKEN_MAX_SECONDS;

    return valid ? payload : null;
  } catch {
    return null;
  }
}
