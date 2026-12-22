import { build } from 'esbuild'

await build({
  entryPoints: ['src/page/agent.ts'],
  bundle: true,
  format: 'iife',
  target: 'chrome120',
  outfile: 'dist/page-agent.js',
  legalComments: 'none',
})
