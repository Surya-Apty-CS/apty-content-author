import { cpSync } from 'node:fs'

cpSync('src/panel/assets', 'dist/panel/assets', { recursive: true })
