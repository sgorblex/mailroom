import { hashKey, type QueryClient, type QueryKey } from '@tanstack/react-query'

/** The reads `refreshLive` has under way, per client: whether another change came in meanwhile. */
const underWay = new WeakMap<QueryClient, Map<string, { again: boolean }>>()

/**
 * Reads `queryKey` again for a change the live stream announced, one read at a time: a change
 * that comes while a read is under way asks for one more read once it is done, however many
 * came, instead of cutting it short for a new one. A read cut short in the browser still runs
 * on the server, so a burst of changes (a Gmail sync announces each of its steps) would pile
 * reads up there, and on a Gmail account each folder list is a slow one.
 */
export function refreshLive(queryClient: QueryClient, queryKey: QueryKey): void {
  let reads = underWay.get(queryClient)
  if (reads === undefined) {
    reads = new Map()
    underWay.set(queryClient, reads)
  }
  const hash = hashKey(queryKey)
  const running = reads.get(hash)
  if (running !== undefined) {
    running.again = true
    return
  }
  // A read started elsewhere before the change may not hold it: one more after it.
  const entry = { again: queryClient.isFetching({ queryKey }) > 0 }
  reads.set(hash, entry)
  const done = (): void => {
    reads.delete(hash)
    if (entry.again) {
      refreshLive(queryClient, queryKey)
    }
  }
  queryClient.invalidateQueries({ queryKey }, { cancelRefetch: false }).then(done, done)
}
