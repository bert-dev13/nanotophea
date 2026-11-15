/** Non-HttpOnly hint so the client can avoid flashing the marketing page for signed-in users. */
export const UI_AUTH_HINT_COOKIE = "nanotophea_ui"

export function readUiAuthHint(): boolean {
  if (typeof document === "undefined") return false
  return document.cookie.split(";").some((part) => part.trim().startsWith(`${UI_AUTH_HINT_COOKIE}=1`))
}

export function writeUiAuthHint(signedIn: boolean) {
  if (typeof document === "undefined") return
  if (signedIn) {
    const maxAge = 7 * 24 * 60 * 60
    document.cookie = `${UI_AUTH_HINT_COOKIE}=1; Path=/; Max-Age=${maxAge}; SameSite=Lax`
  } else {
    document.cookie = `${UI_AUTH_HINT_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax`
  }
}
