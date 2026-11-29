import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  // 开发时隐藏左下角的 N 指示器（会压住输入框，也影响截图）
  devIndicators: false,
  reactStrictMode: false,
};

export default nextConfig;
