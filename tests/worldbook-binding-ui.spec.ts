import { test, expect } from "@playwright/test";

async function open(page: any) {
  await page.goto("/");
  await expect(page.locator(".desktop")).toBeVisible();
  await page.getByRole("button", { name: "桌面第2页", exact: true }).click();
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page
    .getByRole("button", { name: "世界书 / Lorebook", exact: true })
    .click();
  await expect(
    page.getByRole("heading", {
      name: "世界书绑定：哪个角色在哪个应用里读哪几本",
    }),
  ).toBeVisible();
}

test("绑定设置 UI：全局/角色分层选书、开关、预览与落盘生效", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".desktop")).toBeVisible();
  await page.evaluate(async () => {
    const { db } = await import("/src/store.ts");
    const { newBook } = await import("/src/loreTypes.ts");
    await db.characters.bulkPut([
      { id: "c1", name: "阿一", persona: "base" },
      { id: "c2", name: "阿二", persona: "base" },
    ]);
    await db.lorebooks.bulkPut([
      { ...newBook(), id: "global", name: "通用", global: true },
      { ...newBook(), id: "bookA", name: "甲书", worldIds: ["a"] },
      { ...newBook(), id: "bookB", name: "乙书", worldIds: ["a"] },
    ]);
  });
  await open(page);

  const preview = page.locator("section[aria-label='世界书绑定设置']");
  // No layer configured yet: legacy scope rule applies.
  await preview.getByLabel("预览的角色").selectOption("c1");
  await preview.getByLabel("预览的应用").selectOption("chat");
  await expect(preview.getByText("这一层都没配书")).toBeVisible();

  // Layer 1: global defaults -> bookA wins for everyone.
  await preview
    .getByRole("group", { name: "全局默认世界书" })
    .getByRole("checkbox", { name: "甲书" })
    .check();
  await expect(preview.getByText("已保存。")).toBeVisible();
  await expect(
    preview.getByText("实际会用这几本：甲书（由全局默认决定）"),
  ).toBeVisible();

  // Layer 3: character defaults override global for c1 only.
  await preview.getByLabel("角色默认的角色").selectOption("c1");
  await preview
    .getByRole("group", { name: "角色默认世界书" })
    .getByRole("checkbox", { name: "乙书" })
    .check();
  await expect(
    preview.getByText("实际会用这几本：乙书（由角色默认决定）"),
  ).toBeVisible();

  // Character switch off: nothing injects for c1/chat.
  await preview.getByLabel("这个角色的世界书开关").selectOption("off");
  await expect(preview.getByText("世界书开关已关")).toBeVisible();

  // Persisted + read back by the selection engine.
  const stored = await page.evaluate(async () => {
    const { db } = await import("/src/store.ts");
    const { loadBindingConfig } = await import(
      "/src/worldBookBindingStorage.ts"
    );
    const { selectWorldBooks } = await import("/src/worldBookBinding.ts");
    const config = loadBindingConfig(db.name);
    const books = await db.lorebooks.toArray();
    const off = selectWorldBooks(books, {
      characterId: "c1",
      appId: "chat",
      mode: "world",
      worldId: "a",
      bindings: config,
    });
    return {
      charIds:
        config?.characterBindings.find((b) => b.characterId === "c1")
          ?.defaults.worldBookIds ?? [],
      charEnabled:
        config?.characterBindings.find((b) => b.characterId === "c1")
          ?.defaults.enableWorldBooks,
      globalIds: config?.globalDefaults.worldBookIds ?? [],
      offSelected: off.selected.length,
    };
  });
  expect(stored.globalIds).toEqual(["bookA"]);
  expect(stored.charIds).toEqual(["bookB"]);
  expect(stored.charEnabled).toBe(false);
  expect(stored.offSelected).toBe(0);

  // Reload: the UI still shows the saved binding.
  await open(page);
  const preview2 = page.locator("section[aria-label='世界书绑定设置']");
  await preview2.getByLabel("预览的角色").selectOption("c1");
  await preview2.getByLabel("预览的应用").selectOption("chat");
  await expect(preview2.getByText("世界书开关已关")).toBeVisible();
});
