import { beforeEach, describe, expect, test } from "vitest";
import fetchMock, { manageFetchMockGlobally } from "@fetch-mock/vitest";
import { LemmyV4Api } from "./lemmy-v4";
import { LemmyV3Api } from "./lemmy-v3";
import { PieFedApi } from "./piefed";
import { Errors, INIT_PAGE_TOKEN } from "./api-blueprint";

manageFetchMockGlobally();

const INSTANCE = "https://lemmy.example";

function lastCall() {
  const call = fetchMock.callHistory.lastCall();
  return {
    url: new URL(String(call?.url)),
    method: call?.options.method,
    body: call?.options.body ? JSON.parse(String(call.options.body)) : null,
  };
}

describe("LemmyV4Api media uploads", () => {
  let api: LemmyV4Api;

  const mockRoute = (path: string, body: unknown, method?: string) =>
    fetchMock
      .mockGlobal()
      .route(
        ({ url, options }) =>
          url.split("?")[0]!.endsWith(path) &&
          (!method || options.method === method),
        JSON.stringify(body),
      );

  beforeEach(() => {
    fetchMock.removeRoutes().clearHistory();
    api = new LemmyV4Api({
      instance: INSTANCE,
      jwt: "jwt",
      softwareVersion: "1.0.0",
    });
  });

  test("lists uploads as image urls", async () => {
    mockRoute("/api/v4/account/media/list", {
      items: [
        {
          local_image: {
            pictrs_alias: "0c7e6f0a.webm",
            published_at: "2026-12-07T02:30:00Z",
            person_id: 1,
          },
          person: {},
          in_use: true,
        },
        {
          local_image: {
            pictrs_alias: "b1d2.webp",
            published_at: "2026-12-06T08:00:00Z",
            person_id: 1,
            thumbnail_for_post_id: 7,
          },
          person: {},
          post: { ap_id: `${INSTANCE}/post/7`, name: "A post" },
        },
      ],
      next_page: "next",
    });

    const res = await api.getMediaUploads({ pageCursor: INIT_PAGE_TOKEN });

    const { url } = lastCall();
    expect(url.pathname).toBe("/api/v4/account/media/list");
    expect(url.searchParams.has("page_cursor")).toBe(false);
    expect(url.searchParams.get("limit")).toBe("20");
    expect(res.uploads).toEqual([
      {
        url: `${INSTANCE}/api/v4/image/0c7e6f0a.webm`,
        createdAt: "2026-12-07T02:30:00Z",
        thumbnailForPost: null,
        inUse: true,
      },
      {
        url: `${INSTANCE}/api/v4/image/b1d2.webp`,
        createdAt: "2026-12-06T08:00:00Z",
        thumbnailForPost: { apId: `${INSTANCE}/post/7`, title: "A post" },
        // Stock Lemmy doesn't send in_use
        inUse: false,
      },
    ]);
    expect(res.nextCursor).toBe("next");
  });

  test("passes the page cursor on", async () => {
    mockRoute("/api/v4/account/media/list", { items: [] });

    const res = await api.getMediaUploads({ pageCursor: "next" });

    expect(lastCall().url.searchParams.get("page_cursor")).toBe("next");
    expect(res.nextCursor).toBeNull();
  });

  test("deletes an upload by its filename", async () => {
    mockRoute("/api/v4/account/media", { success: true }, "delete");

    await api.deleteImage({ url: `${INSTANCE}/api/v4/image/0c7e6f0a.webm` });

    const { url, method, body } = lastCall();
    expect(url.pathname).toBe("/api/v4/account/media");
    expect(method).toBe("delete");
    expect(body).toEqual({ filename: "0c7e6f0a.webm" });
  });

  test("surfaces the fork's image_in_use error", async () => {
    fetchMock
      .mockGlobal()
      .route(({ url }) => url.endsWith("/api/v4/account/media"), {
        status: 400,
        body: JSON.stringify({ error: "image_in_use" }),
      });

    await expect(
      api.deleteImage({ url: `${INSTANCE}/api/v4/image/0c7e6f0a.webm` }),
    ).rejects.toMatchObject({ name: "image_in_use" });
  });
});

describe("media uploads on other backends", () => {
  test("Lemmy v3 and PieFed aren't supported", async () => {
    for (const api of [
      new LemmyV3Api({ instance: INSTANCE, softwareVersion: "0.19" }),
      new PieFedApi({ instance: INSTANCE, softwareVersion: "1.0" }),
    ]) {
      await expect(api.getMediaUploads()).rejects.toBe(Errors.NOT_IMPLEMENTED);
      await expect(api.deleteImage()).rejects.toBe(Errors.NOT_IMPLEMENTED);
    }
  });
});
