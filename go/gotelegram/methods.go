package gotelegram

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"reflect"
	"strings"

	"github.com/go-telegram/bot"
	"github.com/link-foundation/anygram/go"
	"github.com/link-foundation/anygram/go/internal/sdk"
)

// NewMethods binds Anygram's named requests to the public typed SDK methods.
// A caller-owned bot cannot supply the pre-send and raw response checks.
// Each getUpdates call has a private, single-request polling lifetime.
func NewMethods(token string, transport http.RoundTripper) (anygram.Methods, error) {
	if !anygram.ValidBotToken(token) {
		return anygram.Methods{}, anygram.ErrInvalid
	}
	httpClient := sdk.HTTPClient(transport)
	httpClient.Transport = verification{httpClient.Transport}
	client, err := bot.New(token, bot.WithSkipGetMe(), bot.WithErrorsHandler(func(error) {}),
		bot.WithHTTPClient(httpClient.Timeout, httpClient))
	if err != nil {
		return anygram.Methods{}, anygram.ErrInvalid
	}
	return anygram.MultipartMethods(func(ctx context.Context, name string, values map[string]string, files map[string]anygram.Upload) (json.RawMessage, error) {
		call := &request{method: name, fields: values, files: files, omitted: map[string]bool{}}
		if name == "getUpdates" {
			return pollOnce(ctx, token, httpClient, call)
		}
		return invoke(ctx, client, call)
	}), nil
}

type key struct{}
type request struct {
	method  string
	fields  map[string]string
	files   map[string]anygram.Upload
	omitted map[string]bool
	sent    bool
	result  json.RawMessage
}

func invoke(ctx context.Context, client *bot.Bot, call *request) (json.RawMessage, error) {
	name := strings.ToUpper(call.method[:1]) + call.method[1:]
	if name == "LogOut" {
		name = "Logout"
	}
	// The name comes exclusively from generated Methods, never a caller string.
	method := reflect.ValueOf(client).MethodByName(name)
	if !method.IsValid() {
		return nil, anygram.ErrInvalid
	}
	signature := method.Type()
	if signature.NumIn() < 1 || signature.NumIn() > 2 || signature.In(0) != reflect.TypeFor[context.Context]() ||
		signature.NumOut() != 2 || signature.Out(1) != reflect.TypeFor[error]() {
		return nil, anygram.ErrInvalid
	}
	args := []reflect.Value{reflect.ValueOf(context.WithValue(ctx, key{}, call))}
	if signature.NumIn() == 2 {
		param := signature.In(1)
		if param.Kind() != reflect.Pointer || param.Elem().Kind() != reflect.Struct {
			return nil, anygram.ErrInvalid
		}
		params, err := call.params(param.Elem())
		if err != nil {
			return nil, err
		}
		args = append(args, params)
	}
	out := method.Call(args)
	if err, _ := out[1].Interface().(error); err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		if !call.sent {
			return nil, anygram.ErrInvalid
		}
		return nil, failure(err)
	}
	if call.result == nil {
		return nil, &anygram.Error{Stage: "response", Ambiguous: true}
	}
	return call.result, nil
}

type verification struct{ http.RoundTripper }

// Refuse a changed method, dropped options or different file before any bytes
// reach the network. Some SDK fields omit explicit false and zero values.
func (v verification) RoundTrip(req *http.Request) (*http.Response, error) {
	call, _ := req.Context().Value(key{}).(*request)
	var checked *http.Request
	if call != nil && !call.sent {
		checked = call.prepare(req)
	}
	if checked != req && req.Body != nil {
		req.Body.Close()
	}
	if checked == nil {
		return nil, anygram.ErrInvalid
	}
	call.sent = true
	res, err := v.RoundTripper.RoundTrip(checked)
	if err != nil {
		return nil, err
	}
	// The inner transport has bounded and validated the envelope. Keep the
	// original result alongside SDK decoding for extensions and exact integers.
	var wire bytes.Buffer
	defer res.Body.Close()
	var body map[string]json.RawMessage
	if _, err = wire.ReadFrom(res.Body); err != nil || json.Unmarshal(wire.Bytes(), &body) != nil {
		return nil, &anygram.Error{Stage: "response", Ambiguous: true}
	}
	call.result = body["result"]
	res.Body = io.NopCloser(&wire)
	return res, nil
}
