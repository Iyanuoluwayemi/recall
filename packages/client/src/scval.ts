import { Address, nativeToScVal, xdr } from "@stellar/stellar-sdk";

const { ScVal } = xdr;
export const addr = (a: string) => Address.fromString(a).toScVal();
export const u32 = (n: number) => nativeToScVal(n, { type: "u32" });
export const i128 = (n: bigint) => nativeToScVal(n, { type: "i128" });
export const bytes = (b: Uint8Array) => ScVal.scvBytes(b);
export const sym = (s: string) => ScVal.scvSymbol(s);
export const vec = (...v: xdr.ScVal[]) => ScVal.scvVec(v);
export const map = (...entries: [xdr.ScVal, xdr.ScVal][]) => ScVal.scvMap(entries.map(([key, val]) => new xdr.ScMapEntry({ key, val })));
export const struct = (o: Record<string, xdr.ScVal>) => map(...Object.keys(o).sort().map((k): [xdr.ScVal, xdr.ScVal] => [sym(k), o[k]!]));
