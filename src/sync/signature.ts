import { createHash, createPublicKey, verify } from "node:crypto";

/** SPKI DER prefix of an Ed25519 public key; the raw 32 bytes follow it. */
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

/**
 * Throws unless `header` (`ed25519:<key id>:<base64 signature>`) signs `body`
 * with one of `publicKeys` (raw Ed25519 keys in base64, comma-separated).
 */
export function assertSigned(body: string, header: string | null, publicKeys: string): void {
  const [algorithm, keyId, signature] = (header ?? "").split(":");
  if (algorithm !== "ed25519" || !keyId || !signature) throw new Error("the catalog is not signed");

  for (const raw of publicKeys.split(",").map((key) => Buffer.from(key.trim(), "base64"))) {
    if (raw.length !== 32) continue;
    if (createHash("sha256").update(raw).digest("hex").slice(0, 16) !== keyId) continue;
    const key = createPublicKey({
      key: Buffer.concat([ED25519_SPKI_PREFIX, raw]),
      format: "der",
      type: "spki",
    });
    if (verify(null, Buffer.from(body, "utf8"), key, Buffer.from(signature, "base64"))) return;
    throw new Error("the catalog signature does not match its content");
  }
  throw new Error(`the catalog is signed by an unknown key (${keyId})`);
}
