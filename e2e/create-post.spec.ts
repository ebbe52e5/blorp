import {
  test,
  expect,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";
import {
  GET_COMMUNITY_RES,
  SITE_WITH_USER,
} from "../test-utils/lemmy-api-fixtures";
import { seedAuth, mockNodeinfo, jsonRoute } from "./test-utils";
import { DB_NAME, DB_VERSION, TABLE_NAME } from "@/src/lib/db-constants";
import { normalizeInstance } from "@/src/normalize-instance";
import { getPerson, getSite } from "../test-utils/api";

// ── Constants ─────────────────────────────────────────────────────────────────

const TEST_JWT = "test-create-post-jwt";
const TEST_UUID = "test-create-post-uuid";

// createStorage uses rowName "zustand"; persist name is "create-post"
const CREATE_POST_IDB_KEY = "zustand_create-post";

const OLDER_DRAFT_UUID = "11111111-1111-1111-1111-111111111111";
const NEWER_DRAFT_UUID = "22222222-2222-2222-2222-222222222222";

// ── Helpers ───────────────────────────────────────────────────────────────────

async function setup(page: Page) {
  await seedAuth(page, {
    instance: normalizeInstance("lemmy.world"),
    jwt: TEST_JWT,
    uuid: TEST_UUID,
  });
  await mockNodeinfo(page, "lemmy");
  await page.route("**/api/v3/site*", (route) =>
    jsonRoute(route, SITE_WITH_USER),
  );
}

async function expectFocused(locator: Locator) {
  await expect
    .poll(async () => locator.evaluate((el) => el === document.activeElement))
    .toBe(true);
}

async function expectSelectedText(page: Page, expected: string) {
  await expect
    .poll(async () =>
      page.evaluate(() => window.getSelection()?.toString() ?? ""),
    )
    .toBe(expected);
}

async function seedDrafts(
  page: Page,
  drafts: Record<
    string,
    {
      type: string;
      createdAt: number;
      title?: string;
      communityHandle?: string;
    }
  >,
) {
  // createStorage.setItem serializes the zustand state as a JSON string,
  // so we store JSON.stringify({ state, version }) as the IDB value.
  const stateJson = JSON.stringify({ state: { drafts }, version: 5 });
  await page.addInitScript(
    ({ dbName, dbVersion, tableName, idbKey, stateJson }) => {
      const req = indexedDB.open(dbName, dbVersion);
      req.onupgradeneeded = () => {
        req.result.createObjectStore(tableName);
      };
      req.onsuccess = () => {
        const tx = req.result.transaction(tableName, "readwrite");
        tx.objectStore(tableName).put(stateJson, idbKey);
      };
    },
    {
      dbName: DB_NAME,
      dbVersion: DB_VERSION,
      tableName: TABLE_NAME,
      idbKey: CREATE_POST_IDB_KEY,
      stateJson,
    },
  );
}

// ── Tests ─────────────────────────────────────────────────────────────────────

test.describe("create post — draft initialization", () => {
  test("Session previews a shared conversation with the model, NSFW and community tags", async ({
    page,
  }) => {
    test.skip(
      process.env["SESSION_IMPORT_PREVIEW"] !== "1",
      "Requires a session-preview build",
    );
    const instance = normalizeInstance("lemmy.world");
    const me = getPerson({ handle: "reporter@lemmy.world", followerCount: 0 });
    await seedAuth(page, {
      uuid: TEST_UUID,
      jwt: TEST_JWT,
      instance,
      site: getSite({ instance, me, admins: [me.apId], version: "1.0.0" }),
    });
    await seedDrafts(page, {
      [OLDER_DRAFT_UUID]: {
        type: "text",
        createdAt: Date.now(),
        title: "An ordinary draft",
        communityHandle: "writing@lemmy.world",
      },
    });
    const { community } = GET_COMMUNITY_RES.community_view;
    await page.route("**/nodeinfo/2.1*", (route) =>
      jsonRoute(route, { software: { name: "lemmy", version: "1.0.0" } }),
    );
    await page.route("**/api/v4/**", (route) => route.abort());
    await page.route("**/api/v4/community?*", (route) =>
      jsonRoute(route, {
        community_view: {
          community: {
            ...community,
            name: "writing",
            title: "Writing",
            ap_id: "https://lemmy.world/c/writing",
            published_at: community.published,
            visibility: "public",
          },
          tags: [
            {
              id: 1,
              name: "interviews",
              display_name: "Interviews",
              color: "#7952b3",
              deleted: false,
              ap_id: "https://lemmy.world/tag/1",
            },
          ],
        },
        moderators: [],
        discussion_languages: [],
      }),
    );
    const writeRequests: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && request.url().includes("/api/v4/")) {
        writeRequests.push(request.url());
      }
    });

    await page.goto(`/create_post?id=${OLDER_DRAFT_UUID}`);
    const session = page.getByRole("radio", { name: "Session", exact: true });
    await session.click();

    const title = page.getByTestId("create-post-title");
    const history = page.getByRole("region", { name: "Import history" });
    await expect(history.getByText("No imports yet.")).toBeVisible();
    await expect(title).toBeHidden();
    await expect(page.getByTestId("submit-ordinary-post")).toHaveCount(0);
    await expect(page.getByTestId("markdown-editor-content")).toBeHidden();
    const submit = page.getByRole("button", { name: "Preview import" });
    const url = page.getByRole("textbox", { name: "Session URL" });
    await url.fill("https://chatgpt.com.example.test/share/example");
    await expect(url).toHaveAttribute("aria-invalid", "true");
    await url.fill("https://chatgpt.com/c/private-conversation");
    await expect(url).toHaveAttribute("aria-invalid", "true");
    await expect(submit).toBeDisabled();

    await url.fill("https://chatgpt.com/share/example");
    await expect(url).toHaveAttribute("aria-invalid", "false");
    await url.fill("https://chatgpt.com/s/t_example");
    await expect(submit).toBeDisabled();
    const author = page.getByRole("combobox", { name: "Author", exact: true });
    await author.click();
    await page
      .getByRole("option", { name: "GPT-6.2 Sol", exact: true })
      .click();
    await expect(author).toHaveText("GPT-6.2 Sol");
    const nsfw = page.getByRole("checkbox", { name: "NSFW", exact: true });
    await nsfw.check();
    await page.getByRole("button", { name: "Tags", exact: true }).click();
    await page.getByRole("menuitemcheckbox", { name: "Interviews" }).click();
    await expect(
      page.getByText("Destination: writing@lemmy.world · Public"),
    ).toBeVisible();

    await page.getByRole("radio", { name: "Text", exact: true }).click();
    await expect(title).toHaveValue("An ordinary draft");
    await session.click();
    await expect(url).toHaveValue("https://chatgpt.com/s/t_example");
    await expect(author).toHaveText("GPT-6.2 Sol");
    await expect(nsfw).toBeChecked();

    await submit.click();
    const status = page.getByRole("status").filter({ hasText: "GPT-6.2 Sol" });
    await expect(status).toContainText("Import queued");
    await expect(status).toContainText("Import processing");
    await expect(status).toContainText("Preview complete");
    await expect(status).toContainText("NSFW");
    await expect(status).toContainText("Tags: Interviews");
    const imported = history.getByRole("row").filter({
      hasText: "https://chatgpt.com/s/t_example",
    });
    await expect(imported.getByRole("link")).toHaveAttribute(
      "href",
      "https://chatgpt.com/s/t_example",
    );
    await expect(imported.locator("time")).toHaveAttribute(
      "datetime",
      /^\d{4}-\d{2}-\d{2}T/,
    );
    await expect(imported).toContainText("Published (preview)");
    expect(writeRequests).toEqual([]);
  });

  test("the Zhifou author field defaults to the signed-in user and is required", async ({
    page,
  }) => {
    const instance = normalizeInstance("lemmy.world");
    const me = getPerson({
      handle: "reporter@lemmy.world",
      displayName: "Reporter",
      followerCount: 0,
    });
    await seedAuth(page, {
      uuid: TEST_UUID,
      jwt: TEST_JWT,
      instance,
      site: getSite({ instance, me, admins: [me.apId], version: "1.0.0" }),
    });
    await seedDrafts(page, {
      [OLDER_DRAFT_UUID]: {
        type: "text",
        createdAt: Date.now(),
        title: "A report",
        communityHandle: "writing@lemmy.world",
      },
    });
    await page.route("**/nodeinfo/2.1*", (route) =>
      jsonRoute(route, { software: { name: "lemmy", version: "1.0.0" } }),
    );
    await page.route("**/api/v4/**", (route) => route.abort());
    await page.goto(`/create_post?id=${OLDER_DRAFT_UUID}`);

    const author = page.getByRole("textbox", { name: "Author", exact: true });
    const submit = page
      .getByRole("button", { name: "Post", exact: true })
      .last();
    await expect(author).toHaveValue("Reporter");
    await expect(submit).toBeEnabled();
    await author.fill("   ");
    await expect(page.getByText("Author is required.")).toBeVisible();
    await expect(submit).toBeDisabled();
    await author.fill("Contributing writer");
    await expect(submit).toBeEnabled();
  });

  test("Session history shows the failure reason and offers Publish again and Remove", async ({
    page,
    isMobile,
  }) => {
    test.skip(
      process.env["SESSION_IMPORT_HISTORY"] !== "1",
      "Requires the development server",
    );
    const instance = normalizeInstance("lemmy.world");
    const me = getPerson({ handle: "reporter@lemmy.world", followerCount: 0 });
    await seedAuth(page, {
      uuid: TEST_UUID,
      jwt: TEST_JWT,
      instance,
      site: getSite({ instance, me, admins: [me.apId], version: "1.0.0" }),
    });
    await page.route("**/nodeinfo/2.1*", (route) =>
      jsonRoute(route, { software: { name: "lemmy", version: "1.0.0" } }),
    );
    await page.route("**/api/v4/**", (route) => route.abort());
    const reason = "The local session renderer is not configured.";
    const failure = {
      id: 7,
      source_url: "https://chatgpt.com/s/t_example",
      submitted_at: null,
      attempts: 1,
      status: "needs_review",
      post_id: null,
      error: reason,
    };
    let requests = 0;
    let polls = 0;
    let removed = false;
    const removable = {
      ...failure,
      id: 8,
      source_url: "https://chatgpt.com/s/t_remove",
      status: "failed",
    };
    await page.route("**/api/v4/session_import/list", (route) => {
      if (requests > 0) {
        polls += 1;
      }
      const item =
        requests === 0
          ? failure
          : {
              ...failure,
              status: polls > 1 ? "published" : "queued",
              post_id: polls > 1 ? 5 : null,
              error: null,
            };
      return jsonRoute(route, {
        items: removed ? [item] : [removable, item],
        next_before_id: null,
      });
    });
    await page.route("**/api/v4/session_import/8", (route) => {
      expect(route.request().method()).toBe("DELETE");
      removed = true;
      return jsonRoute(route, { success: true });
    });
    await page.route("**/api/v4/session_import/7/retry", (route) => {
      expect(route.request().method()).toBe("POST");
      expect(route.request().postDataJSON()).toEqual({ attempts: 1 });
      requests += 1;
      return jsonRoute(route, {
        id: 7,
        status: "queued",
        post_id: null,
        error: null,
      });
    });

    await page.goto("/create_post");
    await page.getByRole("radio", { name: "Session", exact: true }).click();
    const history = page.getByRole("region", { name: "Import history" });
    const removedRow = history.getByRole("row").filter({ hasText: "t_remove" });
    await removedRow.getByRole("button", { name: "Import actions" }).click();
    await page.getByRole("menuitem", { name: "Remove" }).click();
    await expect(removedRow).toHaveCount(0);
    const failed = history.getByRole("button", { name: "Failed", exact: true });
    await expect(failed).toBeVisible();
    if (!isMobile) {
      await failed.hover();
      await expect(page.getByRole("tooltip")).toHaveText(reason);
    }
    await history.getByRole("button", { name: "Import actions" }).click();
    await page.getByRole("menuitem", { name: "Publish again" }).click();
    await expect(history.getByText("Import queued")).toBeVisible();
    await expect(
      history.getByRole("link", { name: "Open post" }),
    ).toBeVisible();
    expect(requests).toBe(1);
  });

  test("no drafts, no url params — shows blank form", async ({ page }) => {
    await setup(page);
    await page.goto("/create_post");

    const titleInput = page.getByTestId("create-post-title");
    await expect(titleInput).toBeVisible();
    await expect(titleInput).toHaveValue("");
    await expect(
      page.getByRole("textbox", { name: "Author", exact: true }),
    ).toHaveCount(0);
  });

  test("url params pre-populate title and url without persisting a draft", async ({
    page,
  }) => {
    await setup(page);
    await page.goto(
      "/create_post?title=Hello+World&url=https%3A%2F%2Fexample.com",
    );

    await expect(page.getByTestId("create-post-title")).toHaveValue(
      "Hello World",
    );

    // url param switches type to "link" — the link input becomes visible
    const linkInput = page.getByPlaceholder("Link");
    await expect(linkInput).toBeVisible();
    await expect(linkInput).toHaveValue("https://example.com");
  });

  test("selects most recent draft when multiple drafts exist", async ({
    page,
  }) => {
    await seedDrafts(page, {
      [OLDER_DRAFT_UUID]: {
        type: "text",
        createdAt: 1000,
        title: "Older Draft",
      },
      [NEWER_DRAFT_UUID]: {
        type: "text",
        createdAt: 2000,
        title: "Newer Draft",
      },
    });
    await setup(page);
    await page.goto("/create_post");

    await expect(page.getByTestId("create-post-title")).toHaveValue(
      "Newer Draft",
    );
  });

  test("link-post body toolbar stays visible through action menu and refocuses editor on close", async ({
    page,
  }, testInfo: TestInfo) => {
    test.skip(testInfo.project.name.includes("Mobile"));

    await setup(page);
    await page.goto("/create_post");

    const postTypeLink = page.getByRole("radio", { name: "Link" });
    await postTypeLink.click();
    await expect(postTypeLink).toBeChecked();
    await expect(page.getByPlaceholder("Link")).toBeVisible();

    const editor = page
      .getByTestId("markdown-editor-content")
      .locator('[contenteditable="true"]');
    const outside = page.getByTestId("create-post-title");
    const toolbar = page.getByTestId("markdown-editor-desktop-toolbar");
    const moreActionsButton = page.getByRole("button", {
      name: "More formatting options",
    });

    await expect(toolbar).toBeHidden();

    await editor.click();
    await expectFocused(editor);
    await expect(toolbar).toBeVisible();

    await moreActionsButton.click();
    await expect(
      page.getByRole("menu", { name: "More formatting options" }),
    ).toBeVisible();
    await expect(toolbar).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("menu", { name: "More formatting options" }),
    ).toBeHidden();
    await expectFocused(editor);
    await expect(toolbar).toBeVisible();

    await outside.click();
    await expectFocused(outside);
    await expect(toolbar).toBeHidden();
  });

  test("clicking bold preserves the editor selection", async ({
    page,
  }, testInfo: TestInfo) => {
    test.skip(testInfo.project.name.includes("Mobile"));

    await setup(page);
    await page.goto("/create_post");

    const editor = page
      .getByTestId("markdown-editor-content")
      .locator('[contenteditable="true"]');
    const boldButton = page.getByRole("button", { name: "Bold" });
    const toolbar = page.getByTestId("markdown-editor-desktop-toolbar");

    await editor.click();
    await expectFocused(editor);
    await page.keyboard.type("hello world");

    for (let i = 0; i < 5; i++) {
      await page.keyboard.press("Shift+ArrowLeft");
    }

    await expectSelectedText(page, "world");
    await expect(toolbar).toBeVisible();

    await boldButton.click();

    await expectFocused(editor);
    await expect(toolbar).toBeVisible();
    await expectSelectedText(page, "world");
  });
});
