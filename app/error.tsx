"use client";

import { useEffect } from "react";
import { clearCachedScans } from "@/components/scanner/hooks";

/** Last line of defence: drop cached scans (the only persisted data that is rendered) so a retry starts clean. */
export default function ErrorScreen({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => { clearCachedScans(); }, []);
  return (
    <main className="content">
      <h1 className="title">Crypto Scanner</h1>
      <div className="notice notice-neg" role="alert">This view failed to render: {error.message || "unknown error"}. Cached scans were cleared. No data is shown.</div>
      <p><button type="button" className="btn btn-primary" onClick={() => { window.location.hash = "/overview"; reset(); }}>Reload scanner</button></p>
    </main>
  );
}
