package admission

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"time"
)

// HTTPVerifier asks Spring whether the ticket is still admitted. Signature
// checks happen before this call; Spring repeats them and applies room state.
type HTTPVerifier struct {
	BaseURL       string
	InternalToken string
	Client        *http.Client
}

func (h *HTTPVerifier) Verify(ctx context.Context, ticket string, _ Claims) (Decision, error) {
	if h.BaseURL == "" || h.InternalToken == "" {
		return Decision{}, ErrUnconfigured
	}
	client := h.Client
	if client == nil {
		client = &http.Client{Timeout: 800 * time.Millisecond}
	}
	body, _ := json.Marshal(map[string]string{"ticket": ticket})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, h.BaseURL+"/internal/sfu/admissions/verify", bytes.NewReader(body))
	if err != nil {
		return Decision{}, ErrDenied
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Flow-Internal", h.InternalToken)
	res, err := client.Do(req)
	if err != nil {
		return Decision{}, fmt.Errorf("%w: control plane unreachable", ErrDenied)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return Decision{}, ErrDenied
	}
	var payload struct {
		Allow               bool   `json:"allow"`
		Gen                 int64  `json:"gen"`
		Mode                string `json:"mode"`
		FloorParticipantID  *int64 `json:"floorParticipantId"`
		FloorGen            int64  `json:"floorGen"`
		ScreenParticipantID *int64 `json:"screenParticipantId"`
		HostPID             *int64 `json:"hostParticipantId"`
		InteractionPaused   bool   `json:"interactionPaused"`
		ScreenGen           int64  `json:"screenGen"`
	}
	if err := json.NewDecoder(res.Body).Decode(&payload); err != nil || !payload.Allow || payload.Gen <= 0 {
		return Decision{}, ErrDenied
	}
	decision := Decision{Gen: payload.Gen}
	switch payload.Mode {
	case "":
	case "open", "hosted":
		decision.Grant = &Grant{
			HostPID: pidOrZero(payload.HostPID), InteractionPaused: payload.InteractionPaused,
			Hosted:    payload.Mode == "hosted",
			AudioPID:  pidOrZero(payload.FloorParticipantID),
			AudioGen:  payload.FloorGen,
			ScreenPID: pidOrZero(payload.ScreenParticipantID),
			ScreenGen: payload.ScreenGen,
		}
	default:
		return Decision{}, ErrDenied
	}
	return decision, nil
}

func pidOrZero(pid *int64) int64 {
	if pid == nil || *pid < 0 {
		return 0
	}
	return *pid
}

// CanHostNotes authorizes the existing socket only. It cannot issue or
// consume an admission ticket, and does not send audio, text or a user ID.
func (h *HTTPVerifier) CanHostNotes(room string, pid, gen int64) bool {
	if h.BaseURL == "" || h.InternalToken == "" || gen <= 0 || pid <= 0 || room == "" {
		return false
	}
	ctx, cancel := context.WithTimeout(context.Background(), 1500*time.Millisecond)
	defer cancel()
	body, _ := json.Marshal(map[string]any{"pid": pid, "room": room, "gen": gen})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, h.BaseURL+"/internal/sfu/notes/owner", bytes.NewReader(body))
	if err != nil {
		return false
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Flow-Internal", h.InternalToken)
	client := h.Client
	if client == nil {
		client = http.DefaultClient
	}
	res, err := client.Do(req)
	if err != nil {
		return false
	}
	defer res.Body.Close()
	return res.StatusCode == http.StatusNoContent
}
