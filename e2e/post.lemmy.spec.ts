import { test, expect, type Page } from "@playwright/test";
import {
  GET_POST_RES,
  GET_COMMENTS_RES,
  POST_LIKE_RES,
  SITE_WITH_USER,
} from "../test-utils/lemmy-api-fixtures";
import { seedAuth, jsonRoute, mockNodeinfo } from "./test-utils";
import { normalizeInstance } from "../src/normalize-instance";
import { DB_NAME, DB_VERSION, TABLE_NAME } from "@/src/lib/db-constants";

const tabs = [
  { name: "home", base: "/home/" },
  { name: "communities", base: "/communities/" },
  { name: "inbox", base: "/inbox/" },
] as const;

const POST_AP_ID = "https://lemmy.world/post/23863920";
const ENCODED_POST_AP_ID = encodeURIComponent(POST_AP_ID);

function postUrl(base: string) {
  return `${base}posts/${ENCODED_POST_AP_ID}`;
}

async function mockPostApis(page: Page) {
  await mockNodeinfo(page, "lemmy");
  await page.route("**/api/v3/post*", (route) =>
    jsonRoute(route, GET_POST_RES),
  );
  await page.route("**/api/v3/comment/list*", (route) =>
    jsonRoute(route, GET_COMMENTS_RES),
  );
}

test("mobile post toolbar uses a white background, black title, and pink controls", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "light" });
  await mockPostApis(page);
  await page.route("**/api/v3/community?*", (route) =>
    jsonRoute(route, {
      community_view: GET_POST_RES.community_view,
      moderators: [],
    }),
  );
  await page.goto(postUrl("/home/"));
  await expect(page.getByTestId("post-card")).toBeVisible();

  const sort = page.getByRole("button", { name: /comment sort/i });
  const toolbar = page.locator("ion-toolbar").filter({ has: sort });
  const pink = "rgb(212, 0, 145)";
  await expect(toolbar.locator('[part="background"]')).toHaveCSS(
    "background-color",
    "rgb(255, 255, 255)",
  );
  await expect(
    toolbar.getByText(GET_POST_RES.post_view.community.title, { exact: true }),
  ).toHaveCSS("color", "rgb(0, 0, 0)");
  await expect(toolbar.locator("ion-back-button")).toHaveCSS("color", pink);
  await expect(sort).toHaveCSS("color", pink);
});

const postAuthor = "供稿者";

async function mockPostAuthorApis(page: Page) {
  const { post, creator, community, counts } = GET_POST_RES.post_view;
  const postView = {
    post: {
      ...post,
      published_at: post.published,
      author_name: postAuthor,
      upvotes: counts.upvotes,
      downvotes: counts.downvotes,
      comments: counts.comments,
    },
    creator: {
      ...creator,
      ap_id: creator.actor_id,
      published_at: creator.published,
    },
    community: {
      ...community,
      ap_id: community.actor_id,
      published_at: community.published,
      visibility: "public",
    },
    creator_banned_from_community: false,
    tags: [],
  };
  const olderPost = {
    ...postView,
    post: {
      ...postView.post,
      id: post.id + 1,
      ap_id: new URL(String(post.id + 1), post.ap_id).href,
      name: "An older post",
      author_name: undefined,
    },
  };
  await page.route("**/nodeinfo/2.1*", (route) =>
    jsonRoute(route, { software: { name: "lemmy", version: "1.0.0" } }),
  );
  const personView = { person: postView.creator, is_admin: false };
  await page.route("**/api/v4/resolve_object?*", (route) => {
    const query = new URL(route.request().url()).searchParams.get("q");
    return jsonRoute(
      route,
      query === creator.actor_id
        ? { type_: "person", ...personView }
        : { type_: "post", ...postView },
    );
  });
  await page.route("**/api/v4/person?*", (route) =>
    jsonRoute(route, {
      person_view: personView,
      moderates: [],
      multi_communities_created: [],
    }),
  );
  await page.route("**/api/v4/person/content?*", (route) =>
    jsonRoute(route, {
      items: [postView, olderPost].map((item) => ({ ...item, type_: "post" })),
    }),
  );
  await page.route("**/api/v4/post?*", (route) =>
    jsonRoute(route, { post_view: postView, community_view: postView }),
  );
  await page.route("**/api/v4/post/list?*", (route) =>
    jsonRoute(route, { items: [postView, olderPost] }),
  );
  await page.route("**/api/v4/community?*", (route) =>
    jsonRoute(route, { community_view: postView, moderators: [] }),
  );
  await page.route("**/api/v4/comment/list?*", (route) =>
    jsonRoute(route, { items: [] }),
  );
}

async function expectPostAuthor(page: Page) {
  const { name } = GET_POST_RES.post_view.post;
  const byline = page.getByTestId("post-card").getByText(`--- ${postAuthor}`, {
    exact: true,
  });
  await expect(byline).toBeVisible();
  await expect(byline.locator("..")).toHaveText(`${name} --- ${postAuthor}`);
  expect(
    await byline.evaluate(
      (element) =>
        parseFloat(getComputedStyle(element).fontSize) <
        parseFloat(getComputedStyle(element.parentElement!).fontSize),
    ),
  ).toBe(true);
}

test("post detail displays the author after the title in a smaller font", async ({
  page,
}) => {
  await mockPostAuthorApis(page);
  await page.goto(postUrl("/home/"));
  await expectPostAuthor(page);
  await expect(page.getByRole("link", { name: postAuthor })).toHaveCount(0);
});

for (const { name, path } of [
  { name: "Home", path: "/home" },
  { name: "community", path: "/communities/c/asklemmy@lemmy.ml" },
  {
    name: "profile",
    path: `/home/u/${encodeURIComponent(GET_POST_RES.post_view.creator.actor_id)}`,
  },
]) {
  for (const postCardStyle of ["large", "small", "extra-small"]) {
    test(`${name} feed displays post authors in the ${postCardStyle} layout`, async ({
      page,
    }) => {
      await mockPostAuthorApis(page);
      await page.addInitScript(
        ({ dbName, version, table, settings }) => {
          const request = indexedDB.open(dbName, version);
          request.onupgradeneeded = () =>
            request.result.createObjectStore(table);
          request.onsuccess = () => {
            request.result
              .transaction(table, "readwrite")
              .objectStore(table)
              .put(settings, "zustand_settings");
          };
        },
        {
          dbName: DB_NAME,
          version: DB_VERSION,
          table: TABLE_NAME,
          settings: JSON.stringify({ state: { postCardStyle }, version: 1 }),
        },
      );
      await page.goto(path);
      await expectPostAuthor(page);
      const oldTitle = page
        .getByTestId("post-card")
        .getByText("An older post", { exact: true });
      await expect(oldTitle).toBeVisible();
      if (postCardStyle !== "large") {
        await expect(oldTitle).toHaveCSS("-webkit-line-clamp", /[23]/);
      }
    });
  }
}

for (const mode of ["rich text", "markdown"]) {
  test(`desktop comment editor submits below a long article (${mode})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await seedAuth(page, {
      instance: normalizeInstance("lemmy.world"),
      jwt: "test-comment-jwt",
      uuid: "test-comment-uuid",
    });
    await page.route("**/api/v3/site*", (route) =>
      jsonRoute(route, SITE_WITH_USER),
    );
    await mockPostApis(page);
    await page.route("**/api/v3/post*", (route) =>
      jsonRoute(route, {
        ...GET_POST_RES,
        post_view: {
          ...GET_POST_RES.post_view,
          post: {
            ...GET_POST_RES.post_view.post,
            body: "A paragraph from a long article.\n\n".repeat(100),
          },
        },
      }),
    );
    await page.route("**/api/v3/comment", (route) =>
      jsonRoute(route, { comment_view: GET_COMMENTS_RES.comments[0] }),
    );
    await page.goto(postUrl("/home/"));
    await page
      .getByRole("button", { name: "Add a comment...", exact: true })
      .click();
    const form = page.locator("form").filter({
      has: page.getByTestId("markdown-editor-content"),
    });
    if (mode === "markdown") {
      await form
        .getByTestId("markdown-editor-desktop-toolbar")
        .getByText("Show markdown editor", { exact: true })
        .click();
      await page.locator("form textarea").fill("hello world");
    } else {
      await form.locator('[contenteditable="true"]').fill("hello world");
    }
    const activeForm = page.locator("form").filter({
      has: page.getByText("Cancel", { exact: true }),
    });
    const submit = activeForm.getByText("Comment", { exact: true });
    // Visibility alone passes when the sticky formatting toolbar covers the button.
    await expect(submit).toBeInViewport();
    await expect(
      submit.evaluate((button) => {
        const rect = button.getBoundingClientRect();
        return button.contains(
          document.elementFromPoint(
            rect.x + rect.width / 2,
            rect.y + rect.height / 2,
          ),
        );
      }),
    ).resolves.toBe(true);
    const [request] = await Promise.all([
      page.waitForRequest(
        (request) =>
          request.url().endsWith("/api/v3/comment") &&
          request.method() === "POST",
      ),
      submit.click(),
    ]);
    expect(request.postDataJSON()).toMatchObject({
      post_id: 23863920,
      content: "hello world",
    });
  });
}

// ---------------------------------------------------------------------------
// Breadth: post page is reachable by logged-out users on every tab
// ---------------------------------------------------------------------------

for (const { name, base } of tabs) {
  test.describe(`${name}-tab post page`, () => {
    test("post and comments load", async ({ page }) => {
      await mockPostApis(page);
      await page.goto(postUrl(base));

      const postCard = page.getByTestId("post-card");
      await expect(postCard).toBeInViewport();
      await expect(postCard).toContainText(
        "What TV shows are you watching and would recommend?",
      );
      await expect(
        page
          .getByText(
            "Breaking Bad and Better Call Saul are both excellent choices.",
          )
          .first(),
      ).toBeVisible();
    });
  });
}

// ---------------------------------------------------------------------------
// Legacy comment URL: /posts/:post/comments/:threadRootId
// and /posts/:post/comments/:threadRootId.:highlightId
// ---------------------------------------------------------------------------

test("legacy comment path (single id) loads the post and comment", async ({
  page,
}) => {
  await mockPostApis(page);
  await page.goto(postUrl("/home/") + "/comments/9001");

  await expect(page.getByTestId("post-card")).toBeInViewport();
  await expect(
    page
      .getByText(
        "Breaking Bad and Better Call Saul are both excellent choices.",
      )
      .first(),
  ).toBeVisible();
});

test("legacy comment path (threadRootId.highlightId) loads the post and comment", async ({
  page,
}) => {
  await mockPostApis(page);
  await page.goto(postUrl("/home/") + "/comments/9001.9001");

  await expect(page.getByTestId("post-card")).toBeInViewport();
  await expect(
    page
      .getByText(
        "Breaking Bad and Better Call Saul are both excellent choices.",
      )
      .first(),
  ).toBeVisible();
});

// ---------------------------------------------------------------------------
// Depth: upvote triggers POST /post/like with the correct body (home tab only)
// ---------------------------------------------------------------------------

test("upvoting a post hits the vote endpoint", async ({ page }) => {
  await seedAuth(page, {
    instance: normalizeInstance("lemmy.world"),
    jwt: "test-post-jwt",
    uuid: "test-post-uuid",
  });

  await page.route("**/api/v3/site*", (route) =>
    jsonRoute(route, SITE_WITH_USER),
  );
  await mockPostApis(page);
  await page.route("**/api/v3/post/like*", (route) =>
    jsonRoute(route, POST_LIKE_RES),
  );

  await page.goto(postUrl("/home/"));

  await expect(page.getByTestId("post-card")).toBeInViewport();

  const [voteRequest] = await Promise.all([
    page.waitForRequest(
      (req) => req.url().includes("/post/like") && req.method() === "POST",
    ),
    page.getByLabel("upvote").first().click(),
  ]);

  const body = JSON.parse(voteRequest.postData() ?? "{}");
  expect(body).toMatchObject({ post_id: 23863920, score: 1 });
});
