package gotelegram

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"testing"

	"github.com/link-foundation/anygram/go"
	"github.com/link-foundation/anygram/go/internal/sdktest"
)

func TestSinglePoll(t *testing.T) {
	const batch = `[{"update_id":19,"extension":9007199254740993}]`
	for _, mode := range []string{"success", "flood", "lost", "cancel", "zero", "malformed"} {
		t.Run(mode, func(t *testing.T) {
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			calls := 0
			offset, seconds := 18, 1
			if mode == "zero" {
				offset, seconds = 0, 0
			}
			settings := map[string]any{"offset": offset, "timeout": seconds, "limit": 2, "allowed_updates": []string{"message"}}
			methods, err := NewMethods("1:fixture", sdktest.Transport(func(req *http.Request) (*http.Response, error) {
				calls++
				defer req.Body.Close()
				if req.ParseMultipartForm(2048) != nil {
					return nil, errors.New("missing form")
				}
				defer req.MultipartForm.RemoveAll()
				if len(req.PostForm) != 4 || req.FormValue("limit") != "2" || req.FormValue("allowed_updates") != `["message"]` ||
					req.FormValue("offset") != strconv.Itoa(offset) || req.FormValue("timeout") != strconv.Itoa(seconds) {
					t.Error("wrong polling parameters", req.PostForm)
				}
				status := 200
				body := `{"ok":true,"result":` + batch + "}"
				switch mode {
				case "malformed":
					body = `{"ok":true,"result":[{"private":"hidden"}]}`
				case "flood":
					status = 429
					body = `{"ok":false,"error_code":429,"parameters":{"retry_after":7}}`
				case "lost":
					return nil, errors.New("private")
				case "cancel":
					cancel()
					return nil, req.Context().Err()
				}
				return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body))}, nil
			}))
			if err != nil {
				t.Fatal(err)
			}
			for _, bad := range []map[string]any{{"limit": 0}, {"limit": 101}, {"timeout": 60}, {"allowed_updates": true}, {"ignored": true}} {
				if _, err = methods.GetUpdates(ctx, bad); !errors.Is(err, anygram.ErrInvalid) || calls != 0 {
					t.Fatal(err, calls)
				}
			}
			got, err := methods.GetUpdates(ctx, settings)
			if calls != 1 {
				t.Fatal(calls)
			}
			var provider *anygram.Error
			switch mode {
			case "flood":
				if !errors.As(err, &provider) || provider.Code != 429 || provider.RetryAfterMs != 7000 {
					t.Fatal(err)
				}
			case "lost", "malformed":
				if !errors.As(err, &provider) || strings.Contains(err.Error(), "private") {
					t.Fatal(err)
				}
			case "cancel":
				if !errors.Is(err, context.Canceled) {
					t.Fatal(err)
				}
			default:
				if err != nil || string(got) != batch {
					t.Fatal(err, string(got))
				}
			}
		})
	}
}

func TestTypedRefusals(t *testing.T) {
	calls := 0
	methods, err := NewMethods("1:fixture", sdktest.Transport(func(req *http.Request) (*http.Response, error) {
		defer req.Body.Close()
		calls++
		return nil, errors.New("unexpected network access")
	}))
	if err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()
	for _, params := range []map[string]any{
		{"chat_id": 1, "text": "hi", "unknown": false},
		{"chat_id": 1, "text": "hi", "entities": []map[string]any{{"type": "bold", "offset": 0, "length": 1, "unsupported": true}}},
		{"chat_id": 1, "text": "hi", "disable_notification": "not boolean"},
	} {
		if _, err = methods.SendMessage(ctx, params); !errors.Is(err, anygram.ErrInvalid) {
			t.Error(err)
		}
	}
	if _, err = methods.EditMessageMedia(ctx, map[string]any{"inline_message_id": "a", "media": map[string]string{"type": "unknown"}}); !errors.Is(err, anygram.ErrInvalid) {
		t.Error(err)
	}
	if calls != 0 {
		t.Fatal(calls)
	}
}
