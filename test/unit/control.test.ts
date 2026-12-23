import { expect, it, vi } from 'vitest'
import { HandedBack, KEYS, ONE_PRESS, RunControl } from '../../src/core/control.js'
import type { RunMode } from '../../src/core/live.js'
import { StoppedError } from '../../src/core/types.js'

const make = () => {
  const modes: RunMode[] = []
  const control = new RunControl(new AbortController(), mode => modes.push(mode))
  return { control, modes }
}
const settled = async (work: Promise<unknown>) => {
  let done = false
  void work.then(
    () => (done = true),
    () => (done = true),
  )
  await new Promise(resolve => setTimeout(resolve, 5))
  return done
}

it('holds the next action until it is told to go on', async () => {
  const { control, modes } = make()
  control.pause()
  const next = control.checkpoint()
  expect(await settled(next)).toBe(false)
  control.resume()
  await next
  expect(modes).toEqual(['paused', 'running'])
})

it('finishes work that must not be cut in half before it pauses', async () => {
  const { control, modes } = make()
  let finish: () => void = () => undefined
  const work = control.whole(async () => {
    await new Promise<void>(resolve => (finish = resolve))
    await control.checkpoint()
  })
  await new Promise(resolve => setTimeout(resolve))
  control.pause()
  expect(control.mode).toBe('pausing')
  finish()
  await work
  expect(control.mode).toBe('paused')
  expect(modes).toEqual(['pausing', 'paused'])
})

it('never starts such work while paused', async () => {
  const { control } = make()
  control.pause()
  const work = vi.fn(async () => undefined)
  const started = control.whole(work)
  expect(await settled(started)).toBe(false)
  expect(work).not.toHaveBeenCalled()
  control.resume()
  await started
  expect(work).toHaveBeenCalledOnce()
})

it('says once that the application was in other hands', async () => {
  const { control } = make()
  control.heard({ at: Date.now(), what: 'press' })
  expect(control.mode).toBe('person-in-control')
  const next = control.checkpoint()
  control.resume()
  await expect(next).rejects.toBeInstanceOf(HandedBack)
  await control.checkpoint()
})

it('also reads the screen again when a person acted during a plain pause', async () => {
  const { control } = make()
  control.pause()
  control.heard({ at: Date.now(), what: 'key' })
  expect(control.mode).toBe('paused')
  const next = control.checkpoint()
  control.resume()
  await expect(next).rejects.toBeInstanceOf(HandedBack)
})

it('does not take its own input for a person, even when the page reports it late', async () => {
  const { control } = make()
  let at = 0
  await control.acting(async () => {
    at = Date.now()
  }, ONE_PRESS)
  await new Promise(resolve => setTimeout(resolve, 80))
  control.heard({ at, what: 'press' })
  expect(control.mode).toBe('running')
  control.heard({ at: Date.now(), what: 'press' })
  expect(control.mode).toBe('person-in-control')
})

it('notices a person who presses at the very moment it does itself', async () => {
  const { control } = make()
  await control.acting(async () => {
    control.heard({ at: Date.now(), what: 'press' })
    expect(control.mode).toBe('running')
    control.heard({ at: Date.now(), what: 'press' })
  }, ONE_PRESS)
  expect(control.mode).toBe('person-in-control')
})

it('notices a press while it types', async () => {
  const { control } = make()
  await control.acting(async () => {
    for (let i = 0; i < 20; i++) control.heard({ at: Date.now(), what: 'key' })
    expect(control.mode).toBe('running')
    control.heard({ at: Date.now(), what: 'press' })
  }, KEYS)
  expect(control.mode).toBe('person-in-control')
})

it('lets a person act when they were asked to', async () => {
  const { control } = make()
  await control.invite(async () => control.heard({ at: Date.now(), what: 'press' }))
  expect(control.mode).toBe('running')
})

it('stops from every state, and never goes on after that', async () => {
  const { control } = make()
  control.pause()
  const next = control.checkpoint()
  control.stop()
  await expect(next).rejects.toBeInstanceOf(StoppedError)
  control.resume()
  expect(control.mode).toBe('stopping')
  await expect(control.whole(async () => undefined)).rejects.toBeInstanceOf(StoppedError)
})
