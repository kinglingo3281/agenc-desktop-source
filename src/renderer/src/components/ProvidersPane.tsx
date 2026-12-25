/**
 * The Providers pane, rebuilt around one idea: pick who you want from a
 * list and connect the way that provider actually works — sign in with
 * the account you already have (X), paste an API key, or point
 * at the local server that is already running. One row per provider, one
 * primary action per row, connected state at a glance.
 */

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";

import type {
  GrokOauthProgress,
  LocalModelDetail,
  ProviderStatusEntry,
} from "../../../shared/types.js";
import type { LockedProviderKeys } from "../../../shared/market.js";
import type { WithheldProviderKey } from "../../../shared/withheldProviderKey.js";
import type { VeniceKeyAdoption } from "../../../shared/veniceProvider.js";
import { PROVIDER_CATALOG, type ProviderMeta } from "../providerCatalog.js";
import { veniceKeyOffer } from "../veniceKeyOffer.js";
import { describeProbeError } from "../probeErrorText.js";
import { cleanIpcError } from "../settingsData.js";
import { ModelPickerDialog, type PickerModel } from "./ModelPickerDialog.js";
import { modelsForProvider } from "../modelCatalog.js";
import { onLiveModelsStale } from "../liveModelCache.js";
import {
  modelsForPicker,
  providerHasAuthoritativeModelDiscovery,
} from "../modelPickerModels.js";
import {
  providerModelDiscoveryPolicy,
  providerProbeCredentialRevision,
} from "../providerModelDiscovery.js";
import { GrokOauthProgressNotice } from "./GrokOauthProgress.js";
import { useProviderAuth } from "../useProviderAuth.js";
import { isSelectableAuthProvider, type SelectableAuthProvider } from "../../../shared/providerAuth.js";
import { LockedKeyNotice } from "./LockedKeyNotice.js";
import { ProviderSpendPanel } from "./ProviderSpendPanel.js";
import { ProviderCardDisclosure } from "./ProviderCardDisclosure.js";
import { ProviderRetentionLine } from "./ProviderRetentionLine.js";
import { SubagentLimitLine } from "./SubagentLimitLine.js";
import type { SubagentLimits } from "../subagentLimits.js";
import { ProviderKeyNotice } from "./ProviderKeyNotice.js";
import { SETTING_NOTE, settingAttrs, settingRows, useSettingReveal, type SettingRow } from "../settingsSearch.js";
import "./provider-connections.css";

/** The pane's own rows, for the settings search (settingsSearch.ts). */
export const PROVIDER_PANE_ROWS = settingRows("providers", {
  keys: { name: "API keys", desc: "Add a key or sign in for a provider.", also: ["key", "token", "sign in", "credentials"] },
});

/** One row per provider card, from the catalog that draws them. */
export const PROVIDER_CARD_ROWS = settingRows("providers", Object.fromEntries(
  PROVIDER_CATALOG.map((meta) => [
    `provider-${meta.id}`,
    {
      name: meta.name,
      // The key's name too, so "openai key" finds OpenAI.
      desc: meta.envVar === undefined ? meta.blurb : `${meta.blurb} ${meta.envVar}`,
      ...(meta.kind === "local" ? { also: ["local models"] } : {}),
    },
  ]),
));

function providerRow(meta: ProviderMeta): SettingRow | undefined {
  return PROVIDER_CARD_ROWS[`provider-${meta.id}`];
}

export interface ProvidersPaneApi {
  /** Daemon `providers --json` entries; null while loading. */
  readonly entries: readonly ProviderStatusEntry[] | null;
  readonly error: string | null;
  /** Env vars with a key stored (encrypted) by the app. */
  readonly storedKeys: readonly string[];
  /** Provider keys new sessions do not get, and why. */
  readonly withheldKeys?: readonly WithheldProviderKey[];
  /** Saved keys that do not open now, by name. */
  readonly lockedKeys?: LockedProviderKeys;
  /** Some opened again: read them again, and say which still do not. */
  readonly onKeysOpened?: () => Promise<readonly string[]>;
  /** Opens the app's secret modal for that env var. */
  readonly onSetKey: (provider: string, envVar: string) => void;
  readonly onDeleteKey: (envVar: string) => Promise<void> | void;
  /** xAI OAuth (existing bridge flow). */
  readonly grokAccount: string | null;
  readonly grokBusy: boolean;
  readonly grokError: string | null;
  readonly grokProgress: GrokOauthProgress | null;
  readonly onGrokSignIn: () => void;
  readonly onGrokSignOut: () => void;
  /** OpenAI account sign-in (ChatGPT), when the bridge supports it. */
  readonly openaiAccount: string | null;
  readonly openaiBusy: boolean;
  readonly openaiError: string | null;
  readonly openaiAuthMode: "chatgpt" | "apiKey" | null;
  readonly openaiAuthModeKnown: boolean;
  /** Changes after any stored provider credential is added/replaced/removed. */
  readonly credentialGeneration: number;
  readonly openaiCredentialGeneration: number;
  readonly onOpenaiSignIn: (() => void) | null;
  readonly onOpenaiSignOut: () => void;
  /** Cloud /v1/models with the stored key (main-process fetch). */
  readonly onProbeCloud: (
    provider: string,
    url: string,
    authEnvVar: string,
  ) => Promise<{
    readonly ok: boolean;
    readonly models: readonly string[];
    readonly error?: string;
    readonly details?: Readonly<Record<string, LocalModelDetail>>;
  }>;
  /** Local servers: probe the URL, list its models. */
  readonly onProbeLocal: (
    provider: string,
    url: string,
  ) => Promise<{ readonly ok: boolean; readonly models: readonly string[]; readonly error?: string }>;
  /** Persist a local server URL for that provider. */
  readonly onSaveLocalUrl: (provider: string, url: string) => Promise<void>;
  /** Saved endpoints, rather than the catalog's first-run defaults. */
  readonly localBaseUrls?: Readonly<Record<string, string>>;
  /** The Custom endpoint's current base URL (config). */
  readonly compatBaseUrl: string | null;
  /**
   * Copies the Custom endpoint's saved key to Venice AI, in main, where the
   * old Venice preset left it (main checks every condition again).
   */
  readonly onAdoptVeniceKey?: () => Promise<VeniceKeyAdoption>;
  /** Current default provider/model + setter (app settings). */
  readonly defaultProvider: string;
  readonly defaultModel: string;
  readonly onUseProvider: (provider: string, model: string) => void;
  readonly onAuthChanged?: (provider: SelectableAuthProvider) => Promise<void> | void;
  readonly spendWarnings?: Readonly<Record<string, number>>;
  readonly onSpendWarningChange?: (provider: string, amount: number | null) => void;
  /** Effort and speed of the sub-agents on each provider; null while loading or unreadable. */
  readonly subagentLimits?: SubagentLimits | null;
  /** The provider whose sub-agent limit is being saved. */
  readonly subagentLimitSaving?: string | null;
  readonly subagentLimitError?: { readonly provider: string; readonly message: string } | null;
  readonly onSubagentLimitChange?: (provider: string, field: "effort" | "speed", value: string) => void;
}

function StatusDot({
  state,
}: {
  readonly state: "connected" | "off" | "busy";
}): ReactNode {
  return <span className={`prov-dot ${state}`} />;
}

const normalizedUrl = (value: string): string => value.trim().replace(/\/+$/, "");
function validServerUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password;
  } catch { return false; }
}

const offersVeniceKey = (api: ProvidersPaneApi, providerId: string, entry: ProviderStatusEntry | undefined): boolean =>
  api.onAdoptVeniceKey !== undefined && veniceKeyOffer({ providerId, entry, storedKeys: api.storedKeys, withheldKeys: api.withheldKeys, compatBaseUrl: api.compatBaseUrl });

function ProviderRow({
  meta,
  entry,
  api,
}: {
  readonly meta: ProviderMeta;
  readonly entry: ProviderStatusEntry | undefined;
  readonly api: ProvidersPaneApi;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const detailId = useId();
  const disclosureTriggerRef = useRef<HTMLButtonElement>(null);
  // A provider the daemon reports that the catalog does not know has no row in the search.
  const searchRow = providerRow(meta);
  const configuredLocalUrl = api.localBaseUrls?.[meta.id] ??
    (meta.id === "openai-compatible" ? api.compatBaseUrl : null) ?? meta.localUrl ?? "";
  const [localUrl, setLocalUrl] = useState(configuredLocalUrl);
  const [savingUrl, setSavingUrl] = useState(false);
  const savingUrlRef = useRef(false);
  const [savedUrl, setSavedUrl] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [removingKey, setRemovingKey] = useState(false);
  const removingKeyRef = useRef(false);
  const [keyError, setKeyError] = useState<string | null>(null);
  const [probe, setProbe] = useState<{
    readonly ok: boolean;
    readonly models: readonly string[];
    readonly error?: string;
    readonly details?: Readonly<Record<string, LocalModelDetail>>;
  } | null>(null);
  // Bumped when a setting this card's listing depends on changes (OpenRouter's
  // zero data retention), so the card reads its models again.
  const [listingGeneration, setListingGeneration] = useState(0);
  useEffect(() => onLiveModelsStale((providerId) => {
    if (providerId === meta.id) setListingGeneration((generation) => generation + 1);
  }), [meta.id]);
  const [probing, setProbing] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [adoptingKey, setAdoptingKey] = useState(false);
  const adoptingKeyRef = useRef(false);
  const auth = useProviderAuth(isSelectableAuthProvider(meta.id) ? meta.id : null,
    `${api.credentialGeneration}:${api.openaiCredentialGeneration}:${api.grokAccount}:${api.openaiAccount}`,
    open || pickerOpen, api.onAuthChanged);
  const shownMethod = meta.oauth === undefined ? "api-key" : auth.method;
  const [openaiAuthMode, setOpenaiAuthMode] = useState<
    "chatgpt" | "apiKey" | null
  >(api.openaiAuthMode);
  const [openaiAuthModeKnown, setOpenaiAuthModeKnown] = useState(
    api.openaiAuthModeKnown,
  );
  const probeEpochRef = useRef(0);
  const probedCredentialRevisionRef = useRef("");
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      probeEpochRef.current += 1;
    };
  }, []);
  useEffect(() => {
    setOpenaiAuthMode(api.openaiAuthMode);
    setOpenaiAuthModeKnown(api.openaiAuthModeKnown);
  }, [api.openaiAuthMode, api.openaiAuthModeKnown]);
  useEffect(() => {
    setLocalUrl(configuredLocalUrl);
    setServerError(null);
  }, [configuredLocalUrl]);

  /*
   * Models load themselves: a cloud row with its key already stored lists
   * the provider's live models on mount, and again the moment a key is
   * saved; a local row probes its default server. No button required —
   * the dropdown is simply full when you open it.
   */
  const envVarForEffect = entry?.keyEnvVar ?? meta.envVar ??
    (meta.id === "openai-compatible" ? "OPENAI_COMPATIBLE_API_KEY" : undefined);
  const { grokOauthCatalog, allowByokProbe } =
    providerModelDiscoveryPolicy({
      providerId: meta.id,
      grokAccount: api.grokAccount,
      keyStatus: entry?.keyStatus,
      ...(auth.state !== null ? { effectiveAuthMode: auth.state.effectiveMode } : {}),
    });
  const cloudReady =
    (meta.oauth === undefined || (auth.state?.effectiveMode != null && !auth.loading && !auth.saving)) &&
    allowByokProbe &&
    meta.listModelsUrl !== undefined &&
    envVarForEffect !== undefined &&
    (entry?.usable === true ||
      api.storedKeys.includes(envVarForEffect));
  const localReady = meta.kind === "local" && validServerUrl(configuredLocalUrl);
  const credentialRevision = providerProbeCredentialRevision(
    meta.id,
    api.credentialGeneration,
    api.openaiCredentialGeneration,
  ) + `:${auth.state?.preference ?? "unknown"}:${auth.state?.effectiveMode ?? "unknown"}:${meta.kind === "local" ? configuredLocalUrl : ""}:${listingGeneration}`;
  useEffect(() => {
    if (!grokOauthCatalog) return;
    // A BYOK request may still be in flight when login finishes. Ignore its
    // result so an API-key 401 cannot replace the subscription catalog.
    probeEpochRef.current += 1;
    setProbe(null);
    setProbing(false);
  }, [grokOauthCatalog]);
  useEffect(() => {
    const credentialChanged =
      probedCredentialRevisionRef.current !== credentialRevision;
    if (!credentialChanged && (probe !== null || probing)) return;
    if (credentialChanged) {
      probedCredentialRevisionRef.current = credentialRevision;
      probeEpochRef.current += 1;
      setProbe(null);
      setProbing(false);
      if (meta.id === "openai") {
        setOpenaiAuthMode(api.openaiAuthMode);
        setOpenaiAuthModeKnown(api.openaiAuthModeKnown);
      }
    }
    if (!cloudReady && !localReady) return;
    const epoch = ++probeEpochRef.current;
    setProbing(true);
    const run = () => cloudReady
      ? api.onProbeCloud(meta.id, meta.listModelsUrl ?? "", envVarForEffect ?? "")
      : api.onProbeLocal(meta.id, configuredLocalUrl);
    void Promise.resolve().then(run)
      .then((result) => {
        if (mountedRef.current && epoch === probeEpochRef.current) {
          setProbe(result);
        }
      })
      .catch(() => {
        if (mountedRef.current && epoch === probeEpochRef.current) {
          setProbe({ ok: false, models: [], error: "Model discovery failed. Try again." });
        }
      })
      .finally(() => {
        if (mountedRef.current && epoch === probeEpochRef.current) {
          setProbing(false);
        }
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    cloudReady,
    localReady,
    credentialRevision,
  ]);

  useEffect(() => {
    if (meta.id !== "openai") return;
    if (!open && !pickerOpen && api.openaiAccount === null) return;
    let alive = true;
    void window.agenc
      .openaiAuthMode()
      .then((mode) => {
        if (alive) {
          setOpenaiAuthMode(mode);
          setOpenaiAuthModeKnown(true);
        }
      })
      .catch(() => {
        if (alive) setOpenaiAuthModeKnown(false);
      });
    return () => {
      alive = false;
    };
  }, [
    api.openaiAccount,
    api.openaiCredentialGeneration,
    meta.id,
    open,
    pickerOpen,
  ]);

  // Catalog metadata keeps Add key available while Desktop and Core are
  // being upgraded independently. Once Core reports the provider, its
  // env-var name remains authoritative.
  const envVar = envVarForEffect;
  const stored = envVar !== undefined && api.storedKeys.includes(envVar);
  // OpenAI has no sign-in here, but Core reports its key mode the same way:
  // an old ChatGPT sign-in must not show the card as connected.
  const usable = (meta.oauth !== undefined || meta.keyOnlyNote !== undefined) && auth.state !== null
    ? auth.state.effectiveMode !== null : entry?.usable === true;
  const isDefault = api.defaultProvider === meta.id;
  const oauthAccount =
    meta.oauth?.flow === "grok"
      ? api.grokAccount
      : meta.oauth?.flow === "openai"
        ? api.openaiAccount
        : null;
  const oauthBusy =
    meta.oauth?.flow === "grok"
      ? api.grokBusy
      : meta.oauth?.flow === "openai"
        ? api.openaiBusy
        : false;
  const oauthError =
    meta.oauth?.flow === "grok"
      ? api.grokError
      : meta.oauth?.flow === "openai"
        ? api.openaiError
        : null;
  const oauthSignedIn = auth.state?.available.oauth ?? (oauthAccount !== null || grokOauthCatalog);
  const oauthActive = auth.state !== null ? auth.state.effectiveMode === "oauth" : oauthSignedIn;
  const selectedAvailable = shownMethod === "oauth" ? auth.state?.available.oauth === true : auth.state?.available.apiKey === true;
  const selectedActive = auth.state !== null && auth.state.preference === shownMethod && auth.state.effectiveMode === shownMethod;

  const state: "connected" | "off" | "busy" = oauthBusy
    ? "busy"
    : usable || oauthActive
      ? "connected"
      : "off";

  const effectiveOpenaiMode = auth.state !== null
    ? auth.state.effectiveMode === "oauth" ? "chatgpt" : auth.state.effectiveMode === "api-key" ? "apiKey" : null
    : openaiAuthMode;
  const models =
    meta.id === "openai" && !openaiAuthModeKnown && auth.state === null
      ? []
      : modelsForProvider(meta.id, {
          chatgptOnly: meta.id === "openai" && effectiveOpenaiMode === "chatgpt",
        });
  const localModels =
    !grokOauthCatalog && probe?.ok === true ? probe.models : [];
  // The picker merges the curated catalog with the provider's live list;
  // live ids the catalog does not know are tagged as such.
  const pickerModels: readonly PickerModel[] = modelsForPicker({
    providerId: meta.id,
    curated: models.map((entry) => ({
      id: entry.model,
      label: entry.label,
      contextWindow: entry.contextWindow,
    })),
    discovered: localModels,
    ...(probe?.ok === true && probe.details !== undefined ? { discoveredDetails: probe.details } : {}),
    discoveryCurrent: !grokOauthCatalog && probe?.ok === true,
  });

  const applyProbe = async (
    request: () => Promise<{
      readonly ok: boolean;
      readonly models: readonly string[];
      readonly error?: string;
      readonly details?: Readonly<Record<string, LocalModelDetail>>;
    }>,
    clear = false,
  ): Promise<void> => {
    const epoch = ++probeEpochRef.current;
    setProbing(true);
    if (clear) setProbe(null);
    if (meta.id === "openai") {
      setOpenaiAuthModeKnown(false);
      try {
        const mode = await window.agenc.openaiAuthMode();
        if (mountedRef.current && epoch === probeEpochRef.current) {
          setOpenaiAuthMode(mode);
          setOpenaiAuthModeKnown(true);
        }
      } catch {
        if (mountedRef.current && epoch === probeEpochRef.current) {
          setOpenaiAuthMode(null);
          setOpenaiAuthModeKnown(false);
        }
      }
    }
    try {
      if (!mountedRef.current || epoch !== probeEpochRef.current) return;
      const result = await request();
      if (mountedRef.current && epoch === probeEpochRef.current) setProbe(result);
    } catch {
      if (mountedRef.current && epoch === probeEpochRef.current) {
        setProbe({ ok: false, models: [], error: "Model discovery failed. Try again." });
      }
    } finally {
      if (mountedRef.current && epoch === probeEpochRef.current) setProbing(false);
    }
  };

  const runProbe = async (): Promise<void> => {
    setServerError(null);
    if (!validServerUrl(localUrl)) {
      setServerError("Use an HTTP or HTTPS URL without credentials.");
      return;
    }
    await applyProbe(() => api.onProbeLocal(meta.id, normalizedUrl(localUrl)), true);
  };

  const saveServer = async (url: string): Promise<void> => {
    if (savingUrlRef.current) return;
    savingUrlRef.current = true;
    setSavingUrl(true);
    setServerError(null);
    try {
      await api.onSaveLocalUrl(meta.id, normalizedUrl(url));
      if (mountedRef.current) setSavedUrl(normalizedUrl(url));
    } catch {
      if (mountedRef.current) setServerError("Could not save the server. Try again.");
    } finally {
      savingUrlRef.current = false;
      if (mountedRef.current) setSavingUrl(false);
    }
  };
  const removeKey = async (key: string): Promise<void> => {
    if (removingKeyRef.current) return;
    removingKeyRef.current = true;
    setRemovingKey(true);
    setKeyError(null);
    try { await api.onDeleteKey(key); }
    catch (error) {
      // The key store's own sentence says what to do first (a keyring that is closed or not there).
      const said = cleanIpcError(error);
      if (mountedRef.current) setKeyError(said.endsWith("then remove the key again.") ? said : "Could not remove the key. Try again.");
    }
    finally {
      removingKeyRef.current = false;
      if (mountedRef.current) setRemovingKey(false);
    }
  };
  const adoptVeniceKey = async (): Promise<void> => {
    if (adoptingKeyRef.current || api.onAdoptVeniceKey === undefined) return;
    adoptingKeyRef.current = true;
    setAdoptingKey(true);
    setKeyError(null);
    try {
      const result = await api.onAdoptVeniceKey();
      if (!result.ok && mountedRef.current) setKeyError(result.error);
    } catch {
      if (mountedRef.current) setKeyError("Could not copy the key. Try again.");
    } finally {
      adoptingKeyRef.current = false;
      if (mountedRef.current) setAdoptingKey(false);
    }
  };
  const connectionBusy = auth.saving || oauthBusy || removingKey || adoptingKey;
  // The old Venice preset left its key in the Custom endpoint's slot. While
  // that endpoint still points to Venice, offer the same key here.
  const offerVeniceKey = offersVeniceKey(api, meta.id, entry);
  const spendProvider = meta.id;
  const localEndpointCurrent = meta.kind !== "local" || normalizedUrl(localUrl) === normalizedUrl(configuredLocalUrl) || normalizedUrl(localUrl) === savedUrl;
  const authVerified = meta.oauth === undefined || auth.state?.effectiveMode != null;
  const canPickModels = authVerified && localEndpointCurrent && (usable || oauthActive || stored || localModels.length > 0);

  const activationHint = selectedActive ? "Active for new sessions" : !selectedAvailable && !auth.loading
    ? shownMethod === "oauth" ? "Sign in first" : "Add a key first"
    : "Applies to new sessions";
  const activationControl = meta.oauth !== undefined && shownMethod !== null && (
    <div className="prov-activate">
      <button className={selectedActive ? "btn-secondary" : "btn-primary"}
        title={`${activationHint}. Existing sessions keep their connection. Saved credentials are kept when switching.`}
        disabled={selectedActive || !selectedAvailable || auth.loading || connectionBusy}
        onClick={() => void auth.apply()}>{auth.saving ? "Applying…" : selectedActive ? "Active"
          : shownMethod === "oauth" ? "Use account" : "Use API key"}</button>
    </div>
  );

  return (
    <div className={`prov-row-wrap prov-card${meta.kind === "cloud" && meta.oauth === undefined ? " prov-card-api-only" : ""}${open ? " open" : ""}`} data-provider={meta.id}
      {...(searchRow === undefined ? SETTING_NOTE : settingAttrs(searchRow))}>
      <button ref={disclosureTriggerRef} className="prov-row" aria-expanded={open} aria-controls={detailId} onClick={() => setOpen((value) => !value)}>
        <StatusDot state={state} />
        <span className="prov-name">{meta.name}</span>
        <span className="prov-sep" />
        <span className="prov-blurb" title={meta.blurb}>{meta.blurb}</span>
        <span className="spacer" />
        {isDefault && <span className="prov-default-chip">default</span>}
        {state === "connected" && !isDefault && (
          <span className="prov-ok-chip">connected</span>
        )}
        {state !== "connected" && !open && (
          <span
            className={`prov-quick${oauthBusy ? " disabled" : ""}`}
            role="button"
            aria-disabled={oauthBusy}
            onClick={(event) => {
              event.stopPropagation();
              if (oauthBusy) return;
              if (meta.oauth?.flow === "grok") {
                setOpen(true);
              } else if (meta.oauth?.flow === "openai") {
                setOpen(true);
              } else if (meta.kind === "local") setOpen(true);
              else if (envVar !== undefined) api.onSetKey(meta.id, envVar);
              else setOpen(true);
            }}
          >
            {oauthBusy
              ? "Signing in…"
              : meta.oauth !== undefined
                ? "Choose connection"
                : meta.kind === "local"
                  ? "Detect"
                  : envVar !== undefined
                    ? "Add key"
                    : "Open"}
          </span>
        )}
        <svg
          viewBox="0 0 16 16"
          width="11"
          height="11"
          className="prov-caret"
          style={{ transform: open ? "rotate(180deg)" : "none" }}
        >
          <path
            d="m4.5 6.5 3.5 3.5 3.5-3.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
      <ProviderCardDisclosure open={open} id={detailId} triggerRef={disclosureTriggerRef}>
          {meta.oauth !== undefined && (
            <section className="prov-connection" aria-label={`${meta.name} connection method`}>
              <div className="prov-section-heading"><span>Connection method</span>
                <span className="prov-connection-current" role="status">{auth.loading ? "Checking…" : auth.state?.effectiveMode
                  ? `Using ${auth.state.effectiveMode === "oauth" ? "account" : "API key"}${auth.state.preference === "auto" ? " (automatic)" : ""}`
                  : auth.error ? "Connection unverified" : "Not connected"}</span>
              </div>
              <div className="prov-methods" role="group" aria-label="Choose how to connect">
                <button type="button" className={`prov-method${shownMethod === "oauth" ? " selected" : ""}`}
                  title={meta.oauth.flow === "grok" ? "Your X subscription" : "Your ChatGPT account"}
                  aria-pressed={shownMethod === "oauth"} disabled={connectionBusy} onClick={() => auth.select("oauth")}>
                  <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="5" r="2.5"/><path d="M3 14v-1.5a5 5 0 0 1 10 0V14"/></svg>
                  <span><strong>Account · OAuth</strong></span>
                  <span className="prov-method-radio" aria-hidden="true" />
                </button>
                <button type="button" className={`prov-method${shownMethod === "api-key" ? " selected" : ""}`}
                  title="Provider API billing"
                  aria-pressed={shownMethod === "api-key"} disabled={connectionBusy} onClick={() => auth.select("api-key")}>
                  <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="5" cy="6" r="3"/><path d="m7.3 8 5 5H15v-2h-2V9h-2L8 6"/></svg>
                  <span><strong>API key</strong></span>
                  <span className="prov-method-radio" aria-hidden="true" />
                </button>
              </div>
              {auth.error !== null && <div className="prov-auth-error" role="alert"><span title={auth.error}>{auth.error}</span>
                <button className="btn-secondary" disabled={auth.loading || auth.saving} onClick={auth.refresh}>Retry</button></div>}
            </section>
          )}
          {meta.oauth !== undefined && shownMethod === "oauth" && (
            <div className="prov-line prov-oauth-line">
              <div className="prov-line-text">
                <div className="prov-line-title" title={oauthSignedIn ? `Signed in as ${oauthAccount ?? `${meta.name} account`}` : meta.oauth.label}>
                  {oauthSignedIn
                    ? `Signed in as ${oauthAccount ?? `${meta.name} account`}`
                    : meta.oauth.label}
                </div>
              </div>
              {oauthSignedIn ? (
                <button
                  className="btn-secondary"
                  disabled={connectionBusy}
                  onClick={
                    meta.oauth.flow === "grok"
                      ? api.onGrokSignOut
                      : api.onOpenaiSignOut
                  }
                >
                  Sign out
                </button>
              ) : (
                <button
                  className="btn-primary"
                  disabled={
                    connectionBusy ||
                    (meta.oauth.flow === "openai" && api.onOpenaiSignIn === null)
                  }
                  onClick={() => {
                    if (meta.oauth?.flow === "grok") api.onGrokSignIn();
                    else api.onOpenaiSignIn?.();
                  }}
                >
                  {oauthBusy
                    ? "Signing in…"
                    : meta.oauth.flow === "openai" && api.onOpenaiSignIn === null
                      ? "Unavailable"
                      : "Sign in"}
                </button>
              )}
              {activationControl}
            </div>
          )}
          {shownMethod === "oauth" && oauthError !== null && (
            <div className="prov-line prov-error" title={oauthError}>{oauthError}</div>
          )}
          {shownMethod === "oauth" && meta.oauth?.flow === "grok" && api.grokProgress !== null && (
            <GrokOauthProgressNotice
              progress={api.grokProgress}
              className="prov-line grok-oauth-progress"
            />
          )}

          {/* API key path (every cloud provider has one). */}
          {shownMethod === "api-key" && (meta.kind !== "local" || meta.id === "openai-compatible") && envVar !== undefined && (
            <div className="prov-line prov-key-line">
              <div className="prov-line-text">
                <div className="prov-line-title" title={envVar}>API key</div>
                {stored && <div className="prov-line-desc" title="Stored encrypted in the app">Saved</div>}
                {meta.keyOnlyNote !== undefined && <div className="prov-line-desc prov-key-only-note" title={meta.keyOnlyNote}>{meta.keyOnlyNote}</div>}
              </div>
              {stored && (
                <button
                  className="prov-remove-key"
                  title="Forget this key"
                  disabled={connectionBusy}
                  onClick={() => void removeKey(envVar)}
                >
                  Remove
                </button>
              )}
              <button
                className={stored || auth.state?.available.apiKey ? "btn-secondary" : "btn-primary"}
                disabled={connectionBusy}
                onClick={() => api.onSetKey(meta.id, envVar)}
              >
                {stored || auth.state?.available.apiKey || (meta.oauth === undefined && meta.kind === "cloud" && usable) ? "Update key" : "Add key"}
              </button>
              {activationControl}
            </div>
          )}

          {offerVeniceKey && (
            <div className="prov-line prov-key-offer">
              <div className="prov-line-text">
                <div className="prov-line-title">Key from the Custom endpoint</div>
                <div className="prov-line-desc"
                  title="The Custom endpoint points to Venice with a saved key. Using it here copies it to Venice AI. The Custom endpoint keeps its key.">
                  The Custom endpoint uses Venice with a saved key.
                </div>
              </div>
              <button
                className="btn-secondary"
                disabled={connectionBusy}
                onClick={() => void adoptVeniceKey()}
              >
                {adoptingKey ? "Copying…" : "Use that key"}
              </button>
            </div>
          )}
          {shownMethod === "api-key" &&
            api.withheldKeys?.filter(entry => entry.providers.includes(meta.id))
              .map(entry => <ProviderKeyNotice key={`${entry.key}:${entry.reason}`} entry={entry} />)}
          {shownMethod === "api-key" && envVar !== undefined && api.lockedKeys?.names.includes(envVar) &&
            <LockedKeyNotice name={envVar} locked={api.lockedKeys} onOpened={async () => await api.onKeysOpened?.() ?? []} />}
          {keyError !== null && <div className="prov-line prov-error" role="alert" title={keyError}>{keyError}</div>}
          {serverError !== null && <div className="prov-line prov-error" role="alert" title={serverError}>{serverError}</div>}

          {/* API usage stays separate from the model picker. */}
          {shownMethod === "api-key" && envVar !== undefined && (
            <ProviderSpendPanel providerId={spendProvider}
              credentialRevision={credentialRevision}
              {...(api.spendWarnings?.[spendProvider] !== undefined ? { warningUsd: api.spendWarnings[spendProvider] } : {})}
              onWarningChange={amount => api.onSpendWarningChange?.(spendProvider, amount)} />
          )}
          {meta.kind === "local" && (
            <>
              <div className="prov-line">
                <div className="prov-line-text">
                  <div className="prov-line-title">Server</div>
                </div>
                <input
                  className="prov-url"
                  type="text"
                  aria-label={`${meta.name} server URL`}
                  value={localUrl}
                  disabled={savingUrl}
                  onChange={(event) => {
                    setLocalUrl(event.target.value);
                    probeEpochRef.current += 1;
                    setProbe(null);
                    setProbing(false);
                    setSavedUrl(null);
                    setServerError(null);
                  }}
                  spellCheck={false}
                />
                <button
                  className="btn-primary"
                  disabled={probing || savingUrl}
                  onClick={() => void runProbe()}
                >
                  {probing ? "Checking…" : "Detect"}
                </button>
              </div>
              {probe !== null && !probe.ok && (
                <div className="prov-line prov-error" role="alert" title={describeProbeError(probe.error, "local")}>
                  {describeProbeError(probe.error, "local")}
                </div>
              )}
              {probe?.ok === true && (
                <div className="prov-line">
                  <div className="prov-line-text">
                    <div className="prov-line-title">
                      {savedUrl === normalizedUrl(localUrl) ? "Server saved" : "Server connected"}
                    </div>
                  </div>
                  <button
                    className="btn-secondary"
                    disabled={savingUrl || probing || savedUrl === normalizedUrl(localUrl)}
                    onClick={() => void saveServer(localUrl)}
                  >
                    {savingUrl ? "Saving…" : "Save server"}
                  </button>
                </div>
              )}
            </>
          )}

          {/* OAuth stays on the curated subscription catalog. BYOK clouds
              can ask their own /v1/models endpoint for the larger live list
              (NVIDIA NIM, OpenRouter…). */}
          <div className="prov-section-heading prov-models-heading prov-models-line">
            <span className="prov-model-label">Models</span>
            {canPickModels && (
              <button
                className="prov-model-btn"
                title={isDefault && api.defaultModel.length > 0 ? api.defaultModel : "Choose a model for new sessions"}
                disabled={connectionBusy || (meta.oauth !== undefined && auth.loading)}
                onClick={() => setPickerOpen(true)}
              >
                <span>{isDefault && api.defaultModel.length > 0
                  ? api.defaultModel
                  : "Choose a model"}</span>
                <svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true">
                  <path
                    d="m4.5 6.5 3.5 3.5 3.5-3.5"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
            )}
            <span className="prov-model-count">{probing ? "Loading…" : `${pickerModels.length} model${pickerModels.length === 1 ? "" : "s"}`}</span>
          </div>
          {!grokOauthCatalog &&
            probe !== null &&
            !probe.ok &&
            meta.listModelsUrl !== undefined && (
              <div className="prov-line prov-error" role="alert" title={describeProbeError(probe.error, "cloud")}>
                {describeProbeError(probe.error, "cloud")}
              </div>
            )}

          {/* What the provider does with prompts, and the one switch that
              exists for it (OpenRouter). Last on the card, after the rows
              that act on the connection, and stated for every provider so
              the answer is on the card rather than assumed. */}
          {state === "connected" && api.subagentLimits != null && api.onSubagentLimitChange !== undefined && (
            <SubagentLimitLine
              provider={meta.id}
              providerName={meta.name}
              limit={api.subagentLimits[meta.id] ?? {}}
              saving={api.subagentLimitSaving === meta.id}
              error={api.subagentLimitError?.provider === meta.id ? api.subagentLimitError.message : null}
              onChange={(field, value) => api.onSubagentLimitChange?.(meta.id, field, value)}
            />
          )}
          <ProviderRetentionLine meta={meta} connected={state === "connected"} />

      {open && pickerOpen && canPickModels && (
        <ModelPickerDialog
          providerId={meta.id}
          providerName={meta.name}
          models={pickerModels}
          allowCustom={!providerHasAuthoritativeModelDiscovery(meta.id)}
          current={isDefault ? api.defaultModel : ""}
          refreshing={!grokOauthCatalog && probing}
          {...(allowByokProbe &&
            meta.listModelsUrl !== undefined &&
            envVar !== undefined
            ? {
                onRefresh: () =>
                  void applyProbe(() =>
                    api.onProbeCloud(
                      meta.id,
                      meta.listModelsUrl ?? "",
                      envVar,
                    ),
                  ),
              }
            : meta.kind === "local"
                ? {
                    onRefresh: () =>
                      void applyProbe(() =>
                        api.onProbeLocal(meta.id, localUrl),
                      ),
                  }
                : {})}
          onPick={(model) => api.onUseProvider(meta.id, model)}
          onClose={() => setPickerOpen(false)}
        />
      )}
      </ProviderCardDisclosure>
    </div>
  );
}

function ProviderGroup({
  label,
  metas,
  visibleCount,
  searching,
  byId,
  api,
}: {
  readonly label: string;
  readonly metas: readonly ProviderMeta[];
  readonly visibleCount: number;
  readonly searching: boolean;
  readonly byId: ReadonlyMap<string, ProviderStatusEntry>;
  readonly api: ProvidersPaneApi;
}): ReactNode {
  const [expanded, setExpanded] = useState(false);
  // The settings search opens the list on a provider it would hide.
  const reveal = useSettingReveal();
  const revealing = reveal !== null && metas.some((meta) => providerRow(meta)?.key === reveal.key);
  useEffect(() => {
    if (revealing) setExpanded(true);
  }, [revealing, reveal]);
  if (metas.length === 0) return null;
  // A search shows every match: collapsing filtered results hides the
  // thing the person just typed to find.
  const open = expanded || searching || revealing;
  const shown = open ? metas : metas.slice(0, visibleCount);
  const hidden = metas.length - shown.length;
  return (
    <>
      <div className="settings-group-label prov-group-head">
        {label}
        {!searching && metas.length > visibleCount && (
          <button
            className="prov-more"
            aria-expanded={open}
            onClick={() => setExpanded((value) => !value)}
          >
            <svg
              viewBox="0 0 16 16"
              width="10"
              height="10"
              style={{ transform: open ? "rotate(180deg)" : "none" }}
            >
              <path
                d="m4.5 6.5 3.5 3.5 3.5-3.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            {open ? "show less" : `show ${hidden} more`}
          </button>
        )}
      </div>
      <div className="prov-list">
        {shown.map((meta, index) => (
          <div
            key={meta.id}
            className="prov-reveal"
            style={
              !searching && index >= visibleCount
                ? { animationDelay: `${(index - visibleCount) * 22}ms` }
                : undefined
            }
          >
            <ProviderRow
              meta={meta}
              entry={byId.get(meta.id)}
              api={api}
            />
          </div>
        ))}
      </div>
    </>
  );
}

export function ProvidersPane({ api }: { readonly api: ProvidersPaneApi }): ReactNode {
  const [query, setQuery] = useState("");
  const resultsRef = useRef<HTMLDivElement>(null);
  const [searchMinHeight, setSearchMinHeight] = useState<number | undefined>();
  const byId = useMemo(
    () => new Map((api.entries ?? []).map((entry) => [entry.provider, entry])),
    [api.entries],
  );
  const known = new Set(PROVIDER_CATALOG.map((meta) => meta.id));
  // Anything the daemon reports that the catalog does not know still shows,
  // plainly, at the end — the list never hides a working provider.
  const extras = (api.entries ?? [])
    .filter((entry) => !known.has(entry.provider))
    .map(
      (entry): ProviderMeta => ({
        id: entry.provider,
        name: entry.provider,
        blurb: entry.detail ?? "Reported by the daemon.",
        kind: "cloud",
      }),
    );
  const needle = query.trim().toLowerCase();
  const previousNeedle = useRef(needle);
  useLayoutEffect(() => {
    if (previousNeedle.current === needle) return;
    previousNeedle.current = needle;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    // Animate the existing results container so matching cards keep their state.
    const animation = resultsRef.current?.animate(
      [{ opacity: 0.65 }, { opacity: 1 }],
      { duration: 160, easing: "cubic-bezier(.22, 1, .36, 1)" },
    );
    return () => animation?.cancel();
  }, [needle]);
  const updateQuery = (value: string): void => {
    if (value.trim().length === 0) {
      setSearchMinHeight(undefined);
    } else if (needle.length === 0) {
      const results = resultsRef.current;
      const scroll = results?.closest<HTMLElement>(".settings-scroll");
      if (results && scroll) {
        // Leave enough room below the field to prevent scrollTop clamping when
        // a long list becomes a single result or an empty state.
        const top = results.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
        const bottomPadding = parseFloat(getComputedStyle(scroll).paddingBottom) || 0;
        setSearchMinHeight(Math.max(0, scroll.clientHeight - top - bottomPadding));
      }
    }
    setQuery(value);
  };
  const matches = (meta: ProviderMeta): boolean =>
    needle.length === 0 ||
    meta.name.toLowerCase().includes(needle) ||
    meta.blurb.toLowerCase().includes(needle) ||
    meta.id.includes(needle);
  // Connected first, then the featured rows, then the rest — the list
  // leads with what the person can already use. One press away counts too:
  // the card that offers the old Venice preset's key. So does a key saved a
  // moment ago: its card stays in place until Core says it can be used.
  const rank = (meta: ProviderMeta): number => {
    const entry = byId.get(meta.id);
    const connected =
      meta.id === "grok"
        ? api.grokAccount !== null || entry?.usable === true
        : entry?.usable === true;
    const keySaved = entry?.keyEnvVar != null && api.storedKeys.includes(entry.keyEnvVar);
    if (connected || keySaved || offersVeniceKey(api, meta.id, entry)) return 0;
    if (meta.featured === true) return 1;
    return 2;
  };
  const ordered = (list: readonly ProviderMeta[]): readonly ProviderMeta[] =>
    [...list].filter(matches).sort((a, b) => rank(a) - rank(b));
  const cloud = ordered([
    ...PROVIDER_CATALOG.filter((meta) => meta.kind === "cloud"),
    ...extras,
  ]);
  const local = ordered(PROVIDER_CATALOG.filter((meta) => meta.kind === "local"));

  return (
    <>
      {api.error !== null && (
        <div className="settings-group">
          <div className="prov-line prov-error">{api.error}</div>
        </div>
      )}
      <div className="prov-search-row" {...settingAttrs(PROVIDER_PANE_ROWS.keys)}>
        <input
          className="prov-search"
          type="text"
          aria-label="Search providers"
          value={query}
          placeholder="Search providers: OpenAI, GLM, Ollama…"
          onChange={(event) => updateQuery(event.target.value)}
          spellCheck={false}
        />
      </div>
      <div ref={resultsRef} className="prov-results" data-searching={needle.length > 0} style={{ minHeight: searchMinHeight }}>
        <ProviderGroup
          label="Cloud"
          metas={cloud}
          visibleCount={6}
          searching={needle.length > 0}
          byId={byId}
          api={api}
        />
        <ProviderGroup
          label="Local"
          metas={local}
          visibleCount={3}
          searching={needle.length > 0}
          byId={byId}
          api={api}
        />
        {needle.length > 0 && cloud.length === 0 && local.length === 0 && (
          <p className="prov-search-empty" role="status">No cloud or local providers found.</p>
        )}
      </div>
    </>
  );
}
