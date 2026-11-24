/** Wake-word NDJSON message contracts for the Voice Input Host seam. */

/**
 * Turn listening for the wake phrase on or off. While on and signed in, the microphone stays open
 * to the engine, which reports `wake_detected` and never audio. Sent again with every new host.
 */
export interface SetWakeListeningMessage {
  t: 'set_wake_listening';
  enabled: boolean;
}

/** The wake phrase was heard while no call or key press had the microphone. */
export interface WakeDetectedMessage {
  t: 'wake_detected';
}

/**
 * Whether the wake phrase is being listened for. `unsupported`: this build has no model, so the
 * setting should not be offered. `off`: not wanted, or signed out. `preparing`: wanted, fetching
 * the model. `listening`: the microphone is open to the engine for the phrase. `unavailable`:
 * wanted, but the model or the microphone failed, so nothing will wake.
 */
export type WakeStatus = 'unsupported' | 'off' | 'preparing' | 'listening' | 'unavailable';

export interface WakeStatusMessage {
  t: 'wake_status';
  state: WakeStatus;
}


/** The person kept talking after letting go of the talk keys, so what they said was not heard. */
export interface UnheardSpeechMessage {
  t: 'unheard_speech';
}

/** A spoken question was sent and nothing has answered it audibly yet: it is being worked on. */
export interface AwaitingReplyMessage {
  t: 'awaiting_reply';
}