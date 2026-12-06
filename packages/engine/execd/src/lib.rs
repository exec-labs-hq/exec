//! Library entrypoint for `exec-audiod`, Exec's realtime audio engine.
//!
//! The binary target stays small and calls into this library. That separates
//! process concerns (argument parsing and the daemon control loop) from audio,
//! decoding, perception, protocol, replay, resampling, and ring-buffer modules.
//!
//! Plain English: this file is the audio engine's table of contents. The
//! executable starts here, then the daemon opens devices or replay fixtures and
//! connects the worker threads exactly as before.

mod aec;
mod capture_park;
mod capture_pump;
pub mod cli;
mod control_in;
pub mod daemon;
mod decode;
mod detect;
mod duplex;
mod echo_accumulator;
mod engine_log;
mod loopback_clock;
mod loopback_room;
mod output;
mod output_pump;
mod playback;
mod protocol;
mod replay;
mod resample;
mod ring;

#[cfg(test)]
mod loopback_clock_tests;
#[cfg(test)]
mod loopback_room_tests;
#[cfg(test)]
mod output_flush_tests;
#[cfg(test)]
mod output_pump_tests;
#[cfg(test)]
mod output_stream_tests;
#[cfg(test)]
mod ring_tests;
