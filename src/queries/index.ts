import {
  useQuery,
  InfiniteData,
  useQueryClient,
  useMutation,
  UseQueryOptions,
  useQueries,
} from "@tanstack/react-query";
import { useFiltersStore } from "@/src/stores/filters";
import {
  Account,
  accountCanModerate,
  accountIsAdmin,
  getAccountSite,
  parseAccountInfo,
  useAuth,
  useCanModerate,
} from "../stores/auth";
// eslint-disable-next-line no-restricted-imports -- intentional: useRefreshAuthQuery iterates multiple accounts and must scope each cache write to a specific account explicitly
import { getCachePrefixer } from "../stores/auth";
import { useEffect, useMemo, useState } from "react";
import { useIsStale } from "../hooks/use-is-stale";
import _ from "lodash";
import { usePostFromStore, usePostsStore } from "../stores/posts";
import { useSettingsStore } from "../stores/settings";
import { useHideRead } from "../stores/utils";
import { z } from "zod";
import { useCommentsStore } from "../stores/comments";
import { useCommunitiesStore } from "../stores/communities";
import {
  encodePostParam,
  encodeApId,
  extractErrorContent,
  isFeedVisibleTo,
  isNotFoundError,
  lemmyTimestamp,
} from "../apis/utils";
import { useProfileFromStore, useProfilesStore } from "@/src/stores/profiles";
import { toast } from "sonner";
import {
  Draft,
  draftToCreatePostData,
  draftToEditPostData,
} from "@/src/stores/create-post";
import {
  isInfiniteQueryData,
  useThrottledInfiniteQuery,
} from "../tanstack-query/throttled-infinite-query";
import { produce } from "immer";
import {
  ApiBlueprint,
  Errors,
  Forms,
  Handle,
  INIT_PAGE_TOKEN,
  Schemas,
} from "../apis/api-blueprint";
import { apiClient } from "../apis/client";
import { SetOptional } from "type-fest";
import { env } from "@/src/env";
import { ensureValue, isErrorLike, isNotNil } from "../lib/utils";
import { voteQueue, voteVerb } from "../lib/voting";
import { normalizeInstance } from "../normalize-instance";
import { compressImage } from "../lib/image";
import { assertVideoDurationAllowed, isVideoFile } from "../lib/video";
import { useFlairsStore } from "@/src/stores/flairs";
import { confetti } from "@/src/lib/confetti";
import { resolveRoute, useHistory } from "@/src/routing";
import { getPostEmbed } from "../apis/post-embed";
import { useMultiCommunityFeedStore } from "@/src/stores/multi-community-feeds";
import { useRecentCommunitiesStore } from "@/src/stores/recent-communities";
import {
  supportsPersonNotes,
  supportsRegistrationApplications,
} from "../apis/support";
import { useTagUserStore } from "../stores/user-tags";
import { useConfirmationAlert } from "../hooks/alerts";
import { useShouldShowNsfw } from "../hooks/nsfw";
import pTimeout from "p-timeout";

type QueryOverwriteOptions = Pick<UseQueryOptions<any>, "retry" | "enabled">;

export function useApiClients(config?: { instance?: string; jwt?: string }) {
  const selectedAccountUuid = useAuth((s) => s.getSelectedAccount().uuid);
  const accounts = useAuth((s) => s.accounts);

  return useMemo(() => {
    const apis = accounts.map((account) => {
      const { instance, jwt } = account;
      const api = apiClient({ instance, jwt });

      const queryKeyPrefix: unknown[] = [
        `instance-${instance}`,
        `auth-${account.jwt ? "t" : "f"}`,
        `uuid-${account.uuid}`,
      ];

      return {
        api,
        queryKeyPrefix,
        isLoggedIn: !!account.jwt,
        account,
      };
    });

    const getInstanceOverride = () =>
      config?.instance
        ? {
            api: apiClient({ instance: config.instance, jwt: config.jwt }),
            queryKeyPrefix: [
              `instance-${config.instance}`,
              "auth-f",
              "uuid-null",
            ] as unknown[],
          }
        : null;

    const getDefaultInstance = () => ({
      api: apiClient({ instance: env.defaultInstance }),
      queryKeyPrefix: [
        `instance-${env.defaultInstance}`,
        "auth-f",
        "uuid-null",
      ] as unknown[],
    });

    return {
      apis,
      ...(getInstanceOverride() ??
        apis.find((api) => api.account.uuid === selectedAccountUuid) ??
        getDefaultInstance()),
    };
  }, [accounts, selectedAccountUuid, config?.instance, config?.jwt]);
}

export function useSoftware(account?: Account) {
  const [software, setSoftware] = useState<
    | {
        software: "lemmy" | "piefed";
        softwareVersion: string;
      }
    | {
        software: undefined;
        softwareVersion: undefined;
      }
  >({
    software: undefined,
    softwareVersion: undefined,
  });
  const { api } = useApiClients(account);

  useEffect(() => {
    let canceled = false;
    api.then(({ software, softwareVersion }) => {
      if (!canceled) {
        setSoftware({
          software,
          softwareVersion,
        });
      }
    });
    return () => {
      canceled = true;
    };
  }, [api]);

  return software;
}

export function usePersonDetailsQuery({
  actorId,
  enabled = true,
}: {
  actorId?: string;
  enabled?: boolean;
}) {
  const { api, queryKeyPrefix } = useApiClients();

  const queryKey = [...queryKeyPrefix, "getPersonDetails", actorId];

  const cacheProfiles = useProfilesStore((s) => s.cacheProfiles);
  const getCachePrefixer = useAuth((s) => s.getCachePrefixer);

  return useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      if (!actorId) {
        throw new Error("person_id undefined");
      }
      const person = await (
        await api
      ).getPerson(
        {
          apIdOrUsername: actorId,
        },
        { signal },
      );
      cacheProfiles(getCachePrefixer(), [person]);
      return {
        apId: person.apId,
      };
    },
    enabled: !!actorId && enabled,
  });
}

export function usePersonCommunitiesQuery({ personId }: { personId?: number }) {
  const { api, queryKeyPrefix } = useApiClients();
  const getCachePrefixer = useAuth((s) => s.getCachePrefixer);
  const cacheCommunities = useCommunitiesStore((s) => s.cacheCommunities);
  const cacheFeeds = useMultiCommunityFeedStore((s) => s.cacheFeeds);
  return useQuery({
    queryKey: [...queryKeyPrefix, "getPersonCommunities", personId],
    queryFn: async ({ signal }) => {
      if (_.isNil(personId)) {
        throw new Error("personId undefined");
      }
      const { created, moderates, feeds } = await (
        await api
      ).getPersonCommunities({ personId }, { signal });
      cacheCommunities(
        getCachePrefixer(),
        [...created, ...moderates].map((communityView) => ({ communityView })),
      );
      cacheFeeds(
        getCachePrefixer(),
        feeds.map((feedView) => ({ feedView })),
      );
      return {
        createdHandles: created.map((c) => c.handle),
        communityHandles: moderates.map((c) => c.handle),
        feedApIds: feeds.map((f) => f.apId),
      };
    },
    enabled: !_.isNil(personId),
  });
}

function usePersonFeedKey({
  apIdOrUsername,
  type,
  sort,
}: Partial<Forms.GetPersonContent>) {
  const { queryKeyPrefix } = useApiClients();
  const queryKey = [...queryKeyPrefix, "getPersonFeed", apIdOrUsername];
  if (type || sort) {
    queryKey.push({ type, sort });
  }
  return queryKey;
}

export function usePersonFeedQuery({
  apIdOrUsername,
  type,
  sort,
}: SetOptional<Forms.GetPersonContent, "apIdOrUsername">) {
  const { api } = useApiClients();

  const { postSort } = useAvailableSortsQuery();

  sort ??= postSort;

  const queryKey = usePersonFeedKey({
    apIdOrUsername,
    type,
    sort,
  });

  const cacheComments = useCommentsStore((s) => s.cacheComments);

  const cachePosts = usePostsStore((s) => s.cachePosts);
  const getCachePrefixer = useAuth((s) => s.getCachePrefixer);

  return useThrottledInfiniteQuery({
    queryKey,
    queryFn: async ({ pageParam, signal }) => {
      if (!apIdOrUsername) {
        throw new Error("person_id undefined");
      }

      const { posts, comments, nextCursor } = await (
        await api
      ).getPersonContent(
        {
          apIdOrUsername,
          pageCursor: pageParam,
          type,
          sort,
        },
        { signal },
      );

      cachePosts(getCachePrefixer(), posts);
      cacheComments(getCachePrefixer(), comments);

      return {
        posts: posts.map((p) => p.apId),
        comments: comments.map((c) => c.path),
        next_page: nextCursor,
      };
    },
    enabled: !!apIdOrUsername,
    initialPageParam: INIT_PAGE_TOKEN,
    getNextPageParam: (data) => data.next_page,
  });
}

export function usePostQuery({
  ap_id: apId,
  enabled,
}: {
  ap_id?: string;
  enabled?: boolean;
}) {
  const { api, queryKeyPrefix } = useApiClients();

  const queryKey = [...queryKeyPrefix, "getPost", apId];

  const initialData = usePostFromStore(apId);

  const getCachePrefixer = useAuth((s) => s.getCachePrefixer);
  const cachePosts = usePostsStore((s) => s.cachePosts);
  const cacheCommunities = useCommunitiesStore((s) => s.cacheCommunities);
  const cacheProfiles = useProfilesStore((s) => s.cacheProfiles);
  const cacheFlairs = useFlairsStore((s) => s.cacheFlairs);

  return useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      if (!apId) {
        throw new Error("ap_id undefined");
      }

      const { post, profiles, community, flairs } = await (
        await api
      ).getPost({ apId }, { signal });

      cachePosts(getCachePrefixer(), [
        {
          ...post,
          // Fetching an individual post marks it
          // as read, but not until the next request
          // is made. We mark it as read here knowing
          // that on Lemmy's end it is now read.
          read: true,
        },
      ]);

      if (community) {
        cacheCommunities(getCachePrefixer(), [{ communityView: community }]);
      }
      if (profiles) {
        cacheProfiles(getCachePrefixer(), profiles);
      }
      if (flairs) {
        cacheFlairs(getCachePrefixer(), flairs);
      }

      return {};
    },
    enabled: !!apId && enabled,
    initialData,
    refetchOnMount: "always",
  });
}

function useCommentsKey() {
  const { queryKeyPrefix } = useApiClients();

  const commentSort = useFiltersStore((s) => s.commentSort);

  return (form: Forms.GetComments) => {
    const queryKey = [...queryKeyPrefix, "getComments"];

    if (form.postApId) {
      queryKey.push(`postApId-${form.postApId}`);
    }

    if (_.isNumber(form.parentId)) {
      queryKey.push(`parent-${form.parentId}`);
    }

    const sort = form.sort ?? commentSort;
    if (sort) {
      queryKey.push(`sort-${form.sort}`);
    }

    return queryKey;
  };
}

export function useCommentsQuery(
  form: Forms.GetComments,
  options?: {
    enabled?: boolean;
  },
) {
  const enabled = options?.enabled ?? true;

  const { commentSort } = useAvailableSortsQuery();
  const sort = form.sort ?? commentSort;
  const { api } = useApiClients();

  form = {
    maxDepth: 6,
    sort,
    ...form,
  };

  const queryKey = useCommentsKey()(form);

  const getCachePrefixer = useAuth((s) => s.getCachePrefixer);
  const cacheComments = useCommentsStore((s) => s.cacheComments);
  const cacheProfiles = useProfilesStore((s) => s.cacheProfiles);

  return useThrottledInfiniteQuery({
    queryKey,
    queryFn: async ({ pageParam, signal }) => {
      const { comments, creators, nextCursor } = await (
        await api
      ).getComments(
        {
          ...form,
          pageCursor: pageParam ?? undefined,
          sort,
        },
        {
          signal,
        },
      );

      cacheComments(getCachePrefixer(), comments);
      cacheProfiles(getCachePrefixer(), creators);

      return {
        comments: comments.map((c) => c.path),
        nextCursor,
      };
    },
    enabled: enabled && (!_.isNil(form.postApId) || !_.isNil(form.savedOnly)),
    getNextPageParam: (data) => data.nextCursor,
    initialPageParam: INIT_PAGE_TOKEN,
    refetchOnMount: "always",
  });
}

export function usePostsKey(config?: Forms.GetPosts) {
  const { queryKeyPrefix } = useApiClients();
  const { communityHandle, ...form } = config ?? {};

  const { postSort } = useAvailableSortsQuery();
  const sort = form?.sort ?? postSort;

  const queryKey = [...queryKeyPrefix, sort];
  if (communityHandle) {
    queryKey.push(communityHandle);
  }
  if (Object.keys(form).length > 0) {
    queryKey.push(form);
  }

  return queryKey;
}

/** How often to check for new posts in the feed. */
const NEW_POSTS_CHECK_INTERVAL_MS = 60_000;

export function useMostRecentPostQuery(
  featuredContext: "local" | "community" | "feed",
  form: Forms.GetPosts,
  // WARNING: do not destructure this at the call site — TanStack Query warns
  // against spreading query results. We read only .dataUpdatedAt and
  // .isFetching here, which is safe.
  postsQuery: { dataUpdatedAt: number; isFetching: boolean },
) {
  const { api, queryKeyPrefix } = useApiClients();

  const postsIsStale = useIsStale(postsQuery, NEW_POSTS_CHECK_INTERVAL_MS);

  const { postSort } = useAvailableSortsQuery();
  const sort = form.sort ?? postSort;

  const hideRead = useHideRead();
  const showNsfw = useShouldShowNsfw();

  form = {
    showRead: !hideRead,
    sort,
    showNsfw,
    ...form,
  } satisfies Forms.GetPosts;

  return useQuery({
    queryKey: [...queryKeyPrefix, "mostRecentPost", featuredContext, form],
    enabled: postsIsStale && !postsQuery.isFetching,
    queryFn: async ({ signal }) => {
      const { posts } = await (
        await api
      ).getPosts(
        {
          ...form,
          sort: form.sort,
          type: form.type,
          ignoreSticky: true,
          limit: 10,
        },
        { signal },
      );
      return (
        posts.find(({ post }) => {
          switch (featuredContext) {
            case "local":
              return !post.featuredLocal;
            case "community":
              return !post.featuredCommunity;
            case "feed":
              // Feeds don't have pinned posts, so no filtering needed.
              return true;
          }
        })?.post.apId ?? null
      );
    },
    refetchInterval: NEW_POSTS_CHECK_INTERVAL_MS,
    refetchIntervalInBackground: true,
    refetchOnWindowFocus: true,
  });
}

export function usePostsQuery(form: Forms.GetPosts) {
  const isLoggedIn = useAuth((s) => s.isLoggedIn());
  const { api } = useApiClients();

  const { postSort } = useAvailableSortsQuery();
  const sort = form.sort ?? postSort;

  const hideRead = useHideRead();
  const showNsfw = useShouldShowNsfw();

  form = {
    showRead: !hideRead,
    sort,
    showNsfw,
    ...form,
  };

  const queryKey = usePostsKey(form);

  const cachePosts = usePostsStore((s) => s.cachePosts);
  // const patchPost = usePostsStore((s) => s.patchPost);

  const cacheCommunities = useCommunitiesStore((s) => s.cacheCommunities);
  const cacheProfiles = useProfilesStore((s) => s.cacheProfiles);
  const getCachePrefixer = useAuth((s) => s.getCachePrefixer);
  const cacheFlairs = useFlairsStore((s) => s.cacheFlairs);

  const queryFn = async ({
    pageParam,
    signal,
  }: {
    pageParam: string;
    signal: AbortSignal;
  }) => {
    const { posts, nextCursor } = await (
      await api
    ).getPosts(
      {
        ...form,
        pageCursor: pageParam,
      },
      { signal },
    );

    cachePosts(
      getCachePrefixer(),
      posts.map((p) => p.post),
    );

    cacheCommunities(
      getCachePrefixer(),
      posts
        .map((p) => p.community)
        .filter(isNotNil)
        .map((communityView) => ({ communityView })),
    );

    cacheProfiles(
      getCachePrefixer(),
      posts.map((p) => p.creator).filter(isNotNil),
    );

    cacheFlairs(
      getCachePrefixer(),
      posts.flatMap((p) => p.flairs).filter(isNotNil),
    );

    return {
      posts: posts.map((p) => p.post.apId),
      imagePosts: posts
        .filter((p) => getPostEmbed(p.post).type === "image")
        .map((p) => p.post.apId),
      nextCursor,
    };
  };

  return useThrottledInfiniteQuery({
    queryKey,
    queryFn,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    initialPageParam: INIT_PAGE_TOKEN,
    enabled:
      form.type === "Subscribed" || form.type === "Following"
        ? isLoggedIn
        : true,
    reduceAutomaticRefetch: true,
  });
}

export function useListCommunitiesQuery(
  form: Forms.GetCommunities,
  options?: QueryOverwriteOptions,
) {
  const isLoggedIn = useAuth((s) => s.isLoggedIn());
  const { api, queryKeyPrefix } = useApiClients();
  const getCachePrefixer = useAuth((s) => s.getCachePrefixer);
  const { communitySort } = useAvailableSortsQuery();
  const showNsfw = useShouldShowNsfw();

  form = {
    sort: form.sort ?? communitySort,
    showNsfw,
    ...form,
  };

  const cacheCommunities = useCommunitiesStore((s) => s.cacheCommunities);

  const enabled = options?.enabled ?? true;

  return useThrottledInfiniteQuery({
    queryKey: [...queryKeyPrefix, "listCommunities", form],
    queryFn: async ({ pageParam, signal }) => {
      const { communities, nextCursor } = await (
        await api
      ).getCommunities(
        {
          ...form,
          pageCursor: pageParam,
        },
        {
          signal,
        },
      );
      cacheCommunities(
        getCachePrefixer(),
        communities.map((communityView) => ({ communityView })),
      );
      return {
        communities: communities.map((c) => c.handle),
        nextPage: nextCursor,
      };
    },
    getNextPageParam: (data) => data.nextPage,
    initialPageParam: INIT_PAGE_TOKEN,
    ...options,
    enabled:
      enabled &&
      (form.type === "Subscribed" || form.type === "ModeratorView"
        ? isLoggedIn
        : true),
  });
}

export function useListMultiCommunityFeedsQuery(
  form: Forms.GetMultiCommunityFeeds,
  options?: QueryOverwriteOptions,
) {
  const { api, queryKeyPrefix } = useApiClients();
  const getCachePrefixer = useAuth((s) => s.getCachePrefixer);
  const cacheFeeds = useMultiCommunityFeedStore((s) => s.cacheFeeds);
  const myApId = useAuth(
    (s) => getAccountSite(s.getSelectedAccount())?.me?.apId,
  );
  const isAdmin = useAuth((s) => {
    const site = getAccountSite(s.getSelectedAccount());
    return !!site?.me?.apId && !!site.admins?.includes(site.me.apId);
  });
  // The viewer decides which deleted feeds show, and the site (who we are,
  // who the admins are) can load after the first fetch
  const queryKey = [
    ...queryKeyPrefix,
    "getMultiCommunityFeeds",
    form,
    myApId ?? null,
    isAdmin,
  ];
  return useThrottledInfiniteQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      const res = await (await api).getMultiCommunityFeeds(form, { signal });
      const feeds = res.multiCommunityFeeds.filter((feed) =>
        isFeedVisibleTo(feed, { apId: myApId, isAdmin }),
      );
      cacheFeeds(
        getCachePrefixer(),
        feeds.map((feedView) => ({ feedView })),
      );
      return feeds.map((f) => f.apId);
    },
    getNextPageParam: () => null,
    initialPageParam: INIT_PAGE_TOKEN,
    ...options,
  });
}

export function useMultiCommunityFeedQuery(
  form: Forms.GetMultiCommunityFeed,
  options?: QueryOverwriteOptions,
) {
  const { api, queryKeyPrefix } = useApiClients();
  const getCachePrefixer = useAuth((s) => s.getCachePrefixer);
  const cacheFeeds = useMultiCommunityFeedStore((s) => s.cacheFeeds);
  const cacheCommunities = useCommunitiesStore((s) => s.cacheCommunities);
  const cacheProfiles = useProfilesStore((s) => s.cacheProfiles);
  const queryKey = [...queryKeyPrefix, "getMultiCommunityFeed", form.apId];
  return useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      const res = await (await api).getMultiCommunityFeed(form, { signal });
      cacheFeeds(getCachePrefixer(), [{ feedView: res.feed }]);
      cacheCommunities(
        getCachePrefixer(),
        res.communities.map((communityView) => ({ communityView })),
      );
      const profiles = res.owner ? [res.owner, ...res.persons] : res.persons;
      if (profiles.length > 0) {
        cacheProfiles(getCachePrefixer(), profiles);
      }
      return res.feed.apId;
    },
    enabled: !!form.apId,
    ...options,
  });
}

export function useCommunityQuery({
  enabled = true,
  ...form
}: {
  enabled?: boolean;
  name?: Handle;
  instance?: string;
}) {
  const { api, queryKeyPrefix } = useApiClients();

  const getCachePrefixer = useAuth((s) => s.getCachePrefixer);
  const cacheCommunities = useCommunitiesStore((s) => s.cacheCommunities);
  const cacheProfiles = useProfilesStore((s) => s.cacheProfiles);
  const cacheFlairs = useFlairsStore((s) => s.cacheFlairs);
  const patchCommunity = useCommunitiesStore((s) => s.patchCommunity);
  const removeRecent = useRecentCommunitiesStore((s) => s.remove);

  const queryKey = [
    ...queryKeyPrefix,
    "getCommunity",
    `getCommunity-${form.name}`,
  ];

  return useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      const res = await (
        await api
      )
        .getCommunity(
          {
            handle: form.name,
          },
          {
            signal,
          },
        )
        .catch((err: unknown) => {
          // Purged, or deleted while we're not a mod, so stop listing it
          // under Recent. Also mark the cached copy deleted, or the page
          // would add that copy back to Recent on the next visit.
          if (form.name && isNotFoundError(err)) {
            removeRecent(form.name);
            const prefix = getCachePrefixer();
            if (useCommunitiesStore.getState().communities[prefix(form.name)]) {
              patchCommunity(form.name, prefix, {
                communityView: { deleted: true },
              });
            }
          }
          throw err;
        });
      cacheCommunities(getCachePrefixer(), [
        {
          communityView: res.community,
          mods: res.mods,
          flairs: res.flairs,
          creatorApId: res.creator?.apId ?? null,
        },
      ]);
      cacheProfiles(
        getCachePrefixer(),
        _.uniqBy(res.creator ? [...res.mods, res.creator] : res.mods, "apId"),
      );
      if (res.flairs) {
        cacheFlairs(getCachePrefixer(), res.flairs);
      }
      return {};
    },
    enabled: !!form.name && enabled,
  });
}

function is2faError(err?: Error | null) {
  return err && err.message.includes("missing_totp_token");
}

export function useInstanceSoftwareQuery(
  { instance }: { instance?: string },
  options?: QueryOverwriteOptions,
) {
  return useQuery({
    queryKey: ["getInstanceSoftware", instance],
    queryFn: async () => {
      if (!instance) {
        throw new Error("this should never happen");
      }
      const api = await apiClient({ instance });
      return api.software;
    },
    ...options,
    enabled: _.isString(instance) && options?.enabled !== false,
  });
}

export function useSiteQuery(
  { instance }: { instance: string },
  options?: QueryOverwriteOptions,
) {
  return useQuery({
    queryKey: ["getSite", instance],
    queryFn: async ({ signal }) => {
      const api = await apiClient({ instance });
      return await api.getSite({ signal });
    },
    ...options,
  });
}

export function useRegisterMutation(config: {
  addAccount?: boolean;
  instance?: string;
}) {
  const { api } = useApiClients({ instance: config?.instance });

  const updateSelectedAccount = useAuth((s) => s.updateSelectedAccount);
  const addAccount = useAuth((s) => s.addAccount);

  const queryClient = useQueryClient();
  const refreshAuthKey = useRefreshAuthKey();

  const mutation = useMutation({
    mutationFn: async (form: Forms.Register) => {
      const res = await (await api).register(form);
      if (res.jwt && config.instance) {
        const payload = {
          jwt: res.jwt,
          instance: config.instance,
        };
        if (config?.addAccount) {
          addAccount(payload);
        } else {
          updateSelectedAccount(payload);
        }
      }
      return res;
    },
    onSuccess: ({ jwt, registrationCreated, verifyEmailSent }) => {
      queryClient.invalidateQueries({
        queryKey: refreshAuthKey,
      });
      if (!jwt) {
        toast.success(
          [
            verifyEmailSent && "Check your email to confirm registration.",
            registrationCreated &&
              "Your account will be approved soon then you can login.",
          ]
            .filter(Boolean)
            .join(" "),
          {
            duration: 20 * 1000,
          },
        );
      }
    },
    onError: (err) => {
      if (err !== Errors.MFA_REQUIRED) {
        toast.error(extractErrorContent(err));
        console.error(extractErrorContent(err));
      }
    },
  });

  return {
    ...mutation,
    needs2FA: is2faError(mutation.error),
  };
}

export function useLoginMutation(config: {
  addAccount?: boolean;
  instance?: string;
}) {
  const { api } = useApiClients(config);

  const updateSelectedAccount = useAuth((s) => s.updateSelectedAccount);
  const addAccount = useAuth((s) => s.addAccount);

  const queryClient = useQueryClient();
  const refreshAuthKey = useRefreshAuthKey();

  const mutation = useMutation({
    mutationFn: async (form: Forms.Login) => {
      const res = await (await api).login(form);
      if (res.jwt && config.instance) {
        const payload = {
          jwt: res.jwt,
          instance: config.instance,
        };
        if (config?.addAccount) {
          addAccount(payload);
        } else {
          updateSelectedAccount(payload);
        }
      }
      return res;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: refreshAuthKey,
      });
    },
    onError: (err) => {
      if (err !== Errors.MFA_REQUIRED) {
        toast.error(extractErrorContent(err));
        console.error(err);
      }
    },
  });

  return {
    ...mutation,
    needsMfa: mutation.error === Errors.MFA_REQUIRED,
  };
}

function useRefreshAuthKey() {
  return ["refreshAuth"];
}

export function useRefreshAuthQuery() {
  const { apis } = useApiClients();

  const updateAccountSite = useAuth((s) => s.updateAccountSite);
  const selectedAccountUuid = useAuth((s) => s.getSelectedAccount().uuid);

  const cacheCommunities = useCommunitiesStore((s) => s.cacheCommunities);
  const cacheProfiles = useProfilesStore((s) => s.cacheProfiles);

  const setNsfwPreviouslyEnabled = useSettingsStore(
    (s) => s.setNsfwPreviouslyEnabled,
  );

  const queryKey = useRefreshAuthKey();

  const queries = useQueries({
    queries: apis.map(({ api, account, queryKeyPrefix }) => ({
      queryKey: [...queryKey, ...queryKeyPrefix],
      queryFn: async ({ signal }) => {
        const sitePromise = (await api).getSite({ signal });

        const { profiles, communities, site } = await pTimeout(sitePromise, {
          milliseconds: 15 * 1000,
        });

        if (profiles) {
          cacheProfiles(getCachePrefixer(account), profiles);
        }

        if (communities) {
          cacheCommunities(
            getCachePrefixer(account),
            communities.map((community) => ({
              communityView: community,
            })),
          );
        }

        updateAccountSite(account.uuid, site);
        if (site.showNsfw) {
          setNsfwPreviouslyEnabled(true);
        }

        return {};
      },
      refetchOnWindowFocus: "always",
      refetchOnMount: "always",
    })),
  });

  const selectedAccountIndex = apis.findIndex(
    ({ account }) => account.uuid === selectedAccountUuid,
  );
  return queries[selectedAccountIndex];
}

export function useLogoutMutation() {
  const listingType = useFiltersStore((s) => s.listingType);
  const setListingType = useFiltersStore((s) => s.setListingType);
  const communitiesListingType = useFiltersStore(
    (s) => s.communitiesListingType,
  );
  const setCommunitiesListingType = useFiltersStore(
    (s) => s.setCommunitiesListingType,
  );

  const mut = useMutation({
    mutationFn: async (account: Account) => {
      const api = await apiClient(account);
      await api.logout();
    },
    onSuccess: (_res, account) => {
      logout(account.uuid);
      resetFilters();
    },
  });

  const logout = useAuth((s) => s.logout);

  const resetFilters = () => {
    // These listings only have content when logged in
    if (
      listingType === "Subscribed" ||
      listingType === "Following" ||
      listingType === "ModeratorView"
    ) {
      setListingType("All");
    }
    if (communitiesListingType === "Subscribed") {
      setCommunitiesListingType("All");
    }
  };

  return mut;
}

export function useUpdateUserSettingsMutation() {
  const queryClient = useQueryClient();
  const queryKey = useRefreshAuthKey();

  return useMutation({
    mutationFn: async ({
      account,
      form,
    }: {
      account: Account;
      form: Forms.SaveUserSettings;
    }) => {
      if (form.avatar) {
        form.avatar = await compressImage(form.avatar);
      }
      if (form.banner) {
        form.banner = await compressImage(form.banner);
      }
      const api = await apiClient(account);
      await api.saveUserSettings(form);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey,
      });
    },
    onError: (err) => {
      if (isErrorLike(err)) {
        toast.error(extractErrorContent(err));
      } else {
        toast.error("An unexpected error occured");
      }
      console.error(err);
    },
  });
}

export function useChangePasswordMutation() {
  const queryClient = useQueryClient();
  const queryKey = useRefreshAuthKey();
  const updateAccountJwt = useAuth((s) => s.updateAccountJwt);

  return useMutation({
    mutationFn: async ({
      account,
      form,
    }: {
      account: Account;
      form: Forms.ChangePassword;
    }) => {
      const api = await apiClient(account);
      const { jwt } = await api.changePassword(form);
      // The old jwt is invalidated server side
      if (jwt) {
        updateAccountJwt(account.uuid, jwt);
      }
    },
    onSuccess: () => {
      toast.success("Password changed");
      queryClient.invalidateQueries({
        queryKey,
      });
    },
    onError: (err) => {
      if (isErrorLike(err)) {
        toast.error(extractErrorContent(err));
      } else {
        toast.error("An unexpected error occured");
      }
      console.error(err);
    },
  });
}

export function useRemoveUserAvatarMutation() {
  const queryClient = useQueryClient();
  const queryKey = useRefreshAuthKey();

  return useMutation({
    mutationFn: async (account: Account) => {
      const api = await apiClient(account);
      await api.removeUserAvatar();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey,
      });
    },
    onError: (err) => {
      if (isErrorLike(err)) {
        toast.error(extractErrorContent(err));
      } else {
        toast.error("An unexpected error occured");
      }
      console.error(err);
    },
  });
}

interface CustumCreateCommentLike extends Forms.LikeComment {
  path: string;
}

export function useLikeCommentMutation() {
  const { api } = useApiClients();
  const getCachePrefixer = useAuth((s) => s.getCachePrefixer);
  const patchComment = useCommentsStore((s) => s.patchComment);
  const cacheComments = useCommentsStore((s) => s.cacheComments);

  const queueKey = (path: string) => `comment:${getCachePrefixer()(path)}`;

  return useMutation({
    mutationFn: async (form: CustumCreateCommentLike) =>
      voteQueue.run(queueKey(form.path), async () =>
        (await api).likeComment(_.omit(form, ["path"])),
      ),
    onMutate: ({ score, path }) => {
      patchComment(path, getCachePrefixer(), () => ({
        optimisticMyVote: score,
      }));
      return { ticket: voteQueue.ticket(queueKey(path)) };
    },
    onSuccess: (data, { path }, context) => {
      // See useLikePostMutation
      cacheComments(getCachePrefixer(), [
        {
          ...data,
          ...(voteQueue.isLatest(queueKey(path), context.ticket)
            ? { optimisticMyVote: undefined }
            : null),
        },
      ]);
    },
    onError: (err, { path, score }, context) => {
      if (context && voteQueue.isLatest(queueKey(path), context.ticket)) {
        patchComment(path, getCachePrefixer(), () => ({
          optimisticMyVote: undefined,
        }));
      }
      if (isErrorLike(err)) {
        toast.error(extractErrorContent(err));
      } else {
        toast.error(`Couldn't ${voteVerb(score)} comment`);
      }
    },
  });
}

export function useSaveCommentMutation(path?: string) {
  const queryClient = useQueryClient();
  const { api } = useApiClients();
  const patchComment = useCommentsStore((s) => s.patchComment);
  const getCachePrefixer = useAuth((s) => s.getCachePrefixer);

  const commentsQueryKey = useCommentsKey()({
    savedOnly: true,
    maxDepth: undefined,
    sort: "New",
  });

  return useMutation({
    mutationFn: async (form: Forms.SaveComment) =>
      (await api).saveComment(form),
    onMutate: ({ save }) => {
      if (path) {
        patchComment(path, getCachePrefixer(), () => ({
          optimisticSaved: save,
        }));
      }
    },
    onSuccess: (post) => {
      if (path) {
        patchComment(path, getCachePrefixer(), () => ({
          ...post,
          optimisticSaved: undefined,
        }));
      }
      queryClient.invalidateQueries({
        queryKey: commentsQueryKey,
      });
    },
    onError: (err, { save }) => {
      if (path) {
        patchComment(path, getCachePrefixer(), () => ({
          optimisticSaved: undefined,
        }));
      }
      if (isErrorLike(err)) {
        toast.error(extractErrorContent(err));
      } else {
        toast.error(`Couldn't ${save ? "save" : "unsave"} comment`);
      }
    },
  });
}

interface CreateComment extends Forms.CreateComment {
  parentPath?: string;
  queryKeyParentId?: number;
}

export function useCreateCommentMutation() {
  const queryClient = useQueryClient();
  const { api } = useApiClients();
  const myProfile = useAuth((s) => getAccountSite(s.getSelectedAccount())?.me);
  const commentSort = useFiltersStore((s) => s.commentSort);
  const cacheComments = useCommentsStore((s) => s.cacheComments);
  const markCommentForRemoval = useCommentsStore(
    (s) => s.markCommentForRemoval,
  );

  const getCachePrefixer = useAuth((s) => s.getCachePrefixer);

  const getCommentsKey = useCommentsKey();

  const patchReactQuery = ({
    sorts,
    postApId,
    queryKeyParentId,
    patchFn,
  }: {
    sorts: string[] | Readonly<string[]>;
    postApId: string;
    queryKeyParentId?: number;
    patchFn: (comments?: string[]) => string[] | undefined;
  }) => {
    sort: for (const sort of sorts) {
      const form: Forms.GetComments = {
        postApId,
        parentId: queryKeyParentId,
        sort,
      };

      let comments = queryClient.getQueryData<
        InfiniteData<
          {
            comments: string[];
            nextPage: number | null;
          },
          unknown
        >
      >(getCommentsKey(form));

      if (!comments) {
        // TODO: I think we have to trigger an API fetch here
        continue;
      }

      comments = _.cloneDeep(comments);

      // Technically we can skip this if we are removing
      // the comment from the cache
      for (const p of comments.pages) {
        const output = patchFn(p.comments);
        if (output) {
          p.comments = output;
          queryClient.setQueryData(getCommentsKey(form), comments);
          continue sort;
        }
      }

      // If we're here then we didn't find the optimistic comment
      const firstPage = comments.pages[0];
      if (!firstPage) {
        // TODO: I think we have to trigger an API fetch here
        continue;
      }
      const newComment = patchFn();
      if (firstPage && newComment) {
        firstPage.comments.unshift(...newComment);
      }
      queryClient.setQueryData(getCommentsKey(form), comments);
    }
  };

  return useMutation({
    mutationFn: async ({
      parentPath: _1,
      queryKeyParentId: _2,
      ...form
    }: CreateComment) => {
      confetti(form.body);
      const newComment = await (await api).createComment(form);
      return {
        newComment,
        sorts: (await api).getCommentSorts(),
      };
    },
    onMutate: ({ postApId, parentPath, body, queryKeyParentId }) => {
      confetti(body);
      const date = new Date();
      const isoDate = date.toISOString();
      const commentId = _.random(1, 1000000) * -1;
      if (!myProfile) {
        return undefined;
      }

      const newComment: Schemas.Comment = {
        locked: false,
        apId: "",
        id: commentId,
        createdAt: isoDate,
        path: `${parentPath ?? 0}.${commentId}`,
        upvotes: 1,
        downvotes: 0,
        deleted: false,
        removed: false,
        body,
        creatorId: myProfile?.id,
        creatorApId: myProfile.apId,
        creatorHandle: myProfile.handle,
        isBannedFromCommunity: false,
        postId: -1,
        postApId,
        communityHandle: null,
        communityApId: null,
        postTitle: "",
        myVote: 1,
        childCount: 0,
        saved: false,
        answer: false,
        emojiReactions: [],
      };
      cacheComments(getCachePrefixer(), [newComment]);

      const newReactQueryItem = {
        path: newComment.path,
        creatorId: newComment.creatorId,
        postId: newComment.postId,
        createdAt: newComment.createdAt,
      };

      patchReactQuery({
        postApId,
        queryKeyParentId,
        sorts: [commentSort],
        patchFn: (comments) => {
          if (comments) {
            return [newReactQueryItem.path, ...comments];
          } else {
            return [newReactQueryItem.path];
          }
        },
      });

      return newComment;
    },
    onSuccess: (
      { newComment, sorts },
      { postApId, queryKeyParentId },
      ctx: Schemas.Comment | undefined,
    ) => {
      const settledComment = {
        path: newComment.path,
        creatorId: newComment.creatorId,
        postId: newComment.postId,
        createdAt: newComment.createdAt,
      };

      if (ctx) {
        markCommentForRemoval(ctx.path, getCachePrefixer());
      }
      cacheComments(getCachePrefixer(), [newComment]);

      patchReactQuery({
        postApId,
        queryKeyParentId,
        sorts,
        patchFn: (comments) => {
          if (comments && ctx) {
            const index = comments.findIndex((p) => p === ctx.path);
            if (index >= 0) {
              const clone = [...comments];
              clone[index] = settledComment.path;
              return clone;
            }
          } else {
            return [settledComment.path];
          }
        },
      });
    },
    onError: (_1, { postApId, queryKeyParentId }, ctx) => {
      toast.error("Couldn't create comment");
      if (ctx) {
        patchReactQuery({
          postApId,
          queryKeyParentId,
          sorts: [commentSort],
          patchFn: (comments) => {
            if (comments) {
              const index = comments.findIndex((p) => p === ctx.path);
              if (index >= 0) {
                return comments.filter((p) => p !== ctx.path);
              }
            }
          },
        });
      }
    },
  });
}

export function useEditCommentMutation() {
  const { api } = useApiClients();
  const cacheComments = useCommentsStore((s) => s.cacheComments);
  const patchComment = useCommentsStore((s) => s.patchComment);
  const getCachePrefixer = useAuth((s) => s.getCachePrefixer);

  return useMutation({
    mutationFn: async (form: { id: number; body: string; path: string }) =>
      await (await api).editComment(_.omit(form, "path")),
    onMutate: ({ path, body }) => {
      patchComment(path, getCachePrefixer(), (prev) => ({
        ...prev,
        body,
      }));
    },
    onSuccess: (commentView) => {
      cacheComments(getCachePrefixer(), [commentView]);
    },
    onError: () => toast.error("Couldn't update comment"),
  });
}

export function useDeleteCommentMutation() {
  const { api } = useApiClients();
  const patchComment = useCommentsStore((s) => s.patchComment);
  const cacheComments = useCommentsStore((s) => s.cacheComments);
  const getCachePrefixer = useAuth((s) => s.getCachePrefixer);

  return useMutation({
    mutationFn: async (form: { id: number; path: string; deleted: boolean }) =>
      await (await api).deleteComment(_.omit(form, "path")),
    onMutate: ({ path, deleted }) => {
      patchComment(path, getCachePrefixer(), (prev) => ({
        ...prev,
        comment: {
          ...prev,
          deleted,
        },
      }));
    },
    onSuccess: (commentView) => {
      cacheComments(getCachePrefixer(), [commentView]);
    },
    onError: (_err, { deleted }) =>
      toast.error(`Failed to ${deleted ? "delete" : "undelete"} comment`),
  });
}

function getPrivateMessagesKey(queryKeyPrefix: unknown[]) {
  return [...queryKeyPrefix, "getPrivateMessages"];
}

function usePrivateMessagesKey() {
  const { queryKeyPrefix } = useApiClients();
  return getPrivateMessagesKey(queryKeyPrefix);
}

export function usePrivateMessagesQuery(form: Forms.GetPrivateMessages) {
  const isLoggedIn = useAuth((s) => s.isLoggedIn());
  const { api } = useApiClients();
  const queryKey = usePrivateMessagesKey();
  const getCachePrefixer = useAuth((s) => s.getCachePrefixer);
  const cacheProfiles = useProfilesStore((s) => s.cacheProfiles);
  return useThrottledInfiniteQuery({
    queryKey,
    queryFn: async ({ pageParam, signal }) => {
      const { privateMessages, profiles, nextCursor } = await (
        await api
      ).getPrivateMessages(
        {
          ...form,
          pageCursor: pageParam,
        },
        {
          signal,
        },
      );
      cacheProfiles(getCachePrefixer(), profiles);
      return {
        privateMessages,
        nextCursor,
      };
    },
    initialPageParam: INIT_PAGE_TOKEN,
    getNextPageParam: (prev) => prev.nextCursor,
    enabled: isLoggedIn,
    refetchOnWindowFocus: "always",
    refetchIntervalInBackground: true,
    refetchInterval: 1000 * 60,
    refetchOnMount: "always",
  });
}

export function useCreatePrivateMessageMutation(
  recipient: Pick<Schemas.Person, "apId" | "id" | "handle">,
) {
  const account = useAuth((s) => s.getSelectedAccount());
  const { person: me } = parseAccountInfo(account);
  const { api } = useApiClients();
  const privateMessagesKey = usePrivateMessagesKey();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (form: Forms.CreatePrivateMessage) =>
      await (await api).createPrivateMessage(form),
    onMutate: (ctx) => {
      if (me && recipient.id === ctx.recipientId) {
        const pm: Schemas.PrivateMessage = {
          creatorId: me.id,
          creatorHandle: me.handle,
          creatorApId: me.apId,
          recipientHandle: recipient.handle,
          recipientApId: recipient.apId,
          recipientId: recipient.id,
          id: -1 * _.random(),
          read: false,
          createdAt: lemmyTimestamp(),
          body: ctx.body,
        };
        queryClient.setQueryData<
          InfiniteData<
            { privateMessages: Schemas.PrivateMessage[]; nextCursor: string },
            number
          >
        >(privateMessagesKey, (data) => {
          if (isInfiniteQueryData(data)) {
            const pages = [...data.pages];
            if (_.isArray(pages[0]?.privateMessages)) {
              pages[0] = _.cloneDeep(pages[0]);
              pages[0].privateMessages.unshift(pm);
            }
            return {
              ...data,
              pages,
            };
          }
          return data;
        });
      }
    },
  });
}

function usePrivateMessageCountQueryKey() {
  const { apis } = useApiClients();
  const queryKey = [
    "privateMessageCount",
    ...apis.map((api) => api.queryKeyPrefix.join("_")),
  ];
  return queryKey;
}

export function usePrivateMessagesCountQuery() {
  const { apis } = useApiClients();
  const isLoggedIn = useAuth((a) => a.isLoggedIn());
  const selectedAccountUuid = useAuth((a) => a.getSelectedAccount().uuid);

  const queryKey = usePrivateMessageCountQueryKey();
  const queryClient = useQueryClient();

  const { data } = useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      const counts = await Promise.allSettled(
        apis.map(async ({ api, isLoggedIn, queryKeyPrefix, account }) => {
          if (!isLoggedIn) {
            return [account.uuid, 0] as const;
          }

          const { privateMessages } = await (
            await api
          ).getPrivateMessages(
            {
              unreadOnly: true,
            },
            { signal },
          );

          if (
            account.uuid === selectedAccountUuid &&
            privateMessages.length > 0
          ) {
            queryClient.invalidateQueries({
              queryKey: getPrivateMessagesKey(queryKeyPrefix),
            });
          }

          return [account.uuid, privateMessages.length] as const;
        }),
      );

      const pairs = counts
        .filter((count) => count.status === "fulfilled")
        .map((count) => [...count.value]);

      return _.fromPairs(pairs);
    },
    enabled: isLoggedIn,
    refetchInterval: 1000 * 60,
    staleTime: 1000 * 60,
    refetchIntervalInBackground: true,
    refetchOnWindowFocus: "always",
  });

  return data ?? {};
}

export function useMarkPrivateMessageReadMutation() {
  const { api } = useApiClients();
  const queryClient = useQueryClient();
  const selectedAccountUuid = useAuth((s) => s.getSelectedAccount().uuid);

  const privateMessagesKey = usePrivateMessagesKey();
  const privateMessageCountQueryKey = usePrivateMessageCountQueryKey();

  return useMutation({
    mutationFn: async (form: Forms.MarkPrivateMessageRead) =>
      await (await api).markPrivateMessageRead(form),
    onMutate: (form) => {
      queryClient.setQueryData<Record<string, number>>(
        privateMessageCountQueryKey,
        (data) => {
          if (_.isNumber(data?.[selectedAccountUuid])) {
            const clone = { ...data };
            const prev = clone[selectedAccountUuid];
            if (_.isNumber(prev)) {
              clone[selectedAccountUuid] = Math.max(
                prev + (form.read ? -1 : 1),
                0,
              );
            }
            return clone;
          }
          return data;
        },
      );
      queryClient.setQueryData<
        InfiniteData<
          { privateMessages: Schemas.PrivateMessage[]; nextCursor: string },
          number
        >
      >(privateMessagesKey, (data) => {
        if (isInfiniteQueryData(data)) {
          return produce(data, (draftState) => {
            for (const page of draftState.pages) {
              const messageIndex = page.privateMessages.findIndex(
                (pm) => pm.id === form.id,
              );
              if (messageIndex >= 0 && page.privateMessages[messageIndex]) {
                page.privateMessages[messageIndex].read = form.read;
              }
            }
          });
        }
        return data;
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: privateMessageCountQueryKey,
      });
      queryClient.invalidateQueries({
        queryKey: privateMessagesKey,
      });
    },
    onError: (err, { read }) => {
      if (isErrorLike(err)) {
        toast.error(extractErrorContent(err));
      } else {
        toast.error(`Couldn't mark message ${read ? "read" : "unread"}`);
      }
    },
  });
}

function useRepliesQueryKey(form?: Forms.GetReplies) {
  const { queryKeyPrefix } = useApiClients();
  return _.compact([...queryKeyPrefix, "getReplies", form]);
}

export function useRepliesQuery(form: Forms.GetReplies) {
  const isLoggedIn = useAuth((s) => s.isLoggedIn());
  const { api } = useApiClients();
  const queryKey = useRepliesQueryKey(form);
  const getCachePrefixer = useAuth((s) => s.getCachePrefixer);
  const cacheProfiles = useProfilesStore((s) => s.cacheProfiles);
  const cacheComments = useCommentsStore((s) => s.cacheComments);
  return useThrottledInfiniteQuery({
    queryKey,
    queryFn: async ({ pageParam, signal }) => {
      const { replies, comments, profiles, nextCursor } = await (
        await api
      ).getReplies(
        {
          ...form,
          pageCursor: pageParam,
        },
        {
          signal,
        },
      );
      cacheComments(getCachePrefixer(), comments);
      cacheProfiles(getCachePrefixer(), profiles);
      return {
        replies,
        nextCursor,
      };
    },
    initialPageParam: INIT_PAGE_TOKEN,
    getNextPageParam: (prev) => prev.nextCursor,
    enabled: isLoggedIn,
    refetchOnWindowFocus: "always",
  });
}

function usePersonMentionsKey(form: Forms.GetMentions) {
  const { queryKeyPrefix } = useApiClients();
  return [...queryKeyPrefix, "getPersonMentions", form];
}

export function usePersonMentionsQuery(form: Forms.GetMentions) {
  const isLoggedIn = useAuth((s) => s.isLoggedIn());
  const { api } = useApiClients();
  const queryKey = usePersonMentionsKey(form);
  const getCachePrefixer = useAuth((s) => s.getCachePrefixer);
  const cacheProfiles = useProfilesStore((s) => s.cacheProfiles);
  const cacheComments = useCommentsStore((s) => s.cacheComments);
  return useThrottledInfiniteQuery({
    queryKey,
    queryFn: async ({ pageParam, signal }) => {
      const { mentions, comments, profiles, nextCursor } = await (
        await api
      ).getMentions(
        {
          ...form,
          pageCursor: pageParam,
        },
        {
          signal,
        },
      );
      cacheProfiles(getCachePrefixer(), profiles);
      cacheComments(getCachePrefixer(), comments);
      return {
        mentions,
        nextCursor,
      };
    },
    initialPageParam: INIT_PAGE_TOKEN,
    getNextPageParam: (prev) => prev.nextCursor,
    enabled: isLoggedIn,
    refetchOnWindowFocus: "always",
  });
}

function usePostReportsKey() {
  const { queryKeyPrefix } = useApiClients();
  return [...queryKeyPrefix, "getPostReports"];
}

export function usePostReportsQuery() {
  const isLoggedIn = useAuth((s) => s.isLoggedIn());
  const canModerate = useCanModerate();
  const { api } = useApiClients();
  const getCachePrefixer = useAuth((s) => s.getCachePrefixer);
  const cacheProfiles = useProfilesStore((s) => s.cacheProfiles);
  const cacheCommunities = useCommunitiesStore((s) => s.cacheCommunities);
  const cachePosts = usePostsStore((s) => s.cachePosts);
  const queryKey = usePostReportsKey();
  return useThrottledInfiniteQuery({
    queryKey,
    queryFn: async ({ pageParam, signal }) => {
      const { posts, users, communities, postReports, nextCursor } = await (
        await api
      ).getPostReports(
        {
          pageCursor: pageParam,
        },
        {
          signal,
        },
      );
      cacheProfiles(getCachePrefixer(), users);
      cacheCommunities(
        getCachePrefixer(),
        communities.map((communityView) => ({ communityView })),
      );
      cachePosts(getCachePrefixer(), posts);
      return {
        postReports,
        nextCursor,
      };
    },
    initialPageParam: INIT_PAGE_TOKEN,
    getNextPageParam: (prev) => prev.nextCursor,
    enabled: isLoggedIn && canModerate,
    refetchOnWindowFocus: "always",
  });
}

export function useResolvePostReportMutation() {
  const { api } = useApiClients();
  const queryClient = useQueryClient();
  const postReportsQueryKey = usePostReportsKey();
  const notificationCountQueryKey = useNotificationCountQueryKey();
  const me = useAuth((s) => getAccountSite(s.getSelectedAccount())?.me);

  return useMutation({
    mutationFn: async (form: Forms.ResolvePostReport) =>
      (await api).resolvePostReport(form),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: notificationCountQueryKey,
      });
      queryClient.invalidateQueries({
        queryKey: postReportsQueryKey,
      });
    },
    onMutate: (form) => {
      const reports =
        queryClient.getQueryData<
          InfiniteData<{ postReports: Schemas.PostReport[] }, unknown>
        >(postReportsQueryKey);
      if (reports) {
        const patched = produce(reports, (prev) => {
          for (const page of prev.pages) {
            for (const postReport of page.postReports) {
              if (postReport.id === form.reportId) {
                postReport.resolved = form.resolved;
                if (me) {
                  postReport.resolverId = me.id;
                  postReport.resolverApId = me.apId;
                  postReport.resolverHandle = me.handle;
                }
                break;
              }
            }
          }
        });
        queryClient.setQueryData(postReportsQueryKey, patched);
      }
    },
    onError: (err, { resolved }) => {
      if (isErrorLike(err)) {
        toast.error(extractErrorContent(err));
      } else {
        toast.error(
          `Failed to mark post report ${resolved ? "resolved" : "unresolved"}`,
        );
      }
      console.error(err);
    },
  });
}

export function useResolveCommentReportMutation() {
  const { api } = useApiClients();
  const queryClient = useQueryClient();
  const commentReportsQueryKey = useCommentReportsKey();
  const notificationCountQueryKey = useNotificationCountQueryKey();
  const me = useAuth((s) => getAccountSite(s.getSelectedAccount())?.me);

  return useMutation({
    mutationFn: async (form: Forms.ResolvePostReport) =>
      (await api).resolveCommentReport(form),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: notificationCountQueryKey,
      });
      queryClient.invalidateQueries({
        queryKey: commentReportsQueryKey,
      });
    },
    onMutate: (form) => {
      const reports = queryClient.getQueryData<
        InfiniteData<{ commentReports: Schemas.CommentReport[] }, unknown>
      >(commentReportsQueryKey);
      if (reports) {
        const patched = produce(reports, (prev) => {
          for (const page of prev.pages) {
            for (const commentReport of page.commentReports) {
              if (commentReport.id === form.reportId) {
                commentReport.resolved = form.resolved;
                if (me) {
                  commentReport.resolverId = me.id;
                  commentReport.resolverApId = me.apId;
                  commentReport.resolverHandle = me.handle;
                }
                break;
              }
            }
          }
        });
        queryClient.setQueryData(commentReportsQueryKey, patched);
      }
    },
    onError: (err, { resolved }) => {
      if (isErrorLike(err)) {
        toast.error(extractErrorContent(err));
      } else {
        toast.error(
          `Failed to mark comment report ${resolved ? "resolved" : "unresolved"}`,
        );
      }
      console.error(err);
    },
  });
}

function useCommentReportsKey() {
  const { queryKeyPrefix } = useApiClients();
  return [...queryKeyPrefix, "getCommentReports"];
}

function useCommunityFollowRequestsKey() {
  const { queryKeyPrefix } = useApiClients();
  return [...queryKeyPrefix, "getCommunityFollowRequests"];
}

export function useCommunityFollowRequestsQuery() {
  const isLoggedIn = useAuth((s) => s.isLoggedIn());
  const canModerate = useCanModerate();
  const { api } = useApiClients();
  const getCachePrefixer = useAuth((s) => s.getCachePrefixer);
  const cacheProfiles = useProfilesStore((s) => s.cacheProfiles);
  const cacheCommunities = useCommunitiesStore((s) => s.cacheCommunities);
  const queryKey = useCommunityFollowRequestsKey();
  return useThrottledInfiniteQuery({
    queryKey,
    queryFn: async ({ pageParam, signal }) => {
      const { followRequests, users, communities, nextCursor } = await (
        await api
      ).getCommunityFollowRequests(
        {
          pageCursor: pageParam,
        },
        {
          signal,
        },
      );
      cacheProfiles(getCachePrefixer(), users);
      cacheCommunities(
        getCachePrefixer(),
        communities.map((communityView) => ({ communityView })),
      );
      return {
        followRequests,
        nextCursor,
      };
    },
    initialPageParam: INIT_PAGE_TOKEN,
    getNextPageParam: (prev) => prev.nextCursor,
    enabled: isLoggedIn && canModerate,
    refetchOnWindowFocus: "always",
  });
}

export function useResolveCommunityFollowRequestMutation() {
  const { api } = useApiClients();
  const queryClient = useQueryClient();
  const followRequestsQueryKey = useCommunityFollowRequestsKey();
  const notificationCountQueryKey = useNotificationCountQueryKey();

  return useMutation({
    mutationFn: async (form: Forms.ResolveCommunityFollowRequest) =>
      (await api).resolveCommunityFollowRequest(form),
    onMutate: (form) => {
      // Only pending requests are listed, so a resolved
      // request is removed from the list right away.
      const requests = queryClient.getQueryData<
        InfiniteData<
          { followRequests: Schemas.CommunityFollowRequest[] },
          unknown
        >
      >(followRequestsQueryKey);
      if (requests) {
        const patched = produce(requests, (prev) => {
          for (const page of prev.pages) {
            page.followRequests = page.followRequests.filter(
              (r) =>
                r.communityId !== form.communityId ||
                r.personId !== form.personId,
            );
          }
        });
        queryClient.setQueryData(followRequestsQueryKey, patched);
      }
    },
    onSettled: () => {
      queryClient.invalidateQueries({
        queryKey: notificationCountQueryKey,
      });
      queryClient.invalidateQueries({
        queryKey: followRequestsQueryKey,
      });
    },
    onError: (err, { approve }) => {
      if (isErrorLike(err)) {
        toast.error(extractErrorContent(err));
      } else {
        toast.error(`Failed to ${approve ? "approve" : "deny"} request`);
      }
      console.error(err);
    },
  });
}

function useRegistrationApplicationsKey() {
  const { queryKeyPrefix } = useApiClients();
  return [...queryKeyPrefix, "getRegistrationApplications"];
}

/** Admin only: sign-ups waiting for approval */
export function useRegistrationApplicationsQuery() {
  const isAdmin = useAuth((s) => accountIsAdmin(s.getSelectedAccount()));
  const software = useSoftware();
  const { api } = useApiClients();
  const getCachePrefixer = useAuth((s) => s.getCachePrefixer);
  const cacheProfiles = useProfilesStore((s) => s.cacheProfiles);
  const queryKey = useRegistrationApplicationsKey();
  return useThrottledInfiniteQuery({
    queryKey,
    queryFn: async ({ pageParam, signal }) => {
      const { applications, users, nextCursor } = await (
        await api
      ).getRegistrationApplications(
        { unreadOnly: true, pageCursor: pageParam },
        { signal },
      );
      cacheProfiles(getCachePrefixer(), users);
      return { applications, nextCursor };
    },
    initialPageParam: INIT_PAGE_TOKEN,
    getNextPageParam: (prev) => prev.nextCursor,
    enabled: isAdmin && supportsRegistrationApplications(software),
    refetchOnWindowFocus: "always",
  });
}

export function useApproveRegistrationApplicationMutation() {
  const { api } = useApiClients();
  const queryClient = useQueryClient();
  const applicationsQueryKey = useRegistrationApplicationsKey();
  const notificationCountQueryKey = useNotificationCountQueryKey();

  return useMutation({
    mutationFn: async (form: Forms.ApproveRegistrationApplication) =>
      (await api).approveRegistrationApplication(form),
    onMutate: (form) => {
      // Only pending applications are listed, so a decided
      // one is removed from the list right away.
      const applications =
        queryClient.getQueryData<
          InfiniteData<
            { applications: Schemas.RegistrationApplication[] },
            unknown
          >
        >(applicationsQueryKey);
      if (applications) {
        const patched = produce(applications, (prev) => {
          for (const page of prev.pages) {
            page.applications = page.applications.filter(
              (a) => a.id !== form.id,
            );
          }
        });
        queryClient.setQueryData(applicationsQueryKey, patched);
      }
    },
    onSuccess: (_, { approve }) => {
      toast.success(approve ? "Approved" : "Denied");
    },
    onSettled: () => {
      queryClient.invalidateQueries({
        queryKey: notificationCountQueryKey,
      });
      queryClient.invalidateQueries({
        queryKey: applicationsQueryKey,
      });
    },
    onError: (err, { approve }) => {
      if (isErrorLike(err)) {
        toast.error(extractErrorContent(err));
      } else {
        toast.error(`Failed to ${approve ? "approve" : "deny"} application`);
      }
      console.error(err);
    },
  });
}

function useInvitationsKey(account?: Account) {
  const { queryKeyPrefix } = useApiClients(account);
  return [...queryKeyPrefix, "getInvitations", account?.uuid ?? null];
}

/** Admin only: invite codes this account created that are still unused */
export function useInvitationsQuery({ account }: { account?: Account }) {
  const { api } = useApiClients(account);
  const queryKey = useInvitationsKey(account);
  return useThrottledInfiniteQuery({
    queryKey,
    queryFn: async ({ pageParam, signal }) =>
      (await api).getInvitations({ pageCursor: pageParam }, { signal }),
    initialPageParam: INIT_PAGE_TOKEN,
    getNextPageParam: (prev) => prev.nextCursor,
    enabled: !!account && accountIsAdmin(account),
  });
}

export function useCreateInvitationMutation({
  account,
}: {
  account?: Account;
}) {
  const { api } = useApiClients(account);
  const queryClient = useQueryClient();
  const queryKey = useInvitationsKey(account);
  return useMutation({
    mutationFn: async () => (await api).createInvitation(),
    onSuccess: (invitation) => {
      // Show it right away; the list refetch is throttled
      const prev =
        queryClient.getQueryData<
          InfiniteData<{ invitations: Schemas.Invitation[] }, unknown>
        >(queryKey);
      if (prev?.pages[0]) {
        queryClient.setQueryData(
          queryKey,
          produce(prev, (draft) => {
            draft.pages[0]!.invitations.unshift(invitation);
          }),
        );
      }
      queryClient.invalidateQueries({ queryKey });
    },
    onError: toastMutationError("Couldn't create invite code"),
  });
}

export function useRevokeInvitationMutation({
  account,
}: {
  account?: Account;
}) {
  const { api } = useApiClients(account);
  const queryClient = useQueryClient();
  const queryKey = useInvitationsKey(account);
  return useMutation({
    mutationFn: async (form: Forms.RevokeInvitation) =>
      (await api).revokeInvitation(form),
    onMutate: ({ token }) => {
      const prev =
        queryClient.getQueryData<
          InfiniteData<{ invitations: Schemas.Invitation[] }, unknown>
        >(queryKey);
      if (prev) {
        queryClient.setQueryData(
          queryKey,
          produce(prev, (draft) => {
            for (const page of draft.pages) {
              page.invitations = page.invitations.filter(
                (i) => i.token !== token,
              );
            }
          }),
        );
      }
    },
    onSuccess: () => {
      toast.success("Invite code revoked");
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey });
    },
    onError: toastMutationError("Couldn't revoke invite code"),
  });
}

export function useSetRegistrationModeMutation({
  account,
}: {
  account?: Account;
}) {
  const { api } = useApiClients(account);
  const queryClient = useQueryClient();
  const refreshAuthKey = useRefreshAuthKey();
  return useMutation({
    mutationFn: async (form: Forms.SetRegistrationMode) =>
      (await api).setRegistrationMode(form),
    onSuccess: () => {
      toast.success("Registration setting saved");
      // The account's site and the signup form's site both show the mode
      queryClient.invalidateQueries({ queryKey: refreshAuthKey });
      if (account) {
        queryClient.invalidateQueries({
          queryKey: ["getSite", account.instance],
        });
      }
    },
    onError: toastMutationError("Couldn't save registration setting"),
  });
}

export function useCommentReportsQuery() {
  const isLoggedIn = useAuth((s) => s.isLoggedIn());
  const canModerate = useCanModerate();
  const { api } = useApiClients();
  const getCachePrefixer = useAuth((s) => s.getCachePrefixer);
  const cacheProfiles = useProfilesStore((s) => s.cacheProfiles);
  const cacheCommunities = useCommunitiesStore((s) => s.cacheCommunities);
  const cacheComments = useCommentsStore((s) => s.cacheComments);
  const queryKey = useCommentReportsKey();
  return useThrottledInfiniteQuery({
    queryKey,
    queryFn: async ({ pageParam, signal }) => {
      const { comments, users, communities, commentReports, nextCursor } =
        await (
          await api
        ).getCommentReports(
          {
            pageCursor: pageParam,
          },
          {
            signal,
          },
        );
      cacheProfiles(getCachePrefixer(), users);
      cacheCommunities(
        getCachePrefixer(),
        communities.map((communityView) => ({ communityView })),
      );
      cacheComments(getCachePrefixer(), comments);
      return {
        commentReports,
        nextCursor,
      };
    },
    initialPageParam: INIT_PAGE_TOKEN,
    getNextPageParam: (prev) => prev.nextCursor,
    enabled: isLoggedIn && canModerate,
    refetchOnWindowFocus: "always",
  });
}

export function useModlogQuery(form: Forms.GetModlog) {
  const { api } = useApiClients();
  const queryKey = ["modlog", form.communityHandle ?? "site"];

  return useThrottledInfiniteQuery({
    queryKey,
    queryFn: async ({ pageParam, signal }) => {
      const { items, nextCursor } = await (
        await api
      ).getModlog({ ...form, pageCursor: pageParam }, { signal });
      return { items, nextCursor };
    },
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    initialPageParam: INIT_PAGE_TOKEN,
    gcTime: 30_000,
    staleTime: 30_000,
  });
}

function useNotificationCountQueryKey() {
  const { apis } = useApiClients();
  const queryKey = [
    "notificationCount",
    ...apis.map((api) => api.queryKeyPrefix.join("_")),
  ];
  return queryKey;
}

export function useNotificationCountQuery() {
  const { apis } = useApiClients();
  const isLoggedIn = useAuth((a) => a.isLoggedIn());

  const queryKey = useNotificationCountQueryKey();

  const { data } = useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      const counts = await Promise.allSettled(
        apis.map(async ({ api, isLoggedIn, account }) => {
          if (!isLoggedIn) {
            return [account.uuid, 0] as const;
          }

          const a = await api;
          // Reports and follow requests error for non-mods
          const canModerate = accountCanModerate(account);
          const isAdmin = accountIsAdmin(account);

          const [
            mentions,
            replies,
            postReports,
            commentReports,
            followRequests,
            applications,
          ] = await Promise.allSettled([
            a.getMentions(
              {
                unreadOnly: true,
              },
              { signal },
            ),
            a.getReplies(
              {
                unreadOnly: true,
              },
              { signal },
            ),
            canModerate
              ? a.getPostReports(
                  {
                    unresolvedOnly: true,
                  },
                  { signal },
                )
              : null,
            canModerate
              ? a.getCommentReports(
                  {
                    unresolvedOnly: true,
                  },
                  { signal },
                )
              : null,
            canModerate ? a.getCommunityFollowRequests({}, { signal }) : null,
            // Backends without registration applications reject this,
            // which counts as none
            isAdmin
              ? a.getRegistrationApplications({ unreadOnly: true }, { signal })
              : null,
          ]);
          const mentionCount =
            mentions.status === "fulfilled"
              ? mentions.value.mentions.length
              : 0;
          const repliesCount =
            replies.status === "fulfilled" ? replies.value.replies.length : 0;
          const postReportsCount =
            postReports.status === "fulfilled"
              ? (postReports.value?.postReports.length ?? 0)
              : 0;
          const commentReportsCount =
            commentReports.status === "fulfilled"
              ? (commentReports.value?.commentReports.length ?? 0)
              : 0;
          const followRequestsCount =
            followRequests.status === "fulfilled"
              ? (followRequests.value?.followRequests.length ?? 0)
              : 0;
          const applicationsCount =
            applications.status === "fulfilled"
              ? (applications.value?.applications.length ?? 0)
              : 0;

          return [
            account.uuid,
            mentionCount +
              repliesCount +
              postReportsCount +
              commentReportsCount +
              followRequestsCount +
              applicationsCount,
          ] as const;
        }),
      );

      const pairs = counts
        .filter((count) => count.status === "fulfilled")
        .map((count) => [...count.value]);

      return _.fromPairs(pairs);
    },
    enabled: isLoggedIn,
    refetchInterval: 1000 * 60,
    staleTime: 1000 * 60,
    refetchIntervalInBackground: true,
    refetchOnWindowFocus: "always",
  });

  return data ?? {};
}

export function useSearchQuery(form: Forms.Search) {
  const { api, queryKeyPrefix } = useApiClients();

  const { postSort } = useAvailableSortsQuery();
  form = {
    sort: postSort,
    ...form,
    q: form.q.trim(),
  };

  const queryKey = [...queryKeyPrefix, "search", form];

  const cacheProfiles = useProfilesStore((s) => s.cacheProfiles);
  const cacheCommunities = useCommunitiesStore((s) => s.cacheCommunities);
  const cachePosts = usePostsStore((s) => s.cachePosts);
  const cacheComments = useCommentsStore((s) => s.cacheComments);
  const getCachePrefixer = useAuth((s) => s.getCachePrefixer);

  return useThrottledInfiniteQuery({
    queryKey,
    queryFn: async ({ pageParam, signal }) => {
      const { posts, communities, comments, users, nextCursor } = await (
        await api
      ).search(
        {
          ...form,
          pageCursor: pageParam,
        },
        { signal },
      );

      cacheCommunities(
        getCachePrefixer(),
        communities.map((communityView) => ({ communityView })),
      );
      cacheProfiles(getCachePrefixer(), users);
      cachePosts(getCachePrefixer(), posts);
      cacheComments(getCachePrefixer(), comments);

      return {
        communities: communities.map((c) => c.handle),
        posts: posts.map((p) => p.apId),
        comments: comments.map((c) => c.path),
        users: users.map((u) => u.apId),
        next_page: nextCursor,
      };
    },
    getNextPageParam: (lastPage) => lastPage.next_page,
    initialPageParam: INIT_PAGE_TOKEN,
    notifyOnChangeProps: "all",
    staleTime: 1000 * 60 * 5,
    enabled: !!form.q,
    // refetchOnWindowFocus: false,
    // refetchOnMount: true,
    // staleTime: Infinity,
  });
}

export function useInstancesQuery() {
  return useQuery({
    queryKey: ["getInstances"],
    queryFn: async ({ signal }) => {
      const res = await fetch(
        "https://crawler.blorpblorp.xyz/v1/instances.json",
        { signal },
      );
      const json = await res.json();

      try {
        const lemmy = z
          .array(
            z.object({
              url: z.string(),
              description: z.string().optional(),
              icon: z.string().optional(),
              software: z.enum(["lemmy", "piefed"]),
              registrationMode: z.string(),
            }),
          )
          .parse(json);

        return _.uniqBy(
          lemmy.map((item) => ({
            host: new URL(item.url).host.replace(/^www\./, ""),
            url: normalizeInstance(item.url),
            software: item.software as typeof item.software | undefined,
            description: item.description,
            icon: item.icon,
          })),
          ({ url }) => url,
        );
      } catch {
        return null;
      }
    },
  });
}

export function useFollowCommunityMutation() {
  const { api, queryKeyPrefix } = useApiClients();

  const getCachePrefixer = useAuth((s) => s.getCachePrefixer);
  const patchCommunity = useCommunitiesStore((s) => s.patchCommunity);
  const cacheCommunity = useCommunitiesStore((s) => s.cacheCommunity);

  const refreshAuthKey = useRefreshAuthKey();

  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (form: {
      community: Schemas.Community;
      follow: boolean;
    }) => {
      return (await api).followCommunity({
        communityId: form.community.id,
        follow: form.follow,
      });
    },
    onMutate: (form) => {
      const handle = form.community.handle;
      patchCommunity(handle, getCachePrefixer(), {
        communityView: {
          optimisticSubscribed: "Pending",
        },
      });
    },
    onSuccess: (data) => {
      cacheCommunity(getCachePrefixer(), {
        communityView: {
          ...data,
          optimisticSubscribed: undefined,
        },
      });
    },
    onError: (err, form) => {
      const handle = form.community.handle;
      patchCommunity(handle, getCachePrefixer(), {
        communityView: {
          optimisticSubscribed: undefined,
        },
      });
      if (isErrorLike(err)) {
        toast.error(extractErrorContent(err));
      } else {
        toast.error("Couldn't follow community");
      }
    },
    onSettled: () => {
      queryClient.invalidateQueries({
        queryKey: [...queryKeyPrefix, "listCommunities"],
      });
      queryClient.invalidateQueries({
        queryKey: refreshAuthKey,
      });
    },
  });
}

export function useFollowPersonMutation() {
  const { api, queryKeyPrefix } = useApiClients();

  const getCachePrefixer = useAuth((s) => s.getCachePrefixer);
  const patchProfile = useProfilesStore((s) => s.patchProfile);

  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (form: { person: Schemas.Person; follow: boolean }) => {
      return (await api).followPerson({
        personId: form.person.id,
        follow: form.follow,
      });
    },
    onMutate: ({ person, follow }) => {
      patchProfile(person.apId, getCachePrefixer(), {
        followed: follow,
        ...(_.isNumber(person.followerCount)
          ? {
              followerCount: Math.max(
                0,
                person.followerCount + (follow ? 1 : -1),
              ),
            }
          : null),
      });
    },
    onSuccess: (data) => {
      patchProfile(data.apId, getCachePrefixer(), data);
    },
    onError: (_err, { person, follow }) => {
      patchProfile(person.apId, getCachePrefixer(), {
        followed: person.followed,
        followerCount: person.followerCount,
      });
      toast.error(follow ? "Couldn't follow user" : "Couldn't unfollow user");
    },
    onSettled: (_data, _err, { person }) => {
      queryClient.invalidateQueries({
        queryKey: [...queryKeyPrefix, "getPersonDetails", person.apId],
      });
    },
  });
}

export function useFollowFeedMutation() {
  const { api, queryKeyPrefix } = useApiClients();

  const getCachePrefixer = useAuth((s) => s.getCachePrefixer);
  const patchFeed = useMultiCommunityFeedStore((s) => s.patchFeed);

  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (form: {
      feed: Schemas.MultiCommunityFeed;
      follow: boolean;
    }) => {
      return (await api).followFeed({
        feedId: form.feed.id,
        follow: form.follow,
      });
    },
    onMutate: (form) => {
      patchFeed(form.feed.apId, getCachePrefixer(), {
        optimisticSubscribed: form.follow ? "Pending" : "NotSubscribed",
      });
    },
    onSuccess: (data) => {
      patchFeed(data.apId, getCachePrefixer(), {
        ...data,
        optimisticSubscribed: undefined,
      });
    },
    onError: (_err, form) => {
      patchFeed(form.feed.apId, getCachePrefixer(), {
        optimisticSubscribed: undefined,
      });
      toast.error("Couldn't follow feed");
    },
    onSettled: () => {
      queryClient.invalidateQueries({
        queryKey: [...queryKeyPrefix, "getMultiCommunityFeeds"],
      });
      queryClient.invalidateQueries({
        queryKey: [...queryKeyPrefix, "getMultiCommunityFeed"],
      });
    },
  });
}

export function useMarkAllReadMutation() {
  const { api, queryKeyPrefix } = useApiClients();
  const queryClient = useQueryClient();

  const readMentionsKey = usePersonMentionsKey({ unreadOnly: false });
  const unreadMentionsKey = usePersonMentionsKey({ unreadOnly: true });
  const readRepliesKey = useRepliesQueryKey({ unreadOnly: false });
  const unreadRepliesKey = useRepliesQueryKey({ unreadOnly: true });
  const notificationCountQueryKey = useNotificationCountQueryKey();
  const repliesQueryKey = useRepliesQueryKey();

  return useMutation({
    mutationFn: async () => (await api).markAllRead(),
    onMutate: () => {
      for (const key of [readRepliesKey, unreadRepliesKey]) {
        const replies =
          queryClient.getQueryData<
            InfiniteData<{ replies: Schemas.Reply[] }, unknown>
          >(key);
        if (replies) {
          const update = produce(replies, (prev) => {
            for (const page of prev?.pages ?? []) {
              for (const reply of page.replies) {
                reply.read = true;
              }
            }
          });
          queryClient.setQueryData(key, update);
        }
      }
      for (const key of [readMentionsKey, unreadMentionsKey]) {
        const mentions =
          queryClient.getQueryData<
            InfiniteData<{ mentions: Schemas.Mention[] }, unknown>
          >(key);
        if (mentions) {
          const update = produce(mentions, (prev) => {
            for (const page of prev?.pages ?? []) {
              for (const mention of page.mentions) {
                mention.read = true;
              }
            }
          });
          queryClient.setQueryData(key, update);
        }
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: notificationCountQueryKey,
      });
      queryClient.invalidateQueries({
        queryKey: repliesQueryKey,
      });
    },
    onError: (err) => {
      if (isErrorLike(err)) {
        toast.error(extractErrorContent(err));
      } else {
        toast.error("Couldn't mark all read");
      }
    },
  });
}

export function useMarkReplyReadMutation() {
  const { api } = useApiClients();
  const queryClient = useQueryClient();

  const readRepliesKey = useRepliesQueryKey({ unreadOnly: false });
  const unreadRepliesKey = useRepliesQueryKey({ unreadOnly: true });
  const notificationCountQueryKey = useNotificationCountQueryKey();
  const repliesQueryKey = useRepliesQueryKey();

  return useMutation({
    mutationFn: async (form: Forms.MarkReplyRead) =>
      (await api).markReplyRead(form),
    onMutate: ({ id, read }) => {
      for (const key of [readRepliesKey, unreadRepliesKey]) {
        const replies =
          queryClient.getQueryData<
            InfiniteData<{ replies: Schemas.Reply[] }, unknown>
          >(key);
        if (replies) {
          const update = produce(replies, (prev) => {
            for (const page of prev?.pages ?? []) {
              const reply = page.replies.find((reply) => reply.id === id);
              if (reply) {
                reply.read = read;
              }
            }
          });
          queryClient.setQueryData(key, update);
        }
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: notificationCountQueryKey,
      });
      queryClient.invalidateQueries({
        queryKey: repliesQueryKey,
      });
    },
    onError: (err, { read }) => {
      if (isErrorLike(err)) {
        toast.error(extractErrorContent(err));
      } else {
        toast.error(`Couldn't mark post ${read ? "read" : "unread"}`);
      }
    },
  });
}

export function useMarkPersonMentionReadMutation() {
  const { api, queryKeyPrefix } = useApiClients();
  const queryClient = useQueryClient();

  const readMentionsKey = usePersonMentionsKey({ unreadOnly: false });
  const unreadMentionsKey = usePersonMentionsKey({ unreadOnly: true });
  const notificationCountQueryKey = useNotificationCountQueryKey();

  return useMutation({
    mutationFn: async (form: Forms.MarkMentionRead) =>
      await (await api).markMentionRead(form),
    onMutate: ({ read, id }) => {
      for (const key of [readMentionsKey, unreadMentionsKey]) {
        const mentions =
          queryClient.getQueryData<
            InfiniteData<{ mentions: Schemas.Mention[] }, unknown>
          >(key);
        if (mentions) {
          const update = produce(mentions, (prev) => {
            for (const page of prev?.pages ?? []) {
              const mention = page.mentions.find(
                (mention) => mention.id === id,
              );
              if (mention) {
                mention.read = read;
              }
            }
          });
          queryClient.setQueryData(key, update);
        }
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: notificationCountQueryKey,
      });
      queryClient.invalidateQueries({
        queryKey: [...queryKeyPrefix, "getPersonMentions"],
      });
    },
    onError: (err, { read }) => {
      if (isErrorLike(err)) {
        toast.error(extractErrorContent(err));
      } else {
        toast.error(`Couldn't mark mention ${read ? "read" : "unread"}`);
      }
    },
  });
}

export function useCreateCommunityMutation() {
  const history = useHistory();
  const { api } = useApiClients();
  const queryClient = useQueryClient();
  const refreshAuthKey = useRefreshAuthKey();
  const getCachePrefixer = useAuth((s) => s.getCachePrefixer);
  const cacheCommunities = useCommunitiesStore((s) => s.cacheCommunities);
  return useMutation({
    mutationFn: async ({
      images,
      ...form
    }: Forms.CreateCommunity & {
      images?: Partial<Record<Forms.CommunityImageKind, File>>;
    }) => {
      const client = await api;
      const community = await client.createCommunity(form);
      // The backend's create request has no icon/banner, so they're set on
      // the new community afterwards. The community exists by then, so a
      // failed upload only warns instead of failing the whole create.
      const failed: Forms.CommunityImageKind[] = [];
      for (const kind of ["icon", "banner"] as const) {
        const image = images?.[kind];
        if (!image) {
          continue;
        }
        try {
          const { url } = await client.uploadCommunityImage({
            communityId: community.id,
            kind,
            image,
          });
          // lemmy-js-client's upload ignores the HTTP status, so a failed
          // upload shows up as a response without a url
          if (!url) {
            throw new Error(`No url in the ${kind} upload response`);
          }
          community[kind] = url;
        } catch (err) {
          console.error(err);
          failed.push(kind);
        }
      }
      return { community, failed };
    },
    onMutate: () => toast.loading("Creating community"),
    onSuccess: ({ community, failed }, _, toastId) => {
      toast.dismiss(toastId);
      if (failed.length > 0) {
        toast.error(
          `Community created, but the ${failed.join(" and ")} couldn't be uploaded. You can set it in community settings.`,
        );
      }
      cacheCommunities(getCachePrefixer(), [{ communityView: community }]);
      // Refresh the site so the new community shows up under moderates
      queryClient.invalidateQueries({ queryKey: refreshAuthKey });
      history.replace(
        resolveRoute("/communities/c/:communityHandle", {
          communityHandle: community.handle,
        }),
      );
    },
    onError: (err, _, toastId) => {
      if (isErrorLike(err)) {
        toast.error(extractErrorContent(err), { id: toastId });
      } else {
        toast.error("Couldn't create community", { id: toastId });
      }
    },
  });
}

export function useCreateMultiCommunityFeedMutation() {
  const history = useHistory();
  const { api, queryKeyPrefix } = useApiClients();
  const queryClient = useQueryClient();
  const getCachePrefixer = useAuth((s) => s.getCachePrefixer);
  const cacheFeeds = useMultiCommunityFeedStore((s) => s.cacheFeeds);
  return useMutation({
    mutationFn: async (form: Forms.CreateMultiCommunityFeed) =>
      (await api).createMultiCommunityFeed(form),
    onMutate: () => toast.loading("Creating multi-community"),
    onSuccess: (feed, _, toastId) => {
      toast.dismiss(toastId);
      cacheFeeds(getCachePrefixer(), [{ feedView: feed }]);
      queryClient.invalidateQueries({
        queryKey: [...queryKeyPrefix, "getMultiCommunityFeeds"],
      });
      history.replace(
        resolveRoute("/communities/f/:apId", {
          apId: encodeApId(feed.apId),
        }),
      );
    },
    onError: (err, _, toastId) => {
      if (isErrorLike(err)) {
        toast.error(extractErrorContent(err), { id: toastId });
      } else {
        toast.error("Couldn't create multi-community", { id: toastId });
      }
    },
  });
}

function useInvalidateMultiCommunityFeed() {
  const { queryKeyPrefix } = useApiClients();
  const queryClient = useQueryClient();
  return (apId: string) => {
    queryClient.invalidateQueries({
      queryKey: [...queryKeyPrefix, "getMultiCommunityFeed", apId],
    });
    queryClient.invalidateQueries({
      queryKey: [...queryKeyPrefix, "getMultiCommunityFeeds"],
    });
    // The feed's posts change with its communities
    queryClient.invalidateQueries({
      predicate: ({ queryKey }) =>
        _.isEqual(queryKey.slice(0, queryKeyPrefix.length), queryKeyPrefix) &&
        queryKey.some(
          (part) =>
            _.isPlainObject(part) &&
            (part as { multiCommunityFeedApId?: unknown })
              .multiCommunityFeedApId === apId,
        ),
    });
  };
}

export function useEditMultiCommunityFeedMutation() {
  const { api } = useApiClients();
  const getCachePrefixer = useAuth((s) => s.getCachePrefixer);
  const patchFeed = useMultiCommunityFeedStore((s) => s.patchFeed);
  const invalidateFeed = useInvalidateMultiCommunityFeed();
  return useMutation({
    mutationFn: async (form: Forms.EditMultiCommunityFeed) =>
      (await api).editMultiCommunityFeed(form),
    onSuccess: (feed, form) => {
      patchFeed(feed.apId, getCachePrefixer(), feed);
      invalidateFeed(feed.apId);
      if (form.deleted !== undefined) {
        toast.success(
          form.deleted ? "Deleted multi-community" : "Restored multi-community",
        );
      } else {
        toast.success("Saved");
      }
    },
    onError: (err) => {
      if (isErrorLike(err)) {
        toast.error(extractErrorContent(err));
      } else {
        toast.error("Couldn't update multi-community");
      }
    },
  });
}

export function useAddMultiCommunityFeedEntryMutation() {
  const { api } = useApiClients();
  const getCachePrefixer = useAuth((s) => s.getCachePrefixer);
  const cacheCommunities = useCommunitiesStore((s) => s.cacheCommunities);
  const invalidateFeed = useInvalidateMultiCommunityFeed();
  return useMutation({
    mutationFn: async ({
      feed,
      communityId,
    }: {
      feed: Schemas.MultiCommunityFeed;
      communityId: number;
    }) =>
      (await api).addMultiCommunityFeedEntry({
        feedId: feed.id,
        communityId,
      }),
    onSuccess: (community, { feed }) => {
      cacheCommunities(getCachePrefixer(), [{ communityView: community }]);
      // Like lemmy-ui, re-fetch the feed to rebuild its community list
      invalidateFeed(feed.apId);
      toast.success("Community added");
    },
    onError: (err) => {
      if (isErrorLike(err)) {
        toast.error(extractErrorContent(err));
      } else {
        toast.error("Couldn't add community");
      }
    },
  });
}

export function useRemoveMultiCommunityFeedEntryMutation() {
  const { api } = useApiClients();
  const invalidateFeed = useInvalidateMultiCommunityFeed();
  return useMutation({
    mutationFn: async ({
      feed,
      communityId,
    }: {
      feed: Schemas.MultiCommunityFeed;
      communityId: number;
    }) =>
      (await api).removeMultiCommunityFeedEntry({
        feedId: feed.id,
        communityId,
      }),
    onSuccess: (_data, { feed }) => {
      invalidateFeed(feed.apId);
      toast.success("Community removed");
    },
    onError: (err) => {
      if (isErrorLike(err)) {
        toast.error(extractErrorContent(err));
      } else {
        toast.error("Couldn't remove community");
      }
    },
  });
}

// People in multi-community feeds are a zhifou.io Lemmy fork feature
export function useAddMultiCommunityFeedPersonEntryMutation() {
  const { api } = useApiClients();
  const getCachePrefixer = useAuth((s) => s.getCachePrefixer);
  const cacheProfiles = useProfilesStore((s) => s.cacheProfiles);
  const invalidateFeed = useInvalidateMultiCommunityFeed();
  return useMutation({
    mutationFn: async ({
      feed,
      personId,
    }: {
      feed: Schemas.MultiCommunityFeed;
      personId: number;
    }) =>
      (await api).addMultiCommunityFeedPersonEntry({
        feedId: feed.id,
        personId,
      }),
    onSuccess: (person, { feed }) => {
      cacheProfiles(getCachePrefixer(), [person]);
      invalidateFeed(feed.apId);
      toast.success("Person added");
    },
    onError: toastMutationError("Couldn't add person"),
  });
}

export function useRemoveMultiCommunityFeedPersonEntryMutation() {
  const { api } = useApiClients();
  const invalidateFeed = useInvalidateMultiCommunityFeed();
  return useMutation({
    mutationFn: async ({
      feed,
      personId,
    }: {
      feed: Schemas.MultiCommunityFeed;
      personId: number;
    }) =>
      (await api).removeMultiCommunityFeedPersonEntry({
        feedId: feed.id,
        personId,
      }),
    onSuccess: (_data, { feed }) => {
      invalidateFeed(feed.apId);
      toast.success("Person removed");
    },
    onError: toastMutationError("Couldn't remove person"),
  });
}

export function useSearchPersonsForFeedQuery(form: Forms.SearchPersonsForFeed) {
  const { api, queryKeyPrefix } = useApiClients();
  const getCachePrefixer = useAuth((s) => s.getCachePrefixer);
  const cacheProfiles = useProfilesStore((s) => s.cacheProfiles);
  return useQuery({
    queryKey: [...queryKeyPrefix, "searchPersonsForFeed", form.q],
    queryFn: async ({ signal }) => {
      const persons = await (await api).searchPersonsForFeed(form, { signal });
      cacheProfiles(getCachePrefixer(), persons);
      return persons.map((p) => p.apId);
    },
    enabled: form.q.length > 0,
  });
}

export function useSearchCommunitiesForFeedQuery(
  form: Forms.SearchCommunitiesForFeed,
) {
  const { api, queryKeyPrefix } = useApiClients();
  const getCachePrefixer = useAuth((s) => s.getCachePrefixer);
  const cacheCommunities = useCommunitiesStore((s) => s.cacheCommunities);
  return useQuery({
    queryKey: [...queryKeyPrefix, "searchCommunitiesForFeed", form.q],
    queryFn: async ({ signal }) => {
      const communities = await (
        await api
      ).searchCommunitiesForFeed(form, { signal });
      cacheCommunities(
        getCachePrefixer(),
        communities.map((communityView) => ({ communityView })),
      );
      return communities.map((c) => c.handle);
    },
    enabled: form.q.length > 0,
  });
}

function toastMutationError(fallback: string) {
  return (err: Error) => {
    if (isErrorLike(err)) {
      toast.error(extractErrorContent(err));
    } else {
      toast.error(fallback);
    }
  };
}

/**
 * Writes an updated community (and optionally its mods) to the store and
 * refetches it, like lemmy-ui does after changing community settings.
 */
function useUpdateCachedCommunity() {
  const { queryKeyPrefix } = useApiClients();
  const queryClient = useQueryClient();
  const getCachePrefixer = useAuth((s) => s.getCachePrefixer);
  const cacheCommunities = useCommunitiesStore((s) => s.cacheCommunities);
  const cacheProfiles = useProfilesStore((s) => s.cacheProfiles);
  return (
    handle: Handle,
    update?: { community?: Schemas.Community; mods?: Schemas.Person[] },
  ) => {
    if (update?.community) {
      cacheCommunities(getCachePrefixer(), [
        {
          communityView: update.community,
          ...(update.mods ? { mods: update.mods } : null),
        },
      ]);
    }
    if (update?.mods) {
      cacheProfiles(getCachePrefixer(), update.mods);
    }
    queryClient.invalidateQueries({
      queryKey: [...queryKeyPrefix, "getCommunity", `getCommunity-${handle}`],
    });
  };
}

export function useEditCommunityMutation(handle: Handle) {
  const { api } = useApiClients();
  const updateCachedCommunity = useUpdateCachedCommunity();
  return useMutation({
    mutationFn: async (form: Forms.EditCommunity) =>
      (await api).editCommunity(form),
    onSuccess: (community) => {
      updateCachedCommunity(handle, { community });
      toast.success("Saved");
    },
    onError: toastMutationError("Couldn't save community"),
  });
}

export function useDeleteCommunityMutation(handle: Handle) {
  const { api } = useApiClients();
  const updateCachedCommunity = useUpdateCachedCommunity();
  const removeRecent = useRecentCommunitiesStore((s) => s.remove);
  return useMutation({
    mutationFn: async (form: Forms.DeleteCommunity) =>
      (await api).deleteCommunity(form),
    onSuccess: (community, form) => {
      updateCachedCommunity(handle, { community });
      if (form.deleted) {
        removeRecent(handle);
      }
      toast.success(form.deleted ? "Deleted community" : "Restored community");
    },
    onError: toastMutationError("Couldn't update community"),
  });
}

export function usePurgeCommunityMutation(handle: Handle) {
  const { api, queryKeyPrefix } = useApiClients();
  const queryClient = useQueryClient();
  const refreshAuthKey = useRefreshAuthKey();
  const history = useHistory();
  const removeRecent = useRecentCommunitiesStore((s) => s.remove);
  return useMutation({
    mutationFn: async (form: Forms.PurgeCommunity) =>
      (await api).purgeCommunity(form),
    onSuccess: () => {
      toast.success("Purged community");
      removeRecent(handle);
      // Its posts and comments are gone too, so refetch every cached list,
      // and the site so it drops out of the moderates list
      queryClient.invalidateQueries({ queryKey: queryKeyPrefix });
      queryClient.invalidateQueries({ queryKey: refreshAuthKey });
      history.replace("/home");
    },
    onError: toastMutationError("Couldn't purge community"),
  });
}

export function useUploadCommunityImageMutation(handle: Handle) {
  const { api } = useApiClients();
  const updateCachedCommunity = useUpdateCachedCommunity();
  return useMutation({
    mutationFn: async (form: Forms.UploadCommunityImage) =>
      (await api).uploadCommunityImage(form),
    onSuccess: () => {
      updateCachedCommunity(handle);
      toast.success("Image uploaded");
    },
    onError: toastMutationError("Failed to upload image"),
  });
}

export function useDeleteCommunityImageMutation(handle: Handle) {
  const { api } = useApiClients();
  const updateCachedCommunity = useUpdateCachedCommunity();
  return useMutation({
    mutationFn: async (form: Forms.DeleteCommunityImage) =>
      (await api).deleteCommunityImage(form),
    onSuccess: () => {
      updateCachedCommunity(handle);
      toast.success("Image deleted");
    },
    onError: toastMutationError("Couldn't delete image"),
  });
}

export function useAddCommunityModMutation(handle: Handle) {
  const { api } = useApiClients();
  const history = useHistory();
  const queryClient = useQueryClient();
  const refreshAuthKey = useRefreshAuthKey();
  const getCachePrefixer = useAuth((s) => s.getCachePrefixer);
  const patchCommunity = useCommunitiesStore((s) => s.patchCommunity);
  const cacheProfiles = useProfilesStore((s) => s.cacheProfiles);
  const updateCachedCommunity = useUpdateCachedCommunity();
  return useMutation({
    mutationFn: async (
      form: Forms.AddCommunityMod & {
        /** Leaving the mod team yourself, which navigates home after */
        leaving?: boolean;
      },
    ) =>
      (await api).addCommunityMod(
        _.pick(form, ["communityId", "personId", "added"]),
      ),
    onSuccess: (mods, form) => {
      cacheProfiles(getCachePrefixer(), mods);
      patchCommunity(handle, getCachePrefixer(), { mods });
      updateCachedCommunity(handle);
      if (form.leaving) {
        // Refresh the site so the community drops out of moderates
        queryClient.invalidateQueries({ queryKey: refreshAuthKey });
        toast.success("You have left the mod team");
        history.replace("/home");
      } else {
        toast.success(form.added ? "Appointed moderator" : "Removed moderator");
      }
    },
    onError: toastMutationError("Couldn't update moderators"),
  });
}

export function useTransferCommunityMutation(handle: Handle) {
  const { api } = useApiClients();
  const updateCachedCommunity = useUpdateCachedCommunity();
  return useMutation({
    mutationFn: async (form: Forms.TransferCommunity) =>
      (await api).transferCommunity(form),
    onSuccess: ({ community, mods }) => {
      updateCachedCommunity(handle, { community, mods });
      toast.success("Transfer community");
    },
    onError: toastMutationError("Couldn't transfer community"),
  });
}

export function useSearchPersonsForModQuery(form: Forms.SearchPersonsForMod) {
  const { api, queryKeyPrefix } = useApiClients();
  const getCachePrefixer = useAuth((s) => s.getCachePrefixer);
  const cacheProfiles = useProfilesStore((s) => s.cacheProfiles);
  return useQuery({
    queryKey: [...queryKeyPrefix, "searchPersonsForMod", form.q],
    queryFn: async ({ signal }) => {
      const persons = await (await api).searchPersonsForMod(form, { signal });
      cacheProfiles(getCachePrefixer(), persons);
      return persons.map((p) => p.apId);
    },
    enabled: form.q.length > 0,
  });
}

export function useCommunityFollowersQuery({
  communityId,
}: {
  communityId?: number;
}) {
  const { api, queryKeyPrefix } = useApiClients();
  const getCachePrefixer = useAuth((s) => s.getCachePrefixer);
  const cacheProfiles = useProfilesStore((s) => s.cacheProfiles);
  return useThrottledInfiniteQuery({
    queryKey: [...queryKeyPrefix, "getCommunityFollowers", communityId],
    queryFn: async ({ pageParam, signal }) => {
      const { followers, persons, nextCursor } = await (
        await api
      ).getCommunityFollowers(
        { communityId: communityId!, pageCursor: pageParam },
        { signal },
      );
      cacheProfiles(getCachePrefixer(), persons);
      return { followers, nextCursor };
    },
    initialPageParam: INIT_PAGE_TOKEN,
    getNextPageParam: (prev) => prev.nextCursor,
    enabled: _.isNumber(communityId),
  });
}

// Only the zhifou.io Lemmy fork lists multi-community feed followers
export function useMultiCommunityFeedFollowersQuery({
  feedId,
}: {
  feedId?: number;
}) {
  const { api, queryKeyPrefix } = useApiClients();
  const getCachePrefixer = useAuth((s) => s.getCachePrefixer);
  const cacheProfiles = useProfilesStore((s) => s.cacheProfiles);
  return useThrottledInfiniteQuery({
    queryKey: [...queryKeyPrefix, "getMultiCommunityFeedFollowers", feedId],
    queryFn: async ({ pageParam, signal }) => {
      const { followers, persons, nextCursor } = await (
        await api
      ).getMultiCommunityFeedFollowers(
        { feedId: feedId!, pageCursor: pageParam },
        { signal },
      );
      cacheProfiles(getCachePrefixer(), persons);
      return { followers, nextCursor };
    },
    initialPageParam: INIT_PAGE_TOKEN,
    getNextPageParam: (prev) => prev.nextCursor,
    enabled: _.isNumber(feedId),
  });
}

function useCommunityTagMutation<F>(
  handle: Handle,
  fn: (api: ApiBlueprint<any>, form: F) => Promise<Schemas.CommunityTag>,
  successMessage: (form: F) => string,
) {
  const { api } = useApiClients();
  const updateCachedCommunity = useUpdateCachedCommunity();
  return useMutation({
    mutationFn: async (form: F) => fn(await api, form),
    onSuccess: (_tag, form) => {
      // lemmy-ui refetches the community to rebuild its tag list
      updateCachedCommunity(handle);
      toast.success(successMessage(form));
    },
    onError: toastMutationError("Couldn't update tag"),
  });
}

export function useCreateCommunityTagMutation(handle: Handle) {
  return useCommunityTagMutation<Forms.CreateCommunityTag>(
    handle,
    (api, form) => api.createCommunityTag(form),
    () => "Community tag created",
  );
}

export function useEditCommunityTagMutation(handle: Handle) {
  return useCommunityTagMutation<Forms.EditCommunityTag>(
    handle,
    (api, form) => api.editCommunityTag(form),
    () => "Community tag edited",
  );
}

export function useDeleteCommunityTagMutation(handle: Handle) {
  return useCommunityTagMutation<Forms.DeleteCommunityTag>(
    handle,
    (api, form) => api.deleteCommunityTag(form),
    () => "Community tag deleted",
  );
}

function useMediaUploadsKey(account?: Account) {
  const { queryKeyPrefix } = useApiClients(account);
  return [...queryKeyPrefix, "getMediaUploads", account?.uuid ?? null];
}

/** Images and videos this account uploaded */
export function useMediaUploadsQuery({ account }: { account?: Account }) {
  const { api } = useApiClients(account);
  const queryKey = useMediaUploadsKey(account);
  return useThrottledInfiniteQuery({
    queryKey,
    queryFn: async ({ pageParam, signal }) =>
      (await api).getMediaUploads({ pageCursor: pageParam }, { signal }),
    initialPageParam: INIT_PAGE_TOKEN,
    getNextPageParam: (prev) => prev.nextCursor,
    enabled: !!account?.jwt,
  });
}

export function useDeleteImageMutation({ account }: { account?: Account }) {
  const { api } = useApiClients(account);
  const queryClient = useQueryClient();
  const queryKey = useMediaUploadsKey(account);
  return useMutation({
    mutationFn: async (form: Forms.DeleteImage) =>
      (await api).deleteImage(form),
    onMutate: ({ url }) => {
      const prev =
        queryClient.getQueryData<
          InfiniteData<{ uploads: Schemas.MediaUpload[] }, unknown>
        >(queryKey);
      if (prev) {
        queryClient.setQueryData(
          queryKey,
          produce(prev, (draft) => {
            for (const page of draft.pages) {
              page.uploads = page.uploads.filter((u) => u.url !== url);
            }
          }),
        );
      }
    },
    onSuccess: () => {
      toast.success("Deleted");
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey });
    },
    onError: (err) => {
      // Only the zhifou.io Lemmy fork sends image_in_use
      if (err.name === "image_in_use" || err.message === "image_in_use") {
        toast.error("This file is still in use, so it can't be deleted");
      } else {
        toastMutationError("Couldn't delete the file")(err);
      }
    },
  });
}

export function useCreatePostMutation() {
  const history = useHistory();
  const { api } = useApiClients();
  const queryClient = useQueryClient();
  const getPostsQueryKey = usePostsKey();
  return useMutation({
    mutationFn: async (draft: Draft) => {
      if (!draft.communityHandle) {
        throw new Error("could not find community to create post under");
      }

      const { community } = await (
        await api
      ).getCommunity(
        {
          handle: draft.communityHandle,
        },
        {},
      );

      if (!community) {
        throw new Error("could not find community to create post under");
      }

      return await (await api).createPost(draftToCreatePostData(draft));
    },
    onMutate: () => {
      return toast.loading("Creating post");
    },
    onSuccess: ({ apId, communityHandle }, _, toastId) => {
      toast.dismiss(toastId);
      if (communityHandle) {
        history.replace(
          `/home/c/${communityHandle}/posts/${encodePostParam(apId)}`,
        );
      }
      queryClient.invalidateQueries({
        queryKey: getPostsQueryKey,
      });
    },
    onError: (err, _, toastId) => {
      if (isErrorLike(err)) {
        toast.error(extractErrorContent(err), { id: toastId });
      } else {
        toast.error("Couldn't create post", { id: toastId });
      }
    },
  });
}

export function useEditPostMutation(apId: string) {
  const history = useHistory();
  const { api } = useApiClients();
  const patchPost = usePostsStore((s) => s.patchPost);
  const getCachePrefixer = useAuth((s) => s.getCachePrefixer);
  return useMutation({
    mutationFn: async (draft: Draft) => {
      return await (await api).editPost(draftToEditPostData(draft));
    },
    onMutate: () => {
      return toast.loading("Updating post");
    },
    onSuccess: (postView, _, toastId) => {
      toast.dismiss(toastId);
      patchPost(apId, getCachePrefixer(), postView);
      const handle = postView.communityHandle;
      if (handle) {
        history.replace(`/home/c/${handle}/posts/${encodePostParam(apId)}`);
      }
    },
    onError: (err, _, toastId) => {
      if (isErrorLike(err)) {
        toast.error(extractErrorContent(err), { id: toastId });
      } else {
        toast.error("Couldn't update post", { id: toastId });
      }
    },
  });
}

export function useCreatePostReportMutation() {
  const { api } = useApiClients();
  return useMutation({
    mutationFn: async (form: Forms.CreatePostReport) =>
      (await api).createPostReport(form),
    onError: (err) => {
      if (isErrorLike(err)) {
        toast.error(extractErrorContent(err));
      } else {
        toast.error("Couldn't create post report");
      }
    },
  });
}

export function useCreateCommentReportMutation() {
  const { api } = useApiClients();
  return useMutation({
    mutationFn: async (form: Forms.CreateCommentReport) =>
      (await api).createCommentReport(form),
    onError: (err) => {
      if (isErrorLike(err)) {
        toast.error(extractErrorContent(err));
      } else {
        toast.error("Couldn't create comment report");
      }
    },
  });
}

export function useBlockPersonMutation(options?: {
  account?: Account;
  apId?: string;
}) {
  const { account, apId } = options ?? {};
  const queryClient = useQueryClient();
  const { api } = useApiClients(account);
  const accountsQueryKey = useRefreshAuthKey();
  const personFeedQueryKey = usePersonFeedKey({
    apIdOrUsername: apId,
  });
  return useMutation({
    mutationFn: async (form: Forms.BlockPerson) =>
      (await api).blockPerson(form),
    onError: (err, { block }) => {
      if (isErrorLike(err)) {
        toast.error(extractErrorContent(err));
      } else {
        toast.error(`Couldn't ${block ? "block" : "unblock"} person`);
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: accountsQueryKey,
      });
      if (personFeedQueryKey) {
        queryClient.invalidateQueries({
          queryKey: personFeedQueryKey,
        });
      }
    },
  });
}

/** Saves a user tag as the account's Lemmy note on the person */
export function useNotePersonMutation() {
  const { api } = useApiClients();
  const getCachePrefixer = useAuth((s) => s.getCachePrefixer);
  const cacheProfiles = useProfilesStore((s) => s.cacheProfiles);
  return useMutation({
    mutationFn: async ({
      person,
      note,
    }: {
      person: Schemas.Person;
      note: string;
    }) => (await api).notePerson({ personId: person.id, note }),
    onMutate: ({ person, note }) => {
      cacheProfiles(getCachePrefixer(), [{ ...person, note: note || null }]);
    },
    onError: (err, { person }) => {
      cacheProfiles(getCachePrefixer(), [person]);
      if (isErrorLike(err)) {
        toast.error(extractErrorContent(err));
      } else {
        toast.error("Couldn't tag person");
      }
    },
  });
}

/**
 * Logged in on Lemmy 1.0, user tags are the account's person notes, saved on
 * the server. Elsewhere (guests, Lemmy v3, PieFed) they stay on this device.
 */
function useTagsAreNotes() {
  const isLoggedIn = useAuth((s) => s.isLoggedIn());
  const software = useSoftware();
  return isLoggedIn && supportsPersonNotes(software);
}

export function useUserTag(person?: { apId: string; handle: string }) {
  const tagsAreNotes = useTagsAreNotes();
  const profile = useProfileFromStore(tagsAreNotes ? person?.apId : undefined);
  const localTag = useTagUserStore((s) =>
    person ? s.userTags[person.handle] : undefined,
  );
  return tagsAreNotes ? (profile?.note ?? undefined) : localTag;
}

export function useTagUser() {
  const setUserTag = useTagUserStore((s) => s.setUserTag);
  const notePerson = useNotePersonMutation();
  const tagsAreNotes = useTagsAreNotes();
  const alrt = useConfirmationAlert();

  return async (person: Schemas.Person, initValue?: string) => {
    const { tag } = await alrt({
      header: person.handle,
      message: "Tag user to identify them later",
      inputs: [
        {
          type: "text",
          name: "tag",
          id: "tag",
          value: initValue,
        },
      ],
      schema: z.object({
        tag: z.string(),
      }),
    });
    if (tagsAreNotes) {
      notePerson.mutate({ person, note: tag.trim() });
    } else {
      setUserTag(person.handle, tag);
    }
  };
}

export function useBlockInstanceMutation(options?: { account?: Account }) {
  const { account } = options ?? {};
  const queryClient = useQueryClient();
  const { api } = useApiClients(account);
  const accountsQueryKey = useRefreshAuthKey();
  return useMutation({
    mutationFn: async (form: Forms.BlockInstance) =>
      (await api).blockInstance(form),
    onError: (err, { block }) => {
      if (isErrorLike(err)) {
        toast.error(extractErrorContent(err));
      } else {
        toast.error(`Couldn't ${block ? "block" : "unblock"} instance`);
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: accountsQueryKey,
      });
    },
  });
}

export function useBlockCommunityMutation(options?: {
  account?: Account;
  communityHandle?: Handle;
}) {
  const { account, communityHandle } = options ?? {};
  const postsQueryKey = usePostsKey({ communityHandle });
  const queryClient = useQueryClient();
  const { api } = useApiClients(account);
  const accountsQueryKey = useRefreshAuthKey();
  return useMutation({
    mutationFn: async (form: Forms.BlockCommunity) =>
      (await api).blockCommunity(form),
    onError: (err, { block }) => {
      if (isErrorLike(err)) {
        toast.error(extractErrorContent(err));
      } else {
        toast.error(`Couldn't ${block ? "block" : "unblock"} community`);
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: accountsQueryKey,
      });
      if (communityHandle) {
        queryClient.invalidateQueries({
          queryKey: postsQueryKey,
        });
      }
    },
  });
}

export function useRemoveCommentMutation() {
  const { api } = useApiClients();
  const patchComment = useCommentsStore((s) => s.patchComment);
  const getCachePrefixer = useAuth((s) => s.getCachePrefixer);

  return useMutation({
    mutationFn: async (form: Forms.RemoveComment & { path: string }) =>
      (await api).removeComment(form),
    onMutate: ({ removed, path }) => {
      patchComment(path, getCachePrefixer(), () => ({
        optimisticRemoved: removed,
      }));
    },
    onSuccess: (commentView) =>
      patchComment(commentView.path, getCachePrefixer(), () => ({
        optimisticRemoved: undefined,
        ...commentView,
      })),
    onError: (err, { removed, path }) => {
      patchComment(path, getCachePrefixer(), () => ({
        optimisticRemoved: undefined,
      }));
      if (isErrorLike(err)) {
        toast.error(extractErrorContent(err));
      } else {
        toast.error(`Couldn't ${removed ? "remove" : "restore"} comment`);
      }
    },
  });
}

export function useLockCommentMutation() {
  const { api } = useApiClients();
  const patchComment = useCommentsStore((s) => s.patchComment);
  const getCachePrefixer = useAuth((s) => s.getCachePrefixer);

  return useMutation({
    mutationFn: async (form: Forms.LockComment & { path: string }) =>
      (await api).lockComment(form),
    onMutate: ({ locked, path }) => {
      patchComment(path, getCachePrefixer(), () => ({
        optimisticLocked: locked,
      }));
    },
    onSuccess: (commentView) =>
      patchComment(commentView.path, getCachePrefixer(), () => ({
        optimisticLocked: undefined,
        ...commentView,
      })),
    onError: (err, { locked, path }) => {
      patchComment(path, getCachePrefixer(), () => ({
        optimisticLocked: undefined,
      }));
      if (isErrorLike(err)) {
        toast.error(extractErrorContent(err));
      } else {
        toast.error(`Couldn't ${locked ? "lock" : "unlock"} comment`);
      }
    },
  });
}

export function useMarkCommentAsAnswerMutation() {
  const { api } = useApiClients();
  const patchComment = useCommentsStore((s) => s.patchComment);
  const getCachePrefixer = useAuth((s) => s.getCachePrefixer);

  return useMutation({
    mutationFn: async (form: Forms.MarkCommentAsAnswer & { path: string }) =>
      (await api).markCommentAsAnswer(_.omit(form, ["path"])),
    onMutate: ({ answer, path }) => {
      patchComment(path, getCachePrefixer(), () => ({
        optimisticAnswer: answer,
      }));
    },
    onSuccess: (commentView, { path }) =>
      patchComment(path, getCachePrefixer(), () => ({
        optimisticAnswer: undefined,
        answer: commentView.answer,
      })),
    onError: (err, { answer, path }) => {
      patchComment(path, getCachePrefixer(), () => ({
        optimisticAnswer: undefined,
      }));
      if (isErrorLike(err)) {
        toast.error(extractErrorContent(err));
      } else {
        toast.error(`Couldn't ${answer ? "mark" : "unmark"} comment as answer`);
      }
    },
  });
}

export function useAddCommentReactionEmojiMutation() {
  const { api } = useApiClients();
  const patchComment = useCommentsStore((s) => s.patchComment);
  const getCachePrefixer = useAuth((s) => s.getCachePrefixer);

  return useMutation({
    mutationFn: async (
      form: Forms.AddCommentReactionEmoji & { path: string },
    ) => (await api).addCommentReactionEmoji(_.omit(form, ["path"])),
    onMutate: ({ emoji, path }) => {
      patchComment(path, getCachePrefixer(), () => ({
        optimisticMyEmojiReaction: emoji,
      }));
    },
    onSuccess: (commentView, { path }) =>
      patchComment(path, getCachePrefixer(), () => ({
        optimisticMyEmojiReaction: undefined,
        ...commentView,
      })),
    onError: (_err, { path }) => {
      patchComment(path, getCachePrefixer(), () => ({
        optimisticMyEmojiReaction: undefined,
      }));
      toast.error("Couldn't add emoji reaction");
    },
  });
}

export function useUploadImageMutation() {
  const { api } = useApiClients();
  return useMutation({
    mutationFn: async ({ image }: Forms.UploadImage) => {
      if (isVideoFile(image)) {
        await assertVideoDurationAllowed(image);
        return await (await api).uploadImage({ image });
      }
      const compressedImg = await compressImage(image);
      const res = await (await api).uploadImage({ image: compressedImg });
      return res;
    },
    onMutate: ({ image }) =>
      toast.loading(isVideoFile(image) ? "Uploading video" : "Uploading image"),
    onError: (err, _, toastId) => {
      // TOOD: find a way to determin if the request
      // failed because the image was too large
      if (isErrorLike(err)) {
        toast.error(extractErrorContent(err), { id: toastId });
      } else {
        toast.error("Failed to upload image", { id: toastId });
      }
    },
    onSuccess: (_1, _2, toastId) => toast.dismiss(toastId),
  });
}

export function useCaptchaQuery({
  instance,
  enabled,
}: {
  instance: string;
  enabled?: boolean;
}) {
  const { api } = useApiClients({ instance });
  return useQuery({
    queryKey: ["captcha"],
    queryFn: async ({ signal }) => (await api).getCaptcha({ signal }),
    staleTime: 5 * 1000,
    refetchOnWindowFocus: false,
    refetchOnMount: false,
    retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 3 * 1000),
    enabled,
  });
}

export function useSubscribedCommunities() {
  const subscribedCommunities = useAuth(
    (s) => getAccountSite(s.getSelectedAccount())?.follows,
  );
  return useMemo(
    () => (subscribedCommunities ?? []).sort((a, b) => a.localeCompare(b)),
    [subscribedCommunities],
  );
}

export function useModeratingCommunities() {
  const moderatingCommunities = useAuth(
    (s) => getAccountSite(s.getSelectedAccount())?.moderates,
  );
  return useMemo(
    () => (moderatingCommunities ?? []).sort((a, b) => a.localeCompare(b)),
    [moderatingCommunities],
  );
}

export function useAvailableSortsQuery() {
  const { api, queryKeyPrefix } = useApiClients();
  const communitySort = useFiltersStore((s) => s.communitySort);
  const postSort = useFiltersStore((s) => s.postSort);
  const commentSort = useFiltersStore((s) => s.commentSort);
  const query = useQuery({
    queryKey: [queryKeyPrefix, "availableSorts"],
    queryFn: async () => {
      return {
        commentSorts: (await api).getCommentSorts(),
        postSorts: (await api).getPostSorts(),
        communitySorts: (await api).getCommunitySorts(),
      };
    },
  });
  const postSorts = query.data?.postSorts;
  const suggestedPostSort = postSorts?.includes("Active")
    ? "Active"
    : postSorts?.includes("Hot")
      ? "Hot"
      : undefined;

  return {
    commentSort: ensureValue(query.data?.commentSorts, commentSort),
    commentSorts: query.data?.commentSorts,
    postSort: ensureValue(query.data?.postSorts, postSort),
    postSorts,
    suggestedPostSort,
    communitySort: ensureValue(query.data?.communitySorts, communitySort),
    communitySorts: query.data?.communitySorts,
  };
}

export function useResolveObjectQuery(
  config: {
    q: string | undefined;
    instance?: string;
  },
  options?: QueryOverwriteOptions,
) {
  const { api, queryKeyPrefix } = useApiClients();
  const enabled = options?.enabled ?? true;
  return useQuery({
    queryKey: [queryKeyPrefix, "resolveObject", config],
    queryFn: async ({ signal }) => {
      if (!config.q) {
        throw new Error("This shouldn't happen");
      }
      if (config.instance) {
        return await (
          await apiClient({ instance: config.instance })
        ).resolveObject({ q: config.q }, { signal });
      }
      return await (await api).resolveObject({ q: config.q }, { signal });
    },
    enabled: enabled && !!config.q,
  });
}

export function useLinkMetadataMutation() {
  const { api } = useApiClients();
  return useMutation({
    mutationFn: async (form: Forms.GetLinkMetadata) => {
      return await (await api).getLinkMetadata(form);
    },
  });
}
