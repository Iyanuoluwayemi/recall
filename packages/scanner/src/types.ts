export type SignerRef =
  | { type: "external"; verifier: string; key: string }
  | { type: "delegated"; address: string };

export type RuleScope =
  | { type: "everything" }
  | { type: "contract"; address: string }
  | { type: "deploy" }
  | { type: "unknown"; label: string };

export type PolicyInfo =
  | { type: "spending-limit"; address: string; limit: bigint; periodLedgers: number }
  | { type: "threshold"; address: string }
  | { type: "unrecognised"; address: string };

export interface TokenInfo {
  address: string;
  symbol: string;
  decimals: number;
  balance: bigint | null;
  /** True for Stellar's built-in asset contract, whose behaviour is known. */
  builtIn: boolean;
}

export interface Allowance {
  kind: "allowance";
  token: TokenInfo;
  spender: string;
  amount: bigint;
  /** Null when the approval was found without its event. */
  expiresAtLedger: number | null;
}

export interface Rule {
  kind: "rule";
  id: number;
  name: string;
  scope: RuleScope;
  /** Set when the rule is scoped to something that behaves like a token. */
  token: TokenInfo | null;
  signers: SignerRef[];
  policies: PolicyInfo[];
  expiresAtLedger: number | null;
}

export interface ClassicSigner {
  kind: "signer";
  key: string;
  weight: number;
  /** Weight needed for payments, and for changing the account's signers. */
  mediumThreshold: number;
  highThreshold: number;
}

export type Permission = Allowance | Rule | ClassicSigner;

/** "owner" marks the scanning user's own access, which must not be revoked. */
export type Risk = "owner" | "high" | "medium" | "low" | "inactive";

export interface Finding {
  permission: Permission;
  risk: Risk;
  summary: string;
  /** The summary's parts, for layouts that show them separately. */
  who: string;
  extent: string;
  terms: string;
  reasons: string[];
}

export interface Coverage {
  fromLedger: number;
  toLedger: number;
  /** Plain-language limits of this scan. Always shown with the results. */
  gaps: string[];
}

export interface ScanReport {
  address: string;
  accountType: "classic" | "smart-account" | "other-contract";
  findings: Finding[];
  /** The owner's own permanent full-control rule, to pass as `keep_rule`. */
  keepRule: number | null;
  coverage: Coverage;
}

export interface Clock {
  ledger: number;
  secondsPerLedger: number;
  now: Date;
}
