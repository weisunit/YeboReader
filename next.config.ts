import { execFileSync } from "node:child_process";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Self-hosted Docker track boots `.next/standalone/server.js` (M2).
  // Vercel ignores this and uses its own build output.
  output: "standalone",
  compiler: {
    async runAfterProductionCompile({ distDir, projectDir }) {
      // Capture the chunks before the deployment adapter moves the output.
      execFileSync(process.execPath, ["scripts/build-worker.mjs", distDir], {
        cwd: projectDir,
        stdio: "inherit",
      });
    },
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
    ];
  },
};

export default nextConfig;
