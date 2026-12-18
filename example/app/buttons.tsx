"use client";
import axios from "axios";
import Link from "next/link";
import { runAction } from "./actions";

export function Buttons() {
  return (
    <p style={{ display: "flex", gap: 8 }}>
      <button onClick={() => fetch("/api/orders")}>fetch</button>
      <button onClick={() => axios.get("/api/orders")}>axios</button>
      <button onClick={() => runAction()}>server action</button>
      <Link href="/page2">page 2</Link>
      <Link href="/ssr">SSR page (JSONPlaceholder)</Link>
    </p>
  );
}
