// Command identity runs the shared identity server (mounted at /id/ by nginx).
package main

import (
	"flag"
	"log"
	"log/slog"
	"net/http"
	"time"

	"github.com/plainsight/slopframework/identity"
	"github.com/plainsight/slopframework/server/auth"
	"github.com/plainsight/slopframework/server/store"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:8100", "listen address")
	dbPath := flag.String("db", "data/identity.db", "sqlite database path")
	keyPath := flag.String("key", "data/identity.key", "Ed25519 signing key (created if missing)")
	trustProxy := flag.Bool("trust-proxy", true, "honour X-Forwarded-* / X-Real-IP from nginx")
	flag.Parse()

	db, err := store.Open(*dbPath)
	if err != nil {
		log.Fatal(err)
	}
	key, err := auth.LoadOrCreateKey(*keyPath)
	if err != nil {
		log.Fatal(err)
	}
	svc, err := identity.New(identity.Config{DB: db, Key: key, TrustProxy: *trustProxy})
	if err != nil {
		log.Fatal(err)
	}
	slog.Info("identity listening", "addr", *addr)
	srv := &http.Server{Addr: *addr, Handler: svc.Handler(), ReadHeaderTimeout: 10 * time.Second}
	log.Fatal(srv.ListenAndServe())
}
