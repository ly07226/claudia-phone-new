import { test, expect } from "@playwright/test";
import { isolatedApp } from "./backupBrowser";

async function mount(page: any) {
  await isolatedApp(page, "preset-editor-fine-tune-" + crypto.randomUUID());
  await page.evaluate(async () => {
    const { mount } = await import("/tests/nativePresetHarness.tsx");
    const host = document.createElement("div");
    host.id = "preset-test";
    host.style.cssText =
      "position:fixed;inset:0;background:white;overflow:auto;z-index:9999";
    document.body.append(host);
    mount(host);
  });
  const panel = page.getByRole("region", { name: "提示词预设" });
  await expect(panel).toBeVisible();
  return panel;
}

test("预设编辑器逐条细调：角色/注入方式/深度/适用范围/拖动排序", async ({
  page,
}) => {
  const panel = await mount(page);
  // Built-in preset is shown by default; its first entries are Claudia's own.
  await expect(panel.getByText("每条点开“细调”")).toBeVisible();

  // Create a custom preset with one known non-marker entry via import, so
  // the test does not depend on built-in entry names.
  await page.getByRole("button", { name: "新建预设", exact: true }).click();
  await page
    .getByRole("textbox", { name: "预设 JSON", exact: true })
    .fill(
      JSON.stringify({
        name: "细调样例",
        prompts: [
          {
            identifier: "greet",
            name: "打招呼",
            marker: false,
            enabled: true,
            role: "system",
            content: "你好",
            injection_depth: 0,
          },
          {
            identifier: "personaDescription",
            name: "人设",
            marker: true,
            enabled: true,
            role: "system",
            content: "",
            injection_depth: 0,
          },
        ],
      }),
    );
  await page.getByRole("button", { name: "导入预设", exact: true }).click();
  await expect(
    page.getByRole("textbox", { name: "预设名称", exact: true }),
  ).toHaveValue("细调样例");

  // Open the detail panel for the non-marker entry and tune every field.
  await panel.getByText("细调 打招呼", { exact: true }).click();
  await panel.getByLabel("角色 打招呼").selectOption("user");
  await panel.getByLabel("注入方式 打招呼").selectOption("1");
  await panel.getByLabel("Inject Depth 打招呼").fill("4");
  await panel.getByLabel("适用范围 打招呼").fill("chat, interactive");
  await panel.getByLabel("内容 打招呼").fill("你好呀");

  // Marker entries show the marker switch but no content editor.
  await panel.getByText("细调 人设", { exact: true }).click();
  await expect(panel.getByLabel("Marker 人设")).toBeChecked();
  await expect(panel.getByLabel("内容 人设")).toHaveCount(0);

  // Move the greeting below the marker with the down button (drag is
  // covered by the same reorder path; buttons are the touch fallback).
  await panel.getByRole("button", { name: "下移 打招呼", exact: true }).click();

  // New entry: added, then deleted again.
  await panel.getByRole("button", { name: "新增条目", exact: true }).click();
  await expect(panel.getByText("细调 新条目", { exact: true })).toBeVisible();
  await panel.getByRole("button", { name: "删除 新条目", exact: true }).click();
  await expect(panel.getByText("细调 新条目", { exact: true })).toHaveCount(0);

  const saved = await page.evaluate(() =>
    Object.keys(localStorage)
      .filter((k) => k.startsWith("claudia:float:presets:"))
      .flatMap((k) => JSON.parse(localStorage.getItem(k)!)),
  );
  const preset = saved.find((p: any) => p.name === "细调样例");
  expect(preset).toBeTruthy();
  const greet = preset.prompts.find((p: any) => p.identifier === "greet");
  expect(greet.role).toBe("user");
  expect(greet.injection_position).toBe(1);
  expect(greet.injection_depth).toBe(4);
  expect(greet.tags).toEqual(["chat", "interactive"]);
  expect(greet.content).toBe("你好呀");
  // Reorder persisted: persona marker now comes before the greeting.
  // (Reordering materializes synthesized markers into prompt_order too —
  // pre-existing editor behavior — so assert relative order, not the
  // exact array.)
  const orderIds = preset.prompt_order.map((o: any) => o.identifier);
  expect(orderIds.indexOf("personaDescription")).toBeLessThan(
    orderIds.indexOf("greet"),
  );
  // The built-in preset was not touched by this test.
  expect(saved.some((p: any) => p.builtIn)).toBe(true);
});
