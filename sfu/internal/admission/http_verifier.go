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
		Allow bool  `json:"allow"`
		Gen   int64 `json:"gen"`
	}
	if err := json.NewDecoder(res.Body).Decode(&payload); err != nil || !payload.Allow || payload.Gen <= 0 {
		return Decision{}, ErrDenied
	}
	return Decision{Gen: payload.Gen}, nil
}
