import { join } from "node:path";
import {
  imageGroups,
  imageGroupOf,
  imageId,
  type AgentImageId,
  type AgentImageView,
  type ImageAction,
  type ImageGroup,
  type ImageProgress,
} from "../../shared/agentRoomImage.js";
import type { PaidAgentChoice } from "../../shared/paidRoomAgents.js";
import {
  agentRoomHave,
  hasAgentRoomFiles,
  installAgentRoom,
  removeAgentRoom,
  type AgentRoomPin,
} from "./agentRoomImages.js";
import { earlierAgentPins } from "./jobRoom/connected/images.js";
import { inspectRoomAssets, type PinnedManifest } from "./jobRoom/room.js";
import { RoomFilesError, type RoomFetch } from "./jobRoomFiles.js";

interface Place {
  assetsDir: string;
  baseBytes: number;
  baseHave: number;
}
interface Dependencies {
  pins: readonly AgentRoomPin[];
  place: () => Place | null;
  choice: () => PaidAgentChoice;
  fetch: RoomFetch;
  /** The app's log: why a download stopped, and each time one broke off and went on by itself. */
  log?: (line: string) => void;
}

function present(dir: string, pin: AgentRoomPin, target: PinnedManifest | undefined = pin.target) {
  try {
    inspectRoomAssets(join(dir, pin.group), pin.arch, target);
    return true;
  } catch {
    return false;
  }
}

export class AgentRoomDownloads {
  #active: { group: ImageGroup; controller: AbortController; progress: ImageProgress } | null = null;
  #errors = new Map<ImageGroup, string>();
  constructor(private readonly deps: Dependencies) {}

  views(): AgentImageView[] {
    const place = this.deps.place();
    if (!place) return [];
    return this.deps.pins.map((pin) => {
      const active = this.#active?.group === pin.group ? this.#active : null;
      const current = present(place.assetsDir, pin);
      // Claude Code's jobs go on in the image before this one (acp/images.ts). The new one takes longer jobs.
      const earlier = !current && pin.group === "claude-code" && present(place.assetsDir, pin, earlierAgentPins[pin.arch]);
      return {
        id: pin.id,
        group: pin.group,
        name: pin.name,
        installed: place.baseBytes === 0 && (current || earlier),
        ...(place.baseBytes === 0 && earlier && { newer: true as const }),
        hasFiles: current || hasAgentRoomFiles(place.assetsDir, pin),
        ...(place.baseHave > 0 && { partialBase: true }),
        bytes: place.baseBytes - place.baseHave + (place.baseBytes && current ? 0 : pin.delta.bytes),
        have: agentRoomHave(place.assetsDir, pin),
        ...(active && { progress: active.progress }),
        ...(this.#errors.has(pin.group) && { error: this.#errors.get(pin.group) }),
      };
    });
  }

  removing(choice: PaidAgentChoice) {
    return (
      choice !== "core" &&
      this.#active?.progress.phase === "removing" &&
      this.#active.group === imageGroupOf(choice)
    );
  }
  stop() {
    this.#active?.controller.abort();
  }

  action(
    action: ImageAction,
    id: AgentImageId,
    ensureBase: (signal: AbortSignal) => Promise<void>,
    changed: () => void,
  ) {
    const pin = this.deps.pins.find((item) => item.id === id);
    if (!pin) throw new Error("This agent room is unavailable.");
    if (action === "cancel") {
      if (this.#active?.group === pin.group && this.#active.progress.phase !== "removing") this.stop();
      return;
    }
    const place = this.deps.place();
    if (!place) throw new Error("This computer needs a local job room.");
    if (this.#active) {
      if (
        action === "download" &&
        this.#active.group === pin.group &&
        this.#active.progress.phase !== "removing"
      )
        return;
      throw new Error("Wait for the current room change to finish.");
    }
    const choice = this.deps.choice();
    if (action === "remove" && choice !== "core" && imageGroupOf(choice) === pin.group)
      throw new Error("Choose another room for paid jobs first.");
    const controller = new AbortController();
    const { signal } = controller;
    const active = {
      group: pin.group,
      controller,
      progress: {
        phase: action === "remove" ? "removing" : place.baseBytes ? "base" : "checking",
        received: 0,
        total: pin.delta.bytes,
      } as ImageProgress,
    };
    this.#active = active;
    this.#errors.delete(pin.group);
    const work = async () => {
      if (action === "remove") return removeAgentRoom(place.assetsDir, pin);
      if (place.baseBytes) await ensureBase(signal);
      signal.throwIfAborted();
      const current = this.deps.place();
      if (!current || current.baseBytes || current.assetsDir !== place.assetsDir)
        throw new Error("The local job room changed.");
      let reported = 0;
      await installAgentRoom({
        assetsDir: current.assetsDir,
        pin,
        fetch: this.deps.fetch,
        signal,
        onResume: (resume) =>
          this.deps.log?.(
            `market: ${pin.name}'s room download broke off at ${resume.from} bytes (${resume.detail}); it goes on by itself in ${resume.afterMs} ms`,
          ),
        onProgress: (value) => {
          const now = Date.now();
          if (active.progress.phase === value.phase && now - reported < 250 && value.received < value.total)
            return;
          reported = now;
          active.progress = value;
          changed();
        },
      });
    };
    void work()
      .catch((error) => {
        const detail = error instanceof RoomFilesError ? error.detail : String(error);
        this.deps.log?.(
          signal.aborted && action === "download"
            ? `market: ${pin.name}'s room download was stopped; what came is kept`
            : `market: ${pin.name}'s room could not be ${action === "remove" ? "removed" : "installed"} (${detail})`,
        );
        if (!signal.aborted)
          this.#errors.set(
            pin.group,
            error instanceof RoomFilesError
              ? error.message
              : action === "remove"
                ? "The room could not be removed."
                : "The room could not be installed. Check the base room and free disk space.",
          );
      })
      .finally(() => {
        this.#active = null;
        changed();
      });
    changed();
  }
}
