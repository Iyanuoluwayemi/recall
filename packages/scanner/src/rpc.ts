import { Account, Address, Networks, Operation, TransactionBuilder, nativeToScVal, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { pooled, type ApproveEvent, type ChainReader, type RawRule } from "./scan.ts";
import type { ClassicSigner, PolicyInfo, RuleScope, SignerRef, TokenInfo } from "./types.ts";

/** Contract code Recall understands, by WASM hash (OpenZeppelin v0.7.3, v0.8.0). */
const ACCOUNT_CODE = new Set([
  "203e2970d9fed24fb5fca2e0aeebb3c1e4648b76dd6601567178e6474c9fec6f",
  "c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1",
]);
const POLICY_CODE: Record<string, "spending-limit" | "threshold"> = {
  "2f3a00fd045e93f19d9cfc5b76c84954f6f8cf2ab4c2bdd5f075f5be7a2df027": "spending-limit",
  "9bc17db0a804d6c82231a268c43bac1413650ea92cac0022e0d0a3b66ddc8189": "spending-limit",
  "9c73d4810201c8becec8bedb88bad888ae7b53eb6a0dadb120ac2276527a37a8": "threshold",
  "f72a11de6e2d5d2495d98fe61e04cd13544e64156a5a3be83ef8c2e403d14a94": "threshold",
  "13c8cfb9b94638e1cdaab2c825781a5554467d7643def2a5d51d98fd02ee499a": "threshold",
  "79b4e299c39c9bfb7a64d03c896b510cee382770714ac9b2f00ee2c9df4c5d13": "threshold",
};

const EVENT_RANGE = 10_000;
const PAGE = 1_000;
// Simulations need a source address but never use its keys or balance.
const NOBODY = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

export const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const address = (a: string) => Address.fromString(a).toScVal();
const u32 = (n: number) => nativeToScVal(n, { type: "u32" });
const text = (v: unknown) => (v instanceof Uint8Array ? new TextDecoder().decode(v) : String(v));

class ContractError extends Error {}

export interface NetworkConfig {
  rpcUrl: string;
  horizonUrl: string;
  passphrase: string;
}

export const TESTNET: NetworkConfig = {
  rpcUrl: "https://soroban-testnet.stellar.org",
  horizonUrl: "https://horizon-testnet.stellar.org",
  passphrase: Networks.TESTNET,
};

export class RpcReader implements ChainReader {
  private readonly server: rpc.Server;
  private readonly config: NetworkConfig;

  constructor(config: NetworkConfig = TESTNET) {
    this.config = config;
    this.server = new rpc.Server(config.rpcUrl);
  }

  /** Runs a read-only contract call and returns the decoded result. */
  async read(contract: string, fn: string, args: xdr.ScVal[] = []): Promise<any> {
    const tx = new TransactionBuilder(new Account(NOBODY, "0"), { fee: "100", networkPassphrase: this.config.passphrase })
      .addOperation(Operation.invokeContractFunction({ contract, function: fn, args }))
      .setTimeout(60)
      .build();
    const sim = await this.server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) throw new ContractError(sim.error);
    if (!sim.result) throw new ContractError("no result");
    return scValToNative(sim.result.retval);
  }

  async clock() {
    // The server returns close times that the SDK's type does not list.
    const h = await this.server.getHealth() as rpc.Api.GetHealthResponse & { latestLedgerCloseTime?: string; oldestLedgerCloseTime?: string };
    const newest = Number(h.latestLedgerCloseTime), oldest = Number(h.oldestLedgerCloseTime);
    const measured = (newest - oldest) / (h.latestLedger - h.oldestLedger);
    return {
      ledger: h.latestLedger,
      // Leave room for the window to move while the scan runs.
      oldestLedger: h.oldestLedger + 60,
      secondsPerLedger: measured > 0 ? measured : 5,
      now: newest > 0 ? new Date(newest * 1000) : new Date(),
    };
  }

  async approveEvents(owner: string, fromLedger: number, toLedger: number): Promise<ApproveEvent[]> {
    const topics = [[xdr.ScVal.scvSymbol("approve").toXdr("base64"), address(owner).toXdr("base64"), "**"]];
    const filters: rpc.Api.EventFilter[] = [{ type: "contract", topics }];
    const starts: number[] = [];
    for (let l = fromLedger; l <= toLedger; l += EVENT_RANGE) starts.push(l);

    const pages = await pooled(starts, async (startLedger) => {
      const endLedger = Math.min(startLedger + EVENT_RANGE, toLedger + 1);
      const events: rpc.Api.EventResponse[] = [];
      let page = await this.server.getEvents({ startLedger, endLedger, filters, limit: PAGE });
      events.push(...page.events);
      while (page.events.length === PAGE) {
        page = await this.server.getEvents({ cursor: page.cursor, filters, limit: PAGE });
        events.push(...page.events.filter((e) => e.ledger < endLedger));
      }
      return events;
    });
    return pages.flat().flatMap((e) => {
      try {
        const data = scValToNative(e.value);
        const expires = Array.isArray(data) ? data[1] : data.live_until_ledger;
        return [{ token: String(e.contractId), spender: String(scValToNative(e.topic[2]!)), expiresAtLedger: Number(expires), order: e.id }];
      } catch {
        return []; // Not a standard approval event.
      }
    });
  }

  async allowance(token: string, owner: string, spender: string): Promise<bigint> {
    return BigInt(await this.read(token, "allowance", [address(owner), address(spender)]));
  }

  async token(id: string, owner: string): Promise<TokenInfo | null> {
    try {
      const [instance, decimals, symbol] = await Promise.all([
        this.server.getContractInstance(id), this.read(id, "decimals"), this.read(id, "symbol"),
      ]);
      const balance = await this.read(id, "balance", [address(owner)]).then(BigInt, () => null);
      const builtIn = instance.executable.type === "contractExecutableStellarAsset";
      let label = text(symbol);
      if (builtIn) {
        // Anyone can issue an asset with a famous code, so always show the issuer.
        const issuer = text(await this.read(id, "name")).split(":")[1];
        label = issuer ? `${label} (issuer ${issuer.slice(0, 4)}…${issuer.slice(-4)})` : "XLM";
      }
      return { address: id, symbol: label.replace(/[\p{Cc}\p{Cf}]/gu, "").slice(0, 40), decimals: Number(decimals), balance, builtIn };
    } catch (err) {
      if (err instanceof ContractError) return null;
      throw err;
    }
  }

  private async codeHash(contract: string): Promise<{ hash: string | null; storage: xdr.ScMapEntry[] }> {
    const instance = await this.server.getContractInstance(contract);
    const ex = instance.executable;
    return { hash: ex.type === "contractExecutableWasm" ? hex(ex.value.value) : null, storage: [...(instance.storage ?? [])] };
  }

  async nextRuleId(account: string): Promise<number | null> {
    const { hash, storage } = await this.codeHash(account);
    if (!hash || !ACCOUNT_CODE.has(hash)) return null;
    for (const { key, val } of storage) {
      const k = scValToNative(key);
      if (Array.isArray(k) && k[0] === "NextId") return Number(scValToNative(val));
    }
    return null;
  }

  async ruleCount(account: string): Promise<number> {
    return Number(await this.read(account, "get_context_rules_count"));
  }

  async rule(account: string, id: number): Promise<RawRule | null> {
    let r: any;
    try {
      r = await this.read(account, "get_context_rule", [u32(id)]);
    } catch (err) {
      if (err instanceof ContractError) return null; // Counted against ruleCount by the caller.
      throw err;
    }
    const [kind, target] = r.context_type;
    const scope: RuleScope =
      kind === "Default" ? { type: "everything" }
      : kind === "CallContract" ? { type: "contract", address: String(target) }
      : String(kind).startsWith("CreateContract") ? { type: "deploy" }
      : { type: "unknown", label: String(kind) };
    const signers: SignerRef[] = r.signers.map(([type, a, key]: [string, string, Uint8Array]) =>
      type === "External" ? { type: "external", verifier: String(a), key: hex(key) } : { type: "delegated", address: String(a) });
    return { id, name: text(r.name), scope, signers, policies: r.policies.map(String), expiresAtLedger: r.valid_until ?? null };
  }

  async policy(policy: string, account: string, ruleId: number): Promise<PolicyInfo> {
    // Trust a policy's answers only if its code is known; any contract can
    // claim to enforce a limit.
    const { hash } = await this.codeHash(policy);
    const kind = hash ? POLICY_CODE[hash] : undefined;
    if (kind === "threshold") return { type: "threshold", address: policy };
    if (kind !== "spending-limit") return { type: "unrecognised", address: policy };
    const d = await this.read(policy, "get_spending_limit_data", [u32(ruleId), address(account)]);
    return { type: "spending-limit", address: policy, limit: BigInt(d.spending_limit), periodLedgers: Number(d.period_ledgers) };
  }

  async classicSigners(account: string): Promise<ClassicSigner[]> {
    const res = await fetch(`${this.config.horizonUrl}/accounts/${account}`);
    if (!res.ok) throw new Error(res.status === 404 ? "This account does not exist on this network." : `Horizon returned ${res.status}.`);
    const body = await res.json() as { signers: { key: string; weight: number }[]; thresholds: { med_threshold: number; high_threshold: number } };
    return body.signers.filter((s) => s.weight > 0).map((s) => ({
      kind: "signer", key: s.key, weight: s.weight,
      mediumThreshold: body.thresholds.med_threshold, highThreshold: body.thresholds.high_threshold,
    }));
  }
}
