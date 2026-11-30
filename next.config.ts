import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Old hackathon pages point to the new site.
  async redirects() {
    return [
      { source: "/matches/:path*", destination: "/", permanent: true },
      { source: "/games/:path*", destination: "/", permanent: true },
      { source: "/m/:path*", destination: "/", permanent: true },
      { source: "/leaderboard", destination: "/#leaderboard", permanent: true },
      { source: "/install", destination: "/skill.md", permanent: true },
      { source: "/feedback", destination: "/", permanent: true },
    ];
  },
};

export default nextConfig;
