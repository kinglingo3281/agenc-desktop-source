import { useRef, useState } from "react";
import type { ServicePin } from "../../../../vendor/agenc-wallet/seller-terms.js";
import { capabilityWords } from "./sellerAmounts.js";

export interface RehearseRequest {
  files: { name: string; bytes: Uint8Array }[];
  entry: string;
  outputs: string[];
  seconds: number;
  referenceFiles: boolean;
}
export type Rehearse = (draft: RehearseRequest, sample: string) => Promise<{
  pin: ServicePin; tools: string[]; costUsd: number;
  files: { name: string; bytes: number; sha256: string }[];
}>;

function duplicateName(selected: File[]): string | null {
  const seen = new Set<string>();
  for (const file of selected) {
    if (seen.has(file.name)) return file.name;
    seen.add(file.name);
  }
  return null;
}

function duplicateMessage(name: string) {
  return `Duplicate input filename "${name}". Choose files with different names.`;
}

export function ServiceRehearsal({ rehearse, onChange, disabled }: {
  rehearse: Rehearse; onChange: (pin: ServicePin | null) => void; disabled: boolean;
}) {
  const [files, setFiles] = useState<File[]>([]);
  const [digests, setDigests] = useState<string[]>([]);
  const [entry, setEntry] = useState("");
  const [outputs, setOutputs] = useState("");
  const [sample, setSample] = useState("");
  const [seconds, setSeconds] = useState("30");
  const [result, setResult] = useState<Awaited<ReturnType<Rehearse>>>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const revision = useRef(0);
  const invalidate = () => { revision.current++; onChange(null); setResult(undefined); setError(""); };
  async function select(selected: File[]) {
    invalidate();
    const rev = revision.current;
    setFiles([]); setDigests([]); setEntry("");
    if (selected.length > 14 || selected.reduce((n, f) => n + f.size, 0) > 4 * 1024 * 1024) {
      setError("Choose up to 14 files totalling 4 MB."); return;
    }
    const duplicate = duplicateName(selected);
    if (duplicate !== null) {
      setError(duplicateMessage(duplicate)); return;
    }
    try {
      const hashes = await Promise.all(selected.map(async f => Array.from(new Uint8Array(
        await crypto.subtle.digest("SHA-256", await f.arrayBuffer())), b => b.toString(16).padStart(2, "0")).join("")));
      if (revision.current === rev) { setFiles(selected); setDigests(hashes); setEntry(selected.find(f => f.name.endsWith(".py"))?.name ?? ""); }
    } catch { if (revision.current === rev) setError("The selected files could not be read."); }
  }
  async function run() {
    const duplicate = duplicateName(files);
    if (duplicate !== null) {
      invalidate();
      setFiles([]); setDigests([]); setEntry("");
      setError(duplicateMessage(duplicate));
      return;
    }
    const rev = revision.current;
    setBusy(true); setError("");
    try {
      const chosen = await Promise.all(files.map(async f => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })));
      const finished = await rehearse({ files: chosen, entry, outputs: outputs.split("\n").map(s => s.trim()).filter(Boolean),
        seconds: Number(seconds), referenceFiles: files.length > 1 }, sample);
      if (revision.current === rev) { setResult(finished); onChange(finished.pin); }
    } catch (cause) { if (revision.current === rev) setError(cause instanceof Error ? cause.message : "The rehearsal failed."); }
    finally { setBusy(false); }
  }
  return <fieldset disabled={disabled || busy}>
    <legend>Rehearse a service in the job room</legend>
    <label>Python workflow, templates and reference files <input type="file" multiple onChange={e => void select(Array.from(e.target.files ?? []))} /></label>
    {files.length > 0 && <>
      <ul>{files.map((f, i) => <li key={f.name}>{f.name} ({f.size} bytes) <code>{digests[i]}</code></li>)}</ul>
      <label>Entry point <select value={entry} onChange={e => { invalidate(); setEntry(e.target.value); }}>
        {files.filter(f => f.name.endsWith(".py")).map(f => <option key={f.name}>{f.name}</option>)}
      </select></label>
      <p>Guest Python reads the request from its first argument and writes deliverables in /work/outbox.
        {files.length > 1 && " The entry point can read the selected references in /inbox."}</p>
      <label>Required output filenames, one per line<textarea value={outputs} onChange={e => { invalidate(); setOutputs(e.target.value); }} /></label>
      <label>Run limit in seconds<input type="number" min={1} max={120} value={seconds} onChange={e => { invalidate(); setSeconds(e.target.value); }} /></label>
      <label>Sample client request<textarea value={sample} onChange={e => { invalidate(); setSample(e.target.value); }} /></label>
      <button type="button" disabled={!entry || !outputs.trim() || !sample.trim()} onClick={() => void run()}>{busy ? "Running rehearsal" : "Rehearse"}</button>
    </>}
    {result && <div role="status">
      <p>Rehearsal passed. Model cost ${result.costUsd.toFixed(2)}. What it can do: {capabilityWords(result.pin.capabilities).toLowerCase()}. Tools {result.tools.join(", ")}.</p>
      <p>Service version <code>{result.pin.digest}</code></p>
      <ul>{result.files.map(f => <li key={f.name}>{f.name} ({f.bytes} bytes) <code>{f.sha256}</code></li>)}</ul>
    </div>}
    {error && <p role="alert">{error}</p>}
  </fieldset>;
}
