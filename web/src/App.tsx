import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Connection, PublicKey } from "@solana/web3.js";
import { PmAmmClient, type SwapDirection } from "@pm-amm/sdk";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { useBurnerWallet } from "./useBurnerWallet";
import { DEVNET_RPC, PROGRAM_ID, type Asset } from "../../shared/config";
import type { PythPrice } from "../../shared/pyth";
import { fairYes, blendedVol } from "../../shared/model";
import { fmtStrike, fmtUtc } from "../../shared/names";
import { marketState, minOutput, quoteSwap } from "../../shared/pm-amm-helpers";
import { attachMemos, COLLATERAL, fetchBoard, fetchPyth, KEEPER, solscanAcc, solscanTx, type BoardMarket } from "./data";

const RPC = import.meta.env.VITE_RPC ?? DEVNET_RPC;
/** Collateral label: devnet mUSDC, or "tUSD" when running on a rehearsal mint. */
const UNIT = import.meta.env.VITE_COLLATERAL ? "tUSD" : "mUSDC";
const pct = (p: number) => `${(p * 100).toFixed(1)}%`;
const usd = (x: number, dp = 2) => `$${x.toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp })}`;
const DEFAULT_VOL: Record<Asset, number> = { SOL: 0.7, BTC: 0.5, ETH: 0.65 };

function useNow(ms = 1000) {
  const [t, setT] = useState(() => Date.now() / 1000);
  useEffect(() => {
    const i = setInterval(() => setT(Date.now() / 1000), ms);
    return () => clearInterval(i);
  }, [ms]);
  return t;
}

const gap = (s: number) => (s < 120 ? `${s}s` : s < 7200 ? `${Math.round(s / 60)}m` : `${(s / 3600).toFixed(1)}h`);

function left(secs: number) {
  if (secs <= 0) return "expired";
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  return m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m` : `${m}m ${String(s).padStart(2, "0")}s`;
}

export function App() {
  const wallet = useBurnerWallet({ rpc: RPC });
  const connection = useMemo(() => new Connection(RPC, "confirmed"), []);
  const reader = useMemo(() => PmAmmClient.readOnly(connection, PROGRAM_ID, COLLATERAL), [connection]);
  const [board, setBoard] = useState<BoardMarket[]>([]);
  const [pyth, setPyth] = useState<Partial<Record<Asset, PythPrice>>>({});
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<{ text: string; sig?: string; bad?: boolean } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [size, setSize] = useState(10);
  const [positions, setPositions] = useState<Record<string, { yes: number; no: number }>>({});
  const [loaded, setLoaded] = useState(false);
  const now = useNow();
  const hidden = useRef(false);

  useEffect(() => {
    const f = () => (hidden.current = document.hidden);
    document.addEventListener("visibilitychange", f);
    return () => document.removeEventListener("visibilitychange", f);
  }, []);

  const loadBoard = useCallback(async () => {
    try {
      const b = await fetchBoard(reader);
      await attachMemos(connection, b, 0); // cached memos only: render the board at once
      setBoard(b);
      setErr(null);
      setLoaded(true);
      await attachMemos(connection, b); // then scan a few new markets for listing/receipt memos
      setBoard([...b]);
    } catch (e) {
      setErr(`devnet RPC: ${(e as Error).message.slice(0, 120)}`);
    } finally {
      setLoaded(true);
    }
  }, [reader, connection]);

  const loadPyth = useCallback(async () => {
    try {
      setPyth(await fetchPyth(connection));
    } catch {
      /* next tick */
    }
  }, [connection]);

  useEffect(() => {
    loadBoard();
    loadPyth();
    const a = setInterval(() => !hidden.current && loadBoard(), 20_000);
    const b = setInterval(() => !hidden.current && loadPyth(), 6_000);
    return () => {
      clearInterval(a);
      clearInterval(b);
    };
  }, [loadBoard, loadPyth]);

  // positions of the burner in every tradable market, in one RPC call
  const loadPositions = useCallback(async () => {
    if (!wallet.publicKey) return;
    const tradables = board.filter((m) => m.tradable);
    if (!tradables.length) return;
    const keys: PublicKey[] = [];
    tradables.forEach((m) => {
      keys.push(getAssociatedTokenAddressSync(m.account.yesMint, wallet.publicKey!));
      keys.push(getAssociatedTokenAddressSync(m.account.noMint, wallet.publicKey!));
    });
    try {
      const infos = await connection.getMultipleParsedAccounts(keys);
      const out: Record<string, { yes: number; no: number }> = {};
      tradables.forEach((m, i) => {
        const amt = (j: number) => {
          const d = infos.value[j]?.data as { parsed?: { info?: { tokenAmount?: { uiAmount?: number } } } } | undefined;
          return d?.parsed?.info?.tokenAmount?.uiAmount ?? 0;
        };
        out[m.key] = { yes: amt(2 * i), no: amt(2 * i + 1) };
      });
      setPositions(out);
    } catch {
      /* rate limit */
    }
  }, [board, connection, wallet.publicKey]);
  useEffect(() => {
    loadPositions();
  }, [loadPositions]);

  const vol = (a: Asset) => blendedVol(null, DEFAULT_VOL[a], 0);

  const trade = async (m: BoardMarket, dir: SwapDirection) => {
    if (!wallet.client) return;
    setBusy(m.key + dir);
    try {
      const fresh = await reader.fetchMarket(m.pda);
      if (!fresh) throw new Error("market not found");
      const amount = Math.round(size * 1e6);
      const q = quoteSwap(fresh, dir, amount);
      const sig = await wallet.client.send.swap(m.pda, dir, amount, minOutput(q));
      setToast({ text: `Bought ${(q.out / 1e6).toFixed(2)} ${dir === "usdcToYes" ? "YES" : "NO"} for ${size} ${UNIT}`, sig });
      await Promise.all([wallet.refresh(), loadBoard()]);
      loadPositions();
    } catch (e) {
      setToast({ text: (e as Error).message.split("\n")[0].slice(0, 160), bad: true });
    } finally {
      setBusy(null);
    }
  };

  const claim = async (m: BoardMarket) => {
    if (!wallet.client) return;
    setBusy(m.key + "claim");
    try {
      const sig = await wallet.client.send.claimWinnings(m.pda);
      setToast({ text: "Winnings claimed", sig });
      await wallet.refresh();
      loadPositions();
    } catch (e) {
      setToast({ text: (e as Error).message.split("\n")[0].slice(0, 160), bad: true });
    } finally {
      setBusy(null);
    }
  };

  const open = board.filter((m) => !m.account.resolved && m.endTs > now && m.tradable);
  const settling = board.filter((m) => !m.account.resolved && m.endTs <= now);
  const settled = board.filter((m) => m.account.resolved).sort((a, b) => b.endTs - a.endTs);
  const expiries = [...new Set(open.map((m) => m.endTs))];

  return (
    <div className="page">
      <header className="top">
        <div className="brand">
          <svg viewBox="0 0 32 32" width="28" height="28" aria-hidden>
            <rect width="32" height="32" rx="6" fill="#121821" />
            <path d="M5 22 L13 14 L18 18 L27 8" stroke="#28e0a5" strokeWidth="3" fill="none" />
            <line x1="4" y1="12" x2="28" y2="12" stroke="#f5b942" strokeWidth="2" strokeDasharray="3 2" />
          </svg>
          <div>
            <h1>Strikeline</h1>
            <p>Hourly crypto strike markets · priced and settled by Pyth · traded on the pm-AMM</p>
          </div>
        </div>
        <WalletBar wallet={wallet} />
      </header>

      <section className="tickers">
        {(["SOL", "BTC", "ETH"] as Asset[]).map((a) => {
          const p = pyth[a];
          return (
            <a className="ticker" key={a} href={p ? solscanAcc(p.account) : undefined} target="_blank" rel="noreferrer">
              <span className="sym">{a}/USD</span>
              <span className="px">{p ? usd(p.price, a === "SOL" ? 3 : 2) : "…"}</span>
              <span className="meta">{p ? `±${p.conf.toFixed(a === "SOL" ? 4 : 2)} · ${Math.max(0, Math.round(now - p.publishTime))}s ago · Pyth on-chain` : "reading Pyth…"}</span>
            </a>
          );
        })}
      </section>

      {err && <div className="banner bad">{err}</div>}

      <section className="board">
        <div className="board-head">
          <h2>Open markets</h2>
          <div className="sizes">
            Ticket
            {[5, 10, 25, 50].map((s) => (
              <button key={s} className={s === size ? "on" : ""} onClick={() => setSize(s)}>
                {s} {UNIT}
              </button>
            ))}
          </div>
        </div>
        {!loaded && <div className="empty">Reading the board from Solana devnet…</div>}
        {loaded && expiries.length === 0 && (
          <div className="empty">No open markets right now. The keeper lists the next hourly ladder about 45 minutes before each expiry.</div>
        )}
        {expiries.map((e) => (
          <div className="expiry" key={e}>
            <div className="expiry-head">
              <span>Settles {fmtUtc(e)}</span>
              <span className="count">{left(e - now)}</span>
            </div>
            <table>
              <thead>
                <tr>
                  <th>Market</th>
                  <th className="r">Spot vs strike</th>
                  <th className="r" title="Phi(ln(S/K) / sigma*sqrt(t)) from the live Pyth price">Fair</th>
                  <th className="r" title="pm-AMM pool price of YES">Pool</th>
                  <th className="r">Edge</th>
                  <th className="r">You hold</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {open
                  .filter((m) => m.endTs === e)
                  .map((m) => {
                    const p = pyth[m.asset];
                    const st = marketState(m.account, Math.floor(now));
                    const fair = p ? fairYes(p.price, m.strike, m.listing?.vol ?? vol(m.asset), m.endTs - now) : null;
                    const edge = fair != null ? fair - st.price : null;
                    const pos = positions[m.key];
                    const dist = p ? (p.price / m.strike - 1) * 100 : null;
                    return (
                      <tr key={m.key}>
                        <td>
                          <div className="mk">
                            <b>{m.asset}</b> above <b>${fmtStrike(m.asset, m.strike)}</b>
                          </div>
                          <div className="sub">
                            listed at {pct(m.listing?.fair ?? m.account.initialPriceBps / 10_000)}
                            {m.listing && <> · spot {usd(m.listing.spot, m.asset === "SOL" ? 3 : 0)} · σ {(m.listing.vol * 100).toFixed(0)}%</>}
                            {" · "}
                            <a href={solscanAcc(m.key)} target="_blank" rel="noreferrer">
                              market
                            </a>
                          </div>
                        </td>
                        <td className={`r ${dist != null && dist > 0 ? "up" : "down"}`}>{dist != null ? `${dist > 0 ? "+" : ""}${dist.toFixed(2)}%` : "…"}</td>
                        <td className="r fair">{fair != null ? pct(fair) : "…"}</td>
                        <td className="r">
                          <Bar p={st.price} fair={fair} />
                          {pct(st.price)}
                        </td>
                        <td className={`r ${edge != null && Math.abs(edge) > 0.03 ? (edge > 0 ? "up" : "down") : "muted"}`}>
                          {edge != null ? `${edge > 0 ? "+" : ""}${(edge * 100).toFixed(1)}` : "…"}
                        </td>
                        <td className="r small">
                          {pos && (pos.yes > 0.001 || pos.no > 0.001) ? (
                            <>
                              {pos.yes > 0.001 && <div>{pos.yes.toFixed(2)} YES</div>}
                              {pos.no > 0.001 && <div>{pos.no.toFixed(2)} NO</div>}
                            </>
                          ) : (
                            <span className="muted">-</span>
                          )}
                        </td>
                        <td className="act">
                          <button className="yes" disabled={wallet.status !== "ready" || !!busy} onClick={() => trade(m, "usdcToYes")}>
                            {busy === m.key + "usdcToYes" ? "…" : `YES ${(st.price * 100).toFixed(0)}¢`}
                          </button>
                          <button className="no" disabled={wallet.status !== "ready" || !!busy} onClick={() => trade(m, "usdcToNo")}>
                            {busy === m.key + "usdcToNo" ? "…" : `NO ${((1 - st.price) * 100).toFixed(0)}¢`}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
        ))}
        {settling.length > 0 && (
          <div className="banner">
            {settling.length} market{settling.length > 1 ? "s" : ""} expired, waiting for the first Pyth price published at or after expiry…
          </div>
        )}
      </section>

      <section className="board">
        <div className="board-head">
          <h2>Settled by Pyth</h2>
          <span className="muted small">each row = one resolve transaction carrying its own receipt memo</span>
        </div>
        {settled.length > 0 && (() => {
          // Track record of the LISTING odds (on-chain initialPriceBps) against outcomes.
          // Brier score: mean (p - outcome)^2. A 50/50 seed always scores 0.25; lower is better.
          const brier = settled.reduce((a, m) => a + (m.account.initialPriceBps / 10_000 - (m.account.winningSide === 1 ? 1 : 0)) ** 2, 0) / settled.length;
          const yes = settled.filter((m) => m.account.winningSide === 1).length;
          return (
            <div className="record">
              <span><b>{settled.length}</b> settled</span>
              <span><b>{yes}</b> YES · <b>{settled.length - yes}</b> NO</span>
              <span>listing-odds Brier <b className="fairc">{brier.toFixed(3)}</b> <span className="muted">vs 0.250 for a 50/50 seed</span></span>
            </div>
          );
        })()}
        {settled.length === 0 && <div className="empty">Nothing settled yet.</div>}
        {settled.length > 0 && (
          <table>
            <thead>
              <tr>
                <th>Market</th>
                <th className="r">Pyth at expiry</th>
                <th className="r">Published</th>
                <th className="r">Result</th>
                <th className="r">Receipt</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {settled.slice(0, 12).map((m) => {
                const r = m.receipt;
                const won = m.account.winningSide === 1 ? "YES" : "NO";
                const pos = positions[m.key];
                const canClaim = pos && ((won === "YES" && pos.yes > 0) || (won === "NO" && pos.no > 0));
                return (
                  <tr key={m.key}>
                    <td>
                      <div className="mk">
                        <b>{m.asset}</b> above <b>${fmtStrike(m.asset, m.strike)}</b>
                      </div>
                      <div className="sub">
                        {fmtUtc(m.endTs)}
                        {!m.tradable && " · rehearsal collateral"}
                      </div>
                    </td>
                    <td className="r">{r ? usd(r.px, m.asset === "SOL" ? 4 : 2) : "…"}</td>
                    <td className="r small">
                      {r ? (
                        <>
                          +{gap(r.pt - r.end)} after expiry{r.late && <span className="bad"> · late</span>}
                          <div className="muted">slot {r.slot.toLocaleString("en-US")}</div>
                        </>
                      ) : (
                        "…"
                      )}
                    </td>
                    <td className="r">
                      <span className={`pill ${won === "YES" ? "up" : "down"}`}>{won}</span>
                    </td>
                    <td className="r">
                      {r ? (
                        <a href={solscanTx(r.sig)} target="_blank" rel="noreferrer" title={JSON.stringify(r, null, 1)}>
                          {r.sig.slice(0, 6)}…{r.sig.slice(-4)} ↗
                        </a>
                      ) : (
                        <span className="muted">scanning…</span>
                      )}
                      {r && (r.side.toUpperCase() !== won ? <div className="bad small">mismatch</div> : <div className="ok small">✓ matches chain</div>)}
                    </td>
                    <td className="act">
                      {canClaim && (
                        <button className="yes" disabled={!!busy} onClick={() => claim(m)}>
                          {busy === m.key + "claim" ? "…" : "Claim"}
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      <section className="how">
        <div>
          <h3>1 · Priced, not guessed</h3>
          <p>
            Every market opens at <code>Φ(ln(S/K) / σ√t)</code>: the live Pyth price, the strike, realised volatility and time to expiry. That is the
            pm-AMM's own model (a Gaussian score ending above zero), so a strike market is the case the curve was built for. No more 50/50 seeds that
            the first trader picks off.
          </p>
        </div>
        <div>
          <h3>2 · Kept honest</h3>
          <p>
            The keeper recomputes fair odds every 15 s. When a pool drifts more than 4 points from fair (more than the 2% fee), it trades half the gap
            back. Spot moves; the ladder moves with it.
          </p>
        </div>
        <div>
          <h3>3 · Settled with a receipt</h3>
          <p>
            After expiry the keeper waits for the first Pyth price published at or after the deadline, then resolves the market and writes the price,
            confidence, publish time and slot as a memo in the same transaction. Anyone can check it against the Pyth account history.
          </p>
        </div>
      </section>

      <footer>
        <span>
          Solana <b>devnet</b> only · play money ({UNIT}) · keeper{" "}
          <a href={solscanAcc(KEEPER.toBase58())} target="_blank" rel="noreferrer">
            {KEEPER.toBase58().slice(0, 4)}…{KEEPER.toBase58().slice(-4)}
          </a>{" "}
          · pm-AMM program{" "}
          <a href={solscanAcc(PROGRAM_ID.toBase58())} target="_blank" rel="noreferrer">
            GV1F…N16y
          </a>
        </span>
        <a href="https://github.com/rimurut12x-droid/strikeline" target="_blank" rel="noreferrer">
          source ↗
        </a>
      </footer>

      {toast && (
        <div
          role="button"
          tabIndex={0}
          className={`toast ${toast.bad ? "bad" : ""}`}
          onClick={() => setToast(null)}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { setToast(null); } }}
        >
          {toast.text}
          {toast.sig && (
            <a href={solscanTx(toast.sig)} target="_blank" rel="noreferrer">
              {" "}
              view tx ↗
            </a>
          )}
        </div>
      )}
    </div>
  );
}

function Bar({ p, fair }: { p: number; fair: number | null }) {
  return (
    <span className="bar" aria-hidden>
      <span className="fill" style={{ width: `${p * 100}%` }} />
      {fair != null && <span className="tick" style={{ left: `${fair * 100}%` }} />}
    </span>
  );
}

function WalletBar({ wallet }: { wallet: ReturnType<typeof useBurnerWallet> }) {
  const pk = wallet.publicKey?.toBase58();
  return (
    <div className="wallet">
      <span className={`dot ${wallet.status}`} />
      <div>
        <div className="small muted">
          burner wallet ·{" "}
          {pk ? (
            <a href={solscanAcc(pk)} target="_blank" rel="noreferrer">
              {pk.slice(0, 4)}…{pk.slice(-4)}
            </a>
          ) : (
            "…"
          )}
        </div>
        <div>
          {wallet.status === "ready" && wallet.balances && (
            <>
              <b>{wallet.balances.usdc.toLocaleString("en-US", { maximumFractionDigits: 2 })}</b> {UNIT} · {wallet.balances.sol.toFixed(3)} SOL
            </>
          )}
          {wallet.status === "funding" && "funding from the pm-AMM faucet…"}
          {wallet.status === "loading" && "creating…"}
          {wallet.status === "error" && <span className="bad">{wallet.error}</span>}
        </div>
      </div>
    </div>
  );
}
