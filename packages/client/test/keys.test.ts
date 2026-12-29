import assert from "node:assert/strict";
import { createSign, createVerify, generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import { compactSignature } from "../src/index.ts";

const HALF = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n / 2n;

test("compact signatures are 64 bytes, low-S and still valid", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  for (let i = 0; i < 300; i++) { // Enough to cover short and high-S values.
    const der = createSign("sha256").update(`m${i}`).sign(privateKey);
    const sig = compactSignature(der);
    assert.equal(sig.length, 64);
    assert.ok(BigInt(`0x${Buffer.from(sig.slice(32)).toString("hex")}`) <= HALF);
    assert.ok(createVerify("sha256").update(`m${i}`).verify({ key: publicKey, dsaEncoding: "ieee-p1363" }, sig));
  }
});

test("rejects malformed signatures", () => {
  for (const bad of [[], [0x30, 0], [0x30, 4, 2, 9, 1, 1], [0x31, 6, 2, 1, 1, 2, 1, 1]]) {
    assert.throws(() => compactSignature(Uint8Array.from(bad)), /format/);
  }
});
