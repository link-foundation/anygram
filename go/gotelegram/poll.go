package gotelegram

import (
	"context"
	"encoding/json"
	"net/http"
	"strconv"
	"time"

	"github.com/go-telegram/bot"
	"github.com/go-telegram/bot/models"
	"github.com/link-foundation/anygram/go"
)

// The SDK only exports a continuous poller. Stop it on its first completed
// exchange, including HTTP and transport failures. No subsequent offset can
// acknowledge the caller's batch. Start joins the producer and its worker.
type singlePoll struct {
	client  *http.Client
	stop    context.CancelFunc
	err     error
	invalid bool
}

func (p *singlePoll) Do(req *http.Request) (*http.Response, error) {
	defer p.stop()
	res, err := p.client.Do(req)
	p.err = err
	return res, err
}

func pollOnce(ctx context.Context, token string, client *http.Client, r *request) (json.RawMessage, error) {
	var offset, seconds int64
	var allowed bot.AllowedUpdates
	for name, value := range r.fields {
		switch name {
		case "offset", "limit", "timeout":
			n, err := strconv.ParseInt(value, 10, 32)
			if err != nil || strconv.FormatInt(n, 10) != value {
				return nil, anygram.ErrInvalid
			}
			switch name {
			case "limit":
				if n < 1 || n > 100 {
					return nil, anygram.ErrInvalid
				}
				// The SDK has no public option for this field.
				r.omitted[name] = true
			case "offset":
				offset = n
			case "timeout":
				if n < 0 || n >= int64(client.Timeout/time.Second) {
					return nil, anygram.ErrInvalid
				}
				seconds = n
			}
			if n == 0 {
				r.omitted[name] = true
			}
		case "allowed_updates":
			if json.Unmarshal([]byte(value), &allowed) != nil || allowed == nil {
				return nil, anygram.ErrInvalid
			}
		default:
			return nil, anygram.ErrInvalid
		}
	}
	if len(r.files) > 0 {
		return nil, anygram.ErrInvalid
	}
	run, stop := context.WithCancel(context.WithValue(ctx, key{}, r))
	defer stop()
	poll := &singlePoll{client: client, stop: stop}
	instance, err := bot.New(token, bot.WithSkipGetMe(), bot.WithWorkers(1), bot.WithUpdatesChannelCap(0),
		bot.WithInitialOffset(offset-1), bot.WithAllowedUpdates(allowed),
		bot.WithHTTPClient(time.Duration(seconds+1)*time.Second, poll),
		bot.WithErrorsHandler(func(error) { poll.invalid = true }), bot.WithDefaultHandler(func(context.Context, *bot.Bot, *models.Update) {}))
	if err != nil {
		return nil, anygram.ErrInvalid
	}
	instance.Start(run)
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if !r.sent {
		return nil, anygram.ErrInvalid
	}
	if poll.err != nil {
		return nil, failure(poll.err)
	}
	if poll.invalid {
		return nil, &anygram.Error{Stage: "response", Ambiguous: true}
	}
	return r.result, nil
}
