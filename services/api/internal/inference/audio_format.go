package inference

import (
	"encoding/binary"
	"strings"
)

var allowedAudioFormats = []string{"wav", "mp3", "m4a", "flac", "ogg", "webm", "aac", "mp4", "aiff"}

func AudioFormatForMediaType(mediaType string) (string, bool) {
	base, _, _ := strings.Cut(strings.ToLower(strings.TrimSpace(mediaType)), ";")
	switch strings.TrimSpace(base) {
	case "audio/wav", "audio/x-wav", "audio/wave":
		return "wav", true
	case "audio/mpeg", "audio/mp3":
		return "mp3", true
	case "audio/flac", "audio/x-flac":
		return "flac", true
	case "audio/ogg":
		return "ogg", true
	case "audio/mp4", "audio/x-m4a", "audio/m4a":
		return "m4a", true
	case "audio/webm":
		return "webm", true
	case "audio/aac", "audio/x-aac":
		return "aac", true
	case "audio/aiff", "audio/x-aiff":
		return "aiff", true
	default:
		return "", false
	}
}

// IsSupportedOutputAudioContentType matches desktop stream_transport.rs
// (is_supported_audio_mime): mp3, wav, aac, m4a/mp4, and aiff.
func IsSupportedOutputAudioContentType(contentType string) bool {
	base, _, _ := strings.Cut(strings.ToLower(strings.TrimSpace(contentType)), ";")
	switch strings.TrimSpace(base) {
	case "audio/mpeg", "audio/mp3",
		"audio/wav", "audio/x-wav", "audio/wave",
		"audio/mp4", "audio/m4a", "audio/x-m4a",
		"audio/aac", "audio/x-aac",
		"audio/aiff", "audio/x-aiff":
		return true
	default:
		return false
	}
}

// NormalizeOutputAudioContentType resolves and validates a generated audio
// stream's MIME type against both magic bytes and the upstream Content-Type,
// rejecting formats desktop refuses (such as audio/ogg and audio/flac).
func NormalizeOutputAudioContentType(header string, head []byte) (string, bool) {
	base, _, _ := strings.Cut(strings.ToLower(strings.TrimSpace(header)), ";")
	base = strings.TrimSpace(base)
	if sniffed, ok := sniffAudioContentType(head); ok {
		if !IsSupportedOutputAudioContentType(sniffed) {
			return "", false
		}
		if sniffed == "audio/mp4" && (base == "audio/m4a" || base == "audio/x-m4a") {
			return "audio/m4a", true
		}
		return sniffed, true
	}
	if len(head) >= 12 && string(head[:4]) == "RIFF" && string(head[8:12]) != "WAVE" {
		return "", false
	}
	switch base {
	case "audio/mpeg", "audio/mp3":
		return "audio/mpeg", true
	case "audio/wav", "audio/x-wav", "audio/wave":
		return "audio/wav", true
	case "audio/aac", "audio/x-aac":
		return "audio/aac", true
	case "audio/mp4":
		return "audio/mp4", true
	case "audio/m4a", "audio/x-m4a":
		return "audio/m4a", true
	case "audio/aiff", "audio/x-aiff":
		return "audio/aiff", true
	default:
		return "", false
	}
}

func DetectAudioContentType(head []byte) string {
	if sniffed, ok := sniffAudioContentType(head); ok {
		return sniffed
	}
	return "audio/mpeg"
}

func sniffAudioContentType(head []byte) (string, bool) {
	switch {
	case len(head) >= 12 && string(head[:4]) == "RIFF" && string(head[8:12]) == "WAVE":
		return "audio/wav", true
	case len(head) >= 4 && len(head) < 12 && string(head[:4]) == "RIFF":
		return "audio/wav", true
	case len(head) >= 12 && string(head[:4]) == "FORM" && (string(head[8:12]) == "AIFF" || string(head[8:12]) == "AIFC"):
		return "audio/aiff", true
	case len(head) >= 3 && string(head[:3]) == "ID3":
		return "audio/mpeg", true
	case len(head) >= 2 && head[0] == 0xff && (head[1]&0xf6) == 0xf0:
		return "audio/aac", true
	case len(head) >= 2 && head[0] == 0xff && (head[1]&0xe0) == 0xe0 && (head[1]&0x06) != 0:
		return "audio/mpeg", true
	case len(head) >= 4 && string(head[:4]) == "OggS":
		return "audio/ogg", true
	case len(head) >= 4 && string(head[:4]) == "fLaC":
		return "audio/flac", true
	case len(head) >= 8 && string(head[4:8]) == "ftyp":
		return "audio/mp4", true
	case len(head) >= 4 && head[0] == 0x1a && head[1] == 0x45 && head[2] == 0xdf && head[3] == 0xa3:
		return "audio/webm", true
	default:
		return "", false
	}
}

func DetectAudioFormat(head []byte) (string, bool) {
	switch {
	case len(head) >= 12 && string(head[:4]) == "RIFF" && string(head[8:12]) == "WAVE":
		return "wav", true
	case len(head) >= 12 && string(head[:4]) == "FORM" && (string(head[8:12]) == "AIFF" || string(head[8:12]) == "AIFC"):
		return "aiff", true
	case len(head) >= 3 && string(head[:3]) == "ID3":
		return "mp3", true
	case len(head) >= 2 && head[0] == 0xff && (head[1]&0xf6) == 0xf0:
		return "aac", true
	case len(head) >= 2 && head[0] == 0xff && (head[1]&0xe0) == 0xe0 && (head[1]&0x06) != 0:
		return "mp3", true
	case len(head) >= 4 && string(head[:4]) == "OggS":
		return "ogg", true
	case len(head) >= 4 && string(head[:4]) == "fLaC":
		return "flac", true
	case len(head) >= 8 && string(head[4:8]) == "ftyp":
		return "m4a", true
	case len(head) >= 4 && head[0] == 0x1a && head[1] == 0x45 && head[2] == 0xdf && head[3] == 0xa3:
		return "webm", true
	default:
		return "", false
	}
}

func probeWAVDurationSeconds(data []byte) (float64, bool) {
	if len(data) < 44 || string(data[:4]) != "RIFF" || string(data[8:12]) != "WAVE" {
		return 0, false
	}
	var byteRate, dataSize uint32
	for off := 12; off+8 <= len(data); {
		id := string(data[off : off+4])
		size := binary.LittleEndian.Uint32(data[off+4 : off+8])
		body := off + 8
		if id == "fmt " && body+16 <= len(data) {
			byteRate = binary.LittleEndian.Uint32(data[body+8 : body+12])
		} else if id == "data" {
			dataSize = size
			break
		}
		step := int(size)
		if step%2 == 1 {
			step++
		}
		if step < 0 || body+step > len(data) {
			break
		}
		off = body + step
	}
	if byteRate == 0 || dataSize == 0 || dataSize == 0xffffffff {
		return 0, false
	}
	return float64(dataSize) / float64(byteRate), true
}
