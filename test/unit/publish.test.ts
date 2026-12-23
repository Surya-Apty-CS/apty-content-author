import { expect, it } from 'vitest'
import { isPublish } from '../../src/browser/session.js'

const at = (path: string) => `https://api.example.com/dap/tenant/1/application/1${path}`

it.each([
  ['PUT', '/publish'],
  ['PUT', '/workflow/42/publish-date'],
  ['POST', '/auto-publish/tenant-republish'],
  ['DELETE', '/unpublish?environment=2'],
  ['PATCH', '/publish/7'],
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
