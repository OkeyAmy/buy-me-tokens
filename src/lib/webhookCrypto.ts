/**
 * Stellar settlement webhook payloads are encrypted with AES-256-CTR:
 * body = `{"hash": "<hex>"}`, key = first 32 chars of STELLAR_WEBHOOK_SECRET,
 * IV = hex `x-stellar-iv` header.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export interface StellarEvent {
  event_id: string;
  event_type: string;
  meta_data: Record<string, unknown>;
  datetime?: string;
}

export function decryptWebhook(hash: string, ivHex: string, secret: string): StellarEvent | null {
  try {
    const key = Buffer.from(secret.padEnd(32, "0").slice(0, 32), "utf8");
    const decipher = createDecipheriv("aes-256-ctr", key, Buffer.from(ivHex, "hex"));
    const plain = Buffer.concat([decipher.update(Buffer.from(hash, "hex")), decipher.final()]).toString("utf8");
    const event = JSON.parse(plain) as StellarEvent;
    return event && typeof event === "object" && typeof event.event_type === "string" ? event : null;
  } catch {
    return null;
  }
}

/** Encrypt a Stellar settlement event (used by Practice mode, Horizon relayers, and tests). */
export function encryptWebhook(event: StellarEvent, secret: string): { body: { hash: string }; iv: string } {
  const iv = randomBytes(16);
  const key = Buffer.from(secret.padEnd(32, "0").slice(0, 32), "utf8");
  const cipher = createCipheriv("aes-256-ctr", key, iv);
  const hash = Buffer.concat([cipher.update(JSON.stringify(event), "utf8"), cipher.final()]).toString("hex");
  return { body: { hash }, iv: iv.toString("hex") };
}
