import { ArrowRight, ArrowUpRight, Bot, Check, CircleAlert, Copy, Fingerprint, KeyRound, LoaderCircle, LockKeyhole, RotateCw, Scissors, TriangleAlert, Undo2, Wallet } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { botPayment, isRefusal, revoke, type Stage } from "@recall/client";
import { RpcReader, scan, shorten, toRevokeItem, type Finding, type Permission, type Risk, type ScanReport } from "@recall/scanner";
import { Cords, type Cord } from "./Cords.tsx";
import { RECALL_CONTRACT, connectWallet, createPractice, forgetPractice, passkeysAvailable, restorePractice, type Session } from "./session.ts";

const MAX_BATCH = 20;
const reader = new RpcReader();
const txUrl = (hash: string) => `https://stellar.expert/explorer/testnet/tx/${hash}`;
const isAddress = (s: string) => /^[GC][A-Z2-7]{55}$/.test(s);

const idOf = (p: Permission) =>
  p.kind === "allowance" ? `a:${p.token.address}:${p.spender}` : p.kind === "rule" ? `r:${p.id}` : `s:${p.key}`;

/** Turns any failure into what happened and what to do next. */
function explainError(e: unknown): string {
  const err = e instanceof Error ? e : new Error(String(e));
  if (err.name === "NotAllowedError") return "The passkey prompt was closed or timed out. Nothing was changed.";
  if (/fetch|network ?error|timeout/i.test(err.message)) return "The Stellar network could not be reached. Check your connection and try again.";
  if (/^HostError|Error\(/.test(err.message)) return "The network rejected this request, so nothing was changed. Check the account again and retry.";
  return err.message;
}

const RISK: Record<Risk, string> = { high: "High risk", medium: "Medium risk", low: "Low risk", inactive: "Expired", owner: "Yours" };

/** The page's colour follows the worst access that is still active. */
type Tone = "high" | "medium" | "low" | "clear" | "idle";
const toneOf = (risks: Risk[]): Tone => (["high", "medium", "low"] as const).find((r) => risks.includes(r)) ?? "clear";

/** The latest removal, plus every row removed since the page opened. */
interface Receipt { hash: string; removed: number; failed: number; before: Finding[]; done: ReadonlySet<string> }

const Spinner = () => <LoaderCircle className="spin" aria-hidden="true" />;
const Problem = ({ children }: { children: string }) => <p className="problem" role="alert"><CircleAlert aria-hidden="true" />{children}</p>;
const TxLink = ({ hash }: { hash: string }) => <a href={txUrl(hash)} target="_blank" rel="noreferrer">View transaction<ArrowUpRight aria-hidden="true" /></a>;

export function App() {
  const [session, setSession] = useState<Session | null>(restorePractice);
  const [address, setAddress] = useState<string | null>(null);
  const show = (a: string | null) => { setAddress(a); scrollTo(0, 0); };
  const home = () => show(null);

  return address
    ? <Account key={address} address={address} session={session?.address === address ? session : null} onHome={home}
        onForget={() => { forgetPractice(); setSession(null); home(); }} />
    : <Start session={session} onView={show} onSession={(s) => { setSession(s); show(s.address); }} />;
}

const Header = ({ onHome, children }: { onHome: () => void; children?: React.ReactNode }) => (
  <header className="top">
    <button className="brand" onClick={onHome} aria-label="Recall, start page">
      <svg viewBox="0 0 30 16" aria-hidden="true"><path d="M2 13c6 0 5-10 10-10M17 13c5 0 4-10 11-10" /></svg>
      Recall
    </button>
    <div className="topright">{children}<span className="network">Testnet</span></div>
  </header>
);

// ---- Start page ----

const EXAMPLE: { id: string; risk: Risk; who: string; extent: string; terms: string }[] = [
  { id: "bot", risk: "high", who: "Old trading bot", extent: "Any amount of XLM", terms: "no end date" },
  { id: "swap", risk: "high", who: "Swap app", extent: "500 XLM", terms: "for two months" },
  { id: "agent", risk: "medium", who: "Shopping agent", extent: "10 XLM per day", terms: "no end date" },
];

const SETUP = ["Getting test funds", "Creating the account", "Giving two agents and two apps access", "Handing control to you"];

function Start({ session, onView, onSession }: { session: Session | null; onView: (a: string) => void; onSession: (s: Session) => void }) {
  const [text, setText] = useState("");
  const [error, setError] = useState<{ at: "address" | "wallet" | "practice"; message: string } | null>(null);
  const [busy, setBusy] = useState<{ at: "wallet" | "practice"; step: string } | null>(null);
  const [cut, setCut] = useState<ReadonlySet<string>>(new Set());

  const check = (e: FormEvent) => {
    e.preventDefault();
    const value = text.trim().toUpperCase();
    if (isAddress(value)) onView(value);
    else setError({ at: "address", message: "That is not a Stellar address. It should start with G or C and have 56 characters." });
  };
  const run = async (at: "wallet" | "practice", step: string, job: () => Promise<Session>) => {
    setError(null);
    setBusy({ at, step });
    try { onSession(await job()); } catch (e) { setError({ at, message: explainError(e) }); } finally { setBusy(null); }
  };
  const practise = (withPasskey: boolean) =>
    run("practice", withPasskey ? "Waiting for your passkey" : SETUP[0]!, () => createPractice(withPasskey, (step) => setBusy({ at: "practice", step })));
  const problem = (at: string) => error?.at === at && <Problem>{error.message}</Problem>;
  const flip = (id: string) => setCut((old) => {
    const next = new Set(old);
    if (!next.delete(id)) next.add(id);
    return next;
  });

  const cords: Cord[] = [
    ...EXAMPLE.map((r): Cord => ({ id: r.id, weight: r.risk as "high" | "medium", state: cut.has(r.id) ? "cut" : "live" })),
    { id: "you", weight: "own", state: "own" },
  ];
  const now = busy ? SETUP.indexOf(busy.step) : -1;

  return (
    <main>
      <section className="stage" data-tone={toneOf(EXAMPLE.filter((r) => !cut.has(r.id)).map((r) => r.risk))}>
        <Header onHome={() => scrollTo(0, 0)} />
        <Cords cords={cords} className="hero">
          <div className="pitch">
            <h1><span>See who can spend your money. </span><span>Cut them off.</span></h1>
            <p>Apps, AI agents and co-signers keep the access you gave them. Recall finds it on your Stellar account and removes it with one signature.</p>
            <form onSubmit={check} noValidate>
              <label htmlFor="address">Stellar account address</label>
              <div className="field" data-hub>
                <input id="address" value={text} onChange={(e) => { setText(e.target.value); setError(null); }} placeholder="G… or C…" autoComplete="off" spellCheck={false}
                  aria-invalid={error?.at === "address"} aria-describedby="address-help" />
                <button className="button" disabled={!!busy}>Check account<ArrowRight aria-hidden="true" /></button>
              </div>
              <p id="address-help" className="help">Checking only reads public data. You sign nothing.</p>
              {problem("address")}
            </form>
          </div>
          <div className="panel" data-panel>
            <h2 className="panelhead">An example account. Try cutting a cord.</h2>
            <ul>
              {EXAMPLE.map((r) => {
                const gone = cut.has(r.id);
                return <li key={r.id} data-cord={r.id} className={`row${gone ? " cut" : ""}`}>
                  <div className="who"><p className="name">{r.who}</p><RiskTag risk={r.risk} gone={gone} /></div>
                  <p className="extent"><strong>{r.extent}</strong><span>{r.terms}</span></p>
                  <button className="button small" onClick={() => flip(r.id)} aria-label={`${gone ? "Restore" : "Cut"} ${r.who}`}>{gone ? <Undo2 aria-hidden="true" /> : <Scissors aria-hidden="true" />}{gone ? "Restore" : "Cut"}</button>
                </li>;
              })}
              <li data-cord="you" className="row own"><div className="who"><p className="name">You</p><RiskTag risk="owner" /></div><p className="extent"><strong>Full control</strong><span>always kept</span></p></li>
            </ul>
          </div>
        </Cords>
      </section>

      <section className="ways">
        <div className="practice">
          <h2>Try it for real on a practice account</h2>
          <p>We create a testnet account that two agents and two apps can already spend from. You let the bot take money, cut it off, then watch it fail. It uses no real money.</p>
          {busy?.at === "practice"
            ? <ol className="setup" role="status">
                {now < 0 && <li className="now"><Spinner />{busy.step}</li>}
                {SETUP.map((s, i) => <li key={s} className={i < now ? "done" : i === now ? "now" : ""}>{i < now ? <Check aria-hidden="true" /> : i === now ? <Spinner /> : <i />}{s}</li>)}
              </ol>
            : <div className="actions">
                {session?.type === "practice" && <button className="button" disabled={!!busy} onClick={() => onView(session.address)}>Open {shorten(session.address)}<ArrowRight aria-hidden="true" /></button>}
                {passkeysAvailable() && <button className={session?.type === "practice" ? "button quiet" : "button"} disabled={!!busy} onClick={() => practise(true)}><Fingerprint aria-hidden="true" />Create with a passkey</button>}
                <button className="button quiet" disabled={!!busy} onClick={() => practise(false)}><KeyRound aria-hidden="true" />Create with a temporary key</button>
              </div>}
          {problem("practice")}
        </div>
        <div>
          <h2>Use your own account</h2>
          <p>Connect the browser wallet that holds it. Recall works on testnet only for now.</p>
          <button className="button quiet" disabled={!!busy} onClick={() => run("wallet", "Waiting for your wallet", connectWallet)}>{busy?.at === "wallet" ? <Spinner /> : <Wallet aria-hidden="true" />}{busy?.at === "wallet" ? "Waiting for your wallet" : "Connect wallet"}</button>
          {problem("wallet")}
        </div>
      </section>
    </main>
  );
}

const RiskTag = ({ risk, gone = false }: { risk: Risk; gone?: boolean }) => gone
  ? <span className="tag removed"><Check aria-hidden="true" />Removed</span>
  : <span className={`tag ${risk}`}>{risk === "high" ? <TriangleAlert aria-hidden="true" /> : risk === "owner" ? <LockKeyhole aria-hidden="true" /> : null}{RISK[risk]}</span>;

// ---- Account page ----

function Account({ address, session, onHome, onForget }: { address: string; session: Session | null; onHome: () => void; onForget: () => void }) {
  const [report, setReport] = useState<ScanReport | null>(null);
  const [checking, setChecking] = useState(true);
  const [failure, setFailure] = useState<string | null>(null);
  const [known, setKnown] = useState<{ token: string; spender: string }[]>([]);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [stage, setStage] = useState<Stage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  /** True from the moment access is removed until the next check confirms it. */
  const [unconfirmed, setUnconfirmed] = useState(false);
  const latest = useRef(0);

  const check = useCallback(async (): Promise<boolean> => {
    const run = ++latest.current; // Ignore answers from an older check.
    setChecking(true);
    setFailure(null);
    try {
      const next = await scan(reader, address, { ownerKeys: session?.type === "practice" ? [session.key.id] : [], knownApprovals: known });
      if (run === latest.current) { setReport(next); setUnconfirmed(false); setChecking(false); }
      return true;
    } catch (e) {
      if (run === latest.current) { setFailure(explainError(e)); setChecking(false); }
      return false;
    }
  }, [address, session, known]);
  useEffect(() => { void check(); }, [check]);

  const found = report?.findings ?? [];
  const mine = found.filter((f) => f.risk === "owner");
  const foundIds = new Set(found.map((f) => idOf(f.permission)));
  const isGone = (id: string) => !!receipt?.done.has(id) && (unconfirmed || !foundIds.has(id));
  // Removed rows stay where they were, so the cut is visible.
  const shown = [
    ...(receipt?.before ?? []).filter((f) => isGone(idOf(f.permission)) || foundIds.has(idOf(f.permission))),
    ...found.filter((f) => f.risk !== "owner" && !receipt?.before.some((b) => idOf(b.permission) === idOf(f.permission))),
  ];
  const others = shown.filter((f) => !isGone(idOf(f.permission)));
  const active = others.filter((f) => f.risk !== "inactive");
  const canRemove = (f: Finding) => !!session && toRevokeItem(f.permission) !== null && (f.permission.kind !== "rule" || report?.keepRule !== null);
  const removable = others.filter(canRemove).slice(0, MAX_BATCH);
  const chosen = removable.filter((f) => picked.has(idOf(f.permission)));
  const locked = !!stage || checking;

  const toggle = (id: string) => setPicked((old) => {
    const next = new Set(old);
    if (!next.delete(id)) next.add(id);
    return next;
  });

  const remove = async () => {
    if (!session || !report || !chosen.length || locked) return;
    setError(null);
    const reached = { stage: "preparing" as Stage };
    try {
      const r = await revoke(session.payer, {
        recall: RECALL_CONTRACT, owner: address, keepRule: report.keepRule,
        items: chosen.map((f) => toRevokeItem(f.permission)!),
      }, {
        ...(session.type === "practice" && report.keepRule !== null ? { signer: { account: address, key: session.key, ruleId: report.keepRule } } : {}),
        onStage: (s) => { reached.stage = s; setStage(s); },
      });
      const done = new Set(chosen.filter((_, i) => r.revoked[i]).map((f) => idOf(f.permission)));
      setReceipt({ hash: r.hash, removed: done.size, failed: chosen.length - done.size, before: shown, done: new Set([...(receipt?.done ?? []), ...done]) });
      setUnconfirmed(true);
      setPicked(new Set());
      setStage(null);
      if (!(await check())) setError("The transaction succeeded, but the account could not be checked again. Use “Check again” to confirm.");
    } catch (e) {
      setStage(null);
      // Once sent, a failure here does not prove the network rejected it.
      if (reached.stage !== "sending") setError(explainError(e));
      else if (await check()) setError("Recall could not confirm the result, so it checked the account again. This list shows what is still active.");
      else setError("Recall could not confirm the result or check the account again. The access may or may not be removed. Use “Check again”.");
    }
  };

  const confirmWith = session?.type === "wallet" ? "your wallet" : session?.usesPasskey ? "your passkey" : "your temporary key";
  const cords: Cord[] = report ? [
    ...shown.map((f): Cord => {
      const id = idOf(f.permission);
      return { id, weight: f.risk as "high" | "medium" | "low", state: isGone(id) || f.risk === "inactive" ? "cut" : picked.has(id) ? "picked" : "live" };
    }),
    ...mine.map((f): Cord => ({ id: idOf(f.permission), weight: "own", state: "own" })),
  ] : [];
  const title = !report ? (failure ? "This account could not be checked" : "Checking who has access")
    : active.length === 0 ? "No one else’s access was found"
    : `${active.length} ${active.length === 1 ? "thing" : "things"} can move money from ${session ? "your" : "this"} account`;

  return (
    <main className="account">
      <section className="stage" data-tone={report ? toneOf(active.map((f) => f.risk)) : "idle"}>
        <Header onHome={onHome}>
          {session?.type === "practice" && <button className="plain" onClick={onForget} disabled={!!stage}>Forget practice account</button>}
          <button className="plain" onClick={onHome} disabled={!!stage}>Check another</button>
        </Header>
        <div className="title">
          <h1 aria-live="polite">{title}</h1>
          <button className="button ghost" onClick={() => { setError(null); void check(); }} disabled={locked}><RotateCw className={checking ? "spin" : ""} aria-hidden="true" />{checking ? "Checking" : "Check again"}</button>
        </div>
        <div aria-live="polite" className="notes">
          {receipt && <div className="note">
            <p>{receipt.removed ? <strong>Access removed from {receipt.removed} {receipt.removed === 1 ? "place" : "places"} with one signature.</strong> : <strong>No access was removed.</strong>}
              {receipt.failed > 0 && ` ${receipt.failed} could not be removed and may still be active.`}</p>
            <TxLink hash={receipt.hash} />
          </div>}
          {(error ?? failure) && <Problem>{(error ?? failure)!}</Problem>}
        </div>

        {(report || checking) && <Cords cords={cords} className="map">
          <div className="hubcol"><Hub address={address} session={session} /></div>
          <div className="panel" data-panel>
            {report && <div className="panelhead">
              <h2>{shown.length ? "Who has access" : "Your access"}</h2>
              {removable.length > 1 && <label className="all">Select all<input type="checkbox" checked={chosen.length === removable.length} disabled={locked}
                ref={(el) => { if (el) el.indeterminate = chosen.length > 0 && chosen.length < removable.length; }}
                onChange={(e) => setPicked(e.target.checked ? new Set(removable.map((f) => idOf(f.permission))) : new Set())} /></label>}
            </div>}
            {report && !session && shown.some((f) => f.permission.kind === "rule") && <p className="hint">You are only viewing this account, so Recall cannot tell which access is the owner’s. Their own may be listed here.</p>}
            <ul>
              {!report && [0, 1, 2, 3].map((i) => <li key={i} className="row ghost" aria-hidden="true"><i /><i /></li>)}
              {shown.map((f) => {
                const id = idOf(f.permission);
                return <Row key={id} finding={f} gone={isGone(id)} removable={removable.includes(f)} picked={picked.has(id)} locked={locked} connected={!!session} onToggle={() => toggle(id)} />;
              })}
              {mine.map((f) => <li key={idOf(f.permission)} data-cord={idOf(f.permission)} className="row own">
                <div className="who"><p className="name">You</p><RiskTag risk="owner" /></div>
                <p className="extent"><strong>{f.extent}</strong><span>always kept</span></p>
              </li>)}
              {report && !shown.length && !mine.length && <li className="row empty">Nothing was found that can spend from this account, within the limits below.</li>}
            </ul>
          </div>
        </Cords>}
      </section>

      {report && <section className="below">
        {session?.type === "practice" && <TryBot session={session} />}
        <Limits report={report} onAdd={(k) => setKnown((old) => [...old, k])} />
      </section>}

      {session && (chosen.length > 0 || stage) && <div className="bar">
        <p role="status">{stage === "preparing" ? "Preparing the request…" : stage === "signing" ? `Confirm with ${confirmWith}…` : stage === "sending" ? "Removing access…" : <><strong>{chosen.length} selected</strong><span>Confirm once with {confirmWith}</span></>}</p>
        <button className="button light" onClick={remove} disabled={locked}>{stage ? <Spinner /> : <Scissors aria-hidden="true" />}{stage ? "Working" : `Remove ${chosen.length === 1 ? "access" : `all ${chosen.length}`}`}</button>
      </div>}
    </main>
  );
}

function Hub({ address, session }: { address: string; session: Session | null }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* The full address is still in the tooltip. */ }
  };
  return (
    <div className="hub" data-hub>
      <p>{!session ? "Viewing only" : session.type === "wallet" ? "Your wallet" : "Practice account"}</p>
      <button onClick={copy} title={address} aria-label={`Copy address ${address}`}>{shorten(address)}{copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}</button>
    </div>
  );
}

function Row({ finding, gone, removable, picked, locked, connected, onToggle }: { finding: Finding; gone: boolean; removable: boolean; picked: boolean; locked: boolean; connected: boolean; onToggle: () => void }) {
  const { permission: p, risk, summary, reasons, who, extent, terms } = finding;
  const facts: [string, string][] =
    p.kind === "allowance" ? [["Spender", p.spender], ["Token contract", p.token.address]]
    : p.kind === "rule" ? [["Rule number", String(p.id)], ...p.signers.map((s): [string, string] => ["Signer", s.type === "external" ? s.key : s.address]), ...p.policies.map((x): [string, string] => [x.type === "spending-limit" ? "Spending limit policy" : x.type === "threshold" ? "Threshold policy" : "Unrecognised policy", x.address])]
    : [["Signer", p.key], ["Weight", String(p.weight)]];
  return (
    <li data-cord={idOf(p)} className={`row${picked ? " picked" : ""}${gone ? " cut" : ""}`}>
      <div className="who"><p className="name">{who}</p><RiskTag risk={risk} gone={gone} /></div>
      <p className="extent"><strong>{extent}</strong><span>{terms}</span></p>
      {removable && !gone && <label className="pick"><input type="checkbox" checked={picked} disabled={locked} onChange={onToggle} aria-label={summary} /></label>}
      {!gone && <details>
        <summary>{reasons.join(" ")}{connected && !removable && " Recall cannot remove this kind of access here."}</summary>
        <dl><div><dt>In full</dt><dd>{summary}</dd></div>{facts.map(([k, v], i) => <div key={i}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      </details>}
    </li>
  );
}

function TryBot({ session }: { session: Extract<Session, { type: "practice" }> }) {
  const [state, setState] = useState<"idle" | "busy" | { text: string; hash?: string }>("idle");
  const run = async () => {
    setState("busy");
    try {
      const r = await botPayment(session.practice);
      setState({ text: "The bot took 1 XLM from this account.", hash: r.hash });
    } catch (e) {
      setState({ text: isRefusal(e) ? "The network refused the bot’s payment." : explainError(e) });
    }
  };
  return (
    <section>
      <h2>Play the old trading bot</h2>
      <p role="status">{typeof state === "object" ? <strong>{state.text}</strong> : "Take 1 XLM now. Then cut the bot off and try again."}{typeof state === "object" && state.hash && <> <TxLink hash={state.hash} /></>}</p>
      <button className="button quiet" onClick={run} disabled={state === "busy"}>{state === "busy" ? <Spinner /> : <Bot aria-hidden="true" />}{state === "busy" ? "Trying" : "Take 1 XLM"}</button>
    </section>
  );
}

function Limits({ report, onAdd }: { report: ScanReport; onAdd: (k: { token: string; spender: string }) => void }) {
  const [token, setToken] = useState("");
  const [spender, setSpender] = useState("");
  const [error, setError] = useState(false);
  const add = (e: FormEvent) => {
    e.preventDefault();
    const [t, s] = [token.trim().toUpperCase(), spender.trim().toUpperCase()];
    if (!isAddress(t) || !t.startsWith("C") || !isAddress(s)) return setError(true);
    setError(false);
    onAdd({ token: t, spender: s });
    setSpender("");
  };
  return (
    <section className="limits">
      <h2>What this check could not see</h2>
      <ul>{report.coverage.gaps.map((g) => <li key={g}>{g}</li>)}</ul>
      <details>
        <summary>Check an older app</summary>
        <form onSubmit={add} noValidate>
          <label>Token contract<input value={token} onChange={(e) => setToken(e.target.value)} placeholder="C…" autoComplete="off" spellCheck={false} /></label>
          <label>App or spender address<input value={spender} onChange={(e) => setSpender(e.target.value)} placeholder="G… or C…" autoComplete="off" spellCheck={false} /></label>
          <button className="button quiet">Check it</button>
          {error && <Problem>Enter a token contract starting with C and a spender starting with G or C, 56 characters each.</Problem>}
        </form>
      </details>
    </section>
  );
}
