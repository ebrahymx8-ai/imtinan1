import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  serverExternalPackages: ['web-push'],
  images: {
    unoptimized: true
  }
};

export default nextConfig;
