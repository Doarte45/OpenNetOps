// Runs backend/packaging/build_sidecar.py with the backend venv's interpreter.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const backend = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "backend");
const python =
  process.platform === "win32"
    ? join(backend, ".venv", "Scripts", "python.exe")
    : join(backend, ".venv", "bin", "python");
if (!existsSync(python)) {
  console.error(`backend venv not found at ${python} — see backend/README.md`);
  process.exit(1);
}
const result = spawnSync(python, [join(backend, "packaging", "build_sidecar.py")], {
  stdio: "inherit",
});
process.exit(result.status ?? 1);
