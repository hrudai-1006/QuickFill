import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const distDir = path.resolve(__dirname, "../dist");

describe("dist/ MV3 build integrity", () => {
  it("contains valid manifest.json with required MV3 fields, permissions, and strict CSP", () => {
    const manifestPath = path.join(distDir, "manifest.json");
    expect(fs.existsSync(manifestPath)).toBe(true);

    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
      manifest_version: number;
      name: string;
      permissions: string[];
      options_page: string;
      action: { default_popup: string };
      background: { service_worker: string };
      content_scripts: Array<{ matches: string[]; all_frames: boolean; js: string[] }>;
      commands: Record<string, { suggested_key?: { default?: string } }>;
      content_security_policy: { extension_pages: string };
      icons: Record<string, string>;
    };

    expect(manifest.manifest_version).toBe(3);
    expect(manifest.name).toBe("QuickFill");
    expect(manifest.permissions).toEqual(["storage", "activeTab", "scripting"]);
    expect(manifest.content_scripts[0]).toMatchObject({
      matches: ["<all_urls>"],
      all_frames: true,
      js: ["content.js"]
    });
    expect(manifest.background.service_worker).toBe("background.js");
    expect(manifest.commands["fill-now"]?.suggested_key?.default).toBe("Alt+Shift+F");
    expect(manifest.content_security_policy.extension_pages).toContain("script-src 'self'");
    expect(manifest.content_security_policy.extension_pages).toContain("connect-src 'none'");

    // All declared entry files & icons exist in dist/
    expect(fs.existsSync(path.join(distDir, manifest.options_page))).toBe(true);
    expect(fs.existsSync(path.join(distDir, manifest.action.default_popup))).toBe(true);
    expect(fs.existsSync(path.join(distDir, manifest.background.service_worker))).toBe(true);
    expect(fs.existsSync(path.join(distDir, manifest.content_scripts[0]!.js[0]!))).toBe(true);
    for (const iconRel of Object.values(manifest.icons)) {
      const iconBuf = fs.readFileSync(path.join(distDir, iconRel));
      // PNG magic bytes
      expect(iconBuf.subarray(0, 4).toString("hex")).toBe("89504e47");
    }
  });

  it("HTML entry points reference valid relative assets with zero inline scripts or external links", () => {
    for (const relHtml of ["options/index.html", "popup/index.html"]) {
      const htmlPath = path.join(distDir, relHtml);
      const html = fs.readFileSync(htmlPath, "utf8");
      expect(html).not.toMatch(/https?:\/\//i);
      expect(html).not.toMatch(/<style[\s>]/i);

      const assetMatches = Array.from(html.matchAll(/(?:src|href)="([^"]+)"/g));
      expect(assetMatches.length).toBeGreaterThan(0);
      for (const m of assetMatches) {
        const assetPath = path.resolve(path.dirname(htmlPath), m[1]!);
        expect(fs.existsSync(assetPath)).toBe(true);
      }
    }
  });

  it("builds content.js and background.js as self-contained IIFEs without network calls or chrome.storage.sync", () => {
    for (const file of ["content.js", "background.js"]) {
      const code = fs.readFileSync(path.join(distDir, file), "utf8");
      expect(code.trim().startsWith("import ")).toBe(false);
      expect(code).not.toMatch(/storage\.sync/);
      expect(code).not.toMatch(/\bfetch\(/);
      expect(code).not.toMatch(/XMLHttpRequest/);
      expect(code).not.toMatch(/\.submit\(/);
      expect(code).not.toMatch(/\.requestSubmit\(/);
    }
  });
});
