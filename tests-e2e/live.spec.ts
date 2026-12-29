import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import net from "node:net";
import { expect, test } from "@playwright/test";

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("Port allocation failed"));
        return;
      }
      const p = addr.port;
      srv.close((err) => (err ? reject(err) : resolve(p)));
    });
  });
}

async function waitForWrangler(baseUrl: string, timeoutMs = 30_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${baseUrl}/api/config/status`);
      if (res.ok) return;
    } catch {
      // Retry until ready
    }
    await new Promise((r) => setTimeout(r, 350));
  }
  throw new Error(`wrangler dev not ready within ${timeoutMs}ms`);
}

function killTree(child: ChildProcess | null) {
  if (!child?.pid) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
      stdio: "ignore"
    });
  } else {
    child.kill("SIGKILL");
  }
}

test.describe("live simulator keyboard and dispatch flow", () => {
  let wrangler: ChildProcess | null = null;
  let persistDir = "";
  let baseUrl = "";

  test.beforeAll(async () => {
    const npxCmd = process.platform === "win32" ? "npx.cmd" : "npx";
    const build = spawnSync(npxCmd, ["vite", "build"], {
      stdio: "inherit",
      shell: process.platform === "win32"
    });
    expect(build.status).toBe(0);

    persistDir = mkdtempSync(join(tmpdir(), "htl-pw-"));
    const isolatedEnvPath = join(persistDir, "isolated.env");
    writeFileSync(
      isolatedEnvPath,
      [
        "TWILIO_ACCOUNT_SID=",
        "TWILIO_AUTH_TOKEN=",
        "TWILIO_PHONE_NUMBER=",
        "TWILIO_TWIML_APP_SID=",
        "TWILIO_API_KEY_SID=",
        "TWILIO_API_KEY_SECRET=",
        "GROQ_API_KEY=",
        "GEMINI_API_KEY=",
        "JUDGE_ACCESS_CODE=",
        "CALLER_HASH_SALT=",
        "OUTBOUND_ENABLED=false",
        "KILL_SWITCH=false"
      ].join("\n")
    );
    const port = await getFreePort();
    baseUrl = `http://127.0.0.1:${port}`;
    wrangler = spawn(
      npxCmd,
      [
        "wrangler",
        "dev",
        "--ip",
        "127.0.0.1",
        "--port",
        String(port),
        "--persist-to",
        persistDir,
        "--env-file",
        isolatedEnvPath
      ],
      {
        stdio: ["ignore", "pipe", "pipe"],
        shell: process.platform === "win32"
      }
    );
    await waitForWrangler(baseUrl);
  });

  test.afterAll(() => {
    killTree(wrangler);
    if (persistDir) {
      rmSync(persistDir, { recursive: true, force: true });
    }
  });

  test("Space answers, Space cuts in with [data-mark=cut], 1 dispatches, and typing 1 in directive does not", async ({
    page
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(baseUrl, { waitUntil: "networkidle" });
    await page.waitForSelector('[data-link="linked"]');

    // Press Space in IDLE -> Answer line -> waits for active caller opening row
    await page.keyboard.press("Space");
    await page.waitForSelector('[data-row="caller"]', { timeout: 8000 });

    // Wait briefly so caller speech timer/state is live, then Space -> Cut in
    await page.waitForTimeout(350);
    await page.keyboard.press("Space");
    await page.waitForSelector('[data-mark="cut"]', { timeout: 3000 });

    // Typing "1" inside focused input must NOT dispatch unit
    const input = page.locator("#directive-line-input");
    await input.focus();
    await page.keyboard.type("1");
    await expect(
      page.locator('[data-unit="E-14"][data-state="standby"]')
    ).toBeVisible();
    await page.keyboard.press("Escape");

    // Pressing "1" outside input dispatches E-14 into held state (location unverified)
    await page.keyboard.press("1");
    await expect(
      page.locator('[data-unit="E-14"][data-state="held"]')
    ).toBeVisible({ timeout: 5000 });
  });

  test("line choice and answering wait until the board is linked", async ({ page }) => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/api/session", async (route) => {
      await held;
      await route.continue();
    });
    await page.goto(baseUrl, { waitUntil: "domcontentloaded" });

    const bridge = page.getByRole("radio", { name: /Disabled vehicle/ });
    await expect(bridge).toBeDisabled();
    await expect(page.locator("[data-answer-line]")).toBeDisabled();
    await page.keyboard.press("Space");
    await expect(bridge).toBeVisible();

    release();
    await bridge.click();
    await expect(bridge).toBeChecked();
    await page.keyboard.press("Space");
    await expect(page.locator('[data-row="caller"]').first()).toContainText(
      "hydroplaned"
    );
  });

  test("the chosen caller answers even before the board confirms the choice", async ({
    page
  }) => {
    await page.routeWebSocket(/\/ws\/board/, (socket) => {
      const server = socket.connectToServer();
      socket.onMessage((message) => {
        setTimeout(() => server.send(message), 1_000);
      });
    });
    await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
    await page.getByRole("radio", { name: /Missing child/ }).click();
    await page.keyboard.press("Space");
    await expect(page.locator('[data-row="caller"]').first()).toContainText(
      "grandson"
    );
  });

  for (const width of [1366, 390]) {
    test(`browser call shows its notice beside the start button at ${width}px`, async ({
      page
    }) => {
      await page.route("**/api/config/status", async (route) => {
        const response = await route.fetch();
        const config = await response.json();
        await route.fulfill({
          response,
          json: { ...config, webrtcConfigured: true }
        });
      });
      await page.setViewportSize({ width, height: 844 });
      await page.goto(baseUrl, { waitUntil: "networkidle" });
      await page.getByRole("tab", { name: "Browser call" }).click();

      const start = page.getByRole("button", { name: "Start browser call" });
      await expect(start).toBeVisible();
      await expect(start).toHaveAccessibleDescription(
        /AI caller, not 911.*turned into text.*means you agree/
      );
      const notice = page.locator("#webrtc-call-notice");
      await expect(notice).toBeVisible();
      const noticeBox = await notice.boundingBox();
      const startBox = await start.boundingBox();
      expect(noticeBox!.y + noticeBox!.height).toBeLessThanOrEqual(startBox!.y);
      expect(startBox!.y - (noticeBox!.y + noticeBox!.height)).toBeLessThan(32);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth
        )
      ).toBe(true);
    });
  }
});
