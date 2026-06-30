import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Aegis · self-hosted Claude Agent SDK on the Managed Agents primitives",
  description:
    "A real, deployed Claude-Agent-SDK-pattern agent over OpenRouter: coordinator + delegate, persistent memory store, built-in toolset + custom tool + custom MCP server, a live session event stream with the requires_action -> user.tool_confirmation round-trip, and a rubric-driven outcome/grader loop.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        <link
          href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500;600&family=IBM+Plex+Sans:wght@400;500;600;700&display=swap"
          rel="stylesheet"
        />
      </head>
      <body>{children}</body>
    </html>
  );
}
