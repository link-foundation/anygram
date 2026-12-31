// Package sdk checks results shared by the optional Bot API bindings.
package sdk

import (
	"context"
	"errors"

	"github.com/link-foundation/anygram/go"
)

// Failure keeps provider data out of the returned error. A lost or invalid
// provider status cannot establish that a write was rejected.
func Failure(err error, code, seconds int64) error {
	var checked *anygram.Error
	if errors.As(err, &checked) {
		return checked
	}
	switch {
	case errors.Is(err, context.Canceled):
		return context.Canceled
	case errors.Is(err, context.DeadlineExceeded):
		return context.DeadlineExceeded
	case !anygram.ValidProviderFailure(code, seconds):
		return &anygram.Error{Stage: "response", Ambiguous: true}
	}
	return &anygram.Error{Code: int(code), Stage: "response", RetryAfterMs: anygram.RetryMilliseconds(seconds), Ambiguous: anygram.ServerFailure(code)}
}

func CheckMessage(id, chat int64, text string, wantChat int64, wantText string) error {
	if !anygram.ServerMessageId(id) || chat != wantChat || text != wantText {
		return &anygram.Error{Stage: "response", Ambiguous: true}
	}
	return nil
}
