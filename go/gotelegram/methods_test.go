package gotelegram

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"reflect"
	"strings"
	"testing"

	"github.com/link-foundation/anygram/go"
	"github.com/link-foundation/anygram/go/internal/sdktest"
)

func sample(name, key string) any {
	switch key {
	case "chat_id", "from_chat_id", "user_id", "receiver_user_id", "message_id", "limit", "message_thread_id",
		"sender_chat_id", "draft_id", "score", "subscription_period", "subscription_price", "star_count", "month_count", "new_owner_chat_id",
		"active_period", "from_story_id", "story_id", "position", "ephemeral_message_id", "latitude", "longitude":
		return 1
	case "is_access_restricted", "is_canceled", "show_gift_button", "ok":
		return true
	case "message_ids":
		return []int{1}
	case "custom_emoji_ids", "emoji_list":
		return []string{"a"}
	case "rich_message":
		return map[string]string{"html": "hello"}
	case "permissions":
		return map[string]bool{"can_send_messages": true, "can_send_audios": false, "can_send_documents": false,
			"can_send_photos": false, "can_send_videos": false, "can_send_video_notes": false, "can_send_voice_notes": false}
	case "options":
		return []map[string]string{{"text": "one"}, {"text": "two"}}
	case "checklist":
		return json.RawMessage(`{"title":"tasks","tasks":[{"id":1,"text":"work"}]}`)
	case "prices":
		return json.RawMessage(`[{"label":"item","amount":1}]`)
	case "button":
		return json.RawMessage(`{"text":"yes"}`)
	case "accepted_gift_types":
		return json.RawMessage(`{"unlimited_gifts":true,"limited_gifts":false,"unique_gifts":false,"premium_subscription":false,"gifts_from_channels":false}`)
	case "commands", "errors", "results":
		return []string{}
	case "result":
		if name != "answerChatJoinRequestQuery" {
			return json.RawMessage(`{"type":"game","id":"1","game_short_name":"game"}`)
		}
	case "sticker":
		if name == "addStickerToSet" || name == "replaceStickerInSet" {
			return json.RawMessage(`{"sticker":"file","format":"static","emoji_list":["🙂"]}`)
		}
	case "stickers":
		return json.RawMessage(`[{"sticker":"file","format":"static","emoji_list":["🙂"]}]`)
	case "photo":
		if strings.Contains(name, "ProfilePhoto") {
			return json.RawMessage(`{"type":"static","photo":"file"}`)
		}
	case "content":
		return json.RawMessage(`{"type":"photo","photo":"file"}`)
	case "media":
		if name == "sendMediaGroup" || name == "sendPaidMedia" {
			return json.RawMessage(`[{"type":"photo","media":"a"},{"type":"photo","media":"b"}]`)
		}
		return json.RawMessage(`{"type":"photo","media":"a"}`)
	}
	return "🙂"
}

func TestTypedMethods(t *testing.T) {
	fixture, err := os.ReadFile("../testdata/bot-methods.lino")
	if err != nil {
		t.Fatal(err)
	}
	rows := strings.Split(strings.TrimSpace(string(fixture)), "\n")[1:]
	if len(rows) != 194 {
		t.Fatal(len(rows))
	}
	mutations := sdktest.Mutations(t, "../testdata/mutations.json")
	for _, line := range rows {
		fields := strings.Fields(line)
		t.Run(fields[0], func(t *testing.T) { check(t, fields, mutations) })
	}
}

func check(t *testing.T, fields []string, mutations [][]json.RawMessage) {
	name, kind := fields[0], fields[1]
	params := map[string]any{}
	for _, k := range fields[2:] {
		params[k] = sample(name, k)
	}
	if kind == "7" {
		params["chat_id"] = 1
	}
	if kind == "6" {
		params["inline_message_id"] = "a"
	}
	switch name {
	case "setChatDescription":
		params["description"] = "sample"
	case "setChatMenuButton":
		params["menu_button"] = map[string]string{"type": "commands"}
	case "getChatMenuButton":
		params["chat_id"] = 1
	case "sendGift":
		params["user_id"] = 1
	case "transferGift":
		params["star_count"] = 1
	case "setStickerKeywords":
		params["keywords"] = []string{"some"}
	case "setStickerMaskPosition":
		params["mask_position"] = json.RawMessage(`{"point":"eyes","x_shift":0,"y_shift":0,"scale":1}`)
	}
	if name == "editMessageText" || name == "sendMessageDraft" {
		params["text"] = "text"
	}
	response := map[string]string{"1": "true", "2": "1", "3": `"string"`, "4": `{"id":1,"is_bot":true,"opaque":9007199254740993}`, "5": `[]`, "6": "true", "7": `{"chat":{"id":1},"message_id":1,"text":"🙂"}`}[kind]
	switch name {
	case "getChatMenuButton":
		response = `{"type":"commands"}`
	case "getBusinessConnection":
		response = `{"id":"🙂"}`
	case "getFile":
		response = `{"file_id":"🙂","file_unique_id":"u"}`
	case "getChatMember":
		response = `{"status":"member","user":{"id":1}}`
	case "copyMessage":
		response = `{"message_id":1}`
	case "forwardMessages", "copyMessages":
		response = `[{"message_id":1}]`
	case "sendMediaGroup":
		response = `[{"chat":{"id":1},"message_id":1,"media_group_id":"g"},{"chat":{"id":1},"message_id":2,"media_group_id":"g"}]`
	case "sendChecklist", "editMessageChecklist":
		response = `{"chat":{"id":1},"message_id":1,"business_connection_id":"🙂"}`
	}
	response = sdktest.Response(t, mutations, name, params, response)
	calls := 0
	methods, err := NewMethods("1:fixture", sdktest.Transport(func(req *http.Request) (*http.Response, error) {
		calls++
		defer req.Body.Close()
		if !strings.EqualFold(req.URL.Path, "/bot1:fixture/"+name) || req.Method != "POST" {
			t.Error(name)
		}
		if len(params) > 0 {
			defer sdktest.ParseFields(t, req)()
			if len(req.PostForm) != len(params) {
				t.Error(name, req.PostForm)
			}
			for key, value := range params {
				want, ok := value.(string)
				if !ok {
					raw, _ := json.Marshal(value)
					want = string(raw)
				}
				if req.PostForm.Get(key) != want {
					t.Error(name, key)
				}
			}
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"ok":true,"result":` + response + "}"))}, nil
	}))
	if err != nil {
		t.Fatal(err)
	}
	op := reflect.ValueOf(methods).MethodByName(strings.ToUpper(name[:1]) + name[1:])
	call := func() (string, error) {
		out := op.Call([]reflect.Value{reflect.ValueOf(context.Background()), reflect.ValueOf(params)})
		failure, _ := out[1].Interface().(error)
		return string(out[0].Bytes()), failure
	}
	for _, key := range fields[2:] {
		original := params[key]
		delete(params, key)
		if _, err := call(); !errors.Is(err, anygram.ErrInvalid) || calls != 0 {
			t.Fatal(name, key, "absent")
		}
		params[key] = (*string)(nil)
		if _, err := call(); !errors.Is(err, anygram.ErrInvalid) || calls != 0 {
			t.Fatal(name, key, "null")
		}
		params[key] = original
	}
	if got, err := call(); err != nil || got != response || calls != 1 {
		t.Fatal(name, got, err, calls)
	}
	response = "false"
	var failure *anygram.Error
	if _, err := call(); !errors.As(err, &failure) || failure.Reason(true) != "uncertain" || calls != 2 {
		t.Fatal(name, err, calls)
	}
}
