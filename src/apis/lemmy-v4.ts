import { env } from "@/src/env";
import * as lemmyV4 from "lemmy-v4";
import * as lemmyV3 from "lemmy-v3";
import {
  ApiBlueprint,
  Errors,
  Forms,
  Handle,
  INIT_PAGE_TOKEN,
  RequestOptions,
  resolveObjectResponseSchema,
  Schemas,
  Software,
} from "./api-blueprint";
import {
  createHandle,
  getFlairLookup,
  shrinkBlockedCommunity,
  shrinkBlockedPerson,
} from "./utils";
import _ from "lodash";
import { exhaustiveList, isErrorLike, ErrorLike } from "../lib/utils";
import { getCommunityTagColors } from "../lib/community-tag-colors";
import { getIdFromLocalApId } from "./lemmy-common";
import { parseHandle } from "../lib/handle";

function translateError(err: ErrorLike): Error {
  const name = err.name.trim().toLowerCase();
  const msg = err.message.trim().toLowerCase();

  // Not found errors
  if (
    name === "couldnt_find_object" ||
    name === "couldnt_find_community" ||
    msg === "federation disabled" ||
    name === "resolve_object_failed"
  ) {
    return Errors.OBJECT_NOT_FOUND;
  }

  // MFA errors
  if (
    name.includes("missing_totp_token") ||
    msg.includes("missing_totp_token")
  ) {
    return Errors.MFA_REQUIRED;
  }

  return err;
}

async function translateErrors<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw isErrorLike(err) ? translateError(err) : err;
  }
}

function remapEnum<Value extends PropertyKey, Output>(
  value: Value,
  newEnum: Record<Value, Output>,
) {
  return newEnum[value as never] as Output;
}

function unwrapResponsData<T>(request: lemmyV4.RequestState<T>): T;
function unwrapResponsData<T>(
  request: lemmyV4.RequestState<T> | null,
): T | null;
function unwrapResponsData<T>(
  request: lemmyV4.RequestState<T> | null,
): T | null {
  if (request === null) {
    return null;
  }
  if (request.state === "empty") {
    throw Errors.OBJECT_NOT_FOUND;
  } else if (request.state === "failed") {
    throw request.err;
  } else if (request.state !== "success") {
    throw new Error("an unexpected error occured");
  }
  return request.data;
}

type UnwrapRequestState<T> = T extends null
  ? null
  : T extends { state: "success"; data: infer U }
    ? U
    : never;

function unwrapResponseDataTuple<T extends readonly unknown[]>(
  requests: readonly [...T],
): { [K in keyof T]: UnwrapRequestState<T[K]> } {
  return (requests as readonly (lemmyV4.RequestState<unknown> | null)[]).map(
    unwrapResponsData,
  ) as never;
}

const POST_SORTS = exhaustiveList<lemmyV3.SortType>()([
  "Active",
  "Hot",
  "New",
  "Old",
  "TopAll",
  "TopHour",
  "TopSixHour",
  "TopTwelveHour",
  "TopDay",
  "TopWeek",
  "TopMonth",
  "TopThreeMonths",
  "TopSixMonths",
  "TopNineMonths",
  "TopYear",
  "MostComments",
  "NewComments",
  "Controversial",
  "Scaled",
]);

type PostSort = (typeof POST_SORTS)[number];

function mapPostSort(sort?: string) {
  if (!sort) {
    return { sort: undefined, timeRangeSeconds: undefined };
  }

  const apiSort: lemmyV4.PostSortType = remapEnum<string, lemmyV4.PostSortType>(
    sort,
    {
      Active: "active",
      Hot: "hot",
      New: "new",
      Old: "old",
      TopAll: "top",
      TopHour: "top",
      TopSixHour: "top",
      TopTwelveHour: "top",
      TopDay: "top",
      TopWeek: "top",
      TopMonth: "top",
      TopThreeMonths: "top",
      TopSixMonths: "top",
      TopNineMonths: "top",
      TopYear: "top",
      MostComments: "most_comments",
      NewComments: "new_comments",
      Controversial: "controversial",
      Scaled: "scaled",
    } satisfies Record<PostSort, lemmyV4.PostSortType>,
  );

  let timeRangeSeconds: number | undefined = undefined;

  const SEC = 1;
  const MIN = 60 * SEC;
  const HOUR = 60 * MIN;
  const DAY = 24 * HOUR;
  const WEEK = 7 * DAY;
  const MONTH = 30 * DAY; // Approximate month
  const YEAR = 365 * DAY;
  switch (sort as lemmyV3.SortType) {
    case "TopHour":
      timeRangeSeconds = HOUR;
      break;
    case "TopSixHour":
      timeRangeSeconds = 6 * HOUR;
      break;
    case "TopTwelveHour":
      timeRangeSeconds = 12 * HOUR;
      break;
    case "TopDay":
      timeRangeSeconds = DAY;
      break;
    case "TopWeek":
      timeRangeSeconds = WEEK;
      break;
    case "TopMonth":
      timeRangeSeconds = MONTH;
      break;
    case "TopThreeMonths":
      timeRangeSeconds = 3 * MONTH;
      break;
    case "TopSixMonths":
      timeRangeSeconds = 6 * MONTH;
      break;
    case "TopNineMonths":
      timeRangeSeconds = 9 * MONTH;
      break;
    case "TopYear":
      timeRangeSeconds = YEAR;
      break;
    case "TopAll":
      timeRangeSeconds = undefined;
  }

  return { sort: apiSort, timeRangeSeconds };
}

function mapCommunitySort(sort?: string) {
  if (!sort) {
    return { sort: undefined, timeRangeSeconds: undefined };
  }

  const apiSort: lemmyV4.CommunitySortType = remapEnum<
    string,
    lemmyV4.CommunitySortType
  >(sort, {
    ActiveSixMonths: "active_six_months",
    ActiveMonthly: "active_monthly",
    ActiveWeekly: "active_weekly",
    ActiveDaily: "active_daily",
    Hot: "hot",
    New: "new",
    Old: "old",
    NameAsc: "name_asc",
    NameDesc: "name_desc",
    MostComments: "comments",
    MostPosts: "posts",
    TopAll: "subscribers",
    TopHour: "subscribers",
    TopSixHour: "subscribers",
    TopTwelveHour: "subscribers",
    TopDay: "subscribers",
    TopWeek: "subscribers",
    TopMonth: "subscribers",
    TopThreeMonths: "subscribers",
    TopSixMonths: "subscribers",
    TopNineMonths: "subscribers",
    TopYear: "subscribers",
  } satisfies Record<CommunitySort, lemmyV4.CommunitySortType>);

  let timeRangeSeconds: number | undefined = undefined;

  const SEC = 1;
  const MIN = 60 * SEC;
  const HOUR = 60 * MIN;
  const DAY = 24 * HOUR;
  const WEEK = 7 * DAY;
  const MONTH = 30 * DAY; // Approximate month
  const YEAR = 365 * DAY;
  switch (sort as lemmyV3.SortType) {
    case "TopHour":
      timeRangeSeconds = HOUR;
      break;
    case "TopSixHour":
      timeRangeSeconds = 6 * HOUR;
      break;
    case "TopTwelveHour":
      timeRangeSeconds = 12 * HOUR;
      break;
    case "TopDay":
      timeRangeSeconds = DAY;
      break;
    case "TopWeek":
      timeRangeSeconds = WEEK;
      break;
    case "TopMonth":
      timeRangeSeconds = MONTH;
      break;
    case "TopThreeMonths":
      timeRangeSeconds = 3 * MONTH;
      break;
    case "TopSixMonths":
      timeRangeSeconds = 6 * MONTH;
      break;
    case "TopNineMonths":
      timeRangeSeconds = 9 * MONTH;
      break;
    case "TopYear":
      timeRangeSeconds = YEAR;
      break;
    case "TopAll":
      timeRangeSeconds = undefined;
  }

  return { sort: apiSort, timeRangeSeconds };
}

const COMMENT_SORTS = exhaustiveList<lemmyV3.CommentSortType>()([
  "Hot",
  "Top",
  "New",
  "Old",
  "Controversial",
]);

type CommentSort = (typeof COMMENT_SORTS)[number];

function mapCommentSort(sort?: string) {
  if (!sort) {
    return undefined;
  }
  return remapEnum<string, lemmyV4.CommentSortType>(sort, {
    Hot: "hot",
    Top: "top",
    New: "new",
    Old: "old",
    Controversial: "controversial",
  } satisfies Record<CommentSort, lemmyV4.CommentSortType>);
}

const COMMUNITY_SORTS = [
  "ActiveSixMonths",
  "ActiveMonthly",
  "ActiveWeekly",
  "ActiveDaily",
  "Hot",
  "New",
  "Old",
  "TopAll",
  "TopHour",
  "TopSixHour",
  "TopTwelveHour",
  "TopDay",
  "TopWeek",
  "TopMonth",
  "TopThreeMonths",
  "TopSixMonths",
  "TopNineMonths",
  "TopYear",
  "MostComments",
  "MostPosts",
  "NameAsc",
  "NameDesc",
] as const;
type CommunitySort = (typeof COMMUNITY_SORTS)[number];

function is2faError(err?: Error | null) {
  return err && err.message.includes("missing_totp_token");
}

const DEFAULT_HEADERS = {
  // lemmy.ml will reject requests if
  // User-Agent header is not present
  "User-Agent": env.REACT_APP_NAME.toLowerCase(),
};

// Person follows only exist in the zhifou.io Lemmy fork, so the npm
// lemmy-js-client doesn't have these fields or the follow endpoint.
type ForkPerson = lemmyV4.Person & { follower_count?: number };
type ForkPersonView = lemmyV4.PersonView & {
  person: ForkPerson;
  person_follow?: { active: boolean };
};

// lemmy-js-client doesn't export its HttpType enum, but its
// values are just the HTTP method names.
const HTTP_POST = "POST" as Parameters<lemmyV4.LemmyHttp["wrapper"]>[0];
const HTTP_DELETE = "DELETE" as Parameters<lemmyV4.LemmyHttp["wrapper"]>[0];

// Invitations (and the require_invitation registration mode) are newer than
// the pinned lemmy-js-client, so they're typed by hand. Upstream Lemmy has
// them; the zhifou.io Lemmy fork makes codes 8 characters and admin-only.
type LemmyInvitation = {
  token: string;
  max_uses?: number;
  uses_count: number;
  expires_at?: string;
  published_at: string;
};
const HTTP_GET = "GET" as Parameters<lemmyV4.LemmyHttp["wrapper"]>[0];
const REGISTRATION_MODE_REQUIRE_INVITATION =
  "require_invitation" as lemmyV4.RegistrationMode;

function convertInvitation(invitation: LemmyInvitation): Schemas.Invitation {
  return {
    token: invitation.token,
    createdAt: invitation.published_at,
    usesCount: invitation.uses_count,
    maxUses: invitation.max_uses ?? null,
  };
}

// The fork's Following listing type isn't in lemmy-js-client's ListingType.
const LISTING_TYPE_FOLLOWING = "following" as lemmyV4.ListingType;
// People in multi-communities are only in the zhifou.io Lemmy fork, which
// adds `persons` to this response. Stock Lemmy omits it.
// The zhifou.io Lemmy fork records who created a local community. Stock
// Lemmy, remote communities and older ones have no creator_id.
type ForkCommunity = lemmyV4.Community & { creator_id?: number | null };
// The zhifou.io Lemmy fork records community creators and adds
// `communities_created` to this response. Stock Lemmy omits it.
type ForkGetPersonDetailsResponse = lemmyV4.GetPersonDetailsResponse & {
  communities_created?: lemmyV4.Community[];
};
type ForkGetMultiCommunityResponse = lemmyV4.GetMultiCommunityResponse & {
  persons?: ForkPerson[];
};
// The zhifou.io Lemmy fork marks uploads that some content still shows, and
// refuses to delete them. Stock Lemmy omits in_use.
type ForkLocalImageView = lemmyV4.LocalImageView & { in_use?: boolean };
// The fork checks every upload on the page for use, so keep pages small.
const MEDIA_UPLOADS_PAGE_SIZE = 20;

function convertCommunityTag(tag: lemmyV4.CommunityTag): Schemas.CommunityTag {
  return {
    id: tag.id,
    name: tag.name,
    displayName: tag.display_name ?? null,
    summary: tag.summary ?? null,
    color: tag.color,
    deleted: tag.deleted,
  };
}

function convertCommunity(
  communityView: Pick<
    lemmyV4.CommunityView,
    "community" | "community_actions"
  > &
    Partial<Pick<lemmyV4.CommunityView, "can_mod" | "tags">>,
): Schemas.Community {
  const { community } = communityView;
  const subscribed = (() => {
    if (communityView.community_actions) {
      switch (communityView.community_actions.follow_state) {
        case "pending":
        case "approval_required":
          return "Pending";
        case "accepted":
          return "Subscribed";
        default:
          return "NotSubscribed";
      }
    }
  })();

  return {
    createdAt: community.published_at,
    id: community.id,
    apId: community.ap_id,
    handle: createHandle({ apId: community.ap_id, name: community.name }),
    instanceId: community.instance_id,
    icon: community.icon ?? null,
    banner: community.banner ?? null,
    description: community.summary ?? null,
    nsfw: community.nsfw,
    usersActiveDayCount: community.users_active_day,
    usersActiveWeekCount: community.users_active_week,
    usersActiveMonthCount: community.users_active_month,
    usersActiveHalfYearCount: community.users_active_half_year,
    postCount: community.posts,
    commentCount: community.comments,
    subscriberCount: community.subscribers,
    subscribersLocalCount: community.subscribers_local,
    title: community.title,
    sidebar: community.sidebar ?? null,
    visibility: community.visibility,
    postingRestrictedToMods: community.posting_restricted_to_mods,
    deleted: community.deleted,
    removed: community.removed,
    local: community.local,
    // Only a full CommunityView carries these; omit them otherwise so cached
    // values aren't overwritten
    ...(_.isBoolean(communityView.can_mod)
      ? { canMod: communityView.can_mod }
      : null),
    ...(communityView.tags
      ? { tags: communityView.tags.map(convertCommunityTag) }
      : null),
    ...(subscribed
      ? {
          subscribed,
        }
      : {}),
  };
}

function convertPerson(
  view: ForkPersonView | { person: ForkPerson },
  // Post and comment views carry the viewer's actions on their creator
  creatorActions?: { person_actions?: lemmyV4.PersonActions },
): Schemas.Person {
  const { person } = view;
  // Only a full PersonView (e.g. a profile) carries the viewer's follow
  // state. Omit the keys otherwise so cached values aren't overwritten.
  const followed =
    "is_admin" in view ? { followed: !!view.person_follow?.active } : null;
  // Same for the viewer's note
  const actions = "is_admin" in view ? view : creatorActions;
  const note = actions ? { note: actions.person_actions?.note ?? null } : null;
  return {
    ...note,
    ...(_.isNumber(person.follower_count)
      ? { followerCount: person.follower_count }
      : null),
    ...followed,
    id: person.id,
    apId: person.ap_id,
    avatar: person.avatar ?? null,
    bio: person.bio ?? null,
    matrixUserId: person.matrix_user_id ?? null,
    handle: createHandle({ apId: person.ap_id, name: person.name }),
    displayName: person.display_name ?? null,
    deleted: person.deleted,
    createdAt: person.published_at,
    isBot: person.bot_account,
    isBanned: false,
    postCount: person.post_count,
    commentCount: person.comment_count,
  };
}

// Lemmy community tags are shown and picked through blorp's flair UI
function convertTagToFlair(tag: lemmyV4.CommunityTag): Schemas.Flair {
  return {
    id: tag.id,
    apId: tag.ap_id,
    title: tag.display_name ?? tag.name,
    ...getCommunityTagColors(tag.color),
  };
}

/**
 * The actions row also holds read and saved state, and removing a vote only
 * nulls vote_is_upvote, so a row without a vote is no vote, not a downvote
 */
function voteFromActions(isUpvote: boolean | null | undefined) {
  if (_.isNil(isUpvote)) {
    return 0;
  }
  return isUpvote ? 1 : -1;
}

// The zhifou.io Lemmy fork stores an editorial byline on local posts.
type ForkPost = lemmyV4.Post & { author_name?: string };

function convertPost({
  post,
  community,
  creator,
  post_actions,
  image_details,
  creator_banned_from_community,
  tags,
}: Pick<
  lemmyV4.PostView,
  | "post"
  | "community"
  | "creator"
  | "post_actions"
  | "image_details"
  | "creator_banned_from_community"
> &
  // Report views don't carry tags
  Partial<Pick<lemmyV4.PostView, "tags">>): Schemas.Post {
  const ar = image_details ? image_details.width / image_details.height : null;
  return {
    locked: post.locked,
    id: post.id,
    createdAt: post.published_at,
    apId: post.ap_id,
    title: post.name,
    authorName: (post as ForkPost).author_name,
    body: post.body ?? null,
    thumbnailUrl: post.thumbnail_url ?? null,
    embedVideoUrl: post.embed_video_url ?? null,
    upvotes: post.upvotes,
    downvotes: post.downvotes,
    commentsCount: post.comments,
    deleted: post.deleted,
    removed: post.removed,
    communityApId: community.ap_id,
    communityHandle: createHandle({
      apId: community.ap_id,
      name: community.name,
    }),
    creatorId: creator.id,
    creatorApId: creator.ap_id,
    communityInstanceId: community.instance_id,
    creatorHandle: createHandle({ apId: creator.ap_id, name: creator.name }),
    creatorDisplayName: creator.display_name ?? null,
    isBannedFromCommunity: creator_banned_from_community,
    thumbnailAspectRatio: ar,
    url: post.url ?? null,
    urlContentType: post.url_content_type ?? null,
    crossPosts: [],
    featuredCommunity: post.featured_community,
    featuredLocal: post.featured_local,
    read: !!post_actions?.read_at,
    saved: !!post_actions?.saved_at,
    nsfw: post.nsfw || community.nsfw,
    altText: post.alt_text ?? null,
    flairs: tags?.map((t) => ({ id: t.id })) ?? [],
    myVote: voteFromActions(post_actions?.vote_is_upvote),
    emojiReactions: [],
  };
}
function convertComment(
  commentView: Omit<lemmyV4.CommentView, "post_tags" | "can_mod" | "tags">,
): Schemas.Comment {
  const { post, creator, comment, community, comment_actions } = commentView;
  const myVote = voteFromActions(comment_actions?.vote_is_upvote);
  return {
    locked: comment.locked,
    createdAt: comment.published_at,
    id: comment.id,
    apId: comment.ap_id,
    body: comment.content,
    creatorId: creator.id,
    creatorApId: creator.ap_id,
    creatorHandle: createHandle({ apId: creator.ap_id, name: creator.name }),
    creatorDisplayName: creator.display_name ?? null,
    isBannedFromCommunity: commentView.creator_banned_from_community,
    path: comment.path,
    downvotes: comment.downvotes,
    upvotes: comment.upvotes,
    postId: post.id,
    postApId: post.ap_id,
    removed: comment.removed,
    deleted: comment.deleted,
    communityHandle: createHandle({
      apId: community.ap_id,
      name: community.name,
    }),
    communityApId: community.ap_id,
    postTitle: post.name,
    myVote,
    childCount: comment.child_count,
    saved: comment_actions?.saved_at ? true : false,
    answer: false,
    emojiReactions: [],
  };
}

function convertPrivateMessage(
  pmView: lemmyV4.PrivateMessageView,
  notification?: lemmyV4.Notification,
): Schemas.PrivateMessage {
  const { creator, recipient } = pmView;
  return {
    createdAt: pmView.private_message.published_at,
    id: notification?.id ?? -1,
    creatorApId: creator.ap_id,
    creatorId: creator.id,
    creatorHandle: createHandle({ apId: creator.ap_id, name: creator.name }),
    recipientApId: recipient.ap_id,
    recipientId: recipient.id,
    recipientHandle: createHandle({
      apId: recipient.ap_id,
      name: recipient.name,
    }),
    body: pmView.private_message.content,
    read: notification?.read ?? false,
  };
}

function convertMentionReply(
  replyView: lemmyV4.NotificationView,
): Schemas.Reply {
  const { data, notification } = replyView;
  if (data.type_ !== "comment") {
    throw new Error("this shouldn't happend");
  }
  const { community, comment, creator, post } = data;
  return {
    createdAt: notification.published_at,
    id: notification.id,
    commentId: comment.id,
    commentApId: comment.ap_id,
    communityApId: community.ap_id,
    communityHandle: createHandle({
      apId: community.ap_id,
      name: community.name,
    }),
    body: comment.content,
    path: comment.path,
    creatorId: creator.id,
    creatorApId: creator.ap_id,
    creatorHandle: createHandle({ apId: creator.ap_id, name: creator.name }),
    read: notification.read,
    postId: post.id,
    postApId: post.ap_id,
    postName: post.name,
    deleted: comment.deleted,
    removed: comment.removed,
  };
}

function convertPostReport(report: lemmyV4.PostReportView) {
  return {
    resolved: report.post_report.resolved,
    createdAt: report.post_report.published_at,
    id: report.post_report.id,
    postId: report.post.id,
    postApId: report.post.ap_id,
    creatorId: report.creator.id,
    creatorApId: report.creator.ap_id,
    creatorHandle: createHandle({
      apId: report.creator.ap_id,
      name: report.creator.name,
    }),
    resolverId: report.resolver?.id ?? null,
    resolverApId: report.resolver?.ap_id ?? null,
    resolverHandle: report.resolver
      ? createHandle({
          apId: report.resolver.ap_id,
          name: report.resolver.name,
        })
      : null,
    originalPostName: report.post_report.original_post_name,
    originalPostBody: report.post_report.original_post_body ?? null,
    originalPostUrl: report.post_report.original_post_url ?? null,
    reason: report.post_report.reason,
  };
}

function convertCommentReport(
  report: lemmyV4.CommentReportView,
): Schemas.CommentReport {
  return {
    resolved: report.comment_report.resolved,
    createdAt: report.comment_report.published_at,
    id: report.comment_report.id,
    commentId: report.comment.id,
    commentApId: report.comment.ap_id,
    commentPath: report.comment.path,
    creatorId: report.creator.id,
    creatorApId: report.creator.ap_id,
    creatorHandle: createHandle({
      apId: report.creator.ap_id,
      name: report.creator.name,
    }),
    resolverId: report.resolver?.id ?? null,
    resolverApId: report.resolver?.ap_id ?? null,
    resolverHandle: report.resolver
      ? createHandle({
          apId: report.resolver.ap_id,
          name: report.resolver.name,
        })
      : null,
    reason: report.comment_report.reason,
  };
}

function convertFeed(
  multiCommunity: lemmyV4.MultiCommunityView,
  communities?: lemmyV4.CommunityView[],
  persons?: ForkPerson[],
): { feed: Schemas.MultiCommunityFeed; owner: Schemas.Person | null } {
  const { multi, owner, follow_state } = multiCommunity;
  const ownerPerson = convertPerson({ person: owner });
  return {
    feed: {
      id: multi.id,
      apId: multi.ap_id,
      createdAt: multi.published_at,
      name: multi.name,
      handle: createHandle({
        name: multi.name,
        apId: multi.ap_id,
      }),
      icon: null,
      description: multi.summary ?? null,
      banner: null,
      subscriberCount: multi.subscribers,
      communityCount: multi.communities,
      nsfw: false,
      // Leave undefined when the caller didn't load the communities (e.g. the
      // list endpoint) so the cached list isn't wiped
      communityHandles: communities?.map((c) =>
        createHandle({ apId: c.community.ap_id, name: c.community.name }),
      ),
      // Omit the key when the backend didn't send people (stock Lemmy, or the
      // list endpoint), so a cached list isn't wiped
      ...(persons ? { personApIds: persons.map((p) => p.ap_id) } : null),
      subscribed: follow_state ? follow_state === "accepted" : null,
      ownerId: ownerPerson.id,
      ownerApId: ownerPerson.apId,
      ownerHandle: ownerPerson.handle,
      title: multi.title ?? null,
      deleted: multi.deleted,
    },
    owner: ownerPerson,
  };
}

export class LemmyV4Api implements ApiBlueprint<lemmyV4.LemmyHttp> {
  software = Software.LEMMY;
  softwareVersion: string;

  client: lemmyV4.LemmyHttp;
  isLoggedIn = false;
  instance: string;
  limit = 50;

  private resolveObjectId = _.memoize(
    async (apId: string) => {
      // This shortcut only works for local objects
      if (apId.startsWith(this.instance)) {
        const local = getIdFromLocalApId(apId);
        if (local) {
          return local;
        }
      }
      const requestState = await this.client.resolveObject({
        q: apId,
      });
      const resolve = unwrapResponsData(requestState);
      const post = resolve.type_ === "post" ? resolve : undefined;
      const community = resolve.type_ === "community" ? resolve : undefined;
      const person = resolve.type_ === "person" ? resolve : undefined;
      const comment = resolve.type_ === "comment" ? resolve : undefined;
      const multiCommunity =
        resolve.type_ === "multi_community" ? resolve : undefined;
      return {
        post_id: post?.post.id,
        comment_id: comment?.comment.id,
        community_id: community?.community.id,
        person_id: person?.person.id,
        multi_community_id: multiCommunity?.multi.id,
      };
    },
    (apId) => apId,
  );

  constructor({
    instance,
    jwt,
    softwareVersion,
  }: {
    instance: string;
    jwt?: string;
    softwareVersion: string;
  }) {
    this.softwareVersion = softwareVersion;
    this.instance = instance;
    this.client = new lemmyV4.LemmyHttp(instance.replace(/\/$/, ""), {
      headers: DEFAULT_HEADERS,
      fetchFunction: (arg1, arg2) =>
        fetch(arg1, {
          cache: "no-cache",
          ...arg2,
        }),
    });
    if (jwt) {
      this.client.setHeaders({
        ...DEFAULT_HEADERS,
        Authorization: `Bearer ${jwt}`,
      });
      this.isLoggedIn = true;
    }
  }

  /**
   * The backend treats a name with an @domain as a remote actor. When a
   * logged-in user asks for a community on this instance that no longer
   * exists (say, purged), it then webfingers this instance and fails with
   * "unknown" instead of not_found, so blorp keeps showing the cached copy.
   * Sending this instance's communities by bare name gets a plain not_found,
   * and lets admins and mods load deleted communities, like lemmy-ui.
   */
  private toCommunityName(handle: Handle | undefined) {
    if (!handle) {
      return handle;
    }
    const { name, host } = parseHandle(handle);
    return host === new URL(this.instance).host ? name : handle;
  }

  async getSite(options: RequestOptions) {
    const responses = await Promise.all([
      this.client.getSite(options),
      this.isLoggedIn ? this.client.getMyUser(options) : null,
    ]);
    const [lemmySite, myUser] = unwrapResponseDataTuple(responses);
    // Lemmy 1.0 replaced enable_downvotes with a mode per content type.
    // "local" only stops remote users, and blorp's users are local.
    const { post_downvotes, comment_downvotes } =
      lemmySite.site_view.local_site;

    const me = myUser ? convertPerson(myUser.local_user_view) : null;

    const instanceBlocks = myUser
      ? _.uniqBy(
          [
            ...myUser.instance_communities_blocks,
            ...myUser.instance_persons_blocks,
          ],
          (i) => i.id,
        ).map((i) => ({ id: i.id, domain: i.domain }))
      : null;

    const moderates = myUser?.moderates.map(({ community }) =>
      convertCommunity({ community }),
    );

    const follows = myUser?.follows.map(({ community }) =>
      convertCommunity({ community }),
    );

    const personBlocks = myUser?.person_blocks.map((p) =>
      shrinkBlockedPerson(convertPerson({ person: p })),
    );

    const communityBlocks = myUser?.community_blocks.map((community) =>
      shrinkBlockedCommunity(convertCommunity({ community })),
    );

    // The site response is the same for every viewer, so its admins carry no
    // follow or note. Convert just the person so they don't overwrite the
    // cached profile's followed and note with false and null.
    const admins = lemmySite.admins.map((p) =>
      convertPerson({ person: p.person }),
    );
    const localUser = myUser?.local_user_view.local_user;
    const site = {
      privateInstance: lemmySite.site_view.local_site.private_instance,
      description: lemmySite.site_view.site.summary ?? null,
      instance: this.instance,
      admins: admins.map((a) => a.apId),
      // The profile form sends this back on save, so a missing email here
      // would clear it on the server
      myEmail: localUser?.email ?? null,
      version: lemmySite.version,
      me,
      moderates: moderates?.map((c) => c.handle) ?? null,
      follows: follows?.map((c) => c.handle) ?? null,
      personBlocks: personBlocks?.map((p) => p.apId) ?? null,
      communityBlocks: communityBlocks?.map((c) => c.handle) ?? null,
      instanceBlocks: instanceBlocks ?? null,
      usersActiveDayCount: lemmySite.site_view.local_site.users_active_day,
      usersActiveWeekCount: lemmySite.site_view.local_site.users_active_week,
      usersActiveMonthCount: lemmySite.site_view.local_site.users_active_month,
      usersActiveHalfYearCount:
        lemmySite.site_view.local_site.users_active_half_year,
      postCount: lemmySite.site_view.local_site.posts,
      commentCount: lemmySite.site_view.local_site.comments,
      userCount: lemmySite.site_view.local_site.users,
      sidebar: lemmySite.site_view.site.sidebar ?? null,
      icon: lemmySite.site_view.site.icon ?? null,
      title: lemmySite.site_view.site.name,
      applicationQuestion:
        lemmySite.site_view.local_site.application_question ?? null,
      // Lemmy 1.0 moved captchas into a plugin, so this is per server
      captchaEnabled: lemmySite.captcha_enabled,
      registrationMode: remapEnum(
        lemmySite.site_view.local_site.registration_mode,
        {
          closed: "Closed",
          require_application: "RequireApplication",
          [REGISTRATION_MODE_REQUIRE_INVITATION]: "RequireInvitation",
          open: "Open",
        } as const,
      ),
      showNsfw: localUser?.show_nsfw ?? false,
      blurNsfw: localUser?.blur_nsfw ?? true,
      showScores: localUser?.show_score,
      showUpvotes: localUser?.show_upvotes,
      // Blorp has no "show for others" mode, which only hides the downvotes
      // on your own content, so it counts as showing them
      showDownvotes: localUser
        ? localUser.show_downvotes !== "hide"
        : undefined,
      showReadPosts: localUser?.show_read_posts,
      showBotAccounts: localUser?.show_bot_accounts,
      blockingKeywords: myUser?.keyword_blocks,
      infiniteScrollEnabled: localUser?.infinite_scroll_enabled,
      interfaceLanguage: localUser?.interface_language,
      enablePostDownvotes: post_downvotes !== "disable",
      enableCommentDownvotes: comment_downvotes !== "disable",
      communityCreationAdminOnly:
        lemmySite.site_view.local_site.community_creation_admin_only,
      nsfwContentDisallowed:
        lemmySite.site_view.local_site.nsfw_content_disallowed,
      allLanguages: lemmySite.all_languages.map(({ id, code, name }) => ({
        id,
        code,
        name,
      })),
      discussionLanguages: lemmySite.discussion_languages,
      software: this.software,
    };

    return {
      site,
      profiles: _.compact([...admins, ...(personBlocks ?? []), me]),
      communities: [
        ...(moderates ?? []),
        ...(follows ?? []),
        ...(communityBlocks ?? []),
      ],
    };
  }

  async getPost(form: { apId: string }, options: RequestOptions) {
    const { post_id } = await this.resolveObjectId(form.apId);
    if (_.isNil(post_id)) {
      throw new Error("post not found");
    }
    const fullPostResponse = await this.client.getPost(
      {
        id: post_id,
      },
      options,
    );
    const fullPost = unwrapResponsData(fullPostResponse);
    return {
      post: convertPost(fullPost.post_view),
      // TODO: does lemmy v4 give us community moderators?
      profiles: [
        convertPerson(
          { person: fullPost.post_view.creator },
          fullPost.post_view,
        ),
      ],
      community: convertCommunity(fullPost.community_view),
      flairs: fullPost.post_view.tags.map(convertTagToFlair),
    };
  }

  async votePostPoll() {
    throw Errors.NOT_IMPLEMENTED;
    return {} as any;
  }

  async savePost(form: Forms.SavePost) {
    const savePostResponse = await this.client.savePost({
      post_id: form.postId,
      save: form.save,
    });
    const { post_view } = unwrapResponsData(savePostResponse);
    return convertPost(post_view);
  }

  async likePost(form: Forms.LikePost) {
    const savePostResponse = await this.client.likePost({
      post_id: form.postId,
      is_upvote: form.score === 0 ? undefined : form.score === 1,
    });
    const { post_view } = unwrapResponsData(savePostResponse);
    return convertPost(post_view);
  }

  async deletePost(form: Forms.DeletePost) {
    const deletePostResponse = await this.client.deletePost({
      post_id: form.postId,
      deleted: form.deleted,
    });
    const { post_view } = unwrapResponsData(deletePostResponse);
    return convertPost(post_view);
  }

  async featurePost(form: Forms.FeaturePost) {
    const featurePostResponse = await this.client.featurePost({
      post_id: form.postId,
      feature_type: remapEnum(form.featureType, {
        Local: "local",
        Community: "community",
      }),
      featured: form.featured,
    });
    const { post_view } = unwrapResponsData(featurePostResponse);
    return convertPost(post_view);
  }

  async getPerson(form: Forms.GetPerson, options: RequestOptions) {
    const resolveObjectResponse = await this.client.resolveObject(
      {
        q: form.apIdOrUsername,
      },
      options,
    );
    const object = unwrapResponsData(resolveObjectResponse);
    const person = object.type_ === "person" ? object : null;
    if (!person) {
      throw new Error("person not found");
    }
    return convertPerson(person);
  }

  async getPersonCommunities(
    form: Forms.GetPersonCommunities,
    options: RequestOptions,
  ) {
    const getPersonDetailsResponse = await this.client.getPersonDetails(
      { person_id: form.personId },
      options,
    );
    const { moderates, multi_communities_created, communities_created } =
      unwrapResponsData(
        getPersonDetailsResponse,
      ) as ForkGetPersonDetailsResponse;
    return {
      created: (communities_created ?? []).map((community) =>
        convertCommunity({ community }),
      ),
      moderates: moderates.map(({ community }) =>
        convertCommunity({ community }),
      ),
      feeds: multi_communities_created.map((view) => convertFeed(view).feed),
    };
  }

  async getPersonContent(
    form: Forms.GetPersonContent,
    options: RequestOptions,
  ) {
    const { person_id } = await this.resolveObjectId(form.apIdOrUsername);

    if (_.isNil(person_id)) {
      throw new Error("person not found");
    }

    const contentResponse = await this.client.listPersonContent(
      {
        person_id,
        limit: this.limit,
        page_cursor:
          form.pageCursor === INIT_PAGE_TOKEN ? undefined : form.pageCursor,
        type_: remapEnum(form.type, {
          Posts: "posts",
          Comments: "comments",
        } as const),
      },
      options,
    );

    const content = unwrapResponsData(contentResponse);

    const posts = content.items
      .filter((c) => c.type_ === "post")
      .map((c) => convertPost(c));

    const comments = content.items
      .filter((c) => c.type_ === "comment")
      .map((c) => convertComment(c));

    return {
      posts,
      comments,
      nextCursor: content.next_page ?? null,
    };
  }

  async getPosts(form: Forms.GetPosts, options: RequestOptions) {
    const sort = mapPostSort(form.sort);

    let multi_community_id: number | undefined = form.multiCommunityFeedId;
    if (form.multiCommunityFeedApId && _.isNil(multi_community_id)) {
      multi_community_id = (
        await this.resolveObjectId(form.multiCommunityFeedApId)
      ).multi_community_id;
      if (!multi_community_id) {
        throw Errors.OBJECT_NOT_FOUND;
      }
    }

    const postsResponse = !form.savedOnly
      ? await this.client.getPosts(
          {
            show_read: form.showRead,
            sort: sort.sort,
            time_range_seconds: sort.timeRangeSeconds,
            type_: _.isNil(form.type)
              ? form.type
              : remapEnum(form.type, {
                  All: "all",
                  Local: "local",
                  Subscribed: "subscribed",
                  ModeratorView: "moderator_view",
                  Following: LISTING_TYPE_FOLLOWING,
                }),
            page_cursor:
              form.pageCursor === INIT_PAGE_TOKEN ? undefined : form.pageCursor,
            limit: form.limit ?? this.limit,
            community_name: this.toCommunityName(form.communityHandle),
            multi_community_id,
            show_nsfw: form.showNsfw,
            // This lemmy-js-client build predates GetPosts.tag_id
            tag_id: form.tagId,
          } as lemmyV4.GetPosts,
          options,
        )
      : null;

    const savedPostResponse = form.savedOnly
      ? await this.client.listPersonSaved(
          {
            type_: "posts",
            page_cursor:
              form.pageCursor === INIT_PAGE_TOKEN ? undefined : form.pageCursor,
            limit: form.limit ?? this.limit,
          },
          options,
        )
      : null;

    const posts = unwrapResponsData(postsResponse);
    const savedPosts = unwrapResponsData(savedPostResponse);

    const items =
      posts?.items ?? savedPosts?.items.filter((item) => item.type_ === "post");

    return {
      nextCursor: posts?.next_page ?? savedPosts?.next_page ?? null,
      posts:
        items?.map((p) => ({
          post: convertPost(p),
          flairs: p.tags.map(convertTagToFlair),
          creator: convertPerson({ person: p.creator }, p),
          community: convertCommunity({
            community: p.community,
            community_actions: p.community_actions,
          }),
        })) ?? [],
    };
  }

  async search(form: Forms.Search, options: RequestOptions) {
    const pageCursor =
      form.pageCursor === INIT_PAGE_TOKEN ? undefined : form.pageCursor;
    const limit = form.limit ?? this.limit;

    const fetchPosts =
      form.type === "Posts" || form.type === "All"
        ? this.client.getPosts(
            {
              search_term: form.q,
              community_name: this.toCommunityName(form.communityHandle),
              page_cursor: pageCursor,
              limit,
              sort: "new",
              type_: "all",
            },
            options,
          )
        : Promise.resolve({ items: [], next_page: undefined });

    const fetchComments =
      form.type === "Comments" || form.type === "All"
        ? this.client.getComments(
            {
              search_term: form.q,
              community_name: this.toCommunityName(form.communityHandle),
              page_cursor: pageCursor,
              limit,
              sort: "new",
              type_: "all",
            },
            options,
          )
        : Promise.resolve({ items: [], next_page: undefined });

    const fetchCommunities =
      form.type === "Communities" || form.type === "All"
        ? this.client.listCommunities(
            {
              search_term: form.q,
              page_cursor: pageCursor,
              limit,
              sort: "new",
              type_: "all",
            },
            options,
          )
        : Promise.resolve({ items: [], next_page: undefined });

    const fetchUsers =
      form.type === "Users" || form.type === "All"
        ? this.client.listPersons(
            {
              search_term: form.q,
              page_cursor: pageCursor,
              limit,
            },
            options,
          )
        : Promise.resolve({ items: [], next_page: undefined });

    const [
      postsResultResponse,
      commentsResultResponse,
      communitiesResultResponse,
      usersResultResponse,
    ] = await Promise.all([
      fetchPosts,
      fetchComments,
      fetchCommunities,
      fetchUsers,
    ]);
    const postsResult =
      "items" in postsResultResponse
        ? postsResultResponse
        : unwrapResponsData(postsResultResponse);
    const commentsResult =
      "items" in commentsResultResponse
        ? commentsResultResponse
        : unwrapResponsData(commentsResultResponse);
    const communitiesResult =
      "items" in communitiesResultResponse
        ? communitiesResultResponse
        : unwrapResponsData(communitiesResultResponse);
    const usersResult =
      "items" in usersResultResponse
        ? usersResultResponse
        : unwrapResponsData(usersResultResponse);

    const posts = postsResult.items;
    const comments = commentsResult.items;
    const communities = communitiesResult.items;
    const users = usersResult.items;

    // Use the next_page cursor from the primary result type
    const next_page =
      postsResult.next_page ??
      commentsResult.next_page ??
      communitiesResult.next_page ??
      usersResult.next_page;

    return {
      posts: posts.map(convertPost),
      communities: _.uniqBy(
        [
          ...communities.map(convertCommunity),
          ...posts.map((c) => convertCommunity({ community: c.community })),
          ...comments.map((c) => convertCommunity({ community: c.community })),
        ],
        (c) => c.apId,
      ),
      comments: comments.map(convertComment),
      users: _.uniqBy(
        [
          ...users.map((p) => convertPerson(p)),
          ...posts.map((p) => convertPerson({ person: p.creator })),
          ...comments.map((p) => convertPerson({ person: p.creator })),
        ],
        (u) => u.apId,
      ),
      nextCursor: next_page ?? null,
    };
  }

  async getCommunity(form: Forms.GetCommunity, options?: RequestOptions) {
    const getCommunityResponse = await this.client.getCommunity(
      {
        name: this.toCommunityName(form.handle),
      },
      options,
    );
    const { community_view, moderators, discussion_languages } =
      unwrapResponsData(getCommunityResponse);
    // Lemmy keeps moderators in rank order, so mods[0] is the top mod
    const mods = moderators.map((m) => convertPerson({ person: m.moderator }));
    return {
      community: {
        ...convertCommunity(community_view),
        discussionLanguages: discussion_languages,
      },
      mods,
      creator: await this.getCommunityCreator(
        (community_view.community as ForkCommunity).creator_id,
        mods,
        options,
      ),
      // The tags posts can use. Mods also get deleted tags back, which
      // lemmy-ui leaves out of its picker too.
      flairs: community_view.tags
        .filter((t) => !t.deleted)
        .map(convertTagToFlair),
    };
  }

  // The community's creator (zhifou.io Lemmy fork). Creators are almost always
  // still mods, so this only fetches them when they aren't. A failed fetch
  // just hides the creator rather than failing the community.
  private async getCommunityCreator(
    creatorId: number | null | undefined,
    mods: Schemas.Person[],
    options?: RequestOptions,
  ) {
    if (_.isNil(creatorId)) {
      return null;
    }
    const mod = mods.find((m) => m.id === creatorId);
    if (mod) {
      return mod;
    }
    try {
      const getPersonDetailsResponse = await this.client.getPersonDetails(
        { person_id: creatorId },
        options,
      );
      const { person_view } = unwrapResponsData(getPersonDetailsResponse);
      return convertPerson(person_view);
    } catch (err) {
      if (options?.signal?.aborted) {
        throw err;
      }
      return null;
    }
  }

  // Resolves the post form's flairs ({title, apId} from the draft) to the
  // community's tag ids, which is what lemmy-ui's post form sends
  private resolveTagIds(
    flairs: Forms.CreatePost["flairs"],
    tags: lemmyV4.CommunityTag[],
  ) {
    if (!flairs) {
      return undefined;
    }
    const lookup = getFlairLookup(
      tags.filter((t) => !t.deleted).map(convertTagToFlair),
    );
    return _.uniq(
      flairs.map((f) => lookup(f)?.id).filter((id) => _.isNumber(id)),
    );
  }

  async getCommunities(form: Forms.GetCommunities, options: RequestOptions) {
    const sort = mapCommunitySort(form.sort);
    const listCommunitiesResponse = await this.client.listCommunities(
      {
        sort: sort.sort,
        time_range_seconds: sort.timeRangeSeconds,
        type_: _.isNil(form.type)
          ? form.type
          : remapEnum(form.type, {
              All: "all",
              Local: "local",
              Subscribed: "subscribed",
              ModeratorView: "moderator_view",
            }),
        page_cursor:
          form.pageCursor === INIT_PAGE_TOKEN ? undefined : form.pageCursor,
        show_nsfw: form.showNsfw,
      },
      options,
    );
    const { items, next_page } = unwrapResponsData(listCommunitiesResponse);
    return {
      communities: items.map(convertCommunity),
      nextCursor: next_page ?? null,
    };
  }

  async getMultiCommunityFeeds(form: Forms.GetMultiCommunityFeeds) {
    const listMultiCommunitiesResponse = await this.client.listMultiCommunities(
      {
        limit: this.limit,
        type_: form.type
          ? remapEnum(form.type, {
              All: "all",
              Local: "local",
              Subscribed: "subscribed",
            } as const)
          : undefined,
      },
    );
    const { items } = unwrapResponsData(listMultiCommunitiesResponse);
    return {
      multiCommunityFeeds: items.map((item) => convertFeed(item).feed),
      nextCursor: null,
    };
  }

  async getMultiCommunityFeed(form: Forms.GetMultiCommunityFeed) {
    return translateErrors(async () => {
      const { multi_community_id } = await this.resolveObjectId(form.apId);
      if (!multi_community_id) {
        throw Errors.OBJECT_NOT_FOUND;
      }
      const getMultiCommunityResponse = await this.client.getMultiCommunity({
        id: multi_community_id,
      });
      const { multi_community_view, communities, persons } = unwrapResponsData(
        getMultiCommunityResponse,
      ) as ForkGetMultiCommunityResponse;
      const { feed, owner } = convertFeed(
        multi_community_view,
        communities,
        persons,
      );
      return {
        feed,
        communities: communities.map((c) => convertCommunity(c)),
        persons: (persons ?? []).map((person) => convertPerson({ person })),
        owner,
      };
    });
  }

  async followPerson(form: Forms.FollowPerson) {
    const followPersonResponse = await this.client.wrapper<
      { person_id: number; follow: boolean },
      { person_view: ForkPersonView }
    >(
      HTTP_POST,
      "/person/follow",
      {
        person_id: form.personId,
        follow: form.follow,
      },
      undefined,
    );
    const { person_view } = unwrapResponsData(followPersonResponse);
    return convertPerson(person_view);
  }

  async followFeed(form: Forms.FollowFeed) {
    const followMultiCommunityResponse = await this.client.followMultiCommunity(
      {
        multi_community_id: form.feedId,
        follow: form.follow,
      },
    );
    const { multi_community_view } = unwrapResponsData(
      followMultiCommunityResponse,
    );
    // The follow response doesn't include the feed's communities, so leave
    // communityHandles out rather than overwriting the cached list with [].
    return _.omit(convertFeed(multi_community_view).feed, "communityHandles");
  }

  async createCommunity(form: Forms.CreateCommunity) {
    // Sends exactly the fields lemmy-ui's community form submits. The
    // backend's CreateCommunity has an optional title and no icon/banner, but
    // this lemmy-js-client build still types title as required.
    const createCommunityResponse = await this.client.createCommunity({
      name: form.name,
      title: form.title,
      summary: form.summary,
      sidebar: form.sidebar,
      nsfw: form.nsfw,
      posting_restricted_to_mods: form.postingRestrictedToMods,
      discussion_languages: form.discussionLanguages,
      visibility: form.visibility,
    } as lemmyV4.CreateCommunity);
    const { community_view } = unwrapResponsData(createCommunityResponse);
    return convertCommunity(community_view);
  }

  async createMultiCommunityFeed(form: Forms.CreateMultiCommunityFeed) {
    const createMultiCommunityResponse = await this.client.createMultiCommunity(
      {
        name: form.name,
        title: form.title,
        summary: form.summary,
      },
    );
    const { multi_community_view } = unwrapResponsData(
      createMultiCommunityResponse,
    );
    return convertFeed(multi_community_view).feed;
  }

  async editMultiCommunityFeed(form: Forms.EditMultiCommunityFeed) {
    const editMultiCommunityResponse = await this.client.editMultiCommunity({
      id: form.feedId,
      title: form.title,
      summary: form.summary,
      deleted: form.deleted,
    });
    const { multi_community_view } = unwrapResponsData(
      editMultiCommunityResponse,
    );
    // The edit response doesn't include the feed's communities
    return _.omit(convertFeed(multi_community_view).feed, "communityHandles");
  }

  // Sends exactly the fields lemmy-ui's community form submits in edit mode
  async editCommunity(form: Forms.EditCommunity) {
    const editCommunityResponse = await this.client.editCommunity({
      community_id: form.communityId,
      title: form.title,
      summary: form.summary,
      sidebar: form.sidebar,
      nsfw: form.nsfw,
      posting_restricted_to_mods: form.postingRestrictedToMods,
      discussion_languages: form.discussionLanguages,
      visibility: form.visibility,
    });
    const { community_view, discussion_languages } = unwrapResponsData(
      editCommunityResponse,
    );
    return {
      ...convertCommunity(community_view),
      discussionLanguages: discussion_languages,
    };
  }

  async deleteCommunity(form: Forms.DeleteCommunity) {
    const deleteCommunityResponse = await this.client.deleteCommunity({
      community_id: form.communityId,
      deleted: form.deleted,
    });
    const { community_view } = unwrapResponsData(deleteCommunityResponse);
    return convertCommunity(community_view);
  }

  async purgeCommunity(form: Forms.PurgeCommunity) {
    unwrapResponsData(
      await this.client.purgeCommunity({
        community_id: form.communityId,
        reason: form.reason,
      }),
    );
  }

  async uploadCommunityImage(form: Forms.UploadCommunityImage) {
    const query = { id: form.communityId };
    const image = { image: form.image };
    const uploadResponse =
      form.kind === "icon"
        ? await this.client.uploadCommunityIcon(query, image)
        : await this.client.uploadCommunityBanner(query, image);
    const { image_url } = unwrapResponsData(uploadResponse);
    return { url: image_url };
  }

  async deleteCommunityImage(form: Forms.DeleteCommunityImage) {
    const query = { id: form.communityId };
    unwrapResponsData(
      form.kind === "icon"
        ? await this.client.deleteCommunityIcon(query)
        : await this.client.deleteCommunityBanner(query),
    );
  }

  async addCommunityMod(form: Forms.AddCommunityMod) {
    const addModResponse = await this.client.addModToCommunity({
      community_id: form.communityId,
      person_id: form.personId,
      added: form.added,
    });
    const { moderators } = unwrapResponsData(addModResponse);
    return moderators.map((m) => convertPerson({ person: m.moderator }));
  }

  async transferCommunity(form: Forms.TransferCommunity) {
    const transferResponse = await this.client.transferCommunity({
      community_id: form.communityId,
      person_id: form.personId,
    });
    const { community_view, moderators } = unwrapResponsData(transferResponse);
    return {
      community: convertCommunity(community_view),
      mods: moderators.map((m) => convertPerson({ person: m.moderator })),
    };
  }

  // Same query as lemmy-ui's "Appoint moderator" search (searchUsers)
  async searchPersonsForMod(
    form: Forms.SearchPersonsForMod,
    options: RequestOptions,
  ) {
    const listPersonsResponse = await this.client.listPersons(
      {
        search_term: form.q,
        sort: "comment_score",
        type_: "all",
      },
      options,
    );
    const { items } = unwrapResponsData(listPersonsResponse);
    return items.map((p) => convertPerson(p));
  }

  async getCommunityFollowers(
    form: Forms.GetCommunityFollowers,
    options: RequestOptions,
  ) {
    // Same request as the Followers tab in lemmy-ui's community settings.
    // This lemmy-js-client build predates ListPersons.community_id and
    // PersonView.community_actions.
    const listPersonsResponse = await this.client.listPersons(
      {
        community_id: form.communityId,
        page_cursor:
          form.pageCursor === INIT_PAGE_TOKEN ? undefined : form.pageCursor,
        limit: this.limit,
      } as lemmyV4.ListPersons,
      options,
    );
    const { items, next_page } = unwrapResponsData(listPersonsResponse);
    const views = items as (lemmyV4.PersonView & {
      community_actions?: Pick<
        lemmyV4.CommunityActions,
        "followed_at" | "received_ban_at"
      >;
    })[];
    return {
      followers: views.map((view) => ({
        personApId: view.person.ap_id,
        followedAt: view.community_actions?.followed_at ?? null,
        isBanned: view.banned,
        isBannedFromCommunity: !!view.community_actions?.received_ban_at,
      })),
      persons: views.map((p) => convertPerson(p)),
      nextCursor: next_page ?? null,
    };
  }

  async getMultiCommunityFeedFollowers(
    form: Forms.GetMultiCommunityFeedFollowers,
    options: RequestOptions,
  ) {
    // ListPersons.multi_community_id only exists in the zhifou.io Lemmy fork.
    // Like community_id, only the feed's creator and admins can use it.
    const listPersonsResponse = await this.client.listPersons(
      {
        multi_community_id: form.feedId,
        page_cursor:
          form.pageCursor === INIT_PAGE_TOKEN ? undefined : form.pageCursor,
        limit: this.limit,
      } as lemmyV4.ListPersons,
      options,
    );
    const { items, next_page } = unwrapResponsData(listPersonsResponse);
    // PersonView.multi_community_follow is also fork-only. Its followed_at is
    // null for follows from before the fork recorded it.
    const views = items as (lemmyV4.PersonView & {
      multi_community_follow?: { followed_at?: string | null };
    })[];
    return {
      followers: views.map((view) => ({
        personApId: view.person.ap_id,
        followedAt: view.multi_community_follow?.followed_at ?? null,
        isBanned: view.banned,
        isBannedFromCommunity: false,
      })),
      persons: views.map((p) => convertPerson(p)),
      nextCursor: next_page ?? null,
    };
  }

  async createCommunityTag(form: Forms.CreateCommunityTag) {
    const createTagResponse = await this.client.createCommunityTag({
      community_id: form.communityId,
      name: form.name,
      display_name: form.displayName,
      summary: form.summary,
      color: form.color as lemmyV4.TagColor | undefined,
    });
    return convertCommunityTag(unwrapResponsData(createTagResponse));
  }

  async editCommunityTag(form: Forms.EditCommunityTag) {
    const editTagResponse = await this.client.editCommunityTag({
      tag_id: form.tagId,
      display_name: form.displayName,
      summary: form.summary,
      color: form.color as lemmyV4.TagColor | undefined,
    });
    return convertCommunityTag(unwrapResponsData(editTagResponse));
  }

  async deleteCommunityTag(form: Forms.DeleteCommunityTag) {
    const deleteTagResponse = await this.client.deleteCommunityTag({
      tag_id: form.tagId,
      delete: form.deleted,
    });
    return convertCommunityTag(unwrapResponsData(deleteTagResponse));
  }

  async addMultiCommunityFeedEntry(form: Forms.MultiCommunityFeedEntry) {
    const createEntryResponse = await this.client.createMultiCommunityEntry({
      id: form.feedId,
      community_id: form.communityId,
    });
    const { community_view } = unwrapResponsData(createEntryResponse);
    return convertCommunity(community_view);
  }

  async removeMultiCommunityFeedEntry(form: Forms.MultiCommunityFeedEntry) {
    unwrapResponsData(
      await this.client.deleteMultiCommunityEntry({
        id: form.feedId,
        community_id: form.communityId,
      }),
    );
  }

  // People in multi-communities are a zhifou.io Lemmy fork feature
  async addMultiCommunityFeedPersonEntry(
    form: Forms.MultiCommunityFeedPersonEntry,
  ) {
    const createEntryResponse = await this.client.wrapper<
      { id: number; person_id: number },
      { person_view: ForkPersonView }
    >(
      HTTP_POST,
      "/multi_community/person_entry",
      { id: form.feedId, person_id: form.personId },
      undefined,
    );
    const { person_view } = unwrapResponsData(createEntryResponse);
    return convertPerson(person_view);
  }

  async removeMultiCommunityFeedPersonEntry(
    form: Forms.MultiCommunityFeedPersonEntry,
  ) {
    unwrapResponsData(
      await this.client.wrapper<
        { id: number; person_id: number },
        lemmyV4.SuccessResponse
      >(
        HTTP_DELETE,
        "/multi_community/person_entry",
        { id: form.feedId, person_id: form.personId },
        undefined,
      ),
    );
  }

  // Only local people can be added to a multi-community
  async searchPersonsForFeed(
    form: Forms.SearchPersonsForFeed,
    options: RequestOptions,
  ) {
    const listPersonsResponse = await this.client.listPersons(
      {
        search_term: form.q,
        sort: "comment_score",
        type_: "local",
      },
      options,
    );
    const { items } = unwrapResponsData(listPersonsResponse);
    return items.map((p) => convertPerson(p));
  }

  // Same query and filtering as lemmy-ui's "Add a community" box
  // (searchCommunities + filterCommunitySelection)
  async searchCommunitiesForFeed(
    form: Forms.SearchCommunitiesForFeed,
    options: RequestOptions,
  ) {
    const listCommunitiesResponse = await this.client.listCommunities(
      {
        search_term: form.q,
        sort: "active_monthly",
        type_: "all",
        search_title_only: true,
      },
      options,
    );
    const { items } = unwrapResponsData(listCommunitiesResponse);
    return items
      .filter((c) => !c.community.posting_restricted_to_mods || c.can_mod)
      .filter((c) => {
        // lemmy-ui checks the user's follows, which include pending follows
        const followState = c.community_actions?.follow_state;
        return (
          c.community.visibility !== "private" ||
          followState === "accepted" ||
          followState === "pending"
        );
      })
      .map(convertCommunity);
  }

  async followCommunity(form: Forms.FollowCommunity) {
    const followCommunityResponse = await this.client.followCommunity({
      community_id: form.communityId,
      follow: form.follow,
    });
    const { community_view } = unwrapResponsData(followCommunityResponse);
    return {
      ...(!form.follow ? { subscribed: "NotSubscribed" } : null),
      ...convertCommunity(community_view),
    } satisfies Schemas.Community;
  }

  async editPost(form: Forms.EditPost) {
    const { post_id } = await this.resolveObjectId(form.apId);

    if (_.isNil(post_id)) {
      throw new Error("couldn't find post");
    }

    // Only touch tags when the form has them; an empty list clears them
    let tags: number[] | undefined;
    if (form.flairs) {
      const { community_view } = unwrapResponsData(
        await this.client.getPost({ id: post_id }),
      );
      tags = this.resolveTagIds(form.flairs, community_view.tags);
    }

    const editPostResponse = await this.client.editPost({
      post_id,
      url: form.url ?? undefined,
      body: form.body ?? undefined,
      name: form.title,
      ...(_.isString(form.authorName) ? { author_name: form.authorName } : {}),
      alt_text: form.altText ?? undefined,
      custom_thumbnail: form.thumbnailUrl ?? undefined,
      nsfw: form.nsfw ?? undefined,
      tags,
    });
    const { post_view } = unwrapResponsData(editPostResponse);

    return convertPost(post_view);
  }

  async logout() {
    const logoutResponse = await this.client.logout();
    const { success } = unwrapResponsData(logoutResponse);
    if (!success) {
      throw new Error("failed to logout");
    }
  }

  async getComments(form: Forms.GetComments, options: RequestOptions) {
    let post_id: number | undefined = undefined;

    if (form.postApId) {
      post_id = (await this.resolveObjectId(form.postApId)).post_id;

      if (_.isNil(post_id)) {
        throw new Error("could not find post");
      }
    }

    const sort = mapCommentSort(form.sort);

    const commentsResponse = !form.savedOnly
      ? await this.client.getComments(
          {
            post_id,
            type_: "all",
            sort,
            limit: this.limit,
            max_depth: form.maxDepth,
            page_cursor:
              form.pageCursor === INIT_PAGE_TOKEN ? undefined : form.pageCursor,
          },
          options,
        )
      : null;

    const savedCommentsResponse = form.savedOnly
      ? await this.client.listPersonSaved(
          {
            type_: "comments",
            page_cursor:
              form.pageCursor === INIT_PAGE_TOKEN ? undefined : form.pageCursor,
            limit: this.limit,
          },
          options,
        )
      : null;

    const comments = unwrapResponsData(commentsResponse);
    const savedComments = unwrapResponsData(savedCommentsResponse);

    const items =
      comments?.items ??
      savedComments?.items.filter((item) => item.type_ === "comment");

    const nextPage = comments?.next_page ?? savedComments?.next_page ?? null;

    return {
      comments: items?.map(convertComment) ?? [],
      creators:
        items?.map((item) => convertPerson({ person: item.creator }, item)) ??
        [],
      // Lemmy next cursor is broken when maxDepth is present.
      // It will page out to infinity until we get rate limited
      nextCursor: _.isNil(form.maxDepth) ? nextPage : null,
    };
  }

  async createComment({ postApId, body, parentId }: Forms.CreateComment) {
    const { post_id } = await this.resolveObjectId(postApId);

    if (_.isNil(post_id)) {
      throw new Error("could not find post");
    }

    const createCommentResponse = await this.client.createComment({
      post_id,
      content: body,
      parent_id: parentId,
    });
    const comment = unwrapResponsData(createCommentResponse);

    return convertComment(comment.comment_view);
  }

  async likeComment({ id, score }: Forms.LikeComment) {
    const likeCommentResponse = await this.client.likeComment({
      comment_id: id,
      is_upvote: score === 0 ? undefined : score === 1,
    });
    const { comment_view } = unwrapResponsData(likeCommentResponse);
    return convertComment(comment_view);
  }

  async saveComment(form: Forms.SaveComment) {
    const saveCommentResponse = await this.client.saveComment({
      comment_id: form.commentId,
      save: form.save,
    });
    const { comment_view } = unwrapResponsData(saveCommentResponse);
    return convertComment(comment_view);
  }

  async deleteComment({ id, deleted }: Forms.DeleteComment) {
    const deleteCommentResponse = await this.client.deleteComment({
      comment_id: id,
      deleted,
    });
    const { comment_view } = unwrapResponsData(deleteCommentResponse);
    return convertComment(comment_view);
  }

  async editComment({ id, body }: Forms.EditComment) {
    const editCommentResponse = await this.client.editComment({
      comment_id: id,
      content: body,
    });
    const { comment_view } = unwrapResponsData(editCommentResponse);
    return convertComment(comment_view);
  }

  async markPostRead(form: Forms.MarkPostRead) {
    const [firstPost] = form.postIds;
    if (form.postIds.length === 1 && firstPost) {
      const response = await this.client.markPostAsRead({
        post_id: firstPost,
        read: form.read,
      });
      unwrapResponsData(response);
    } else {
      if (form.read === false) {
        throw new Error("cant bulk mark multiple posts as unread");
      }
      const response = await this.client.markManyPostAsRead({
        post_ids: form.postIds,
        read: true,
      });
      unwrapResponsData(response);
    }
  }

  async login(form: Forms.Login) {
    try {
      const loginResponse = await this.client.login({
        username_or_email: form.username,
        password: form.password,
        totp_2fa_token: form.mfaCode,
        stay_logged_in: true,
      });
      const { jwt } = unwrapResponsData(loginResponse);
      if (_.isNil(jwt)) {
        throw new Error("api did not return jwt");
      }
      return { jwt };
    } catch (err) {
      if (isErrorLike(err) && is2faError(err)) {
        throw Errors.MFA_REQUIRED;
      }
      throw err;
    }
  }

  async getPrivateMessages(
    form: Forms.GetPrivateMessages,
    options: RequestOptions,
  ) {
    const listNotificationsResponse = await this.client.listNotifications(
      {
        type_: "private_message",
        unread_only: form.unreadOnly,
        page_cursor:
          form.pageCursor === INIT_PAGE_TOKEN ? undefined : form.pageCursor,
      },
      options,
    );
    const { items, next_page } = unwrapResponsData(listNotificationsResponse);
    const privateMessages = items.filter(
      (item) => item.data.type_ === "private_message",
    );
    const profiles = _.uniqBy(
      privateMessages.flatMap(({ data }) =>
        data.type_ === "private_message" ? [data.creator, data.recipient] : [],
      ),
      (p) => p.ap_id,
    ).map((person) => convertPerson({ person }));
    return {
      privateMessages: _.compact(
        privateMessages.map(({ data, notification }) =>
          data.type_ === "private_message"
            ? convertPrivateMessage(data, notification)
            : null,
        ),
      ),
      profiles,
      nextCursor: next_page ?? null,
    };
  }

  async createPrivateMessage(
    form: Forms.CreatePrivateMessage,
  ): Promise<Schemas.PrivateMessage> {
    const createPrivateMessageResponse = await this.client.createPrivateMessage(
      {
        content: form.body,
        recipient_id: form.recipientId,
      },
    );
    const { private_message_view } = unwrapResponsData(
      createPrivateMessageResponse,
    );
    return convertPrivateMessage(private_message_view);
  }

  async markPrivateMessageRead(form: Forms.MarkPrivateMessageRead) {
    const response = await this.client.markNotificationAsRead({
      notification_id: form.id,
      read: form.read,
    });
    unwrapResponsData(response);
  }

  async getReplies(form: Forms.GetReplies, options: RequestOptions) {
    const listNotificationsResponse = await this.client.listNotifications(
      {
        type_: "reply",
        page_cursor:
          form.pageCursor === INIT_PAGE_TOKEN ? undefined : form.pageCursor,
        unread_only: form.unreadOnly,
      },
      options,
    );
    const { items, next_page } = unwrapResponsData(listNotificationsResponse);

    const mentions = items.filter(({ data }) => data.type_ === "comment");

    return {
      replies: mentions.map(convertMentionReply),
      comments: _.compact(
        mentions.map(({ data }) =>
          data.type_ === "comment" ? convertComment(data) : null,
        ),
      ),
      profiles: _.unionBy(
        _.compact(
          mentions.map(({ data }) =>
            data.type_ === "comment"
              ? convertPerson({ person: data.creator })
              : null,
          ),
        ),
        (p) => p.apId,
      ),
      nextCursor: next_page ?? null,
    };
  }

  async getMentions(form: Forms.GetReplies, options: RequestOptions) {
    const listNotificationsResponse = await this.client.listNotifications(
      {
        type_: "mention",
        page_cursor:
          form.pageCursor === INIT_PAGE_TOKEN ? undefined : form.pageCursor,
        unread_only: form.unreadOnly,
      },
      options,
    );
    const { items, next_page } = unwrapResponsData(listNotificationsResponse);

    const mentions = items.filter(({ data }) => data.type_ === "comment");

    return {
      mentions: mentions.map(convertMentionReply),
      comments: _.compact(
        mentions.map(({ data }) =>
          data.type_ === "comment" ? convertComment(data) : null,
        ),
      ),
      profiles: _.unionBy(
        _.compact(
          mentions.map(({ data }) =>
            data.type_ === "comment"
              ? convertPerson({ person: data.creator })
              : null,
          ),
        ),
        (p) => p.apId,
      ),
      nextCursor: next_page ?? null,
    };
  }

  async markAllRead() {
    const response = await this.client.markAllNotificationsAsRead();
    unwrapResponsData(response);
  }

  async markReplyRead(form: Forms.MarkReplyRead) {
    const response = await this.client.markNotificationAsRead({
      notification_id: form.id,
      read: form.read,
    });
    unwrapResponsData(response);
  }

  async markMentionRead(form: Forms.MarkMentionRead) {
    const response = await this.client.markNotificationAsRead({
      notification_id: form.id,
      read: form.read,
    });
    unwrapResponsData(response);
  }

  async createPost(form: Forms.CreatePost) {
    const { community_view } = unwrapResponsData(
      await this.client.getCommunity({
        name: this.toCommunityName(form.communityHandle),
      }),
    );

    const createPostResponse = await this.client.createPost({
      alt_text: form.altText ?? undefined,
      body: form.body ?? undefined,
      community_id: community_view.community.id,
      custom_thumbnail: form.thumbnailUrl ?? undefined,
      name: form.title,
      ...(_.isString(form.authorName) ? { author_name: form.authorName } : {}),
      nsfw: form.nsfw ?? undefined,
      url: form.url ?? undefined,
      tags: this.resolveTagIds(form.flairs, community_view.tags),
    });
    const { post_view } = unwrapResponsData(createPostResponse);

    return convertPost(post_view);
  }

  async createPostReport(form: Forms.CreatePostReport) {
    const response = await this.client.createPostReport({
      post_id: form.postId,
      reason: form.reason,
    });
    unwrapResponsData(response);
  }

  async removePost(form: Forms.RemovePost) {
    const removePostResponse = await this.client.removePost({
      post_id: form.postId,
      removed: form.removed,
      reason: form.reason,
    });
    const { post_view } = unwrapResponsData(removePostResponse);
    return convertPost(post_view);
  }

  async lockPost(form: Forms.LockPost) {
    const lockPostResponse = await this.client.lockPost({
      post_id: form.postId,
      locked: form.locked,
      // TODO: add support for this
      reason: "",
    });
    const { post_view } = unwrapResponsData(lockPostResponse);
    return convertPost(post_view);
  }

  async createCommentReport(form: Forms.CreateCommentReport) {
    const response = await this.client.createCommentReport({
      comment_id: form.commentId,
      reason: form.reason,
    });
    unwrapResponsData(response);
  }

  async removeComment(form: Forms.RemoveComment) {
    const removeCommentResponse = await this.client.removeComment({
      comment_id: form.commentId,
      removed: form.removed,
      reason: form.reason,
    });
    const { comment_view } = unwrapResponsData(removeCommentResponse);
    return convertComment(comment_view);
  }

  async lockComment(form: Forms.LockComment) {
    const lockCommentResponse = await this.client.lockComment({
      comment_id: form.commentId,
      locked: form.locked,
      // TODO: add support for this
      reason: "",
    });
    const { comment_view } = unwrapResponsData(lockCommentResponse);
    return convertComment(comment_view);
  }

  async markCommentAsAnswer() {
    throw Errors.NOT_IMPLEMENTED;
    return {} as any;
  }

  async addCommentReactionEmoji() {
    throw Errors.NOT_IMPLEMENTED;
    return {} as any;
  }

  async addPostReactionEmoji() {
    throw Errors.NOT_IMPLEMENTED;
    return {} as any;
  }

  async blockPerson(form: Forms.BlockPerson): Promise<void> {
    const response = await this.client.blockPerson({
      person_id: form.personId,
      block: form.block,
    });
    unwrapResponsData(response);
  }

  async notePerson(form: Forms.NotePerson): Promise<void> {
    const response = await this.client.notePerson({
      person_id: form.personId,
      note: form.note,
    });
    unwrapResponsData(response);
  }

  async blockCommunity(form: Forms.BlockCommunity): Promise<void> {
    const response = await this.client.blockCommunity({
      community_id: form.communityId,
      block: form.block,
    });
    unwrapResponsData(response);
  }

  async blockInstance(form: Forms.BlockInstance): Promise<void> {
    const responses = await Promise.all([
      this.client.userBlockInstancePersons({
        instance_id: form.instanceId,
        block: form.block,
      }),
      this.client.userBlockInstanceCommunities({
        instance_id: form.instanceId,
        block: form.block,
      }),
    ]);
    unwrapResponseDataTuple(responses);
  }

  async uploadImage(form: Forms.UploadImage) {
    const uploadImageResponse = await this.client.uploadImage(form);
    const res = unwrapResponsData(uploadImageResponse);
    const fileId = res.filename;
    if (!res.image_url && fileId) {
      res.image_url = `${this.instance}/pictrs/image/${fileId}`;
    }
    return { url: res.image_url };
  }

  async deleteImage(form: Forms.DeleteImage) {
    const filename = form.url.split("/").pop();
    if (!filename) {
      return;
    }
    unwrapResponsData(await this.client.deleteMedia({ filename }));
  }

  async getMediaUploads(form: Forms.GetMediaUploads, options?: RequestOptions) {
    const response = await this.client.listMedia(
      {
        page_cursor:
          form.pageCursor === INIT_PAGE_TOKEN ? undefined : form.pageCursor,
        limit: MEDIA_UPLOADS_PAGE_SIZE,
      },
      options,
    );
    const { items, next_page } = unwrapResponsData(response);
    return {
      uploads: items.map(
        ({ local_image, post, in_use }: ForkLocalImageView) => ({
          // The same url Lemmy returns for a new upload
          url: `${this.instance}/api/v4/image/${local_image.pictrs_alias}`,
          createdAt: local_image.published_at,
          thumbnailForPost: post
            ? { apId: post.ap_id, title: post.name }
            : null,
          inUse: in_use ?? false,
        }),
      ),
      nextCursor: next_page ?? null,
    };
  }

  async getCaptcha(options: RequestOptions) {
    const getCaptchaResponse = await this.client.getCaptcha(options);
    const { ok } = unwrapResponsData(getCaptchaResponse);

    if (!ok) {
      throw new Error("couldn't get captcha");
    }
    return {
      uuid: ok.uuid,
      audioUrl: ok.wav,
      imgUrl: ok.png,
    };
  }

  async register(form: Forms.Register) {
    const registerResponse = await this.client.register({
      username: form.username,
      password: form.password,
      password_verify: form.repeatPassword,
      show_nsfw: form.showNsfw,
      email: form.email,
      captcha_uuid: form.captchaUuid,
      captcha_answer: form.captchaAnswer,
      answer: form.answer,
      stay_logged_in: true,
      // Not in the pinned lemmy-js-client's Register type
      ...({ token: form.inviteCode } as object),
    });
    const { jwt, registration_created, verify_email_sent } =
      unwrapResponsData(registerResponse);

    return {
      jwt: jwt ?? null,
      registrationCreated: registration_created,
      verifyEmailSent: verify_email_sent,
    };
  }

  async saveUserSettings(form: Forms.SaveUserSettings) {
    // v4 settings take no avatar or banner; they're uploaded on their own
    // endpoints, which set them on the account
    for (const [image, upload] of [
      [form.avatar, (image: File) => this.client.uploadUserAvatar({ image })],
      [form.banner, (image: File) => this.client.uploadUserBanner({ image })],
    ] as const) {
      if (image) {
        const { image_url } = unwrapResponsData(await upload(image));
        // lemmy-js-client's upload ignores the HTTP status, so a failed
        // upload shows up as a response without a url
        if (!image_url) {
          throw new Error("Couldn't upload image");
        }
      }
    }

    const settings = _.omitBy(
      {
        display_name: form.displayName,
        bio: form.bio,
        email: form.email,
        show_nsfw: form.showNsfw,
        blur_nsfw: form.blurNsfw,
        show_score: form.showScores,
        show_upvotes: form.showUpvotes,
        show_downvotes: _.isUndefined(form.showDownvotes)
          ? undefined
          : form.showDownvotes
            ? "show"
            : "hide",
        show_read_posts: form.showReadPosts,
        show_bot_accounts: form.showBotAccounts,
        blocking_keywords: form.blockingKeywords,
        infinite_scroll_enabled: form.infiniteScrollEnabled,
        interface_language: form.interfaceLanguage,
      },
      _.isUndefined,
    );
    if (!_.isEmpty(settings)) {
      unwrapResponsData(await this.client.saveUserSettings(settings));
    }
  }

  async changePassword(form: Forms.ChangePassword) {
    const { jwt } = unwrapResponsData(
      await this.client.changePassword({
        new_password: form.newPassword,
        new_password_verify: form.newPasswordVerify,
        old_password: form.oldPassword,
      }),
    );
    return { jwt: jwt ?? null };
  }

  async removeUserAvatar() {
    const response = await this.client.deleteUserAvatar();
    unwrapResponsData(response);
  }

  async getPostReports(form: Forms.GetPostReports, options: RequestOptions) {
    const listReportsResponse = await this.client.listReports(
      {
        type_: "posts",
        unresolved_only: form.unresolvedOnly,
        page_cursor:
          form.pageCursor === INIT_PAGE_TOKEN ? undefined : form.pageCursor,
      },
      options,
    );
    const { items, next_page } = unwrapResponsData(listReportsResponse);

    const post_reports = _.compact(
      items.map((item) => (item.type_ === "post" ? item : null)),
    );
    return {
      postReports: post_reports.map(convertPostReport),
      users: _.compact(
        post_reports.flatMap(({ creator, resolver }) => [
          convertPerson({ person: creator }),
          resolver ? convertPerson({ person: resolver }) : null,
        ]),
      ),
      posts: post_reports.flatMap((report) =>
        convertPost({
          ...report,
          creator: report.post_creator,
        }),
      ),
      communities: post_reports.map((report) =>
        convertCommunity({ community: report.community }),
      ),
      nextCursor: next_page ?? null,
    };
  }

  async getCommentReports(
    form: Forms.GetCommentReports,
    options: RequestOptions,
  ) {
    const listReportsResponse = await this.client.listReports(
      {
        type_: "comments",
        unresolved_only: form.unresolvedOnly,
        page_cursor:
          form.pageCursor === INIT_PAGE_TOKEN ? undefined : form.pageCursor,
      },
      options,
    );
    const { items, next_page } = unwrapResponsData(listReportsResponse);

    const comment_reports = _.compact(
      items.map((item) => (item.type_ === "comment" ? item : null)),
    );
    const commentReports = comment_reports.map(convertCommentReport);
    return {
      commentReports,
      users: _.compact(
        comment_reports.flatMap(({ creator, resolver }) => [
          convertPerson({ person: creator }),
          resolver ? convertPerson({ person: resolver }) : null,
        ]),
      ),
      comments: comment_reports.flatMap((report) =>
        convertComment({
          ...report,
          creator: report.comment_creator,
        }),
      ),
      communities: comment_reports.map((report) =>
        convertCommunity({ community: report.community }),
      ),
      nextCursor: next_page ?? null,
    };
  }

  async resolvePostReport(form: Forms.ResolvePostReport) {
    const resolvePostReportResponse = await this.client.resolvePostReport({
      report_id: form.reportId,
      resolved: form.resolved,
    });
    const { post_report_view } = unwrapResponsData(resolvePostReportResponse);
    return convertPostReport(post_report_view);
  }

  async resolveCommentReport(form: Forms.ResolveCommentReport) {
    const resolveCommentReportResponse = await this.client.resolveCommentReport(
      {
        report_id: form.reportId,
        resolved: form.resolved,
      },
    );
    const { comment_report_view } = unwrapResponsData(
      resolveCommentReportResponse,
    );
    return convertCommentReport(comment_report_view);
  }

  async getCommunityFollowRequests(
    form: Forms.GetCommunityFollowRequests,
    options: RequestOptions,
  ) {
    const listPendingFollowsResponse =
      await this.client.listCommunityPendingFollows(
        {
          unread_only: true,
          page_cursor:
            form.pageCursor === INIT_PAGE_TOKEN ? undefined : form.pageCursor,
          limit: this.limit,
        },
        options,
      );
    const { items, next_page } = unwrapResponsData(listPendingFollowsResponse);
    return {
      followRequests: items.map(({ person, community }) => ({
        personId: person.id,
        personApId: person.ap_id,
        personHandle: createHandle({ apId: person.ap_id, name: person.name }),
        communityId: community.id,
        communityApId: community.ap_id,
        communityHandle: createHandle({
          apId: community.ap_id,
          name: community.name,
        }),
      })),
      users: items.map(({ person }) => convertPerson({ person })),
      communities: items.map(({ community }) =>
        convertCommunity({ community }),
      ),
      nextCursor: next_page ?? null,
    };
  }

  async resolveCommunityFollowRequest(
    form: Forms.ResolveCommunityFollowRequest,
  ) {
    const approveResponse = await this.client.approveCommunityPendingFollow({
      community_id: form.communityId,
      follower_id: form.personId,
      approve: form.approve,
    });
    unwrapResponsData(approveResponse);
  }

  async getRegistrationApplications(
    form: Forms.GetRegistrationApplications,
    options?: RequestOptions,
  ) {
    const listResponse = await this.client.listRegistrationApplications(
      {
        unread_only: form.unreadOnly,
        page_cursor:
          form.pageCursor === INIT_PAGE_TOKEN ? undefined : form.pageCursor,
        limit: this.limit,
      },
      options,
    );
    const { items, next_page } = unwrapResponsData(listResponse);
    return {
      applications: items.map(
        ({
          registration_application: application,
          creator,
          creator_local_user,
          admin,
        }) => ({
          id: application.id,
          createdAt: application.published_at,
          personApId: creator.ap_id,
          personHandle: createHandle({
            apId: creator.ap_id,
            name: creator.name,
          }),
          answer: application.answer,
          email: creator_local_user.email ?? null,
          // An admin who acted either approved it or denied it
          status: _.isNil(application.admin_id)
            ? ("pending" as const)
            : creator_local_user.accepted_application
              ? ("approved" as const)
              : ("denied" as const),
          adminApId: admin?.ap_id ?? null,
          denyReason: application.deny_reason ?? null,
        }),
      ),
      users: items.map(({ creator }) => convertPerson({ person: creator })),
      nextCursor: next_page ?? null,
    };
  }

  async approveRegistrationApplication(
    form: Forms.ApproveRegistrationApplication,
  ) {
    unwrapResponsData(
      await this.client.approveRegistrationApplication({
        id: form.id,
        approve: form.approve,
        deny_reason: form.denyReason,
      }),
    );
  }

  async getInvitations(form: Forms.GetInvitations, options?: RequestOptions) {
    const response = await this.client.wrapper<
      { page_cursor?: string; limit: number },
      { items: LemmyInvitation[]; next_page?: string }
    >(
      HTTP_GET,
      "/account/invite/list",
      {
        page_cursor:
          form.pageCursor === INIT_PAGE_TOKEN ? undefined : form.pageCursor,
        limit: this.limit,
      },
      options,
    );
    const { items, next_page } = unwrapResponsData(response);
    return {
      invitations: items.map(convertInvitation),
      nextCursor: next_page ?? null,
    };
  }

  async createInvitation() {
    const response = await this.client.wrapper<
      { max_uses: number },
      { invite: LemmyInvitation }
    >(HTTP_POST, "/account/invite", { max_uses: 1 }, undefined);
    return convertInvitation(unwrapResponsData(response).invite);
  }

  async revokeInvitation(form: Forms.RevokeInvitation) {
    unwrapResponsData(
      await this.client.wrapper<{ token: string }, unknown>(
        HTTP_DELETE,
        "/account/invite",
        { token: form.token },
        undefined,
      ),
    );
  }

  async setRegistrationMode(form: Forms.SetRegistrationMode) {
    unwrapResponsData(
      await this.client.editSite({
        registration_mode: remapEnum(form.mode, {
          Closed: "closed",
          RequireApplication: "require_application",
          RequireInvitation: REGISTRATION_MODE_REQUIRE_INVITATION,
          Open: "open",
        } as const),
      }),
    );
  }

  async resolveObject(form: Forms.ResolveObject, options?: RequestOptions) {
    const resolveObjectResponse = await this.client.resolveObject(
      {
        q: form.q,
      },
      options,
    );
    const resolve = unwrapResponsData(resolveObjectResponse);
    const post = resolve.type_ === "post" ? resolve : undefined;
    const community = resolve.type_ === "community" ? resolve : undefined;
    const person = resolve.type_ === "person" ? resolve : undefined;
    const comment = resolve.type_ === "comment" ? resolve : undefined;
    const multiCommunity =
      resolve.type_ === "multi_community" ? resolve : undefined;
    return resolveObjectResponseSchema.parse({
      post: post ? convertPost(post) : null,
      community: community ? convertCommunity(community) : null,
      user: person ? convertPerson(person) : null,
      comment: comment ? convertComment(comment) : null,
      feed: multiCommunity ? convertFeed(multiCommunity).feed : null,
    });
  }

  async getLinkMetadata(form: Forms.GetLinkMetadata) {
    const getSiteMetadataResponse = await this.client.getSiteMetadata({
      url: form.url,
    });
    const { metadata } = unwrapResponsData(getSiteMetadataResponse);

    return {
      title: metadata.title,
      description: metadata.description,
      contentType: metadata.content_type,
      imageUrl: metadata.image,
      embedVideoUrl: metadata.embed_video_url,
    };
  }

  async getModlog(form: Forms.GetModlog, options: RequestOptions) {
    let community_id: number | undefined;
    if (form.communityHandle) {
      const { community } = await this.getCommunity(
        { handle: form.communityHandle },
        options,
      );
      community_id = community.id;
    }
    const getModlogResponse = await this.client.getModlog(
      {
        community_id,
        page_cursor:
          form.pageCursor === INIT_PAGE_TOKEN ? undefined : form.pageCursor,
        limit: this.limit,
      },
      options,
    );
    const response = unwrapResponsData(getModlogResponse);
    return {
      items: response.items.map(
        (view: lemmyV4.ModlogView): Schemas.ModlogItem => ({
          id: view.modlog.id,
          actionType: view.modlog.kind,
          isAdminAction: view.modlog.kind.startsWith("admin_"),
          createdAt: view.modlog.published_at,
          reason: view.modlog.reason ?? null,
          modId: view.moderator?.id ?? null,
          modApId: view.moderator?.ap_id ?? null,
          modHandle: view.moderator
            ? createHandle({
                apId: view.moderator.ap_id,
                name: view.moderator.name,
              })
            : null,
          userId: view.target_person?.id ?? null,
          userApId: view.target_person?.ap_id ?? null,
          userHandle: view.target_person
            ? createHandle({
                apId: view.target_person.ap_id,
                name: view.target_person.name,
              })
            : null,
          communityId: view.target_community?.id ?? null,
          communityApId: view.target_community?.ap_id ?? null,
          communityHandle: view.target_community
            ? createHandle({
                apId: view.target_community.ap_id,
                name: view.target_community.name,
              })
            : null,
          postId: view.target_post?.id ?? null,
          postApId: view.target_post?.ap_id ?? null,
          postTitle: view.target_post?.name ?? null,
          commentId: view.target_comment?.id ?? null,
          commentApId: view.target_comment?.ap_id ?? null,
          commentContent: view.target_comment?.content ?? null,
        }),
      ),
      nextCursor: response.next_page ?? null,
    };
  }

  getPostSorts() {
    return POST_SORTS;
  }

  getCommentSorts() {
    return COMMENT_SORTS;
  }

  getCommunitySorts() {
    return COMMUNITY_SORTS;
  }
}
