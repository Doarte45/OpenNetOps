// Entry point of the web demo (vite.demo.config.ts): the real renderer, with
// the preload bridge and the sidecar replaced by in-page fakes. The page
// opens on the example Topology with an empty Thread; its suggestions are the
// scripted Scenarios (scenarios.ts).
import "./demo.css";
import example from "../../samples/Setup.onops?raw";
import { fakeApi } from "./fakeApi";
import { installFakeSidecar } from "./fakeSidecar";
import { PROMPT_LINK } from "./scenarios";

/** The example's name in the demo: the title bar and Thread list show "Demo". */
const DEMO_PATH = "Demo.onops";

/** Narrower than this, the app's desktop layout doesn't fit. */
const MIN_WIDTH = 900;

// The site links here with its theme (?theme=light|dark).
const theme = new URLSearchParams(location.search).get("theme");

async function start() {
  installFakeSidecar();
  window.api = fakeApi(theme === "light" || theme === "dark" ? theme : "system");
  // These share the app's stores; patched before the app mounts.
  const [{ lockEditing }, { useTopology }, { useChatSessions }, { useComposerBridge }] = await Promise.all([
    import("./lock"),
    import("../src/editor/topologyStore"),
    import("../src/agent/chatSessionStore"),
    import("../src/agent/composerBridge"),
  ]);
  lockEditing();
  // The project is called Demo, not Untitled: the example and its Threads
  // always have a file name (nothing is ever written), also when "Open
  // example topology" reopens it unsaved.
  const { loadFromJSON } = useTopology.getState();
  const { newSessionForPath } = useChatSessions.getState();
  useTopology.setState({ loadFromJSON: (doc, path) => loadFromJSON(doc, path ?? DEMO_PATH) });
  useChatSessions.setState({ newSessionForPath: (path) => newSessionForPath(path ?? DEMO_PATH) });
  await import("../src/main");

  // As in the app, every Thread works on the one network: once the fix
  // Scenario has run, Branch2 stays fixed until the visitor resets the demo
  // (the banner's button). Everything lives in the page, so a reload is a
  // full reset: the original example and no Threads.
  document.querySelector(".demo-reset")?.addEventListener("click", () => location.reload());

  // The off-script menu's prompts are links: a click fills the composer.
  document.addEventListener("click", (e) => {
    const link = (e.target as Element | null)?.closest?.(".md-link");
    const href = link?.getAttribute("title");
    if (!href?.startsWith(PROMPT_LINK)) return;
    try {
      useComposerBridge.getState().prefill(decodeURIComponent(href.slice(PROMPT_LINK.length)));
    } catch {
      // A malformed link (a stray "%"): leave the composer as it is.
    }
  });

  useTopology.getState().loadFromJSON(JSON.parse(example), DEMO_PATH);
}

if (window.innerWidth < MIN_WIDTH) {
  // No app, so no theme code: follow the site's choice, else the system's.
  const light = theme ? theme === "light" : matchMedia("(prefers-color-scheme: light)").matches;
  if (light) document.documentElement.dataset.theme = "light";
  document.body.classList.add("demo-narrow");
} else {
  // Panel widths, as in the site's screenshots (per-window preferences).
  try {
    localStorage.setItem("opennetops.rightWidth", "440");
    localStorage.setItem("opennetops.panelWidth", "230");
  } catch {
    // Storage can be blocked; the default widths are fine.
  }
  void start();
}
