import type { Keypair } from "@stellar/stellar-sdk";
import { hex } from "@recall/scanner";
import { addr, bytes, struct, sym, vec } from "./scval.ts";

/** Testnet verifier contracts used by OpenZeppelin smart accounts. */
const ED25519_VERIFIER = "CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4";
const WEBAUTHN_VERIFIER = "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F";

/** A key that can sign for a smart account. */
export interface AccountKey {
  /** Matches the key the scanner reports for this signer. */
  id: string;
  signer: ReturnType<typeof vec>;
  sign(digest: Uint8Array): Promise<Uint8Array>;
}

export const localKey = (kp: Keypair): AccountKey => ({
  id: hex(kp.rawPublicKey()),
  signer: vec(sym("External"), addr(ED25519_VERIFIER), bytes(kp.rawPublicKey())),
  sign: async (digest) => kp.sign(digest),
});

export interface PasskeyInfo {
  credentialId: Uint8Array;
  /** Uncompressed P-256 point, 65 bytes. */
  publicKey: Uint8Array;
}

/** The part of a WebAuthn assertion that the verifier needs. */
export interface Assertion {
  authenticatorData: Uint8Array;
  clientDataJSON: Uint8Array;
  /** DER-encoded, as browsers return it. */
  signature: Uint8Array;
}

export function passkey(info: PasskeyInfo, assert: (challenge: Uint8Array, credentialId: Uint8Array) => Promise<Assertion>): AccountKey {
  const keyData = new Uint8Array([...info.publicKey, ...info.credentialId]);
  return {
    id: hex(keyData),
    signer: vec(sym("External"), addr(WEBAUTHN_VERIFIER), bytes(keyData)),
    sign: async (digest) => {
      const a = await assert(digest, info.credentialId);
      return struct({
        authenticator_data: bytes(a.authenticatorData),
        client_data: bytes(a.clientDataJSON),
        signature: bytes(compactSignature(a.signature)),
      }).toXdr();
    },
  };
}

const P256_ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

/** Converts a DER signature to 64 bytes, with the low S value Stellar requires. */
export function compactSignature(der: Uint8Array): Uint8Array {
  let at = 2;
  if (der[0] !== 0x30 || der[1] !== der.length - 2) throw new Error("Unexpected passkey signature format.");
  const integer = () => {
    const length = der[at + 1];
    if (der[at] !== 0x02 || !length || at + 2 + length > der.length) throw new Error("Unexpected passkey signature format.");
    const value = BigInt(`0x${hex(der.slice(at + 2, at + 2 + length))}`);
    at += 2 + length;
    return value;
  };
  const r = integer();
  let s = integer();
  if (s > P256_ORDER / 2n) s = P256_ORDER - s;
  const digits = [r, s].map((n) => n.toString(16).padStart(64, "0")).join("");
  return Uint8Array.from(digits.match(/../g)!, (h) => parseInt(h, 16));
}
