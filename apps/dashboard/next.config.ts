import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Renders components twice in development to surface side effects in render code early.
  reactStrictMode: true,
  // Don't advertise the framework in an `X-Powered-By` header; it only helps attackers.
  poweredByHeader: false,
};

export default nextConfig;
