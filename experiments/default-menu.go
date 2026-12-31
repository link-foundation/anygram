package main

import (
	"context"
	"fmt"
	"github.com/go-telegram/bot"
	"net/http"
	"net/http/httptest"
)

func main() {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.ParseMultipartForm(4096)
		fmt.Printf("form %q\n", r.PostForm.Encode())
		fmt.Fprint(w, `{"ok":true,"result":{"type":"default"}}`)
	}))
	defer server.Close()
	client, err := bot.New("1:fixture", bot.WithSkipGetMe(), bot.WithServerURL(server.URL))
	if err != nil {
		panic(err)
	}
	_, err = client.GetChatMenuButton(context.Background(), &bot.GetChatMenuButtonParams{})
	if err != nil {
		panic(err)
	}
}
