import { Account, Keypair, Networks, Operation, TransactionBuilder, authorizeEntry, hash, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { assertOnlyRevokes, recallArgs, type RevokePlan } from "@recall/scanner";
import type { AccountKey } from "./keys.ts";
import { addr, bytes, map, struct, u32, vec } from "./scval.ts";

export const NETWORK = Networks.TESTNET;
export const server = new rpc.Server("https://soroban-testnet.stellar.org");

type Invocation = xdr.SorobanAuthorizedInvocation;
type HostOperation = ReturnType<typeof Operation.invokeHostFunction>;

/** Pays the fee and signs the transaction itself. */
export interface Payer {
  address: string;
  /** Takes and returns a base64 transaction. */
  signTransaction(xdr: string): Promise<string>;
}

export const localPayer = (kp: Keypair): Payer => ({
  address: kp.publicKey(),
  signTransaction: async (xdr) => {
    const tx = TransactionBuilder.fromXDR(xdr, NETWORK);
    tx.sign(kp);
    return tx.toXDR();
  },
});

export interface SmartSigner {
  account: string;
  key: AccountKey;
  ruleId: number;
}

export type Stage = "preparing" | "signing" | "sending";

export interface SubmitOptions {
  /** Signs for a smart account. Leave out when the payer is the owner. */
  signer?: SmartSigner;
  /** Runs on everything about to be authorized. Throw to refuse. */
  inspect?: (root: Invocation) => void;
  onStage?: (stage: Stage) => void;
}

const contexts = (inv: Invocation): number => 1 + inv.subInvocations.reduce((n, s) => n + contexts(s), 0);

const signEntry = ({ account, key, ruleId }: SmartSigner, root: Invocation) =>
  async (_preimage: xdr.HashIdPreimage, payload: Uint8Array) => {
    const ids = vec(...Array<xdr.ScVal>(contexts(root)).fill(u32(ruleId)));
    const digest = hash(struct({ account: addr(account), context_rule_ids: ids, signature_payload: bytes(payload) }).toXdr());
    return {
      address: account,
      signatureScVal: struct({ context_rule_ids: ids, signers: map([key.signer, bytes(await key.sign(digest))]) }),
    };
  };

export async function submit(payer: Payer, op: HostOperation, { signer, inspect, onStage }: SubmitOptions = {}) {
  onStage?.("preparing");
  const source = await server.getAccount(payer.address);
  const build = (operation: HostOperation) =>
    // A fresh Account each time, because building a transaction advances it.
    new TransactionBuilder(new Account(source.accountId(), source.sequenceNumber()), { fee: "1000000", networkPassphrase: NETWORK })
      .addOperation(operation).setTimeout(600).build(); // Ten minutes, so there is time to read a wallet prompt.
  const simulate = async (tx: ReturnType<typeof build>) => {
    const sim = await server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
    return sim;
  };

  let tx = build(op);
  let sim = await simulate(tx);
  const entries = sim.result?.auth ?? [];
  for (const entry of entries) {
    const byPayer = entry.credentials.type === "sorobanCredentialsSourceAccount";
    if (signer && byPayer) throw new Error("Refusing to sign: the fee payer was asked for its own permission.");
    if (!signer && !byPayer) throw new Error("This needs a signature from an account that is not connected.");
    inspect?.(entry.rootInvocation);
  }
  if (inspect && entries.length !== 1) throw new Error("Refusing to sign: expected exactly one permission request.");

  onStage?.("signing");
  if (signer) {
    const auth: xdr.SorobanAuthorizationEntry[] = [];
    for (const entry of entries) { // One at a time: each may show a prompt.
      auth.push(await authorizeEntry(entry, signEntry(signer, entry.rootInvocation), sim.latestLedger + 100, NETWORK));
    }
    const { func } = tx.operations[0] as unknown as { func: xdr.HostFunction };
    tx = build(Operation.invokeHostFunction({ func, auth }));
    sim = await simulate(tx); // This time the real signature checks run.
  }
  const signed = await payer.signTransaction(rpc.assembleTransaction(tx, sim).build().toXDR());

  onStage?.("sending");
  const sent = await server.sendTransaction(TransactionBuilder.fromXDR(signed, NETWORK));
  if (sent.status !== "PENDING") throw new Error(`The network did not accept the transaction (${sent.status}).`);
  const res = await server.pollTransaction(sent.hash, { attempts: 60, sleepStrategy: () => 700 });
  if (res.status !== "SUCCESS") throw new Error(`The transaction did not succeed (${res.status}). ID: ${sent.hash}`);
  return { hash: sent.hash, value: res.returnValue ? scValToNative(res.returnValue) : null, signatures: signer ? entries.length : 1 };
}

export const call = (payer: Payer, contract: string, fn: string, args: xdr.ScVal[], options?: SubmitOptions) =>
  submit(payer, Operation.invokeContractFunction({ contract, function: fn, args }), options);

/** Submits a plan, refusing to sign anything beyond it. */
export async function revoke(payer: Payer, plan: RevokePlan, options: Omit<SubmitOptions, "inspect"> = {}) {
  const r = await call(payer, plan.recall, "recall", recallArgs(plan), { ...options, inspect: (root) => assertOnlyRevokes(root, plan) });
  return { hash: r.hash, signatures: r.signatures, revoked: (r.value as unknown[]).map((o) => Number(o) === 0) };
}
