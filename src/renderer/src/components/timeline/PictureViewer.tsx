import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useBrowserSuspension } from "../../useBrowserSuspension.js";

import { mediaSrc } from "../MediaImage.js";

export const pictureSrc = (path: string) => path.startsWith("blob:") ? path : mediaSrc(path);
export const pictureName = (path: string) => {
  const name = path.replace(/[\\/]+$/, "").split(/[\\/]/).pop();
  if (!name || path.startsWith("blob:") || /picture-[a-f0-9]{64}\./.test(name)) return "Picture";
  return /^pasted-(?:[a-f0-9-]{36}|\d{13})\./i.test(name) ? "Pasted picture" : name;
};

export function PictureViewer({ paths, initial, initialIndex, onClose, resolveSrc = pictureSrc }: {
  paths: readonly string[]; initial: string; initialIndex?: number; onClose: () => void; resolveSrc?: (path: string) => string;
}) {
  useBrowserSuspension(true);
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const [index, setIndex] = useState(() => initialIndex ?? Math.max(0, paths.indexOf(initial)));
  const path = paths[index] ?? initial;
  const [zoom, setZoom] = useState(1);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [broken, setBroken] = useState(false);
  const [status, setStatus] = useState("");
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const anchor = useRef<{ x: number; y: number; fx: number; fy: number } | null>(null);
  const navigate = useCallback((step: number) => {
    setIndex(i => Math.max(0, Math.min(paths.length - 1, i + step)));
  }, [paths.length]);

  useEffect(() => {
    const previous = document.activeElement;
    const element = dialog.current;
    element?.showModal();
    closeButton.current?.focus();
    return () => { element?.close(); if (previous instanceof HTMLElement) previous.focus(); };
  }, []);
  useLayoutEffect(() => {
    setZoom(1); setBroken(false); setStatus(""); setSize({ width: 0, height: 0 });
    viewport.current?.scrollTo(0, 0);
  }, [index, path]);
  const fit = useCallback(() => {
    const box = viewport.current, img = image.current;
    if (!box || !img?.naturalWidth) return;
    const scale = Math.min(box.clientWidth / img.naturalWidth, box.clientHeight / img.naturalHeight);
    setSize({ width: img.naturalWidth * scale, height: img.naturalHeight * scale });
  }, []);
  useEffect(() => {
    const box = viewport.current;
    if (!box) return;
    const observer = new ResizeObserver(fit);
    observer.observe(box);
    return () => observer.disconnect();
  }, [fit]);
  const magnify = useCallback((factor: number, x?: number, y?: number) => {
    const box = viewport.current, img = image.current;
    if (!box || !img) return;
    const rect = img.getBoundingClientRect(), frame = box.getBoundingClientRect();
    const px = x ?? frame.left + frame.width / 2, py = y ?? frame.top + frame.height / 2;
    anchor.current = { x: px - frame.left, y: py - frame.top, fx: (px - rect.left) / rect.width, fy: (py - rect.top) / rect.height };
    setZoom(value => Math.max(1, Math.min(8, value * factor)));
  }, []);
  useLayoutEffect(() => {
    const box = viewport.current, img = image.current, point = anchor.current;
    if (point && box && img) {
      box.scrollTo(point.fx * img.clientWidth - point.x, point.fy * img.clientHeight - point.y);
      anchor.current = null;
    }
  }, [zoom]);
  useEffect(() => {
    const box = viewport.current;
    if (!box) return;
    let lastWheel = 0, distance = 0, navigated = false;
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        magnify(Math.exp(-event.deltaY * 0.012), event.clientX, event.clientY);
      } else if (zoom === 1 && Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
        event.preventDefault();
        if (event.timeStamp - lastWheel > 220) { distance = 0; navigated = false; }
        lastWheel = event.timeStamp;
        distance += event.deltaX;
        if (!navigated && Math.abs(distance) > 48) { navigate(Math.sign(distance)); navigated = true; }
      }
    };
    box.addEventListener("wheel", wheel, { passive: false });
    return () => box.removeEventListener("wheel", wheel);
  }, [zoom, magnify, navigate]);

  async function copy() {
    const img = image.current, box = viewport.current;
    if (!img || !box) return;
    const a = img.getBoundingClientRect(), b = box.getBoundingClientRect();
    const x = (Math.max(a.left, b.left) + Math.min(a.right, b.right)) / 2;
    const y = (Math.max(a.top, b.top) + Math.min(a.bottom, b.bottom)) / 2;
    try { await window.agenc.copyPictureAt(x, y); setStatus("Copied"); }
    catch { setStatus("Could not copy picture"); }
  }
  async function save() {
    try {
      const blob = path.startsWith("blob:") ? await (await fetch(path)).blob() : null;
      const saved = blob
        ? await window.agenc.savePicture(new Uint8Array(await blob.arrayBuffer()), blob.type)
        : await window.agenc.savePicture(path);
      if (saved) setStatus("Saved");
    } catch { setStatus("Could not save picture"); }
  }
  return createPortal(<dialog className="tl-viewer" ref={dialog} aria-label={`Picture: ${pictureName(path)}`}
    onCancel={event => { event.preventDefault(); onClose(); }}
    onKeyDown={event => {
      const key = event.key.toLowerCase();
      if (event.shiftKey && key.startsWith("arrow")) {
        viewport.current?.scrollBy(key === "arrowleft" ? -80 : key === "arrowright" ? 80 : 0, key === "arrowup" ? -80 : key === "arrowdown" ? 80 : 0);
      } else if (key === "arrowright" || key === "arrowleft") navigate(key === "arrowright" ? 1 : -1);
      else if (key === "+" || key === "=" || key === "-") magnify(key === "-" ? 1 / 1.5 : 1.5);
      else if (key === "0") setZoom(1);
      else if ((event.metaKey || event.ctrlKey) && key === "c" && !broken) void copy();
      else if ((event.metaKey || event.ctrlKey) && key === "s" && !broken) void save();
      else return;
      event.preventDefault(); event.stopPropagation();
    }}>
    <header className="tl-viewer-bar">
      <strong className="tl-viewer-title" title={pictureName(path)}>{pictureName(path)}</strong>
      {paths.length > 1 && <>
      <button type="button" title="Previous picture (←)" aria-label="Previous picture" disabled={index === 0} onClick={() => navigate(-1)}>‹</button>
      <span aria-label="Picture number">{index + 1} / {paths.length}</span>
      <button type="button" title="Next picture (→)" aria-label="Next picture" disabled={index === paths.length - 1} onClick={() => navigate(1)}>›</button>
      </>}
      <button type="button" aria-label="Zoom out" disabled={zoom <= 1 || broken} onClick={() => magnify(1 / 1.5)}>−</button>
      <button type="button" title="Fit picture (0)" disabled={broken} onClick={() => setZoom(1)}><output aria-label="Zoom">{Math.round(zoom * 100)}%</output></button>
      <button type="button" aria-label="Zoom in" disabled={zoom >= 8 || broken} onClick={() => magnify(1.5)}>+</button>
      <button type="button" disabled={broken} onClick={() => void copy()}>copy</button>
      <button type="button" disabled={broken} onClick={() => void save()}>save</button>
      <button type="button" ref={closeButton} title="Close (Esc)" aria-label="Close viewer" onClick={onClose}>close</button>
    </header>
    <div ref={viewport} tabIndex={0} className="tl-viewer-canvas" aria-label="Picture viewport" data-zoomed={zoom > 1}
      onPointerDown={e => {
        if (zoom <= 1 || e.button !== 0) return;
        const box = e.currentTarget;
        box.setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, y: e.clientY, left: box.scrollLeft, top: box.scrollTop };
      }}
      onPointerMove={e => { const p = drag.current; if (p) e.currentTarget.scrollTo(p.left + p.x - e.clientX, p.top + p.y - e.clientY); }}
      onLostPointerCapture={() => { drag.current = null; }}>
      {broken ? <p>Picture could not be loaded.</p> : <div className="tl-viewer-stage">
        <img key={path} ref={image} src={resolveSrc(path)} alt={pictureName(path)} draggable={false} onLoad={fit} onError={() => setBroken(true)}
          style={{ width: size.width * zoom, height: size.height * zoom }} />
      </div>}
    </div>
    {status && <output className="tl-picture-status" role="status">{status}</output>}
  </dialog>, document.body);
}
