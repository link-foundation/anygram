package anygram

import (
	"bytes"
	"encoding/json"
)

// Inspect already validated JSON before relying on map or struct decoding.
// Token unescapes keys, and UseNumber leaves opaque integers intact.
func uniqueFields(data []byte) bool {
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.UseNumber()
	return uniqueValue(decoder)
}

func uniqueValue(decoder *json.Decoder) bool {
	token, err := decoder.Token()
	if err != nil {
		return false
	}
	delim, container := token.(json.Delim)
	if !container {
		return true
	}
	var keys map[string]bool
	if delim == '{' {
		keys = make(map[string]bool)
	}
	for decoder.More() {
		if keys != nil {
			key, err := decoder.Token()
			name, ok := key.(string)
			if err != nil || !ok || keys[name] {
				return false
			}
			keys[name] = true
		}
		if !uniqueValue(decoder) {
			return false
		}
	}
	_, err = decoder.Token()
	return err == nil
}
