import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Renders components twice in development to surface side effects in render code early.
  reactStrictMode: true,
  // Don't advertise the framework in an `X-Powered-By` header; it only helps attackers.
  poweredByHeader: false,
  // `next dev` otherwise writes (and keeps re-adding) an AGENTS.md with instructions for AI
  // coding tools. This repo already has one source of truth for those: CLAUDE.md at the root.
  agentRules: false,
};

export default nextConfig;
