// Small helpers for driving the app's page over CDP: wait, click, type, and
// capture one scene in both themes.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export function pageHelpers(cdp, outDir) {
  const js = (v) => JSON.stringify(v);

  /** Poll a page expression until it is truthy. */
  async function waitFor(expression, what, timeout = 30_000) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      if (await cdp.eval(`!!(${expression})`)) return;
      await sleep(250);
    }
    throw new Error(`Timed out waiting for ${what}`);
  }

  /** The first element matching `selector` whose text includes `text`. */
  const find = (selector, text = "") =>
    `[...document.querySelectorAll(${js(selector)})].find((e) => e.textContent.includes(${js(text)}))`;

  async function clickEl(selector, text = "") {
    await waitFor(find(selector, text), `${selector} "${text}"`);
    await cdp.eval(`${find(selector, text)}.click()`);
  }

  /** A real mouse click at an element's centre (React Flow ignores .click()). */
  async function mouseClick(selector, text = "", dy = 0) {
    await waitFor(find(selector, text), `${selector} "${text}"`);
    const { x, y } = await cdp.eval(
      `(() => { const r = ${find(selector, text)}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
    );
    for (const type of ["mousePressed", "mouseReleased"])
      await cdp.send("Input.dispatchMouseEvent", { type, x, y: y + dy, button: "left", clickCount: 1 });
  }

  /** Pan the canvas with the Pan tool, then go back to Select. */
  async function dragPane(dx, dy) {
    await pressKey("2"); // the Pan tool
    const { x, y } = await cdp.eval(
      `(() => { const r = document.querySelector(".react-flow__pane").getBoundingClientRect(); return { x: r.x + 60, y: r.y + 140 }; })()`,
    );
    const mouse = (type, px, py) =>
      cdp.send("Input.dispatchMouseEvent", { type, x: px, y: py, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
    await mouse("mousePressed", x, y);
    for (let i = 1; i <= 10; i++) await mouse("mouseMoved", x + (dx * i) / 10, y + (dy * i) / 10);
    await mouse("mouseReleased", x + dx, y + dy);
    await pressKey("1"); // back to Select
    await waitFor(`document.querySelector('.canvas-toolbar button[aria-label="Select"]').getAttribute("aria-pressed") === "true"`, "the Select tool");
    await sleep(2500); // let the "Drag to pan" hint fade
  }

  async function typeInto(selector, text) {
    await waitFor(`document.querySelector(${js(selector)})`, selector);
    await cdp.eval(`(() => { const e = document.querySelector(${js(selector)}); e.focus(); e.select?.(); })()`);
    await cdp.send("Input.insertText", { text });
  }

  async function pressKey(key) {
    await cdp.eval(`document.activeElement?.blur()`);
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key, text: key });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key });
  }

  async function pressEnter() {
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  }

  async function pressEscape() {
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  }

  /** Show or hide a toolbar panel (side panel, agent panel, terminal). */
  async function setPanel(label, open) {
    const sel = `button[aria-label=${js(label)}]`;
    await waitFor(`document.querySelector(${js(sel)})`, label);
    const pressed = await cdp.eval(`document.querySelector(${js(sel)}).getAttribute("aria-pressed") === "true"`);
    if (pressed !== open) await cdp.eval(`document.querySelector(${js(sel)}).click()`);
  }

  /** Scroll the agent panel's transcript to its latest message. */
  async function scrollChatToEnd() {
    await cdp.eval(`for (const e of document.querySelectorAll(".right-col *")) {
      const y = getComputedStyle(e).overflowY;
      if ((y === "auto" || y === "scroll") && e.scrollHeight > e.clientHeight) e.scrollTop = e.scrollHeight;
    }`);
    await sleep(300);
  }

  /** The app follows prefers-color-scheme, so emulating it switches the theme
   *  without touching any saved preference. */
  async function setTheme(theme) {
    await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
    await waitFor(`document.documentElement.dataset.theme === ${js(theme)}`, `${theme} theme`);
    await sleep(400);
  }

  /** The box around every element in `parts` (selectors, or [selector, text]
   *  pairs), grown by `pad` and kept inside the viewport. */
  async function regionOf(parts, pad) {
    const specs = parts.map((p) => (Array.isArray(p) ? p : [p, ""]));
    const r = await cdp.eval(`(() => {
      const rects = ${js(specs)}.map(([sel, text]) => {
        const e = [...document.querySelectorAll(sel)].find((e) => e.textContent.includes(text));
        if (!e) throw new Error("No element for clip: " + sel + " " + text);
        return e.getBoundingClientRect();
      });
      return {
        left: Math.min(...rects.map((r) => r.left)), top: Math.min(...rects.map((r) => r.top)),
        right: Math.max(...rects.map((r) => r.right)), bottom: Math.max(...rects.map((r) => r.bottom)),
        vw: innerWidth, vh: innerHeight,
      };
    })()`);
    const x = Math.max(0, r.left - pad);
    const y = Math.max(0, r.top - pad);
    return { x, y, width: Math.min(r.vw, r.right + pad) - x, height: Math.min(r.vh, r.bottom + pad) - y, scale: 1 };
  }

  /** Capture the page, or just the box around the `clip` parts (see
   *  regionOf), as
   *  <name>-dark.webp and <name>-light.webp. Leaves the page dark. */
  async function capture(name, { clip, pad = 0 } = {}) {
    for (const theme of ["dark", "light"]) {
      await setTheme(theme);
      await scrollChatToEnd();
      const region = clip && (await regionOf(clip, pad));
      const { data } = await cdp.send("Page.captureScreenshot", { format: "webp", quality: 90, ...(region && { clip: region }) });
      const file = join(outDir, `${name}-${theme}.webp`);
      writeFileSync(file, Buffer.from(data, "base64"));
      console.log(`  wrote ${file}`);
    }
    await setTheme("dark");
  }

  return { waitFor, find, clickEl, mouseClick, dragPane, typeInto, pressEnter, pressEscape, setPanel, setTheme, capture };
}
