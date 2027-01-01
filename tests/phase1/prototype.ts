import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, type Page, test } from "@playwright/test";
import { deniedInvites, viewports } from "./fixtures.js";

const channel = process.env.QA_CHANNEL;
if (channel && channel !== "chrome" && channel !== "msedge")
  throw Error("仅支持本机 Chrome 或 Edge");
test.use({
  ...(channel ? { channel } : {}),
  reducedMotion: "reduce",
  serviceWorkers: "block",
  trace: "off",
  video: "off",
  screenshot: "off",
});
test.beforeAll(async ({ browser }) =>
  console.log("浏览器", channel ?? browser.browserType().name(), browser.version()),
);
const prototype = pathToFileURL(resolve("docs/design/d/index.html")).href;

async function useControl(page: Page, action: string, touch: boolean) {
  const control = page.locator(`[data-a="${action}"]:visible`).first();
  await control.scrollIntoViewIfNeeded();
  if (touch) {
    const box = await control.boundingBox();
    expect(box && box.width >= 40 && box.height >= 40).toBeTruthy();
    await control.tap();
  } else {
    for (let i = 0; i < 12; i++) {
      if (await control.evaluate((el) => el === document.activeElement)) break;
      await page.keyboard.press("Tab");
    }
    await expect(control).toBeFocused();
    await page.keyboard.press("Enter");
  }
}
async function layout(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  );
}
for (const [width, height] of viewports) {
  const touch = width < 1000;
  test.describe(`D 原型 ${width}×${height}`, () => {
    test.use({ viewport: { width, height }, hasTouch: touch, isMobile: touch });
    test("五种无证邀请的登录、失败重试、返回焦点与长昵称", async ({ page, browserName }) => {
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.name));
      await page.route(/^https?:/, (route) => route.abort());
      const inset = touch && browserName === "chromium";
      if (inset) {
        const cdp = await page.context().newCDPSession(page);
        await cdp.send("Emulation.setSafeAreaInsetsOverride", {
          insets: { top: 24, bottom: 20, left: 12, right: 12 },
        });
      }
      let first: { login: string; html: string; title: string } | undefined;
      for (const code of deniedInvites) {
        await page.goto(`${prototype}#invite=${code}`);
        await expect(page.getByRole("heading", { name: "接受房间邀请" })).toBeVisible();
        await layout(page);
        const login = await page.locator("body").innerText();
        await useControl(page, "deny", touch);
        await expect(page.getByRole("alert")).toContainText("未通过社区身份组验证");
        await useControl(page, "auth", touch);
        const dialog = page.getByRole("dialog");
        await expect(dialog).toContainText("邀请不可用或无权加入");
        await expect(dialog).toContainText("请联系邀请人确认访问资格并索取新链接。");
        await expect(dialog.getByRole("button")).toHaveCount(1);
        const back = dialog.getByRole("button", { name: "返回大厅" });
        await expect(back).toBeFocused();
        expect(page.url() === prototype).toBe(true);
        const current = { login, html: await dialog.innerHTML(), title: await page.title() };
        first ??= current;
        expect(current).toEqual(first);
        await layout(page);
        if (inset) {
          const rect = await back.boundingBox();
          expect(
            rect &&
              rect.x >= 12 &&
              rect.x + rect.width <= width - 12 &&
              rect.y >= 24 &&
              rect.y + rect.height <= height - 20,
          ).toBeTruthy();
        }
        if (touch) await back.tap();
        else await page.keyboard.press("Enter");
        await expect(dialog).toBeHidden();
      }
      const demo = page.locator('[data-a="demo"]');
      if (touch) await demo.tap();
      else await demo.click();
      const long = page.locator('[data-a="long"]');
      if (touch) await long.tap();
      else await long.click();
      await expect(page.locator('[data-a="profile"]').first()).toHaveAttribute(
        "aria-label",
        /白色信天翁/,
      );
      await layout(page);
      if (touch) {
        await page.setViewportSize({ width, height: height - 60 });
        await layout(page);
      }
      expect(errors).toEqual([]);
    });
  });
}
