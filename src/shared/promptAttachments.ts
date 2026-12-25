import { CEREBRAS_PROVIDER_ID } from "./cerebrasProvider.js";
import {
  ZAI_CODING_PLAN_PROVIDER_ID,
  ZAI_PROVIDER_ID,
} from "./zaiProvider.js";

/**
 * Native image input must fit both Core's 16 MiB JSON-RPC frame and the
 * provider's base64 data-URI contract. Seven MiB of source bytes expands to
 * at most 9.34 MiB before the small JSON envelope, so one aggregate limit is
 * safe for both boundaries.
 */
export const MAX_NATIVE_IMAGE_SOURCE_BYTES = 7 * 1024 * 1024;
export const MAX_NATIVE_IMAGE_PAYLOAD_BYTES = 12 * 1024 * 1024;
export const MAX_NATIVE_IMAGE_ATTACHMENTS = 8;
/** Z.AI documents a strict per-image source limit below 5 MiB. */
export const ZAI_MAX_NATIVE_IMAGE_SOURCE_BYTES = 5 * 1024 * 1024;

function isZaiNativeProvider(provider?: string | null): boolean {
  const providerId = provider?.trim().toLowerCase();
  return providerId === ZAI_PROVIDER_ID ||
    providerId === ZAI_CODING_PLAN_PROVIDER_ID;
}

const NATIVE_IMAGE_MIME_TYPES: Readonly<Record<string, string>> = {
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

/** Formats supported end-to-end by the Desktop transport and chat providers. */
export const NATIVE_IMAGE_PICKER_EXTENSIONS = [
  "png",
  "jpg",
  "jpeg",
  "webp",
] as const;

export function nativeImageMimeTypeForPath(path: string): string | undefined {
  const extension = path.split(".").pop()?.toLowerCase() ?? "";
  return NATIVE_IMAGE_MIME_TYPES[extension];
}

export function isNativeImagePath(path: string): boolean {
  return nativeImageMimeTypeForPath(path) !== undefined;
}

/** Every supported image path whose identity must survive until delivery. */
export function nativeImageCandidates(
  paths: readonly string[],
): readonly string[] {
  return paths.filter(isNativeImagePath);
}

/**
 * A provider may expose an OpenAI-shaped image block while accepting a
 * narrower set of data-URI media types. Keep this policy beside extension to
 * MIME mapping so Composer admission and the final send gate cannot drift.
 */
export function providerAcceptsNativeImagePath(
  path: string,
  provider?: string | null,
): boolean {
  const mimeType = nativeImageMimeTypeForPath(path);
  if (mimeType === undefined) return false;
  const providerId = provider?.trim().toLowerCase();
  if (providerId !== CEREBRAS_PROVIDER_ID && !isZaiNativeProvider(provider)) {
    return true;
  }
  return mimeType === "image/png" || mimeType === "image/jpeg";
}

/** Per-image size policy at the Desktop boundary, before Core sees bytes. */
export function providerAcceptsNativeImageSourceBytes(
  bytes: number,
  provider?: string | null,
): boolean {
  if (!Number.isFinite(bytes) || bytes < 0) return false;
  return isZaiNativeProvider(provider)
    ? bytes < ZAI_MAX_NATIVE_IMAGE_SOURCE_BYTES
    : bytes <= MAX_NATIVE_IMAGE_SOURCE_BYTES;
}

/**
 * A provider-specific rejection message for the trusted main-process read.
 * Returning null for every non-Z.AI provider preserves their existing policy.
 */
export function nativeImageProviderRejection(
  path: string,
  bytes: number,
  provider?: string | null,
): string | null {
  if (!isZaiNativeProvider(provider)) return null;
  if (!providerAcceptsNativeImagePath(path, provider)) {
    return "Z.AI image input accepts PNG or JPEG only; WebP is not sent to Core";
  }
  if (!providerAcceptsNativeImageSourceBytes(bytes, provider)) {
    return "Z.AI image input requires every image to be smaller than 5 MiB";
  }
  return null;
}

/** Only a model with verified vision support receives native image blocks. */
export function nativeImagesForModel(
  paths: readonly string[],
  modelSeesImages: boolean | null | undefined,
  provider?: string | null,
): readonly string[] {
  if (modelSeesImages !== true) return [];
  return paths.filter((path) => providerAcceptsNativeImagePath(path, provider));
}

/** Explain a provider/model image fallback before the user sends it. */
export function nativeImageTransportHint(
  paths: readonly string[],
  modelSeesImages: boolean | null | undefined,
  provider?: string | null,
  sizes: Readonly<Record<string, number>> = {},
): string | null {
  const images = nativeImageCandidates(paths);
  if (images.length === 0) return null;
  if (modelSeesImages !== true) {
    return "This model can't see images. It will only get the file's path.";
  }
  if (
    (provider?.trim().toLowerCase() === CEREBRAS_PROVIDER_ID ||
      isZaiNativeProvider(provider)) &&
    images.some((path) => !providerAcceptsNativeImagePath(path, provider))
  ) {
    const label = isZaiNativeProvider(provider)
      ? "Z.AI"
      : "Cerebras";
    return `${label} image input accepts PNG or JPEG only. WebP will be sent as a file path. Convert it to PNG or JPEG for vision.`;
  }
  if (
    isZaiNativeProvider(provider) &&
    images.some((path) => {
      const size = sizes[path];
      return size !== undefined &&
        !providerAcceptsNativeImageSourceBytes(size, provider);
    })
  ) {
    return "Z.AI image input requires every image to be smaller than 5 MiB. Use a smaller PNG or JPEG for vision.";
  }
  return null;
}

/**
 * Final, provider-aware send gate. Queued prompts and retries may have been
 * authored before a provider/model switch, so callers must derive both the
 * native list and the visible fallback text together at delivery time.
 */
export function nativeImageDelivery(
  content: string,
  imagePaths: readonly string[],
  modelSeesImages: boolean | null | undefined,
  provider?: string | null,
): {
  readonly content: string;
  readonly imageAttachments: readonly string[];
} {
  const imageAttachments = nativeImagesForModel(
    imagePaths,
    modelSeesImages,
    provider,
  );
  const nativeSet = new Set(imageAttachments);
  const fallbackPaths = imagePaths.filter((path) => !nativeSet.has(path));
  return {
    content:
      fallbackPaths.length === 0
        ? content
        : imagePathFallbackPromptText(content, fallbackPaths),
    imageAttachments,
  };
}

/**
 * An attached folder rides as its path with a separator at the end, in the composer, in a saved draft and in the
 * message, so nothing takes a folder named "x.png" for a picture. A file's path never ends that way.
 */
export function isFolderPath(path: string): boolean {
  return /[\\/]$/.test(path);
}

/** A model transition has no trustworthy attachment capability until it settles. */
export function nativeImageCapability(
  modelSeesImages: boolean | null | undefined,
  modelSwitchInFlight: boolean,
): boolean | null {
  return modelSwitchInFlight ? null : (modelSeesImages ?? null);
}

/** Replace transport-oriented image Markdown with an honest path fallback. */
export function imagePathFallbackPromptText(
  content: string,
  imagePaths: readonly string[],
): string {
  let text = content;
  for (const path of imagePaths) {
    text = text.replaceAll(
      `![attachment](${path})`,
      `Attached file: ${path}`,
    );
  }
  return text;
}

export function nativeImageSourceBytes(
  paths: readonly string[],
  sizes: Readonly<Record<string, number>>,
): number {
  return paths.reduce((total, path) => total + (sizes[path] ?? 0), 0);
}
