import { testDatabaseUrl } from "@test/helpers/test-database";

process.env["NODE_ENV"] = "test";

if (process.env["DATABASE_URL"]) {
  process.env["DATABASE_URL"] = testDatabaseUrl(process.env["DATABASE_URL"]);
}
process.env["JWT_SECRET"] ??= "test-only-jwt-secret-value-at-least-32-chars";
process.env["LOG_LEVEL"] ??= "error";
process.env["SINGLE_CLINIC_HOST_FALLBACK"] ??= "true";

process.env["STORAGE_ENDPOINT"] ??= "http://localhost:9000";
process.env["STORAGE_BUCKET"] ??= "clinic-test-files";
process.env["STORAGE_ACCESS_KEY_ID"] ??= "test_access_key";
process.env["STORAGE_SECRET_ACCESS_KEY"] ??= "test_secret_key";
process.env["STORAGE_FORCE_PATH_STYLE"] ??= "true";

process.env["SECRETS_MASTER_KEY"] ??= Buffer.alloc(32, 7).toString("base64");

process.env["AI_PROVIDER"] = "log";
