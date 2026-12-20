/** A message ref as the server makes one (`backend/core/.../mail/ref.py`): base64url of the UTF-8
 * of `[2, account, folder, uidValidity, uid]`. */
export function messageRef(account: number, folder: string, uid: number, uidValidity = '7'): string {
  const bytes = new TextEncoder().encode(JSON.stringify([2, account, folder, uidValidity, uid]))
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}
