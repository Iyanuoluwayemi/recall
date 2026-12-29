// The whole Recall story on testnet, from nothing: npm run demo
// Creates a smart account with risky access, scans it, recalls the access with
// one signature, and shows the agent being refused. Keys are never saved.
// Add "-- --passkey" to sign with a passkey-format key instead.
import { readFileSync, writeFileSync } from "node:fs";
import { Address, Keypair, Operation, hash } from "@stellar/stellar-sdk";
import { botPayment, createPracticeAccount, isRefusal, localKey, localPayer, revoke, server, submit } from "../packages/client/src/index.ts";
import { RpcReader, scan, toRevokeItem, type RevokePlan } from "../packages/scanner/src/index.ts";
import { printReport } from "./print.ts";
import { softwarePasskey } from "./software-passkey.ts";

const usePasskey = process.argv.includes("--passkey");
const tx: Record<string, string> = {};
let failed = false;
const check = (name: string, ok: boolean) => {
  failed ||= !ok;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
};
const step = (s: string) => console.log(`\n== ${s}`);

async function deployRecall() {
  const kp = Keypair.random();
  await server.fundAddress(kp.publicKey());
  const wasm = readFileSync(new URL("../target/wasm/wasm32v1-none/release/recall.wasm", import.meta.url));
  await submit(localPayer(kp), Operation.uploadContractWasm({ wasm }));
  const r = await submit(localPayer(kp), Operation.createCustomContract({ address: Address.fromString(kp.publicKey()), wasmHash: hash(wasm) }));
  tx["deploy_recall"] = r.hash;
  return String(r.value);
}

step(`Setting up an account owned by a ${usePasskey ? "passkey" : "local key"}, and deploying Recall`);
const owner = usePasskey ? softwarePasskey() : localKey(Keypair.random());
const [practice, recall] = await Promise.all([createPracticeAccount(owner, (s) => console.log(`   ${s}`)), deployRecall()]);
const { account } = practice;
console.log(`account ${account}\nrecall  ${recall}`);
tx["bot_payment_before"] = (await botPayment(practice)).hash;

step("Scanning");
const reader = new RpcReader();
const options = { ownerKeys: [owner.id] };
const before = await scan(reader, account, options);
printReport(before);
const seen = before.findings.map((f) => `${f.risk}: ${f.summary}`).join("\n");
check("the scan found exactly the access that was granted", before.findings.length === 5);
check("the unlimited bot is high risk", /high: “old trading bot” can move any amount of XLM/.test(seen));
check("the shopping agent's real limit is shown", /medium: “shopping agent” can spend up to 10 XLM per day/.test(seen));
check("the large approval is high risk", /high: \S+ can spend up to 500 XLM until/.test(seen));
check("the small, short approval is low risk", /low: \S+ can spend up to 5 XLM until/.test(seen));
check("your own access is recognised", before.keepRule !== null);

step("Recalling everything except your own access");
const items = before.findings.filter((f) => f.risk !== "owner").map((f) => toRevokeItem(f.permission)).filter((i) => i !== null);
const plan: RevokePlan = { recall, owner: account, items, keepRule: before.keepRule };
const done = await revoke(localPayer(practice.payer), plan, { signer: { account, key: owner, ruleId: before.keepRule ?? 0 } });
tx["recall"] = done.hash;
check(`one signature revoked ${items.length} permissions`, done.signatures === 1 && items.length === 4 && done.revoked.every(Boolean));

const after = await scan(reader, account, options);
printReport(after);
check("only your own access remains", after.findings.length === 1 && after.findings[0]!.risk === "owner");
check("the bot's next payment is refused", await botPayment(practice).then(() => false, isRefusal));

if (!usePasskey) {
  writeFileSync(new URL("../demo-results.json", import.meta.url), JSON.stringify({ network: "testnet", recall, account, ownerPublicKey: owner.id, tx }, null, 2) + "\n");
}
console.log(`\nTransactions:\n${Object.entries(tx).map(([k, v]) => `  ${k}: https://stellar.expert/explorer/testnet/tx/${v}`).join("\n")}`);
process.exit(failed ? 1 : 0);
