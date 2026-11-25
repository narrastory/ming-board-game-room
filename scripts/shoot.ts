import { chromium } from "playwright-core";
const out = process.argv[2] ?? "shots/codex";
const browser = await chromium.launch({ executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe" });
for (const [name, w, h] of [["desk", 1440, 900], ["phone", 390, 844]] as const) {
  const page = await browser.newPage({ viewport: { width: w, height: h }, locale: "zh-CN" });
  page.on("pageerror", (e) => console.log("pageerror:", e.message));
  for (const route of ["", "ai", "analysis", "pvp", "learn"]) {
    await page.goto(`http://localhost:4173/#/${route}`);
    await page.waitForTimeout(route === "analysis" ? 6000 : 2500);
    await page.screenshot({ path: `${out}/${name}-${route || "home"}.png`, fullPage: name === "phone" });
  }
  await page.close();
}
await browser.close();
