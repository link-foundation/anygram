// Package sdktest compares optional adapters and their actual SDKs on the same network fixtures.
package sdktest

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"strings"
	"testing"

	"github.com/link-foundation/anygram/go"
)

type Transport func(*http.Request) (*http.Response, error)

func (s Transport) Do(r *http.Request) (*http.Response, error) { return s(r) }

func (s Transport) RoundTrip(r *http.Request) (*http.Response, error) { return s(r) }

type Calls struct {
	GetMe    func(context.Context) (int64, error)
	Send     func(context.Context, int64, string) (int64, error)
	Original func(context.Context, int64, string) (int64, string, error)
}

// ParseFields reads the form encoding chosen by the underlying SDK.
func ParseFields(t *testing.T, r *http.Request) func() {
	t.Helper()
	if strings.HasPrefix(r.Header.Get("Content-Type"), "application/x-www-form-urlencoded") {
		if err := r.ParseForm(); err != nil {
			t.Fatal(err)
		}
		return func() {}
	}
	if err := r.ParseMultipartForm(8192); err != nil {
		t.Fatal(err)
	}
	return func() { r.MultipartForm.RemoveAll() }
}

func Compare(t *testing.T, path string, init func(Transport) Calls) {
	t.Helper()
	calls := 0
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var fixtures []json.RawMessage
	if err := json.Unmarshal(data, &fixtures); err != nil {
		t.Fatal(err)
	}
	transport := Transport(func(r *http.Request) (*http.Response, error) {
		defer r.Body.Close()
		calls++
		if calls > 10 {
			t.Fatal("unexpected retry")
		}
		if calls == 4 || (calls >= 6 && calls <= 8) {
			if _, err := io.Copy(io.Discard, r.Body); err != nil {
				t.Fatal(err)
			}
			if !strings.HasSuffix(r.URL.Path, "/getMe") {
				t.Fatal("wrong SDK method")
			}
		} else {
			if !strings.HasSuffix(r.URL.Path, "/sendMessage") {
				t.Fatal("wrong SDK method")
			}
			if r.Header.Get("Content-Type") == "application/json" {
				var body struct {
					ChatID int64  `json:"chat_id"`
					Text   string `json:"text"`
				}
				if json.NewDecoder(r.Body).Decode(&body) != nil || body.ChatID != -1001234567890 || body.Text != "🙂" {
					t.Fatal("wrong SDK JSON request")
				}
			} else {
				defer ParseFields(t, r)()
				if r.FormValue("text") != "🙂" || r.FormValue("chat_id") != "-1001234567890" {
					t.Fatal("wrong SDK request")
				}
			}
		}
		i := calls - 1
		if calls >= 9 {
			i = []int{2, 4}[calls-9]
		}
		body := string(fixtures[i])
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
	})
	adapter := init(transport)
	const chat int64 = -1001234567890
	ctx := context.Background()
	send := func() (int64, error) { return adapter.Send(ctx, chat, "🙂") }
	if id, err := send(); err != nil || id != 7 {
		t.Fatal(err)
	}
	var failure *anygram.Error
	if _, err = send(); !errors.As(err, &failure) || failure.Reason(true) != "flood" || failure.RetryAfterMs != 7000 || strings.Contains(err.Error(), "private") {
		t.Fatal(err)
	}
	if _, err = send(); !errors.As(err, &failure) || !failure.Ambiguous {
		t.Fatal(err)
	}
	me, err := adapter.GetMe(context.Background())
	if err != nil || me != 1 {
		t.Fatal(err)
	}
	if _, err = send(); !errors.As(err, &failure) || !failure.Ambiguous {
		t.Fatal("accepted wrong text", err)
	}
	for _, reason := range []string{"human account", "zero ID", "oversized ID"} {
		if _, err = adapter.GetMe(ctx); !errors.As(err, &failure) || !failure.Ambiguous || failure.Stage != "response" {
			t.Errorf("accepted %s or returned wrong error: %v", reason, err)
		}
	}
	peer, _, err := adapter.Original(ctx, chat, "🙂")
	if err != nil || peer != 1 {
		t.Fatal("original SDK peer", peer, err)
	}
	_, text, err := adapter.Original(ctx, chat, "🙂")
	if err != nil || text != "different" {
		t.Fatal("original SDK text", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err = adapter.GetMe(ctx); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	if _, err = adapter.Send(ctx, 1, "cancelled"); !errors.Is(err, context.Canceled) || calls != 10 {
		t.Fatal(err)
	}
}
