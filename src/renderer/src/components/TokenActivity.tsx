/**
 * Token-activity dashboard, embedded in Settings → Profile: a 365-day
 * canvas chart of daily spend with a today marker and per-day tooltip,
 * this-month header, summary metrics, searchable Provider/Model filters
 * (portalled menus) and an Activity/Burn toggle. Token counts come from
 * the local ledger. Every colour comes from the app's theme tokens so light,
 * dark and glass all hold.
 */

import { ownValue } from "../../../shared/ownValue.js";

import { createPortal } from "react-dom";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useId,
  type ReactNode,
} from "react";

import { formatCount } from "../store.js";
import { listDays, USAGE_LOCAL_CHANGED_EVENT, type DayBucket } from "../usageLocal.js";
import { DropdownChevron } from "./DropdownChevron.js";
import { formatChartNumber, niceChartTicks } from "../richChart.js";
import "../chart-theme.css";
import "./context-polish.css";
import "./profile-usage.css";

type Filter = {
  readonly provider: string | null;
  readonly model: string | null;
};

export interface DayRow {
  readonly date: Date;
  readonly key: string;
  readonly tokens: number;
  readonly input: number;
  readonly output: number;
  readonly turns: number;
  readonly cost: number;
  readonly costKnown: boolean;
  readonly costEstimated?: boolean;
}

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement)
    .getPropertyValue(name)
    .trim();
}

/** Calendar days in the chart window: a rolling year ending today. */
export const ACTIVITY_WINDOW_DAYS = 365;
export function activityCanvasSize(width: number, height: number, dpr: number) {
  const scale = Math.max(1, dpr || 1);
  return { pixelWidth: Math.round(width * scale), pixelHeight: Math.round(height * scale), cssWidth: width, cssHeight: height, scale };
}
export function activityAxisTicks(max: number, height: number) {
  const axis = niceChartTicks(0, Math.max(1, max), height, true);
  return axis.ticks.filter(t => t.value >= 0);
}

/** Local calendar day, the same key the ledger writes in usageLocal.ts. */
export function activityDayKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function activityDimension(
  day: DayBucket,
  filter: Filter,
): { tokens: number; cost: number; costKnown: boolean; costEstimated?: boolean } {
  if (filter.provider !== null && filter.model !== null) {
    const pair = day.byPair?.[`${filter.provider}:${filter.model}`];
    if (pair !== undefined) {
      return { tokens: pair.totalTokens, cost: pair.costUsd, ...(pair.costEstimated === true ? { costEstimated: true } : {}), costKnown: pair.costKnown === true };
    }
    // Older days lack the crossed dimension; the model alone is the
    // closest truthful slice.
    const dim = ownValue(day.byModel, filter.model);
    return { tokens: dim?.totalTokens ?? 0, cost: dim?.costUsd ?? 0, ...(dim?.costEstimated === true ? { costEstimated: true } : {}), costKnown: dim === undefined || dim.costKnown === true };
  }
  if (filter.model !== null) {
    const dim = ownValue(day.byModel, filter.model);
    return { tokens: dim?.totalTokens ?? 0, cost: dim?.costUsd ?? 0, ...(dim?.costEstimated === true ? { costEstimated: true } : {}), costKnown: dim === undefined || dim.costKnown === true };
  }
  if (filter.provider !== null) {
    const dim = ownValue(day.byProvider, filter.provider);
    return { tokens: dim?.totalTokens ?? 0, cost: dim?.costUsd ?? 0, ...(dim?.costEstimated === true ? { costEstimated: true } : {}), costKnown: dim === undefined || dim.costKnown === true };
  }
  return { tokens: day.totalTokens, cost: day.costUsd, ...(day.costEstimated === true ? { costEstimated: true } : {}), costKnown: day.costKnown === true };
}

export function activityCostLabel(cost: number, costKnown: boolean, costEstimated = false, full = false): string {
  if (!costKnown) return "Not available";
  const amount = full ? formatChartNumber(cost, { style: "currency", currency: "USD" }, true) : `$${cost.toFixed(2)}`;
  return `${amount}${costEstimated ? " estimated" : ""}`;
}

/**
 * One row per calendar day of the rolling window ending on `now`, zeros
 * included so an empty day still owns a slot in the chart. Days are keyed
 * by local date exactly as the ledger writes them.
 */
export function buildActivityRows(
  days: readonly DayBucket[],
  filter: Filter,
  now: Date = new Date(),
): readonly DayRow[] {
  const byDate = new Map<string, DayBucket>();
  for (const day of days) byDate.set(day.date, day);
  const out: DayRow[] = [];
  for (let offset = ACTIVITY_WINDOW_DAYS - 1; offset >= 0; offset -= 1) {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
    const key = activityDayKey(date);
    const bucket = byDate.get(key);
    if (bucket === undefined) {
      out.push({ date, key, tokens: 0, input: 0, output: 0, turns: 0, cost: 0, costKnown: true });
      continue;
    }
    const dim = activityDimension(bucket, filter);
    const share = bucket.totalTokens > 0 ? dim.tokens / bucket.totalTokens : 0;
    out.push({
      date,
      key,
      tokens: dim.tokens,
      cost: dim.cost,
      costKnown: dim.costKnown,
      ...(dim.costEstimated === true ? { costEstimated: true } : {}),
      // input/output/turns are only tracked at day level; a filtered
      // view scales them by the filter's token share of the day.
      input: bucket.inputTokens * share,
      output: bucket.outputTokens * share,
      turns: Math.round(bucket.turns * share),
    });
  }
  return out;
}

export interface ActivityStats {
  readonly total: number;
  readonly cost: number;
  readonly costKnown: boolean;
  readonly costEstimated?: boolean;
  readonly peak: number;
  /** Mean tokens per calendar day of the window, so it squares with `total`. */
  readonly dailyAvg: number;
  readonly today: number;
  readonly month: {
    readonly tokens: number;
    readonly cost: number;
    readonly costKnown: boolean;
    readonly costEstimated?: boolean;
    readonly turns: number;
    readonly input: number;
    readonly output: number;
  };
  readonly monthPrefix: string;
}

export function activityStats(rows: readonly DayRow[], now: Date = new Date()): ActivityStats {
  const monthPrefix = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  let total = 0;
  let cost = 0;
  let costKnown = true;
  let costEstimated = false;
  let peak = 0;
  const month = { tokens: 0, cost: 0, costKnown: true, costEstimated: false, turns: 0, input: 0, output: 0 };
  for (const row of rows) {
    if (row.tokens > 0) {
      total += row.tokens;
      cost += row.cost;
      costKnown = costKnown && row.costKnown;
      costEstimated ||= row.costEstimated === true;
      if (row.tokens > peak) peak = row.tokens;
    }
    if (row.key.startsWith(monthPrefix)) {
      month.tokens += row.tokens;
      month.cost += row.cost;
      month.costKnown = month.costKnown && row.costKnown;
      month.costEstimated ||= row.costEstimated === true;
      month.turns += row.turns;
      month.input += row.input;
      month.output += row.output;
    }
  }
  const today = rows[rows.length - 1];
  return {
    total,
    cost,
    costKnown,
    ...(costEstimated ? { costEstimated: true } : {}),
    peak,
    dailyAvg: rows.length > 0 ? total / rows.length : 0,
    today: today?.tokens ?? 0,
    month,
    monthPrefix,
  };
}

/** Space left between neighbouring bars when the slot is wide enough. */
const BAR_GAP = 0.55;
/** A day never renders thinner than this many CSS px. */
const MIN_BAR_WIDTH = 2;

export interface ActivityBar {
  readonly index: number;
  /** Left edge in CSS px, on the device pixel grid. */
  readonly x: number;
  /** Width in CSS px: at least one device pixel, normally MIN_BAR_WIDTH or the slot minus the gap. */
  readonly width: number;
  /** Bar height in CSS px; 0 for a day without tokens. */
  readonly height: number;
  /** Linear share of the axis maximum, 0..1. */
  readonly normalized: number;
}

export interface ActivityBarLayout {
  readonly bottom: number;
  readonly chartHeight: number;
  readonly bars: readonly ActivityBar[];
}

/**
 * Bar geometry for the activity view. 365 slots across a few hundred CSS
 * pixels leave each day well under two pixels, so every bar is snapped to
 * the device pixel grid and kept at least MIN_BAR_WIDTH wide: a lone spike
 * renders as a crisp bar instead of an antialiased hairline that merges
 * with the today marker.
 */
export function activityBarLayout(
  rows: readonly Pick<DayRow, "tokens">[],
  width: number,
  height: number,
  dpr: number,
  axisMax?: number,
): ActivityBarLayout {
  const bottom = height - 7;
  const chartHeight = height - 16;
  if (rows.length === 0 || width <= 0) return { bottom, chartHeight, bars: [] };
  const scale = Math.max(1, dpr);
  const devicePixel = 1 / scale;
  const snap = (value: number): number => Math.round(value * scale) / scale;
  const right = snap(width);
  const slot = width / rows.length;
  const barWidth = Math.max(MIN_BAR_WIDTH, slot - BAR_GAP);
  let max = axisMax ?? 1;
  for (const row of rows) if (row.tokens > max) max = row.tokens;
  const bars = rows.map((row, index): ActivityBar => {
    const start = index * slot;
    const x1 = Math.min(right, Math.max(snap(start) + devicePixel, snap(start + barWidth)));
    const x0 = Math.min(snap(start), x1 - devicePixel);
    const normalized = row.tokens > 0 ? row.tokens / max : 0;
    return {
      index,
      x: x0,
      width: x1 - x0,
      height: row.tokens > 0 ? Math.max(1.2, normalized * chartHeight) : 0,
      normalized,
    };
  });
  return { bottom, chartHeight, bars };
}

/**
 * Day index under a pointer. Activity bars fill `count` equal slots while
 * the burn line spreads its `count` points edge to edge, so each view maps
 * with its own geometry: reading the bar chart with point spacing drifts by
 * a whole day at the right edge, exactly where the newest bars sit.
 */
export function activityIndexAt(
  x: number,
  width: number,
  count: number,
  view: "activity" | "burn",
): number {
  if (count <= 0 || width <= 0) return 0;
  const ratio = Math.max(0, Math.min(1, x / width));
  const index = view === "activity" ? Math.floor(ratio * count) : Math.round(ratio * (count - 1));
  return Math.max(0, Math.min(count - 1, index));
}

function labelOf(name: string): string {
  return name === "default" ? "unattributed" : name;
}

function Check(): ReactNode {
  return (
    <svg className="tka-check" viewBox="0 0 16 16" aria-hidden="true">
      <path d="m3.5 8.25 2.75 2.75 6.25-6.25" />
    </svg>
  );
}

type FilterChoice = {
  readonly key: string;
  readonly id: string | null;
  readonly name: string;
  readonly meta: string;
};

function FilterSelect({
  label,
  value,
  options,
  onPick,
  emptyHint,
}: {
  readonly label: string;
  readonly value: string | null;
  readonly options: readonly {
    readonly id: string;
    readonly name: string;
    readonly meta: string;
  }[];
  readonly onPick: (id: string | null) => void;
  readonly emptyHint?: string;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const activeOptionRef = useRef<HTMLButtonElement | null>(null);
  const menuId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const listboxId = `${menuId}-choices`;

  const needle = query.trim().toLowerCase();
  const visible = useMemo(() => (
    needle.length === 0
      ? options
      : options.filter((option) =>
          `${option.name} ${option.id}`.toLowerCase().includes(needle),
        )
  ), [needle, options]);
  const showAll = needle.length === 0 || `all ${label}s`.toLowerCase().includes(needle);
  const choices = useMemo<readonly FilterChoice[]>(() => [
    ...(showAll ? [{ key: "all", id: null, name: "All", meta: `${options.length} tracked` }] : []),
    ...visible.map((option) => ({ key: `id:${option.id}`, ...option })),
  ], [showAll, options.length, visible]);
  const activeIndex = activeKey === null ? -1 : choices.findIndex((choice) => choice.key === activeKey);
  const activeDescendant = activeIndex >= 0 ? `${menuId}-choice-${activeIndex}` : undefined;

  useEffect(() => {
    if (activeKey !== null && activeIndex === -1) setActiveKey(null);
  }, [activeKey, activeIndex]);

  useEffect(() => {
    if (open && activeIndex >= 0) activeOptionRef.current?.scrollIntoView({ block: "nearest" });
  }, [open, activeIndex]);

  const closeMenu = (restoreFocus = false): void => {
    setOpen(false);
    setActiveKey(null);
    if (restoreFocus) btnRef.current?.focus();
  };

  const choose = (choice: FilterChoice, restoreFocus: boolean): void => {
    onPick(choice.id);
    closeMenu(restoreFocus);
  };

  const moveActive = (direction: "ArrowDown" | "ArrowUp"): void => {
    if (choices.length === 0) {
      setActiveKey(null);
      return;
    }
    setActiveKey((current) => {
      const currentIndex = current === null ? -1 : choices.findIndex((choice) => choice.key === current);
      const nextIndex = currentIndex < 0
        ? direction === "ArrowDown" ? 0 : choices.length - 1
        : (currentIndex + (direction === "ArrowDown" ? 1 : -1) + choices.length) % choices.length;
      return choices[nextIndex]?.key ?? null;
    });
  };

  const openMenu = (): void => {
    const rect = btnRef.current?.getBoundingClientRect();
    if (rect === undefined) return;
    setQuery("");
    setActiveKey(null);
    setPos({ top: Math.max(8, Math.min(rect.bottom + 7, window.innerHeight - 300)), left: rect.left });
    setOpen(true);
  };

  return (
    <div className="tka-select-shell">
      <button
        ref={btnRef}
        type="button"
        className={`tka-select${open ? " open" : ""}`}
        aria-expanded={open}
        aria-label={`${label}: ${value !== null ? labelOf(value) : "All"}`}
        onClick={() => (open ? closeMenu(false) : openMenu())}
      >
        <span className="tka-select-copy">
          <span className="tka-select-label">{label}</span>
          <span className="tka-select-value">
            {value !== null ? labelOf(value) : "All"}
          </span>
        </span>
        <DropdownChevron className="tka-chevron" />
      </button>
      {open &&
        pos !== null &&
        createPortal(
          <div
            className="tka-menu-overlay"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) closeMenu(false);
            }}
          >
            <div
              className="tka-menu context-polished-menu"
              style={{
                top: pos.top,
                left: Math.max(8, Math.min(pos.left, window.innerWidth - 300)),
                maxHeight: Math.max(100, window.innerHeight - pos.top - 8),
              }}
            >
              <label className="tka-search">
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <circle cx="7" cy="7" r="3.75" />
                  <path d="m10 10 3 3" />
                </svg>
                <input
                  type="search"
                  autoFocus
                  value={query}
                  spellCheck={false}
                  role="combobox"
                  aria-autocomplete="list"
                  aria-expanded="true"
                  aria-controls={listboxId}
                  aria-activedescendant={activeDescendant}
                  placeholder={`Search ${options.length} ${label.toLowerCase()}s`}
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing || event.keyCode === 229 || event.nativeEvent.keyCode === 229) return;
                    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                      event.preventDefault();
                      moveActive(event.key);
                      return;
                    }
                    if (event.key === "Enter") {
                      if (activeIndex < 0) return;
                      event.preventDefault();
                      const choice = choices[activeIndex];
                      if (choice !== undefined) choose(choice, true);
                      return;
                    }
                    if (event.key === "Escape") {
                      event.preventDefault();
                      event.stopPropagation();
                      closeMenu(true);
                    }
                  }}
                />
              </label>
              <div className="tka-options" role="listbox" id={listboxId} aria-label={label}>
                {choices.map((choice, index) => {
                  const selected = choice.id === null ? value === null : value === choice.id;
                  return (
                    <button
                      key={choice.key}
                      id={`${menuId}-choice-${index}`}
                      ref={index === activeIndex ? activeOptionRef : undefined}
                      type="button"
                      role="option"
                      tabIndex={-1}
                      className={`tka-option${index === activeIndex ? " active" : ""}`}
                      aria-selected={selected}
                      onClick={() => choose(choice, false)}
                    >
                      <span className="tka-option-copy">
                        <span className="tka-option-name">{choice.name}</span>
                        <span className="tka-option-meta">{choice.meta}</span>
                      </span>
                      {selected && <Check />}
                    </button>
                  );
                })}
                {visible.length === 0 && (
                  <div className="tka-empty">
                    {emptyHint ?? `No ${label.toLowerCase()}s found`}
                  </div>
                )}
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}

export function TokenActivityDashboard({ previewDays }: {
  readonly previewDays?: readonly DayBucket[];
} = {}): ReactNode {
  const [days, setDays] = useState(() => previewDays ?? listDays());
  // The ledger keeps growing while Settings is open: re-read it after every
  // recorded turn, and at local midnight so today's slot moves along.
  useEffect(() => {
    if (previewDays) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function armMidnight(): void {
      clearTimeout(timer);
      const now = new Date();
      const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
      timer = setTimeout(refresh, midnight.getTime() - now.getTime() + 100);
    }
    function refresh(): void {
      setDays(listDays());
      armMidnight();
    }
    armMidnight();
    window.addEventListener(USAGE_LOCAL_CHANGED_EVENT, refresh);
    return () => {
      clearTimeout(timer);
      window.removeEventListener(USAGE_LOCAL_CHANGED_EVENT, refresh);
    };
  }, [previewDays]);
  const [filter, setFilter] = useState<Filter>({ provider: null, model: null });
  const [view, setView] = useState<"activity" | "burn">("activity");
  const [hover, setHover] = useState<number | null>(null);
  const hoverRef = useRef<number | null>(null);
  hoverRef.current = hover;
  const scheduleDrawRef = useRef<() => void>(() => {});
  const [showData, setShowData] = useState(false);
  const [copied, setCopied] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [tip, setTip] = useState<{
    readonly left: number;
    readonly top: number;
    readonly row: DayRow;
  } | null>(null);

  // Rolling 365 days ending today, every day present (zeros included).
  const rows: readonly DayRow[] = useMemo(() => buildActivityRows(days, filter), [days, filter]);
  const stats = useMemo(() => activityStats(rows), [rows]);
  const cumulativeTotals = useMemo(() => { let sum = 0; return rows.map(row => (sum += row.tokens)); }, [rows]);

  const dims = useMemo(() => {
    const providers = new Map<string, number>();
    const models = new Map<string, number>();
    const pairs = new Map<string, Set<string>>();
    for (const day of days) {
      for (const [name, dim] of Object.entries(day.byProvider)) {
        providers.set(name, (providers.get(name) ?? 0) + dim.totalTokens);
      }
      for (const [name, dim] of Object.entries(day.byModel)) {
        models.set(name, (models.get(name) ?? 0) + dim.totalTokens);
      }
      for (const key of Object.keys(day.byPair ?? {})) {
        const idx = key.indexOf(":");
        if (idx <= 0) continue;
        const provider = key.slice(0, idx);
        const model = key.slice(idx + 1);
        const set = pairs.get(provider) ?? new Set<string>();
        set.add(model);
        pairs.set(provider, set);
      }
    }
    return { providers, models, pairs };
  }, [days]);

  const providerOptions = useMemo(() => {
    return [...dims.providers.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([name, tokens]) => ({
          id: name,
          name: labelOf(name),
          meta: `${formatCount(tokens)} tok`,
        }));
  }, [dims]);

  const modelOptions = useMemo(() => {
    if (filter.provider !== null && !dims.providers.has(filter.provider)) return [];
    const known =
      filter.provider !== null ? dims.pairs.get(filter.provider) : undefined;
    return [...dims.models.entries()]
      .filter(([name]) => (known === undefined ? true : known.has(name)))
      .sort((a, b) => b[1] - a[1])
      .map(([name, tokens]) => ({
        id: name,
        name: labelOf(name),
        meta: `${formatCount(tokens)} tok`,
      }));
  }, [dims, filter.provider]);

  // ── canvas ───────────────────────────────────────────────────────────
  const todayIndex = rows.length - 1;
  const [chartWidth, setChartWidth] = useState(0);
  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (canvas === null || wrap === null) return;
    const ctx = canvas.getContext("2d");
    if (ctx === null) return;
    let frame = 0;
    const draw = (): void => {
      const rect = canvas.getBoundingClientRect();
      const size = activityCanvasSize(rect.width, rect.height, window.devicePixelRatio || 1);
      if (canvas.width !== size.pixelWidth) canvas.width = size.pixelWidth;
      if (canvas.height !== size.pixelHeight) canvas.height = size.pixelHeight;
      setChartWidth(previous => previous === size.cssWidth ? previous : size.cssWidth);
      ctx.setTransform(size.scale, 0, 0, size.scale, 0, 0);
      const width = size.cssWidth, height = size.cssHeight;
      ctx.clearRect(0, 0, width, height);
      const left = 43, right = width - 8, top = 8, bottom = height - 20;
      const plotWidth = Math.max(1, right - left), plotHeight = Math.max(1, bottom - top);
      const ink = cssVar("--chart-muted");
      const grid = cssVar("--chart-grid");
      const accent = cssVar("--chart-1");
      const total = rows.reduce((sum, row) => sum + row.tokens, 0);
      const max = view === "burn" ? total : Math.max(0, ...rows.map(row => row.tokens));
      const ticks = activityAxisTicks(max, plotHeight);
      const axisMax = Math.max(1, ticks.at(-1)?.value ?? 1);
      ctx.font = "10px system-ui";
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      ctx.fillStyle = ink;
      ctx.lineWidth = 1;
      for (const tick of ticks) {
        const y = bottom - tick.value / axisMax * plotHeight;
        ctx.strokeStyle = grid;
        ctx.beginPath(); ctx.moveTo(left, Math.round(y) + .5 / size.scale); ctx.lineTo(right, Math.round(y) + .5 / size.scale); ctx.stroke();
        ctx.fillText(tick.label, left - 7, y);
      }
      if (total === 0) return;
      if (view === "activity") {
        const layout = activityBarLayout(rows, plotWidth, plotHeight + 16, size.scale, axisMax);
        for (const bar of layout.bars) {
          if (bar.height <= 0) continue;
          ctx.fillStyle = accent;
          ctx.globalAlpha = bar.index === hoverRef.current || bar.index === todayIndex ? 1 : .55;
          ctx.fillRect(left + bar.x, bottom - bar.height, bar.width, bar.height);
        }
        ctx.globalAlpha = 1;
      } else {
        let sum = 0;
        const cumulative = rows.map(row => (sum += row.tokens));
        const slot = plotWidth / Math.max(1, rows.length - 1);
        ctx.beginPath();
        cumulative.forEach((value, index) => {
          const x = left + index * slot, y = bottom - value / axisMax * plotHeight;
          if (index === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        });
        ctx.lineWidth = 2; ctx.lineJoin = "round"; ctx.strokeStyle = accent; ctx.stroke();
        ctx.lineTo(right, bottom); ctx.lineTo(left, bottom); ctx.closePath();
        ctx.globalAlpha = .10; ctx.fillStyle = accent; ctx.fill(); ctx.globalAlpha = 1;
        if (hoverRef.current !== null) {
          ctx.beginPath(); ctx.arc(left + hoverRef.current * slot, bottom - (cumulative[hoverRef.current] ?? 0) / axisMax * plotHeight, 3, 0, Math.PI * 2);
          ctx.fillStyle = accent; ctx.fill();
        }
      }
      if (hoverRef.current !== null) {
        const x = left + (view === "activity" ? (hoverRef.current + .5) / rows.length : hoverRef.current / Math.max(1, rows.length - 1)) * plotWidth;
        ctx.beginPath(); ctx.moveTo(Math.round(x) + .5 / size.scale, top); ctx.lineTo(Math.round(x) + .5 / size.scale, bottom);
        ctx.strokeStyle = ink; ctx.lineWidth = 1; ctx.setLineDash([2, 3]); ctx.stroke(); ctx.setLineDash([]);
      }
    };
    const schedule = (): void => { cancelAnimationFrame(frame); frame = requestAnimationFrame(draw); };
    scheduleDrawRef.current = schedule;
    schedule();
    const resize = new ResizeObserver(schedule); resize.observe(wrap);
    const theme = new MutationObserver(schedule);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme"] });
    return () => { resize.disconnect(); theme.disconnect(); cancelAnimationFrame(frame); scheduleDrawRef.current = () => {}; };
  }, [rows, view, todayIndex]);
  useEffect(() => { scheduleDrawRef.current(); }, [hover]);

  const monthMarks = useMemo(() => {
    const marks: { readonly left: number; readonly label: string }[] = [];
    rows.forEach((row, index) => {
      if (row.date.getDate() !== 1) return;
      if (chartWidth < 480 && row.date.getMonth() % 2 !== 0) return;
      marks.push({
        left: 43 + (Math.max(0, chartWidth - 51) * index / (rows.length - 1)),
        label: row.date.toLocaleString(undefined, { month: "short" }),
      });
    });
    return marks;
  }, [rows, chartWidth]);

  const handlePointer = (
    event: React.PointerEvent<HTMLCanvasElement>,
  ): void => {
    const rect = event.currentTarget.getBoundingClientRect();
    const x = Math.max(43, Math.min(rect.width - 8, event.clientX - rect.left));
    const index = activityIndexAt(x - 43, rect.width - 51, rows.length, view);
    setHover(index);
    const row = rows[index];
    if (row === undefined) return;
    const tooltipWidth = 174;
    let left = x + 12;
    if (left + tooltipWidth > rect.width) left = x - tooltipWidth - 12;
    setTip({
      left: Math.max(0, Math.min(rect.width - tooltipWidth, left)),
      top: Math.max(4, Math.min(rect.height - 112, event.clientY - rect.top - 78)),
      row,
    });
  };

  const handleChartKey = (event: React.KeyboardEvent<HTMLCanvasElement>): void => {
    if (event.key === "Escape") { setHover(null); setTip(null); return; }
    let next = hover ?? todayIndex;
    if (event.key === "ArrowLeft" || event.key === "ArrowUp") next -= 1;
    else if (event.key === "ArrowRight" || event.key === "ArrowDown") next += 1;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = todayIndex;
    else return;
    event.preventDefault();
    next = Math.max(0, Math.min(todayIndex, next));
    setHover(next);
    const x = 43 + Math.max(0, chartWidth - 51) * next / Math.max(1, todayIndex);
    const left = x + 186 > chartWidth ? x - 186 : x + 12;
    setTip({ left: Math.max(0, Math.min(chartWidth - 174, left)), top: 8, row: rows[next]! });
  };

  const copyActivityCsv = async (): Promise<void> => {
    const csv = [`Date,Tokens${view === "burn" ? ",Cumulative" : ""},Input,Output,Turns,Cost USD,Cost estimated`, ...rows.map((row, index) => `${row.key},${row.tokens}${view === "burn" ? `,${cumulativeTotals[index]}` : ""},${Math.round(row.input)},${Math.round(row.output)},${row.turns},${row.costKnown ? row.cost : ""},${row.costEstimated === true}`)].join("\r\n");
    try {
      if (window.agenc) await window.agenc.clipboardWrite(csv);
      else await navigator.clipboard.writeText(csv);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch { setCopied(false); }
  };

  const hoverRow = hover !== null ? rows[hover] : undefined;
  const hoverValue =
    hoverRow !== undefined
      ? `${hoverRow.date.toLocaleDateString(undefined, { month: "short", day: "numeric" })} · ${formatCount(
          view === "burn"
            ? cumulativeTotals[hover ?? 0] ?? 0
            : hoverRow.tokens,
        )}`
      : `${rows[todayIndex]?.date.toLocaleDateString(undefined, { month: "short", day: "numeric" }) ?? ""} · ${formatCount(stats.today)}`;

  const filterLabel =
    filter.model !== null
      ? labelOf(filter.model)
      : filter.provider !== null
        ? labelOf(filter.provider)
        : "all providers";
  const ratioSum = stats.month.input + stats.month.output;
  const controls = (
      <div className="tka-controls">
        <div className="tka-filters">
          <FilterSelect
            label="Provider"
            value={filter.provider}
            options={providerOptions}
            onPick={(id) => setFilter({ provider: id, model: null })}
          />
          <FilterSelect
            label="Model"
            value={filter.model}
            options={modelOptions}
            onPick={(id) => setFilter({ ...filter, model: id })}
            emptyHint="No models recorded for this filter"
          />
        </div>
        <div className="tka-toggle" role="group" aria-label="Chart mode">
          <button
            type="button"
            className={`tka-toggle-btn${view === "activity" ? " active" : ""}`}
            aria-pressed={view === "activity"}
            onClick={() => setView("activity")}
          >
            Activity
          </button>
          <button
            type="button"
            className={`tka-toggle-btn${view === "burn" ? " active" : ""}`}
            aria-pressed={view === "burn"}
            onClick={() => setView("burn")}
          >
            Burn
          </button>
        </div>
      </div>
  );

  return (
    <div className="tka-card context-polished">
      {controls}
      <header className="tka-header">
        <div>
          <div className="tka-period">
            This month <span>({stats.monthPrefix})</span>
          </div>
          <div className="tka-subline">
            <span>{stats.month.turns} turns</span>
            <i />
            <span>
              {formatCount(Math.round(stats.month.input))} in /{" "}
              {formatCount(Math.round(stats.month.output))} out
            </span>
            <i /><span>this device</span>
          </div>
        </div>
        <div className="tka-total-block">
          <div className="tka-total">{formatCount(stats.month.tokens)} tok</div>
          <div className="tka-cost">{activityCostLabel(stats.month.cost, stats.month.costKnown, stats.month.costEstimated)}</div>
        </div>
      </header>

      <div className="tka-metrics">
        <div className="tka-metric">
          <strong>{formatCount(stats.total)}</strong>
          <span>12 mo</span>
        </div>
        <div
          className="tka-metric"
          title={`Average per calendar day over the last ${ACTIVITY_WINDOW_DAYS} days`}
        >
          <strong>{formatCount(Math.round(stats.dailyAvg))}</strong>
          <span>daily avg</span>
        </div>
        <div className="tka-metric">
          <strong>{formatCount(stats.peak)}</strong>
          <span>peak</span>
        </div>
        <div className="tka-metric">
          <strong>{formatCount(stats.today)}</strong>
          <span>today</span>
        </div>
        <div className="tka-metric">
          <strong>{activityCostLabel(stats.cost, stats.costKnown, stats.costEstimated)}</strong>
          <span>cost</span>
        </div>
      </div>

      <div className="tka-chart-panel">
        <div className="tka-chart-topline">
          <div className="tka-chart-title">
            <span className="tka-dot" />
            <span>365 day telemetry · {filterLabel}</span>
          </div>
          <div className="tka-chart-value">{hoverValue}</div>
          <div className="tka-chart-actions"><button type="button" aria-pressed={showData} onClick={() => setShowData(value => !value)}>Data</button><button type="button" onClick={() => void copyActivityCsv()}>{copied ? "Copied" : "Copy CSV"}</button></div>
        </div>
        <div className="tka-chart-wrap" ref={wrapRef}>
          <canvas
            ref={canvasRef}
            className="tka-canvas"
            role="img"
            tabIndex={0}
            aria-label={view === "burn" ? "Cumulative token burn over the last 12 months" : "Daily token activity over the last 12 months"}
            onPointerMove={handlePointer}
            onKeyDown={handleChartKey}
            onPointerLeave={() => {
              setHover(null);
              setTip(null);
            }}
          />
          {chartWidth > 0 && <div
            className="tka-today"
            style={{ left: 43 + Math.max(0, chartWidth - 51) * todayIndex / (rows.length - 1) }}
          />}
          {stats.total === 0 && <div className="tka-chart-empty">No token activity in this period</div>}
          {tip !== null && (
            <div
              className="tka-tooltip"
              role="status"
              aria-live="polite"
              style={{ left: tip.left, top: tip.top }}
            >
              <b>
                {tip.row.date.toLocaleDateString(undefined, {
                  month: "short",
                  day: "numeric",
                  year: "numeric",
                })}
              </b>
              <div className="tka-tooltip-grid">
                <span>tokens</span>
                <strong>{formatChartNumber(tip.row.tokens, undefined, true)}</strong>
                {view === "burn" && <><span>cumulative</span><strong>{formatChartNumber(cumulativeTotals[hover ?? 0] ?? 0, undefined, true)}</strong></>}
                <span>input</span>
                <strong>{formatChartNumber(Math.round(tip.row.input), undefined, true)}</strong>
                <span>output</span>
                <strong>{formatChartNumber(Math.round(tip.row.output), undefined, true)}</strong>
                <span>turns</span>
                <strong>{tip.row.turns}</strong>
                <span>cost</span>
                <strong>{activityCostLabel(tip.row.cost, tip.row.costKnown, tip.row.costEstimated, true)}</strong>
              </div>
            </div>
          )}
        </div>
        <div className="tka-month-axis" aria-hidden="true">
          {chartWidth > 0 && monthMarks.map((mark) => (
            <span
              key={`${mark.label}${mark.left}`}
              style={{ left: mark.left }}
            >
              {mark.label}
            </span>
          ))}
        </div>
        {showData && <div className="tka-table-scroll"><table><caption>{view === "burn" ? "Cumulative token burn" : "Daily token activity"} data</caption><thead><tr><th scope="col">Date</th><th scope="col">Tokens</th>{view === "burn" && <th scope="col">Cumulative</th>}<th scope="col">Input</th><th scope="col">Output</th><th scope="col">Turns</th><th scope="col">Cost</th></tr></thead><tbody>{rows.map((row, index) => <tr key={row.key}><th scope="row">{row.key}</th><td>{formatChartNumber(row.tokens, undefined, true)}</td>{view === "burn" && <td>{formatChartNumber(cumulativeTotals[index] ?? 0, undefined, true)}</td>}<td>{formatChartNumber(Math.round(row.input), undefined, true)}</td><td>{formatChartNumber(Math.round(row.output), undefined, true)}</td><td>{row.turns}</td><td>{activityCostLabel(row.cost, row.costKnown, row.costEstimated, true)}</td></tr>)}</tbody></table></div>}
      </div>

      <footer className="tka-breakdown">
        <div className="tka-breakdown-labels">
          <span>
            INPUT <b>{formatCount(Math.round(stats.month.input))}</b>
          </span>
          <span>
            OUTPUT <b>{formatCount(Math.round(stats.month.output))}</b>
          </span>
        </div>
        <div className="tka-ratio">
          <div
            className="tka-ratio-input"
            style={{
              transform: `scaleX(${ratioSum > 0 ? stats.month.input / ratioSum : 0})`,
            }}
          />
          <div
            className="tka-ratio-output"
            style={{
              transform: `scaleX(${ratioSum > 0 ? Math.max(0.0045, stats.month.output / ratioSum) : 0})`,
            }}
          />
        </div>
        <div className="tka-legend">
          <span>
            <i className="input" />
            prompt + cache
          </span>
          <span>
            <i className="output" />
            completion
          </span>
        </div>
      </footer>
    </div>
  );
}
