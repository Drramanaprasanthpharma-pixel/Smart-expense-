/** @type {import('next').NextConfig} */
const config = {
  reactStrictMode: true,
  webpack: (cfg) => {
    // pdfjs-dist optionally requires 'canvas' in Node; the browser build never needs it.
    cfg.resolve.alias = { ...cfg.resolve.alias, canvas: false };
    return cfg;
  },
};
export default config;
