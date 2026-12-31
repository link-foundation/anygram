package sdk

import (
	"bytes"
	"errors"
	"io"
	"net/http"
	"time"

	"github.com/link-foundation/anygram/go"
)

// HTTPClient checks status and bounds the envelope before SDK parsing.
// Some SDKs ignore status, panic on a null envelope or read without a limit.
func HTTPClient(transport http.RoundTripper) *http.Client {
	if transport == nil {
		transport = http.DefaultTransport
	}
	return &http.Client{
		Transport:     checkedTransport{transport},
		Timeout:       60 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}

type checkedTransport struct{ http.RoundTripper }

func (t checkedTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	res, err := t.RoundTripper.RoundTrip(req)
	if err != nil {
		return nil, err
	}
	if res == nil || res.Body == nil {
		return nil, &anygram.Error{Stage: "response", Ambiguous: true}
	}
	defer res.Body.Close()
	var wire bytes.Buffer
	if _, err = anygram.ReadBotResponse(io.TeeReader(res.Body, &wire), res.StatusCode); err != nil {
		return nil, err
	}
	res.Body = io.NopCloser(&wire)
	return res, nil
}

// HTTPFailure discards SDK errors and URL wrappers that could expose a token.
func HTTPFailure(err error) error {
	var checked *anygram.Error
	if errors.As(err, &checked) {
		return checked
	}
	return Failure(err, 0, 0)
}
