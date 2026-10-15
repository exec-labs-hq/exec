import { IS_BROWSER, SECTION_TITLE_FONT_FAMILY } from '#core/constants'
import { fontManager } from '#core/text/fonts'

// Only the immutable bundled title face is shared across renderer lifetimes.
let registered: FontFace | null = null
let pending: Promise<FontFace | null> | null = null

export function registerSectionTitleBrowserFont(data: ArrayBuffer): Promise<FontFace | null> {
  if (!IS_BROWSER) return Promise.resolve(null)
  if (registered && document.fonts.has(registered)) return Promise.resolve(registered)
  if (pending) return pending
  registered = null
  pending = fontManager.registerFontInBrowser(SECTION_TITLE_FONT_FAMILY, 'SemiBold', data)
    .then(face => {
      registered = face
      return face
    })
    .finally(() => { pending = null })
  return pending
}
