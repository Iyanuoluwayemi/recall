import { Address, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import type { Permission } from "./types.ts";

export type RevokeItem = { type: "allowance"; token: string; spender: string } | { type: "rule"; id: number };

export interface RevokePlan {
  recall: string;
  owner: string;
  items: RevokeItem[];
  keepRule: number | null;
}

const { ScVal } = xdr;
const address = (a: string) => Address.fromString(a).toScVal();
const u32 = (n: number) => nativeToScVal(n, { type: "u32" });

export function toRevokeItem(p: Permission): RevokeItem | null {
  if (p.kind === "allowance") return { type: "allowance", token: p.token.address, spender: p.spender };
  return p.kind === "rule" ? { type: "rule", id: p.id } : null;
}

export const recallArgs = (plan: RevokePlan): xdr.ScVal[] => [
  address(plan.owner),
  ScVal.scvVec(plan.items.map((i) =>
    i.type === "allowance"
      ? ScVal.scvVec([ScVal.scvSymbol("Allowance"), address(i.token), address(i.spender)])
      : ScVal.scvVec([ScVal.scvSymbol("Rule"), u32(i.id)]))),
  plan.keepRule === null ? ScVal.scvVoid() : u32(plan.keepRule),
];

const callKey = (contract: string, fn: string, args: readonly xdr.ScVal[]) =>
  `${contract}.${fn}(${args.map((a) => a.toXdr("base64")).join(",")})`;

function invocationKey(inv: xdr.SorobanAuthorizedInvocation): string {
  if (inv.function.type !== "sorobanAuthorizedFunctionTypeContractFn") throw new Error("Refusing to sign: this would deploy a contract.");
  const call = inv.function.value;
  return callKey(Address.fromScAddress(call.contractAddress).toString(), call.functionName.toString(), call.args);
}

/**
 * Throws unless signing would authorize exactly this plan and nothing else.
 *
 * Revoking calls into token contracts that a stranger may have written. Such a
 * contract can ask for extra permissions, like a transfer, while handling the
 * revoke. Always call this on what the network returns, before signing.
 */
export function assertOnlyRevokes(root: xdr.SorobanAuthorizedInvocation, plan: RevokePlan): void {
  if (invocationKey(root) !== callKey(plan.recall, "recall", recallArgs(plan))) {
    throw new Error("Refusing to sign: this is not the revoke you chose.");
  }
  const allowed = new Set(plan.items.map((i) =>
    i.type === "allowance"
      ? callKey(i.token, "approve", [address(plan.owner), address(i.spender), nativeToScVal(0n, { type: "i128" }), u32(0)])
      : callKey(plan.owner, "remove_context_rule", [u32(i.id)])));
  for (const sub of root.subInvocations) {
    if (!allowed.delete(invocationKey(sub)) || sub.subInvocations.length) {
      throw new Error("Refusing to sign: a contract asked for more than a revoke.");
    }
  }
}
