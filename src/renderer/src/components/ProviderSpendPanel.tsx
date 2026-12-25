import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { initialProviderBalance, type ProviderBalanceSnapshot, type ProviderBalanceError } from "../../../shared/providerBalance.js";
import { monthlyProviderSpend, parseProviderSpendWarning } from "../providerSpend.js";
import { listDays, USAGE_LOCAL_CHANGED_EVENT, type DayBucket } from "../usageLocal.js";
import "./provider-spend.css";

const errors: Readonly<Record<ProviderBalanceError, string>> = {
  authentication: "The key was not accepted for balance access. Check its permissions.",
  rate_limited: "Balance checks are rate limited. Try again later.",
  timeout: "The balance check timed out. Try again later.",
  network: "The balance service could not be reached. Try again later.",
  invalid_response: "The balance response was not recognized. Check the provider's billing page.",
  secure_storage: "The saved key does not open. Nothing was deleted. Save it again with Update key.",
  custom_endpoint: "This provider points to another server, so its key is not sent for a balance check.",
  config_unreadable: "config.toml cannot be read, so AgenC does not know which server this key is for. It is not sent for a balance check.",
};

const errorLabels: Readonly<Record<ProviderBalanceError, string>> = {
  authentication: "Key not accepted for balance access",
  rate_limited: "Rate limited · try later",
  timeout: "Check timed out · try again",
  network: "Balance service unreachable",
  invalid_response: "Balance response not recognized",
  secure_storage: "Saved key does not open",
  custom_endpoint: "Not checked · custom endpoint",
  config_unreadable: "Not checked · config.toml unreadable",
};

function balanceLabel(snapshot: ProviderBalanceSnapshot): string {
  if (snapshot.status === "error") return errorLabels[snapshot.errorCode ?? "network"];
  if (snapshot.status === "missing_key") return "Save an API key to check";
  if (snapshot.status === "available") return snapshot.kind === "key_allowance" ? "Not an account balance" : "Provider-reported credits";
  if (snapshot.kind === "key_allowance" && snapshot.checkedAt !== null) return "No key spending limit";
  return "Refresh to check balance";
}

function localDays(): readonly DayBucket[] {
  try { return listDays(); } catch { return []; }
}

/** Keep all displayed copy and links app-owned, including IPC failures. */
function safeSnapshot(providerId: string, value: ProviderBalanceSnapshot): ProviderBalanceSnapshot {
  const initial = initialProviderBalance(providerId);
  const checkedAt = typeof value?.checkedAt === "number" && Number.isFinite(new Date(value.checkedAt).getTime()) ? value.checkedAt : null;
  const failure = (): ProviderBalanceSnapshot => ({ ...initial, status: "error", checkedAt,
    errorCode: "invalid_response", message: errors.invalid_response });
  if (!value || value.providerId !== initial.providerId) return failure();
  if (value.status === "available") {
    if (!Array.isArray(value.balances) || value.balances.length === 0 || value.balances.length > 3 ||
      !value.balances.every(amount => amount && ["USD", "CNY", "DIEM"].includes(amount.currency) &&
        Number.isFinite(amount.available) && Math.abs(amount.available) <= 1e12 &&
        (amount.pool === undefined || amount.pool === "bundled"))) return failure();
    return { ...initial, status: "available", checkedAt, balances: value.balances, message: initial.note };
  }
  if (value.status === "missing_key") return { ...initial, status: "missing_key", checkedAt,
    message: "Save this provider's API key first. OAuth and managed credentials are not used for balance checks." };
  if (value.status === "error") {
    const code = value.errorCode && Object.hasOwn(errors, value.errorCode) ? value.errorCode : "network";
    return { ...initial, status: "error", checkedAt, errorCode: code, message: errors[code] };
  }
  if (value.status === "unavailable") return { ...initial, checkedAt,
    message: initial.kind === "key_allowance" && checkedAt !== null
      ? "This key has no spending limit. Its account credit balance is not exposed by this endpoint."
      : initial.message };
  return failure();
}

export function ProviderSpendPanel({ providerId, warningUsd, onWarningChange, credentialRevision }: {
  readonly providerId: string;
  readonly warningUsd?: number;
  readonly onWarningChange: (amount: number | null) => void;
  readonly credentialRevision: string;
}): ReactNode {
  const identity = JSON.stringify([providerId, credentialRevision]);
  const identityRef = useRef(identity);
  identityRef.current = identity;
  const requestRef = useRef(0);
  const pendingRef = useRef(false);
  const mountedRef = useRef(false);
  const inputId = useId(), noteId = useId(), localNoteId = useId();
  const initial = initialProviderBalance(providerId);
  const [reading, setReading] = useState({ identity, snapshot: initial, pending: false });
  const [days, setDays] = useState(localDays);
  const [draft, setDraft] = useState(warningUsd === undefined ? "" : String(warningUsd));
  const [inputError, setInputError] = useState(false);
  const [linkError, setLinkError] = useState(false);

  useEffect(() => {
    mountedRef.current = true;
    requestRef.current += 1;
    pendingRef.current = false;
    setReading({ identity, snapshot: initialProviderBalance(providerId), pending: false });
    setLinkError(false);
    return () => { mountedRef.current = false; requestRef.current += 1; };
  }, [identity, providerId]);
  useEffect(() => { setDraft(warningUsd === undefined ? "" : String(warningUsd)); setInputError(false); }, [providerId, warningUsd]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const refreshLocal = (): void => {
      setDays(localDays());
      clearTimeout(timer);
      const now = new Date();
      const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
      timer = setTimeout(refreshLocal, midnight.getTime() - now.getTime() + 100);
    };
    refreshLocal();
    const onStorage = (event: StorageEvent): void => {
      if (event.key === null || event.key.startsWith("agenc-desktop:usage-day:")) refreshLocal();
    };
    window.addEventListener(USAGE_LOCAL_CHANGED_EVENT, refreshLocal);
    window.addEventListener("storage", onStorage);
    window.addEventListener("focus", refreshLocal);
    return () => { clearTimeout(timer); window.removeEventListener(USAGE_LOCAL_CHANGED_EVENT, refreshLocal);
      window.removeEventListener("storage", onStorage); window.removeEventListener("focus", refreshLocal); };
  }, []);

  const snapshot = reading.identity === identity ? reading.snapshot : initial;
  const pending = reading.identity === identity && reading.pending;
  const spend = monthlyProviderSpend(days, providerId, warningUsd);
  const warning = parseProviderSpendWarning(warningUsd);
  const localLabel = `This device · ${!spend.hasRecordedUsage ? "no recorded costs" : spend.incomplete ? "partial" : "estimate"}`;
  const localDetails = `Recorded costs for ${spend.month}. Includes API key and OAuth usage on this device. Not an invoice or account balance. ${
    !spend.hasRecordedUsage ? "No provider-attributed usage recorded here this month."
      : spend.incomplete ? "Partial subtotal: some costs or provider attribution are unavailable."
      : "Only activity recorded by this app is included."} Earlier activity and other devices may be missing.`;
  const warningDetails = inputError
    ? "Enter a positive USD amount, or leave it empty to turn the warning off."
    : `${warning === null ? "Warning off." : `Warn at USD ${warning.toLocaleString()}.`} ${spend.warningReached ? "Warning reached; tasks continue. " : ""}Warnings never block tasks or enforce provider billing limits.`;
  const refresh = async (): Promise<void> => {
    if (pendingRef.current || !initial.refreshSupported) return;
    pendingRef.current = true;
    const request = ++requestRef.current;
    setReading({ identity, snapshot, pending: true });
    try {
      const response = await window.agenc.providerBalance(providerId);
      if (mountedRef.current && requestRef.current === request && identityRef.current === identity) {
        pendingRef.current = false;
        setReading({ identity, snapshot: safeSnapshot(providerId, response), pending: false });
      }
    } catch {
      if (mountedRef.current && requestRef.current === request && identityRef.current === identity) {
        pendingRef.current = false;
        setReading({ identity, snapshot: { ...initial, status: "error", errorCode: "network", message: errors.network }, pending: false });
      }
    }
  };
  const openBilling = async (): Promise<void> => {
    if (!initial.billingUrl) return;
    setLinkError(false);
    try { await window.agenc.openExternal(initial.billingUrl); }
    catch { if (mountedRef.current && identityRef.current === identity) setLinkError(true); }
  };
  return <section className="provider-spend-panel" aria-label={initial.refreshSupported ? "Funds and local spending" : "Local spending"}>
    {initial.refreshSupported && <div className="provider-spend-block provider-balance-block">
      <header><h4>{initial.kind === "key_allowance" ? "API-key allowance" : "Provider balance"}</h4>
        <button type="button" className="provider-spend-action" onClick={() => { void refresh(); }} disabled={pending}>
          {pending ? "Checking…" : "Refresh balance"}</button></header>
      {snapshot.status === "available" && <div className="provider-balance-amounts">{snapshot.balances.map((amount, index) =>
        <strong key={`${amount.currency}-${index}`}>{amount.currency} {amount.available.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })}{amount.pool === "bundled" ? " bundled" : ""}</strong>)}</div>}
      <p className={snapshot.status === "error" ? "provider-spend-error" : "provider-spend-note"} role={snapshot.status === "error" ? "status" : undefined}
        title={snapshot.message} aria-label={snapshot.message}>{balanceLabel(snapshot)}</p>
      <div className="provider-balance-meta">
        {snapshot.checkedAt !== null && <time title={`Checked ${new Date(snapshot.checkedAt).toLocaleString()}`} dateTime={new Date(snapshot.checkedAt).toISOString()}>Checked {new Date(snapshot.checkedAt).toLocaleString()}</time>}
        {initial.billingUrl && <button type="button" className="provider-spend-action" onClick={() => { void openBilling(); }}>Open billing</button>}
      </div>
      {linkError && <p className="provider-spend-error" role="status" title="The billing page could not be opened. Try again.">Could not open billing · try again</p>}
    </div>}
    <div className="provider-spend-block provider-local-spend">
      {spend.knownCostUsd !== null && <><header>
        <h4 title={`Local spend · ${spend.month}`}>Local spend <span className="provider-spend-month">{spend.month}</span></h4>
        <div className="provider-local-amount" title={localLabel}>
          <span className="provider-spend-quality">{spend.incomplete ? "Partial" : "Estimate"}</span>
          <strong aria-describedby={localNoteId}>USD {spend.knownCostUsd.toFixed(2)}</strong>
        </div>
      </header>
      <span id={localNoteId} className="provider-spend-sr-only">{localDetails}</span></>}
      <form onSubmit={event => { event.preventDefault(); const amount = parseProviderSpendWarning(draft);
        if (draft.trim() !== "" && amount === null) { setInputError(true); return; }
        setInputError(false); onWarningChange(amount); }}>
        <label htmlFor={inputId} className={spend.warningReached ? "provider-spend-warning" : undefined}
          title={spend.warningReached ? "Monthly warning reached. Advisory only; tasks continue." : "Optional monthly warning. Advisory only; tasks continue."}>
          <span role={spend.warningReached ? "status" : undefined}>{spend.warningReached ? "Warning reached" : "Monthly warning"}</span>
        </label>
        <div className="provider-warning-controls">
          <div className="provider-warning-field"><span aria-hidden="true">USD</span><input id={inputId} inputMode="decimal" autoComplete="off" placeholder="Off"
            value={draft} aria-label="Monthly warning in USD" aria-invalid={inputError} aria-describedby={noteId}
            onChange={event => { setDraft(event.target.value); setInputError(false); }} /></div>
          <button type="submit" className="provider-spend-action">Save</button>
          {warning !== null && <button type="button" className="provider-spend-action" aria-label="Turn off monthly warning"
            title="Turn off monthly warning"
            onClick={() => { setDraft(""); setInputError(false); onWarningChange(null); }}>Off</button>}
        </div>
        <span id={noteId} className="provider-spend-sr-only">{warningDetails}</span>
        {inputError && <p className="provider-spend-error" role="alert" title={warningDetails}>Use a positive amount, or clear to disable</p>}
      </form>
    </div>
  </section>;
}
