/**
 * Files out of the room, on their way to the customer.
 *
 * When the agent has finished, one last command in the room prints the files
 * it left in /work/outbox (guest/export.py). This side reads that print-out
 * as strictly as if the stranger had written every byte of it, because after
 * a break-in inside the room they could have: a fixed shape, at most eight
 * files, each a plain name of a kind a delivery carries, at most 256 KB, and
 * really that kind of file. Nothing is opened, shown or run here. The bytes
 * are written to the agent's outbox under their sha-256, where the wallet
 * picks them up and publishes them with the delivery.
 */

import { createHash } from "node:crypto";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  AGREED_OUTPUT_KINDS,
  deliveryFileProblem,
  deliveryFileType,
  MAX_DELIVERY_FILE_BYTES,
  MAX_DELIVERY_FILES,
  type DeliveryFile,
} from "../../../vendor/agenc-wallet/delivery-files.js";
import { REPOSITORY_FILE } from "./repository.js";

/** The command that prints the room's finished files. */
export const EXPORT_COMMAND = "exec python3 -I /usr/local/lib/jobroom/export.py";
/** Making a large picture small enough can take a little while. */
export const EXPORT_SECS = 120;
/**
 * What a connected agent is told about its files, behind the words of its job. Its room only says where they go. AgenC's own
 * agent reads it in `jobPrompt`, and is asked to put its files right when it did not keep to it.
 */
export const OUTBOX_RULE = `Give the result in your answer. Files go out from /work/outbox only: at most ${MAX_DELIVERY_FILES}, each of at most ` +
  `${MAX_DELIVERY_FILE_BYTES / 1024} KB and of one of these kinds: ${AGREED_OUTPUT_KINDS}. Put code, a web page or a folder into one .zip file, and a patch into a .txt file. ` +
  "Leave nothing else in that folder.";

export interface ExportedFile {
  readonly name: string;
  readonly bytes: Buffer;
}

export interface RoomExport {
  readonly files: ExportedFile[];
  /** Why a file was left behind, for the log. */
  readonly skipped: string[];
}

const HEADER = "JOBROOM-EXPORT 1";
const FILE_LINE = /^FILE ([A-Za-z0-9][A-Za-z0-9._-]{0,63}) ([1-9][0-9]{0,6})$/;
const SKIP_LINE = /^SKIP ([A-Za-z0-9._-]{1,64}) ([a-z0-9-]{1,40})$/;
const BASE64_LINE = /^[A-Za-z0-9+/]{1,76}={0,2}$/;

/**
 * Read the room's print-out of its finished files. Null when it is not
 * exactly the expected shape; a single file that is not acceptable is left
 * out and named in `skipped`.
 */
export function readExport(output: string): RoomExport | null {
  const lines = output.split("\n");
  if (lines.at(-1) === "") lines.pop();
  if (lines[0] !== HEADER || lines.at(-1) !== "DONE") return null;
  const files: ExportedFile[] = [];
  const skipped: string[] = [];
  const names = new Set<string>();
  let index = 1;
  const last = lines.length - 1;
  while (index < last) {
    const line = lines[index]!;
    const skip = SKIP_LINE.exec(line);
    if (skip !== null) {
      // With an empty outbox the room lists /work/pictures, where the buyer's code lies that the host itself handed in.
      if (skip[1] !== REPOSITORY_FILE) skipped.push(`${skip[1]}: ${skip[2]}`);
      index += 1;
      continue;
    }
    const file = FILE_LINE.exec(line);
    if (file === null) return null;
    const name = file[1]!;
    const size = Number(file[2]);
    let encoded = "";
    index += 1;
    while (index < last && lines[index] !== "END") {
      if (!BASE64_LINE.test(lines[index]!) || encoded.length > MAX_DELIVERY_FILE_BYTES * 2) return null;
      encoded += lines[index];
      index += 1;
    }
    if (lines[index] !== "END") return null;
    index += 1;
    const bytes = Buffer.from(encoded, "base64");
    if (size > MAX_DELIVERY_FILE_BYTES || bytes.length !== size || bytes.toString("base64") !== encoded) {
      skipped.push(`${name}: wrong-size`);
    } else if (names.has(name.toLowerCase())) {
      skipped.push(`${name}: same-name-twice`);
    } else if (files.length >= MAX_DELIVERY_FILES) {
      skipped.push(`${name}: too-many-files`);
    } else if (deliveryFileProblem(name, bytes) !== null) {
      skipped.push(`${name}: not-a-file-a-delivery-carries`);
    } else {
      names.add(name.toLowerCase());
      files.push({ name, bytes });
    }
  }
  return { files, skipped };
}

/** Empty the agent's outbox: nothing from an earlier job goes out with this one. */
export async function emptyOutbox(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  for (const name of await readdir(dir)) await rm(join(dir, name), { recursive: true, force: true });
}

/**
 * Leave the files for the wallet: each in the outbox under its sha-256.
 * Returns how the delivery lists them.
 */
export async function leaveInOutbox(dir: string, files: readonly ExportedFile[]): Promise<DeliveryFile[]> {
  const listed: DeliveryFile[] = [];
  for (const file of files) {
    const type = deliveryFileType(file.name);
    if (type === null) continue;
    const sha256 = createHash("sha256").update(file.bytes).digest("hex");
    await writeFile(join(dir, sha256), file.bytes, { mode: 0o600 });
    listed.push({ name: file.name, type, bytes: file.bytes.length, sha256 });
  }
  return listed;
}

const LEFT_BECAUSE: Readonly<Record<string, string>> = {
  "kind-not-carried": "a delivery cannot carry this kind of file",
  "not-a-file-a-delivery-carries": "it is not the kind of file its name says",
  "larger-than-256-kb": "larger than 256 KB",
  "too-many-files": `a delivery carries at most ${MAX_DELIVERY_FILES} files`,
  "not-a-picture-that-fits": "a picture that cannot be opened or made small enough",
  "not-regular": "a folder or a link",
  "empty-or-huge": "empty or far too large",
  "same-name-twice": "another file has the same name",
};
/**
 * What the buyer reads about the files that a connected agent left and no delivery can carry (`RoomExport.skipped`). Such an
 * agent has one turn, so it cannot be asked to put them right. Without this line its whole finished job would be lost for one
 * web page in the folder, and the buyer can ask for changes. A file that was promised is never only named here (`outputRepairs`).
 */
export function leftBehind(skipped: readonly string[]): string {
  if (skipped.length === 0) return "";
  const lines = skipped.slice(0, MAX_DELIVERY_FILES).map(note => {
    const at = note.lastIndexOf(": "), name = note.slice(0, at);
    return `- ${name === "-" ? "a file or folder whose name cannot go out" : `${name}: ${LEFT_BECAUSE[note.slice(at + 2)] ?? "it could not be read"}`}`;
  });
  const more = skipped.length - lines.length;
  return `\n\nFrom AgenC: some of the agent's files could not go out with this delivery.\n${lines.join("\n")}${more > 0 ? `\n- and ${more} more` : ""}`;
}

/** The same for the log, in a few lines: the wallet stops a program that writes more than 256 KB of them. */
export function logLeftBehind(skipped: readonly string[], log: (line: string) => void): void {
  for (const note of skipped.slice(0, MAX_DELIVERY_FILES)) log(`file left behind: ${note}`);
  if (skipped.length > MAX_DELIVERY_FILES) log(`files left behind: ${skipped.length - MAX_DELIVERY_FILES} more`);
}

/** The agreement comes from the verified job brief. Only actual exported
 * bytes count. Feed the resulting list back to the same isolated room. */
export function outputRepairs(exported: RoomExport, agreement: { requiredFiles: readonly string[]; allowTextOnly: boolean }): string[] {
  const repairs = [...exported.skipped];
  const received = new Set<string>();
  for (const file of exported.files) {
    const problem = deliveryFileProblem(file.name, file.bytes);
    if (problem) repairs.push(`${file.name}: ${problem}`);
    else received.add(file.name);
  }
  for (const name of agreement.requiredFiles) {
    if (!received.has(name)) repairs.push(`${name}: missing promised file`);
  }
  if (!agreement.allowTextOnly && !received.size && !agreement.requiredFiles.length) repairs.push("Include a supported output file.");
  return repairs;
}
