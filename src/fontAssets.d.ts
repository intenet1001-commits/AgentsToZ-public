// Vite turns `?url` imports into the served (hashed) URL without inlining the file.
declare module '*.woff2?url' { const url: string; export default url; }
