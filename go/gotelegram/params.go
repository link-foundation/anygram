package gotelegram

import (
	"bytes"
	"encoding/json"
	"reflect"
	"strings"

	"github.com/go-telegram/bot/models"
	"github.com/link-foundation/anygram/go"
)

func (r *request) params(t reflect.Type) (reflect.Value, error) {
	p := reflect.New(t)
	for i := 0; i < t.NumField(); i++ {
		f := t.Field(i)
		name, options, _ := strings.Cut(f.Tag.Get("json"), ",")
		if !f.IsExported() || name == "" || name == "-" {
			continue
		}
		field := p.Elem().Field(i)
		if file, ok := r.files[name]; ok && f.Type == reflect.TypeFor[models.InputFile]() {
			field.Set(reflect.ValueOf(&models.InputFileUpload{Filename: file.Filename, Data: bytes.NewReader(file.Data)}))
			continue
		}
		text, ok := r.fields[name]
		if !ok {
			// Optional in Bot API 10.5, missing omitempty in SDK v1.33.0.
			if r.method == "getChatMenuButton" && name == "chat_id" {
				continue
			}
			if f.Type.Kind() == reflect.Interface && !strings.Contains(options, "omitempty") {
				return p, anygram.ErrInvalid
			}
			continue
		}
		if !r.assign(field, text) {
			return p, anygram.ErrInvalid
		}
		if strings.Contains(options, "omitempty") && field.IsZero() && (text == "false" || text == "0" || text == "") {
			r.omitted[name] = true
		}
	}
	return p, nil
}

func (r *request) assign(field reflect.Value, text string) bool {
	t := field.Type()
	switch {
	case t.Kind() == reflect.String:
		field.SetString(text)
		return true
	case t == reflect.TypeFor[models.InputFile]():
		field.Set(reflect.ValueOf(&models.InputFileString{Data: text}))
		return true
	case t.Kind() == reflect.Interface && t.NumMethod() == 0:
		field.Set(reflect.ValueOf(text))
		return true
	case t.Kind() == reflect.Interface:
		return r.variant(field, text)
	case t.Kind() == reflect.Slice && t.Elem().Kind() == reflect.Interface:
		var parts []json.RawMessage
		if json.Unmarshal([]byte(text), &parts) != nil || parts == nil {
			return false
		}
		field.Set(reflect.MakeSlice(t, len(parts), len(parts)))
		for i, part := range parts {
			if !r.variant(field.Index(i), string(part)) {
				return false
			}
		}
		return true
	}
	return json.Unmarshal([]byte(text), field.Addr().Interface()) == nil
}

// Union fields in the SDK have private marker methods. Use concrete SDK
// variants, and reject unrecognized discriminators before constructing a form.
func variantType(t reflect.Type, kind string) any {
	switch t {
	case reflect.TypeFor[models.InputMenuButton]():
		return map[string]any{"commands": &models.MenuButtonCommands{}, "default": &models.MenuButtonDefault{}, "web_app": &models.MenuButtonWebApp{}}[kind]
	case reflect.TypeFor[models.InputMedia]():
		return map[string]any{
			"photo": &models.InputMediaPhoto{}, "video": &models.InputMediaVideo{}, "audio": &models.InputMediaAudio{},
			"document": &models.InputMediaDocument{}, "animation": &models.InputMediaAnimation{}, "live_photo": &models.InputMediaLivePhoto{},
			"voice_note": &models.InputMediaVoiceNote{}, "location": &models.InputMediaLocation{}, "venue": &models.InputMediaVenue{}, "sticker": &models.InputMediaSticker{},
		}[kind]
	case reflect.TypeFor[models.InputPaidMedia]():
		return map[string]any{"photo": &models.InputPaidMediaPhoto{}, "video": &models.InputPaidMediaVideo{}, "live_photo": &models.InputPaidMediaLivePhoto{}}[kind]
	case reflect.TypeFor[models.InputStoryContent]():
		return map[string]any{"photo": &models.InputStoryContentPhoto{}, "video": &models.InputStoryContentVideo{}}[kind]
	case reflect.TypeFor[models.InputProfilePhoto]():
		return map[string]any{"static": &models.InputProfilePhotoStatic{}, "animated": &models.InputProfilePhotoAnimated{}}[kind]
	case reflect.TypeFor[models.InlineQueryResult]():
		return map[string]any{"game": &models.InlineQueryResultGame{}, "photo": &models.InlineQueryResultPhoto{}, "video": &models.InlineQueryResultVideo{}}[kind]
	}
	return nil
}

func (r *request) variant(field reflect.Value, text string) bool {
	var tag struct {
		Type string `json:"type"`
	}
	if json.Unmarshal([]byte(text), &tag) != nil {
		return false
	}
	item := variantType(field.Type(), tag.Type)
	if item == nil || !reflect.TypeOf(item).AssignableTo(field.Type()) || json.Unmarshal([]byte(text), item) != nil {
		return false
	}
	if media, ok := item.(interface{ GetMedia() string }); ok {
		if name, attached := strings.CutPrefix(media.GetMedia(), "attach://"); attached {
			file, exists := r.files[name]
			data := reflect.ValueOf(item).Elem().FieldByName("MediaAttachment")
			if !exists || !data.CanSet() || !reflect.TypeFor[*bytes.Reader]().AssignableTo(data.Type()) {
				return false
			}
			data.Set(reflect.ValueOf(bytes.NewReader(file.Data)))
		}
	}
	field.Set(reflect.ValueOf(item))
	return true
}
