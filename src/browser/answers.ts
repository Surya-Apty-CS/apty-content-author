import type { Frame, Page } from 'playwright'
import { AuthoringError } from '../core/types.js'

/** The frame is there and says nothing: it is busy, or about to be replaced. Nothing may be concluded from it. */
export class SilentFrame extends AuthoringError {
  constructor() {
    super('A part of the page did not answer.', 'The application may be busy. Try again in a moment.')
  }
}

const PATIENCE = 8_000

/** A frame that is being replaced never answers, so no call into one may wait without end. */
export async function inTime<T>(work: Promise<T>, patience = PATIENCE): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new SilentFrame()), patience)
  })
  try {
    return await Promise.race([work, late])
  } finally {
    clearTimeout(timer)
    work.catch(() => undefined)
  }
}

const silent = new WeakSet<Frame>()

/** Whether a frame did not answer in time and has no document either. As soon as it gets one, it has an address. */
export const isEmpty = (frame: Frame): boolean => silent.has(frame) && frame.url() === ''

/**
 * The frames that can say something, outermost first. Portals have some whose content never comes, or only when they
 * are scrolled to. There is nothing in them to wait for.
 */
export const answering = (page: Page): Frame[] =>
  page.frames().filter(frame => !frame.isDetached() && !isEmpty(frame))

/** Asks a frame something, and remembers when it does not answer. */
export async function ask<T>(frame: Frame, work: () => Promise<T>): Promise<T> {
  try {
    return await inTime(work())
  } catch (error) {
    if (error instanceof SilentFrame) silent.add(frame)
    throw error
  }
}
