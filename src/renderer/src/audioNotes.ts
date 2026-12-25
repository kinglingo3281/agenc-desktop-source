import { isFolderPath } from "../../shared/promptAttachments.js";

export type VoiceNoteStatus = "transcribing" | "ready" | "failed";

export const MAX_VOICE_NOTE_BYTES = 10 * 1024 * 1024;
export const MAX_VOICE_NOTE_DURATION_MS = 5 * 60 * 1000;

export interface VoiceNoteState {
  readonly path: string;
  readonly mimeType: string;
  readonly durationMs: number;
  readonly status: VoiceNoteStatus;
  readonly transcript?: string;
  readonly error?: string;
  readonly model?: string;
  readonly provider?: "openai" | "gemini" | "local";
}

export function preferredAudioProvider(
  providerId: string | undefined,
): "openai" | "gemini" | "local" {
  if (providerId === "openai") return "openai";
  if (providerId === "gemini" || providerId === "google") return "gemini";
  return "local";
}

/** Keep Core's setup guidance, strip IPC noise and recognizable credentials. */
export function sanitizeTranscriptionError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const cleaned = raw
    .replace(/^Error invoking remote method ['"][^'"]+['"]:\s*/i, "")
    .replace(/\bBearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/\b(?:sk|xai)-[a-z0-9_-]{8,}\b/gi, "[redacted]")
    .replace(/\bAIza[a-z0-9_-]{12,}\b/gi, "[redacted]")
    .replace(/\s+/g, " ")
    .trim();
  return (cleaned || "No transcription provider is configured").slice(0, 320);
}

/** A `.webm` recording is audio; an arbitrary `.webm` attachment is video. */
export function isVoiceRecordingPath(path: string): boolean {
  return /(?:^|[/\\])recordings[/\\]voice-[^/\\]+\.(?:webm|ogg|m4a|mp4)$/i.test(
    path,
  );
}

export function isAudioPath(path: string): boolean {
  if (/\.(?:wav|mp3|m4a|ogg|oga|opus|flac)$/i.test(path)) return true;
  return /\.(?:webm|mp4)$/i.test(path) && isVoiceRecordingPath(path);
}

export function formatVoiceTranscript(transcript: string): string {
  const safe = transcript
    .replace(/^\[\/?voice transcript\]\s*$/gim, "")
    .trim();
  return `[voice transcript]\n${safe}\n[/voice transcript]`;
}

export function parseVoiceTranscript(content: string): {
  readonly text: string;
  readonly transcripts: readonly string[];
} {
  const transcripts: string[] = [];
  const text = content
    .replace(
      /\[voice transcript\]\s*([\s\S]*?)\s*\[\/voice transcript\]/gi,
      (_match, transcript: string) => {
        const trimmed = transcript.trim();
        if (trimmed.length > 0) transcripts.push(trimmed);
        return "";
      },
    )
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { text, transcripts };
}

export function voiceNotesReadyForSend(
  attachments: readonly string[],
  voiceNotes: Readonly<Record<string, VoiceNoteState>>,
): boolean {
  return attachments.every((path) => {
    const note = voiceNotes[path];
    if (isAudioPath(path) && note === undefined) return false;
    return (
      note === undefined ||
      (note.status === "ready" && (note.transcript?.trim().length ?? 0) > 0)
    );
  });
}

/** Native image paths retained in an optimistic/durable user message. */
export function imageAttachmentPathsFromContent(
  content: string,
): readonly string[] {
  const paths: string[] = [];
  for (const line of content.split("\n")) {
    const trimmed = line.trim();
    const match =
      /^!\[attachment\]\((.+\.(?:png|jpe?g|webp))\)$/i.exec(trimmed) ??
      /^Attached file:\s+(.+\.(?:png|jpe?g|webp))$/i.exec(trimmed);
    const path = match?.[1];
    if (path !== undefined && path.length > 0 && !paths.includes(path)) {
      paths.push(path);
    }
  }
  return paths;
}

/** A line of the person's own words that starts like the line of an attached file or folder. */
const TYPED_LIKE_FILE = /^([ \t]*Attached) (?=(?:file|folder):)/gm;

export function formatComposerContent({
  text,
  attachments,
  voiceNotes,
  isImage,
}: {
  readonly text: string;
  readonly attachments: readonly string[];
  readonly voiceNotes: Readonly<Record<string, VoiceNoteState>>;
  readonly isImage: (path: string) => boolean;
}): string {
  return [
    // Only what was attached gets a file card (Transcript.tsx). A typed or pasted line stays text: a second space tells them apart.
    text.trim().replace(TYPED_LIKE_FILE, "$1  "),
    ...attachments.map((path) => {
      const note = voiceNotes[path];
      if (note?.status === "ready" && note.transcript?.trim()) {
        return `${formatVoiceTranscript(note.transcript)}\n\n![voice note; transcript above is canonical; playback only](${path})`;
      }
      return isImage(path) || isAudioPath(path) || /\.(?:mp4|webm|mov|m4v)$/i.test(path)
        ? `![attachment](${path})`
        : `Attached ${isFolderPath(path) ? "folder" : "file"}: ${path}`;
    }),
  ]
    .filter((part) => part.length > 0)
    .join("\n\n");
}
