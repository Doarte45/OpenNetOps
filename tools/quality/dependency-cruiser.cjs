// Import boundaries for app/src, checked by dependency-cruiser.
// Run from app/: `npm run deps` (check) or `npm run deps:baseline`.
//
// Existing violations are recorded in app/dependency-cruiser-known-violations.json
// and tolerated; anything new fails. The baseline should only shrink: after
// removing a cross-folder import or breaking a cycle, run `npm run deps:baseline`
// and commit the smaller file. Never re-baseline to make a new violation pass.
const FEATURES = "(agent|editor|gns3|stateCheck|terminal)";

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "no-circular",
      comment: "Modules must not import each other in a cycle (type-only imports included).",
      severity: "error",
      from: { path: "^src/" },
      to: { circular: true },
    },
    {
      name: "no-cross-feature",
      comment:
        "Feature folders (agent, editor, gns3, stateCheck, terminal) must not import one another. " +
        "Move shared code to src/lib or src/types, or pass it in from the caller.",
      severity: "error",
      from: { path: `^src/${FEATURES}/` },
      to: { path: `^src/${FEATURES}/`, pathNot: "^src/$1/" },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    exclude: { path: "(^|/)node_modules/" },
    tsPreCompilationDeps: true,
    combinedDependencies: false,
    enhancedResolveOptions: {
      extensions: [".ts", ".tsx", ".js", ".mjs", ".json"],
    },
    reporterOptions: {
      text: { highlightFocused: true },
    },
  },
};
