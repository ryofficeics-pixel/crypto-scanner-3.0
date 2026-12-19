/** @type {import('next').NextConfig} */
const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "no-referrer" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
  {
    key: "Content-Security-Policy",
    // Next.js injects inline bootstrap scripts; without nonces 'unsafe-inline' is required for script-src.
    // All market data is fetched server-side, so the browser only talks to this origin.
    value: "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'"
  }
];

const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  async headers() {
    // Development tooling needs eval; the CSP is applied to production builds only.
    const headers = process.env.NODE_ENV === "production" ? securityHeaders : securityHeaders.filter((header) => header.key !== "Content-Security-Policy");
    return [{ source: "/:path*", headers }];
  }
};
module.exports = nextConfig;
