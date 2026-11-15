import type { NextConfig } from "next"

const nextConfig: NextConfig = {
  // The public test link is an ngrok hostname. Next.js dev rejects that host
  // unless it is listed here. The hostname changes; the patterns do not.
  allowedDevOrigins: [
    "*.ngrok.app",
    "*.ngrok-free.app",
    "*.ngrok.io",
    "*.ngrok.dev",
    "*.ngrok-free.dev",
  ],
  serverExternalPackages: ["together-ai"],
  images: {
    formats: ["image/avif", "image/webp"],
    // Cap srcset widths so a logo/figure never requests a 3840w derivative.
    deviceSizes: [640, 750, 828, 1080, 1200, 1600, 1920],
    imageSizes: [16, 32, 48, 64, 96, 128, 256, 384],
    remotePatterns: [
      {
        protocol: "https",
        hostname: "pubchem.ncbi.nlm.nih.gov",
        pathname: "/rest/pug/**",
      },
    ],
  },
  reactStrictMode: true,
  async redirects() {
    return [
      { source: "/cell-lines", destination: "/research/cell-lines", permanent: false },
      { source: "/proteins", destination: "/research/proteins", permanent: false },
      { source: "/phytochemicals", destination: "/research/phytochemicals", permanent: false },
      { source: "/docking", destination: "/insilico/docking", permanent: false },
      { source: "/docking-lab", destination: "/insilico/docking", permanent: false },
      { source: "/dpph", destination: "/insilico/predictions/dpph", permanent: false },
      { source: "/mtt", destination: "/insilico/predictions/mtt", permanent: false },
      { source: "/ldh", destination: "/insilico/predictions/ldh", permanent: false },
      { source: "/ros", destination: "/insilico/predictions/ros", permanent: false },
      { source: "/bax", destination: "/insilico/predictions/bax", permanent: false },
      { source: "/yap", destination: "/insilico/predictions/yap", permanent: false },
      { source: "/insilico/predictions/hippo-yap", destination: "/insilico/predictions/yap", permanent: false },
      { source: "/results", destination: "/analysis/compare", permanent: false },
      { source: "/interpreter", destination: "/analysis/interpretation", permanent: false },
      { source: "/dosage", destination: "/", permanent: false },
    ]
  },
}

export default nextConfig
