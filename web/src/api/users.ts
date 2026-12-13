import { z } from 'zod'
import { apiDelete, apiGetJson, apiPostJson, apiPutJson } from './http.ts'

export const listedUserSchema = z.object({
  id: z.number(),
  username: z.string(),
  is_admin: z.boolean(),
  created_at: z.string(),
  /** `null`: never, as far as is known. */
  last_seen_at: z.string().nullable(),
  /** How they can sign in now; none: they cannot. */
  sign_in: z.array(z.enum(['password', 'external'])),
  /** How many mail accounts they have. */
  accounts: z.number(),
})
export type ListedUser = z.infer<typeof listedUserSchema>

/** Admins only, like everything in this module. */
export function listUsers(signal?: AbortSignal): Promise<ListedUser[]> {
  return apiGetJson('/api/v1/users', { init: { signal }, schema: z.array(listedUserSchema) })
}

export function createUser(
  username: string,
  password: string,
  isAdmin: boolean,
): Promise<ListedUser> {
  return apiPostJson(
    '/api/v1/users',
    { username, password, is_admin: isAdmin },
    { schema: listedUserSchema },
  )
}

/** Makes them an admin, or takes it away; refused on oneself. */
export function changeAdmin(id: number, isAdmin: boolean): Promise<null> {
  return apiPutJson(`/api/v1/users/${String(id)}/admin`, { is_admin: isAdmin })
}

/** A removed user's sign-in through the identity provider, which signs nobody up. */
export const blockedSignInSchema = z.object({ id: z.number(), username: z.string(), blocked_at: z.string() })
export type BlockedSignIn = z.infer<typeof blockedSignInSchema>

export function listBlockedSignIns(signal?: AbortSignal): Promise<BlockedSignIn[]> {
  return apiGetJson('/api/v1/users/blocked-sign-ins', { init: { signal }, schema: z.array(blockedSignInSchema) })
}

/** Lets it sign up again. */
export function unblockSignIn(id: number): Promise<null> {
  return apiDelete(`/api/v1/users/blocked-sign-ins/${String(id)}`)
}

export function removeUser(id: number): Promise<null> {
  return apiDelete(`/api/v1/users/${String(id)}`)
}

/** Ends all their sessions, their API tokens and connected apps too if `revokeAccess`. */
export function signOutUser(id: number, revokeAccess: boolean): Promise<null> {
  return apiPostJson(`/api/v1/users/${String(id)}/sign-out`, { revoke_access: revokeAccess })
}

/** Signs them out everywhere, their API tokens and connected apps too if `revokeAccess`. */
export function resetPassword(
  id: number,
  password: string,
  revokeAccess: boolean,
): Promise<null> {
  return apiPostJson(`/api/v1/users/${String(id)}/password`, {
    password,
    revoke_access: revokeAccess,
  })
}
