package commander

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
	"time"

	"github.com/link-foundation/anygram/go"
	browser "github.com/link-foundation/browser-commander"
)

type outcome struct {
	result anygram.WebResult
	err    error
}

func fixture(client string) (anygram.WebRequest, Session) {
	r := anygram.WebRequest{Account: "19", Key: "check", Peer: "-1000000000123", Topic: "3", Message: "42", Client: client, Operation: "inspect"}
	s := Session{Profile: "isolated", Client: client, Build: "test", Account: r.Account}
	s.Observe = func(context.Context) (View, error) {
		return View{Account: r.Account, Profile: s.Profile, Build: s.Build, Peer: r.Peer, Topic: r.Topic, Authorized: true, Online: true, User: true, Kind: "channel", Tabs: 1}, nil
	}
	s.Read = func(context.Context, anygram.WebRequest) (Evidence, error) {
		return Evidence{Account: r.Account, Peer: r.Peer, Topic: r.Topic, Message: r.Message, Server: true}, nil
	}
	return r, s
}

func TestPeerKind(t *testing.T) {
	for id, want := range map[string]string{
		"0": "", "1099511627775": "user", "1099511627776": "",
		"-1007": "chat", "-1000000000000": "", "-1000000000001": "channel",
		"-1997852516352": "channel", "-1997852516353": "", "-2002147483649": "channel",
		"-4000000000000": "channel", "-4000000000001": "",
	} {
		if got := (anygram.WebRequest{Peer: id}).PeerKind(); got != want {
			t.Errorf("peerKind(%s) = %q, want %q", id, got, want)
		}
	}
}

func TestScope(t *testing.T) {
	r, s := fixture("a")
	if !matches(telegram+"/a/#123", telegram, "a") {
		t.Fatal("valid Telegram route refused")
	}
	for _, raw := range []string{"https://example.org/a/", telegram + ".example.org/a/", telegram + "/k/", telegram + "/%61/", "https://user@web.telegram.org/a/"} {
		if matches(raw, telegram, "a") {
			t.Fatal("unexpected route accepted")
		}
	}
	page := new(browser.Page) // Any registration would fail. These must stop at validation.
	for _, op := range []string{"send", "edit", "draft", "inspect"} {
		invalid := r
		invalid.Operation, invalid.Write, invalid.Text = op, true, "hello"
		if _, err := RegisterInspect(page, s, invalid, func(anygram.WebResult, error) {}); !errors.Is(err, anygram.ErrInvalid) {
			t.Fatal("accepted write")
		}
	}
	v, _ := s.Observe(t.Context())
	for _, change := range []func(*View){
		func(v *View) { v.Account = "20" }, func(v *View) { v.Profile = "other" }, func(v *View) { v.Build = "other" },
		func(v *View) { v.Peer = "20" }, func(v *View) { v.Topic = "4" }, func(v *View) { v.Tabs = 2 },
		func(v *View) { v.User = false }, func(v *View) { v.Kind = "chat" }, func(v *View) { v.Kind = "" },
		func(v *View) { v.Authorized = false }, func(v *View) { v.Online = false }, func(v *View) { v.Scheduled = true },
	} {
		bad := v
		change(&bad)
		s.Observe = func(context.Context) (View, error) { return bad, nil }
		if _, err := s.scope(t.Context(), r); err == nil {
			t.Fatal("wrong scope accepted")
		}
	}
}

// The integration test is opt-in outside CI. CI runs the binary with only
// loopback networking, using the same pinned image as the JS bridge.
func TestChromium(t *testing.T) {
	chrome := os.Getenv("ANYGRAM_TEST_CHROMIUM")
	if chrome == "" {
		t.Skip("requires an isolated Chromium fixture")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 40*time.Second)
	defer cancel()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		html := `<div data-testid="message" data-message-id="42">hello</div>`
		if r.URL.Path == "/k/" {
			html = `<div class="bubble" data-mid="4294967338">hello</div>`
		}
		if r.URL.Query().Has("duplicate") {
			html += html
		}
		if r.URL.Query().Has("hidden") {
			html = `<div style="opacity:0">` + html + "</div>"
		}
		fmt.Fprint(w, html)
	}))
	defer server.Close()
	page, err := browser.Launch(ctx, browser.Options{AllowedOrigins: []string{server.URL}, ExecutablePath: chrome})
	if err != nil {
		t.Fatal(err)
	}
	defer page.Close()
	for _, client := range []string{"a", "k"} {
		for _, scenario := range []string{"match", "duplicate", "hidden", "switched", "cached", "wrong-message", "pending", "wrong-topic", "changed-account", "navigate", "stop"} {
			t.Run(client+"/"+scenario, func(t *testing.T) {
				checkPage(t, ctx, page, server.URL, client, scenario)
			})
		}
	}
	// Leave a spent trigger installed and check a second one can still run.
	r, s := fixture("k")
	events := make(chan outcome, 2)
	for _, path := range []string{"first", "next"} {
		r.Key = path
		stop, err := register(page, s, r, func(result anygram.WebResult, err error) {
			events <- outcome{result, err}
		}, server.URL)
		if err != nil {
			t.Fatal(err)
		}
		defer stop()
		if err := page.Navigate(ctx, server.URL+"/k/?"+path); err != nil {
			t.Fatal(err)
		}
		select {
		case got := <-events:
			if got.err != nil || got.result.Key != path {
				t.Fatal("wrong trigger", got.err)
			}
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		}
	}
	if err := page.Shutdown(ctx); err != nil {
		t.Fatal(err)
	}
	select {
	case <-page.Done():
	default:
		t.Fatal("page worker still running")
	}
}

func checkPage(t *testing.T, ctx context.Context, page *browser.Page, origin, client, scenario string) {
	t.Helper()
	r, s := fixture(client)
	done := make(chan outcome, 1)
	started := make(chan struct{})
	read, observe := s.Read, s.Observe
	reads := 0
	s.Read = func(action context.Context, request anygram.WebRequest) (Evidence, error) {
		reads++
		close(started)
		e, err := read(action, request)
		switch scenario {
		case "cached":
			e.Server = false
		case "wrong-message":
			e.Message = "43"
		case "pending":
			e.Pending = true
		case "wrong-topic":
			e.Topic = "4"
		case "navigate", "stop":
			<-action.Done()
		}
		return e, err
	}
	views := 0
	s.Observe = func(action context.Context) (View, error) {
		v, err := observe(action)
		views++
		if scenario == "switched" && views == 2 {
			v.Profile = "other"
		}
		if scenario == "changed-account" && reads > 0 {
			v.Account = "20"
		}
		return v, err
	}
	stop, err := register(page, s, r, func(result anygram.WebResult, err error) { done <- outcome{result, err} }, origin)
	if err != nil {
		t.Fatal(err)
	}
	defer stop()
	target := origin + "/" + client + "/?" + scenario
	if err := page.Navigate(ctx, target); err != nil {
		t.Fatal(err)
	}
	if scenario == "navigate" || scenario == "stop" {
		select {
		case <-started:
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		}
		if scenario == "navigate" {
			if err := page.Navigate(ctx, target+"-new"); err != nil {
				t.Fatal(err)
			}
		} else {
			stop()
		}
	}
	select {
	case got := <-done:
		if scenario == "match" {
			if got.err != nil || got.result.State != "verified" || got.result.Message != "42" || got.result.Key != r.Key {
				t.Fatal("missing receipt", got.err)
			}
		} else if got.err == nil || got.result.State != "" {
			t.Fatal("unexpected receipt")
		}
		if (scenario == "navigate" || scenario == "stop") && !errors.Is(got.err, context.Canceled) {
			t.Fatal("missing cancellation")
		}
		want := 1
		if scenario == "duplicate" || scenario == "hidden" || scenario == "switched" {
			want = 0
		}
		if reads != want {
			t.Fatalf("expected %d API reads, got %d", want, reads)
		}
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
}
