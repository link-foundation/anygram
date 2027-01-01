// Package commander provides read-only Telegram Web message inspection through
// Browser Commander's Go Chromium binding. The host owns login and API access.
package commander

import (
	"context"
	"net/url"
	"strconv"
	"sync/atomic"

	"github.com/chromedp/chromedp"
	"github.com/link-foundation/anygram/go"
	browser "github.com/link-foundation/browser-commander"
)

const telegram = "https://web.telegram.org"

// View is an authenticated observation from the host, independent of message text.
// User means an interactive user session. Kind identifies the active peer as
// "user", "chat" or "channel" (including supergroups).
type View struct {
	Account, Profile, Build, Peer, Topic, Kind string
	User, Authorized, Online, Scheduled        bool
	Tabs                                       int
}

// Evidence comes from a fresh, independently paced API read. A cached item,
// optimistic bubble or an allocated local ID cannot establish this fact.
type Evidence struct {
	Account, Peer, Topic, Message string
	Server, Pending               bool
}

// Session binds one isolated profile to one user and client build. Both
// callbacks must stop on cancellation. Read must use the account's rate limiter.
type Session struct {
	Account, Profile, Client, Build string
	Observe                         func(context.Context) (View, error)
	Read                            func(context.Context, anygram.WebRequest) (Evidence, error)
}

// RegisterInspect handles the first matching future navigation only. Register
// before navigating the page. Always call the returned unregister function
// and close the page. Report must return promptly and must not close the page
// synchronously from the trigger worker.
func RegisterInspect(page *browser.Page, s Session, r anygram.WebRequest, report func(anygram.WebResult, error)) (func(), error) {
	return register(page, s, r, report, telegram)
}

func register(page *browser.Page, s Session, r anygram.WebRequest, report func(anygram.WebResult, error), origin string) (func(), error) {
	if page == nil || report == nil || s.Observe == nil || s.Read == nil ||
		s.Account != r.Account || s.Profile == "" || s.Client != r.Client || s.Build == "" ||
		r.Operation != "inspect" || !r.Valid() || peerKind(r.Account) != "user" || peerKind(r.Peer) == "" {
		return nil, anygram.ErrInvalid
	}
	match := func(raw string) bool { return matches(raw, origin, s.Client) }
	// Commander stops at the first match. A spent trigger must let later
	// registrations see subsequent loads even before the host unregisters.
	var spent atomic.Bool
	return page.Register(func(raw string) bool {
		return !spent.Load() && match(raw)
	}, func(ctx context.Context, _ string) {
		if spent.Swap(true) {
			return
		}
		result, err := s.inspect(ctx, r, match)
		if ctx.Err() != nil {
			report(anygram.WebResult{}, ctx.Err())
			return
		}
		report(result, err)
	})
}

func matches(raw, origin, client string) bool {
	u, err := url.Parse(raw)
	return err == nil && u.User == nil && u.Scheme+"://"+u.Host == origin && u.EscapedPath() == "/"+client+"/"
}

// Telegram dialog IDs use an arithmetic offset for channels and supergroups.
// See https://core.telegram.org/api/bots/ids and src/account-target.js.
func peerKind(peer string) string {
	id, err := strconv.ParseInt(peer, 10, 64)
	if err != nil {
		return ""
	}
	switch {
	case id > 0 && id <= 1099511627775:
		return "user"
	case id < 0 && id > -1000000000000:
		return "chat"
	case id >= -1997852516352 && id <= -1000000000001,
		id >= -4000000000000 && id <= -2002147483649:
		return "channel"
	}
	return ""
}

func (s Session) scope(ctx context.Context, r anygram.WebRequest) (View, error) {
	v, err := s.Observe(ctx)
	if err != nil || ctx.Err() != nil || !v.User || !v.Authorized || !v.Online || v.Scheduled || v.Tabs != 1 ||
		v.Kind == "" || v.Kind != peerKind(r.Peer) || v.Account != s.Account || v.Profile != s.Profile ||
		v.Build != s.Build || v.Peer != r.Peer || v.Topic != r.Topic {
		return View{}, &anygram.Error{Stage: "web-scope"}
	}
	return v, nil
}

func (s Session) inspect(ctx context.Context, r anygram.WebRequest, match func(string) bool) (anygram.WebResult, error) {
	var empty anygram.WebResult
	first, err := s.scope(ctx, r)
	if err != nil {
		return empty, err
	}
	check := func() bool {
		if ctx.Err() != nil {
			return false
		}
		snapshot, err := chromedp.Run(ctx, chromedp.Evaluate[struct {
			URL    string `json:"url"`
			Unique bool   `json:"unique"`
		}](query(r, first.Kind == "channel")))
		return err == nil && snapshot.Unique && match(snapshot.URL)
	}
	if !check() {
		return empty, &anygram.Error{Stage: "web-target"}
	}
	if current, err := s.scope(ctx, r); err != nil || first != current {
		return empty, &anygram.Error{Stage: "web-scope"}
	}
	e, err := s.Read(ctx, r)
	if err != nil || !e.Server || e.Pending || e.Account != r.Account || e.Peer != r.Peer ||
		e.Topic != r.Topic || e.Message != r.Message || !check() {
		return empty, &anygram.Error{Stage: "web-evidence"}
	}
	if last, err := s.scope(ctx, r); err != nil || first != last || ctx.Err() != nil {
		return empty, &anygram.Error{Stage: "web-scope"}
	}
	return anygram.WebResult{Key: r.Key, State: "verified", Message: r.Message}, nil
}

// Only a validated numeric ID enters the expression. Scope, credentials,
// selectors from the host and message contents never enter page code.
func query(r anygram.WebRequest, channel bool) string {
	id, _ := strconv.ParseInt(r.Message, 10, 64)
	selector := `[data-testid="message"][data-message-id="` + strconv.FormatInt(id, 10) + `"]`
	if r.Client == "k" {
		if channel {
			id += 1 << 32
		}
		selector = `.bubble[data-mid="` + strconv.FormatInt(id, 10) + `"]`
	}
	return `(()=>{const items=document.querySelectorAll('` + selector + `');
    return {url:location.href,unique:items.length===1 && items[0].getClientRects().length>0 &&
      items[0].checkVisibility({opacityProperty:true,visibilityProperty:true})}})()`
}
