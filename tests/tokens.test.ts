import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

function parseThemeTokens(css: string): Record<string, string> {
  const out: Record<string, string> = {};
  const regex = /--color-([a-z0-9-]+):\s*(#[0-9a-fA-F]{6})\s*;/g;
  for (const match of css.matchAll(regex)) {
    const name = match[1];
    const hex = match[2];
    if (name && hex) {
      out[name] = hex.toUpperCase();
    }
  }
  return out;
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace("#", "");
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  return [r, g, b];
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((channel) => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(aHex: string, bHex: string): number {
  const la = relativeLuminance(aHex);
  const lb = relativeLuminance(bHex);
  const light = Math.max(la, lb);
  const dark = Math.min(la, lb);
  return (light + 0.05) / (dark + 0.05);
}

function cieLightness(hex: string): number {
  const y = relativeLuminance(hex);
  return y <= 0.008856 ? y * 903.3 : 116 * Math.cbrt(y) - 16;
}

describe("Calm Dark Cockpit token WCAG contrast and L* steps", () => {
  it("meets AA contrast on ink tokens and structural separation on hairlines", () => {
    const cssPath = join(process.cwd(), "src", "client", "index.css");
    const css = readFileSync(cssPath, "utf8");
    const tokens = parseThemeTokens(css);

    const plane0 = tokens["plane-0"]!;
    const plane1 = tokens["plane-1"]!;
    const plane2 = tokens["plane-2"]!;
    const hairline = tokens["hairline"]!;
    const ink1 = tokens["ink-1"]!;
    const ink2 = tokens["ink-2"]!;
    const ink3 = tokens["ink-3"]!;

    for (const plane of [plane0, plane1, plane2]) {
      expect(contrastRatio(ink3, plane)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(ink2, plane)).toBeGreaterThanOrEqual(7.0);
      expect(contrastRatio(ink1, plane)).toBeGreaterThanOrEqual(11.0);
    }

    expect(contrastRatio(hairline, plane1)).toBeGreaterThanOrEqual(1.5);
    expect(cieLightness(hairline) - cieLightness(plane1)).toBeGreaterThanOrEqual(6);
  });
});
