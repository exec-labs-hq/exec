/** Streaming live caption delta for user speech and spoken assistant replies. */
export type LiveCaptionRole = 'user' | 'assistant';

export interface LiveCaptionMessage {
  t: 'live_caption';
  realtime_session_id: string;
  role: LiveCaptionRole;
  delta: string;
}
