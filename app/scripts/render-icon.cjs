// Rasterizes build/icon.svg to build/icon.png (512x512) using Electron's own
// renderer, so no image toolchain is needed. electron-builder derives the
// Windows .ico from that PNG. Run with `npm run icon`.
const { app, BrowserWindow } = require("electron");
const { readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");

const SIZE = 512;
const buildDir = join(__dirname, "..", "build");

app.whenReady().then(async () => {
  const svg = readFileSync(join(buildDir, "icon.svg"), "utf-8");
  const win = new BrowserWindow({
    width: SIZE,
    height: SIZE,
    show: false,
    frame: false,
    transparent: true,
    webPreferences: { offscreen: true },
  });
  const html = `<html><body style="margin:0;background:transparent">${svg.replace(
    "<svg ",
    `<svg width="${SIZE}" height="${SIZE}" `,
  )}</body></html>`;
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  const image = await win.webContents.capturePage({ x: 0, y: 0, width: SIZE, height: SIZE });
  writeFileSync(join(buildDir, "icon.png"), image.resize({ width: SIZE, height: SIZE }).toPNG());
  console.log(`wrote build/icon.png (${SIZE}x${SIZE})`);
  app.quit();
});
