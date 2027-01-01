// Run from go/ with go run ../experiments/tgbotapi-response.go.
// Isolated reproduction for go-telegram-bot-api v5.5.1.
package main

import (
	"fmt"
	"io"
	"net/http"
	"strings"

	tg "github.com/go-telegram-bot-api/telegram-bot-api/v5"
)

type gateway struct{}

func (gateway) Do(req *http.Request) (*http.Response, error) {
	defer req.Body.Close()
	body := `{"ok":true,"result":{"id":1,"is_bot":true,"first_name":"fixture"}}`
	return &http.Response{StatusCode: 502, Body: io.NopCloser(strings.NewReader(body))}, nil
}

func main() {
	bot := &tg.BotAPI{Token: "1:fixture", Client: gateway{}}
	bot.SetAPIEndpoint(tg.APIEndpoint)
	user, err := bot.GetMe()
	fmt.Println(user.ID, err)
}
