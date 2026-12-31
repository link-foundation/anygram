package sdktest

import (
	"bytes"
	"encoding/json"
	"os"
	"testing"
)

func Mutations(t *testing.T, path string) [][]json.RawMessage {
	t.Helper()
	data, err := os.ReadFile(path)
	var cases [][]json.RawMessage
	if err != nil || json.Unmarshal(data, &cases) != nil || len(cases) != 114 {
		t.Fatal(err, len(cases))
	}
	return cases
}

// Use the same positive example in the full dispatch and receipt suites.
func Response(t *testing.T, cases [][]json.RawMessage, name string, params map[string]any, fallback string) string {
	t.Helper()
	for _, row := range cases {
		if string(row[0]) == `"`+name+`"` && string(row[3]) == `"ok"` {
			var result bytes.Buffer
			if json.Unmarshal(row[1], &params) != nil || json.Compact(&result, row[2]) != nil {
				t.Fatal(name)
			}
			return result.String()
		}
	}
	return fallback
}
