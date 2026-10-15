import type { GUID } from '@exec-studio/kiwi/fig/codec'

export function guid(localID: number, sessionID = 1): GUID {
  return { sessionID, localID }
}
