import { create } from "zustand";
import { persist } from "zustand/middleware";
import { createStorage, sync } from "./storage";
import _ from "lodash";
import { MAX_CACHE_MS } from "./config";
import {
  Account,
  CachePrefixer,
  accountIsAdmin,
  getAccountSite,
  useAuth,
} from "./auth";
import { useMemo } from "react";
import {
  Handle,
  Schemas,
  communitySchema,
  personSchema,
} from "../apis/api-blueprint";
import { isTest } from "../lib/device";
import { useShallow } from "zustand/shallow";
import { isNotNil } from "../lib/utils";
import z from "zod";
import { mergeCacheObject } from "./utils";

const cachedCommunitySchema = z.object({
  data: z.object({
    communityView: communitySchema,
    mods: z.array(personSchema).optional(),
    flairs: z.array(z.object({ id: z.number() })).optional(),
    // Who created the community (zhifou.io Lemmy fork). null when unknown,
    // undefined when not loaded yet. The person is in the profiles store.
    creatorApId: z.string().nullable().optional(),
  }),
  lastUsed: z.number(),
});

const persistedSchema = z.object({
  communities: z.record(z.string(), cachedCommunitySchema),
});

type Data = z.infer<typeof cachedCommunitySchema>["data"];
type CachedCommunity = z.infer<typeof cachedCommunitySchema>;

type CommunityStore = {
  patchCommunity: (
    id: string,
    prefix: CachePrefixer,
    post: {
      communityView?: Partial<Schemas.Community>;
      mods?: Schemas.Person[];
    },
  ) => void;
  cacheCommunity: (prefix: CachePrefixer, data: Data) => void;
  cacheCommunities: (
    prefix: CachePrefixer,
    data: Data[],
  ) => Record<string, CachedCommunity>;
  cleanup: () => void;
  reset: () => any;
} & z.infer<typeof persistedSchema>;

const INIT_STATE: z.infer<typeof persistedSchema> = {
  communities: {},
};

export const useCommunitiesStore = create<CommunityStore>()(
  persist(
    (set, get) => ({
      ...INIT_STATE,
      patchCommunity: (handle, prefix, patch) => {
        const communities = get().communities;
        const cacheKey = prefix(handle);
        const prevCommunityData = communities[cacheKey]?.data;
        if (!prevCommunityData) {
          console.error(
            "attempted to patch a community that does not exist in the cache",
          );
          return;
        }
        const updatedCommunityData: Data = {
          ...prevCommunityData,
          ...patch,
          communityView: {
            ...prevCommunityData.communityView,
            ...patch.communityView,
          },
        };
        updatedCommunityData.flairs = updatedCommunityData.flairs?.map((f) =>
          _.pick(f, ["id"]),
        );
        set({
          communities: {
            ...communities,
            [cacheKey]: {
              data: updatedCommunityData,
              lastUsed: Date.now(),
            },
          },
        });
      },
      cacheCommunity: (prefix, view) => {
        const prev = get();
        const handle = view.communityView.handle;
        if (handle) {
          const cacheKey = prefix(handle);
          const prevCommunityData = prev.communities[cacheKey]?.data;
          const updatedCommunityData: Data = {
            ...prevCommunityData,
            ...view,
            communityView: {
              ...prevCommunityData?.communityView,
              ...view.communityView,
            },
          };
          updatedCommunityData.flairs = updatedCommunityData.flairs?.map((f) =>
            _.pick(f, ["id"]),
          );
          set({
            communities: {
              ...prev.communities,
              [cacheKey]: {
                data: updatedCommunityData,
                lastUsed: Date.now(),
              },
            },
          });
        }
      },
      cacheCommunities: (prefix, views) => {
        const prev = get().communities;

        const newCommunities: Record<string, CachedCommunity> = {};

        for (const view of views) {
          const handle = view.communityView.handle;
          if (handle) {
            const cacheKey = prefix(handle);
            const prevCommunityData = prev[cacheKey]?.data;
            const data = {
              ...prevCommunityData,
              ...view,
              communityView: {
                ...prevCommunityData?.communityView,
                ...view.communityView,
              },
            };
            data.flairs = data.flairs?.map((f) => _.pick(f, ["id"]));
            newCommunities[cacheKey] = {
              data,
              lastUsed: Date.now(),
            };
          }
        }

        const updatedCommunities = {
          ...prev,
          ...newCommunities,
        };

        set({
          communities: updatedCommunities,
        });

        return updatedCommunities;
      },
      cleanup: () => {
        const now = Date.now();

        const communities = _.clone(get().communities);

        for (const key in communities) {
          const community = communities[key];
          if (community) {
            const shouldEvict = now - community.lastUsed > MAX_CACHE_MS;
            if (shouldEvict) {
              delete communities[key];
            }
          }
        }

        set({ communities });
      },
      reset: () => {
        if (isTest()) {
          set(INIT_STATE);
        }
      },
    }),
    {
      name: "communities",
      storage: createStorage<z.infer<typeof persistedSchema>>(),
      version: 2,
      onRehydrateStorage: () => {
        return (state) => {
          state?.cleanup();
        };
      },
      migrate: (state) => {
        return persistedSchema.passthrough().parse(state);
      },
      merge: (p: any, current) => {
        const persisted = p as Partial<CommunityStore>;
        return {
          ...current,
          ...persisted,
          communities: mergeCacheObject(
            current.communities,
            persisted.communities,
            cachedCommunitySchema,
          ),
        } satisfies CommunityStore;
      },
    },
  ),
);

sync(useCommunitiesStore);

export function useCommunityFromStore(
  communityHandle?: Handle,
  account?: Account,
) {
  const cachePrefixer = useAuth((s) => s.getCachePrefixer);
  return useCommunitiesStore((s) =>
    communityHandle
      ? s.communities[cachePrefixer(account)(communityHandle)]?.data
      : undefined,
  );
}

export function useCommunitiesFromStore(communityHandle?: string[]) {
  const cachePrefixer = useAuth((s) => s.getCachePrefixer);
  return useCommunitiesStore(
    useShallow((s) =>
      communityHandle
        ?.map((handle) => s.communities[cachePrefixer()(handle)]?.data)
        .filter(isNotNil),
    ),
  );
}

export type PostingPermissions = {
  /** Handles of the communities the account moderates */
  moderates: readonly string[] | null | undefined;
  isAdmin: boolean;
  /**
   * The zhifou.io Lemmy fork only lets accepted followers, moderators and
   * admins post, in public communities too
   */
  mustJoinToPost: boolean;
};

export function needsToJoinBeforePosting(
  community: Pick<Schemas.Community, "handle" | "visibility" | "subscribed">,
  { moderates, isAdmin, mustJoinToPost }: PostingPermissions,
) {
  if (community.subscribed === "Subscribed") {
    return false;
  }
  // Lemmy doesn't exempt anyone from this one
  if (community.visibility === "private") {
    return true;
  }
  return (
    mustJoinToPost && !isAdmin && !(moderates ?? []).includes(community.handle)
  );
}

/**
 * Whether the account can't post in a community: it has to join first, or
 * only the community's moderators can post and the account isn't one of them.
 * Lemmy checks both when creating a post, and admins aren't exempt from the
 * mods-only setting. Backends that don't report a setting never restrict.
 */
export function isPostingRestrictedFor(
  community: Pick<
    Schemas.Community,
    "handle" | "postingRestrictedToMods" | "visibility" | "subscribed"
  >,
  permissions: PostingPermissions,
) {
  if (needsToJoinBeforePosting(community, permissions)) {
    return true;
  }
  return (
    !!community.postingRestrictedToMods &&
    !(permissions.moderates ?? []).includes(community.handle)
  );
}

/** What the selected account is allowed to post */
export function usePostingPermissions(): PostingPermissions {
  const moderates = useAuth(
    (s) => getAccountSite(s.getSelectedAccount())?.moderates,
  );
  const isAdmin = useAuth((s) => accountIsAdmin(s.getSelectedAccount()));
  // The zhifou.io Lemmy fork is signaled by it sending follower counts
  const mustJoinToPost = useAuth((s) =>
    _.isNumber(getAccountSite(s.getSelectedAccount())?.me?.followerCount),
  );
  return useMemo(
    () => ({ moderates, isAdmin, mustJoinToPost }),
    [moderates, isAdmin, mustJoinToPost],
  );
}

export function useCanPostInCommunity(communityHandle?: Handle) {
  const community = useCommunityFromStore(communityHandle)?.communityView;
  const permissions = usePostingPermissions();
  return !community || !isPostingRestrictedFor(community, permissions);
}
