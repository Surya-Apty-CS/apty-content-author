import type { Page } from 'playwright'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { startFixtureApps, type FixtureApps } from '../fixtures/apps/server.js'
import { openBench, step, type Bench } from './harness.js'

let apps: FixtureApps
beforeAll(async () => {
  apps = await startFixtureApps()
})
afterAll(() => apps.close())

const plan = (workflowName: string) => ({
  workflowName,
  questions: [],
  steps: [step({ id: 's1', label: 'New' })],
})
const ACCOUNTS = [['Other application'], ['First of the second account', 'Test application']]

const studioOf = async ({ session }: Bench): Promise<Page> => {
  const find = () => session.context.pages().find(page => page.url().includes('studio-popup.html'))
  await expect.poll(find, { timeout: 15_000 }).toBeTruthy()
  return find()!
}
const switchAccount = async (studio: Page, account: string) => {
  await studio.getByRole('button', { name: 'Account' }).click()
  // A person takes a moment to find the right one, and nothing may be pressed in the meantime.
  await studio.waitForTimeout(1_500)
  await studio.getByRole('option', { name: account }).click()
  await studio.getByRole('dialog').getByRole('button', { name: 'Switch' }).click()
}
const waitsForAccount = (bench: Bench) =>
  expect.poll(() => bench.told.filter(text => text.includes('does not list')).length, { timeout: 20_000 })

it.concurrent(
  'waits while a person switches Studio to the account that has the application',
  async () => {
    const bench = await openBench(apps, '/office', () => 'stop', { accounts: ACCOUNTS })
    try {
      const running = bench.run(plan('Other account'))
      await waitsForAccount(bench).toBe(1)
      await switchAccount(await studioOf(bench), 'Account 2')
      const result = await running
      expect(result).toMatchObject({ problem: null, status: 'finished' })
      expect(result.records.map(({ outcome }) => outcome)).not.toContain('NEEDS YOU')
      // It has not looked again on its own, which would have got in the way of the person.
      expect(bench.told.filter(text => text.includes('does not list'))).toHaveLength(1)
    } finally {
      await bench.close()
    }
  },
  90_000,
)

it.concurrent(
  'says so again when the application is not in that account either, though its first one has the same name',
  async () => {
    const accounts = [ACCOUNTS[0], ACCOUNTS[0], ACCOUNTS[1]]
    const bench = await openBench(apps, '/office', () => 'stop', { accounts })
    try {
      const running = bench.run(plan('Third account'))
      await waitsForAccount(bench).toBe(1)
      expect(bench.told.join()).toContain('It lists: "Other application".')
      const studio = await studioOf(bench)
      await switchAccount(studio, 'Account 2')
      await waitsForAccount(bench).toBe(2)
      await switchAccount(studio, 'Account 3')
      expect(await running).toMatchObject({ problem: null, status: 'finished' })
    } finally {
      await bench.close()
    }
  },
  90_000,
)

it.concurrent(
  'takes the right tab when the application is the first of its account',
  async () => {
    const bench = await openBench(apps, '/office', () => 'stop', {
      accounts: [ACCOUNTS[0], ['Test application']],
    })
    try {
      const running = bench.run(plan('First of its account'))
      await waitsForAccount(bench).toBe(1)
      await switchAccount(await studioOf(bench), 'Account 2')
      expect(await running).toMatchObject({ problem: null, status: 'finished' })
    } finally {
      await bench.close()
    }
  },
  90_000,
)

it.concurrent(
  'does not take the slow tab of the application Studio was on before',
  async () => {
    const bench = await openBench(apps, '/office?wait=2500')
    try {
      expect(await bench.run(plan('Slow tabs'))).toMatchObject({ problem: null, status: 'finished' })
      expect(bench.told.filter(text => text.includes('Sign in'))).toEqual([])
    } finally {
      await bench.close()
    }
  },
  90_000,
)
