export const MAX_VIDEO_DURATION_SECONDS = 3 * 60;

const READ_DURATION_TIMEOUT_MS = 15_000;

const VIDEO_URL = /\.(mp4|m4v|webm|mov|ogv)(?:[?#]|$)/i;

export function isVideoFile(file: Blob) {
  return file.type.startsWith("video/");
}

export function isVideoUrl(url: string | null | undefined) {
  return !!url && VIDEO_URL.test(url);
}

export function exceedsMaxVideoDuration(seconds: number) {
  return seconds > MAX_VIDEO_DURATION_SECONDS;
}

/** Reads a video's length in seconds from its metadata, without uploading it. */
export function getVideoDuration(file: Blob): Promise<number> {
  return new Promise((resolve, reject) => {
    const video = document.createElement("video");
    const src = URL.createObjectURL(file);
    let settled = false;

    const finish = (duration: number | null) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      video.onloadedmetadata = null;
      video.ondurationchange = null;
      video.onerror = null;
      video.removeAttribute("src");
      video.load();
      URL.revokeObjectURL(src);
      if (duration === null) {
        reject(new Error("Couldn't read the video's length"));
      } else {
        resolve(duration);
      }
    };

    const timeout = setTimeout(() => finish(null), READ_DURATION_TIMEOUT_MS);

    video.preload = "metadata";
    video.muted = true;
    video.onerror = () => finish(null);
    video.onloadedmetadata = () => {
      if (Number.isFinite(video.duration)) {
        finish(video.duration);
        return;
      }
      // WebM files recorded in the browser often store no duration. Seeking
      // past the end makes the browser scan the file and compute it.
      video.ondurationchange = () => {
        if (Number.isFinite(video.duration)) {
          finish(video.duration);
        }
      };
      video.currentTime = Number.MAX_SAFE_INTEGER;
    };
    video.src = src;
    video.load();
  });
}

/** Rejects videos over the length limit before they are uploaded. */
export async function assertVideoDurationAllowed(file: Blob) {
  const duration = await getVideoDuration(file);
  if (exceedsMaxVideoDuration(duration)) {
    throw new Error(
      `Videos can be at most ${MAX_VIDEO_DURATION_SECONDS / 60} minutes long`,
    );
  }
}
