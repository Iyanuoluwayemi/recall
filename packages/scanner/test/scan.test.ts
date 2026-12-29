import assert from "node:assert/strict";
import { test } from "node:test";
import { clean, explain, formatAmount, scan, type ApproveEvent, type ChainReader, type RawRule, type Rule, type TokenInfo } from "../src/index.ts";

const ME = "CACCOUNT", XLM = "CXLM";
const clock = { ledger: 200_000, oldestLedger: 80_000, secondsPerLedger: 5, now: new Date("2026-12-23T12:00:00Z") };
const xlm: TokenInfo = { address: XLM, symbol: "XLM", decimals: 7, balance: 1_000_000_000n, builtIn: true };
const event = (spender: string, order: string, expiresAtLedger = 900_000): ApproveEvent => ({ token: XLM, spender, order, expiresAtLedger });
const rawRule = (id: number, over: Partial<RawRule> = {}): RawRule => ({
  id, name: `rule ${id}`, scope: { type: "contract", address: XLM }, signers: [{ type: "external", verifier: "V", key: "agent" }],
  policies: [], expiresAtLedger: null, ...over,
});
const ownerRule = rawRule(0, { scope: { type: "everything" }, signers: [{ type: "external", verifier: "V", key: "me" }] });

function chain(over: Partial<ChainReader> = {}, allowances: Record<string, bigint> = {}, rules: RawRule[] = [ownerRule]): ChainReader {
  return {
    clock: async () => clock,
    approveEvents: async () => [],
    allowance: async (_t, _o, s) => allowances[s] ?? 0n,
    token: async (a) => (a === XLM ? xlm : null),
    nextRuleId: async () => Math.max(...rules.map((r) => r.id)) + 1,
    rule: async (_a, id) => rules.find((r) => r.id === id) ?? null,
    ruleCount: async () => rules.length,
    policy: async (address) => ({ type: "unrecognised", address }),
    classicSigners: async () => [],
    ...over,
  };
}
const mine = { ownerKeys: ["me"] };
const kinds = (r: Awaited<ReturnType<typeof scan>>, kind: string) => r.findings.filter((f) => f.permission.kind === kind);

test("hides approvals that expired or were already revoked", async () => {
  const r = await scan(chain({ approveEvents: async () => [event("GONE", "1"), event("LIVE", "2")] }, { LIVE: 5n }), ME, mine);
  assert.deepEqual(kinds(r, "allowance").map((f) => (f.permission as any).spender), ["LIVE"]);
});

test("uses the latest approval when one was replaced", async () => {
  const events = [event("APP", "2", 210_000), event("APP", "1", 900_000)];
  const r = await scan(chain({ approveEvents: async () => events }, { APP: 5n }), ME, mine);
  assert.equal(kinds(r, "allowance").length, 1);
  assert.equal((kinds(r, "allowance")[0]!.permission as any).expiresAtLedger, 210_000);
});

test("checks spenders the user adds, and says the end date is unknown", async () => {
  const r = await scan(chain({}, { OLD: 5n }), ME, { ...mine, knownApprovals: [{ token: XLM, spender: "OLD" }] });
  assert.match(kinds(r, "allowance")[0]!.summary, /end date is unknown/);
});

test("finds rules across gaps left by removed rules", async () => {
  const r = await scan(chain({}, {}, [ownerRule, rawRule(7)]), ME, mine);
  assert.deepEqual(kinds(r, "rule").map((f) => (f.permission as Rule).id).sort(), [0, 7]);
});

test("reports a gap when a rule cannot be read", async () => {
  const r = await scan(chain({ ruleCount: async () => 2 }), ME, mine);
  assert.ok(r.coverage.gaps.some((g) => g.includes("2 rule(s) but 1")));
});

test("reports a gap when an approval cannot be read", async () => {
  const r = await scan(chain({ approveEvents: async () => [event("X", "1")], allowance: async () => { throw new Error("down"); } }), ME, mine);
  assert.ok(r.coverage.gaps.some((g) => g.includes("may still be active")));
});

test("always states how far back approvals were checked", async () => {
  const r = await scan(chain(), ME, mine);
  assert.ok(r.coverage.gaps.some((g) => g.includes("older than about 7 days")));
});

test("does not claim to understand an unknown contract", async () => {
  const r = await scan(chain({ nextRuleId: async () => null }), ME, mine);
  assert.equal(r.accountType, "other-contract");
  assert.ok(r.coverage.gaps.some((g) => g.includes("not a smart account")));
});

test("a network failure fails the scan instead of returning a clean result", async () => {
  await assert.rejects(scan(chain({ approveEvents: async () => { throw new Error("offline"); } }), ME, mine), /offline/);
});

test("keeps the owner's rule, but not one shared with someone else", async () => {
  assert.equal((await scan(chain(), ME, mine)).keepRule, 0);
  const shared = { ...ownerRule, signers: [...ownerRule.signers, { type: "delegated" as const, address: "OTHER" }] };
  const r = await scan(chain({}, {}, [shared]), ME, mine);
  assert.equal(r.keepRule, null);
  assert.equal(r.findings[0]!.risk, "high");
});

const rule = (over: Partial<Rule> = {}): Rule => ({ ...rawRule(1), kind: "rule", token: xlm, policies: [], ...over });
const see = (r: Rule) => explain(r, ME, clock);

test("explains limited and unlimited agents differently", () => {
  assert.equal(see(rule()).risk, "high");
  assert.match(see(rule()).summary, /any amount of XLM with no end date/);
  const limited = rule({ policies: [{ type: "spending-limit", address: "P", limit: 100_000_000n, periodLedgers: 17_280 }] });
  assert.equal(see(limited).risk, "medium");
  assert.match(see(limited).summary, /up to 10 XLM per day/);
  assert.equal(see({ ...limited, expiresAtLedger: clock.ledger + 1_000 }).risk, "low");
});

test("never treats an unrecognised policy as a limit", () => {
  const f = see(rule({ policies: [{ type: "unrecognised", address: "P" }] }));
  assert.equal(f.risk, "high");
  assert.ok(f.reasons.some((r) => r.includes("unverified")));
});

test("treats a rule on the account itself as full control", () => {
  const f = see(rule({ scope: { type: "contract", address: ME }, token: null }));
  assert.equal(f.risk, "high");
  assert.match(f.summary, /full control/);
});

test("marks expired rules inactive", () => assert.equal(see(rule({ expiresAtLedger: 5 })).risk, "inactive"));

test("rates allowances by share of balance and by time", () => {
  const a = { kind: "allowance" as const, token: xlm, spender: "APP", amount: 1_000_000_000n, expiresAtLedger: 900_000 };
  assert.equal(explain(a, ME, clock).risk, "high");
  assert.equal(explain({ ...a, amount: 5n }, ME, clock).risk, "medium");
  assert.equal(explain({ ...a, amount: 5n, expiresAtLedger: clock.ledger + 1_000 }, ME, clock).risk, "low");
  const custom = explain({ ...a, amount: 5n, expiresAtLedger: clock.ledger + 1_000, token: { ...xlm, builtIn: false } }, ME, clock);
  assert.equal(custom.risk, "medium");
  assert.ok(custom.reasons.some((r) => r.includes("could be false")));
});

test("rates classic signers by what their weight allows", () => {
  const s = { kind: "signer" as const, key: "GOTHER", weight: 1, mediumThreshold: 0, highThreshold: 0 };
  assert.equal(explain(s, "GME", clock).risk, "high");
  assert.equal(explain({ ...s, mediumThreshold: 2, highThreshold: 2 }, "GME", clock).risk, "medium");
  assert.equal(explain({ ...s, key: "GME" }, "GME", clock).risk, "owner");
});

test("formats amounts exactly and strips hidden characters", () => {
  assert.equal(formatAmount(12_345_678_900_000n, 7), "1,234,567.89");
  assert.equal(formatAmount(1n, 7), "0.0000001");
  assert.equal(formatAmount(1_500n, 0), "1,500");
  assert.equal(clean("safe\u202Eagent\n"), "safeagent");
});
