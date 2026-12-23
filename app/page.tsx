"use client";

import { useEffect, useRef, useState } from "react";
import { LogoutIcon, RefreshIcon } from "./loader";
import { DateRange } from "./daterange";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Metrics = any;

const DASH = "-";
const pct = (v: number | null | undefined) => (v === null || v === undefined ? DASH : (v * 100).toFixed(1) + "%");
const money = (v: number) => "$" + Math.round(v).toLocaleString("en-US");
const speed = (m: number | null) => (m === null ? DASH : m < 60 ? `${Math.round(m)} min` : m < 1440 ? `${(m / 60).toFixed(1)} h` : `${(m / 1440).toFixed(1)} d`);

const ago = (iso?: string | null) => {
  if (!iso) return "never";
  const m = Math.round((Date.now() - +new Date(iso)) / 60000);
  return m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};

const STALE_MS = 5 * 60 * 1000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// One refresh at a time for the whole page: clicking again while it runs (or right after) joins the same run.
type Prog = { steps: string[]; done: string[]; current?: string; ms: Record<string, number> };
const STEP_LABEL: Record<string, string> = { close: "Close", ghl_users: "GHL users", ghl_appointments: "Appointments", ghl_contacts: "Contacts", ghl_opportunities: "Opportunities" };
type RunInfo = { wallMs: number; calls: number; ms: Record<string, number>; at: string };
let notify: (p: Prog | null) => void = () => {};
let runInfo: RunInfo | null = null;
let lastErrors: Record<string, string> | null = null;

let inflight: Promise<boolean> | null = null;
function runRefresh(): Promise<boolean> {
  if (!inflight) {
    inflight = (async () => {
      const t0 = performance.now();
      let calls = 0;
      let ms: Record<string, number> = {};
      try {
        for (let i = 0; i < 40; i++) {
          calls++;
          const t = performance.now();
          const resp = await fetch("/api/refresh", { method: "POST" });
          if (resp.status === 401) {
            window.location.href = "/login";
            throw new Error("Signed out");
          }
          const r = await resp.json();
          console.log(`[refresh] call ${calls}: ${r.status} in ${Math.round(performance.now() - t)} ms`, r.progress?.ms ?? "");
          lastErrors = r.errors ?? null;
          if (r.progress) {
            ms = r.progress.ms;
            notify(r.progress);
          }
          if (r.status === "error") throw new Error(r.error);
          if (r.status === "busy") {
            await sleep(3000); // somebody else is refreshing, wait for it
            continue;
          }
          if (r.status === "done" || r.status === "fresh") return !r.errors;
        }
        return false;
      } finally {
        runInfo = { wallMs: Math.round(performance.now() - t0), calls, ms, at: new Date().toISOString() };
        console.log("[refresh] finished", runInfo);
      }
    })().finally(() => {
      inflight = null;
      notify(null);
    });
  }
  return inflight;
}

const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const shift = (days: number) => {
  const d = new Date(today() + "T12:00:00");
  d.setDate(d.getDate() + days);
  return d.toLocaleDateString("en-CA");
};
const monthStart = () => today().slice(0, 8) + "01";
const lastMonth = (): [string, string] => {
  const d = new Date(monthStart() + "T12:00:00");
  const end = new Date(d);
  end.setDate(0); // last day of previous month
  const start = new Date(end);
  start.setDate(1);
  return [start.toLocaleDateString("en-CA"), end.toLocaleDateString("en-CA")];
};
const PRESETS: { label: string; range: () => [string, string] }[] = [
  { label: "Today", range: () => [today(), today()] },
  { label: "Yesterday", range: () => [shift(-1), shift(-1)] },
  { label: "7 days", range: () => [shift(-6), today()] },
  { label: "30 days", range: () => [shift(-29), today()] },
  { label: "This month", range: () => [monthStart(), today()] },
  { label: "Last month", range: lastMonth },
  { label: "All time", range: () => ["2026-04-01", today()] },
];
const NAV: [string, string][] = [
  ["overview", "Overview"], ["funnel", "Funnel"], ["call-rates", "Call rates"], ["conversion", "Conversion"],
  ["deals-lost", "Deals lost"], ["setters", "Setters"], ["closers", "Closers"],
];
const rangeText = (a: string, b: string) => {
  const days = Math.round((+new Date(b + "T12:00:00") - +new Date(a + "T12:00:00")) / 86400000) + 1;
  return days === 1 ? "1 day" : `${days} days`;
};

export default function Page() {
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(today());
  const [data, setData] = useState<Metrics | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshMsg, setRefreshMsg] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [prog, setProg] = useState<Prog | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [perf, setPerf] = useState<{ wallMs: number; serverMs: number; dbMs: number; calcMs: number; tables: Record<string, { ms: number; rows: number }> } | null>(null);
  const [, bump] = useState(0);
  const runStart = useRef(0);
  const [section, setSection] = useState("overview");
  const [bootDone, setBootDone] = useState(false); // the first load (data, then the automatic refresh) is one continuous overlay
  const [, tick] = useState(0);
  const autoDone = useRef(false);

  const rangeError = !from || !to ? "Pick both dates." : from > to ? "The start date is after the end date." : null;
  const showOverlay = (!bootDone && !rangeError) || refreshing;

  useEffect(() => {
    if (rangeError) return; // do not query with an invalid range
    let cancelled = false;
    setLoading(true);
    const t0 = performance.now();
    fetch(`/api/metrics?from=${from}&to=${to}`)
      .then((r) => {
        if (r.status === 401) {
          window.location.href = "/login"; // the session ended
          return new Promise<never>(() => {});
        }
        return r.json();
      })
      .then((j) => {
        if (cancelled) return;
        if (j.error) setError(j.error);
        else {
          const wallMs = Math.round(performance.now() - t0);
          const tm = j.meta?.timing;
          if (tm) {
            setPerf({ wallMs, serverMs: tm.totalMs, dbMs: tm.loadMs, calcMs: tm.computeMs, tables: tm.tables });
            console.log(`[metrics] ${from}..${to}: ${wallMs} ms in the browser = ${tm.loadMs} ms database + ${tm.computeMs} ms calculation + ${Math.max(0, wallMs - tm.totalMs)} ms network and waiting`, tm.tables);
          }
          setError(null);
          setData(j);
        }
      })
      .catch((e) => !cancelled && setError(String(e)))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [from, to, rangeError, reloadKey]);

  const lastRefresh: string | undefined = data?.meta?.lastSync?.refresh ?? undefined;
  const stale = !lastRefresh || Date.now() - +new Date(lastRefresh) > STALE_MS;

  async function logout() {
    await fetch("/api/logout", { method: "POST" });
    window.location.href = "/login";
  }

  async function doRefresh(keepTimer = false) {
    if (!keepTimer) {
      runStart.current = performance.now();
      setElapsed(0);
    }
    setRefreshing(true);
    setRefreshMsg(null);
    try {
      const ok = await runRefresh();
      if (!ok) {
        const why = lastErrors ? Object.entries(lastErrors).map(([k, v]) => `${STEP_LABEL[k] ?? k}: ${v}`).slice(0, 2).join(" | ") : "";
        setRefreshMsg("Some sources could not be updated, showing the latest stored data." + (why ? " " + why : ""));
      }
    } catch (e) {
      setRefreshMsg("Refresh failed: " + (e as Error).message);
    } finally {
      setReloadKey((k) => k + 1); // reload numbers from the database
      setRefreshing(false);
    }
  }

  // Refresh once when the page opens if the data is old, and keep the "x min ago" label ticking.
  useEffect(() => {
    if (data && !autoDone.current) {
      autoDone.current = true;
      if (stale) void doRefresh(true);
      setBootDone(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);
  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === "visible" && autoDone.current && stale && !refreshing) void doRefresh();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stale, refreshing]);
  useEffect(() => {
    notify = (p) => {
      setProg(p);
      bump((n) => n + 1);
    };
    return () => {
      notify = () => {};
    };
  }, []);
  useEffect(() => {
    if (error && !data) setBootDone(true);
  }, [error, data]);
  useEffect(() => {
    runStart.current = performance.now();
  }, []);
  // Highlight the section that is currently at the top of the screen.
  useEffect(() => {
    if (!data) return;
    const els = NAV.map(([id]) => document.getElementById(id)).filter(Boolean) as HTMLElement[];
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) if (e.isIntersecting) setSection(e.target.id);
      },
      { rootMargin: "-90px 0px -65% 0px" },
    );
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [!!data]);
  useEffect(() => {
    if (!showOverlay) return;
    const t = setInterval(() => setElapsed(Math.round((performance.now() - runStart.current) / 100) / 10), 200);
    // Live step status: ask the server which steps of the running cycle are finished.
    const poll = !refreshing ? undefined : setInterval(() => {
      fetch("/api/refresh/status")
        .then((r) => r.json())
        .then((s) => {
          if (s.error || !s.active) return;
          console.log("[refresh] progress", s.done.join(", ") || "-", s.ms);
          setProg({ steps: s.steps, done: s.done, ms: s.ms });
        })
        .catch(() => {});
    }, 1500);
    return () => {
      clearInterval(t);
      if (poll) clearInterval(poll);
    };
  }, [showOverlay, refreshing]);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30000);
    return () => clearInterval(t);
  }, []);

  const preset = (a: string, b: string) => {
    setFrom(a);
    setTo(b);
  };

  const o = data?.overview;
  const d = data?.discovery;
  const c = data?.consultation;
  const k = data?.deals;
  const maxFunnel = data ? Math.max(1, ...data.funnel.map((f: any) => f.n)) : 1;

  const busy = refreshing || loading;
  const stepKeys = prog?.steps ?? Object.keys(STEP_LABEL);
  const ovSteps = [
    { key: "data", label: "Dashboard data", done: !!data, cur: !data, ms: perf ? perf.wallMs : 0 },
    ...(refreshing
      ? stepKeys.map((st) => {
          const done = !!prog?.done.includes(st);
          return { key: st, label: STEP_LABEL[st] ?? st, done, cur: !done && st === stepKeys.find((x) => !prog?.done.includes(x)), ms: prog?.ms[st] ?? 0 };
        })
      : []),
  ];
  const ovDone = ovSteps.filter((x) => x.done).length;
  const ovPct = Math.min(99, Math.round(((ovDone + 0.5) / ovSteps.length) * 100));

  return (
    <div className="wrap">
      {busy && <div className="topbar"><i /></div>}
      <div className="head">
        <div>
          <h1>Telemed Studios: Sales Dashboard</h1>
          <div className="sub">All dates in US Eastern time. Bookings, shows and calls from GHL; applications, offers and deals from Close.</div>
        </div>
        <div className={"livepill" + (refreshing ? " live" : stale ? " stale" : "")} title={lastRefresh ? new Date(lastRefresh).toLocaleString() : ""}>
          <span className="dot" />
          <span className="txt">{refreshing ? "Updating data..." : lastRefresh ? "Updated " + ago(lastRefresh) : "Not updated yet"}</span>
          <button className={"pillbtn" + (refreshing ? " spin" : "")} onClick={() => void doRefresh()} disabled={refreshing} title="Refresh data" aria-label="Refresh data">
            <RefreshIcon />
          </button>
          <button className="pillbtn out" onClick={() => void logout()} title="Log out" aria-label="Log out">
            <LogoutIcon />
          </button>
        </div>
      </div>

      {showOverlay && (
        <div className="overlay" role="status" aria-live="polite">
          <div className="ocard">
            <div className="orbmini"><span /><span /></div>
            <h3>{refreshing ? "Updating data" : "Loading dashboard"}</h3>
            <div className="osub">{refreshing ? "Pulling the latest from Close and GoHighLevel" : "Reading the stored data"}</div>
            <div className="ostat">
              <b>{ovPct}%</b>
              <span>{elapsed.toFixed(1)} s</span>
            </div>
            <div className="bigbar"><i style={{ width: `${Math.min(97, ovPct)}%` }} /></div>
            <div className="osteps">
              {ovSteps.map((st) => (
                <div key={st.key} className={"ostep" + (st.done ? " done" : st.cur ? " cur" : "")}>
                  <i>{st.done ? "✓" : ""}</i>
                  <span>{st.label}</span>
                  <em>{st.ms ? (st.ms / 1000).toFixed(1) + " s" : st.cur ? "working..." : ""}</em>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {data && (
        <nav className="secnav" aria-label="Sections">
          {NAV.map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={section === id ? "on" : ""}
              onClick={() => {
                setSection(id);
                document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
              }}
            >
              {label}
            </button>
          ))}
        </nav>
      )}

      <div className="toolbar">
        <div className="seg">
          {PRESETS.map((p) => {
            const [a, b] = p.range();
            return (
              <button key={p.label} className={a === from && b === to ? "on" : ""} onClick={() => preset(a, b)}>{p.label}</button>
            );
          })}
        </div>
        <DateRange from={from} to={to} today={today()} onChange={preset} />
        {!rangeError && <span className="rangeinfo">{rangeText(from, to)}</span>}
      </div>

      {refreshMsg && <div className="error">{refreshMsg}</div>}
      {rangeError && <div className="error">{rangeError}</div>}
      {!rangeError && error && <div className="error">Error: {error}</div>}

      {data && !rangeError && (
        <div className={"dash" + (refreshing ? " busy" : loading ? " soft" : "")}>
          <div className="main">
          <div className="hero" id="overview">
            <div className="herocard glow">
              <div className="label">Deals Won</div>
              <div className="big">{k.dealsWon}</div>
              <div className="note">{k.dealsLost} lost in this period</div>
            </div>
            <div className="herocard">
              <div className="label">Cash Collected</div>
              <div className={"big" + (k.cashCollected === 0 ? " zero" : "")}>{money(k.cashCollected)}</div>
              <div className="note">first payment on deals won</div>
            </div>
            <div className="herocard">
              <div className="label">Contract Value</div>
              <div className="big">{money(k.contractValue)}</div>
              <div className="note">full price of deals won</div>
            </div>
            <div className="herocard wide">
              <div className="ringbox">
                <Ring value={c.closeRate} size={130} color="var(--accent)" big label="close rate" />
              </div>
              <div className="ringside">
                <div className="label">Close Rate</div>
                <div className="note">deals won / consultation shows</div>
                <Meter label="Deals won" n={k.dealsWon} max={Math.max(1, k.dealsWon + k.dealsLost)} color="var(--green)" />
                <Meter label="Deals lost" n={k.dealsLost} max={Math.max(1, k.dealsWon + k.dealsLost)} color="var(--red)" />
              </div>
            </div>
          </div>

          <div className="kpis six">
            <Kpi c="var(--accent)" label="New Applications" value={o.newApplications} />
            <Kpi c="var(--teal)" label="Speed to Lead" value={speed(o.speedToLeadMinutes)} note="median to first call" />
            <Kpi c="var(--purple)" label="Discovery Booked" value={d.booked} />
            <Kpi c="var(--orange)" label="Consultations Booked" value={c.booked} />
            <Kpi c="var(--green)" label="Offers Made" value={c.offers} />
            <Kpi c="var(--amber)" label="Contracts Sent" value={k.contractsSent} />
          </div>

          <div className="row3">
            <div>
              <h2 id="funnel">Funnel</h2>
              <div className="panel funnel">
                {data.funnel.map((f: any, i: number) => (
                  <div className="frow" key={f.step}>
                    <div>{f.step}</div>
                    <div className="bar">
                      <span style={{ width: `${(f.n / maxFunnel) * 100}%` }} />
                    </div>
                    <div className="n">
                      {f.n}
                      {i > 0 && data.funnel[0].n > 0 && (
                        <div className="pctlabel">{((f.n / data.funnel[0].n) * 100).toFixed(0)}%</div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
            <div>
              <h2>Rates</h2>
              <div className="panel ratespanel">
                <div className="rings">
                  <div><Ring value={c.offerRate} size={104} color="var(--green)" /><div className="cap">Offer</div></div>
                  <div><Ring value={c.consultationToContractRate} size={104} color="var(--purple)" /><div className="cap">To contract</div></div>
                  <div><Ring value={d.showRate} size={104} color="var(--teal)" /><div className="cap">Discovery show</div></div>
                  <div><Ring value={c.showRate} size={104} color="var(--amber)" /><div className="cap">Consult show</div></div>
                </div>
              </div>
            </div>
          </div>

          <h2 id="call-rates">Call rates</h2>
          <div className="panel">
            <table>
              <thead>
                <tr>
                  <th></th><th>Booked</th><th>Due</th><th>Shows</th><th>Show</th><th>No-show</th><th>Cancel</th><th>Reschedule</th><th>Missing outcome</th>
                </tr>
              </thead>
              <tbody>
                {[["Discovery (setters)", d], ["Consultation (closers)", c]].map(([n, x]: any) => (
                  <tr key={n}>
                    <td className="strong">{n}</td>
                    <Cell v={x.booked} /><Cell v={x.due} /><Cell v={x.shows} />
                    <Cell v={pct(x.showRate)} /><Cell v={pct(x.noShowRate)} /><Cell v={pct(x.cancelRate)} /><Cell v={pct(x.rescheduleRate)} />
                    <Cell v={x.missingOutcome} />
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="grid2">
            <div>
              <h2 id="conversion">Conversion</h2>
              <div className="panel fill">
                <table>
                  <tbody>
                    <Row k="Discovery to Consultation" v={`${d.toConsultation}  (${pct(d.toConsultationRate)})`} />
                    <Row k="Offers Made" v={c.offers} />
                    <Row k="Offers Made from Consultation Calls" v={c.offersConsult} />
                    <Row k="Offers Made from Follow-Up Calls" v={c.offersFollowUp} />
                    <Row k="Offer Rate" v={pct(c.offerRate)} />
                    <Row k="Contracts Sent" v={k.contractsSent} />
                    <Row k="Consultation to Contract" v={pct(c.consultationToContractRate)} />
                    <Row k="Close Rate" v={pct(c.closeRate)} />
                    <Row k="Deals Won" v={k.dealsWon} />
                  </tbody>
                </table>
                {c.outcomeCoverage !== null && c.outcomeCoverage < 0.7 && (
                  <div className="hint">
                    Only {pct(c.outcomeCoverage)} of the consultation calls in this period have an outcome logged. Offer Rate, Consultation to Contract and Close Rate divide by shows, so they are too high until outcomes are filled in.
                  </div>
                )}
              </div>
            </div>
            <div>
              <h2>Applications and outreach</h2>
              <div className="panel">
                <table>
                  <tbody>
                    <Row k="Partial Applications" v={o.partialApplications} />
                    <Row k="Dials" v={o.dials} />
                    <Row k="Connection Rate (2 min)" v={pct(o.connectionRate2min)} />
                    <Row k="Connected (setter spoke to lead)" v={o.connected} />
                    <Row k="Not Called Yet" v={o.notCalledYet ?? DASH} />
                  </tbody>
                </table>
              </div>
                  <h2 id="deals-lost">Deals lost</h2>
                  <div className="panel lost">
                    <div className="losthead">
                      <b>{k.dealsLost}</b>
                      <span>deals lost in this period</span>
                    </div>
                    {(() => {
                      const rows = Object.entries(k.objections as Record<string, number>).sort((x, y) => y[1] - x[1]);
                      const top = Math.max(1, ...rows.map((r) => r[1]));
                      const logged = rows.reduce((sum, r) => sum + r[1], 0);
                      if (k.dealsLost === 0) return <div className="empty">No deals lost in this period.</div>;
                      if (rows.length === 0) return <div className="empty">Main objections are logged only in Close (form 12), nobody has filled it yet.</div>;
                      return (
                        <div className="objs">
                          <div className="objtitle">Main objection</div>
                          {rows.map(([name, n]) => (
                            <div className="obj" key={name}>
                              <span className="on">{name}</span>
                              <div className="ob"><i style={{ width: `${(n / top) * 100}%` }} /></div>
                              <span className="oc">{n}<small>{Math.round((n / k.dealsLost) * 100)}%</small></span>
                            </div>
                          ))}
                          {logged < k.dealsLost && (
                            <div className="obj dim">
                              <span className="on">Objection not logged</span>
                              <div className="ob"><i style={{ width: `${((k.dealsLost - logged) / top) * 100}%` }} /></div>
                              <span className="oc">{k.dealsLost - logged}<small>{Math.round(((k.dealsLost - logged) / k.dealsLost) * 100)}%</small></span>
                            </div>
                          )}
                        </div>
                      );
                    })()}
                  </div>

            </div>
          </div>

          <h2 id="setters">Setters</h2>
          <div className="panel">
            {data.setters.length === 0 ? (
              <div className="empty">No setter data in this period.</div>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>Setter</th><th>Dials</th><th>Connected</th><th>Speed to lead</th><th>Booked</th><th>Due</th><th>Shows</th><th>Show</th><th>No-show</th><th>Cancel</th><th>Reschedule</th><th>Missing outcome</th><th>To consultation</th>
                  </tr>
                </thead>
                <tbody>
                  {data.setters.map((s: any) => (
                    <tr key={s.id}>
                      <td className="strong">{s.name}</td>
                      <Cell v={s.dials} /><Cell v={s.connected} /><Cell v={speed(s.speedToLeadMinutes)} />
                      <Cell v={s.booked} /><Cell v={s.due} /><Cell v={s.shows} />
                      <Cell v={pct(s.showRate)} /><Cell v={pct(s.noShowRate)} /><Cell v={pct(s.cancelRate)} /><Cell v={pct(s.rescheduleRate)} /><Cell v={s.missingOutcome} />
                      <Cell v={`${s.toConsultation} (${pct(s.toConsultationRate)})`} />
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <h2 id="closers">Closers</h2>
          <div className="panel">
            {data.closers.length === 0 ? (
              <div className="empty">No closer data in this period.</div>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>Closer</th><th>Booked</th><th>Due</th><th>Shows</th><th>Show</th><th>No-show</th><th>Cancel</th><th>Reschedule</th><th>Missing outcome</th><th>Offers</th><th>Offer rate</th><th>Contracts</th><th>To contract</th><th>Won</th><th>Close rate</th><th>Cash</th>
                  </tr>
                </thead>
                <tbody>
                  {data.closers.map((x: any) => (
                    <tr key={x.id}>
                      <td className="strong">{x.name}</td>
                      <Cell v={x.booked} /><Cell v={x.due} /><Cell v={x.shows} />
                      <Cell v={pct(x.showRate)} /><Cell v={pct(x.noShowRate)} /><Cell v={pct(x.cancelRate)} /><Cell v={pct(x.rescheduleRate)} /><Cell v={x.missingOutcome} />
                      <Cell v={x.offers} /><Cell v={pct(x.offerRate)} /><Cell v={x.contractsSent} /><Cell v={pct(x.consultationToContractRate)} /><Cell v={x.dealsWon} /><Cell v={pct(x.closeRate)} /><Cell v={money(x.cash)} />
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="foot">
            Bookings count on the day they were booked. Shows and show rates count on the day of the call. Contracts and deals count on their own date.
            A call is due once its date has passed. Call rates do not add up to 100%. "Missing outcome" is calls that are due but have no outcome logged.
            <br />
            Test leads excluded: {data.meta.testLeadsExcluded}. Call data through {data.meta.callsThrough ?? "n/a"}. Data refreshed {ago(data.meta.lastSync.refresh)}.
          </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Kpi({ label, value, note, c }: { label: string; value: string | number; note?: string; c?: string }) {
  const zero = value === 0 || value === "$0" || value === DASH;
  return (
    <div className="kpi" style={{ ["--c" as any]: c }}>
      <div className="label">{label}</div>
      <div className={"value" + (zero ? " zero" : "")}>{value}</div>
      {note && <div className="note">{note}</div>}
    </div>
  );
}

function Cell({ v }: { v: string | number }) {
  const dim = v === 0 || v === DASH || v === "$0" || (typeof v === "string" && /^0 \(/.test(v));
  return <td className={dim ? "dim" : ""}>{v}</td>;
}

function Row({ k, v }: { k: string; v: string | number }) {
  const dim = v === 0 || v === DASH;
  return (
    <tr>
      <td>{k}</td>
      <td className={dim ? "dim" : "strong"}>{v}</td>
    </tr>
  );
}

function Ring({ value, size, color, big, label }: { value: number | null | undefined; size: number; color: string; big?: boolean; label?: string }) {
  const sw = big ? 12 : 8;
  const r = (size - sw) / 2;
  const C = 2 * Math.PI * r;
  const v = value === null || value === undefined ? 0 : Math.min(1, Math.max(0, value));
  return (
    <div className="ring" style={{ width: size, height: size, margin: "0 auto" }}>
      <svg width={size} height={size}>
        <circle className="track" cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={sw} />
        <circle className="arc" cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={sw} strokeLinecap="round" stroke={color} strokeDasharray={C} strokeDashoffset={C * (1 - v)} />
      </svg>
      <div className="mid"><b style={big ? undefined : { fontSize: 16 }}>{pct(value)}</b>{label && <span>{label}</span>}</div>
    </div>
  );
}

function Meter({ label, n, max, color }: { label: string; n: number; max: number; color: string }) {
  return (
    <div className="meter">
      <div className="r"><span>{label}</span><b>{n}</b></div>
      <div className="t"><i style={{ width: `${(n / max) * 100}%`, background: color }} /></div>
    </div>
  );
}
