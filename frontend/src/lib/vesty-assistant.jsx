import React, { useEffect, useRef, useState } from "react";
import { Bot, Maximize2, MessageCircleQuestion, Send, Sparkles, Trash2, X } from "lucide-react";
import { cloudJson } from "./cloud.js";
import { cancelReportRequest, requestReportFigures } from "./vesty-report-bridge.js";
import { readableVestyText } from "./vesty-text.js";
import "./vesty-assistant.css";

const welcome = (storeName) => ({ id: "welcome", role: "assistant", text: `Hi, I’m Vesty. Ask me general questions or about sales, stock, customer credit and reports for ${storeName || "this branch"}.`, suggestions: ["Today's sales", "Low stock items", "Customer credit balances", "Find a report"] });

export function VestyAssistant({ store, onOpenReport }) {
  const storeId = store?.id || "";
  const [busy, setBusy] = useState(false);
  const requestRef = useRef(null);
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [question, setQuestion] = useState("");
  const [messages, setMessages] = useState(() => [welcome(store?.name)]);
  const inputRef = useRef(null);
  const endRef = useRef(null);
  useEffect(() => {
    requestRef.current?.abort(); cancelReportRequest(); setBusy(false); setQuestion(""); setMessages([welcome(store?.name)]);
    return () => { requestRef.current?.abort(); cancelReportRequest(); };
  }, [storeId]);
  useEffect(() => { if (open) { inputRef.current?.focus(); endRef.current?.scrollIntoView({ block: "end" }); } }, [open, messages.length]);
  useEffect(() => {
    const close = (event) => {
      if (event.key === "Escape" && open) {
        setOpen(false);
        setExpanded(false);
      }
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [open]);
  const loadFigures = async (report) => {
    setExpanded(true);
    try {
      const snapshot = await requestReportFigures(report, onOpenReport);
      setMessages(current => [...current, { id: crypto.randomUUID(), role: "assistant", text: report.name + " — figures from the report screen.", snapshot, report }]);
    } catch (error) {
      if (!error.message.includes("cancelled")) setMessages(current => [...current, { id: crypto.randomUUID(), role: "assistant", text: error.message, reports: [report] }]);
    }
  };
  const browseReports = async () => {
    if (busy) return;
    try {
      const data = await cloudJson(`/api/vesty/${encodeURIComponent(storeId)}/reports/`);
      setMessages(current => [...current, { id: crypto.randomUUID(), role: "assistant", text: `${data.reports.length} reports available. Select a report to see its figures here.`, reports: data.reports }]);
    } catch (error) { setMessages(current => [...current, { id: crypto.randomUUID(), role: "assistant", text: error.message }]); }
  };
  const ask = async (text) => {
    const clean = String(text || "").trim();
    if (!clean || requestRef.current || !storeId) return;
    const controller = new AbortController();
    requestRef.current = controller;
    const timer = setTimeout(() => controller.abort(), 115000);
    setBusy(true); setQuestion("");
    const history = messages.filter(m => m.id !== "welcome" && !m.error).slice(-12).map(({ role, text }) => ({ role, text }));
    setMessages(current => [...current, { id: crypto.randomUUID(), role: "user", text: clean }]);
    try {
      const answer = await cloudJson(`/api/vesty/${encodeURIComponent(storeId)}/chat/`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: clean, history }), signal: controller.signal,
      });
      if (requestRef.current === controller && !controller.signal.aborted) {
        setMessages(current => [...current, { id: crypto.randomUUID(), role: "assistant", ...answer }]);
        if (answer.reports?.length === 1) await loadFigures(answer.reports[0]);
      }
    } catch (error) {
      if (requestRef.current === controller) setMessages(current => [...current, { id: crypto.randomUUID(), role: "assistant", error: true, text: controller.signal.aborted ? "The answer took too long. Try a narrower question." : error.message, suggestions: [clean] }]);
    } finally {
      clearTimeout(timer);
      if (requestRef.current === controller) { requestRef.current = null; setBusy(false); }
    }
  };
  const clear = () => { cancelReportRequest(); const previous = requestRef.current; requestRef.current = null; previous?.abort(); setBusy(false); setMessages([welcome(store?.name)]); };

  return <div className={`vesty-shell ${open ? "open" : ""} ${expanded ? "expanded" : ""}`}>
    {open && <section id="vesty-assistant-panel" className="vesty-panel" role="dialog" aria-modal="false" aria-label="Vesty assistant">
      <header className="vesty-head"><div className="vesty-avatar"><Bot size={21} /></div><div><strong>Vesty</strong><span><i /> General chat · Business questions</span></div>
        <div className="vesty-head-actions"><button type="button" title="Clear conversation" aria-label="Clear Vesty conversation" onClick={clear}><Trash2 size={15} /></button><button type="button" title={expanded ? "Restore size" : "Expand"} aria-label={expanded ? "Restore Vesty size" : "Expand Vesty"} onClick={() => setExpanded((value) => !value)}><Maximize2 size={15} /></button><button type="button" aria-label="Close Vesty" onClick={() => { setOpen(false); setExpanded(false); }}><X size={17} /></button></div>
      </header>
      <div className="vesty-context"><Sparkles size={14} /><span>Answering for <strong>{[store?.name, store?.branch].filter(Boolean).join(" · ") || "current branch"}</strong></span><button type="button" disabled={busy} onClick={browseReports}>All reports</button></div>
      <div className="vesty-messages" aria-live="polite">{messages.map((message) => <article key={message.id} className={`vesty-message ${message.role}`}>
        {message.role === "assistant" && <div className="vesty-mini-avatar"><Bot size={15} /></div>}<div><p>{message.role === "assistant" ? readableVestyText(message.text) : message.text}</p>{message.snapshot && <div className="vesty-report-card">{message.snapshot.sections.map((section, index) => <section key={index}><small>{section.period} · {section.totalRows} rows</small><dl className="vesty-report-totals">{Object.entries(section.totals).filter(([index, value]) => section.columns[index] && value !== "TOTAL" && value !== "").map(([index, value]) => <div key={index}><dt>{section.columns[index]}</dt><dd>{value}</dd></div>)}</dl><div className="vesty-report-table"><table><thead><tr>{section.columns.map((column, i) => <th key={i}>{column}</th>)}</tr></thead><tbody>{section.rows.map((row, i) => <tr key={i}>{row.map((cell, j) => <td key={j}>{cell}</td>)}</tr>)}</tbody>{Object.keys(section.totals).length > 0 && <tfoot><tr>{section.columns.map((_, i) => <td key={i}>{section.totals[i] || ""}</td>)}</tr></tfoot>}</table></div>{!section.rows.length && <small>No records match the report filters.</small>}{section.totalRows > section.rows.length && <small>Showing {section.rows.length} of {section.totalRows} rows. Open the report for all rows and exports.</small>}</section>)}<button type="button" onClick={() => { onOpenReport?.(message.report); setOpen(false); }}>Open full report ↗</button></div>}{message.sources?.length > 0 && <small className="vesty-source">Saved branch records: {[...new Set(message.sources.map(source => source.dataset.replaceAll("_", " ")))].join(", ")}</small>}{message.reports?.length > 0 && <div className="vesty-suggestions">{message.reports.map(report => <button type="button" key={report.name} disabled={busy} onClick={() => loadFigures(report)}>{report.name} ↗</button>)}</div>}{message.suggestions?.length > 0 && <div className="vesty-suggestions">{message.suggestions.map((suggestion) => <button type="button" key={suggestion} disabled={busy} onClick={() => ask(suggestion)}>{suggestion}</button>)}</div>}</div>
      </article>)} {busy && <p role="status" className="vesty-thinking">Vesty is preparing your answer…</p>}<div ref={endRef} /></div>
      <form className="vesty-composer" onSubmit={(event) => { event.preventDefault(); ask(question); }}><input ref={inputRef} aria-label="Ask Vesty" value={question} onChange={(event) => setQuestion(event.target.value)} placeholder="Ask anything, or ask about your business…" maxLength={2000} /><button type="submit" aria-label="Send question" disabled={busy || !question.trim() || !storeId}><Send size={17} /></button></form>
      <footer>AI answers can make mistakes. Business answers use saved branch records.</footer>
    </section>}
    {!open && <button type="button" className="vesty-launcher" aria-label="Open Vesty assistant" aria-controls="vesty-assistant-panel" aria-expanded="false" onClick={() => setOpen(true)}><MessageCircleQuestion size={23} /><span>Ask Vesty</span></button>}
  </div>;
}

