import { useEffect, useId, useState } from "react";
import { IoEllipsisHorizontal } from "react-icons/io5";
import { encodePostParam } from "@/src/apis/utils";
import { Button } from "@/src/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/src/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/src/components/ui/tooltip";
import { Link } from "@/src/routing/index";
import {
  listSessionImports,
  removeSessionImport,
  retrySessionImport,
  type SessionImportHistoryPage,
  type SessionImportStatus,
} from "./session-import-api";

export const SESSION_IMPORT_STATUS_LABELS: Record<
  SessionImportStatus["status"],
  string
> = {
  queued: "Import queued",
  processing: "Import processing",
  published: "Published",
  needs_review: "Needs review",
  failed: "Import failed",
};

const dateTimeFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

export function SessionImportHistory({
  instance,
  jwt,
  visible,
  latestJob,
  onRetry,
  onRemove,
  previewItems,
}: {
  instance: string;
  jwt?: string;
  visible: boolean;
  latestJob?: SessionImportStatus;
  onRetry: (job: SessionImportStatus) => void;
  onRemove: (id: number) => void;
  previewItems?: SessionImportHistoryPage["items"];
}) {
  const headingId = useId();
  const [pages, setPages] = useState<number[]>([]);
  const [history, setHistory] = useState<SessionImportHistoryPage>();
  const [loadFailed, setLoadFailed] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [actions, setActions] = useState<
    Partial<Record<number, "pending" | "retry-error" | "remove-error">>
  >({});
  const beforeId = pages.at(-1);
  const preview = previewItems !== undefined;
  const latestId = latestJob?.id;
  const latestStatus = latestJob?.status;

  useEffect(() => {
    if (!visible || preview || !jwt) {
      return;
    }
    const controller = new AbortController();
    let timer: number | undefined;
    const load = async () => {
      try {
        const page = await listSessionImports(
          instance,
          jwt,
          beforeId,
          controller.signal,
        );
        if (controller.signal.aborted) {
          return;
        }
        setHistory(page);
        setLoadFailed(false);
        if (
          page.items.some(
            ({ status }) => status === "queued" || status === "processing",
          )
        ) {
          timer = window.setTimeout(load, 3_000);
        }
      } catch {
        if (!controller.signal.aborted) {
          setLoadFailed(true);
        }
      }
    };
    void load();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [
    beforeId,
    instance,
    jwt,
    latestId,
    latestStatus,
    preview,
    refresh,
    visible,
  ]);

  const items = previewItems ?? history?.items;
  const nextBeforeId = history?.next_before_id ?? undefined;

  async function updateImport(
    id: number,
    action: "remove" | { attempts: number },
  ) {
    if (!jwt || actions[id] === "pending") {
      return;
    }
    setActions((current) => ({ ...current, [id]: "pending" }));
    try {
      const job =
        action === "remove"
          ? await removeSessionImport(instance, jwt, id)
          : await retrySessionImport(instance, jwt, id, action.attempts);
      if (job) {
        onRetry(job);
      } else {
        onRemove(id);
      }
      setHistory(
        (current) =>
          current && {
            ...current,
            items: job
              ? current.items.map((item) =>
                  item.id === id ? { ...item, ...job } : item,
                )
              : current.items.filter((item) => item.id !== id),
          },
      );
      setActions((current) => ({ ...current, [id]: undefined }));
    } catch {
      setActions((current) => ({
        ...current,
        [id]: action === "remove" ? "remove-error" : "retry-error",
      }));
    }
    setRefresh((value) => value + 1);
  }

  return (
    <section className="mt-6 space-y-3" aria-labelledby={headingId}>
      <h2 className="font-semibold" id={headingId}>
        Import history
      </h2>
      {loadFailed && (
        <div className="flex items-center gap-2 text-sm">
          <p role="alert" className="text-destructive">
            Could not load import history.
          </p>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => setRefresh((value) => value + 1)}
          >
            Retry
          </Button>
        </div>
      )}
      {!items && !loadFailed && (
        <p className="text-sm text-muted-foreground">Loading imports…</p>
      )}
      {items?.length === 0 && (
        <p className="text-sm text-muted-foreground">
          {pages.length > 0 ? "No imports on this page." : "No imports yet."}
        </p>
      )}
      {!!items?.length && (
        <table className="w-full table-fixed text-left text-sm">
          <thead className="text-muted-foreground">
            <tr className="border-b">
              <th scope="col" className="w-1/2 py-2 pr-2 font-medium">
                URL
              </th>
              <th scope="col" className="w-1/4 py-2 pr-2 font-medium">
                Submitted
              </th>
              <th scope="col" className="w-1/4 py-2 font-medium">
                Status
              </th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => {
              const failed =
                item.status === "failed" || item.status === "needs_review";
              return (
                <tr key={item.id} className="border-b align-top">
                  <td className="break-all py-2 pr-2">
                    <a
                      className="text-brand underline"
                      href={item.source_url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {item.source_url}
                    </a>
                  </td>
                  <td className="py-2 pr-2">
                    {item.submitted_at ? (
                      <time dateTime={item.submitted_at}>
                        {dateTimeFormat.format(new Date(item.submitted_at))}
                      </time>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="py-2">
                    {failed ? (
                      <div>
                        <div className="flex items-center gap-0.5">
                          <Tooltip>
                            <TooltipTrigger className="cursor-help text-destructive underline decoration-dotted underline-offset-2">
                              Failed
                            </TooltipTrigger>
                            <TooltipContent
                              role="tooltip"
                              className="break-words"
                            >
                              {item.error ?? "The import did not finish."}
                            </TooltipContent>
                          </Tooltip>
                          {!preview && (
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button
                                  type="button"
                                  size="icon"
                                  variant="ghost"
                                  className="size-7"
                                  aria-label="Import actions"
                                  disabled={actions[item.id] === "pending"}
                                >
                                  <IoEllipsisHorizontal aria-hidden="true" />
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end">
                                <DropdownMenuItem
                                  onSelect={() =>
                                    void updateImport(item.id, {
                                      attempts: item.attempts,
                                    })
                                  }
                                >
                                  Publish again
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                  variant="destructive"
                                  onSelect={() =>
                                    void updateImport(item.id, "remove")
                                  }
                                >
                                  Remove
                                </DropdownMenuItem>
                              </DropdownMenuContent>
                            </DropdownMenu>
                          )}
                        </div>
                        {(actions[item.id] === "retry-error" ||
                          actions[item.id] === "remove-error") && (
                          <p role="alert" className="text-xs text-destructive">
                            {actions[item.id] === "remove-error"
                              ? "Could not remove the import."
                              : "Could not retry the import."}
                          </p>
                        )}
                      </div>
                    ) : (
                      <p>
                        {SESSION_IMPORT_STATUS_LABELS[item.status]}
                        {preview && " (preview)"}
                      </p>
                    )}
                    {!failed && item.error && (
                      <p className="break-words text-muted-foreground">
                        {item.error}
                      </p>
                    )}
                    {item.post_id !== null && (
                      <Link
                        className="text-brand underline"
                        to="/home/posts/:post"
                        params={{
                          post: encodePostParam(
                            new URL(`/post/${item.post_id}`, instance).href,
                          ),
                        }}
                      >
                        Open post
                      </Link>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {(pages.length > 0 || nextBeforeId !== undefined) && (
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!pages.length}
            onClick={() => {
              setHistory(undefined);
              setLoadFailed(false);
              setPages((current) => current.slice(0, -1));
            }}
          >
            Newer
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={nextBeforeId === undefined}
            onClick={() => {
              if (nextBeforeId !== undefined) {
                setHistory(undefined);
                setLoadFailed(false);
                setPages((current) => [...current, nextBeforeId]);
              }
            }}
          >
            Older
          </Button>
        </div>
      )}
    </section>
  );
}
