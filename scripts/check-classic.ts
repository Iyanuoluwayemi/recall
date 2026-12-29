// Checks revoking from an ordinary (G...) account, where the owner pays and signs.
// This is the path a browser wallet uses. Run: node scripts/check-classic.ts
import { readFileSync } from "node:fs";
import { Keypair, nativeToScVal } from "@stellar/stellar-sdk";
import { XLM_CONTRACT, call, localPayer, revoke, server } from "../packages/client/src/index.ts";
import { addr, i128 } from "../packages/client/src/scval.ts";
import { RpcReader, scan, toRevokeItem } from "../packages/scanner/src/index.ts";

const { recall } = JSON.parse(readFileSync(new URL("../demo-results.json", import.meta.url), "utf8")) as { recall: string };
const owner = Keypair.random();
await server.fundAddress(owner.publicKey());
const until = nativeToScVal((await server.getLatestLedger()).sequence + 100_000, { type: "u32" });
for (const amount of [500n, 7n]) {
  await call(localPayer(owner), XLM_CONTRACT, "approve", [addr(owner.publicKey()), addr(Keypair.random().publicKey()), i128(amount * 10_000_000n), until]);
}
const reader = new RpcReader();
const before = await scan(reader, owner.publicKey());
const items = before.findings.map((f) => toRevokeItem(f.permission)).filter((i) => i !== null);
const done = await revoke(localPayer(owner), { recall, owner: owner.publicKey(), items, keepRule: null });
const after = await scan(reader, owner.publicKey());
const left = after.findings.filter((f) => f.permission.kind === "allowance").length;
const ok = items.length === 2 && done.revoked.every(Boolean) && done.signatures === 1 && left === 0;
console.log(`${ok ? "PASS" : "FAIL"}  one signature revoked ${items.length} approvals on ${owner.publicKey()}; ${left} left\nhttps://stellar.expert/explorer/testnet/tx/${done.hash}`);
process.exit(ok ? 0 : 1);
