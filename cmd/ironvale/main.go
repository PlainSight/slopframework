// Command ironvale runs the Ironvale game server.
package main

import (
	"flag"
	"log"

	ironvale "github.com/plainsight/slopframework/games/ironvale/server"
	"github.com/plainsight/slopframework/server/game"
	"github.com/plainsight/slopframework/server/store"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:8204", "listen address")
	dbPath := flag.String("db", "data/ironvale.db", "sqlite database path")
	identityURL := flag.String("identity", "http://127.0.0.1:8100", "identity server base URL")
	flag.Parse()

	db, err := store.Open(*dbPath)
	if err != nil {
		log.Fatal(err)
	}
	srv, err := ironvale.New(game.Config{DB: db, IdentityURL: *identityURL})
	if err != nil {
		log.Fatal(err)
	}
	log.Fatal(srv.ListenAndServe(*addr))
}
