"use client";

import { useEffect, useState } from "react";

const MSGS = [
  "Connecting to the database...",
  "Loading Close activity...",
  "Loading GoHighLevel bookings...",
  "Counting shows and offers...",
  "Building your dashboard...",
];

/** Full-screen animated loader. Used after login and on first load of the dashboard. */
export function Loader({ title = "Telemed Studios", messages = MSGS }: { title?: string; messages?: string[] }) {
  const [i, setI] = useState(0);
  const [sec, setSec] = useState(0);
  useEffect(() => {
    const t0 = Date.now();
    const t = setInterval(() => setSec(Math.round((Date.now() - t0) / 100) / 10), 200);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    const t = setInterval(() => setI((n) => Math.min(n + 1, messages.length - 1)), 1400);
    return () => clearInterval(t);
  }, [messages.length]);
  return (
    <div className="loader" role="status" aria-live="polite">
      <div className="box">
        <div className="orb">
          <svg className="o1" viewBox="0 0 120 120" fill="none">
            <circle cx="60" cy="60" r="55" stroke="#1e7cff" strokeWidth="4" strokeLinecap="round" strokeDasharray="90 260" />
          </svg>
          <svg className="o2" viewBox="0 0 120 120" fill="none">
            <circle cx="60" cy="60" r="44" stroke="#12d18e" strokeWidth="4" strokeLinecap="round" strokeDasharray="60 220" />
          </svg>
          <div className="core" />
        </div>
        <h3>{title}</h3>
        <div className="msg" key={i}>{messages[i]}</div>
        <div className="bars"><i /><i /><i /><i /><i /></div>
        <div className="loadtime">{sec.toFixed(1)} s{sec > 8 ? " · taking longer than usual, the database is returning a lot of rows" : ""}</div>
      </div>
    </div>
  );
}

export function RefreshIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M21 12a9 9 0 1 1-2.64-6.36" />
      <path d="M21 3v6h-6" />
    </svg>
  );
}

export function LogoutIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
      <path d="M16 17l5-5-5-5" />
      <path d="M21 12H9" />
    </svg>
  );
}
