/** The few extension functions used inside Studio's own service worker. */
declare const chrome: {
  runtime: { getManifest(): { name: string; version: string }; getURL(path: string): string }
  tabs: { query(filter: Record<string, never>): Promise<unknown[]> }
  windows: { create(options: Record<string, unknown>): Promise<unknown> }
  storage: { local: { remove(keys: string[]): Promise<void> } }
}
