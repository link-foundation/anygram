package anygram

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestContract(t *testing.T) {
	b, err := os.ReadFile("testdata/delivery.lino")
	if err != nil {
		t.Fatal(err)
	}
	for _, line := range strings.Split(strings.TrimSpace(string(b)), "\n")[1:] {
		fields := strings.Fields(line)
		var v []int64
		for _, s := range fields[1 : len(fields)-1] {
			n, err := strconv.ParseInt(s, 10, 64)
			if err != nil {
				t.Fatal(err)
			}
			v = append(v, n)
		}
		var got any
		switch fields[0] {
		case "revoked":
			got = Revoked(v[0])
		case "flood":
			got = Flood(v[0])
		case "serverFailure":
			got = ServerFailure(v[0])
		case "newer":
			got = Newer(v[0], v[1])
		case "inWindow":
			got = InWindow(v[0], v[1], v[2])
		case "userDialog":
			got = UserDialog(v[0])
		case "basicDialog":
			got = BasicDialog(v[0])
		case "channelDialog":
			got = ChannelDialog(v[0])
		case "monoforumDialog":
			got = MonoforumDialog(v[0])
		case "validMessageId":
			got = ValidMessageId(v[0])
		case "validIntentSize":
			got = ValidIntentSize(v[0])
		case "validRecordSize":
			got = ValidRecordSize(v[0])
		case "validRecordShape":
			got = ValidRecordShape(v[0], v[1])
		case "validRecordDepth":
			got = ValidRecordDepth(v[0])
		case "fitsChunk":
			got = FitsChunk(v[0], v[1], v[2])
		case "validReactionSize":
			got = ValidReactionSize(v[0])
		case "validTextSize":
			got = ValidTextSize(v[0])
		case "validBotId":
			got = ValidBotId(v[0])
		case "serverMessageId":
			got = ServerMessageId(v[0])
		case "retryMilliseconds":
			got = RetryMilliseconds(v[0])
		case "validReplyTarget":
			got = ValidReplyTarget(v[0], v[1], v[2], v[3])
		case "validMessageBatchSize":
			got = ValidMessageBatchSize(v[0])
		case "validAlbumSize":
			got = ValidAlbumSize(v[0])
		case "validEditTarget":
			got = ValidEditTarget(v[0], v[1], v[2])
		case "validBotResult":
			got = ValidBotResult(v[0], v[1])
		case "validProviderFailure":
			got = ValidProviderFailure(v[0], v[1])
		case "stalePollOffset":
			got = StalePollOffset(v[0])
		case "nextOffset":
			got = NextOffset(v[0])
		}
		if fmt.Sprint(got) != fields[len(fields)-1] {
			t.Fatal(line)
		}
	}
}

type responder func(*http.Request) (*http.Response, error)

func (f responder) RoundTrip(req *http.Request) (*http.Response, error) { return f(req) }
func TestBot(t *testing.T) {
	calls := 0
	client, err := NewBot("1:fixture", responder(func(req *http.Request) (*http.Response, error) {
		calls++
		body, _ := io.ReadAll(req.Body)
		if !strings.Contains(string(body), "-1001234567890") {
			t.Fatal(string(body))
		}
		return &http.Response{StatusCode: 429, Body: io.NopCloser(strings.NewReader(`{"ok":false,"error_code":429,"parameters":{"retry_after":7}}`))}, nil
	}))
	if err != nil {
		t.Fatal(err)
	}
	_, err = client.SendMessage(context.Background(), -1001234567890, "🙂")
	var failure *Error
	if !errors.As(err, &failure) || failure.RetryAfterMs != 7000 || failure.Ambiguous {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err = client.Call(ctx, "getMe", nil); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	client.Close()
	if _, err = client.Call(context.Background(), "getMe", nil); !errors.Is(err, ErrClosed) || calls != 1 {
		t.Fatal(err)
	}
}

func TestWebEvidence(t *testing.T) {
	req := WebRequest{Key: "a", Message: "2", Operation: "edit"}
	for _, response := range []string{"", `{"version":1,"result":{"key":"a","state":"failed","State":"verified","message":"2"}}`, `{"version":1,"result":{"key":"b","state":"verified","message":"2"}}`, `{"version":1,"result":{"key":"a","state":"verified","message":"3"}}`} {
		if _, err := decodeWeb([]byte(response), req); err == nil {
			t.Fatal(response)
		}
	}
	if _, err := decodeWeb([]byte(`{"version":1,"result":{"key":"a","state":"verified","message":"2"}}`), req); err != nil {
		t.Fatal(err)
	}
}

// The workspace CI sets this path. The standalone Go module needs no Node installation.
func TestBridge(t *testing.T) {
	path := os.Getenv("ANYGRAM_TEST_HELPER")
	if path == "" {
		t.Skip("workspace helper not configured")
	}
	for _, client := range []string{"a", "k"} {
		search := WebRequest{Account: "1", Client: client, Peer: "-100", Operation: "search", Text: "🙂", Key: "find"}
		found, searchErr := Web(context.Background(), path, search)
		if searchErr != nil || found.Message != "7" || found.State != "verified" {
			t.Fatal(found, searchErr)
		}
		search.Key = "wrong"
		if _, err := Web(context.Background(), path, search); err == nil {
			t.Fatal("accepted invalid search ID")
		}
		schedule := WebRequest{Account: "1", Client: client, Peer: "-100", Operation: "schedule", Message: "7", Key: "find"}
		scheduled, scheduleErr := Web(context.Background(), path, schedule)
		if scheduleErr != nil || scheduled.Message != "7" || scheduled.ScheduledAt != 2147483646 {
			t.Fatal("scheduled item", scheduled, scheduleErr)
		}
		thread := WebRequest{Account: "1", Client: client, Peer: "-100", Operation: "thread", Topic: "5", Message: "7", Key: "find"}
		reply, err := Web(context.Background(), path, thread)
		if err != nil || reply.State != "verified" || reply.Topic != "5" || reply.Message != "7" {
			t.Fatal(reply, err)
		}
		for _, key := range []string{"absent", "wrong", "other"} {
			schedule.Key = key
			if _, err := Web(context.Background(), path, schedule); err == nil {
				t.Fatal("accepted mismatched schedule", key)
			}
			thread.Key = key
			if _, err := Web(context.Background(), path, thread); err == nil {
				t.Fatal("accepted mismatched thread", key)
			}
		}
		request := WebRequest{Account: "1", Client: client, Peer: "-100", Operation: "edit", Message: "7", Text: "🙂", Write: true}
		if browser := os.Getenv("ANYGRAM_TEST_BROWSER"); browser != "" {
			edit := request
			edit.Key, edit.Account, edit.Peer, edit.Message = "matrix", "11", "-1000000000123", "42"
			receipt, err := Web(context.Background(), browser, edit)
			if err != nil || receipt.State != "verified" || receipt.Message != "42" || receipt.Key != "matrix" {
				t.Fatal(client, receipt, err)
			}
		}
		for key, state := range map[string]string{"ok": "verified", "pending": "uncertain", "wrong": "", "duplicate": "", "account": "", "client": "", "peer": "", "topic": "", "operation": ""} {
			request.Key = key
			got, err := Web(context.Background(), path, request)
			if (err != nil) != (state == "") || got.State != state || (got.Message == "7") != (state == "verified") {
				t.Fatal(key, got, err)
			}
		}
		request.Operation, request.Key = "reply", "reply"
		got, err := Web(context.Background(), path, request)
		if err != nil || got.State != "verified" || got.Message != "8" || got.ReplyTo != "7" {
			t.Fatal(got, err)
		}
		for _, key := range []string{"same-id", "wrong-parent"} {
			request.Key = key
			var failure *Error
			if _, err = Web(context.Background(), path, request); !errors.As(err, &failure) || !failure.Ambiguous {
				t.Fatal(key, err)
			}
		}
		for _, op := range []string{"reaction", "unreact"} {
			request.Operation, request.Key = op, "ok"
			got, err := Web(context.Background(), path, request)
			if err != nil || got.Chosen == nil || *got.Chosen != (op == "reaction") || got.Reaction != request.Text || got.Message != "7" {
				t.Fatal(op, got, err)
			}
			for _, key := range []string{"absent", "inverse", "other", "wrong"} {
				request.Key = key
				var failure *Error
				if _, err = Web(context.Background(), path, request); !errors.As(err, &failure) || !failure.Ambiguous {
					t.Fatal(op, key, err)
				}
			}
		}
		request.Text = ""
		for _, op := range []string{"pin", "unpin"} {
			request.Operation, request.Key = op, "ok"
			got, err := Web(context.Background(), path, request)
			if err != nil || got.Pinned == nil || *got.Pinned != (op == "pin") || got.Message != "7" {
				t.Fatal(op, got, err)
			}
			for _, key := range []string{"absent", "inverse", "wrong"} {
				request.Key = key
				var failure *Error
				if _, err = Web(context.Background(), path, request); !errors.As(err, &failure) || !failure.Ambiguous {
					t.Fatal(op, key, err)
				}
			}
		}
		request.Operation, request.Key, request.Message, request.Text = "draft", "ok", "", "🙂"
		got, err = Web(context.Background(), path, request)
		if err != nil || got.Peer != request.Peer || got.DraftDate != 12 {
			t.Fatal(got, err)
		}
		for _, key := range []string{"wrong", "absent", "type", "zero", "overflow", "scoped"} {
			request.Key = key
			var failure *Error
			if _, err = Web(context.Background(), path, request); !errors.As(err, &failure) || !failure.Ambiguous {
				t.Fatal(key, err)
			}
		}
		request.Text = ""
		for _, op := range []string{"dialogs", "archive", "unarchive"} {
			request.Write = op != "dialogs"
			invalid := "inverse"
			if !request.Write {
				invalid = "type"
			}
			request.Operation, request.Key, request.Message = op, "ok", ""
			got, err := Web(context.Background(), path, request)
			if err != nil || got.Peer != request.Peer || got.Archived == nil || *got.Archived != (op == "archive") || got.Message != "" {
				t.Fatal(op, got, err)
			}
			for _, key := range []string{"absent", invalid, "wrong", "scoped"} {
				request.Key = key
				var failure *Error
				if _, err = Web(context.Background(), path, request); !errors.As(err, &failure) || !failure.Ambiguous {
					t.Fatal(op, key, err)
				}
			}
			request.Topic = "7"
			if request.Valid() {
				t.Fatal("archive accepted topic")
			}
			request.Topic = ""
		}

	}
}

func TestProviderReasons(t *testing.T) {
	data, err := os.ReadFile("testdata/errors.lino")
	if err != nil {
		t.Fatal(err)
	}
	count := 0
	for _, line := range strings.Split(string(data), "\n") {
		f := strings.Fields(line)
		if len(f) == 0 || f[0] != "status" {
			continue
		}
		count++
		code, err := strconv.Atoi(f[1])
		if err != nil {
			t.Fatal(err)
		}
		_, err = envelope([]byte(fmt.Sprintf(`{"ok":false,"error_code":%d}`, code)), code)
		var e *Error
		if !errors.As(err, &e) || e.Reason(false) != f[2] || e.Reason(true) != f[3] {
			t.Fatal(line, err)
		}
	}
	if count != 7 {
		t.Fatal(count)
	}
}

func TestSendDestination(t *testing.T) {
	data, err := os.ReadFile("testdata/bot-wire.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixtures []json.RawMessage
	if err := json.Unmarshal(data, &fixtures); err != nil {
		t.Fatal(err)
	}
	calls := 0
	client, err := NewBot("1:fixture", responder(func(req *http.Request) (*http.Response, error) {
		body := fixtures[calls]
		calls++
		return &http.Response{StatusCode: 200, Body: io.NopCloser(bytes.NewReader(body))}, nil
	}))
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	send := func() error {
		_, err := client.SendMessage(context.Background(), -1001234567890, "🙂")
		return err
	}
	if err := send(); err != nil {
		t.Fatal(err)
	}
	var failure *Error
	if err := send(); !errors.As(err, &failure) || failure.RetryAfterMs != 7000 {
		t.Fatal(err)
	}
	if err := send(); !errors.As(err, &failure) || !failure.Ambiguous || calls != 3 {
		t.Fatal("accepted wrong peer", err)
	}
	if _, err := client.GetMe(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := send(); !errors.As(err, &failure) || !failure.Ambiguous || calls != 5 {
		t.Fatal("accepted wrong text", err)
	}
	for range fixtures[5:] {
		if _, err = client.GetMe(context.Background()); !errors.As(err, &failure) || failure.Stage != "response" {
			t.Fatal("accepted invalid bot", err)
		}
	}
}

func TestRejectBeforeHelperStart(t *testing.T) {
	missing := t.TempDir() + "/missing"
	for _, change := range []func(*WebRequest){
		func(r *WebRequest) { r.Write = false },
		func(r *WebRequest) { r.Message = "2147483648" },
		func(r *WebRequest) { r.Peer = "-9223372036854775809" },
		func(r *WebRequest) { r.Account = "1099511627776" },
		func(r *WebRequest) { r.Peer = "-1997852516353" },
		func(r *WebRequest) { r.Account = "01" },
		func(r *WebRequest) { r.Topic = "-1" },
		func(r *WebRequest) { r.Topic = "2147483648" },
		func(r *WebRequest) { r.Text = strings.Repeat("🙂", 2049) },
		func(r *WebRequest) { r.Key = strings.Repeat("🙂", 65) },
		func(r *WebRequest) { r.Operation = "delete" },
		func(r *WebRequest) { r.Operation = "reaction"; r.Text = strings.Repeat("🙂", 17) },
	} {
		request := WebRequest{Key: "ok", Account: "1", Client: "a", Peer: "-100", Operation: "edit", Message: "7", Text: "🙂", Write: true}
		change(&request)
		if _, err := Web(context.Background(), missing, request); !errors.Is(err, ErrInvalid) {
			t.Fatal(err)
		}
	}
}

func TestPollOffsetExpiry(t *testing.T) {
	data, err := os.ReadFile("testdata/polling.lino")
	if err != nil {
		t.Fatal(err)
	}
	rows := strings.Split(strings.TrimSpace(string(data)), "\n")[1:]
	var clock time.Time
	var consumed []int64
	step := func() []string {
		f := strings.Fields(rows[0])
		elapsed, err := strconv.ParseInt(f[1], 10, 64)
		if err != nil {
			t.Fatal(err)
		}
		clock = time.UnixMilli(elapsed)
		return f
	}
	step()
	client, err := NewBot("1:fixture", responder(func(req *http.Request) (*http.Response, error) {
		if len(rows) == 0 {
			t.Fatal("extra poll")
		}
		f := step()
		var body map[string]int64
		if err := json.NewDecoder(req.Body).Decode(&body); err != nil || fmt.Sprint(body["offset"]) != f[2] {
			t.Fatal(f, body, err)
		}
		rows = rows[1:]
		batch := "[]"
		if len(f) == 4 {
			batch = "[{\"update_id\":" + f[3] + "}]"
		} else {
			step()
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"ok":true,"result":` + batch + "}"))}, nil
	}))
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	err = client.listen(context.Background(), 0, func(update json.RawMessage) error {
		var item map[string]int64
		if err := json.Unmarshal(update, &item); err != nil {
			return err
		}
		consumed = append(consumed, item["update_id"])
		if len(rows) == 0 {
			return io.EOF
		}
		step()
		return nil
	}, func() time.Time { return clock })
	if err != io.EOF || fmt.Sprint(consumed) != "[727334707 117314199 117314200]" {
		t.Fatal(err, consumed)
	}
}

func TestErrorEnvelopes(t *testing.T) {
	data, err := os.ReadFile("testdata/envelopes.json")
	if err != nil {
		t.Fatal(err)
	}
	var rows [][]json.RawMessage
	if err := json.Unmarshal(data, &rows); err != nil || len(rows) != 24 {
		t.Fatal(err, len(rows))
	}
	for index, row := range rows {
		status, err := strconv.Atoi(string(row[0]))
		if err != nil {
			t.Fatal(err)
		}
		wire := row[1]
		if wire[0] == '"' {
			var text string
			if err := json.Unmarshal(wire, &text); err != nil {
				t.Fatal(err)
			}
			wire = []byte(text)
		}
		_, err = envelope(wire, status)
		var provider *Error
		if !errors.As(err, &provider) || strconv.Quote(provider.Reason(true)) != string(row[2]) || fmt.Sprint(provider.RetryAfterMs) != string(row[3]) {
			t.Errorf("unexpected outcome for case %d", index)
		}
	}
}

func TestWireIntegers(t *testing.T) {
	raw, err := envelope([]byte(`{"ok":true,"result":{"new":9007199254740993}}`), 200)
	if err != nil || string(raw) != `{"new":9007199254740993}` {
		t.Fatal(string(raw), err)
	}
	_, err = envelope([]byte("{\"ok\":true,\"result\":\"\xff\"}"), 200)
	if err == nil {
		t.Fatal("accepted invalid UTF-8")
	}
}

func TestInvalidResultKinds(t *testing.T) {
	for _, raw := range []string{`[{},null]`, `1.2`, `9223372036854775808`, `null`} {
		if resultKind(json.RawMessage(raw)) != 0 {
			t.Fatal(raw)
		}
	}
}
