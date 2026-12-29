import { explain, isOwnersOwnRule } from "./explain.ts";
import type { Allowance, ClassicSigner, Clock, Permission, PolicyInfo, Risk, Rule, RuleScope, ScanReport, SignerRef, TokenInfo } from "./types.ts";

export interface ApproveEvent {
  token: string;
  spender: string;
  expiresAtLedger: number;
  /** Position in chain history, used to pick the latest approval. */
  order: string;
}

export interface RawRule {
  id: number;
  name: string;
  scope: RuleScope;
  signers: SignerRef[];
  policies: string[];
  expiresAtLedger: number | null;
}

/** Everything the scan needs from the network, so tests can replace it. */
export interface ChainReader {
  clock(): Promise<Clock & { oldestLedger: number }>;
  approveEvents(owner: string, fromLedger: number, toLedger: number): Promise<ApproveEvent[]>;
  allowance(token: string, owner: string, spender: string): Promise<bigint>;
  token(address: string, owner: string): Promise<TokenInfo | null>;
  /** The next unused rule ID, or null if this is not a known smart account. */
  nextRuleId(account: string): Promise<number | null>;
  /** Null when the rule was removed. */
  rule(account: string, id: number): Promise<RawRule | null>;
  ruleCount(account: string): Promise<number>;
  policy(address: string, account: string, ruleId: number): Promise<PolicyInfo>;
  classicSigners(account: string): Promise<ClassicSigner[]>;
}

export interface ScanOptions {
  /** The user's own keys: hex public keys for smart accounts, or addresses. */
  ownerKeys?: string[];
  /** Extra pairs to check, for approvals older than the network's history. */
  knownApprovals?: { token: string; spender: string }[];
}

const MAX_CANDIDATES = 200;
const MAX_RULES = 500;
const ORDER: Risk[] = ["high", "medium", "low", "inactive", "owner"];

/** Runs `fn` over `items` a few at a time, to stay polite to public servers. */
export async function pooled<T, R>(items: T[], fn: (item: T) => Promise<R>, size = 6): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  }));
  return out;
}

export async function scan(chain: ChainReader, address: string, options: ScanOptions = {}): Promise<ScanReport> {
  const clock = await chain.clock();
  const gaps: string[] = [];
  const ownerKeys = new Set(options.ownerKeys ?? []);
  const isContract = address.startsWith("C");

  const tokens = new Map<string, Promise<TokenInfo | null>>();
  const tokenInfo = (id: string) => {
    if (!tokens.has(id)) tokens.set(id, chain.token(id, address));
    return tokens.get(id)!;
  };

  async function allowances(): Promise<Allowance[]> {
    const events = await chain.approveEvents(address, clock.oldestLedger, clock.ledger);
    const latest = new Map<string, { token: string; spender: string; expiresAtLedger: number | null; order: string }>();
    for (const k of options.knownApprovals ?? []) {
      latest.set(`${k.token}:${k.spender}`, { ...k, expiresAtLedger: null, order: "" });
    }
    for (const ev of events) {
      const key = `${ev.token}:${ev.spender}`;
      const seen = latest.get(key);
      if (!seen || ev.order > seen.order) latest.set(key, ev);
    }
    let candidates = [...latest.values()];
    if (candidates.length > MAX_CANDIDATES) {
      gaps.push(`Only the newest ${MAX_CANDIDATES} of ${candidates.length} approvals were checked.`);
      candidates = candidates.sort((a, b) => (a.order < b.order ? 1 : -1)).slice(0, MAX_CANDIDATES);
    }
    let unread = 0;
    const found = await pooled(candidates, async (c): Promise<Allowance | null> => {
      try {
        const amount = await chain.allowance(c.token, address, c.spender);
        if (amount <= 0n) return null;
        const token = await tokenInfo(c.token);
        if (!token) throw new Error("not a token");
        return { kind: "allowance", token, spender: c.spender, amount, expiresAtLedger: c.expiresAtLedger };
      } catch {
        unread++;
        return null;
      }
    });
    if (unread) gaps.push(`${unread} approval(s) could not be read and may still be active.`);
    const days = Math.round(((clock.ledger - clock.oldestLedger) * clock.secondsPerLedger) / 86_400);
    gaps.push(`Token approvals older than about ${days} days are not visible unless you add the spender yourself.`);
    return found.filter((a) => a !== null);
  }

  async function rules(nextId: number): Promise<Rule[]> {
    const ids = Array.from({ length: Math.min(nextId, MAX_RULES) }, (_, i) => i);
    const raw = (await pooled(ids, (id) => chain.rule(address, id))).filter((r) => r !== null);
    const count = await chain.ruleCount(address);
    if (raw.length !== count) {
      gaps.push(`The account reports ${count} rule(s) but ${raw.length} could be read.`);
    }
    return pooled(raw, async (r): Promise<Rule> => {
      const token = r.scope.type === "contract" && r.scope.address !== address ? await tokenInfo(r.scope.address) : null;
      const policies = await Promise.all(r.policies.map((p) => chain.policy(p, address, r.id)));
      return { ...r, kind: "rule", token, policies };
    });
  }

  const nextId = isContract ? await chain.nextRuleId(address) : null;
  if (isContract && nextId === null) {
    gaps.push("This contract is not a smart account Recall recognises, so its own access rules were not checked.");
  }
  const parts: Permission[][] = await Promise.all([
    allowances(),
    nextId === null ? [] : rules(nextId),
    isContract ? [] : chain.classicSigners(address),
  ]);

  const permissions = parts.flat();
  const own = permissions.find((p): p is Rule => p.kind === "rule" && isOwnersOwnRule(p, ownerKeys));
  return {
    address,
    accountType: !isContract ? "classic" : nextId === null ? "other-contract" : "smart-account",
    findings: permissions
      .map((p) => explain(p, address, clock, ownerKeys))
      .sort((a, b) => ORDER.indexOf(a.risk) - ORDER.indexOf(b.risk)),
    keepRule: own?.id ?? null,
    coverage: { fromLedger: clock.oldestLedger, toLedger: clock.ledger, gaps },
  };
}
