import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { isPublish, startSession } from '../../src/browser/session.js'

const at = (path: string) => `https://api.example.com/dap/tenant/1/application/1${path}`

it.each([
  ['PUT', '/publish'],
  ['PUT', '/workflow/42/publish-date'],
  ['POST', '/auto-publish/tenant-republish'],
  ['DELETE', '/unpublish?environment=2'],
  ['PATCH', '/publish/7'],
  ['PUT', '/%70ubl%69sh'],
])('holds back %s %s', (method, path) => {
  expect(isPublish(method, at(path))).toBe(true)
})

it.each([
  ['GET', '/publish'],
  ['OPTIONS', '/publish'],
  ['PUT', '/workflow/42'],
  ['POST', '/workflow?from=publish'],
])('lets %s %s through', (method, path) => {
  expect(isPublish(method, at(path))).toBe(false)
})

it('says at once when the folder holds no extension', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'extension-'))
  const options = { profileDir: join(folder, 'profile'), extensionPath: folder, headless: true }
  await expect(startSession(options)).rejects.toThrow('not an unpacked extension')
})
