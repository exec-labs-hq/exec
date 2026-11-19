package inference

import (
	"encoding/binary"
	"strings"
)

var allowedAudioFormats = []string{"wav", "mp3", "m4a", "flac", "ogg", "webm", "aac", "mp4"}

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
	case "audio/aac":
		return "aac", true
	default:
		return "", false
	}
}

func DetectAudioContentType(head []byte) string {
	switch {
	case len(head) >= 4 && string(head[:4]) == "RIFF":
		return "audio/wav"
	case len(head) >= 3 && string(head[:3]) == "ID3":
		return "audio/mpeg"
	case len(head) >= 2 && head[0] == 0xff && (head[1]&0xe0) == 0xe0:
		return "audio/mpeg"
	case len(head) >= 4 && string(head[:4]) == "OggS":
		return "audio/ogg"
	case len(head) >= 4 && string(head[:4]) == "fLaC":
		return "audio/flac"
	default:
		return "audio/mpeg"
	}
}

func DetectAudioFormat(head []byte) (string, bool) {
	switch {
	case len(head) >= 12 && string(head[:4]) == "RIFF" && string(head[8:12]) == "WAVE":
		return "wav", true
	case len(head) >= 3 && string(head[:3]) == "ID3":
		return "mp3", true
	case len(head) >= 2 && head[0] == 0xff && (head[1]&0xe0) == 0xe0:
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
