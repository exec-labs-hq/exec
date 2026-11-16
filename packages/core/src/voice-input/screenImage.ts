/**
 * A screenshot the person drew on while asking, for the live voice to look at, in the Voice Input
 * Host contract. `data` is a base64 JPEG of at most `MAX_SCREEN_IMAGE_CHARS`; the host drops it
 * when no call is up, so it never outlives its question.
 */
export interface ScreenImageMessage {
  t: 'screen_image';
  mime_type: 'image/jpeg';
  data: string;
}

/** The most base64 characters one `screen_image` may carry. The API relay refuses more, and so does the host. */
export const MAX_SCREEN_IMAGE_CHARS = 360_000;
