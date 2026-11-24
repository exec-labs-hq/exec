use super::*;
use std::io::Cursor;

fn encode_control_in(msg: &ControlIn) -> Vec<u8> {
    encode_msg(MSG_CONTROL, &serde_json::to_vec(msg).unwrap())
}

fn encode_play_chunk(play: PlayIdentity, audio: &[u8]) -> Vec<u8> {
    let mut payload = Vec::with_capacity(12 + audio.len());
    payload.extend_from_slice(&play.id.to_le_bytes());
    payload.extend_from_slice(&play.generation.to_le_bytes());
    payload.extend_from_slice(audio);
    encode_msg(MSG_PLAY_CHUNK, &payload)
}

fn roundtrip_in(msg: ControlIn) {
    let bytes = encode_control_in(&msg);
    let mut cur = Cursor::new(bytes);
    let (t, payload) = read_msg(&mut cur).unwrap().unwrap();
    match parse_wire_in(t, &payload).unwrap() {
        WireIn::Control(got) => assert_eq!(got, msg),
        other => panic!("expected control, got {other:?}"),
    }
}

#[test]
fn control_in_roundtrip_all_variants() {
    roundtrip_in(ControlIn::Hello { v: 1 });
    roundtrip_in(ControlIn::Config(ConfigPatch {
        ship_all: Some(false),
        vad_confidence: Some(0.6),
        silero_model: Some("/tmp/silero.onnx".into()),
        wake_listen: Some(true),
        wake_model_dir: Some("/tmp/wake".into()),
        ..Default::default()
    }));
    roundtrip_in(ControlIn::Flush);
    roundtrip_in(ControlIn::Shutdown);
    roundtrip_in(ControlIn::PlayBegin {
        play: PlayIdentity {
            id: 7,
            generation: 1,
        },
        format: PlayFormat::Pcm24k,
    });
    roundtrip_in(ControlIn::PlayBegin {
        play: PlayIdentity {
            id: 8,
            generation: 2,
        },
        format: PlayFormat::Pcm16k,
    });
    roundtrip_in(ControlIn::PlayEnd {
        play: PlayIdentity {
            id: 7,
            generation: 1,
        },
    });
}

#[test]
fn control_out_roundtrip_all_variants() {
    let msgs = vec![
        ControlOut::Ready {
            v: PROTOCOL_VERSION,
            aec: AecKind::Webrtc,
        },
        ControlOut::Played {
            play: PlayIdentity {
                id: 42,
                generation: 3,
            },
        },
        ControlOut::Devices {
            input: "MacBook Pro Microphone".into(),
            output: "MacBook Pro Speakers".into(),
        },
        ControlOut::Error {
            message: "boom".into(),
            play: None,
        },
        ControlOut::Metrics(Metrics {
            frames_captured: 10,
            ring_ms: 80,
            input_overruns: 0,
            output_underruns: 1,
            outbound_drops: 2,
        }),
        ControlOut::Event {
            kind: EventKind::TurnEnd,
            confidence: Some(0.93),
            echo: None,
        },
        ControlOut::Event {
            kind: EventKind::Wake,
            confidence: Some(0.96),
            echo: None,
        },
        ControlOut::Event {
            kind: EventKind::WakeFailed,
            confidence: None,
            echo: None,
        },
        ControlOut::Event {
            kind: EventKind::SpeechStart,
            confidence: None,
            echo: Some(EchoMetrics {
                mic_rms: 0.12,
                far_rms: 0.08,
                aec_rms: 0.03,
                echo_correlation: 0.72,
            }),
        },
    ];
    for msg in msgs {
        let bytes = encode_control_out(&msg);
        let mut cur = Cursor::new(bytes);
        let (t, payload) = read_msg(&mut cur).unwrap().unwrap();
        assert_eq!(t, MSG_CONTROL);
        let got: ControlOut = serde_json::from_slice(&payload).unwrap();
        assert_eq!(got, msg);
    }
}

#[test]
fn exact_wire_shape_matches_spec() {
    let bytes = encode_control_out(&ControlOut::Ready {
        v: 1,
        aec: AecKind::Webrtc,
    });
    assert_eq!(
        u32::from_le_bytes(bytes[0..4].try_into().unwrap()) as usize,
        bytes.len() - 4
    );
    assert_eq!(bytes[4], MSG_CONTROL);
    let json: serde_json::Value = serde_json::from_slice(&bytes[5..]).unwrap();
    assert_eq!(json["t"], "ready");
    assert_eq!(json["v"], 1);
    assert_eq!(json["aec"], "webrtc");

    let hello: ControlIn = serde_json::from_str(r#"{"t":"hello","v":1}"#).unwrap();
    assert_eq!(hello, ControlIn::Hello { v: 1 });
    let begin: ControlIn =
        serde_json::from_str(r#"{"t":"play_begin","id":3,"generation":4,"format":"pcm16k"}"#)
            .unwrap();
    assert_eq!(
        begin,
        ControlIn::PlayBegin {
            play: PlayIdentity {
                id: 3,
                generation: 4
            },
            format: PlayFormat::Pcm16k
        }
    );
}

#[test]
fn v2_playback_messages_are_rejected_while_idless_errors_stay_advisory() {
    let old_begin = br#"{"t":"play_begin","id":3,"format":"pcm16k"}"#;
    assert!(serde_json::from_slice::<ControlIn>(old_begin).is_err());
    assert!(parse_wire_in(MSG_PLAY_CHUNK, &3_u32.to_le_bytes()).is_err());

    let generic: ControlOut =
        serde_json::from_str(r#"{"t":"error","message":"engine-wide advisory"}"#).unwrap();
    assert_eq!(
        generic,
        ControlOut::Error {
            message: "engine-wide advisory".into(),
            play: None,
        }
    );
}

#[test]
fn mic_frame_and_play_chunk_roundtrip() {
    let pcm: Vec<u8> = (0..FRAME_BYTES).map(|i| (i % 251) as u8).collect();
    let bytes = encode_mic_frame(&pcm);
    let mut cur = Cursor::new(bytes);
    let (t, payload) = read_msg(&mut cur).unwrap().unwrap();
    assert_eq!(t, MSG_FRAME);
    assert_eq!(payload, pcm);

    let audio = vec![9u8; 100];
    let play = PlayIdentity {
        id: 123456,
        generation: 99,
    };
    let bytes = encode_play_chunk(play, &audio);
    let mut cur = Cursor::new(bytes);
    let (t, payload) = read_msg(&mut cur).unwrap().unwrap();
    match parse_wire_in(t, &payload).unwrap() {
        WireIn::PlayChunk {
            play: got_play,
            audio: got,
        } => {
            assert_eq!(got_play, play);
            assert_eq!(got, audio);
        }
        other => panic!("expected play chunk, got {other:?}"),
    }
}

#[test]
fn config_unknown_keys_ignored_and_bounds_enforced() {
    let msg: ControlIn =
        serde_json::from_str(r#"{"t":"config","ship_all":false,"some_future_key":123}"#).unwrap();
    let ControlIn::Config(patch) = msg else {
        panic!("expected config");
    };
    assert_eq!(patch.ship_all, Some(false));

    let mut base = ConfigPatch {
        ship_all: Some(true),
        vad_confidence: Some(0.4),
        ..Default::default()
    };
    base.apply(&patch);
    assert_eq!(base.ship_all, Some(false));
    assert_eq!(base.vad_confidence, Some(0.4));

    let mut empty = Cursor::new(Vec::<u8>::new());
    assert!(read_msg(&mut empty).unwrap().is_none());

    let full = encode_control_out(&ControlOut::Played {
        play: PlayIdentity {
            id: 1,
            generation: 1,
        },
    });
    let mut torn = Cursor::new(full[..full.len() - 2].to_vec());
    assert!(read_msg(&mut torn).is_err());

    let mut over = Vec::new();
    over.extend_from_slice(&(MAX_MSG_LEN + 1).to_le_bytes());
    over.push(MSG_CONTROL);
    assert!(read_msg(&mut Cursor::new(over)).is_err());
    assert!(parse_wire_in(MSG_CONTROL, b"not json").is_err());
    assert!(parse_wire_in(MSG_PLAY_CHUNK, &[1, 2]).is_err());
    assert!(parse_wire_in(0x7f, &[]).is_err());
}
