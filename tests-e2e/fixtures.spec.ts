import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

const FIXTURE_NAMES = [
  "idle",
  "idle-phone",
  "idle-browser",
  "active-monologue",
  "active-cut",
  "active-held",
  "active-enroute",
  "pstn-active",
  "completed-full",
  "completed-partial",
  "bridge-held",
  "bridge-enroute",
  "bridge-completed",
  "park-held",
  "park-enroute",
  "park-completed"
];

const VIEWPORTS: Array<{
  label: string;
  width: number;
  height: number;
  deviceScaleFactor: number;
}> = [
  { label: "1366x768", width: 1366, height: 768, deviceScaleFactor: 1.25 },
  { label: "1440x900", width: 1440, height: 900, deviceScaleFactor: 1 },
  { label: "1920x1080", width: 1920, height: 1080, deviceScaleFactor: 1 }
];

const CONTACT_SHEET_DIR = join(process.cwd(), "artifacts", "contact-sheet");
mkdirSync(CONTACT_SHEET_DIR, { recursive: true });

for (const vp of VIEWPORTS) {
  test.describe(`fixture layout and CAD geometry invariants @ ${vp.label}`, () => {
    test.use({
      viewport: { width: vp.width, height: vp.height },
      deviceScaleFactor: vp.deviceScaleFactor
    });

    for (const fixtureName of FIXTURE_NAMES) {
      test(`renders ${fixtureName} with zero overflow, zero collisions, and clean marks`, async ({
        page
      }) => {
        await page.goto(`/#fixtures=${fixtureName}`, {
          waitUntil: "networkidle"
        });
        await page.evaluate(() => document.fonts.ready);
        await page.waitForSelector("header");

        // Verify zero horizontal or vertical page scroll overflow
        const overflow = await page.evaluate(() => ({
          scrollHeight: document.scrollingElement?.scrollHeight ?? 0,
          innerHeight: window.innerHeight,
          scrollWidth: document.scrollingElement?.scrollWidth ?? 0,
          innerWidth: window.innerWidth
        }));
        expect(overflow.scrollHeight).toBeLessThanOrEqual(overflow.innerHeight);
        expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.innerWidth);

        // Verify all visible DOM text is >= 12px
        const tinyTexts = await page.evaluate(() => {
          const results: string[] = [];
          const walker = document.createTreeWalker(
            document.body,
            NodeFilter.SHOW_TEXT
          );
          while (walker.nextNode()) {
            const node = walker.currentNode;
            if (!node.textContent?.trim()) continue;
            const el = node.parentElement;
            if (!el) continue;
            if (el.closest("svg")) continue;
            const rect = el.getBoundingClientRect();
            if (rect.width === 0 || rect.height === 0) continue;
            const style = getComputedStyle(el);
            const size = Number.parseFloat(style.fontSize);
            if (size < 11.9) {
              results.push(`${el.tagName}:${size}:${node.textContent.trim()}`);
            }
          }
          return results;
        });
        expect(tinyTexts).toEqual([]);

        // Verify all structural hairline dividers render cleanly
        const brokenHairlines = await page.evaluate(() => {
          const broken: number[] = [];
          document.querySelectorAll("[data-hairline]").forEach((el, idx) => {
            const rect = el.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) {
              broken.push(idx);
            }
          });
          return broken;
        });
        expect(brokenHairlines).toEqual([]);

        // Ensure no [data-map-label] rectangle collides with another (4px margin),
        // and no street/landmark label touches the [data-map-obstacle="sector-circle"] ring.
        const mapCollisions = await page.evaluate(() => {
          const nodes = Array.from(
            document.querySelectorAll("[data-map-label]")
          ).map((el) => ({
            name: el.getAttribute("data-map-label") ?? "unknown",
            rect: el.getBoundingClientRect()
          }));
          const overlaps: string[] = [];
          const pad = 4;
          for (let i = 0; i < nodes.length; i++) {
            for (let j = i + 1; j < nodes.length; j++) {
              const a = nodes[i]!;
              const b = nodes[j]!;
              const sep =
                a.rect.right + pad <= b.rect.left ||
                b.rect.right + pad <= a.rect.left ||
                a.rect.bottom + pad <= b.rect.top ||
                b.rect.bottom + pad <= a.rect.top;
              if (!sep) {
                overlaps.push(`${a.name} x ${b.name}`);
              }
            }
          }
          const obstacle = document.querySelector(
            '[data-map-obstacle="sector-circle"]'
          );
          if (obstacle) {
            const obsRect = obstacle.getBoundingClientRect();
            for (const node of nodes) {
              if (
                node.name === "sector-tag" ||
                node.name.startsWith("unit-")
              ) {
                continue;
              }
              const sep =
                node.rect.right + pad <= obsRect.left ||
                obsRect.right + pad <= node.rect.left ||
                node.rect.bottom + pad <= obsRect.top ||
                obsRect.bottom + pad <= node.rect.top;
              if (!sep) {
                overlaps.push(`${node.name} x sector-circle`);
              }
            }
          }
          return overlaps;
        });
        expect(mapCollisions).toEqual([]);

        // Ensure no unintended horizontal clipping on [data-fit] (unless line-clamped with title)
        const clippedFits = await page.evaluate(() => {
          const bad: string[] = [];
          document.querySelectorAll("[data-fit]").forEach((el) => {
            const kind = el.getAttribute("data-fit") ?? "";
            const hasClampWithTitle =
              getComputedStyle(el).webkitLineClamp !== "none" &&
              Boolean(el.getAttribute("title"));
            if (hasClampWithTitle) return;
            if (el.scrollWidth > el.clientWidth + 1) {
              bad.push(`${kind}:${el.textContent}`);
            }
          });
          return bad;
        });
        expect(clippedFits).toEqual([]);

        // Verify tape mark integrity (no playhead when COMPLETED; cut mark uses voice accent #B9A6FF)
        if (fixtureName.startsWith("completed-")) {
          expect(await page.locator("[data-tape-playhead]").count()).toBe(0);
        }
        const badCutColors = await page.evaluate(() => {
          const bad: string[] = [];
          document.querySelectorAll('[data-mark="cut"]').forEach((el) => {
            const st = getComputedStyle(el);
            const expected = "rgb(185, 166, 255)";
            if (st.color !== expected && st.backgroundColor !== expected) {
              bad.push(`${el.tagName}:${st.color}:${st.backgroundColor}`);
            }
          });
          return bad;
        });
        expect(badCutColors).toEqual([]);

        // Verify at most 4 visible caution marks sharing a single active issue
        const cautionAudit = await page.evaluate(() => {
          const els = Array.from(
            document.querySelectorAll('[data-tone="caution"]')
          ).filter((el) => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
          });
          const issues = new Set<string>();
          for (const el of els) {
            issues.add(el.getAttribute("data-issue") ?? "__missing__");
          }
          return { count: els.length, issues: Array.from(issues) };
        });
        expect(cautionAudit.count).toBeLessThanOrEqual(4);
        expect(cautionAudit.issues.length).toBeLessThanOrEqual(1);
        expect(cautionAudit.issues).not.toContain("__missing__");

        // Verify ALL-key standby state on active-held
        if (fixtureName === "active-held") {
          await expect(
            page.locator('[data-unit="ALL"][data-state="standby"]')
          ).toBeVisible();
        }

        // Ensure no [data-eta] label mimics an MM:SS clock timestamp
        const badEtas = await page.evaluate(() => {
          const hits: string[] = [];
          document.querySelectorAll("[data-eta]").forEach((el) => {
            const text = (el.textContent ?? "").trim();
            if (/^\d{2}:\d{2}$/.test(text)) {
              hits.push(text);
            }
          });
          return hits;
        });
        expect(badEtas).toEqual([]);

        if (fixtureName === "pstn-active") {
          expect(await page.locator('[data-cap="textInput"]').count()).toBe(0);
          expect(await page.locator('[data-cap="manualCutIn"]').count()).toBe(0);
        }

        await page.screenshot({
          path: join(CONTACT_SHEET_DIR, `${fixtureName}_${vp.label}.png`)
        });
      });
    }
  });
}

test.describe("mobile responsive layout @ 390x844", () => {
  const MOBILE_FIXTURES = [
    "idle",
    "idle-phone",
    "idle-browser",
    "active-enroute",
    "pstn-active",
    "completed-full"
  ];

  test.use({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 1
  });

  for (const fixtureName of MOBILE_FIXTURES) {
    test(`renders ${fixtureName} cleanly on 390x844 without clipping or console errors`, async ({
      page
    }) => {
      const consoleErrors: string[] = [];
      page.on("console", (msg) => {
        if (msg.type() === "error") consoleErrors.push(msg.text());
      });
      page.on("pageerror", (err) => consoleErrors.push(err.message));

      await page.goto(`/#fixtures=${fixtureName}`, {
        waitUntil: "networkidle"
      });
      await page.evaluate(() => document.fonts.ready);
      await page.waitForSelector("header");

      const metrics = await page.evaluate(() => {
        const doc = document.scrollingElement;
        const header = document.querySelector("header");
        const desk = document.querySelector(
          '[aria-label="Voice Call-Control Desk"]'
        );
        const voiceLog = document.querySelector(
          '[aria-label="Time-coded continuous voice log"]'
        );
        const tinyTexts: string[] = [];
        const walker = document.createTreeWalker(
          document.body,
          NodeFilter.SHOW_TEXT
        );
        while (walker.nextNode()) {
          const node = walker.currentNode;
          if (!node.textContent?.trim()) continue;
          const el = node.parentElement;
          if (!el || el.closest("svg")) continue;
          const rect = el.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) continue;
          const size = Number.parseFloat(getComputedStyle(el).fontSize);
          if (size < 11.9) {
            tinyTexts.push(`${el.tagName}:${size}:${node.textContent.trim()}`);
          }
        }
        const brokenHairlines: number[] = [];
        document.querySelectorAll("[data-hairline]").forEach((el, idx) => {
          const rect = el.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) {
            brokenHairlines.push(idx);
          }
        });
        return {
          scrollWidth: doc?.scrollWidth ?? 0,
          innerWidth: window.innerWidth,
          headerScrollWidth: header?.scrollWidth ?? 0,
          headerClientWidth: header?.clientWidth ?? 0,
          deskScrollHeight: desk?.scrollHeight ?? 0,
          deskClientHeight: desk?.clientHeight ?? 0,
          voiceLogHeight: voiceLog
            ? Math.round(voiceLog.getBoundingClientRect().height)
            : null,
          tinyTexts,
          brokenHairlines
        };
      });

      expect(consoleErrors).toEqual([]);
      expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.innerWidth);
      expect(metrics.headerScrollWidth).toBeLessThanOrEqual(
        metrics.headerClientWidth + 1
      );
      expect(metrics.tinyTexts).toEqual([]);
      expect(metrics.brokenHairlines).toEqual([]);

      if (fixtureName === "active-enroute" || fixtureName === "pstn-active") {
        expect(metrics.voiceLogHeight).not.toBeNull();
        expect(metrics.voiceLogHeight ?? 0).toBeGreaterThanOrEqual(200);
        expect(metrics.deskScrollHeight).toBeLessThanOrEqual(
          metrics.deskClientHeight + 1
        );
      }

      await page.screenshot({
        path: join(CONTACT_SHEET_DIR, `${fixtureName}_390x844.png`)
      });
    });
  }
});

test.describe("prefers-reduced-motion compliance", () => {
  test.use({
    viewport: { width: 1366, height: 768 },
    deviceScaleFactor: 1.25
  });

  test("runs zero animations when reducedMotion is reduced", async ({
    browser
  }) => {
    const context = await browser.newContext({
      viewport: { width: 1366, height: 768 },
      deviceScaleFactor: 1.25,
      reducedMotion: "reduce"
    });
    const page = await context.newPage();
    await page.goto("http://127.0.0.1:4173/#fixtures=active-held", {
      waitUntil: "networkidle"
    });
    await page.waitForSelector('[data-unit="E-14"]');

    const activeAnimCount = await page.evaluate(() => {
      return document
        .getAnimations()
        .filter((a) => a.playState === "running").length;
    });
    expect(activeAnimCount).toBe(0);
    await context.close();
  });
});
