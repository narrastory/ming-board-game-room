import { chromium } from "playwright-core";
const browser = await chromium.launch({ args: ["--enable-unsafe-webgpu", "--enable-features=Vulkan", "--use-angle=d3d11"], headless: process.argv[4] !== "headed", executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe" });
const page = await browser.newPage();
page.on("pageerror", (e) => console.log("pageerror:", e.message));
await page.goto(`http://localhost:4173/bench/${process.argv[3] ?? ""}?m=${process.argv[2]}`);
await page.waitForFunction(() => document.getElementById("o")?.textContent?.includes("DONE"), null, { timeout: 300000 });
console.log(await page.locator("#o").innerText());
await browser.close();
