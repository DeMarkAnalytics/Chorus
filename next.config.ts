import type { NextConfig } from "next";
import path from "node:path";
import { createRequire } from "node:module";
import createNextIntlPlugin from "next-intl/plugin";

const openPencilCore = path.dirname(createRequire(import.meta.url).resolve("@open-pencil/core/package.json"));

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

const nextConfig: NextConfig = {
  output: "standalone",
  // Credential URLs must not enter Next's development request logs.
  logging: { incomingRequests: { ignore: [/^\/login\/local\/accept(?:\?|$)/] } },
  // pino uses Node.js built-ins that webpack cannot resolve in Edge Runtime.
  serverExternalPackages: ["pino"],
  // remark-pdf → jpeg-exif requires 'fs' which is unavailable in browser.
  // Stub it out on client side for both Turbopack (dev) and webpack (build).
  turbopack: {
    resolveAlias: {
      fs: { browser: "./src/lib/empty.ts" },
    },
  },
  webpack: (config, { isServer, webpack }) => {
    // Spike: the `io` barrel drags html/pptx/undici (node: schemes) into the client; import the .pen/.fig readers directly.
    config.resolve.alias = {
      ...config.resolve.alias,
      undici: false, // unifont (OpenPencil font manager) imports it; the browser uses native fetch
      "@open-pencil-spike/pen-read": path.join(openPencilCore, "dist/io/formats/pen/read.js"),
      "@open-pencil-spike/fig-read": path.join(openPencilCore, "dist/io/formats/fig/read.js"),
    };
    if (!isServer) {
      // Spike: OpenPencil's Node-only branches import node: builtins; strip the scheme and empty them in the browser.
      config.plugins.push(
        new webpack.NormalModuleReplacementPlugin(/^node:/, (r: { request: string }) => {
          r.request = r.request.replace(/^node:/, "");
        }),
      );
      const empty = ["assert", "async_hooks", "buffer", "console", "crypto", "fs/promises", "module", "path", "url", "os", "stream", "util", "zlib", "http", "https", "net", "tls", "dns", "events", "perf_hooks", "worker_threads", "child_process", "diagnostics_channel", "string_decoder", "querystring", "tty", "readline", "process", "timers", "v8", "vm"];
      config.resolve.fallback = {
        ...config.resolve.fallback,
        ...Object.fromEntries(empty.map((m) => [m, false])),
        fs: false,
      };
    }
    return config;
  },
};

export default withNextIntl(nextConfig);
