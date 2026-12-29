import { Address, Asset, Keypair, Operation, xdr } from "@stellar/stellar-sdk";
import { localKey, type AccountKey } from "./keys.ts";
import { addr, i128, map, struct, sym, u32, vec } from "./scval.ts";
import { NETWORK, call, localPayer, server, submit, type SmartSigner } from "./submit.ts";

const ACCOUNT_WASM = "c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1";
const SPENDING_LIMIT_POLICY = "CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5";
const XLM = 10_000_000n;
const DAY_LEDGERS = 17_280;
export const XLM_CONTRACT = Asset.native().contractId(NETWORK);

export interface PracticeAccount {
  account: string;
  /** Holds only testnet XLM, to pay network fees. */
  payer: Keypair;
  bot: Keypair;
  botRule: number;
}

/**
 * Creates a testnet smart account that two agents and two apps can spend from.
 *
 * A temporary key does the setup, so the owner is not asked to sign each grant.
 * Its access is removed at the end, leaving the owner's key in control.
 */
export async function createPracticeAccount(owner: AccountKey, onStep: (step: string) => void = () => {}): Promise<PracticeAccount> {
  const [setup, a, b, c, bot, shopper, exchange, game] = Array.from({ length: 8 }, () => Keypair.random()) as
    [Keypair, Keypair, Keypair, Keypair, Keypair, Keypair, Keypair, Keypair];
  const [p1, p2, p3] = [localPayer(a), localPayer(b), localPayer(c)];

  onStep("Getting test funds");
  await Promise.all([a, b, c, bot].map((k) => server.fundAddress(k.publicKey())));

  onStep("Creating the account");
  const deployed = await submit(p1, Operation.createCustomContract({
    address: Address.fromString(p1.address),
    wasmHash: Uint8Array.from(ACCOUNT_WASM.match(/../g)!, (h) => parseInt(h, 16)),
    constructorArgs: [vec(localKey(setup).signer), xdr.ScVal.scvMap([])],
  }));
  const account = String(deployed.value);
  const signer: SmartSigner = { account, key: localKey(setup), ruleId: 0 };

  onStep("Giving two agents and two apps access");
  const now = (await server.getLatestLedger()).sequence;
  const approve = (payer: typeof p1, spender: Keypair, amount: bigint, days: number) =>
    call(payer, XLM_CONTRACT, "approve", [addr(account), addr(spender.publicKey()), i128(amount * XLM), u32(now + days * DAY_LEDGERS)], { signer });
  const addRule = async (scope: xdr.ScVal, name: string, key: AccountKey, policies = xdr.ScVal.scvMap([])) => {
    const r = await call(p1, account, "add_context_rule",
      [scope, xdr.ScVal.scvString(name), xdr.ScVal.scvVoid(), vec(key.signer), policies], { signer });
    return Number((r.value as { id: number }).id);
  };
  const xlmOnly = vec(sym("CallContract"), addr(XLM_CONTRACT));
  const limit = map([addr(SPENDING_LIMIT_POLICY), struct({ spending_limit: i128(10n * XLM), period_ledgers: u32(DAY_LEDGERS) })]);

  const [botRule] = await Promise.all([
    // Rules share a counter, so they are added one after another.
    (async () => {
      await addRule(xlmOnly, "shopping agent", localKey(shopper), limit);
      const id = await addRule(xlmOnly, "old trading bot", localKey(bot));
      await addRule(vec(sym("Default")), "owner", owner);
      return id;
    })(),
    call(p2, XLM_CONTRACT, "transfer", [addr(p2.address), addr(account), i128(100n * XLM)])
      .then(() => approve(p2, exchange, 500n, 60)),
    approve(p3, game, 5n, 1),
  ]);

  onStep("Handing control to you");
  await call(p1, account, "remove_context_rule", [u32(0)], { signer });
  return { account, payer: a, bot, botRule };
}

/** The old trading bot sends itself 1 XLM from the account. */
export const botPayment = (p: PracticeAccount) =>
  call(localPayer(p.payer), XLM_CONTRACT, "transfer", [addr(p.account), addr(p.bot.publicKey()), i128(XLM)],
    { signer: { account: p.account, key: localKey(p.bot), ruleId: p.botRule } });

/** True when the network rejected the payment, rather than being unreachable. */
export const isRefusal = (e: unknown) => e instanceof Error && /Error\((Auth|Contract)/.test(e.message);
