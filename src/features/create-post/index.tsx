import { ContentGutters } from "../../components/gutters";
import { useRecentCommunitiesStore } from "../../stores/recent-communities";
import { memo, useCallback, useEffect, useId, useState } from "react";
import {
  Draft,
  useCreatePostStore,
  useFlairLookup,
} from "../../stores/create-post";
import { VirtualList } from "@/src/components/virtual-list";
import { CommunityCard } from "../../components/communities/community-card";
import {
  useCommunityQuery,
  useCreatePostMutation,
  useEditPostMutation,
  useInstanceSoftwareQuery,
  useLinkMetadataMutation,
  useListCommunitiesQuery,
  useSearchQuery,
  useSoftware,
  useUploadImageMutation,
} from "../../queries";
import { supportsPollCreation } from "../../apis/support";
import { Forms, Handle, Schemas } from "../../apis/api-blueprint";
import _ from "lodash";
import {
  IonButton,
  IonContent,
  IonHeader,
  IonIcon,
  IonModal,
  IonTitle,
  IonToolbar,
  useIonAlert,
} from "@ionic/react";
import { MarkdownEditor } from "../../components/markdown/editor";
import { Button, LoadingButton } from "../../components/ui/button";
import { close } from "ionicons/icons";
import { FaCheck, FaChevronDown, FaRegImage } from "react-icons/fa6";
import { Input } from "../../components/ui/input";
import { ToggleGroup, ToggleGroupItem } from "@/src/components/ui/toggle-group";
import { useDropzone } from "react-dropzone";
import { UserDropdown } from "../../components/nav";
import { Skeleton } from "../../components/ui/skeleton";
import { Label } from "@/src/components/ui/label";
import { cn, isNotNil } from "../../lib/utils";
import {
  isVideoFile,
  isVideoUrl,
  MAX_VIDEO_DURATION_SECONDS,
} from "../../lib/video";
import dayjs from "dayjs";
import localizedFormat from "dayjs/plugin/localizedFormat";
import { Link } from "@/src/routing/index";
import { v4 as uuid } from "uuid";
import { MdDelete } from "react-icons/md";
import { useMedia } from "../../hooks";
import { RelativeTime } from "../../components/relative-time";
import { Deferred } from "../../lib/deferred";
import { usePostFromStore } from "../../stores/posts";
import { getAccountActorId, getAccountSite, useAuth } from "../../stores/auth";
import { Sidebar, SidebarContent } from "../../components/sidebar";
import {
  isPostingRestrictedFor,
  needsToJoinBeforePosting,
  useCanPostInCommunity,
  useCommunitiesFromStore,
  useCommunityFromStore,
  usePostingPermissions,
} from "../../stores/communities";
import { ToolbarButtons } from "../../components/toolbar/toolbar-buttons";
import { MultiSelect } from "../../components/ui/multi-select";
import { Flair } from "../../components/flair";
import { Checkbox } from "@/src/components/ui/checkbox";
import { useFlairs } from "../../stores/flairs";
import { Page } from "../../components/page";
import { SimpleSelect } from "../../components/ui/simple-select";
import { Trash } from "../../components/icons";
import { Separator } from "../../components/ui/separator";
import { Context, useDraftEditorState } from "./use-draft-editor-state";
import { useShallow } from "zustand/shallow";
import { useContextSelector } from "use-context-selector";
import { parseHandle } from "../../apis/utils";
import { Textarea } from "@/src/components/ui/textarea";
import { NO_FOCUS_RING } from "@/src/features/create-community/shared";
import { SessionImportPreview } from "./session-import";

dayjs.extend(localizedFormat);

const POLL_UNIT_OPTIONS: {
  value: Forms.PollInput["endUnit"];
  label: string;
}[] = [
  { value: "minutes", label: "Minutes" },
  { value: "hours", label: "Hours" },
  { value: "days", label: "Days" },
  { value: "weeks", label: "Weeks" },
  { value: "months", label: "Months" },
  { value: "permanent", label: "Permanent" },
];

const EMPTY_ARR: never[] = [];

// Lemmy's POST_BODY_MAX_LENGTH. It counts UTF-16 code units, like
// String.length, so a Chinese character counts as one.
const LEMMY_POST_BODY_MAX_LENGTH = 50_000;
const POST_AUTHOR_MAX_LENGTH = 200;

function stripNewlines(value: string) {
  return value.replace(/[\r\n]+/g, " ");
}

const DraftCardMemoed = memo(function DraftCard({
  title,
  communityHandle: handle,
  createdAt,
  draftKey: key,
  onClickDraft,
  isActive,
  canDelete = false,
}: {
  title: string | undefined;
  communityHandle: string | undefined;
  createdAt: number;
  draftKey: string;
  onClickDraft: () => void;
  isActive: boolean;
  canDelete?: boolean;
}) {
  const resetState = useContextSelector(Context, (s) => s.reset);
  const deleteDraft = useCreatePostStore((s) => s.deleteDraft);
  const [alrt] = useIonAlert();
  return (
    <div className="relative">
      <Link
        to="/create_post"
        searchParams={`?id=${encodeURIComponent(key)}`}
        className={cn(
          "bg-background border px-3 py-2 gap-1 rounded-lg flex flex-col",
          isActive && "border-brand border-dashed bg-brand/10 dark:bg-brand/20",
        )}
        onClick={onClickDraft}
      >
        <div className="text-muted-foreground flex flex-row items-center text-sm gap-1 pr-3.5">
          <RelativeTime time={createdAt} />
          {handle && (
            <>
              <span>•</span>
              <span className="flex-1 overflow-hidden text-ellipsis break-words line-clamp-1">
                {handle}
              </span>
            </>
          )}
        </div>
        <span
          className={cn(
            "font-medium line-clamp-1 break-words",
            !title && "italic",
          )}
        >
          {title || "Untitled"}
        </span>
      </Link>
      {canDelete && (
        <button
          className="absolute top-2 right-2 text-destructive text-xl"
          onClick={async () => {
            try {
              const deferred = new Deferred();
              alrt({
                message: "Delete draft",
                buttons: [
                  {
                    text: "Cancel",
                    role: "cancel",
                    handler: () => deferred.reject(),
                  },
                  {
                    text: "OK",
                    role: "confirm",
                    handler: () => deferred.resolve(),
                  },
                ],
              });
              await deferred.promise;
              deleteDraft(key);
              resetState();
            } catch {}
          }}
        >
          <MdDelete />
        </button>
      )}
    </div>
  );
});

function UnsavedDraftCard({ onClickDraft }: { onClickDraft: () => void }) {
  const isInitState = useContextSelector(Context, (s) => s.isInitState);
  const draftId = useContextSelector(Context, (s) => s.draftId);
  const draft = useContextSelector(Context, (s) => s.draft);

  if (!isInitState || _.isNil(draftId) || _.isNil(draft)) {
    return null;
  }

  return (
    <DraftCardMemoed
      draftKey={draftId}
      title={draft.title}
      communityHandle={draft.communityHandle}
      createdAt={draft.createdAt}
      onClickDraft={onClickDraft}
      isActive
    />
  );
}

function StoredDraftCard({
  draftId,
  onClickDraft,
}: {
  draftId: string;
  onClickDraft: () => void;
}) {
  const draft = useCreatePostStore((s) => s.drafts[draftId]);
  const stateDraftId = useContextSelector(Context, (s) => s.draftId);

  if (!draft) {
    return null;
  }
  return (
    <DraftCardMemoed
      draftKey={draftId}
      title={draft.title}
      communityHandle={draft.communityHandle}
      createdAt={draft.createdAt}
      onClickDraft={onClickDraft}
      isActive={draftId === stateDraftId}
      canDelete
    />
  );
}

const DraftsSidebarMemoed = memo(function DraftsSidebar({
  onClickDraft,
}: {
  onClickDraft: () => void;
}) {
  const draftIds = useCreatePostStore(
    useShallow((s) =>
      _.entries(s.drafts)
        .sort(([_a, a], [_b, b]) => b.createdAt - a.createdAt)
        .map(([key]) => key),
    ),
  );
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-row justify-between items-center">
        <h2 className="font-bold">Drafts</h2>
        <Button size="sm" variant="outline" asChild>
          <Link
            to="/create_post"
            searchParams={`?id=${uuid()}`}
            onClick={onClickDraft}
          >
            New
          </Link>
        </Button>
      </div>
      <UnsavedDraftCard onClickDraft={onClickDraft} />
      {draftIds.map((id) => (
        <StoredDraftCard key={id} draftId={id} onClickDraft={onClickDraft} />
      ))}
    </div>
  );
});

const DEFAULT_POLL: Forms.PollInput = {
  endAmount: 7,
  endUnit: "days",
  mode: "single",
  localOnly: false,
  choices: [
    { id: 0, text: "", sortOrder: 0 },
    { id: 0, text: "", sortOrder: 1 },
  ],
};

function CreatePostInner() {
  const [showDrafts, setShowDrafts] = useState(false);
  const hideDrafts = useCallback(() => setShowDrafts(false), []);
  const media = useMedia();

  const draft = useContextSelector(Context, (s) => s.draft);
  const draftId = useContextSelector(Context, (s) => s.draftId);
  const patchDraft = useContextSelector(Context, (s) => s.patchDraft);
  const reset = useContextSelector(Context, (s) => s.reset);
  const [sessionDraftId, setSessionDraftId] = useState<string>();

  const id = useId();
  const [title, setTitle] = useState(draft.title ?? "");

  // Local input already matches draft updates, making this a no-op; this also
  // syncs title changes from switching drafts or link metadata.
  useEffect(() => {
    setTitle(draft.title ?? "");
  }, [draft.title]);

  useEffect(() => {
    if (media.md) {
      setShowDrafts(false);
    }
  }, [media.md]);

  const numDrafts = useCreatePostStore((s) => Object.keys(s.drafts).length);
  const isEdit = !!draft.apId;
  const deleteDraft = useCreatePostStore((s) => s.deleteDraft);

  useCommunityQuery({
    name: draft.communityHandle,
  });
  const community = useCommunityFromStore(draft.communityHandle);
  // Edits aren't restricted, only new posts
  const postingRestricted =
    !useCanPostInCommunity(draft.communityHandle ?? undefined) && !isEdit;
  // Lemmy only lets accepted followers post in a private community (and the
  // zhifou.io Lemmy fork in any community), and answers a private community's
  // outsiders with a bare not_found. Only known once the community was fetched
  // with the viewer's follow state, which is missing when the viewer never
  // followed it.
  const communityView = community?.communityView;
  const postingPermissions = usePostingPermissions();
  const followState =
    communityView?.optimisticSubscribed ?? communityView?.subscribed;
  const mustJoinFirst =
    !isEdit &&
    !!communityView &&
    needsToJoinBeforePosting(
      { ...communityView, subscribed: followState },
      postingPermissions,
    )
      ? (followState ?? "NotSubscribed")
      : null;
  const flairs = useFlairs(community?.flairs?.map((f) => f.id));
  const flairLookup = useFlairLookup(flairs);
  const selectedFlairs = draft.flairs?.map(flairLookup).filter(isNotNil) ?? [];

  const post = usePostFromStore(draft.apId ?? undefined);
  const myUserId = useAuth((s) => getAccountActorId(s.getSelectedAccount()));
  const sessionInstance = useAuth((s) => s.getSelectedAccount().instance);
  const sessionJwt = useAuth((s) => s.getSelectedAccount().jwt);
  const account = useAuth((s) => getAccountSite(s.getSelectedAccount())?.me);
  const canEdit = isEdit && post?.creatorApId && myUserId === post.creatorApId;
  const postOwner = post?.creatorHandle;
  // The existing follower-count capability identifies the zhifou.io Lemmy fork.
  const supportsAuthor = _.isNumber(account?.followerCount);
  const defaultAuthor =
    account?.displayName?.trim() || parseHandle(account?.handle).name || "";
  const authorName = draft.authorName ?? defaultAuthor;
  const authorEmpty = supportsAuthor && !authorName.trim();

  const communitySoftware = useInstanceSoftwareQuery({
    instance: parseHandle(draft.communityHandle).host,
  }).data;

  const softwareInfo = useSoftware();
  const { software } = softwareInfo;
  // The Session importer is specific to the zhifou.io Lemmy fork.
  const showSessionOption =
    (import.meta.env.DEV ||
      import.meta.env.MODE === "session-preview" ||
      import.meta.env["REACT_APP_ENABLE_SESSION_IMPORT"] === "1") &&
    supportsAuthor &&
    software === "lemmy" &&
    !isEdit;
  const isSession = showSessionOption && sessionDraftId === draftId;
  const isPoll = !isSession && draft.type === "poll";
  const showMediaPicker =
    !isSession && (draft.type === "media" || draft.type === "link");
  const bodyLength = draft.body?.length ?? 0;
  const bodyMaxLength =
    software === "lemmy" ? LEMMY_POST_BODY_MAX_LENGTH : undefined;
  const bodyTooLong = !!bodyMaxLength && bodyLength > bodyMaxLength;
  const showPollOption =
    (!isEdit
      ? supportsPollCreation({
          ...softwareInfo,
          communitySoftware,
        })
      : false) || draft.type === "poll";

  const patchPollChoice = (index: number, text: string) => {
    if (!draft.poll) {
      return;
    }
    const choices = draft.poll.choices.map((c, i) =>
      i === index ? { ...c, text } : c,
    );
    patchDraft({ poll: { ...draft.poll, choices } });
  };

  const addPollChoice = () => {
    if (!draft.poll) {
      return;
    }
    const choices = [
      ...draft.poll.choices,
      { id: 0, text: "", sortOrder: draft.poll.choices.length },
    ];
    patchDraft({ poll: { ...draft.poll, choices } });
  };

  const removePollChoice = (index: number) => {
    if (!draft.poll) {
      return;
    }
    const choices = draft.poll.choices
      .filter((_, i) => i !== index)
      .map((c, i) => ({ ...c, sortOrder: i }));
    patchDraft({ poll: { ...draft.poll, choices } });
  };

  const uploadImage = useUploadImageMutation();
  // A link post's upload is its thumbnail, which can't be a video
  const acceptsVideo = draft.type === "media";
  const mediaVideoUrl =
    draft.type === "media" &&
    !draft.thumbnailUrl &&
    draft.url &&
    isVideoUrl(draft.url)
      ? draft.url
      : null;
  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    accept: acceptsVideo ? { "image/*": [], "video/*": [] } : { "image/*": [] },
    onDrop: (files) => {
      const file = files[0];
      if (file) {
        uploadImage
          .mutateAsync({ image: file })
          .then((res) => {
            patchDraft(
              isVideoFile(file)
                ? { url: res.url, thumbnailUrl: undefined }
                : { thumbnailUrl: res.url },
            );
          })
          .catch((err) => console.log(err));
      }
    },
  });

  const [chooseCommunity, setChooseCommunity] = useState(false);
  const closeChooseCommunity = useCallback(() => setChooseCommunity(false), []);

  const createPost = useCreatePostMutation();
  const editPost = useEditPostMutation(draftId);
  const resetCreatePost = createPost.reset;
  const resetEditPost = editPost.reset;
  useEffect(() => {
    resetCreatePost();
    resetEditPost();
  }, [draftId, resetCreatePost, resetEditPost]);

  const [editingBody, setEditingBody] = useState(false);

  const linkMetadata = useLinkMetadataMutation();

  const parseUrl = (url: string) => {
    if (url) {
      linkMetadata
        .mutateAsync({
          url,
        })
        .then((meta) => {
          const patch: Partial<Draft> = {};
          if (!draft.title && meta.title) {
            patch.title = meta.title;
          }
          if (meta.imageUrl) {
            patch.thumbnailUrl = meta.imageUrl;
          }
          patchDraft(patch);
        });
    }
  };

  const getPostButton = (className: string) => (
    <LoadingButton
      size="sm"
      data-testid="submit-ordinary-post"
      className={className}
      onClick={() => {
        try {
          if (draft.communityHandle && !authorEmpty) {
            const submittedDraft = {
              ...draft,
              authorName: supportsAuthor ? authorName.trim() : undefined,
            };
            const cleanup = () => {
              deleteDraft(draftId);
              reset();
            };
            if (isEdit) {
              editPost.mutateAsync(submittedDraft).then(cleanup);
            } else {
              createPost.mutateAsync(submittedDraft).then(cleanup);
            }
          }
        } catch {
          // TODO: handle incomplete post data
        }
      }}
      disabled={
        !draft.communityHandle ||
        (isEdit && !canEdit) ||
        postingRestricted ||
        !!mustJoinFirst ||
        authorEmpty ||
        bodyTooLong ||
        (draft.type === "poll" &&
          (software === "lemmy" || communitySoftware === "lemmy"))
      }
      loading={
        isEdit
          ? editPost.isPending || editPost.isSuccess
          : createPost.isPending || createPost.isSuccess
      }
    >
      {isEdit ? "Update" : "Post"}
    </LoadingButton>
  );

  return (
    <Page requireLogin>
      <IonHeader>
        <IonToolbar>
          <ToolbarButtons side="left">
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setShowDrafts((s) => !s)}
              className="md:hidden"
            >
              {showDrafts
                ? "Back"
                : `Drafts${numDrafts > 0 ? ` (${numDrafts})` : ""}`}
            </Button>
          </ToolbarButtons>

          <IonTitle>{isEdit ? "Edit" : "Create"} post</IonTitle>

          <ToolbarButtons side="right">
            {!isSession &&
              getPostButton(cn("xl:hidden", showDrafts && "max-xl:hidden"))}
            <UserDropdown />
          </ToolbarButtons>
        </IonToolbar>
      </IonHeader>
      <IonContent>
        <ChooseCommunityMemoed
          isOpen={chooseCommunity && !isEdit}
          closeModal={closeChooseCommunity}
        />

        <ContentGutters className="max-md:h-full">
          {media.maxMd && showDrafts ? (
            <DraftsSidebarMemoed onClickDraft={hideDrafts} />
          ) : (
            <div className="flex flex-col gap-5 max-md:pt-3 md:py-6">
              {isEdit && !canEdit && (
                <span className="bg-amber-500/30 text-amber-500 py-2 px-3 rounded-lg">
                  {postOwner
                    ? `Switch to ${postOwner} to make edits.`
                    : "You cannot edit this post because it doesn't belong to the selected account."}
                </span>
              )}

              <button
                onClick={() => setChooseCommunity(true)}
                className="flex flex-row items-center gap-2 h-9 self-start"
                disabled={isEdit}
              >
                {draft.communityHandle ? (
                  <CommunityCard
                    communityHandle={draft.communityHandle}
                    disableLink
                  />
                ) : (
                  <span className="font-bold">Select a community</span>
                )}
                {!isEdit && <FaChevronDown className="text-brand" />}
              </button>
              {postingRestricted && !mustJoinFirst && (
                <p className="text-sm text-destructive">
                  Only moderators can post in this community.
                </p>
              )}
              {mustJoinFirst && (
                <p className="text-sm text-destructive">
                  {mustJoinFirst === "Pending"
                    ? "Your request to join this community hasn't been accepted yet. You can post once it is."
                    : communityView?.visibility === "private"
                      ? "This is a private community. Join it and wait for a moderator to approve you before posting."
                      : "Join this community before posting in it."}
                </p>
              )}

              <ToggleGroup
                type="single"
                variant="outline"
                size="sm"
                value={isSession ? "session" : draft.type}
                onValueChange={(val) => {
                  if (val === "session" && showSessionOption) {
                    setSessionDraftId(draftId);
                    return;
                  }
                  if (val) {
                    setSessionDraftId(undefined);
                    const patch: Partial<Draft> = {
                      type: val as Draft["type"],
                    };
                    if (
                      val === "poll" &&
                      (!draft.poll || !draft.poll.choices.length)
                    ) {
                      patch.poll = DEFAULT_POLL;
                    }
                    patchDraft(patch);
                  }
                }}
              >
                <ToggleGroupItem value="text">Text</ToggleGroupItem>
                <ToggleGroupItem value="media">Image</ToggleGroupItem>
                <ToggleGroupItem value="link">Link</ToggleGroupItem>
                {showPollOption && (
                  <ToggleGroupItem value="poll">Poll</ToggleGroupItem>
                )}
                {showSessionOption && (
                  <ToggleGroupItem value="session">Session</ToggleGroupItem>
                )}
              </ToggleGroup>

              {isPoll && software === "lemmy" && (
                <p className="text-sm text-destructive">
                  Lemmy doesn't support polls. Switch to a different post type
                  or use a PieFed account.
                </p>
              )}
              {isPoll && communitySoftware === "lemmy" && (
                <p className="text-sm text-destructive">
                  Lemmy communities don't support polls. Switch to a different
                  post type or use a PieFed community.
                </p>
              )}

              <div className="flex gap-5">
                <div className="gap-1.5 flex items-center">
                  <Checkbox
                    id={`${id}-nsfw`}
                    checked={draft.nsfw ?? false}
                    onCheckedChange={(nsfw) =>
                      patchDraft({
                        nsfw: nsfw === true,
                      })
                    }
                  />
                  <Label htmlFor={`${id}-nsfw`}>NSFW</Label>
                </div>

                {isPoll && (
                  <div className="flex items-center gap-1.5">
                    <Checkbox
                      id={`${id}-local`}
                      checked={draft.poll?.localOnly ?? false}
                      onCheckedChange={(v) =>
                        draft.poll &&
                        patchDraft({
                          poll: { ...draft.poll, localOnly: !!v },
                        })
                      }
                    />
                    <Label htmlFor={`${id}-local`}>Local voting only</Label>
                  </div>
                )}
              </div>

              {flairs && flairs.length > 0 && (
                <div className="gap-px flex flex-col">
                  <Label
                    htmlFor={`${id}-flair`}
                    className={cn(!draft.flairs?.length && "sr-only")}
                  >
                    {/* Lemmy calls these community tags */}
                    {software === "lemmy" ? "Tags" : "Post Flair"}
                  </Label>
                  <MultiSelect
                    id={`${id}-flair`}
                    onChange={(values) => {
                      patchDraft({
                        flairs: values,
                      });
                    }}
                    value={selectedFlairs}
                    options={flairs.map((flair) => ({
                      label: flair.title,
                      value: flair,
                    }))}
                    keyExtractor={(val) => val.apId ?? val.title}
                    placeholder={
                      software === "lemmy" ? "Add tags" : "Add Post Flair"
                    }
                    renderOption={(opt) => <Flair flair={opt.value} />}
                    buttonVariant="ghost"
                    buttonClassName="rounded-full -mx-3 px-2"
                  />
                </div>
              )}

              {isSession && !flairs?.length && (
                <Button
                  type="button"
                  variant="ghost"
                  disabled
                  className="self-start"
                >
                  Add tags
                </Button>
              )}

              {showSessionOption && (
                <div hidden={!isSession}>
                  <SessionImportPreview
                    key={`${sessionInstance}-${myUserId}-${draftId}`}
                    community={communityView}
                    nsfw={draft.nsfw ?? false}
                    tags={selectedFlairs}
                    disabled={postingRestricted || !!mustJoinFirst}
                    instance={sessionInstance}
                    jwt={sessionJwt}
                    visible={isSession}
                  />
                </div>
              )}

              {!isSession && draft.type === "link" && (
                <div className="gap-1 flex flex-col">
                  <Label htmlFor={`${id}-link`}>Link</Label>
                  <Input
                    wrapperClassName={NO_FOCUS_RING}
                    id={`${id}-link`}
                    placeholder="Link"
                    className="border-b border-border"
                    value={draft.url ?? ""}
                    onChange={(e) => patchDraft({ url: e.target.value })}
                    onBlur={() => draft.url && parseUrl(draft.url)}
                  />
                </div>
              )}

              <div className={cn("flex flex-col gap-1", isSession && "hidden")}>
                <Label htmlFor={`${id}-title`}>Title</Label>
                <Textarea
                  id={`${id}-title`}
                  data-testid="create-post-title"
                  placeholder="Title"
                  value={title}
                  aria-multiline="false"
                  // Styled like the Link Input: same border, text size and
                  // 36px single-line height, but it still grows when a long
                  // title wraps. No focus glow, like the inputs
                  // (NO_FOCUS_RING); Textarea uses focus-visible rather than
                  // focus-within.
                  className="min-h-9 py-[5px] md:py-[7px] dark:bg-transparent resize-none focus-visible:ring-0"
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                    }
                  }}
                  onInput={(e) => {
                    const title = stripNewlines(e.currentTarget.value);
                    setTitle(title);
                    patchDraft({
                      title,
                    });
                  }}
                />
              </div>

              {!isSession && supportsAuthor && (
                <div className="flex flex-col gap-1">
                  <Label htmlFor={`${id}-author`}>Author</Label>
                  <Input
                    id={`${id}-author`}
                    value={authorName}
                    required
                    maxLength={POST_AUTHOR_MAX_LENGTH}
                    aria-invalid={authorEmpty}
                    aria-describedby={
                      authorEmpty ? `${id}-author-error` : undefined
                    }
                    onChange={(event) =>
                      patchDraft({ authorName: event.target.value })
                    }
                  />
                  {authorEmpty && (
                    <p
                      id={`${id}-author-error`}
                      className="text-sm text-destructive"
                    >
                      Author is required.
                    </p>
                  )}
                </div>
              )}

              {showMediaPicker && (
                <div className="gap-2 flex flex-col">
                  <Label htmlFor={`${id}-media`}>
                    {acceptsVideo ? "Image or video" : "Image"}
                  </Label>
                  <div
                    {...getRootProps()}
                    className={cn(
                      "border-2 border-dashed flex flex-col items-center justify-center gap-2 p-1 px-2 cursor-pointer rounded-md self-start text-sm",
                      draft.type === "media" &&
                        "md:min-h-32 self-stretch p-2 text-base",
                    )}
                  >
                    <input id={`${id}-media`} {...getInputProps()} />
                    {draft.thumbnailUrl && !uploadImage.isPending && (
                      <img
                        src={draft.thumbnailUrl}
                        className="h-40 rounded-md"
                      />
                    )}
                    {mediaVideoUrl && !uploadImage.isPending && (
                      <video
                        src={mediaVideoUrl}
                        controls
                        playsInline
                        preload="metadata"
                        className="h-40 rounded-md"
                        // Keep the controls from opening the file picker
                        onClick={(e) => e.stopPropagation()}
                      />
                    )}
                    {uploadImage.isPending && (
                      <Skeleton className="h-40 aspect-square flex items-center justify-center">
                        <FaRegImage className="text-muted-foreground text-4xl" />
                      </Skeleton>
                    )}
                    {isDragActive ? (
                      <p>Drop the files here ...</p>
                    ) : (
                      <p className="text-muted-foreground">
                        {acceptsVideo
                          ? `Drop or upload an image or a video (up to ${MAX_VIDEO_DURATION_SECONDS / 60} minutes) here`
                          : "Drop or upload image here"}
                        {(draft.thumbnailUrl || mediaVideoUrl) && " to replace"}
                      </p>
                    )}
                  </div>
                  {!mediaVideoUrl &&
                    (draft.type === "media" || !!draft.thumbnailUrl) && (
                      <>
                        <Label htmlFor={`${id}-alt-text`}>Alt text</Label>
                        <Input
                          wrapperClassName={NO_FOCUS_RING}
                          id={`${id}-alt-text`}
                          data-testid="create-post-alt-text"
                          placeholder="Describe the image for screen readers"
                          value={draft.altText ?? ""}
                          onChange={(e) =>
                            patchDraft({
                              altText: e.target.value || null,
                            })
                          }
                        />
                      </>
                    )}
                </div>
              )}

              {isPoll && (
                <>
                  <div className="flex flex-col">
                    <Label className="mb-2">Poll Options</Label>
                    {draft.poll?.choices.map((choice, i) => (
                      <Input
                        key={choice.id || `new-${i}`}
                        placeholder={`Option ${i + 1}`}
                        value={choice.text}
                        onChange={(e) => patchPollChoice(i, e.target.value)}
                        wrapperClassName={cn(
                          "rounded-none h-10 pr-0.5 -mb-px bg-background focus-within:z-1",
                          NO_FOCUS_RING,
                          i === 0 && "rounded-t-lg",
                        )}
                        endAdornment={
                          (draft.poll?.choices.length ?? 0) > 2 && (
                            <Button
                              variant="ghost"
                              size="icon"
                              onClick={() => removePollChoice(i)}
                            >
                              <Trash />
                            </Button>
                          )
                        }
                      />
                    ))}
                    <Button
                      variant="outline"
                      className="w-full rounded-t-none rounded-b-lg h-10"
                      onClick={addPollChoice}
                    >
                      + Add Option
                    </Button>
                  </div>

                  <div className="flex justify-between items-center gap-3">
                    <div className="flex flex-col gap-2">
                      <Label>Voting Mode</Label>
                      <SimpleSelect
                        options={["single", "multiple"] as const}
                        value={draft.poll?.mode ?? "single"}
                        onChange={(mode) =>
                          draft.poll &&
                          patchDraft({
                            poll: {
                              ...draft.poll,
                              mode,
                            },
                          })
                        }
                        valueGetter={(opt) => opt}
                        labelGetter={(opt) => `${_.capitalize(opt)} choice`}
                      />
                    </div>

                    <Separator className="flex-1" />

                    <div className="flex flex-col gap-2">
                      <Label>Poll Duration</Label>
                      <div className="flex gap-2">
                        {draft.poll?.endUnit !== "permanent" && (
                          <Input
                            wrapperClassName={NO_FOCUS_RING}
                            type="number"
                            min="1"
                            step="any"
                            value={draft.poll?.endAmount ?? 7}
                            className="w-20"
                            onChange={(e) =>
                              draft.poll &&
                              patchDraft({
                                poll: {
                                  ...draft.poll,
                                  endAmount: parseFloat(e.target.value || "1"),
                                },
                              })
                            }
                          />
                        )}
                        <SimpleSelect
                          options={POLL_UNIT_OPTIONS}
                          value={draft.poll?.endUnit ?? "days"}
                          onChange={(o) =>
                            draft.poll &&
                            patchDraft({
                              poll: { ...draft.poll, endUnit: o.value },
                            })
                          }
                          valueGetter={(o) => o.value}
                          labelGetter={(o) => o.label}
                        />
                      </div>
                    </div>
                  </div>
                </>
              )}

              <div
                className={cn(
                  "gap-2 flex flex-col flex-1",
                  isSession && "hidden",
                )}
              >
                <Label htmlFor={`${id}-body`}>Body</Label>
                <MarkdownEditor
                  id={`${id}-body`}
                  content={draft.body ?? ""}
                  onChange={(body) =>
                    patchDraft({
                      body,
                    })
                  }
                  className="md:border md:rounded-lg md:shadow-xs max-md:-mx-3.5 max-md:flex-1"
                  placeholder="Write something..."
                  onFocus={() => setEditingBody(true)}
                  onBlur={() => setEditingBody(false)}
                  hideMenu={
                    !editingBody && draft.type !== "text" && !draft.body?.trim()
                  }
                />
                {bodyLength > 0 && (
                  <p
                    className={cn(
                      "flex flex-wrap justify-end gap-x-2 text-xs text-muted-foreground",
                      bodyTooLong && "text-destructive",
                    )}
                    data-testid="create-post-body-length"
                  >
                    {bodyTooLong && (
                      <span>
                        Too long by{" "}
                        {(bodyLength - bodyMaxLength).toLocaleString()}{" "}
                        {bodyLength - bodyMaxLength === 1
                          ? "character"
                          : "characters"}
                        . Split it into multiple posts.
                      </span>
                    )}
                    <span className="whitespace-nowrap">
                      {bodyLength.toLocaleString()}
                      {bodyMaxLength && ` / ${bodyMaxLength.toLocaleString()}`}
                    </span>
                  </p>
                )}
              </div>

              {!isSession && getPostButton("self-end max-xl:hidden")}
            </div>
          )}

          <Sidebar>
            <SidebarContent className="p-4 dark:px-0">
              <DraftsSidebarMemoed onClickDraft={hideDrafts} />
            </SidebarContent>
          </Sidebar>
        </ContentGutters>
      </IonContent>
    </Page>
  );
}

const ChooseCommunityMemoed = memo(function ChooseCommunity({
  isOpen,
  closeModal,
}: {
  isOpen: boolean;
  closeModal: () => void;
}) {
  const recentCommunities = useRecentCommunitiesStore();

  const [searchFocused, setSeachFocused] = useState(false);
  const [search, setSearch] = useState("");
  const debouncedSetSearch = useCallback(_.debounce(setSearch, 500), []);

  const draft = useContextSelector(Context, (s) => s.draft);
  const patchDraft = useContextSelector(Context, (s) => s.patchDraft);

  const subscribedCommunitiesRes = useListCommunitiesQuery({
    type: "Subscribed",
  });
  const subscribedCommunities = useCommunitiesFromStore(
    subscribedCommunitiesRes.data?.pages
      .flatMap((p) => p.communities)
      .sort((a, b) => a.localeCompare(b)) ?? EMPTY_ARR,
  );

  const searchResultsRes = useSearchQuery({
    q: search,
    type: "Communities",
    sort: "TopAll",
  });

  const selectedCommunityData = useCommunityFromStore(
    draft.communityHandle ?? undefined,
  );
  const selectedCommunity = selectedCommunityData?.communityView ?? null;

  const searchResultsCommunities =
    searchResultsRes.data?.pages.flatMap((p) =>
      p.communities.map((handle) => ({ handle })),
    ) ?? EMPTY_ARR;

  let data: (
    | { handle: Handle }
    | "Selected"
    | "Recent"
    | "Subscribed"
    | "Search results"
  )[] = [];

  if (recentCommunities.recentlyVisited.length > 0) {
    data.push("Recent", ...recentCommunities.recentlyVisited.slice(0, 5));
  }

  if (subscribedCommunities && recentCommunities.recentlyVisited.length > 0) {
    data.push(
      "Subscribed",
      ...subscribedCommunities.map((c) => ({ handle: c.communityView.handle })),
    );
  }

  if (search || searchFocused) {
    data = ["Search results", ...searchResultsCommunities];
  } else if (data.length === 0) {
    // If the list is empty, we should this
    data.push("Search results", ...searchResultsCommunities);
  }

  if (selectedCommunity) {
    data.unshift("Selected", selectedCommunity);
  }

  // Hide communities we'd have to join first, and ones that only let their
  // moderators post, unless we're one.
  // Recent entries are snapshots, so prefer the cached community when there is
  // one. The selected community stays, and the form explains why it can't post.
  const postingPermissions = usePostingPermissions();
  const listedCommunities = useCommunitiesFromStore(
    data.flatMap((item) => (typeof item === "string" ? [] : [item.handle])),
  );
  data = data.filter((item) => {
    if (typeof item === "string" || item === selectedCommunity) {
      return true;
    }
    const community: Pick<Schemas.Community, "handle"> &
      Partial<
        Pick<
          Schemas.Community,
          "postingRestrictedToMods" | "visibility" | "subscribed"
        >
      > =
      listedCommunities?.find((c) => c.communityView.handle === item.handle)
        ?.communityView ?? item;
    return !isPostingRestrictedFor(community, postingPermissions);
  });
  // Drop section headings that no longer have communities under them
  data = data.filter(
    (item, i) => typeof item !== "string" || typeof data[i + 1] === "object",
  );

  data = _.uniqBy(data, (item) => {
    if (typeof item === "string") {
      return item;
    }
    return item.handle;
  });

  return (
    <IonModal isOpen={isOpen} onWillDismiss={closeModal}>
      <IonHeader>
        <IonToolbar>
          <ToolbarButtons side="left">
            <IonButton onClick={closeModal}>
              <IonIcon icon={close} />
            </IonButton>
          </ToolbarButtons>

          <IonTitle>Choose Community</IonTitle>
        </IonToolbar>
      </IonHeader>
      <IonContent scrollY={false}>
        <VirtualList
          className="h-full"
          data={data}
          stickyIndicies={[0]}
          header={[
            <ContentGutters className="bg-background" key="header-search">
              <div className="border-b-[.5px] py-2">
                <Input
                  wrapperClassName={NO_FOCUS_RING}
                  placeholder="Search communities"
                  defaultValue={search}
                  onChange={(e) => debouncedSetSearch(e.target.value)}
                  onFocus={() => setSeachFocused(true)}
                  onBlur={() => setSeachFocused(false)}
                />
              </div>
            </ContentGutters>,
          ]}
          renderItem={({ item }) => {
            if (typeof item === "string") {
              return (
                <ContentGutters className="py-2">
                  <span className="text-muted-foreground text-sm">{item}</span>
                </ContentGutters>
              );
            }

            return (
              <ContentGutters className="cursor-pointer">
                <button
                  onClick={() => {
                    patchDraft({
                      communityHandle: item.handle,
                      flairs:
                        draft.communityHandle === item.handle
                          ? draft.flairs
                          : [],
                    });
                    closeModal();
                  }}
                  className="flex flex-row items-center gap-2"
                  disabled={!!draft.apId}
                >
                  <CommunityCard communityHandle={item.handle} disableLink />
                  {draft.communityHandle &&
                    item.handle === draft.communityHandle && (
                      <FaCheck className="text-brand" />
                    )}
                </button>
              </ContentGutters>
            );
          }}
          estimatedItemSize={50}
        />
      </IonContent>
    </IonModal>
  );
});

export function CreatePost() {
  const state = useDraftEditorState();
  return (
    <Context.Provider value={state}>
      <CreatePostInner />
    </Context.Provider>
  );
}
