import fs from "node:fs";
import path from "node:path";

const distDir = path.resolve("dist");
const htmlPath = path.join(distDir, "index.html");
let html = fs.readFileSync(htmlPath, "utf-8");

// Inline CSS
html = html.replace(/<link rel="stylesheet"[^>]*href="([^"]+)"[^>]*>/g, (_m, href) => {
  const cssFile = path.join(distDir, href.replace(/^\.\//, ""));
  if (!fs.existsSync(cssFile)) return _m;
  const css = fs.readFileSync(cssFile, "utf-8");
  return `<style>${css}</style>`;
});

// Inline JS module
html = html.replace(/<script type="module"[^>]*src="([^"]+)"[^>]*><\/script>/g, (_m, src) => {
  const jsFile = path.join(distDir, src.replace(/^\.\//, ""));
  if (!fs.existsSync(jsFile)) return _m;
  const js = fs.readFileSync(jsFile, "utf-8");
  return `<script type="module">${js}</script>`;
});

const outPath = path.join(distDir, "single.html");
fs.writeFileSync(outPath, html, "utf-8");
const kb = (Buffer.byteLength(html, "utf-8") / 1024).toFixed(1);
console.log(`Built ${outPath} (${kb} KB)`);
