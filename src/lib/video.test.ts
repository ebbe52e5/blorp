import { describe, test, expect, vi, afterEach, beforeEach } from "vitest";
import {
  assertVideoDurationAllowed,
  exceedsMaxVideoDuration,
  getVideoDuration,
  isVideoFile,
  isVideoUrl,
  MAX_VIDEO_DURATION_SECONDS,
} from "./video";

describe("isVideoFile", () => {
  test.each([
    ["video/mp4", true],
    ["video/quicktime", true],
    ["video/webm", true],
    ["image/png", false],
    ["image/gif", false],
    ["", false],
  ])("%s → %s", (type, expected) => {
    expect(isVideoFile(new File([], "f", { type }))).toBe(expected);
  });
});

describe("isVideoUrl", () => {
  test.each([
    ["https://zhifou.io/pictrs/image/0c7e6f0a.webm", true],
    ["https://zhifou.io/pictrs/image/0c7e6f0a.mp4", true],
    ["https://example.com/clip.MOV", true],
    ["https://example.com/clip.mp4?download=1", true],
    ["https://example.com/clip.mp4#t=10", true],
    ["https://zhifou.io/pictrs/image/a.png", false],
    ["https://example.com/mp4-player.html", false],
    ["", false],
    [null, false],
    [undefined, false],
  ])("%s → %s", (url, expected) => {
    expect(isVideoUrl(url)).toBe(expected);
  });
});

describe("exceedsMaxVideoDuration", () => {
  test("the limit is three minutes", () => {
    expect(MAX_VIDEO_DURATION_SECONDS).toBe(180);
  });

  test.each([
    [0, false],
    [179.9, false],
    [180, false],
    [180.1, true],
    [600, true],
  ])("%s seconds → %s", (seconds, expected) => {
    expect(exceedsMaxVideoDuration(seconds)).toBe(expected);
  });
});

describe("getVideoDuration", () => {
  let video: HTMLVideoElement;
  let duration: number;

  beforeEach(() => {
    duration = NaN;
    // jsdom can't decode media, so drive the element's events by hand
    video = document.createElement("video");
    Object.defineProperty(video, "duration", { get: () => duration });
    vi.spyOn(video, "load").mockImplementation(() => {});
    const createElement = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation(
      (tag: string, options?: ElementCreationOptions) =>
        tag === "video" ? video : createElement(tag, options),
    );
    URL.createObjectURL = vi.fn(() => "blob:video");
    URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const file = () => new File([], "clip.mp4", { type: "video/mp4" });

  test("resolves with the duration from the metadata", async () => {
    const result = getVideoDuration(file());
    duration = 42.5;
    video.dispatchEvent(new Event("loadedmetadata"));
    await expect(result).resolves.toBe(42.5);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:video");
  });

  test("waits for the real duration when the metadata has none", async () => {
    const result = getVideoDuration(file());
    duration = Infinity;
    video.dispatchEvent(new Event("loadedmetadata"));
    duration = 200;
    video.dispatchEvent(new Event("durationchange"));
    await expect(result).resolves.toBe(200);
  });

  test("rejects when the video can't be read", async () => {
    const result = getVideoDuration(file());
    video.dispatchEvent(new Event("error"));
    await expect(result).rejects.toThrow("Couldn't read the video's length");
  });

  test("assertVideoDurationAllowed rejects videos over three minutes", async () => {
    const result = assertVideoDurationAllowed(file());
    duration = 181;
    video.dispatchEvent(new Event("loadedmetadata"));
    await expect(result).rejects.toThrow(
      "Videos can be at most 3 minutes long",
    );
  });

  test("assertVideoDurationAllowed accepts videos up to three minutes", async () => {
    const result = assertVideoDurationAllowed(file());
    duration = 180;
    video.dispatchEvent(new Event("loadedmetadata"));
    await expect(result).resolves.toBeUndefined();
  });
});
