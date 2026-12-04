// healthcheck exits 0 when the SFU answers /health with status ok.
// The runtime image has no shell or wget, so this is the client it carries.
// It is an HTTP check only. It says nothing about whether UDP reaches the SFU.
package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"time"
)

func main() {
	url := "http://127.0.0.1:7100/health"
	if len(os.Args) > 1 {
		url = os.Args[1]
	}
	client := &http.Client{Timeout: 3 * time.Second}
	res, err := client.Get(url)
	if err != nil {
		fmt.Fprintln(os.Stderr, "healthcheck:", err)
		os.Exit(1)
	}
	defer res.Body.Close()
	var body struct {
		Status string `json:"status"`
	}
	if err := json.NewDecoder(res.Body).Decode(&body); err != nil {
		fmt.Fprintln(os.Stderr, "healthcheck: response is not JSON")
		os.Exit(1)
	}
	if res.StatusCode != http.StatusOK || body.Status != "ok" {
		fmt.Fprintf(os.Stderr, "healthcheck: status %d, body status %q\n", res.StatusCode, body.Status)
		os.Exit(1)
	}
}
