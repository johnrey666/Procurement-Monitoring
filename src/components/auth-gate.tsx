"use client";

import { useEffect, useState, type FormEvent } from "react";
import { ArrowRight, Boxes, CheckCircle2, Eye, EyeOff, LockKeyhole, Package, ShieldCheck, UserRound } from "lucide-react";
import Dashboard from "./dashboard";
import { emptyDashboard } from "@/lib/empty";

const SESSION_KEY = "stockroom.session.v1";

export default function AuthGate() {
  const [ready, setReady] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [username, setUsername] = useState("admin");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const restore = () => {
      setAuthenticated(window.localStorage.getItem(SESSION_KEY) === "admin");
      setReady(true);
    };
    const handle = window.setTimeout(restore, 0);
    return () => window.clearTimeout(handle);
  }, []);

  function handleLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (username.trim().toLowerCase() === "admin" && password === "admin") {
      window.localStorage.setItem(SESSION_KEY, "admin");
      setAuthenticated(true);
      setError("");
      setPassword("");
    } else {
      setError("Those details don't match. The default login is admin / admin.");
    }
  }

  function handleLogout() {
    window.localStorage.removeItem(SESSION_KEY);
    setAuthenticated(false);
    setUsername("admin");
    setPassword("");
    setError("");
  }

  if (!ready) {
    return <div className="boot-screen"><span className="boot-mark"><Package size={24} /></span><span>Opening procurement inventory…</span></div>;
  }

  if (!authenticated) {
    return <main className="login-page">
      <section className="login-story">
        <div className="login-brand"><span className="login-brand-mark"><Package size={21} /></span><strong>procurement<span>.</span></strong></div>
        <div className="login-story-copy">
          <span className="login-kicker"><ShieldCheck size={14} /> PRIVATE ON THIS DEVICE</span>
          <h1>Your procurement inventory,<br />right where you left it.</h1>
          <p>Simple inventory, expiry-first batch tracking, and alerts — all saved locally on this device.</p>
          <div className="login-features">
            <div><CheckCircle2 size={17} /><span>First in, first out built in</span></div>
            <div><CheckCircle2 size={17} /><span>Expiry and low-stock alerts</span></div>
            <div><CheckCircle2 size={17} /><span>No shared demo data to clear</span></div>
          </div>
        </div>
        <div className="login-story-foot"><Boxes size={15} /> LOCAL SQLITE WORKSPACE <span>·</span> v1.0</div>
        <div className="login-orb login-orb-one" /><div className="login-orb login-orb-two" />
      </section>
      <section className="login-panel">
        <form className="login-card" onSubmit={handleLogin}>
          <img src="/avatar-placeholder.svg" alt="Jessil Banal placeholder" className="login-avatar" />
          <span className="login-eyebrow">WELCOME BACK</span>
          <h2>Sign in to Procurement Inventory</h2>
          <p className="login-subtitle">Signed in as <strong>Jessil Banal</strong> on this device.</p>
          <label className="login-field"><span>Username</span><div><UserRound size={17} /><input value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" placeholder="admin" required /></div></label>
          <label className="login-field"><span>Password</span><div><LockKeyhole size={17} /><input type={showPassword ? "text" : "password"} value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" placeholder="••••••" required /><button type="button" aria-label={showPassword ? "Hide password" : "Show password"} onClick={() => setShowPassword((value) => !value)}>{showPassword ? <EyeOff size={16} /> : <Eye size={16} />}</button></div></label>
          {error && <div className="login-error" role="alert">{error}</div>}
          <button className="login-submit" type="submit">Sign in <ArrowRight size={16} /></button>
          <div className="login-hint"><ShieldCheck size={14} /><span>Default credentials: <strong>admin</strong> / <strong>admin</strong>. Your inventory stays on this device.</span></div>
          <p className="login-legal">Your inventory is stored in a local SQLite database in this browser.</p>
        </form>
      </section>
    </main>;
  }

  return <Dashboard initialData={emptyDashboard()} onLogout={handleLogout} />;
}
