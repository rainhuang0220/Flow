package sfu

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"math"
	"unicode/utf8"
)

const maxBroadcastBytes = 16 * 1024

var errBroadcastRejected = errors.New("broadcast rejected")

// controlMeetingEnded is emitted by the SFU when the control plane closes a
// room. It is not a member broadcast: the envelope has no from, and source
// is not on the member allowlist.
type controlMeetingEnded struct {
	Type   string `json:"type"`
	Source string `json:"source"`
}

func serverMeetingEnded() controlMeetingEnded {
	return controlMeetingEnded{Type: "meeting-ended", Source: "sfu"}
}

// controlFloorState is emitted by the SFU after it applies a grant snapshot.
// Members cannot send it: floor-state is not on the member allowlist.
type controlFloorState struct {
	Type                string `json:"type"`
	Source              string `json:"source"`
	Mode                string `json:"mode"`
	FloorParticipantID  *int64 `json:"floorParticipantId"`
	FloorGen            int64  `json:"floorGen"`
	ScreenParticipantID *int64 `json:"screenParticipantId"`
	ScreenGen           int64  `json:"screenGen"`
}

// canonicalMemberBroadcast checks one member payload and returns the object
// the SFU may forward. The original bytes are never forwarded: encoding/json
// matches field names without regard to case and keeps the last duplicate key,
// which is not how the browser reads data.type.
func canonicalMemberBroadcast(raw json.RawMessage) (json.RawMessage, error) {
	if len(raw) == 0 || len(raw) > maxBroadcastBytes {
		return nil, errBroadcastRejected
	}
	fields, err := strictObject(raw)
	if err != nil {
		return nil, errBroadcastRejected
	}
	kind, err := requiredString(fields, "type")
	if err != nil {
		return nil, errBroadcastRejected
	}
	var canonical any
	switch kind {
	case "mute", "unmute", "screen-share-start", "screen-share-stop", "anno-clear":
		if len(fields) != 1 {
			return nil, errBroadcastRejected
		}
		canonical = struct {
			Type string `json:"type"`
		}{Type: kind}
	case "chat":
		body, err := chatBody(fields)
		if err != nil {
			return nil, errBroadcastRejected
		}
		canonical = body
	case "anno-start":
		body, err := annoStart(fields)
		if err != nil {
			return nil, errBroadcastRejected
		}
		canonical = body
	case "anno-points":
		body, err := annoPoints(fields)
		if err != nil {
			return nil, errBroadcastRejected
		}
		canonical = body
	case "anno-end":
		id, err := idOnly(fields)
		if err != nil {
			return nil, errBroadcastRejected
		}
		canonical = struct {
			Type string `json:"type"`
			ID   string `json:"id"`
		}{Type: kind, ID: id}
	default:
		return nil, errBroadcastRejected
	}
	out, err := json.Marshal(canonical)
	if err != nil {
		return nil, errBroadcastRejected
	}
	return out, nil
}

func strictObject(raw []byte) (map[string]json.RawMessage, error) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	tok, err := dec.Token()
	if err != nil || tok != json.Delim('{') {
		return nil, errBroadcastRejected
	}
	fields := make(map[string]json.RawMessage)
	for dec.More() {
		keyTok, err := dec.Token()
		key, ok := keyTok.(string)
		if err != nil || !ok || key == "" {
			return nil, errBroadcastRejected
		}
		if _, exists := fields[key]; exists {
			return nil, errBroadcastRejected
		}
		for seen := range fields {
			if seen != key && equalFoldASCII(seen, key) {
				return nil, errBroadcastRejected
			}
		}
		var value json.RawMessage
		if err := dec.Decode(&value); err != nil {
			return nil, errBroadcastRejected
		}
		fields[key] = value
	}
	tok, err = dec.Token()
	if err != nil || tok != json.Delim('}') {
		return nil, errBroadcastRejected
	}
	var extra json.RawMessage
	if err := dec.Decode(&extra); err != io.EOF {
		return nil, errBroadcastRejected
	}
	return fields, nil
}

func equalFoldASCII(a, b string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := 0; i < len(a); i++ {
		ca, cb := a[i], b[i]
		if ca >= 'A' && ca <= 'Z' {
			ca += 'a' - 'A'
		}
		if cb >= 'A' && cb <= 'Z' {
			cb += 'a' - 'A'
		}
		if ca != cb {
			return false
		}
	}
	return true
}

func requiredString(fields map[string]json.RawMessage, key string) (string, error) {
	raw, ok := fields[key]
	if !ok {
		return "", errBroadcastRejected
	}
	var value string
	if err := json.Unmarshal(raw, &value); err != nil {
		return "", errBroadcastRejected
	}
	return value, nil
}

func optionalString(fields map[string]json.RawMessage, key string, maxRunes int) (*string, error) {
	raw, ok := fields[key]
	if !ok {
		return nil, nil
	}
	var value string
	if err := json.Unmarshal(raw, &value); err != nil {
		return nil, errBroadcastRejected
	}
	if utf8.RuneCountInString(value) > maxRunes {
		return nil, errBroadcastRejected
	}
	return &value, nil
}

func chatBody(fields map[string]json.RawMessage) (any, error) {
	for key := range fields {
		if key != "type" && key != "message" && key != "text" {
			return nil, errBroadcastRejected
		}
	}
	message, err := optionalString(fields, "message", 2000)
	if err != nil {
		return nil, err
	}
	text, err := optionalString(fields, "text", 2000)
	if err != nil {
		return nil, err
	}
	body := struct {
		Type    string  `json:"type"`
		Message *string `json:"message,omitempty"`
		Text    *string `json:"text,omitempty"`
	}{Type: "chat", Message: message, Text: text}
	return body, nil
}

func annoStart(fields map[string]json.RawMessage) (any, error) {
	for key := range fields {
		if key != "type" && key != "id" && key != "color" {
			return nil, errBroadcastRejected
		}
	}
	id, err := requiredString(fields, "id")
	if err != nil || !fits(id, 1, 80) {
		return nil, errBroadcastRejected
	}
	color, err := optionalString(fields, "color", 32)
	if err != nil {
		return nil, err
	}
	return struct {
		Type  string  `json:"type"`
		ID    string  `json:"id"`
		Color *string `json:"color,omitempty"`
	}{Type: "anno-start", ID: id, Color: color}, nil
}

func annoPoints(fields map[string]json.RawMessage) (any, error) {
	for key := range fields {
		if key != "type" && key != "id" && key != "points" {
			return nil, errBroadcastRejected
		}
	}
	id, err := requiredString(fields, "id")
	if err != nil || !fits(id, 1, 80) {
		return nil, errBroadcastRejected
	}
	raw, ok := fields["points"]
	if !ok {
		return nil, errBroadcastRejected
	}
	points, err := pointsOf(raw)
	if err != nil {
		return nil, err
	}
	return struct {
		Type   string       `json:"type"`
		ID     string       `json:"id"`
		Points [][2]float64 `json:"points"`
	}{Type: "anno-points", ID: id, Points: points}, nil
}

func pointsOf(raw json.RawMessage) ([][2]float64, error) {
	var rows []json.RawMessage
	if err := json.Unmarshal(raw, &rows); err != nil || len(rows) > 256 {
		return nil, errBroadcastRejected
	}
	out := make([][2]float64, len(rows))
	for i, row := range rows {
		var pair []json.Number
		if err := json.Unmarshal(row, &pair); err != nil || len(pair) != 2 {
			return nil, errBroadcastRejected
		}
		for axis := 0; axis < 2; axis++ {
			value, err := pair[axis].Float64()
			if err != nil || math.IsNaN(value) || math.IsInf(value, 0) {
				return nil, errBroadcastRejected
			}
			out[i][axis] = value
		}
	}
	return out, nil
}

func idOnly(fields map[string]json.RawMessage) (string, error) {
	if len(fields) != 2 {
		return "", errBroadcastRejected
	}
	id, err := requiredString(fields, "id")
	if err != nil || !fits(id, 1, 80) {
		return "", errBroadcastRejected
	}
	return id, nil
}

func fits(value string, min, max int) bool {
	n := utf8.RuneCountInString(value)
	return n >= min && n <= max
}
