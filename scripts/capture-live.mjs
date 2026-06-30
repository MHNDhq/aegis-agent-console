// Drives a full LIVE Opus-4.8 run, records video + 2x-retina screenshots, and exercises the
// new UX (intentional scroll + manual requires_action review). Run from agent-demo/:
//   node scripts/capture-live.mjs
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";

const URL = process.env.BASE || "https://aegis-agent-console.vercel.app";
const OUT = process.env.OUT || "./captures";
mkdirSync(OUT, { recursive: true });

const log = (...a) => console.log("[capture]", ...a);
const shot = async (page, name) => { await page.screenshot({ path: `${OUT}/${name}.png` }); log("shot", name); };

const browser = await chromium.launch({ channel: "chrome" });
const ctx = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: 2,
  recordVideo: { dir: OUT, size: { width: 1440, height: 900 } },
});
const page = await ctx.newPage();
page.setDefaultTimeout(220000);

try {
  await page.goto(URL, { waitUntil: "domcontentloaded" });
  await page.getByText("AEGIS", { exact: true }).first().waitFor();
  await page.waitForTimeout(1500);
  await page.waitForTimeout(600);
  await shot(page, "01_idle");

  await page.locator("button", { hasText: "Run triage" }).click();
  log("clicked Run triage");

  // mid-stream
  await page.waitForTimeout(14000);
  await shot(page, "02_streaming");

  // SCROLL-HOLD TEST: scroll up, then confirm new events do NOT yank us to the bottom
  const logDiv = page.locator("#event-log");
  await logDiv.evaluate((el) => { el.scrollTop = 150; });
  await page.waitForTimeout(8000); // more events stream in during this window
  const held = await logDiv.evaluate((el) => ({ top: Math.round(el.scrollTop), max: Math.round(el.scrollHeight - el.clientHeight) }));
  log("scroll-hold:", JSON.stringify(held), held.top < held.max - 50 ? "HELD (no auto-jump) ✓" : "JUMPED ✗");
  await shot(page, "02b_scroll_held"); // should show the '↓ latest' button + position held

  // resume following
  try { await page.locator("button", { hasText: "latest" }).click({ timeout: 4000 }); } catch {}
  await page.waitForTimeout(600);

  // PAUSE: the modal must NOT auto-open; a '⏸ Review action' button appears instead
  await page.locator("button", { hasText: "Review action" }).waitFor({ timeout: 220000 });
  await page.waitForTimeout(800);
  const modalAuto = await page.getByText("human in the loop").count();
  log("modal auto-opened on pause?", modalAuto > 0 ? "YES ✗" : "NO ✓ (waiting for click)");
  await shot(page, "03_paused_no_modal");

  // open the modal on cue
  await page.locator("button", { hasText: "Review action" }).click();
  await page.getByText("human in the loop").waitFor({ timeout: 10000 });
  await page.waitForTimeout(700);
  await shot(page, "03b_requires_action");

  // approve
  await page.locator("button", { hasText: "Approve" }).click();
  log("approved; waiting for completion");
  await page.locator("text=done").first().waitFor({ timeout: 220000 }).catch(() => log("no 'done' matched"));
  await page.waitForTimeout(1200);
  try { await page.locator("button", { hasText: "latest" }).click({ timeout: 2000 }); } catch {}
  await shot(page, "04_run_complete");

  // dream
  try {
    const dreamBtn = page.locator("button", { hasText: "dream consolidation" });
    await dreamBtn.waitFor({ timeout: 20000 });
    await dreamBtn.click();
    await page.getByText("insight").first().waitFor({ timeout: 60000 }).catch(() => {});
    await page.waitForTimeout(1500);
  } catch (e) { log("dream:", e.message); }
  try { await page.locator("aside").last().evaluate((el) => el.scrollTo(0, el.scrollHeight)); await page.waitForTimeout(700); } catch {}
  await shot(page, "05_dream");
  log("done");
} catch (e) {
  log("ERROR", e.message);
  await shot(page, "99_error").catch(() => {});
} finally {
  await page.waitForTimeout(800);
  await ctx.close();
  await browser.close();
}
