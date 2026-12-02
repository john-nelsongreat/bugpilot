import { createContext, useContext, useEffect } from 'react'

/**
 * #80-NAV context and consumer hooks, kept out of `NavGuard.tsx` so that file exports components
 * only. The registry itself lives in the provider's ref; these two hooks are the whole surface a
 * page needs to arm and disarm the guard.
 */

export type NavGuardValue = {
  register: (key: string, message: string | null) => void
  intercept: (to: string) => boolean
  firstMessage: () => string | null
  version: number
}

export const NavGuardContext = createContext<NavGuardValue | null>(null)

export function useNavGuardMessage(key: string, message: string | null): void {
  const guard = useContext(NavGuardContext)
  const register = guard?.register
  useEffect(() => {
    if (!register) return
    register(key, message)
    return () => register(key, null)
  }, [register, key, message])
}

export function useNavGuardBlocked(): string | null {
  const guard = useContext(NavGuardContext)
  return guard === null ? null : guard.firstMessage()
}
