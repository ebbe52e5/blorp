import { afterEach, expect, it, vi } from "vitest";
import {
  listSessionImports,
  removeSessionImport,
  requestSessionImport,
  retrySessionImport,
} from "./session-import-api";

const instance = "http://127.0.0.1:18536";

afterEach(() => vi.unstubAllGlobals());

it("queues the source URL and posting settings on the selected Lemmy instance", async () => {
  const request = {
    request_key: "69db6a7b-dae4-477c-8acc-073b67621601",
    source_url: "https://chatgpt.com/s/t_example",
    model_id: "gpt-6.2-sol",
    community_id: 12,
    nsfw: true,
    tag_ids: [5, 9],
  };
  const status = { id: 4, status: "queued", post_id: null, error: null };
  const fetch = vi.fn().mockResolvedValue(Response.json(status));
  vi.stubGlobal("fetch", fetch);

  await expect(
    requestSessionImport(instance, "test-jwt", { request }),
  ).resolves.toEqual(status);
  expect(fetch).toHaveBeenCalledWith(
    new URL("/api/v4/session_import", instance),
    {
      method: "POST",
      headers: new Headers({
        Authorization: "Bearer test-jwt",
        "Content-Type": "application/json",
      }),
      redirect: "error",
      body: JSON.stringify(request),
    },
  );
});

it("removes a failed import on the selected instance", async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ success: true }));
  vi.stubGlobal("fetch", fetch);

  await removeSessionImport(instance, "test-jwt", 4);
  expect(fetch).toHaveBeenCalledWith(
    new URL("/api/v4/session_import/4", instance),
    {
      method: "DELETE",
      headers: new Headers({ Authorization: "Bearer test-jwt" }),
      redirect: "error",
    },
  );
});

it("reads the job status with the selected account and a cancellable request", async () => {
  const status = {
    id: 4,
    status: "needs_review",
    post_id: null,
    error: "Rich components need to be restored.",
  };
  const fetch = vi.fn().mockResolvedValue(Response.json(status));
  vi.stubGlobal("fetch", fetch);
  const { signal } = new AbortController();

  await expect(
    requestSessionImport(instance, "test-jwt", { id: 4, signal }),
  ).resolves.toEqual(status);
  expect(fetch).toHaveBeenCalledWith(
    new URL("/api/v4/session_import/4", instance),
    {
      method: "GET",
      headers: new Headers({ Authorization: "Bearer test-jwt" }),
      redirect: "error",
      signal,
    },
  );
});

it("lists the selected account's import history and passes the older-page cursor", async () => {
  const history = {
    items: [
      {
        id: 4,
        source_url: "https://chatgpt.com/s/t_example",
        submitted_at: "2026-12-17T06:23:00Z",
        attempts: 1,
        status: "published",
        post_id: 2,
        error: null,
      },
    ],
    next_before_id: null,
  };
  const fetch = vi.fn().mockResolvedValue(Response.json(history));
  vi.stubGlobal("fetch", fetch);
  const { signal } = new AbortController();
  await expect(
    listSessionImports(instance, "test-jwt", 5, signal),
  ).resolves.toEqual(history);
  expect(fetch).toHaveBeenCalledWith(
    new URL("/api/v4/session_import/list?before_id=5", instance),
    {
      method: "GET",
      headers: new Headers({ Authorization: "Bearer test-jwt" }),
      redirect: "error",
      signal,
    },
  );
});

it("retries the existing import with its observed attempt count", async () => {
  const status = { id: 4, status: "queued", post_id: null, error: null };
  const fetch = vi.fn().mockResolvedValue(Response.json(status));
  vi.stubGlobal("fetch", fetch);

  await expect(retrySessionImport(instance, "test-jwt", 4, 3)).resolves.toEqual(
    status,
  );
  expect(fetch).toHaveBeenCalledWith(
    new URL("/api/v4/session_import/4/retry", instance),
    {
      method: "POST",
      headers: new Headers({
        Authorization: "Bearer test-jwt",
        "Content-Type": "application/json",
      }),
      redirect: "error",
      body: JSON.stringify({ attempts: 3 }),
    },
  );
});
