import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
const dist = resolve(root, "dist");
const output = resolve(process.argv[2] ?? resolve(root, "build/releases/掌上匣-离线版.html"));
const esbuild = process.env.GBA_POCKET_ESBUILD_BIN;
const bundleArgs = ["app.js", "--bundle", "--format=iife", "--target=safari17,chrome120", "--minify", "--log-level=error"];
const js = esbuild
  ? execFileSync(esbuild, bundleArgs, { cwd: dist }).toString("utf8")
  : execFileSync("npx", ["--yes", "esbuild@0.27.4", ...bundleArgs], { cwd: dist }).toString("utf8");

const read = (path) => readFile(resolve(dist, path));
const [template, css, icon, coreJS, coreWasm, mpl, mit, notice, patch] = await Promise.all([
  read("index.html"), read("styles.css"), read("favicon.png"),
  read("vendor/mgba/mgba.js"), read("vendor/mgba/mgba.wasm"),
  read("vendor/mgba/MPL-2.0.txt"), read("vendor/mgba/ENGINE-SPECS-MIT.txt"),
  read("vendor/mgba/NOTICE.txt"), read("vendor/mgba/sram-restore.patch"),
]);

const asLiteral = (bytes) => JSON.stringify(bytes.toString("base64"));
const config = `
window.GBAPocketOfflineAssets = (() => {
  const asset = (base64, type) => {
    const bytes = Uint8Array.from(atob(base64), (value) => value.charCodeAt(0));
    return URL.createObjectURL(new Blob([bytes], { type }));
  };
  return {
    jsUrl: asset(${asLiteral(coreJS)}, "application/javascript"),
    wasmUrl: asset(${asLiteral(coreWasm)}, "application/wasm"),
  };
})();
`;
const script = (config + js).replace(/<\/script/gi, "<\\/script");
const licenses = [notice, mpl, mit, patch].map((part) => part.toString("utf8")).join("\n\n");
const html = template.toString("utf8")
  .replace('<html lang="zh-CN">', '<html lang="zh-CN" data-offline-build>')
  .replace('href="favicon.png"', `href="data:image/png;base64,${icon.toString("base64")}"`)
  .replace('<link rel="stylesheet" href="styles.css">', () => `<style>${css}</style>`)
  .replace('<script type="module" src="app.js"></script>', "")
  .replace("</body>", () => `<!-- Bundled software credits and source links\n${licenses.replaceAll("-->", "--&gt;")}\n-->\n<script>${script}</script>\n</body>`);

await mkdir(dirname(output), { recursive: true });
await writeFile(output, html);
console.log(output);
