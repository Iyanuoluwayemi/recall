import type { Allowance, ClassicSigner, Clock, Finding, Permission, Risk, Rule, SignerRef, TokenInfo } from "./types.ts";

const DAY = 86_400;
const SOON_DAYS = 7;

export const shorten = (id: string) => (id.length > 12 ? `${id.slice(0, 4)}…${id.slice(-4)}` : id);

/** On-chain text is written by strangers: strip control and direction marks. */
export const clean = (text: string, max = 40) =>
  text.replace(/[\p{Cc}\p{Cf}]/gu, "").trim().slice(0, max);

export function formatAmount(raw: bigint, decimals: number): string {
  const digits = raw.toString().padStart(decimals + 1, "0");
  const whole = digits.slice(0, digits.length - decimals).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const fraction = decimals ? digits.slice(-decimals).replace(/0+$/, "") : "";
  return fraction ? `${whole}.${fraction}` : whole;
}

const tokenName = (t: TokenInfo) => (t.builtIn ? t.symbol : `${t.symbol} (${shorten(t.address)})`);
const amountOf = (raw: bigint, t: TokenInfo) => `${formatAmount(raw, t.decimals)} ${tokenName(t)}`;
const secondsLeft = (ledger: number, c: Clock) => (ledger - c.ledger) * c.secondsPerLedger;

function until(ledger: number | null, c: Clock): string {
  if (ledger === null) return "with no end date";
  const date = new Date(c.now.getTime() + secondsLeft(ledger, c) * 1000);
  return `until about ${date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}`;
}

function period(ledgers: number, c: Clock): string {
  const hours = (ledgers * c.secondsPerLedger) / 3600;
  if (Math.abs(hours - 24) < 1.5) return "per day";
  if (hours >= 48) return `every ${Math.round(hours / 24)} days`;
  return hours >= 1.5 ? `every ${Math.round(hours)} hours` : `every ${Math.max(1, Math.round(hours * 60))} minutes`;
}

const signerId = (s: SignerRef) => (s.type === "external" ? s.key : s.address);

/** Every signer must be the user's: a shared rule also empowers someone else. */
export const isOwnersOwnRule = (r: Rule, ownerKeys: ReadonlySet<string>) =>
  r.scope.type === "everything" &&
  r.expiresAtLedger === null &&
  r.signers.length > 0 &&
  r.signers.every((s) => ownerKeys.has(signerId(s)));

function explainAllowance(a: Allowance, c: Clock): Finding {
  const reasons: string[] = [];
  const summary =
    `${shorten(a.spender)} can spend up to ${amountOf(a.amount, a.token)}` +
    (a.expiresAtLedger === null ? "; the end date is unknown." : ` ${until(a.expiresAtLedger, c)}.`);
  let risk: Risk = "medium";

  if (!a.token.builtIn) {
    reasons.push("This is a custom token contract, so its name and amounts could be false.");
  }
  if (a.token.balance === null) {
    reasons.push("Your balance could not be read, so the share at risk is unknown.");
  } else if (a.token.balance > 0n && a.amount >= a.token.balance) {
    risk = "high";
    reasons.push("It covers your whole balance of this token.");
  } else if (a.token.balance === 0n) {
    reasons.push("You hold none of this token now, but future deposits would be exposed.");
  }
  if (a.expiresAtLedger !== null && risk === "medium" && a.token.builtIn && a.token.balance !== null) {
    if (secondsLeft(a.expiresAtLedger, c) <= SOON_DAYS * DAY) {
      risk = "low";
      reasons.push(`It ends within ${SOON_DAYS} days.`);
    }
  }
  if (!reasons.length) reasons.push("It covers part of your balance.");
  return {
    permission: a, risk, summary, reasons, who: shorten(a.spender), extent: amountOf(a.amount, a.token),
    terms: a.expiresAtLedger === null ? "end date unknown" : until(a.expiresAtLedger, c),
  };
}

function explainRule(r: Rule, account: string, c: Clock, ownerKeys: ReadonlySet<string>): Finding {
  const name = clean(r.name) || `rule ${r.id}`;
  const who = `“${name}”`;
  if (r.expiresAtLedger !== null && r.expiresAtLedger < c.ledger) {
    return { permission: r, risk: "inactive", summary: `${who} has expired and can no longer act.`, reasons: ["Already expired."], who: name, extent: "Expired", terms: "can no longer act" };
  }
  if (isOwnersOwnRule(r, ownerKeys)) {
    return { permission: r, risk: "owner", summary: `${who} is your own full access.`, reasons: ["Signed only by your key. Keep this one."], who: name, extent: "Full control", terms: "no end date" };
  }

  const reasons: string[] = [];
  const end = until(r.expiresAtLedger, c);
  const limit = r.policies.find((p) => p.type === "spending-limit");
  const unknown = r.policies.filter((p) => p.type === "unrecognised");
  let risk: Risk = "high";
  let summary: string;
  let extent: string;
  const terms = end.replace("with ", "");

  if (r.scope.type === "everything" || (r.scope.type === "contract" && r.scope.address === account)) {
    summary = `${who} has full control of this account ${end}.`;
    extent = "Full control";
    reasons.push("It can move any asset and change who has access.");
  } else if (r.scope.type === "contract" && r.token && limit) {
    summary = `${who} can spend up to ${amountOf(limit.limit, r.token)} ${period(limit.periodLedgers, c)} ${end}.`;
    extent = `${amountOf(limit.limit, r.token)} ${period(limit.periodLedgers, c)}`;
    const soon = r.expiresAtLedger !== null && secondsLeft(r.expiresAtLedger, c) <= SOON_DAYS * DAY;
    risk = soon ? "low" : "medium";
    reasons.push("A known spending-limit policy enforces the cap.");
    if (r.expiresAtLedger === null) reasons.push("It never expires.");
  } else if (r.scope.type === "contract" && r.token) {
    summary = `${who} can move any amount of ${tokenName(r.token)} ${end}.`;
    extent = `Any amount of ${tokenName(r.token)}`;
    reasons.push("No recognised spending limit applies.");
  } else if (r.scope.type === "contract") {
    summary = `${who} can act for you on contract ${shorten(r.scope.address)} ${end}.`;
    extent = `Contract ${shorten(r.scope.address)}`;
    risk = "medium";
    reasons.push("What that contract can do with your assets was not checked.");
  } else if (r.scope.type === "deploy") {
    summary = `${who} can deploy contracts as this account ${end}.`;
    extent = "Deploy contracts";
    risk = "medium";
    reasons.push("It cannot move tokens directly.");
  } else {
    summary = `${who} has a type of access Recall does not recognise ${end}.`;
    extent = "Unrecognised access";
    reasons.push(`Unrecognised scope: ${clean(r.scope.label)}.`);
  }
  if (unknown.length) reasons.push("It uses a policy Recall does not recognise, so any limits are unverified.");
  if (r.signers.length > 1 && !r.policies.length) reasons.push(`All ${r.signers.length} signers must agree.`);
  return { permission: r, risk, summary, reasons, who: name, extent, terms };
}

function explainSigner(s: ClassicSigner, account: string): Finding {
  if (s.key === account) {
    return { permission: s, risk: "owner", summary: "This account's own key can sign for it.", reasons: ["Your main key."], who: "Your main key", extent: "Full control", terms: "no end date" };
  }
  const who = shorten(s.key);
  // A threshold of zero still needs one valid signature.
  if (s.weight >= Math.max(1, s.highThreshold)) {
    return { permission: s, risk: "high", summary: `${who} can control this account alone.`, reasons: ["It can make payments and change signers without you."], who, extent: "Full control", terms: "alone" };
  }
  if (s.weight >= Math.max(1, s.mediumThreshold)) {
    return { permission: s, risk: "high", summary: `${who} can make payments alone.`, reasons: ["It meets the payment threshold without you."], who, extent: "All payments", terms: "alone" };
  }
  return { permission: s, risk: "medium", summary: `${who} can co-sign for this account.`, reasons: ["It needs other signers to reach the payment threshold."], who, extent: "Co-sign", terms: "with others" };
}

export function explain(p: Permission, account: string, c: Clock, ownerKeys: ReadonlySet<string> = new Set()): Finding {
  if (p.kind === "allowance") return explainAllowance(p, c);
  return p.kind === "rule" ? explainRule(p, account, c, ownerKeys) : explainSigner(p, account);
}
