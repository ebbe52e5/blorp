import z from "zod";

export type SessionImportRequest = {
  request_key: string;
  source_url: string;
  model_id: string;
  community_id: number;
  nsfw: boolean;
  tag_ids: number[];
};

const sessionImportStatus = z.object({
  id: z.number(),
  status: z.enum([
    "queued",
    "processing",
    "published",
    "needs_review",
    "failed",
  ]),
  post_id: z.number().nullable(),
  error: z.string().nullable(),
});

export type SessionImportStatus = z.infer<typeof sessionImportStatus>;

const sessionImportHistory = z.object({
  items: z.array(
    sessionImportStatus.extend({
      source_url: z
        .string()
        .url()
        .refine((url) => url.startsWith("https://chatgpt.com/")),
      submitted_at: z.string().datetime({ offset: true }).nullable(),
      attempts: z.number().int().nonnegative(),
    }),
  ),
  next_before_id: z.number().nullable(),
});

export type SessionImportHistoryPage = z.infer<typeof sessionImportHistory>;

async function sessionImportJson(
  endpoint: URL,
  jwt: string,
  init?: RequestInit,
): Promise<unknown> {
  const headers = new Headers(init?.headers);
  headers.set("Authorization", `Bearer ${jwt}`);
  const response = await fetch(endpoint, {
    ...init,
    headers,
    redirect: "error",
  });
  if (!response.ok) {
    throw new Error(`Session import request failed (${response.status}).`);
  }
  return response.json();
}

export async function requestSessionImport(
  instance: string,
  jwt: string,
  action:
    | { request: SessionImportRequest }
    | { id: number; signal: AbortSignal },
) {
  const enqueue = "request" in action;
  const endpoint = new URL(
    enqueue ? "/api/v4/session_import" : `/api/v4/session_import/${action.id}`,
    instance,
  );
  const data = await sessionImportJson(
    endpoint,
    jwt,
    enqueue
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(action.request),
        }
      : { method: "GET", signal: action.signal },
  );
  return sessionImportStatus.parse(data);
}

export async function listSessionImports(
  instance: string,
  jwt: string,
  beforeId: number | undefined,
  signal: AbortSignal,
) {
  const endpoint = new URL("/api/v4/session_import/list", instance);
  if (beforeId !== undefined) {
    endpoint.searchParams.set("before_id", String(beforeId));
  }
  return sessionImportHistory.parse(
    await sessionImportJson(endpoint, jwt, { method: "GET", signal }),
  );
}

export async function retrySessionImport(
  instance: string,
  jwt: string,
  id: number,
  attempts: number,
) {
  const endpoint = new URL(`/api/v4/session_import/${id}/retry`, instance);
  const result = await sessionImportJson(endpoint, jwt, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ attempts }),
  });
  return sessionImportStatus.parse(result);
}

export async function removeSessionImport(
  instance: string,
  jwt: string,
  id: number,
) {
  const endpoint = new URL(`/api/v4/session_import/${id}`, instance);
  const result = await sessionImportJson(endpoint, jwt, { method: "DELETE" });
  z.object({ success: z.literal(true) }).parse(result);
}
