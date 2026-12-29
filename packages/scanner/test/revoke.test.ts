import assert from "node:assert/strict";
import { test } from "node:test";
import { Address, Keypair, StrKey, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { assertOnlyRevokes, recallArgs, type RevokePlan } from "../src/index.ts";

const contract = () => StrKey.encodeContract(Keypair.random().rawPublicKey());
const [recall, owner, token, spender] = [contract(), contract(), contract(), contract()] as [string, string, string, string];
const plan: RevokePlan = { recall, owner, keepRule: 0, items: [{ type: "allowance", token, spender }, { type: "rule", id: 1 }] };
const a = (x: string) => Address.fromString(x).toScVal();
const u32 = (n: number) => nativeToScVal(n, { type: "u32" });
const i128 = (n: bigint) => nativeToScVal(n, { type: "i128" });

const call = (to: string, fn: string, args: xdr.ScVal[], subInvocations: xdr.SorobanAuthorizedInvocation[] = []) =>
  new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({ contractAddress: Address.fromString(to).toScAddress(), functionName: fn, args })),
    subInvocations,
  });
const approve = (amount = 0n, subs: xdr.SorobanAuthorizedInvocation[] = []) =>
  call(token, "approve", [a(owner), a(spender), i128(amount), u32(0)], subs);
const removeRule = (id = 1) => call(owner, "remove_context_rule", [u32(id)]);
const steal = call(contract(), "transfer", [a(owner), a(spender), i128(999n)]);
const root = (...subs: xdr.SorobanAuthorizedInvocation[]) => call(recall, "recall", recallArgs(plan), subs);

test("accepts exactly the chosen revokes", () => assertOnlyRevokes(root(approve(), removeRule()), plan));

const attacks: [string, xdr.SorobanAuthorizedInvocation][] = [
  ["a transfer hidden inside a fake token's approve", root(approve(0n, [steal]), removeRule())],
  ["a transfer added beside the revokes", root(approve(), removeRule(), steal)],
  ["an approval that grants instead of revokes", root(approve(500n), removeRule())],
  ["removal of a rule the user did not choose", root(approve(), removeRule(0))],
  ["the same revoke repeated", root(approve(), approve())],
  ["a different contract posing as Recall", call(contract(), "recall", recallArgs(plan), [approve()])],
  ["different arguments", call(recall, "recall", recallArgs({ ...plan, keepRule: 5 }), [approve()])],
];
for (const [name, tree] of attacks) {
  test(`refuses ${name}`, () => assert.throws(() => assertOnlyRevokes(tree, plan), /Refusing to sign/));
}
