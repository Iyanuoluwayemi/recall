// A software stand-in for a device passkey, so scripts can test the real
// on-chain WebAuthn verifier without a fingerprint.
import { createHash, createSign, generateKeyPairSync, randomBytes } from "node:crypto";
import { passkey } from "../packages/client/src/index.ts";

export function softwarePasskey() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const spki = publicKey.export({ type: "spki", format: "der" });
  return passkey({ credentialId: randomBytes(20), publicKey: new Uint8Array(spki.subarray(-65)) }, async (challenge) => {
    const clientDataJSON = Buffer.from(JSON.stringify({
      type: "webauthn.get", challenge: Buffer.from(challenge).toString("base64url"), origin: "http://localhost:5173", crossOrigin: false,
    }));
    const rpIdHash = createHash("sha256").update("localhost").digest();
    const authenticatorData = Buffer.concat([rpIdHash, Buffer.from([0x05]), Buffer.alloc(4)]); // User present and verified.
    const signed = Buffer.concat([authenticatorData, createHash("sha256").update(clientDataJSON).digest()]);
    return { authenticatorData, clientDataJSON, signature: createSign("sha256").update(signed).sign(privateKey) };
  });
}
