import type { ScanReport } from "../packages/scanner/src/index.ts";

const LABEL = { owner: "YOURS", high: "HIGH", medium: "MEDIUM", low: "LOW", inactive: "EXPIRED" };

export function printReport(r: ScanReport) {
  console.log(`\n${r.address} (${r.accountType})`);
  if (!r.findings.length) console.log("  No active access found in what was checked.");
  for (const f of r.findings) console.log(`  ${LABEL[f.risk].padEnd(8)}${f.summary}\n          ${f.reasons.join(" ")}`);
  console.log(`  Checked ledgers ${r.coverage.fromLedger} to ${r.coverage.toLedger}. Limits of this scan:`);
  for (const g of r.coverage.gaps) console.log(`   - ${g}`);
}
