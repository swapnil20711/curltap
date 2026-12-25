"use client";
import axios from "axios";
import Link from "next/link";
import { useState } from "react";
import { runAction } from "./actions";

type Result = { status: number; body: unknown } | undefined;

function Card({ title, text, tags, label, run }: {
  title: string;
  text: string;
  tags: [string, string][];
  label: string;
  run: () => Promise<{ status: number; body: unknown }>;
}) {
  const [result, setResult] = useState<Result>();
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try { setResult(await run()); } finally { setBusy(false); }
  };
  return (
    <div className="card">
      <div className="tags">{tags.map(([kind, name]) => <span key={name} className={`tag ${kind}`}>{name}</span>)}</div>
      <h3>{title}</h3>
      <p>{text}</p>
      {result && (
        <pre className="result">
          <span className={`status ${result.status < 400 ? "ok" : "bad"}`}>{result.status}</span>{" "}
          {JSON.stringify(result.body, null, 1)}
        </pre>
      )}
      <button className="btn" onClick={go} disabled={busy}>{busy ? "Sending…" : label}</button>
    </div>
  );
}

const viaFetch = async (url: string, init?: RequestInit) => {
  const res = await fetch(url, init);
  return { status: res.status, body: await res.json() };
};

export function Playground() {
  return (
    <div className="grid">
      <Card
        title="Browser call that fans out"
        text="fetch() hits a route handler, which makes two server calls. All three show up linked together."
        tags={[["browser", "fetch"], ["server", "2 server calls"]]}
        label="Load orders"
        run={() => viaFetch("/api/orders")}
      />
      <Card
        title="Same thing with axios"
        text="axios and XHR are captured the same way, with no setup per client."
        tags={[["browser", "axios"], ["server", "2 server calls"]]}
        label="Load with axios"
        run={async () => {
          const res = await axios.get("/api/orders");
          return { status: res.status, body: res.data };
        }}
      />
      <Card
        title="Sign in: secrets redacted"
        text="The password and the bearer token are replaced with REDACTED in the panel and in the cURL."
        tags={[["browser", "POST"], ["server", "token"]]}
        label="Sign in"
        run={() => viaFetch("/api/login", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: "demo@example.com", password: "hunter2" }),
        })}
      />
      <Card
        title="A failing server call"
        text="The browser sees a 502, but the panel shows the real 500 from the API behind it."
        tags={[["browser", "fetch"], ["warn", "500 upstream"]]}
        label="Trigger error"
        run={() => viaFetch("/api/orders?fail=1")}
      />
      <Card
        title="Server action"
        text="The action's own server fetch is linked to the action call."
        tags={[["browser", "action"], ["server", "fetch"]]}
        label="Run action"
        run={async () => ({ status: 200, body: await runAction() })}
      />
      <div className="card">
        <div className="tags"><span className="tag server">SSR</span><span className="tag server">JSONPlaceholder</span></div>
        <h3>Server-rendered pages</h3>
        <p>These pages call a real public API while rendering. Those calls never reach the browser&apos;s Network tab, but curltap shows them.</p>
        <div style={{ display: "flex", gap: 8 }}>
          <Link className="btn primary" href="/ssr">Posts</Link>
          <Link className="btn ghost" href="/users">Users</Link>
        </div>
      </div>
    </div>
  );
}
