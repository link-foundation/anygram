// Run in the fresh module prepared by package-go.sh.
package main

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strings"

	"github.com/link-foundation/anygram/go"
)

type fixture struct{ calls int }

func (f *fixture) RoundTrip(r *http.Request) (*http.Response, error) {
	defer r.Body.Close()
	if r.URL.Path != "/bot1:fixture/getMe" {
		panic("wrong operation")
	}
	f.calls++
	return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"ok":true,"result":{"is_bot":true,"id":1}}`))}, nil
}

func main() {
	server := &fixture{}
	client, err := anygram.NewBot("1:fixture", server)
	if err != nil {
		panic(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	methods := client.Methods()
	if _, err := methods.GetMe(ctx, nil); !errors.Is(err, context.Canceled) {
		panic("expected cancellation")
	}
	if _, err := methods.GetMe(context.Background(), nil); err != nil {
		panic(err)
	}
	client.Close()
	if _, err := methods.GetMe(context.Background(), nil); !errors.Is(err, anygram.ErrClosed) || server.calls != 1 {
		panic("unexpected dispatch")
	}
}
