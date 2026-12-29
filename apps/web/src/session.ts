import { getNetworkDetails, isConnected, requestAccess, signTransaction } from "@stellar/varial-sdk";
import { Keypair } from "@stellar/stellar-sdk";
import { NETWORK, createPracticeAccount, localKey, localPayer, passkey, type AccountKey, type PasskeyInfo, type Payer, type PracticeAccount } from "@recall/client";
import { hex } from "@recall/scanner";

/** The Recall contract on testnet, built from this repository. */
export const RECALL_CONTRACT = "CDFZHS5GYB6VVVM37IGCYNC5NQONHC4SHUWHSVQRCOUFWH5PDBESICMP";

/** An account this browser can sign for. */
export type Session =
  | { type: "wallet"; address: string; payer: Payer }
  | { type: "practice"; address: string; payer: Payer; key: AccountKey; usesPasskey: boolean; practice: PracticeAccount };

const STORE = "recall.practice.v1";
const unhex = (s: string) => Uint8Array.from(s.match(/../g) ?? [], (h) => parseInt(h, 16));

// ---- Browser wallet ----

/** The wallet library gives up after 2 seconds, but an idle extension can take longer to wake, so ask again. */
async function walletInstalled(): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt++) {
    if ((await isConnected()).isConnected) return true;
  }
  return false;
}

export async function connectWallet(): Promise<Session> {
  if (!(await walletInstalled())) {
    throw new Error("No wallet found. Install the Varial (formerly Freighter) browser extension, then reload this page.");
  }
  const access = await requestAccess();
  if (access.error || !access.address) throw new Error("The wallet did not share an account. Nothing was changed.");
  const network = await getNetworkDetails();
  if (network.networkPassphrase !== NETWORK) throw new Error("Your wallet is on a different network. Switch it to Testnet and try again.");
  const { address } = access;
  return {
    type: "wallet", address,
    payer: {
      address,
      signTransaction: async (xdr) => {
        const r = await signTransaction(xdr, { networkPassphrase: NETWORK, address });
        if (r.error || !r.signedTxXdr) throw new Error("The wallet did not sign. Nothing was changed.");
        return r.signedTxXdr;
      },
    },
  };
}

// ---- Practice account ----

export const passkeysAvailable = () => typeof PublicKeyCredential !== "undefined";

async function createPasskey(): Promise<PasskeyInfo> {
  const made = await navigator.credentials.create({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      rp: { name: "Recall" },
      user: { id: crypto.getRandomValues(new Uint8Array(16)), name: "Recall practice account", displayName: "Recall practice account" },
      pubKeyCredParams: [{ type: "public-key", alg: -7 }],
      authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
    },
  }) as PublicKeyCredential | null;
  const spki = (made?.response as AuthenticatorAttestationResponse | undefined)?.getPublicKey();
  if (!made || !spki) throw new Error("This device could not create a passkey. Use a temporary key instead.");
  return { credentialId: new Uint8Array(made.rawId), publicKey: new Uint8Array(spki).slice(-65) };
}

const devicePasskey = (info: PasskeyInfo) =>
  passkey(info, async (challenge, credentialId) => {
    const got = await navigator.credentials.get({
      publicKey: {
        challenge: Uint8Array.from(challenge),
        allowCredentials: [{ type: "public-key", id: Uint8Array.from(credentialId) }],
        userVerification: "required",
      },
    }) as PublicKeyCredential;
    const r = got.response as AuthenticatorAssertionResponse;
    return { authenticatorData: new Uint8Array(r.authenticatorData), clientDataJSON: new Uint8Array(r.clientDataJSON), signature: new Uint8Array(r.signature) };
  });

/** Saved so a reload does not lose the account. Testnet keys only. */
interface Saved {
  account: string;
  payer: string;
  bot: string;
  botRule: number;
  owner: { type: "passkey"; credentialId: string; publicKey: string } | { type: "local"; secret: string };
}

function open(s: Saved): Session {
  const payer = Keypair.fromSecret(s.payer);
  const key = s.owner.type === "local"
    ? localKey(Keypair.fromSecret(s.owner.secret))
    : devicePasskey({ credentialId: unhex(s.owner.credentialId), publicKey: unhex(s.owner.publicKey) });
  return {
    type: "practice", address: s.account, payer: localPayer(payer), key, usesPasskey: s.owner.type === "passkey",
    practice: { account: s.account, payer, bot: Keypair.fromSecret(s.bot), botRule: s.botRule },
  };
}

export async function createPractice(usePasskey: boolean, onStep: (s: string) => void): Promise<Session> {
  let owner: Saved["owner"], key: AccountKey;
  if (usePasskey) {
    onStep("Waiting for your passkey");
    const info = await createPasskey();
    owner = { type: "passkey", credentialId: hex(info.credentialId), publicKey: hex(info.publicKey) };
    key = devicePasskey(info);
  } else {
    const kp = Keypair.random();
    owner = { type: "local", secret: kp.secret() };
    key = localKey(kp);
  }
  const p = await createPracticeAccount(key, onStep);
  const saved: Saved = { account: p.account, payer: p.payer.secret(), bot: p.bot.secret(), botRule: p.botRule, owner };
  try {
    localStorage.setItem(STORE, JSON.stringify(saved));
  } catch { /* Private browsing: the account lasts until the page closes. */ }
  return open(saved);
}

export function restorePractice(): Session | null {
  try {
    const raw = localStorage.getItem(STORE);
    return raw ? open(JSON.parse(raw) as Saved) : null;
  } catch {
    return null;
  }
}

export const forgetPractice = () => localStorage.removeItem(STORE);
