import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const distDir = path.resolve(rootDir, "dist");
const publicIconsDir = path.resolve(rootDir, "public/icons");

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  const combined = Buffer.concat([typeBuf, data]);
  crcBuf.writeUInt32BE(crc32(combined), 0);
  return Buffer.concat([len, combined, crcBuf]);
}

function createIconPng(size) {
  const raw = Buffer.alloc(size * (1 + size * 4));
  const rCorner = size * 0.22;

  for (let y = 0; y < size; y++) {
    const rowStart = y * (1 + size * 4);
    raw[rowStart] = 0; // filter type None
    for (let x = 0; x < size; x++) {
      const px = rowStart + 1 + x * 4;
      // Rounded square mask
      const dx = Math.max(0, rCorner - x, x - (size - 1 - rCorner));
      const dy = Math.max(0, rCorner - y, y - (size - 1 - rCorner));
      const inside = dx * dx + dy * dy <= rCorner * rCorner;

      if (!inside) {
        raw[px] = 0;
        raw[px + 1] = 0;
        raw[px + 2] = 0;
        raw[px + 3] = 0;
        continue;
      }

      // Subtle emerald-to-teal gradient background
      const t = (x + y) / (2 * size);
      let r = Math.round(16 + t * 8);
      let g = Math.round(185 - t * 35);
      let b = Math.round(129 + t * 50);

      // Draw crisp stylized lightning/check bolt in center
      const nx = x / size;
      const ny = y / size;
      const inTopBolt =
        ny >= 0.2 &&
        ny <= 0.54 &&
        nx >= 0.56 - (ny - 0.2) * 0.68 &&
        nx <= 0.68 - (ny - 0.2) * 0.45;
      const inBottomBolt =
        ny >= 0.46 &&
        ny <= 0.8 &&
        nx >= 0.34 + (0.8 - ny) * 0.42 &&
        nx <= 0.46 + (0.8 - ny) * 0.68;

      if (inTopBolt || inBottomBolt) {
        r = 255;
        g = 255;
        b = 255;
      }

      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
      raw[px + 3] = 255;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = zlib.deflateSync(raw);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    makeChunk("IHDR", ihdr),
    makeChunk("IDAT", compressed),
    makeChunk("IEND", Buffer.alloc(0))
  ]);
}

function ensureIcons() {
  fs.mkdirSync(publicIconsDir, { recursive: true });
  for (const size of [16, 48, 128]) {
    const iconPath = path.join(publicIconsDir, `icon${size}.png`);
    if (!fs.existsSync(iconPath)) {
      fs.writeFileSync(iconPath, createIconPng(size));
    }
  }
}

async function runBuild() {
  ensureIcons();

  // 1. Build Preact HTML pages (options & popup) via vite.config.ts
  await build({
    configFile: path.resolve(rootDir, "vite.config.ts")
  });

  // 2. Build self-contained content script (classic IIFE, no dynamic/external imports)
  await build({
    configFile: false,
    publicDir: false,
    define: {
      "process.env.NODE_ENV": '"production"'
    },
    build: {
      outDir: distDir,
      emptyOutDir: false,
      sourcemap: false,
      lib: {
        entry: path.resolve(rootDir, "src/content/index.ts"),
        name: "QuickFillContent",
        formats: ["iife"],
        fileName: () => "content.js"
      },
      rollupOptions: {
        output: {
          inlineDynamicImports: true
        }
      }
    }
  });

  // 3. Build self-contained background service worker
  await build({
    configFile: false,
    publicDir: false,
    define: {
      "process.env.NODE_ENV": '"production"'
    },
    build: {
      outDir: distDir,
      emptyOutDir: false,
      sourcemap: false,
      lib: {
        entry: path.resolve(rootDir, "src/background/index.ts"),
        name: "QuickFillBackground",
        formats: ["iife"],
        fileName: () => "background.js"
      },
      rollupOptions: {
        output: {
          inlineDynamicImports: true
        }
      }
    }
  });

  // 4. Copy manifest.json into dist/
  fs.copyFileSync(
    path.resolve(rootDir, "manifest.json"),
    path.resolve(distDir, "manifest.json")
  );

  console.log("QuickFill MV3 build complete -> dist/");
}

runBuild().catch((err) => {
  console.error(err);
  process.exit(1);
});
