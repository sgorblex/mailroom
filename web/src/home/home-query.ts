import { fetchHome, type HomeSummary } from '@/api/home.ts'

/** The Home page's summary: read from the app's tables alone, so the preload fetches it too. */
export const homeQuery = {
  queryKey: ['home'] as const,
  queryFn: ({ signal }: { signal: AbortSignal }): Promise<HomeSummary> => fetchHome(signal),
  // Kept for the page's life, as the preload fetched it; Home reads it again on mount.
  gcTime: Infinity,
}
