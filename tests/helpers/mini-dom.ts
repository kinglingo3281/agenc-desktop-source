/**
 * The smallest DOM that react-dom/client needs to mount a component, run its
 * effects and deliver clicks, keys and input in the Node test environment.
 * No DOM library is installed in this repository. This covers elements, text,
 * attributes, focus and event propagation; there is no layout (every rect is
 * zero) and no canvas.
 */

import { vi } from "vitest";

type Listener = { readonly callback: (event: MiniEvent) => void; readonly capture: boolean };
type ListenerOptions = boolean | { readonly capture?: boolean };

export class MiniEvent {
  target: MiniNode | MiniWindow | null = null;
  currentTarget: MiniNode | MiniWindow | null = null;
  defaultPrevented = false;
  cancelBubble = false;
  readonly timeStamp = Date.now();
  readonly button = 0;
  readonly cancelable = true;
  readonly bubbles: boolean;
  readonly key: string | undefined;

  constructor(readonly type: string, init: { readonly bubbles?: boolean; readonly key?: string } = {}) {
    this.bubbles = init.bubbles ?? true;
    this.key = init.key;
  }

  preventDefault(): void { this.defaultPrevented = true; }
  stopPropagation(): void { this.cancelBubble = true; }
  stopImmediatePropagation(): void { this.cancelBubble = true; }
}

class MiniEventTarget {
  readonly #listeners = new Map<string, Listener[]>();

  addEventListener(type: string, callback: ((event: MiniEvent) => void) | null, options?: ListenerOptions): void {
    if (callback === null) return;
    const capture = typeof options === "boolean" ? options : options?.capture === true;
    const list = this.#listeners.get(type) ?? [];
    if (!list.some(entry => entry.callback === callback && entry.capture === capture)) list.push({ callback, capture });
    this.#listeners.set(type, list);
  }

  removeEventListener(type: string, callback: ((event: MiniEvent) => void) | null, options?: ListenerOptions): void {
    const capture = typeof options === "boolean" ? options : options?.capture === true;
    const list = this.#listeners.get(type) ?? [];
    this.#listeners.set(type, list.filter(entry => entry.callback !== callback || entry.capture !== capture));
  }

  invoke(event: MiniEvent, capture: boolean): void {
    event.currentTarget = this as unknown as MiniNode;
    for (const entry of [...(this.#listeners.get(event.type) ?? [])]) {
      if (entry.capture === capture) entry.callback.call(this, event);
    }
  }
}

export class MiniNode extends MiniEventTarget {
  parentNode: MiniNode | null = null;
  readonly childNodes: MiniNode[] = [];

  constructor(readonly nodeType: number, readonly nodeName: string, readonly ownerDocument: MiniDocument | null) { super(); }

  get firstChild(): MiniNode | null { return this.childNodes[0] ?? null; }
  get lastChild(): MiniNode | null { return this.childNodes.at(-1) ?? null; }
  get parentElement(): MiniElement | null { return this.parentNode instanceof MiniElement ? this.parentNode : null; }
  get nextSibling(): MiniNode | null {
    const siblings = this.parentNode?.childNodes ?? [];
    return siblings[siblings.indexOf(this) + 1] ?? null;
  }

  get textContent(): string { return this.childNodes.map(child => child.textContent).join(""); }
  set textContent(value: string) {
    for (const child of [...this.childNodes]) this.removeChild(child);
    if (value !== "") this.appendChild(this.ownerDocument!.createTextNode(value));
  }

  appendChild<T extends MiniNode>(child: T): T { return this.insertBefore(child, null); }

  insertBefore<T extends MiniNode>(child: T, before: MiniNode | null): T {
    child.parentNode?.removeChild(child);
    const index = before === null ? this.childNodes.length : this.childNodes.indexOf(before);
    if (index < 0) throw new Error("insertBefore: the reference node is not a child");
    this.childNodes.splice(index, 0, child);
    child.parentNode = this;
    return child;
  }

  removeChild<T extends MiniNode>(child: T): T {
    const index = this.childNodes.indexOf(child);
    if (index < 0) throw new Error("removeChild: not a child");
    this.childNodes.splice(index, 1);
    child.parentNode = null;
    return child;
  }

  remove(): void { this.parentNode?.removeChild(this); }

  contains(node: MiniNode | null): boolean {
    for (let current = node; current !== null; current = current.parentNode) if (current === this) return true;
    return false;
  }

  /** Capture from the window down to the target, then bubble back up. */
  dispatchEvent(event: MiniEvent): boolean {
    event.target = this;
    const path: (MiniNode | MiniWindow)[] = [];
    for (let current: MiniNode | null = this; current !== null; current = current.parentNode) path.push(current);
    const top = path.at(-1);
    if (top instanceof MiniDocument && top.defaultView !== null) path.push(top.defaultView);
    for (const node of [...path].reverse()) {
      if (event.cancelBubble) break;
      node.invoke(event, true);
    }
    for (const node of path) {
      if (event.cancelBubble) break;
      node.invoke(event, false);
      if (!event.bubbles) break;
    }
    return !event.defaultPrevented;
  }
}

export class MiniText extends MiniNode {
  constructor(public nodeValue: string, owner: MiniDocument) { super(3, "#text", owner); }
  override get textContent(): string { return this.nodeValue; }
  override set textContent(value: string) { this.nodeValue = value; }
}

const emptyRect = Object.freeze({ x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 });

export class MiniElement extends MiniNode {
  readonly #attributes = new Map<string, string>();
  readonly style: Record<string, unknown> = {
    setProperty(name: string, value: string): void { (this as Record<string, unknown>)[name] = value; },
    removeProperty(name: string): void { delete (this as Record<string, unknown>)[name]; },
    getPropertyValue(name: string): string { return String((this as Record<string, unknown>)[name] ?? ""); },
  };
  scrollTop = 0;
  readonly scrollHeight = 0;
  // No layout: every box is empty, as every rect is.
  readonly offsetWidth = 0;
  readonly offsetHeight = 0;
  readonly offsetTop = 0;
  readonly clientTop = 0;
  readonly clientHeight = 0;
  selectionStart = 0;
  selectionEnd = 0;

  constructor(readonly localName: string, owner: MiniDocument, readonly namespaceURI: string) {
    super(1, localName.toUpperCase(), owner);
  }

  value = "";
  get options(): MiniElement[] { return this.querySelectorAll("option"); }
  get tagName(): string { return this.nodeName; }
  /** The element children, which the chat picker's width measure walks. */
  get children(): MiniElement[] { return this.childNodes.filter((child): child is MiniElement => child instanceof MiniElement); }

  setAttribute(name: string, value: string): void { this.#attributes.set(name.toLowerCase(), String(value)); }
  getAttribute(name: string): string | null { return this.#attributes.get(name.toLowerCase()) ?? null; }
  hasAttribute(name: string): boolean { return this.#attributes.has(name.toLowerCase()); }
  removeAttribute(name: string): void { this.#attributes.delete(name.toLowerCase()); }
  setAttributeNS(_namespace: string | null, name: string, value: string): void { this.setAttribute(name, value); }
  removeAttributeNS(_namespace: string | null, name: string): void { this.removeAttribute(name); }

  focus(): void { if (this.ownerDocument !== null) this.ownerDocument.activeElement = this; }
  blur(): void { if (this.ownerDocument?.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body; }
  getBoundingClientRect(): typeof emptyRect { return emptyRect; }
  scrollIntoView(): void {}
  setSelectionRange(): void {}
  animate(): { cancel(): void; finished: Promise<void> } { return { cancel() {}, finished: Promise.resolve() }; }
  /** No drawing here; components treat a null context as unavailable. */
  getContext(): null { return null; }

  matches(selector: string): boolean { return selectorMatches(this, selector); }
  closest(selector: string): MiniElement | null {
    for (let current: MiniNode | null = this; current !== null; current = current.parentNode) {
      if (current instanceof MiniElement && current.matches(selector)) return current;
    }
    return null;
  }
  querySelectorAll(selector: string): MiniElement[] { return descendants(this).filter(node => node.matches(selector)); }
  querySelector(selector: string): MiniElement | null { return this.querySelectorAll(selector)[0] ?? null; }
}

/** Compound selectors only (`tag.class[attr="value"]`), optionally comma-separated. */
function selectorMatches(element: MiniElement, selector: string): boolean {
  const pattern = /^([a-z0-9-]*)((?:\.[\w-]+)*)((?:\[[\w-]+(?:="[^"]*")?\])*)$/iu;
  return selector.split(",").some(part => {
    const match = pattern.exec(part.trim());
    if (match === null) throw new Error(`mini-dom cannot match the selector ${part}`);
    const [, tag = "", classes = "", attributes = ""] = match;
    if (tag !== "" && element.localName !== tag.toLowerCase()) return false;
    const classNames = (element.getAttribute("class") ?? "").split(/\s+/u);
    if (classes.split(".").some(name => name !== "" && !classNames.includes(name))) return false;
    for (const [, name = "", value] of attributes.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/gu)) {
      if (value === undefined ? !element.hasAttribute(name) : element.getAttribute(name) !== value) return false;
    }
    return true;
  });
}

function descendants(node: MiniNode): MiniElement[] {
  return node.childNodes.flatMap(child => child instanceof MiniElement ? [child, ...descendants(child)] : []);
}

export class MiniDocument extends MiniNode {
  readonly documentElement: MiniElement;
  readonly head: MiniElement;
  readonly body: MiniElement;
  activeElement: MiniElement;
  defaultView: MiniWindow | null = null;
  readonly hidden = false;
  /** React checks for this when it loads to deliver text input as `input` events. */
  oninput = null;

  constructor() {
    super(9, "#document", null);
    this.documentElement = this.createElement("html");
    this.head = this.createElement("head");
    this.body = this.createElement("body");
    this.appendChild(this.documentElement);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
    this.activeElement = this.body;
  }

  createElement(tag: string): MiniElement { return new MiniElement(tag.toLowerCase(), this, "http://www.w3.org/1999/xhtml"); }
  createElementNS(namespace: string, tag: string): MiniElement { return new MiniElement(tag, this, namespace); }
  createTextNode(text: string): MiniText { return new MiniText(text, this); }
  querySelectorAll(selector: string): MiniElement[] { return this.documentElement.querySelectorAll(selector); }
  querySelector(selector: string): MiniElement | null { return this.documentElement.querySelector(selector); }
}

export class MiniWindow extends MiniEventTarget {
  readonly innerWidth = 1280;
  readonly innerHeight = 800;
  readonly location = { search: "", hash: "", href: "http://localhost/", protocol: "http:" };
  /** React DOM walks into iframes with `instanceof` on this constructor. */
  readonly HTMLIFrameElement = class HTMLIFrameElement {};
  constructor(readonly document: MiniDocument) { super(); }
  getSelection(): null { return null; }
  matchMedia(): { matches: boolean; addEventListener(): void; removeEventListener(): void } {
    return { matches: false, addEventListener() {}, removeEventListener() {} };
  }
  requestAnimationFrame(callback: (time: number) => void): ReturnType<typeof setTimeout> { return setTimeout(() => callback(Date.now()), 16); }
  cancelAnimationFrame(handle: ReturnType<typeof setTimeout>): void { clearTimeout(handle); }
  setTimeout(callback: () => void, ms?: number): ReturnType<typeof setTimeout> { return setTimeout(callback, ms); }
  clearTimeout(handle: ReturnType<typeof setTimeout>): void { clearTimeout(handle); }
  /** The app sends normal events to the window too. Nobody can set the target of one, so listeners get a copy. */
  dispatchEvent(sent: MiniEvent | Event): boolean {
    const event = sent instanceof MiniEvent ? sent
      : Object.assign(new MiniEvent(sent.type, { bubbles: sent.bubbles }), "detail" in sent ? { detail: sent.detail } : {});
    event.target = this;
    this.invoke(event, true);
    this.invoke(event, false);
    return !event.defaultPrevented;
  }
}

class MiniResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

export interface MiniDom {
  /** Assign `agenc` to stand in for the preload bridge. */
  readonly window: MiniWindow & Record<string, unknown>;
  readonly document: MiniDocument;
}

/**
 * A fresh window and document installed as globals for one test. Import
 * react-dom/client and the components after this, so React sees a DOM when
 * it loads. Undo with `vi.unstubAllGlobals()`.
 */
export function installMiniDom(): MiniDom {
  const document = new MiniDocument();
  const window = new MiniWindow(document) as MiniWindow & Record<string, unknown>;
  document.defaultView = window;
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", document);
  vi.stubGlobal("ResizeObserver", MiniResizeObserver);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  return { window, document };
}

/** The button whose text is exactly `label`, if one is rendered. */
export function buttonNamed(dom: MiniDom, label: string): MiniElement | undefined {
  return dom.document.querySelectorAll("button").find(node => node.textContent.trim() === label);
}
