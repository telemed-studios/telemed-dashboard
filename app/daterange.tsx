"use client";

import { useEffect, useRef, useState } from "react";

const pad = (n: number) => String(n).padStart(2, "0");
const iso = (y: number, m: number, d: number) => `${y}-${pad(m + 1)}-${pad(d)}`;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DOW = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
const short = (s: string) =>
  s ? new Date(s + "T12:00:00").toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }).replace(/ /g, "-") : "Pick date";

const CalIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <rect x="3" y="4" width="18" height="18" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" />
  </svg>
);

/** One dark single-month calendar. `min` disables earlier days (used for the end date). */
function Calendar({ value, from, to, min, today, onPick }: { value: string; from: string; to: string; min?: string; today: string; onPick: (d: string) => void }) {
  const start = new Date((value || today) + "T12:00:00");
  const [view, setView] = useState({ y: start.getFullYear(), m: start.getMonth() });
  const go = (delta: number) =>
    setView((v) => {
      const d = new Date(v.y, v.m + delta, 1);
      return { y: d.getFullYear(), m: d.getMonth() };
    });
  const first = new Date(view.y, view.m, 1).getDay();
  const days = new Date(view.y, view.m + 1, 0).getDate();
  const cells: (string | null)[] = [...Array(first).fill(null), ...Array.from({ length: days }, (_, i) => iso(view.y, view.m, i + 1))];
  return (
    <div className="cal-pop">
      <div className="cal-nav">
        <button type="button" onClick={() => go(-1)} aria-label="Previous month">‹</button>
        <b>{MONTHS[view.m]} {view.y}</b>
        <button type="button" onClick={() => go(1)} aria-label="Next month">›</button>
      </div>
      <div className="cal-grid">
        {DOW.map((d) => <div key={d} className="cal-dow">{d}</div>)}
        {cells.map((d, i) =>
          d === null ? <div key={i} /> : (
            <button
              key={i}
              type="button"
              disabled={!!min && d < min}
              className={"cal-day" + (d >= from && d <= to ? " in" : "") + (d === value ? " sel" : "") + (d === today ? " today" : "")}
              onClick={() => onPick(d)}
            >
              {Number(d.slice(8))}
            </button>
          )
        )}
      </div>
    </div>
  );
}

/** Separate From and To fields. Picking the start date jumps straight to the end date. */
export function DateRange({ from, to, today, onChange }: { from: string; to: string; today: string; onChange: (a: string, b: string) => void }) {
  const [active, setActive] = useState<"from" | "to" | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!active) return;
    const close = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setActive(null);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setActive(null);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [active]);

  return (
    <div className="cal-fields" ref={ref}>
      <div className="cal">
        <button type="button" className={"cal-btn" + (active === "from" ? " on" : "")} onClick={() => setActive(active === "from" ? null : "from")} aria-label="From date">
          <CalIcon />{short(from)}
        </button>
        {active === "from" && (
          <Calendar
            key="from"
            value={from}
            from={from}
            to={to}
            today={today}
            onPick={(d) => {
              onChange(d, to && to >= d ? to : d); // keep the end date unless it is now before the start
              setActive("to"); // jump to the end date
            }}
          />
        )}
      </div>
      <span>to</span>
      <div className="cal">
        <button type="button" className={"cal-btn" + (active === "to" ? " on" : "")} onClick={() => setActive(active === "to" ? null : "to")} aria-label="To date">
          <CalIcon />{short(to)}
        </button>
        {active === "to" && (
          <Calendar
            key="to"
            value={to}
            from={from}
            to={to}
            min={from}
            today={today}
            onPick={(d) => {
              onChange(from, d);
              setActive(null);
            }}
          />
        )}
      </div>
    </div>
  );
}
