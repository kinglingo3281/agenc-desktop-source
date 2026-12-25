import { describe, expect, it } from "vitest";

import {
  formatComposerContent,
  formatVoiceTranscript,
  imageAttachmentPathsFromContent,
  isAudioPath,
  isVoiceRecordingPath,
  parseVoiceTranscript,
  preferredAudioProvider,
  sanitizeTranscriptionError,
  voiceNotesReadyForSend,
  type VoiceNoteState,
} from "../src/renderer/src/audioNotes.js";
import { attachedFilesFrom, visibleUserMessageFrom } from "../src/renderer/src/components/Transcript.js";
import { isNativeImagePath } from "../src/shared/promptAttachments.js";

const path = "/profile/recordings/voice-123.webm";
const ready: VoiceNoteState = {
  path,
  mimeType: "audio/webm",
  durationMs: 4_200,
  status: "ready",
  transcript: "ship the smallest safe fix",
  model: "gpt-4o-transcribe",
  provider: "openai",
};

describe("voice note prompt formatting", () => {
  it("treats only saved voice webm/mp4 files as audio", () => {
    expect(isVoiceRecordingPath(path)).toBe(true);
    expect(isAudioPath(path)).toBe(true);
    expect(isAudioPath("/downloads/demo.webm")).toBe(false);
    expect(isAudioPath("/downloads/demo.mp4")).toBe(false);
    expect(isAudioPath("/profile/recordings/voice-9.mp4")).toBe(true);
    expect(isAudioPath("/downloads/note.m4a")).toBe(true);
  });

  it("keeps the canonical transcript markers parseable", () => {
    const marked = formatVoiceTranscript("  hello from audio  ");
    expect(marked).toBe(
      "[voice transcript]\nhello from audio\n[/voice transcript]",
    );
    expect(parseVoiceTranscript(`typed\n\n${marked}`)).toEqual({
      text: "typed",
      transcripts: ["hello from audio"],
    });
  });

  it("places typed text, canonical transcript and playback path in order", () => {
    expect(
      formatComposerContent({
        text: "what did I say?",
        attachments: [path],
        voiceNotes: { [path]: ready },
        isImage: () => false,
      }),
    ).toBe(
      [
        "what did I say?",
        "",
        "[voice transcript]",
        "ship the smallest safe fix",
        "[/voice transcript]",
        "",
        `![voice note; transcript above is canonical; playback only](${path})`,
      ].join("\n"),
    );
  });

  it("gives a file card to what was attached, and keeps a typed or pasted line of that form as text", () => {
    const pasted = "Attached file: /work/notes.txt\nsee above\n  Attached file: /work/picture.png";
    const content = formatComposerContent({ text: pasted, attachments: ["/work/plan.pdf"], voiceNotes: {}, isImage: () => false });
    expect(attachedFilesFrom(content)).toEqual(["/work/plan.pdf"]);
    // The words are still all there, for the reader and for the agent.
    expect(visibleUserMessageFrom(content).text.replace(/ +/g, " ")).toBe(pasted.replace(/ +/g, " "));
    expect(imageAttachmentPathsFromContent(content)).toEqual([]);
    expect(content.endsWith("\n\nAttached file: /work/plan.pdf")).toBe(true);
  });

  it("sends an attached folder as a folder, whatever its name ends in, and only one that was attached", () => {
    const content = formatComposerContent({ text: "Attached folder: /typed/by/hand/", attachments: ["/work/shots.png/", "/work/plan.pdf"], voiceNotes: {}, isImage: isNativeImagePath });
    expect(content.endsWith("\n\nAttached folder: /work/shots.png/\n\nAttached file: /work/plan.pdf")).toBe(true);
    expect(attachedFilesFrom(content)).toEqual(["/work/shots.png/", "/work/plan.pdf"]);
    expect(imageAttachmentPathsFromContent(content)).toEqual([]);
    expect(visibleUserMessageFrom(content).text).toBe("Attached  folder: /typed/by/hand/");
  });

  it("forms a valid voice-only model message", () => {
    const content = formatComposerContent({
      text: "",
      attachments: [path],
      voiceNotes: { [path]: ready },
      isImage: () => false,
    });
    expect(content).toContain("[voice transcript]\nship the smallest safe fix");
    expect(content).toContain(
      `![voice note; transcript above is canonical; playback only](${path})`,
    );
  });

  it("blocks send until every attached voice note has a transcript", () => {
    expect(voiceNotesReadyForSend([path], { [path]: ready })).toBe(true);
    expect(voiceNotesReadyForSend([path], {})).toBe(false);
    expect(
      voiceNotesReadyForSend([path], {
        [path]: { ...ready, status: "transcribing", transcript: undefined },
      }),
    ).toBe(false);
    expect(
      voiceNotesReadyForSend([path], {
        [path]: { ...ready, status: "failed", transcript: undefined },
      }),
    ).toBe(false);
  });

  it("keeps setup guidance but redacts recognizable credentials", () => {
    expect(
      sanitizeTranscriptionError(
        new Error(
          "Error invoking remote method 'agenc:transcribeRecording': No OPENAI_API_KEY configured; Bearer sk-secretvalue123",
        ),
      ),
    ).toBe("No OPENAI_API_KEY configured; Bearer [redacted]");
    expect(preferredAudioProvider("openai")).toBe("openai");
    expect(preferredAudioProvider("gemini")).toBe("gemini");
    expect(preferredAudioProvider("grok")).toBe("local");
  });
});
