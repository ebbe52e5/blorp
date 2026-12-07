import {
  describe,
  test,
  expect,
  afterEach,
  beforeAll,
  afterAll,
  vi,
} from "vitest";
import * as api from "@/test-utils/api";
import { isPostingRestrictedFor, useCommunitiesStore } from "./communities";
import _ from "lodash";
import { renderHook, act } from "@testing-library/react";
import { SubscribedType } from "lemmy-v3";
import { getCachePrefixer } from "./auth";
import { normalizeInstance } from "../normalize-instance";

const prefix = getCachePrefixer({
  instance: normalizeInstance("lemmy.world"),
  uuid: "test",
});

afterEach(() => {
  const { result } = renderHook(() => useCommunitiesStore());
  act(() => {
    result.current.reset();
  });
});

describe("useCommunitiesStore", () => {
  describe("cacheCommunity", () => {
    const communityView = api.getCommunity();
    const handle = communityView.handle;

    test("load post into store", () => {
      const { result } = renderHook(() => useCommunitiesStore());

      act(() => {
        result.current.cacheCommunity(prefix, {
          communityView,
        });
      });

      expect(result.current.communities[prefix(handle)]?.data).toMatchObject({
        communityView,
      });
    });

    test("does not overwrite optimistic subscribed", () => {
      const { result } = renderHook(() => useCommunitiesStore());
      const optimisticSubscribed = _.sample([
        "Subscribed",
        "Pending",
        "NotSubscribed",
      ] satisfies SubscribedType[]);

      act(() => {
        result.current.cacheCommunity(prefix, {
          communityView: {
            ...communityView,
            optimisticSubscribed,
          },
        });
      });

      act(() => {
        result.current.cacheCommunity(prefix, {
          communityView,
        });
      });

      expect(
        result.current.communities[prefix(handle)]?.data.communityView
          .optimisticSubscribed,
      ).toBe(optimisticSubscribed);
    });

    test.todo("patches do not overwrite community mod list");
  });

  describe("patchCommunity", () => {
    const communityView = api.getCommunity();
    const handle = communityView.handle;

    test("does not patch post that is not already in the store", () => {
      const { result } = renderHook(() => useCommunitiesStore());

      act(() => {
        result.current.patchCommunity(handle, prefix, {
          communityView,
        });
      });

      expect(result.current.communities[prefix(handle)]?.data).toBeUndefined();
    });

    test("does not overwrite optimistic subscribed", () => {
      const { result } = renderHook(() => useCommunitiesStore());

      act(() => {
        result.current.cacheCommunity(prefix, {
          communityView,
        });
      });

      const optimisticSubscribed = _.sample([
        "Subscribed",
        "Pending",
        "NotSubscribed",
      ] satisfies SubscribedType[]);

      act(() => {
        result.current.patchCommunity(handle, prefix, {
          communityView: {
            ...communityView,
            optimisticSubscribed,
          },
        });
      });

      act(() => {
        result.current.patchCommunity(handle, prefix, {
          communityView,
        });
      });

      expect(
        result.current.communities[prefix(handle)]?.data.communityView
          .optimisticSubscribed,
      ).toBe(optimisticSubscribed);
    });

    test.todo("patches do not overwrite community mod list");
  });

  describe("cacheCommunities", () => {
    const communityView1 = api.getCommunity({ id: 1 });
    const handle1 = communityView1.handle;
    const communityView2 = api.getCommunity({ id: 2 });
    const handle2 = communityView2.handle;

    test("load communities into store", () => {
      const { result } = renderHook(() => useCommunitiesStore());

      act(() => {
        result.current.cacheCommunities(prefix, [
          { communityView: communityView1 },
          { communityView: communityView2 },
        ]);
      });

      expect(
        result.current.communities[prefix(handle1)]?.data.communityView,
      ).toMatchObject(communityView1);
      expect(
        result.current.communities[prefix(handle2)]?.data.communityView,
      ).toMatchObject(communityView2);
    });

    test("does not overwrite optimistic subscribed", () => {
      const { result } = renderHook(() => useCommunitiesStore());

      const optimisticSubscribed = _.sample([
        "Subscribed",
        "Pending",
        "NotSubscribed",
      ] satisfies SubscribedType[]);

      act(() => {
        result.current.cacheCommunities(prefix, [
          {
            communityView: {
              ...communityView1,
              optimisticSubscribed,
            },
          },
          { communityView: { ...communityView2, optimisticSubscribed } },
        ]);
      });

      act(() => {
        result.current.cacheCommunities(prefix, [
          { communityView: communityView1 },
          { communityView: communityView2 },
        ]);
      });

      expect(
        result.current.communities[prefix(handle1)]?.data.communityView
          .optimisticSubscribed,
      ).toBe(optimisticSubscribed);
      expect(
        result.current.communities[prefix(handle2)]?.data.communityView
          .optimisticSubscribed,
      ).toBe(optimisticSubscribed);
    });

    test.todo("patches do not overwrite community mod list");
  });
});

describe("merge (cross-tab version skew protection)", () => {
  test("accepts valid persisted communities", () => {
    const communityView = api.getCommunity({ id: 1 });
    const key = prefix(communityView.handle);

    const merge = useCommunitiesStore.persist.getOptions().merge!;
    const result = merge(
      {
        communities: {
          [key]: { data: { communityView }, lastUsed: Date.now() },
        },
      },
      useCommunitiesStore.getState(),
    );

    expect(result.communities[key]?.data.communityView).toMatchObject(
      communityView,
    );
  });

  test("rejects persisted communities with invalid schema", () => {
    const merge = useCommunitiesStore.persist.getOptions().merge!;
    const result = merge(
      { communities: { "some-key": { outdatedField: "old format" } } },
      useCommunitiesStore.getState(),
    );

    expect(result.communities).toEqual({});
  });
});

const FIXED_DATE = new Date("2024-01-01T00:00:00.000Z");

describe("persisted state snapshot", () => {
  beforeAll(() => {
    vi.useFakeTimers();
    vi.setSystemTime(FIXED_DATE);
  });

  afterAll(() => {
    vi.useRealTimers();
  });

  test("communities store shape", () => {
    const communityView = api.getCommunity({ id: 1 });
    const { result } = renderHook(() => useCommunitiesStore());

    act(() => {
      result.current.cacheCommunity(prefix, { communityView });
    });

    expect(result.current.communities).toMatchSnapshot();
    expect(_.omitBy(result.current, _.isFunction)).toMatchSnapshot();
  });
});

describe("isPostingRestrictedFor", () => {
  const handle = "cats@lemmy.example" as const;
  const stock = { moderates: [], isAdmin: false, mustJoinToPost: false };
  const fork = { ...stock, mustJoinToPost: true };

  test("restricts communities where only mods can post", () => {
    expect(
      isPostingRestrictedFor({ handle, postingRestrictedToMods: true }, stock),
    ).toBe(true);
    expect(
      isPostingRestrictedFor(
        { handle, postingRestrictedToMods: true },
        { ...stock, moderates: null },
      ),
    ).toBe(true);
  });

  test("lets the community's moderators post", () => {
    expect(
      isPostingRestrictedFor(
        { handle, postingRestrictedToMods: true },
        { ...stock, moderates: [handle] },
      ),
    ).toBe(false);
  });

  test("doesn't exempt admins from the mods-only setting", () => {
    expect(
      isPostingRestrictedFor(
        { handle, postingRestrictedToMods: true, subscribed: "Subscribed" },
        { ...fork, isAdmin: true },
      ),
    ).toBe(true);
  });

  test("doesn't restrict when the setting is off or unknown", () => {
    expect(
      isPostingRestrictedFor({ handle, postingRestrictedToMods: false }, stock),
    ).toBe(false);
    expect(isPostingRestrictedFor({ handle }, stock)).toBe(false);
  });

  test("restricts private communities until the follow is accepted", () => {
    const visibility = "private" as const;
    // No follow at all, so Lemmy sends no follow state
    expect(isPostingRestrictedFor({ handle, visibility }, stock)).toBe(true);
    expect(
      isPostingRestrictedFor(
        { handle, visibility, subscribed: "Pending" },
        stock,
      ),
    ).toBe(true);
    // Not even moderators or admins are exempt
    expect(
      isPostingRestrictedFor(
        { handle, visibility, subscribed: "NotSubscribed" },
        { moderates: [handle], isAdmin: true, mustJoinToPost: true },
      ),
    ).toBe(true);
    expect(
      isPostingRestrictedFor(
        { handle, visibility, subscribed: "Subscribed" },
        stock,
      ),
    ).toBe(false);
  });

  test("still applies the mods-only setting to accepted followers", () => {
    expect(
      isPostingRestrictedFor(
        {
          handle,
          visibility: "private",
          subscribed: "Subscribed",
          postingRestrictedToMods: true,
        },
        stock,
      ),
    ).toBe(true);
  });

  test("stock Lemmy doesn't need a follow in public communities", () => {
    expect(
      isPostingRestrictedFor({ handle, visibility: "public" }, stock),
    ).toBe(false);
  });

  test("the fork needs a follow in public communities too", () => {
    const visibility = "public" as const;
    expect(isPostingRestrictedFor({ handle, visibility }, fork)).toBe(true);
    expect(
      isPostingRestrictedFor(
        { handle, visibility, subscribed: "Pending" },
        fork,
      ),
    ).toBe(true);
    expect(
      isPostingRestrictedFor(
        { handle, visibility, subscribed: "Subscribed" },
        fork,
      ),
    ).toBe(false);
  });

  test("the fork lets moderators and admins post without joining", () => {
    const community = { handle, visibility: "public" as const };
    expect(
      isPostingRestrictedFor(community, { ...fork, moderates: [handle] }),
    ).toBe(false);
    expect(isPostingRestrictedFor(community, { ...fork, isAdmin: true })).toBe(
      false,
    );
  });
});
