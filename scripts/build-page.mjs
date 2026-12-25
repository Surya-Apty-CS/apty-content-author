import { cpSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const shared = { bundle: true, legalComments: 'none', logLevel: 'warning' }
const PANEL = 'dist/panel/assets'
/** The first ones that know light and dark colours side by side. */
const BROWSERS = ['chrome123', 'firefox121', 'safari17.5']

rmSync(PANEL, { recursive: true, force: true })
await Promise.all([
  // Runs inside the pages of the application.
  build({
    ...shared,
    entryPoints: ['src/page/agent.ts'],
    format: 'iife',
    target: 'chrome120',
    outfile: 'dist/page-agent.js',
  }),
  // The panel, for the browser a person uses every day.
  build({
    ...shared,
    entryPoints: { panel: 'src/panel/web/main.ts' },
    format: 'esm',
    target: BROWSERS,
    outdir: PANEL,
  }),
  build({
    ...shared,
    entryPoints: {
      'panel/assets/panel': 'src/panel/web/styles/panel.css',
      'report/report': 'src/report/report.css',
    },
    target: BROWSERS,
    external: ['*.woff2?key={{key}}'],
    outdir: 'dist',
  }),
])

cpSync('src/panel/web/index.html', `${PANEL}/index.html`)
for (const family of ['inter', 'dm-sans'])
  for (const part of ['', '-ext']) {
    const font = `@fontsource-variable/${family}/files/${family}-latin${part}-wght-normal.woff2`
    cpSync(fileURLToPath(import.meta.resolve(font)), `${PANEL}/${family}${part}.woff2`)
  }
