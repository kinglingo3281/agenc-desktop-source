import { ownValue } from "../../../shared/ownValue.js";
import { Component, useCallback, useEffect, useMemo, useRef, useState, type JSX, type ReactNode } from "react";
import type { DisplayAttachment as Attachment } from "../../../shared/types.js";
import type { DisplayArtifactRequest } from "../../../main/displayArtifact.js";
import { displayTableCsv, parseDisplayChart, parseDisplayTable, type DisplayTable } from "../displaySpec.js";
import { formatChartNumber, type ChartFormat } from "../richChart.js";
import { FinancialChart } from "./FinancialChart.js";
import { RichChartData } from "./RichChart.js";

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const FILE_TYPES = ["application/octet-stream", "text/plain", "text/csv", "text/calendar", "application/pdf", "application/zip"];

function validAttachment(item: Attachment): boolean {
  return /^[a-f0-9]{64}$/u.test(item.id) && item.digest === item.id &&
    typeof item.title === "string" && item.title.trim().length > 0 && item.title.length <= 120 &&
    Number.isSafeInteger(item.size) && item.size >= 0 &&
    (item.kind === "chart" ? item.mimeType === "application/vnd.agenc.chart+json" && item.size <= 512 * 1024 :
      item.kind === "table" ? item.mimeType === "application/vnd.agenc.table+json" && item.size <= 512 * 1024 :
        item.kind === "image" ? IMAGE_TYPES.includes(item.mimeType) && item.size <= 5 * 1024 * 1024 :
          item.kind === "file" ? FILE_TYPES.includes(item.mimeType) && item.size <= 32 * 1024 * 1024 : false);
}

function Notice(): JSX.Element { return <div className="display-attachment-notice" role="note">Attachment unavailable</div>; }
const requestFor = (item: Attachment): DisplayArtifactRequest => ({ id: item.id, kind: item.kind, mimeType: item.mimeType, size: item.size, title: item.title });
const occurrenceKey = (sessionId: string, item: Attachment): string =>
  JSON.stringify([sessionId, item.id, item.kind, item.mimeType, item.size, item.title]);

type ArtifactRead = (sessionId: string, request: DisplayArtifactRequest) => Promise<{ readonly data: string; readonly kind: Attachment["kind"]; readonly mimeType: string; readonly size: number; readonly title: string }>;

/**
 * Verified bytes per session and exact occurrence, kept while the app runs.
 * The id is the content digest, so a reloaded transcript or a remounted card
 * uses what was verified instead of reading it again, and a failed read never
 * replaces it. A failed read is not kept: the next attempt reads again. The
 * oldest entries leave first once the byte budget is spent.
 */
class VerifiedCache<T> {
  readonly #entries = new Map<string, { readonly value: T; readonly size: number }>();
  readonly #pending = new Map<string, Promise<T>>();
  readonly #budget: number;
  readonly #release: (value: T) => void;
  #bytes = 0;

  constructor(budget: number, release: (value: T) => void = () => {}) {
    this.#budget = budget;
    this.#release = release;
  }

  peek(key: string): T | undefined {
    const entry = this.#entries.get(key);
    if (entry === undefined) return undefined;
    this.#entries.delete(key);
    this.#entries.set(key, entry);
    return entry.value;
  }

  load(key: string, size: number, read: () => Promise<T>): Promise<T> {
    const cached = this.peek(key);
    if (cached !== undefined) return Promise.resolve(cached);
    const pending = this.#pending.get(key);
    if (pending !== undefined) return pending;
    const loading = read().then(value => {
      this.#entries.set(key, { value, size });
      this.#bytes += size;
      for (const [oldest, entry] of this.#entries) {
        if (this.#bytes <= this.#budget || oldest === key) break;
        this.forget(oldest);
      }
      return value;
    }).finally(() => { this.#pending.delete(key); });
    this.#pending.set(key, loading);
    return loading;
  }

  forget(key: string): void {
    const entry = this.#entries.get(key);
    if (entry === undefined) return;
    this.#entries.delete(key);
    this.#bytes -= entry.size;
    this.#release(entry.value);
  }
}

const verifiedData = new VerifiedCache<unknown>(16 * 1024 * 1024);
const verifiedImages = new VerifiedCache<string>(64 * 1024 * 1024, url => URL.revokeObjectURL(url));

/**
 * A failed read is tried again when a reloaded transcript hands the card its
 * attachment anew, as after a reconnect makes the session readable again.
 */
function useRetryAfterFailure(attachment: Attachment, failed: boolean): number {
  const [attempt, setAttempt] = useState(0);
  useEffect(() => { if (failed) setAttempt(value => value + 1); }, [attachment]);
  return attempt;
}

export class AttachmentErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } { return { failed: true }; }
  render(): ReactNode { return this.state.failed ? <Notice /> : this.props.children; }
}

/** Decode a verified Core reference before passing it through the inline validators. */
export async function resolveDisplayAttachmentData(
  attachment: Attachment,
  sessionId: string,
  read: ArtifactRead,
): Promise<Attachment> {
  if (attachment.kind !== "chart" && attachment.kind !== "table") throw new Error("Unsupported display reference");
  const data = await verifiedData.load(occurrenceKey(sessionId, attachment), attachment.size, async () => {
    const result = await read(sessionId, requestFor(attachment));
    if (result.kind !== attachment.kind || result.mimeType !== attachment.mimeType || result.size !== attachment.size || result.title !== attachment.title) throw new Error("Display artifact metadata changed");
    const binary = atob(result.data);
    const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
    if (bytes.length !== attachment.size || btoa(binary) !== result.data) throw new Error("Display artifact bytes are invalid");
    const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
    if (attachment.kind === "chart" ? parseDisplayChart(value) === null : parseDisplayTable(value) === null) throw new Error("Display artifact schema is invalid");
    return value;
  });
  return { ...attachment, data };
}

/** A verified image as a blob URL the cache owns, so unmounting a card never revokes one still shown. */
export function loadDisplayImage(attachment: Attachment, sessionId: string, read: ArtifactRead): Promise<string> {
  if (attachment.kind !== "image") return Promise.reject(new Error("Unsupported display reference"));
  return verifiedImages.load(occurrenceKey(sessionId, attachment), attachment.size, async () => {
    const result = await read(sessionId, requestFor(attachment));
    if (result.kind !== "image" || result.mimeType !== attachment.mimeType || result.size !== attachment.size || result.title !== attachment.title) throw new Error("Image metadata changed");
    const binary = atob(result.data);
    const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
    if (bytes.length !== attachment.size) throw new Error("Image size changed");
    return URL.createObjectURL(new Blob([bytes], { type: result.mimeType }));
  });
}

export function formatDisplayCell(value: unknown, token?: string): string {
  if (value === null || value === undefined) return "";
  if (typeof value !== "number" || !Number.isFinite(value)) return String(value);
  let format: ChartFormat = { style: "number" };
  if (token === "percent") format = { style: "percent" };
  else if (token?.startsWith("currency:") && /^[A-Z]{3}$/u.test(token.slice(9))) format = { style: "currency", currency: token.slice(9) };
  else if (token?.startsWith("unit:") && /^[\p{L}%°µ/]{1,8}$/u.test(token.slice(5))) format = { style: "unit", unit: token.slice(5) };
  try { return formatChartNumber(value, format, true); } catch { return String(value); }
}

function TableView({ table }: { table: DisplayTable }): JSX.Element {
  type CopyFeedback = { readonly table: DisplayTable; readonly kind: "success" | "failure" };
  const [feedback, setFeedback] = useState<CopyFeedback | null>(null);
  const copyRun = useRef(0);
  const feedbackTimer = useRef<number | null>(null);
  const clearFeedbackTimer = useCallback((): void => {
    if (feedbackTimer.current === null) return;
    window.clearTimeout(feedbackTimer.current);
    feedbackTimer.current = null;
  }, []);

  useEffect(() => {
    setFeedback(current => current !== null && current.table !== table ? null : current);
    return () => {
      copyRun.current += 1;
      clearFeedbackTimer();
    };
  }, [table, clearFeedbackTimer]);

  const copy = (): void => {
    const run = ++copyRun.current;
    clearFeedbackTimer();
    setFeedback(null);
    void (async () => {
      try {
        await window.agenc.clipboardWrite(displayTableCsv(table));
        if (copyRun.current !== run) return;
        setFeedback({ table, kind: "success" });
        feedbackTimer.current = window.setTimeout(() => {
          feedbackTimer.current = null;
          if (copyRun.current === run) setFeedback(null);
        }, 1500);
      } catch {
        if (copyRun.current !== run) return;
        setFeedback({ table, kind: "failure" });
      }
    })();
  };

  const shownFeedback = feedback?.table === table ? feedback.kind : null;
  return <div className="display-table">
    <div className="display-table-toolbar">
      <button type="button" onClick={copy}>{shownFeedback === "success" ? "Copied" : "Copy CSV"}</button>
      <span className="display-table-copy-status" role="status" aria-live="polite">{shownFeedback === "failure" ? "Copy failed" : ""}</span>
      {shownFeedback === "failure" ? <button type="button" onClick={copy}>Retry</button> : null}
    </div>
    <div className="display-table-scroll" role="region" aria-label={`${table.title} table`} tabIndex={0}><table><caption>{table.title}</caption><thead><tr>{table.columns.map(column => <th scope="col" key={column.key}>{column.label}</th>)}</tr></thead><tbody>{table.rows.map((row, index) => <tr key={index}>{table.columns.map(column => <td key={column.key}>{formatDisplayCell(ownValue(row, column.key), column.format)}</td>)}</tr>)}</tbody></table></div>
  </div>;
}

function ImageView({ attachment, sessionId, onOpen }: { attachment: Attachment; sessionId: string; onOpen: (src: string) => void }): JSX.Element {
  const key = occurrenceKey(sessionId, attachment);
  const [source, setSource] = useState<{ readonly key: string; readonly url: string } | null>(() => {
    const url = verifiedImages.peek(key);
    return url === undefined ? null : { key, url };
  });
  const [failed, setFailed] = useState<string | null>(null);
  const retry = useRetryAfterFailure(attachment, failed === key);
  useEffect(() => {
    if (source?.key === key) return;
    let active = true;
    void loadDisplayImage(attachment, sessionId, window.agenc.displayArtifactRead)
      .then(url => { if (active) { setSource({ key, url }); setFailed(null); } })
      .catch(() => { if (active) setFailed(key); });
    return () => { active = false; };
  }, [key, retry]);
  if (source?.key === key) {
    const shown = source.url;
    const broken = (): void => { verifiedImages.forget(key); setSource(null); setFailed(key); };
    return <button type="button" className="display-attachment-image" onClick={() => onOpen(shown)} aria-label={`Open ${attachment.title}`}><img src={shown} alt={attachment.title} onError={broken} /></button>;
  }
  if (failed === key) return <Notice />;
  return <div className="display-attachment-loading">Loading image…</div>;
}

function FileView({ attachment, sessionId }: { attachment: Attachment; sessionId: string }): JSX.Element {
  const [error, setError] = useState(false);
  const reveal = (): void => {
    void window.agenc.displayArtifactAction(sessionId, requestFor(attachment), "reveal").then(ok => { if (!ok) setError(true); }).catch(() => setError(true));
  };
  return <div className="display-file-card">
    <div className="display-file-name">{attachment.title}</div>
    <div className="display-file-meta">{new Intl.NumberFormat().format(attachment.size)} bytes · {attachment.mimeType}</div>
    <div className="display-file-actions"><button type="button" onClick={reveal}>{window.agenc.platform === "darwin" ? "Show in Finder" : "Show in folder"}</button></div>
    {error ? <Notice /> : null}
  </div>;
}

type AttachmentProps = { attachment: Attachment; toolName: string; sessionId?: string; onOpenImage: (src: string) => void };

export function DisplayAttachment(props: AttachmentProps): JSX.Element {
  const { attachment } = props;
  return <AttachmentErrorBoundary key={`${attachment.id}:${attachment.kind}:${attachment.mimeType}:${attachment.size}:${attachment.title}`}><DisplayAttachmentContent {...props} /></AttachmentErrorBoundary>;
}

function DisplayAttachmentContent({ attachment, toolName, sessionId, onOpenImage }: AttachmentProps): JSX.Element {
  const needsRead = (attachment.kind === "chart" || attachment.kind === "table") && attachment.data === undefined;
  const key = sessionId === undefined ? null : occurrenceKey(sessionId, attachment);
  const valid = validAttachment(attachment);
  // Verified data outlives the attachment object: a reloaded transcript hands
  // over a new one for the same occurrence, which needs no second read.
  const [resolved, setResolved] = useState<{ readonly key: string; readonly value: Attachment } | null>(() => {
    const data = needsRead && key !== null ? verifiedData.peek(key) : undefined;
    return data === undefined || key === null ? null : { key, value: { ...attachment, data } };
  });
  const [failed, setFailed] = useState<string | null>(null);
  const retry = useRetryAfterFailure(attachment, key !== null && failed === key);
  useEffect(() => {
    if (!needsRead || !sessionId || key === null || !valid || resolved?.key === key) return;
    let active = true;
    void resolveDisplayAttachmentData(attachment, sessionId, window.agenc.displayArtifactRead)
      .then(value => { if (active) { setResolved({ key, value }); setFailed(null); } })
      .catch(() => { if (active) setFailed(key); });
    return () => { active = false; };
  }, [key, needsRead, valid, retry]);
  const verified = needsRead && key !== null && resolved?.key === key ? resolved.value : null;
  const shown = verified ?? attachment;
  const loadFailed = needsRead && verified === null && key !== null && failed === key;
  const chart = useMemo(() => shown.kind === "chart" ? parseDisplayChart(shown.data) : null, [shown]);
  const table = useMemo(() => shown.kind === "table" ? parseDisplayTable(shown.data) : null, [shown]);
  return <section className="display-attachment" aria-label={`${attachment.kind} attachment`}>
    <div className="display-attachment-header"><strong>{attachment.title || "Attachment"}</strong><span>{toolName || "Tool"}</span></div>
    {!valid ? <Notice /> : ((needsRead && !sessionId) || loadFailed) ? <Notice /> : needsRead && verified === null ? <div className="display-attachment-loading">Loading attachment…</div> : attachment.kind === "chart" ? chart?.kind === "timeseries" ? <FinancialChart source={chart.source} /> : chart?.kind === "rich" ? <RichChartData chart={chart.chart} /> : <Notice /> :
      attachment.kind === "table" ? table ? <TableView table={table} /> : <Notice /> :
        !sessionId ? <Notice /> : attachment.kind === "image" ? <ImageView attachment={attachment} sessionId={sessionId} onOpen={onOpenImage} /> : <FileView attachment={attachment} sessionId={sessionId} />}
  </section>;
}
