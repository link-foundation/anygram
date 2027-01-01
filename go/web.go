package anygram

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"unicode/utf16"
	"unicode/utf8"
)

type WebRequest struct {
	Key       string `json:"key"`
	Account   string `json:"account"`
	Client    string `json:"client"`
	Operation string `json:"operation"`
	Peer      string `json:"peer"`
	Topic     string `json:"topic,omitempty"`
	Message   string `json:"message,omitempty"`
	Text      string `json:"text,omitempty"`
	Write     bool   `json:"write,omitempty"`
}
type WebResult struct {
	Peer        string `json:"peer,omitempty"`
	DraftDate   int32  `json:"draftDate,omitempty"`
	ScheduledAt int32  `json:"scheduledAt,omitempty"`
	Topic       string `json:"topic,omitempty"`
	Archived    *bool  `json:"archived,omitempty"`
	Key         string `json:"key"`
	State       string `json:"state"`
	Message     string `json:"message,omitempty"`
	ReplyTo     string `json:"replyTo,omitempty"`
	Pinned      *bool  `json:"pinned,omitempty"`
	Reaction    string `json:"reaction,omitempty"`
	Chosen      *bool  `json:"chosen,omitempty"`
}

// PeerKind returns the Telegram dialog kind or an empty string for an
// invalid or unsupported peer. Web A and K cannot open secret chats.
func (r WebRequest) PeerKind() string {
	id, err := strconv.ParseInt(r.Peer, 10, 64)
	if err != nil || strconv.FormatInt(id, 10) != r.Peer {
		return ""
	}
	switch {
	case UserDialog(id):
		return "user"
	case BasicDialog(id):
		return "chat"
	case ChannelDialog(id), MonoforumDialog(id):
		return "channel"
	}
	return ""
}

func units(s string) int64 {
	if !utf8.ValidString(s) {
		return -1
	}
	var count int64
	for _, r := range s {
		count += int64(utf16.RuneLen(r))
	}
	return count
}

func webMessageID(raw string) bool {
	id, err := strconv.ParseInt(raw, 10, 64)
	return err == nil && strconv.FormatInt(id, 10) == raw && ServerMessageId(id)
}

// Valid reports whether the request fits the web protocol before opening a page or helper.
func (r WebRequest) Valid() bool {
	account, err := strconv.ParseInt(r.Account, 10, 64)
	if (r.Client != "a" && r.Client != "k") || !ValidIntentSize(units(r.Key)) ||
		err != nil || !UserDialog(account) || strconv.FormatInt(account, 10) != r.Account || r.PeerKind() == "" ||
		(r.Topic != "" && !webMessageID(r.Topic)) {
		return false
	}
	if r.Operation == "draft" {
		return r.Write && r.Topic == "" && r.Message == "" && ValidTextSize(units(r.Text))
	}
	if r.Operation == "dialogs" || r.Operation == "archive" || r.Operation == "unarchive" {
		return r.Write == (r.Operation != "dialogs") && r.Text == "" && r.Message == "" && r.Topic == ""
	}
	if r.Operation == "send" || r.Operation == "search" {
		if r.Message != "" {
			return false
		}
	} else if !webMessageID(r.Message) {
		return false
	}
	switch r.Operation {
	case "reaction", "unreact":
		return r.Write && ValidReactionSize(units(r.Text))
	case "pin", "unpin":
		return r.Write && r.Text == ""
	case "search":
		return !r.Write && ValidTextSize(units(r.Text))
	case "thread":
		root, _ := strconv.ParseInt(r.Topic, 10, 64)
		reply, _ := strconv.ParseInt(r.Message, 10, 64)
		return !r.Write && r.Text == "" && root > 0 && root < reply
	case "inspect", "schedule":
		return !r.Write && r.Text == ""
	case "edit", "send", "reply":
		return r.Write && ValidTextSize(units(r.Text))
	default:
		return false
	}
}

// Web uses one trusted local helper per operation. Never retry on process exit.
func Web(ctx context.Context, executable string, request WebRequest) (WebResult, error) {
	var empty WebResult
	if !filepath.IsAbs(executable) || !request.Valid() {
		return empty, ErrInvalid
	}
	payload, err := json.Marshal(map[string]any{"version": 1, "request": request})
	if err != nil || len(payload) > 65536 {
		return empty, ErrInvalid
	}
	cmd := exec.CommandContext(ctx, executable)
	cmd.Env = []string{"PATH=" + os.Getenv("PATH")}
	cmd.Stdin = bytes.NewReader(payload)
	out, err := cmd.StdoutPipe()
	if err != nil {
		return empty, err
	}
	if err = cmd.Start(); err != nil {
		return empty, err
	}
	data, readErr := io.ReadAll(io.LimitReader(out, 4097))
	if readErr != nil || len(data) > 4096 {
		_ = cmd.Process.Kill()
	}
	err = cmd.Wait()
	if ctx.Err() != nil {
		return empty, ctx.Err()
	}
	if err != nil || readErr != nil || len(data) > 4096 {
		return empty, &Error{Stage: "bridge", Ambiguous: true}
	}
	return decodeWeb(data, request)
}

func decodeWeb(data []byte, request WebRequest) (WebResult, error) {
	var env, fields map[string]json.RawMessage
	unknown := &Error{Stage: "bridge", Ambiguous: true}
	if !utf8.Valid(data) || json.Unmarshal(data, &env) != nil || !uniqueFields(data) ||
		string(env["version"]) != "1" || json.Unmarshal(env["result"], &fields) != nil {
		return WebResult{}, unknown
	}
	// Struct decoding is case insensitive. Only project exact wire names
	// so an extension like "State" cannot override "state".
	var result WebResult
	for field, dest := range map[string]any{
		"scheduledAt": &result.ScheduledAt,
		"key":         &result.Key, "state": &result.State, "message": &result.Message,
		"peer": &result.Peer, "archived": &result.Archived, "replyTo": &result.ReplyTo,
		"reaction": &result.Reaction, "chosen": &result.Chosen, "pinned": &result.Pinned,
	} {
		if raw, ok := fields[field]; ok && json.Unmarshal(raw, dest) != nil {
			return WebResult{}, unknown
		}
	}
	if result.Key != request.Key {
		return WebResult{}, unknown
	}
	if result.State == "uncertain" {
		return WebResult{Key: request.Key, State: result.State}, nil
	}
	if request.Operation == "schedule" {
		if result.ScheduledAt <= 0 {
			return WebResult{}, unknown
		}
	} else if fields["scheduledAt"] != nil {
		return WebResult{}, unknown
	}
	for field, want := range map[string]string{"account": request.Account, "peer": request.Peer, "topic": request.Topic, "client": request.Client, "operation": request.Operation} {
		if raw, present := fields[field]; present {
			var got string
			if want == "" || json.Unmarshal(raw, &got) != nil || got != want {
				return WebResult{}, unknown
			}
		}
	}
	if request.Operation == "draft" {
		if result.State != "verified" || result.Peer != request.Peer || fields["message"] != nil || json.Unmarshal(fields["draftDate"], &result.DraftDate) != nil || result.DraftDate <= 0 {
			return WebResult{}, unknown
		}
		return WebResult{Key: request.Key, State: result.State, Peer: result.Peer, DraftDate: result.DraftDate}, nil
	}
	if request.Operation == "dialogs" || request.Operation == "archive" || request.Operation == "unarchive" {
		if result.State != "verified" || result.Peer != request.Peer || result.Archived == nil || (request.Operation != "dialogs" && *result.Archived != (request.Operation == "archive")) {
			return WebResult{}, unknown
		}
		if fields["message"] != nil {
			return WebResult{}, unknown
		}
		return WebResult{Key: request.Key, State: result.State, Peer: result.Peer, Archived: result.Archived}, nil
	}
	result.Peer, result.Archived = "", nil
	if result.State != "verified" || !webMessageID(result.Message) {
		return WebResult{}, unknown
	}
	if request.Operation == "reaction" || request.Operation == "unreact" {
		if result.Reaction != request.Text || result.Chosen == nil || *result.Chosen != (request.Operation == "reaction") {
			return WebResult{}, unknown
		}
	} else {
		result.Reaction, result.Chosen = "", nil
	}
	if request.Operation == "pin" || request.Operation == "unpin" {
		if result.Pinned == nil || *result.Pinned != (request.Operation == "pin") {
			return WebResult{}, unknown
		}
	} else {
		result.Pinned = nil
	}
	switch request.Operation {
	case "thread":
		if fields["topic"] == nil || request.Message != result.Message {
			return WebResult{}, unknown
		}
		result.Topic, result.ReplyTo = request.Topic, ""
	case "reply":
		if result.ReplyTo != request.Message || result.Message == request.Message {
			return WebResult{}, unknown
		}
	case "send", "search":
		if fields["replyTo"] != nil {
			return WebResult{}, unknown
		}
	default:
		if request.Message != result.Message {
			return WebResult{}, unknown
		}
		result.ReplyTo = ""
	}
	return result, nil
}
