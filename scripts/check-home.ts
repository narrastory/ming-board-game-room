import { chromium } from "playwright-core";
const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({ locale: "zh-CN" });
for (const [w, h] of [[1920, 1080], [1440, 900], [1366, 768], [1280, 720], [1024, 640], [850, 770], [851, 650]]) {
  await page.setViewportSize({ width: w, height: h });
  await page.goto("http://127.0.0.1:5173/");
  await page.locator(".home .grid").waitFor();
  await page.waitForTimeout(400);
  const r = await page.evaluate(() => ({ scroll: document.documentElement.scrollHeight - innerHeight, board: Math.round(document.querySelector(".home .grid")!.getBoundingClientRect().width) }));
  console.log(`${w}x${h}: overflow ${r.scroll}px, board ${r.board}px`);
  if (w === 1440 || w === 850) await page.screenshot({ path: `shots/v3/home-${w}x${h}.png` });
}
await browser.close();
