"use client";
import { Suspense, lazy, useEffect, useState } from "react";
import { installBrowserCapture, setBrowserRedaction, untappedFetch } from "./client.js";
import type { RedactOptions } from "./types.js";

export interface CurltapPanelProps {
  /** Path of the log route. Include your basePath if you use one. */
  endpoint?: string;
  /**
   * Outside development the panel stays off unless this is true. It then asks
   * the log route whether `allow` accepts this user before loading anything.
   */
  enabled?: boolean;
  defaultOpen?: boolean;
  /** Extra names to redact in browser logs. `false` reveals secrets, in every environment. */
  redact?: RedactOptions | false;
}

const dev = process.env.NODE_ENV === "development";
const Panel = lazy(() => import("./panel.js"));

// At import time, so requests made in the first effects are captured too.
if (dev) installBrowserCapture();

export function CurltapPanel({ endpoint = "/api/curltap", enabled = dev, defaultOpen, redact }: CurltapPanelProps) {
  const [show, setShow] = useState(false);

  useEffect(() => setBrowserRedaction(redact), [redact]);
  useEffect(() => {
    if (!enabled) return setShow(false);
    if (dev) return setShow(true);
    let live = true;
    untappedFetch(`${endpoint}?probe`, { cache: "no-store" }).then((res) => {
      if (!live || res.status !== 204) return;
      installBrowserCapture();
      setShow(true);
    }, () => {});
    return () => { live = false; };
  }, [enabled, endpoint]);

  return show ? <Suspense fallback={null}><Panel endpoint={endpoint} defaultOpen={defaultOpen} /></Suspense> : null;
}
