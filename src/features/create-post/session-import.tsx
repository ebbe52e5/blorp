import { useEffect, useId, useRef, useState } from "react";
import type { Schemas } from "@/src/apis/api-blueprint";
import { encodePostParam } from "@/src/apis/utils";
import { Button } from "@/src/components/ui/button";
import { Input } from "@/src/components/ui/input";
import { Label } from "@/src/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/src/components/ui/select";
import { v4 as uuid } from "uuid";
import { Link } from "@/src/routing/index";
import {
  requestSessionImport,
  type SessionImportStatus,
} from "./session-import-api";
import {
  SESSION_IMPORT_STATUS_LABELS,
  SessionImportHistory,
} from "./session-import-history";

const OPENAI_MODELS = [
  { id: "gpt-6.3-astra", label: "GPT-6.3 Astra" },
  { id: "gpt-6.2-astra", label: "GPT-6.2 Astra" },
  { id: "gpt-6.2-sol", label: "GPT-6.2 Sol" },
  { id: "gpt-6.1-sol", label: "GPT-6.1 Sol" },
  { id: "gpt-6", label: "GPT-6" },
  { id: "gpt-5.6-sol", label: "GPT-5.6 Sol" },
  { id: "gpt-5.5", label: "GPT-5.5" },
  { id: "gpt-5.4", label: "GPT-5.4" },
  { id: "chatgpt-unknown", label: "ChatGPT (model unknown)" },
] as const;

type SessionCommunity = Pick<Schemas.Community, "id" | "handle" | "visibility">;
type SessionImportRequest = {
  sourceUrl: string;
  provider: "chatgpt";
  modelId: (typeof OPENAI_MODELS)[number]["id"];
  authorName: string;
  communityId: number;
  nsfw: boolean;
  tagIds: number[];
};

type Preview = {
  id: number;
  submittedAt: string;
  request: SessionImportRequest;
  community: SessionCommunity;
  tags: string[];
  stage: "queued" | "processing" | "complete";
};

const VISIBILITY_LABELS: Record<
  NonNullable<SessionCommunity["visibility"]>,
  string
> = {
  public: "Public",
  unlisted: "Unlisted",
  private: "Private",
  local_only_public: "Local only",
  local_only_private: "Local accounts only",
};

function parseChatGptShareUrl(value: string) {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (
    url.origin !== "https://chatgpt.com" ||
    url.username ||
    url.password ||
    !/^\/(?:share|s)\/[a-zA-Z0-9_-]+\/?$/.test(url.pathname)
  ) {
    return null;
  }
  return url.origin + url.pathname.replace(/\/$/, "");
}

export function SessionImportPreview({
  community,
  nsfw,
  tags,
  disabled,
  instance,
  jwt,
  visible,
}: {
  community: SessionCommunity | undefined;
  nsfw: boolean;
  tags: Schemas.Flair[];
  disabled: boolean;
  instance: string;
  jwt?: string;
  visible: boolean;
}) {
  const id = useId();
  const [url, setUrl] = useState("");
  const [modelId, setModelId] = useState("");
  const [previews, setPreviews] = useState<Preview[]>([]);
  const preview = previews[0];
  const [job, setJob] = useState<SessionImportStatus>();
  const [requestError, setRequestError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);
  const lastRequest = useRef<{ fields: string; key: string }>(undefined);
  const isPreview = import.meta.env.MODE === "session-preview";
  const sourceUrl = parseChatGptShareUrl(url);
  const model = OPENAI_MODELS.find((option) => option.id === modelId);
  const urlInvalid = url.trim().length > 0 && !sourceUrl;
  const pending =
    submitting ||
    preview?.stage === "queued" ||
    preview?.stage === "processing" ||
    job?.status === "queued" ||
    job?.status === "processing";

  useEffect(() => {
    if (!preview || preview.stage === "complete") {
      return;
    }
    const stage = preview.stage === "queued" ? "processing" : "complete";
    const timeout = window.setTimeout(() => {
      setPreviews((current) =>
        current.map((entry) =>
          entry.id === preview.id ? { ...entry, stage } : entry,
        ),
      );
    }, 750);
    return () => window.clearTimeout(timeout);
  }, [preview]);

  useEffect(() => {
    if (
      !visible ||
      !jwt ||
      !job ||
      (job.status !== "queued" && job.status !== "processing")
    ) {
      return;
    }
    const controller = new AbortController();
    let timer: number;
    const poll = () => {
      void requestSessionImport(instance, jwt, {
        id: job.id,
        signal: controller.signal,
      }).then(
        (nextJob) => {
          if (!controller.signal.aborted) {
            setRequestError(undefined);
            setJob(nextJob);
          }
        },
        () => {
          if (!controller.signal.aborted) {
            setRequestError("Cannot check import status right now. Retrying.");
            timer = window.setTimeout(poll, 2_000);
          }
        },
      );
    };
    timer = window.setTimeout(poll, 2_000);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [instance, jwt, job, visible]);

  return (
    <>
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!sourceUrl || !model || !community || disabled || pending) {
            return;
          }
          if (!isPreview && jwt) {
            const fields = {
              source_url: sourceUrl,
              model_id: model.id,
              community_id: community.id,
              nsfw,
              tag_ids: tags.map((tag) => tag.id).sort((a, b) => a - b),
            };
            const fingerprint = JSON.stringify(fields);
            const requestKey =
              job?.status !== "failed" &&
              lastRequest.current?.fields === fingerprint
                ? lastRequest.current.key
                : uuid();
            lastRequest.current = { fields: fingerprint, key: requestKey };
            setSubmitting(true);
            setRequestError(undefined);
            void requestSessionImport(instance, jwt, {
              request: { ...fields, request_key: requestKey },
            })
              .then(setJob, (error: unknown) =>
                setRequestError(
                  error instanceof Error
                    ? error.message
                    : "Could not queue the import.",
                ),
              )
              .finally(() => setSubmitting(false));
            return;
          }
          if (!isPreview) {
            return;
          }
          setPreviews((current) => [
            {
              id: (current[0]?.id ?? 0) + 1,
              submittedAt: new Date().toISOString(),
              request: {
                sourceUrl,
                provider: "chatgpt",
                modelId: model.id,
                authorName: model.label,
                communityId: community.id,
                nsfw,
                tagIds: tags.map((tag) => tag.id),
              },
              community,
              tags: tags.map((tag) => tag.title),
              stage: "queued",
            },
            ...current,
          ]);
        }}
      >
        <div className="flex flex-col gap-1">
          <Label htmlFor={`${id}-url`}>Session URL</Label>
          <Input
            id={`${id}-url`}
            type="url"
            autoCapitalize="none"
            autoComplete="off"
            spellCheck={false}
            value={url}
            required
            aria-invalid={urlInvalid}
            aria-describedby={`${id}-url-help`}
            placeholder="https://chatgpt.com/share/…"
            onChange={(event) => setUrl(event.target.value)}
          />
          <p
            id={`${id}-url-help`}
            className={
              urlInvalid
                ? "text-sm text-destructive"
                : "text-sm text-muted-foreground"
            }
          >
            {urlInvalid
              ? "Enter a public ChatGPT share link (/share/… or /s/…)."
              : "Paste a public ChatGPT share link."}
          </p>
        </div>

        <div className="flex flex-col gap-1">
          <Label htmlFor={`${id}-author`}>Author</Label>
          <Select value={modelId} onValueChange={setModelId} required>
            <SelectTrigger id={`${id}-author`} className="w-full">
              <SelectValue placeholder="Select an OpenAI model" />
            </SelectTrigger>
            <SelectContent>
              {OPENAI_MODELS.map((option) => (
                <SelectItem key={option.id} value={option.id}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {community && (
          <p className="text-sm text-muted-foreground">
            Destination: {community.handle}
            {community.visibility &&
              ` · ${VISIBILITY_LABELS[community.visibility]}`}
          </p>
        )}
        {isPreview && (
          <p className="text-sm text-muted-foreground">
            Frontend preview. This simulates importing and publishing.
          </p>
        )}
        <Button
          type="submit"
          className="self-end"
          disabled={
            !sourceUrl ||
            !model ||
            !community ||
            disabled ||
            pending ||
            (!isPreview && !jwt)
          }
        >
          {isPreview ? "Preview import" : "Import and publish"}
        </Button>
        {requestError && (
          <p role="alert" className="text-sm text-destructive">
            {requestError}
          </p>
        )}
        {job && (
          <div
            role="status"
            className="space-y-1 rounded-md border p-3 text-sm"
          >
            <p className="font-medium">
              {SESSION_IMPORT_STATUS_LABELS[job.status]}
            </p>
            {job.error && <p>{job.error}</p>}
            {job.post_id !== null && (
              <Link
                className="text-brand underline"
                to="/home/posts/:post"
                params={{
                  post: encodePostParam(
                    new URL(`/post/${job.post_id}`, instance).href,
                  ),
                }}
              >
                Open post
              </Link>
            )}
          </div>
        )}
        {preview && (
          <div role="status" className="rounded-md border p-3 text-sm">
            <p className="font-medium">
              {preview.stage === "queued"
                ? "Import queued (preview)"
                : preview.stage === "processing"
                  ? "Import processing (preview)"
                  : "Preview complete"}
            </p>
            <p>
              {preview.request.authorName} · {preview.community.handle}
            </p>
            {preview.request.nsfw && <p>NSFW</p>}
            {preview.tags.length > 0 && <p>Tags: {preview.tags.join(", ")}</p>}
          </div>
        )}
      </form>
      <SessionImportHistory
        instance={instance}
        jwt={jwt}
        visible={visible}
        latestJob={job}
        onRetry={(retried) =>
          setJob((current) => (current?.id === retried.id ? retried : current))
        }
        onRemove={(id) =>
          setJob((current) => (current?.id === id ? undefined : current))
        }
        previewItems={
          isPreview
            ? previews.map((entry) => ({
                id: entry.id,
                source_url: entry.request.sourceUrl,
                submitted_at: entry.submittedAt,
                attempts: 0,
                status: entry.stage === "complete" ? "published" : entry.stage,
                post_id: null,
                error: null,
              }))
            : undefined
        }
      />
    </>
  );
}
