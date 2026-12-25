/**
 * App-styled dropdown replacing native <select> (whose option list is OS
 * chrome and clashes with the design): rounded trigger + floating menu
 * with hover/selected states.
 *
 * The open menu is drawn on a fixed layer, so no card, panel or scrolling
 * box it sits in cuts it off (a provider card's sub-agent effort showed only
 * its first choice). It stays where it is in the page, so keys, focus and
 * blur work as before, and it keeps the size and side the stylesheet gives
 * it. It opens above its trigger when there is no room below and more above,
 * moves left or right to stay in the window, and follows the trigger when a
 * box around it scrolls.
 */

import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import { icons } from "../icons.js";
import { UiIcon } from "./UiIcon.js";
import { DropdownChevron } from "./DropdownChevron.js";
import { timelineEnabled } from "../timeline.js";
import { leaveMenu } from "../chatKeyboard.js";
import { placeSelectMenu, rootZoom, type SelectMenuPlacement } from "./selectMenuPlacement.js";

/** Where the stylesheet lays the open menu out, relative to the select's own box (CSS pixels). */
interface NaturalMenu { readonly x: number; readonly y: number; readonly width: number; readonly height: number }

/** The fixed layer's inline style for a placement, relative to the box that holds fixed descendants. */
function layerStyle(place: SelectMenuPlacement & { readonly originLeft: number; readonly originTop: number }): CSSProperties {
  return {
    position: "fixed",
    top: place.top - place.originTop,
    left: place.left - place.originLeft,
    right: "auto",
    bottom: "auto",
    // The width the stylesheet gave it, kept: a percentage on the fixed layer would be the window's.
    width: place.width,
    minWidth: 0,
    maxWidth: "none",
    ...(place.maxHeight !== null ? { maxHeight: place.maxHeight } : {}),
  };
}

export interface SelectOption {
  readonly value: string;
  readonly label: string;
  /** Listed, but it cannot be picked. */
  readonly disabled?: boolean;
}

/** Beside a search field the entries are a list of their own, which scrolls under the field. */
const within = (search: boolean, id: string, label: string | undefined, entries: ReactNode): ReactNode =>
  search ? <div className="select-list" id={id} role="listbox" aria-label={label} aria-labelledby={label ? undefined : `${id}-value`}>{entries}</div> : entries;

const ORIGIN_STYLE: CSSProperties = { position: "fixed", top: 0, left: 0, width: 0, height: 0, visibility: "hidden", pointerEvents: "none" };

export function Select({
  value,
  options,
  onChange,
  ariaLabel,
  disabled = false,
  className,
  search,
}: {
  readonly value: string;
  readonly options: readonly SelectOption[];
  readonly onChange: (value: string) => void;
  readonly ariaLabel?: string;
  /** The trigger cannot open while this is true (an open list closes). */
  readonly disabled?: boolean;
  /** Added to the root, for a caller's own sizing. */
  readonly className?: string;
  /** For a long list: a field above the entries, with these words, that leaves only the entries with every word typed. */
  readonly search?: string;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = search === undefined || words.length === 0 ? options
    : options.filter((option) => { const text = `${option.label} ${option.value}`.toLowerCase(); return words.every((word) => text.includes(word)); });
  const searchRef = useRef<HTMLInputElement | null>(null);
  const look = timelineEnabled();
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  /** A point fixed at the top left of the box that holds fixed descendants: the window, or a transformed dialog. */
  const originRef = useRef<HTMLSpanElement | null>(null);
  const naturalRef = useRef<NaturalMenu | null>(null);
  const [place, setPlace] = useState<(SelectMenuPlacement & { readonly originLeft: number; readonly originTop: number }) | null>(null);
  const menuId = useId();
  const current = options.find((option) => option.value === value);
  const [active, setActive] = useState<string | null>(null);
  const tabStop = active ?? current?.value ?? options[0]?.value;
  /** The entries that can be picked, in the order they are shown. */
  const pickable = (): HTMLButtonElement[] => Array.from(rootRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? [])
    .filter((_, index) => shown[index]?.disabled !== true);
  // Placed before the first paint, and again whenever the window resizes or a box around the trigger scrolls.
  useLayoutEffect(() => {
    if (!open) {
      naturalRef.current = null;
      setPlace(null);
      return undefined;
    }
    const position = (): void => {
      const root = rootRef.current;
      const menu = menuRef.current;
      const trigger = triggerRef.current;
      const origin = originRef.current;
      if (root === null || menu === null || trigger === null || origin === null) return;
      // Read once, while the menu is still where the stylesheet puts it. Offsets and the used size ignore its opening
      // animation; the size keeps its fraction, rounded up, or a label one hair too wide would end in an ellipsis.
      if (naturalRef.current === null) {
        const size = getComputedStyle(menu);
        naturalRef.current = { x: menu.offsetLeft, y: menu.offsetTop,
          width: Math.ceil(parseFloat(size.width) || menu.offsetWidth), height: Math.ceil(parseFloat(size.height) || menu.offsetHeight) };
      }
      const natural = naturalRef.current;
      const zoom = rootZoom();
      const rootBox = root.getBoundingClientRect();
      const triggerBox = trigger.getBoundingClientRect();
      const originBox = origin.getBoundingClientRect();
      const next = {
        ...placeSelectMenu(
          { left: triggerBox.left / zoom, top: triggerBox.top / zoom, width: triggerBox.width / zoom, height: triggerBox.height / zoom },
          { left: rootBox.left / zoom + natural.x, top: rootBox.top / zoom + natural.y, width: natural.width, height: natural.height },
          { width: window.innerWidth / zoom, height: window.innerHeight / zoom },
        ),
        originLeft: originBox.left / zoom,
        originTop: originBox.top / zoom,
      };
      setPlace((shown) => shown !== null && (Object.keys(next) as (keyof typeof next)[])
        .every((key) => next[key] === shown[key]) ? shown : next);
    };
    position();
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
    };
  }, [open]);
  useEffect(() => {
    if (open) {
      const entries = pickable();
      const chosen = entries.find(entry => entry.getAttribute("aria-selected") === "true") ?? entries[0];
      if (searchRef.current === null) { chosen?.focus(); return; }
      // The chosen one shows, and the first key goes to the field.
      chosen?.scrollIntoView?.({ block: "nearest" });
      searchRef.current.focus({ preventScroll: true });
    } else { setActive(null); setQuery(""); }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent): void => {
      if (
        rootRef.current !== null &&
        event.target instanceof Node &&
        !rootRef.current.contains(event.target)
      ) {
        setOpen(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    return () => window.removeEventListener("mousedown", onPointerDown);
  }, [open]);

  const choose = (option: SelectOption): void => {
    if (disabled || option.disabled === true) return;
    onChange(option.value);
    setOpen(false);
    triggerRef.current?.focus();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (look && open && leaveMenu(event, rootRef.current?.querySelector(".select-trigger") ?? null, () => setOpen(false))) return;
    if (event.key === "Escape" && open) {
      event.preventDefault(); event.stopPropagation(); setOpen(false);
      rootRef.current?.querySelector<HTMLButtonElement>(".select-trigger")?.focus();
    }
    const typing = open && document.activeElement === searchRef.current && searchRef.current !== null;
    if (typing && event.key === "Enter") {
      event.preventDefault();
      const first = shown.find((option) => option.disabled !== true);
      if (words.length > 0 && first !== undefined) choose(first);
      return;
    }
    // In the field Home and End move the caret.
    if (!["ArrowDown", "ArrowUp", ...(typing ? [] : ["Home", "End"])].includes(event.key)) return;
    event.preventDefault();
    if (disabled) return;
    if (!open) { setOpen(true); return; }
    const buttons = pickable();
    if (buttons.length === 0) return;
    const currentIndex = buttons.findIndex(button => button === document.activeElement);
    // Up from the first entry leads back to the field.
    if (searchRef.current !== null && event.key === "ArrowUp" && currentIndex === 0) { searchRef.current.focus(); return; }
    const next = event.key === "Home" ? 0 : event.key === "End" || (currentIndex < 0 && event.key === "ArrowUp") ? buttons.length - 1
      : (currentIndex + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
    const option = shown.filter((each) => each.disabled !== true)[next];
    if (option) setActive(option.value);
    buttons[next]?.focus();
  };

  return (
    <div className={className === undefined ? "select" : `select ${className}`} ref={rootRef} onKeyDown={onKeyDown} onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
    }}>
      <button
        ref={triggerRef}
        type="button"
        className="select-trigger"
        role="combobox"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-label={ariaLabel}
        aria-describedby={ariaLabel ? `${menuId}-value` : undefined}
        aria-controls={open ? menuId : undefined}
        aria-expanded={open}
        onClick={() => { if (!disabled) setOpen((current) => !current); }}
      >
        <span className="select-label" id={`${menuId}-value`}>{current?.label ?? value}</span>
        <DropdownChevron className="select-settings-chevron" />
        <span className={`chevron ${open ? "up" : "down"}`}>
          <UiIcon src={icons.chevron} size={14} />
        </span>
      </button>
      {open && <span ref={originRef} aria-hidden="true" style={ORIGIN_STYLE} />}
      {open && (
        <div className={search === undefined ? "select-menu" : "select-menu has-search"} ref={menuRef}
          {...(search === undefined ? { id: menuId, role: "listbox", "aria-label": ariaLabel, "aria-labelledby": ariaLabel ? undefined : `${menuId}-value` } : {})}
          {...(place !== null ? { style: layerStyle(place), "data-side": place.up ? "top" : "bottom" } : {})}>
          {search !== undefined && (
            <input ref={searchRef} type="search" className="select-search" aria-label={search} placeholder={search} aria-controls={menuId}
              autoComplete="off" spellCheck={false} value={query} onChange={(event) => { setQuery(event.target.value); setActive(null); }} />
          )}
          {within(search !== undefined, menuId, ariaLabel, <>
          {shown.map((option) => (
            <button
              type="button"
              key={option.value}
              role="option"
              disabled={option.disabled}
              aria-label={option.label}
              tabIndex={look ? (tabStop === option.value ? 0 : -1) : undefined}
              onFocus={() => setActive(option.value)}
              aria-selected={option.value === value}
              className={`select-option ${option.value === value ? "selected" : ""}`}
              onKeyDown={event => {
                if (event.key !== "Enter" && event.key !== " ") return;
                event.preventDefault();
                event.stopPropagation();
                choose(option);
              }}
              onClick={() => choose(option)}
            >
              <span className="select-option-label">{option.label}</span>
              {option.value === value && <span className="select-check" aria-hidden="true">✓</span>}
            </button>
          ))}
          </>)}
          {shown.length === 0 && <p className="select-none" role="status">Nothing found.</p>}
        </div>
      )}
    </div>
  );
}
