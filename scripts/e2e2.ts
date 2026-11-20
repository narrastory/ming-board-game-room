import { chromium } from "playwright-core";
const browser = await chromium.launch({ executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe" });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
page.on("pageerror", (e) => console.log("pageerror:", e.message));
page.on("console", (m) => { if (m.type() === "error" && !m.text().includes("404")) console.log("console:", m.text().slice(0, 300)); });
await page.goto("http://localhost:4173/");
await page.getByText("引擎就绪").waitFor({ timeout: 60000 });
// Human (black) plays the first legal move each turn vs 中级 until game over.
await page.getByRole("button", { name: "中级" }).click();
const t0 = Date.now();
for (let i = 0; i < 80; i++) {
  if ((await page.locator(".status").innerText()).startsWith("终局")) break;
  const playable = page.locator(".cell.playable");
  if (await playable.count()) await playable.first().click();
  await page.waitForTimeout(150);
  await page.waitForFunction(() => !document.querySelector(".status")?.textContent?.includes("思考"), null, { timeout: 30000 });
}
console.log("game:", await page.locator(".status").innerText(), "in", Date.now() - t0, "ms");
await page.getByRole("button", { name: "分析模式" }).click();
await page.getByRole("button", { name: "全盘分析" }).click();
await page.waitForFunction(() => [...document.querySelectorAll("button")].some((b) => b.textContent === "全盘分析"), null, { timeout: 300000 });
console.log("review done in", Date.now() - t0, "ms");
await page.locator(".movelist li").nth(20).click();
await page.waitForTimeout(1500);
await page.screenshot({ path: "shots/4-review.png" });
console.log("quality tags:", await page.locator(".movelist .q").allInnerTexts().then((t) => t.join(",")));
await page.setViewportSize({ width: 390, height: 844 });
await page.waitForTimeout(500);
await page.screenshot({ path: "shots/5-mobile.png", fullPage: true });
await browser.close();
