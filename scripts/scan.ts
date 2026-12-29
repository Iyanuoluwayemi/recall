// Read-only scan of any testnet address: npm run scan -- <address> [ownerKey...]
import { RpcReader, scan } from "../packages/scanner/src/index.ts";
import { printReport } from "./print.ts";

const args = process.argv.slice(2).filter((a) => a !== "--json");
const [address, ...ownerKeys] = args;
if (!address || !/^[GC][A-Z2-7]{55}$/.test(address)) {
  console.error("Usage: npm run scan -- <G... or C... address> [your public key...] [--json]");
  process.exit(2);
}
const report = await scan(new RpcReader(), address, { ownerKeys });
if (process.argv.includes("--json")) {
  console.log(JSON.stringify(report, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2));
} else {
  printReport(report);
}
