"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { api, ApiError, errorMessage } from "../api";
import { Logo } from "../logo";

export default function Signup() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const name = String(form.get("name")).trim();
    if (!name) {
      setProblem("Enter your name.");
      return;
    }
    setBusy(true);
    setProblem("");
    try {
      await api("/signup", {
        method: "POST",
        body: JSON.stringify({ name, email: form.get("email"), password: form.get("password") }),
      });
      router.replace("/");
    } catch (error) {
      setProblem(error instanceof ApiError && error.status === 422
        ? "Check your name, email address, and password."
        : errorMessage(error));
      setBusy(false);
    }
  }

  return <>
    <header className="top"><div className="bar"><Logo /></div></header>
    <main className="login-shell">
      <section className="login-card">
        <h1>Create an account</h1>
        <form onSubmit={submit}>
          <label>Name<input name="name" autoComplete="name" required maxLength={100} /></label>
          <label>Email<input name="email" type="email" autoComplete="username" required maxLength={254} /></label>
          <label>Password<input name="password" type="password" autoComplete="new-password" required minLength={8} maxLength={256} aria-describedby="password-help" /></label>
          <p id="password-help">Use at least 8 characters.</p>
          {problem && <p className="notice error" role="alert">{problem}</p>}
          <button className="primary" disabled={busy}>{busy ? "Creating account…" : "Create account"}</button>
          <p>Already have an account? <Link href="/">Sign in</Link></p>
        </form>
      </section>
    </main>
  </>;
}
