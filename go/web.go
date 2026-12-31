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
	Key     string `json:"key"`
	State   string `json:"state"`
	Message string `json:"message,omitempty"`
}

// Web uses one trusted local helper per operation. Never retry on process exit.
func Web(ctx context.Context, executable string, request WebRequest) (WebResult, error) {
	var empty WebResult
	if !filepath.IsAbs(executable) || request.Key == "" {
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
	var env struct {
		Version int
		Result  WebResult
	}
	unknown := &Error{Stage: "bridge", Ambiguous: true}
	if json.Unmarshal(data, &env) != nil || env.Version != 1 || env.Result.Key != request.Key {
		return WebResult{}, unknown
	}
	result := env.Result
	if result.State == "uncertain" {
		return WebResult{Key: request.Key, State: result.State}, nil
	}
	id, err := strconv.ParseInt(result.Message, 10, 64)
	if result.State != "verified" || err != nil || strconv.FormatInt(id, 10) != result.Message || !ServerMessageId(id) || (request.Operation != "send" && request.Message != result.Message) {
		return WebResult{}, unknown
	}
	return result, nil
}
