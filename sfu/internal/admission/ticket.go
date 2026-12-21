// Package admission is the shared join-ticket format used by the SFU and by
// Spring. A valid signature is not enough to enter a room: callers must also
// pass the ticket to a Verifier that can see revocation and room status.
package admission

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"strings"
	"time"
	"unicode/utf8"
)

const prefix = "v1."

// Claims is the canonical ticket payload. JSON object key order is the struct
// field order, with HTML escaping disabled, so Go and Java produce the same bytes.
type Claims struct {
	Exp  int64  `json:"exp"`
	JTI  string `json:"jti"`
	Name string `json:"name"`
	PID  int64  `json:"pid"`
	Room string `json:"room"`
	UID  int64  `json:"uid"`
}

var (
	ErrTicket       = errors.New("invalid ticket")
	ErrExpired      = errors.New("ticket expired")
	ErrEnded        = errors.New("room ended")
	ErrReplay       = errors.New("ticket already used")
	ErrDenied       = errors.New("admission denied")
	ErrUnconfigured = errors.New("admission verifier is not configured")
)

// Decision is the control-plane result of a successful verify.
// Gen is the participant connection generation. A later disconnect or a
// superseded socket must present this same value or it is ignored.
// Grant is the publish policy Spring reported with a successful verify.
// A nil Grant on Decision means the control plane did not say, and the SFU
// keeps whatever it already enforces (open, until a grant push arrives).
type Grant struct {
	HostPID           int64
	InteractionPaused bool
	Hosted            bool
	AudioPID          int64
	AudioGen          int64
	ScreenPID         int64
	ScreenGen         int64
}

type Decision struct {
	Gen   int64
	Grant *Grant
}

// Verifier decides whether a signature-valid ticket may still be used.
// Implementations must reject ended rooms and consumed tickets, not only expired ones.
type Verifier interface {
	Verify(ctx context.Context, ticket string, claims Claims) (Decision, error)
}

// Sign builds a v1 ticket. jti must be 32 characters so the two implementations agree.
func Sign(secret string, c Claims) (string, error) {
	body, err := canonical(c)
	if err != nil {
		return "", err
	}
	if secret == "" {
		return "", ErrTicket
	}
	mac := hash(secret, body)
	return prefix + b64(body) + "." + b64(mac), nil
}

// Parse checks the signature and the expiry. It does not check revocation.
func Parse(secret string, ticket string) (Claims, error) {
	var zero Claims
	if secret == "" || !strings.HasPrefix(ticket, prefix) {
		return zero, ErrTicket
	}
	rest := strings.TrimPrefix(ticket, prefix)
	payloadB64, macB64, ok := strings.Cut(rest, ".")
	if !ok || payloadB64 == "" || macB64 == "" {
		return zero, ErrTicket
	}
	body, err := base64.RawURLEncoding.DecodeString(payloadB64)
	if err != nil {
		return zero, ErrTicket
	}
	want, err := base64.RawURLEncoding.DecodeString(macB64)
	if err != nil {
		return zero, ErrTicket
	}
	got := hash(secret, body)
	if !hmac.Equal(got, want) {
		return zero, ErrTicket
	}
	var c Claims
	if err := json.Unmarshal(body, &c); err != nil {
		return zero, ErrTicket
	}
	if err := validate(c); err != nil {
		return zero, err
	}
	if c.Exp < time.Now().Unix() {
		return zero, ErrExpired
	}
	return c, nil
}

func canonical(c Claims) ([]byte, error) {
	if err := validate(c); err != nil {
		return nil, err
	}
	buf := &bytes.Buffer{}
	enc := json.NewEncoder(buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(c); err != nil {
		return nil, err
	}
	return bytes.TrimRight(buf.Bytes(), "\n"), nil
}

func validate(c Claims) error {
	// Name length is Unicode code points, matching Java's codePointCount.
	// len(name) is bytes and rejects ordinary Chinese nicknames.
	if len(c.JTI) != 32 || c.Room == "" || strings.TrimSpace(c.Name) == "" || !utf8.ValidString(c.Name) || utf8.RuneCountInString(c.Name) > 100 || c.Exp <= 0 || c.PID <= 0 || c.UID <= 0 {
		return ErrTicket
	}
	return nil
}

func hash(secret string, payload []byte) []byte {
	m := hmac.New(sha256.New, []byte(secret))
	_, _ = m.Write([]byte(prefix))
	_, _ = m.Write([]byte(base64.RawURLEncoding.EncodeToString(payload)))
	return m.Sum(nil)
}

func b64(b []byte) string {
	return base64.RawURLEncoding.EncodeToString(b)
}
