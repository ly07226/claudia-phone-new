import { test, expect } from "@playwright/test";
async function open(page: any) {
  await page.goto("/");
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page
    .getByRole("button", { name: "世界书 / Lorebook", exact: true })
    .click();
}

test("新建默认全局：newBook global 为 true，日常与世界对话都直接可用", async ({
  page,
}) => {
  await page.goto("/");
  const r = await page.evaluate(async () => {
    const { newBook } = await import("/src/loreTypes.ts");
    const { selectWorldBooks } = await import("/src/worldBookScope.ts");
    const b = newBook();
    return {
      global: b.global,
      worldIds: b.worldIds,
      daily: selectWorldBooks([b], { mode: "daily" }).selected.length,
      world: selectWorldBooks([b], { mode: "world", worldId: "w1" }).selected
        .length,
    };
  });
  expect(r.global).toBe(true);
  expect(r.worldIds).toEqual([]);
  expect(r.daily).toBe(1);
  expect(r.world).toBe(1);
});

test("导入保留范围：自带 global/worldIds 保留，无范围默认全局，非法值按缺省", async ({
  page,
}) => {
  await page.goto("/");
  const r = await page.evaluate(async () => {
    const { db } = await import("/src/store.ts");
    const { parseLorebook, importLorebook, exportLorebook } =
      await import("/src/loreImport.ts");
    const entry = {
      title: "t",
      content: "hello",
      primaryKeys: [],
      secondaryKeys: [],
      enabled: true,
      constant: true,
    };
    const native = (scope: any) =>
      JSON.stringify({
        format: "claudia-phone-lorebook",
        version: 1,
        lorebook: { name: "b", description: "", enabled: true, ...scope },
        entries: [entry],
      });
    const scoped = parseLorebook(
      native({ global: false, worldIds: ["w1", "w1", " w2 "] }),
    );
    const noscope = parseLorebook(native({}));
    const badscope = parseLorebook(native({ global: "yes", worldIds: "w1" }));
    const st = parseLorebook(
      JSON.stringify({
        name: "st",
        entries: { 0: { uid: 0, key: ["k"], content: "c" } },
      }),
    );
    const imported = await importLorebook(scoped);
    const rows = await db.loreEntries
      .where("lorebookId")
      .equals(imported.id)
      .toArray();
    const doc = exportLorebook(imported, rows);
    const reparsed = parseLorebook(doc);
    const pick = (b: any) => ({ g: b.global, w: b.worldIds });
    return {
      scoped: pick(scoped.book),
      noscope: pick(noscope.book),
      bad: pick(badscope.book),
      st: pick(st.book),
      imported: pick(imported),
      reparsed: pick(reparsed.book),
    };
  });
  expect(r.scoped).toEqual({ g: false, w: ["w1", "w2"] });
  expect(r.noscope).toEqual({ g: true, w: [] });
  expect(r.bad).toEqual({ g: true, w: [] });
  expect(r.st).toEqual({ g: true, w: [] });
  expect(r.imported).toEqual({ g: false, w: ["w1", "w2"] });
  expect(r.reparsed).toEqual({ g: false, w: ["w1", "w2"] });
});

test("选书范围：全局进日常与世界，世界书只进自己的世界，无范围的书哪儿都不进", async ({
  page,
}) => {
  await page.goto("/");
  const r = await page.evaluate(async () => {
    const { newBook } = await import("/src/loreTypes.ts");
    const { selectWorldBooks } = await import("/src/worldBookScope.ts");
    const global = { ...newBook(), id: "g", global: true };
    const wa = { ...newBook(), id: "a", global: false, worldIds: ["a"] };
    const wb = { ...newBook(), id: "b", global: false, worldIds: ["b"] };
    const none = { ...newBook(), id: "n", global: false, worldIds: [] };
    const books = [global, wa, wb, none];
    const ids = (s: any) => s.selected.map((b: any) => b.id);
    const skipped = (s: any) =>
      s.skipped.map((x: any) => `${x.lorebookId}:${x.reason}`);
    return {
      daily: ids(selectWorldBooks(books, { mode: "daily" })),
      worldA: ids(selectWorldBooks(books, { mode: "world", worldId: "a" })),
      worldB: ids(selectWorldBooks(books, { mode: "world", worldId: "b" })),
      dailySkipped: skipped(selectWorldBooks(books, { mode: "daily" })),
    };
  });
  expect(r.daily).toEqual(["g"]);
  expect(r.worldA).toEqual(["g", "a"]);
  expect(r.worldB).toEqual(["g", "b"]);
  expect(r.dailySkipped).toContain("n:out-of-scope");
});

test("存量迁移：无范围的书一次修成全局，幂等，不动已有范围、开关与条目", async ({
  page,
}) => {
  await page.goto("/");
  const r = await page.evaluate(async () => {
    const { db } = await import("/src/store.ts");
    const { newBook, newEntry } = await import("/src/loreTypes.ts");
    const { migrateLorebookScopes } = await import("/src/loreEngine.ts");
    const scopeless = {
      ...newBook(),
      id: "s",
      global: false,
      worldIds: [],
      enabled: true,
    };
    const scoped = {
      ...newBook(),
      id: "w",
      global: false,
      worldIds: ["a"],
      enabled: true,
    };
    const glob = { ...newBook(), id: "g", global: true, worldIds: [], enabled: true };
    const off = {
      ...newBook(),
      id: "o",
      global: false,
      worldIds: [],
      enabled: false,
    };
    await db.lorebooks.bulkPut([scopeless, scoped, glob, off]);
    await db.loreEntries.bulkPut([
      { ...newEntry("s"), id: "e1", content: "x", enabled: false },
      { ...newEntry("w"), id: "e2", content: "y", enabled: true },
    ]);
    const first = await migrateLorebookScopes();
    const books1 = (await db.lorebooks.toArray()).map((b: any) => ({
      id: b.id,
      g: b.global,
      w: b.worldIds,
      e: b.enabled,
    }));
    const entries1 = (await db.loreEntries.toArray()).map((e: any) => ({
      id: e.id,
      en: e.enabled,
    }));
    const second = await migrateLorebookScopes();
    return { first, second, books: books1, entries: entries1 };
  });
  expect(r.first).toBe(2);
  expect(r.second).toBe(0);
  expect(r.books.find((b) => b.id === "s")).toEqual({
    id: "s",
    g: true,
    w: [],
    e: true,
  });
  expect(r.books.find((b) => b.id === "o")).toEqual({
    id: "o",
    g: true,
    w: [],
    e: false,
  });
  expect(r.books.find((b) => b.id === "w")).toEqual({
    id: "w",
    g: false,
    w: ["a"],
    e: true,
  });
  expect(r.books.find((b) => b.id === "g")).toEqual({
    id: "g",
    g: true,
    w: [],
    e: true,
  });
  expect(r.entries).toEqual([
    { id: "e1", en: false },
    { id: "e2", en: true },
  ]);
});

test("聊天加载时迁移生效：无范围常驻书在日常对话里注入", async ({
  page,
}) => {
  await page.goto("/");
  const r = await page.evaluate(async () => {
    const { db } = await import("/src/store.ts");
    const { getConversation } = await import("/src/chatService.ts");
    const { buildContext } = await import("/src/chatContext.ts");
    const { newBook, newEntry } = await import("/src/loreTypes.ts");
    await db.characters.bulkPut([{ id: "c1", name: "one", persona: "base" }]);
    const scopeless = {
      ...newBook(),
      id: "s",
      global: false,
      worldIds: [],
      enabled: true,
    };
    await db.lorebooks.bulkPut([scopeless]);
    await db.loreEntries.bulkPut([
      { ...newEntry("s"), id: "e", constant: true, content: "SCOPELESS_RULE" },
    ]);
    const c = await getConversation("c1");
    await db.messages.bulkPut([
      { id: "u", conversationId: c.id, role: "user", content: "你好", createdAt: 1 },
    ]);
    const ctx = await buildContext(c);
    const book = (await db.lorebooks.get("s"))!;
    return {
      system: ctx
        .filter((m) => m.role === "system")
        .map((m) => m.content)
        .join("\n"),
      global: book.global,
    };
  });
  expect(r.system).toContain("SCOPELESS_RULE");
  expect(r.global).toBe(true);
});

test("编辑器范围控件：新建默认全局，关掉全局可选世界，保存后范围文字跟着变", async ({
  page,
}) => {
  await page.goto("/");
  await page.evaluate(async () => {
    const { db } = await import("/src/store.ts");
    await db.worlds.bulkPut([
      { id: "w1", name: "晨光大陆", description: "", createdAt: 1 },
      { id: "w2", name: "深海", description: "", createdAt: 2 },
    ]);
  });
  await page
    .getByRole("button", { name: "桌面第2页", exact: true })
    .click();
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page
    .getByRole("button", { name: "世界书 / Lorebook", exact: true })
    .click();
  await page
    .getByRole("button", { name: "新建世界书", exact: true })
    .click();
  await page.getByLabel("世界书名称", { exact: true }).fill("范围测试书");
  const globalBox = page.getByLabel("全局世界书");
  await expect(globalBox).toBeChecked();
  await globalBox.uncheck();
  await page.getByLabel("晨光大陆", { exact: true }).check();
  await page
    .getByRole("button", { name: "保存世界书", exact: true })
    .click();
  const saved = await page.evaluate(async () => {
    const { db } = await import("/src/store.ts");
    const b = (await db.lorebooks.toArray())[0];
    return { global: b.global, worldIds: b.worldIds };
  });
  expect(saved).toEqual({ global: false, worldIds: ["w1"] });
  await page
    .getByRole("button", { name: "展开世界书 范围测试书", exact: true })
    .click();
  await expect(page.locator(".lore-book-body")).toContainText(
    "仅限世界：晨光大陆",
  );
});
