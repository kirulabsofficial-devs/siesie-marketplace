import { readFile, writeFile } from 'node:fs/promises';

// The built folder can be dropped directly into Vercel without another build, or served by
// Cloudflare Pages or Netlify. Every host gets the same SPA fallback and the same security
// headers, all taken from the root vercel.json, so they can't drift apart.
const directory = process.argv[2] || 'vercel-dist';
if (!['vercel-dist','live-dist'].includes(directory)) throw new Error('Unknown build directory.');
const out = (name) => new URL(`../${directory}/${name}`, import.meta.url);

const root = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'));
const headers = root.headers?.find((rule) => rule.source === '/(.*)')?.headers ?? [];
if (!headers.length) throw new Error('vercel.json has no security headers for "/(.*)".');

await writeFile(out('vercel.json'), JSON.stringify({
  $schema: 'https://openapi.vercel.sh/vercel.json',
  framework: null,
  buildCommand: '',
  outputDirectory: '.',
  rewrites: [{ source: '/(.*)', destination: '/index.html' }],
  headers: [{ source: '/(.*)', headers }],
}, null, 2) + '\n');

// Cloudflare Pages and Netlify read these two files; Vercel ignores them.
await writeFile(out('_headers'), `/*\n${headers.map((h) => `  ${h.key}: ${h.value}`).join('\n')}\n`);
await writeFile(out('_redirects'), '/* /index.html 200\n');

console.log(`Build ready: upload the ${directory} folder (Vercel, Cloudflare Pages or Netlify).`);
