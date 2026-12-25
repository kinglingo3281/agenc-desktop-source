import { useLayoutEffect, useRef, useState } from "react";

/** A file this screen read in parts and checked. */
export interface ReadFile { readonly name: string; readonly bytes: Uint8Array }

function sameReadFile(left: ReadFile, right: ReadFile): boolean {
  if (left.name !== right.name || left.bytes.length !== right.bytes.length) return false;
  for (let index = 0; index < left.bytes.length; index += 1) {
    if (left.bytes[index] !== right.bytes[index]) return false;
  }
  return true;
}

function copyReadFile(file: ReadFile): ReadFile {
  return { name: file.name, bytes: new Uint8Array(file.bytes) };
}

/** Saves a checked file through the app, which asks where and marks it the way the system marks a download. */
export function SaveReadFile({ file }: { readonly file: ReadFile }) {
  const [saved, setSaved] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [initialFile] = useState(() => copyReadFile(file));
  const current = useRef(initialFile);
  const pending = useRef<object | null>(null);
  useLayoutEffect(() => {
    if (sameReadFile(current.current, file)) return;
    pending.current = null;
    setSaved(null);
    setSaving(false);
    current.current = copyReadFile(file);
  });
  useLayoutEffect(() => () => { pending.current = null; }, []);
  const save = (): void => {
    if (pending.current !== null) return;
    const operation = {};
    pending.current = operation;
    setSaving(true);
    void window.agenc.marketSaveReadFile(file.name, file.bytes).then((result) => {
      if (pending.current !== operation) return;
      if (result.ok) setSaved(`Saved to ${result.path}`);
      else if (!result.cancelled) setSaved(result.message);
    }, () => {
      if (pending.current === operation) setSaved("The file could not be saved there.");
    }).finally(() => {
      if (pending.current !== operation) return;
      pending.current = null;
      setSaving(false);
    });
  };
  return <span>
    <button type="button" className="market-link" disabled={saving} onClick={save}>Save verified {file.name}</button>
    {saved !== null && <small className="market-muted" role="status"> {saved}</small>}
  </span>;
}
