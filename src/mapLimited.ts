// Gmail refuses an account's requests when too many run at once (it fails the load, e.g. at
// start, when the minute check's mailbox-change starts a second load during the first one)
export const MAX_PARALLEL = 10

// Like Promise.all(items.map(fn)), with at most `limit` running at a time
export async function mapLimited<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>) {
  const results: R[] = []
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const i = next++
      results[i] = await fn(items[i])
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

// An email deleted between Gmail's list and the question about it: left out (null)
export const goneMail = (error: { status?: number }) => {
  if (error.status !== 404) throw error
  return null
}
