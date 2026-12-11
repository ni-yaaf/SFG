import type { NextConfig } from "next";

const allowedHosts = new Set<string>(['*.run.app', '**.run.app']);
if (process.env.NG_ALLOWED_HOSTS) {
  for (const h of process.env.NG_ALLOWED_HOSTS.split(',')) {
    const trimmed = h.trim();
    if (trimmed) allowedHosts.add(trimmed);
  }
}
if (process.env.APP_URL) {
  try {
    allowedHosts.add(new URL(process.env.APP_URL).hostname);
  } catch {
    // ignore invalid APP_URL
  }
}

const nextConfig: NextConfig = {
  output: "standalone",
  reactStrictMode: false,
  allowedDevOrigins: Array.from(allowedHosts),
};

export default nextConfig;
