import { useEffect, useState, type ReactNode } from "react";

import {
  providerDataRetention,
  zeroDataRetentionConfigKey,
  type DataRetentionMeta,
  type ProviderMeta,
} from "../providerCatalog.js";
import { ensureZeroDataRetentionDefault, parseStoredSwitch } from "../zeroDataRetentionDefault.js";
import { markLiveModelsStale } from "../liveModelCache.js";

/**
 * One row per cloud provider card: "Zero data retention". A switch appears
 * only on OpenRouter, whose API takes the choice per request
 * (`providers.openrouter.zero_data_retention`). Every other provider shows
 * its state as words instead of a control nobody can use: "always on" where
 * the provider never keeps prompts, "set on the provider's console" where it
 * is an account-level grant, "depends on the model" where the provider keeps
 * nothing for some models only (Venice), "not offered" where there is none. The policy
 * sits in the row's tooltip and behind Details, not in the card. Local
 * servers get no row: nothing leaves the machine.
 */
export function ProviderRetentionLine({
  meta,
  connected,
}: {
  readonly meta: ProviderMeta;
  /** True once the provider has a working credential; that is when an unset switch turns on. */
  readonly connected: boolean;
}): ReactNode {
  const retention = providerDataRetention(meta.id);
  const configKey = zeroDataRetentionConfigKey(meta.id);
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (configKey === null) return;
    let cancelled = false;
    const load = async (): Promise<void> => {
      const stored = parseStoredSwitch(await window.agenc.configGet(configKey).catch(() => ""));
      if (stored !== null) {
        if (!cancelled) setEnabled(stored);
        return;
      }
      // Never set: on by default from the moment a key connects the provider.
      const next = connected
        ? await ensureZeroDataRetentionDefault(meta.id, window.agenc).catch(() => false)
        : false;
      if (!cancelled) setEnabled(next ?? false);
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [configKey, connected, meta.id]);

  if (retention === undefined || retention.kind === "local") return null;

  const toggle = async (): Promise<void> => {
    if (configKey === null || enabled === null || saving) return;
    const next = !enabled;
    setSaving(true);
    setError(null);
    try {
      await window.agenc.configSet(configKey, next ? "true" : "false");
      setEnabled(next);
      // The model lists mark the models OpenRouter refuses while it is on.
      markLiveModelsStale(meta.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  };

  const live = retention.kind === "toggle";
  const on = live ? enabled === true : retention.kind === "always";

  return (
    <>
      <div
        className="prov-line prov-retention-line"
        data-retention={retention.kind}
        title={retention.note}
      >
        <div className="prov-line-text">
          <div className="prov-line-title">Zero data retention</div>
        </div>
        {retention.url !== undefined && (
          <button
            type="button"
            className="prov-retention-link"
            title={retention.url}
            onClick={() => void window.agenc.openExternal(retention.url ?? "")}
          >
            Details
          </button>
        )}
        {live ? (
          <button
            type="button"
            className={`switch ${on ? "on" : ""}`}
            role="switch"
            aria-label={retentionSwitchLabel(meta.name, retention)}
            aria-checked={on}
            disabled={enabled === null || saving}
            onClick={() => void toggle()}
          >
            <span className="knob" />
          </button>
        ) : (
          <span
            className="prov-retention-state"
            data-kind={retention.kind}
            aria-label={retentionSwitchLabel(meta.name, retention)}
          >
            {retentionStateText(retention)}
          </span>
        )}
      </div>
      {error !== null && (
        <div className="prov-line prov-error" role="alert" title={error}>{error}</div>
      )}
    </>
  );
}

/** The words shown where no switch exists: what the provider does. */
export function retentionStateText(retention: Pick<DataRetentionMeta, "kind">): string {
  switch (retention.kind) {
    case "always":
      return "always on";
    case "account":
      return "set on the provider's console";
    case "model":
      return "depends on the model";
    case "toggle":
      return "";
    default:
      return "not offered";
  }
}

/** Screen-reader text for the switch or the state: the state and, when fixed, why. */
export function retentionSwitchLabel(
  providerName: string,
  retention: Pick<DataRetentionMeta, "kind">,
): string {
  const base = `Zero data retention for ${providerName}`;
  switch (retention.kind) {
    case "toggle":
      return base;
    case "always":
      return `${base}: always on, the provider never keeps prompts`;
    case "account":
      return `${base}: not settable here, granted per account on the provider's console`;
    case "model":
      return `${base}: depends on the model, the provider keeps nothing for some models only`;
    default:
      return `${base}: not offered by this provider`;
  }
}
