import React, { useEffect, useId, useRef, useState } from "react";
import { LockKeyhole, X } from "lucide-react";
import "./void-approval.css";

export function VoidApprovalDialog({ state, onVerify, onResend, onCancel }) {
  const [code, setCode] = useState("");
  const titleId = useId();
  const dialogRef = useRef(null);
  const inputRef = useRef(null);
  const busy = ["requesting", "verifying", "applying"].includes(state.phase);
  const locked = ["verifying", "applying"].includes(state.phase);
  useEffect(() => {
    const previousFocus = document.activeElement;
    dialogRef.current?.focus({ preventScroll: true });
    return () => { if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true }); };
  }, []);
  useEffect(() => { setCode(""); inputRef.current?.focus(); }, [state.challengeId, state.error]);

  function keys(event) {
    if (event.key === "Escape") { event.stopPropagation(); event.preventDefault(); if (!locked) onCancel(); }
    if (event.key !== "Tab") return;
    const fields = [...event.currentTarget.querySelectorAll("button:not(:disabled), input:not(:disabled)")];
    if (event.shiftKey && document.activeElement === fields[0]) { event.preventDefault(); fields.at(-1)?.focus(); }
    else if (!event.shiftKey && document.activeElement === fields.at(-1)) { event.preventDefault(); fields[0]?.focus(); }
    else if (document.activeElement === event.currentTarget) { event.preventDefault(); (event.shiftKey ? fields.at(-1) : fields[0])?.focus(); }
  }

  return <div className="void-approval-backdrop">
    <form ref={dialogRef} tabIndex={-1} className="void-approval-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} aria-busy={busy}
      onKeyDown={keys} onSubmit={(event) => { event.preventDefault(); if (!busy) void onVerify(code); }}>
      <header><span className="void-approval-icon"><LockKeyhole size={22} /></span><div><small>Bill protection</small><h2 id={titleId}>Void OTP approval</h2></div><button type="button" aria-label="Close OTP approval" disabled={locked} onClick={onCancel}><X size={20} /></button></header>
      <p className="void-approval-summary">{state.summary}</p>
      {state.phase === "requesting" && <p role="status">Checking approval and requesting a WhatsApp code…</p>}
      {state.phase === "applying" && <p role="status">Approval verified. Updating the bill…</p>}
      {state.challengeId && state.phase !== "applying" && <>
        <p>A verification code was sent to <strong>{state.maskedPhone || "your configured approver"}</strong>.</p>
        <label>6-digit WhatsApp code<input ref={inputRef} autoFocus inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={code} disabled={busy} onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))} required /></label>
      </>}
      {state.error && <p className="void-approval-error" role="alert">{state.error}</p>}
      <footer>
        <button type="button" disabled={locked} onClick={onCancel}>Keep bill unchanged</button>
        {state.challengeId && <button className="void-approval-confirm" disabled={busy || code.length !== 6} type="submit">{state.phase === "verifying" ? "Verifying…" : "Verify and continue"}</button>}
        {state.phase === "error" && <button className="void-approval-confirm" type="button" onClick={() => { setCode(""); void onResend(); }}>Try again</button>}
      </footer>
      {state.phase === "waiting" && <button className="void-approval-resend" type="button" onClick={() => { setCode(""); void onResend(); }}>Resend code after 1 minute</button>}
    </form>
  </div>;
}
