/**
 * server.ts — tiny dev server with Bun.serve.
 * Serves the static pages (index.html, controller.html, styles.css,
 * examples) plus the dist/ build output. `bun run dev` to start.
 */

const PORT = Number(process.env.PORT) || 8000;
const ROOT = import.meta.dir;

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".json": "application/json",
  ".txt": "text/plain; charset=utf-8",
};

function safeJoin(root: string, path: string): string | null {
  // Resolve and make sure the result stays inside ROOT (no ../ escapes).
  const resolved = (function () {
    const parts: string[] = [];
    for (const part of path.split("/")) {
      if (part === "" || part === ".") continue;
      if (part === "..") parts.pop();
      else parts.push(part);
    }
    return `${root}/${parts.join("/")}`;
  })();
  if (!resolved.startsWith(ROOT)) return null;
  return resolved;
}

Bun.serve({
  port: PORT,
  async fetch(req) {
    const url = new URL(req.url);
    let pathname = decodeURIComponent(url.pathname);
    if (pathname === "/") pathname = "/index.html";
    const filePath = safeJoin(ROOT, pathname);
    if (!filePath) return new Response("Forbidden", { status: 403 });

    const file = Bun.file(filePath);
    if (!(await file.exists())) {
      return new Response("Not found", { status: 404 });
    }
    const ext = filePath.slice(filePath.lastIndexOf("."));
    return new Response(file, {
      headers: { "Content-Type": MIME[ext] ?? "application/octet-stream" },
    });
  },
});

console.log(`SVG to G-code Plotter dev server → http://localhost:${PORT}`);
