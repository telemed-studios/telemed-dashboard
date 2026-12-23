"use client";

import { useState } from "react";
import { Loader } from "../loader";

const MailIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 7l9 6 9-6" />
  </svg>
);
const LockIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <rect x="4" y="10" width="16" height="10" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3" />
  </svg>
);
const EyeIcon = ({ off }: { off: boolean }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" />
    {off && <path d="M4 4l16 16" />}
  </svg>
);

export default function Login() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [shake, setShake] = useState(0);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await fetch("/api/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password }) });
      if (r.ok) {
        setDone(true); // keep the loader on screen while the dashboard opens
        window.location.href = "/";
        return;
      }
      setError(r.status === 429 ? "Too many attempts. Try again in 15 minutes." : "Wrong e-mail or password.");
    } catch {
      setError("Could not reach the server.");
    }
    setShake((n) => n + 1);
    setBusy(false);
  }

  if (done) return <Loader messages={["Signed in. Opening your dashboard...", "Loading Close and GoHighLevel data...", "Building your dashboard..."]} />;

  return (
    <div className="login">
      <div className="lglow" aria-hidden />
      <div key={shake} className={"lcard" + (shake ? " shake" : "")}>
        <div className="lmark" aria-hidden>
          <i /><i /><i />
        </div>
        <h1>Welcome back</h1>
        <div className="lsub">Sign in to the Telemed Studios sales dashboard</div>

        <form onSubmit={submit} className="lform">
          <label className="lfield">
            <span>E-mail</span>
            <div className="linput">
              <MailIcon />
              <input type="email" placeholder="you@company.com" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required autoFocus />
            </div>
          </label>
          <label className="lfield">
            <span>Password</span>
            <div className="linput">
              <LockIcon />
              <input type={show ? "text" : "password"} placeholder="Your password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
              <button type="button" className="eye" onClick={() => setShow((s) => !s)} aria-label={show ? "Hide password" : "Show password"} tabIndex={-1}>
                <EyeIcon off={show} />
              </button>
            </div>
          </label>
          {error && <div className="lerror" role="alert">{error}</div>}
          <button className="lbtn" disabled={busy}>
            {busy ? <><span className="spin" />Signing in</> : "Sign in"}
          </button>
        </form>
        <div className="lfoot">Access is by invitation only.</div>
      </div>
    </div>
  );
}
