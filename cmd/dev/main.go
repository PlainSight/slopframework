// Command dev runs everything in one process for local development:
// identity, every game server, the client library, game files and the
// directory, using the same URL layout as the nginx deployment.
//
//	go run ./cmd/dev            # http://localhost:8080
package main

import (
	"context"
	"encoding/json"
	"flag"
	"log"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"time"

	blockfall "github.com/plainsight/slopframework/games/blockfall/server"
	brawlbit "github.com/plainsight/slopframework/games/brawlbit/server"
	ironvale "github.com/plainsight/slopframework/games/ironvale/server"
	kartwheel "github.com/plainsight/slopframework/games/kartwheel/server"
	thornwood "github.com/plainsight/slopframework/games/thornwood/server"
	wildbound "github.com/plainsight/slopframework/games/wildbound/server"
	"github.com/plainsight/slopframework/identity"
	"github.com/plainsight/slopframework/server/auth"
	"github.com/plainsight/slopframework/server/game"
	"github.com/plainsight/slopframework/server/store"
)

// games maps a game directory name to its server constructor.
var games = map[string]func(game.Config) (*game.Server, error){
	"blockfall": blockfall.New,
	"brawlbit":  brawlbit.New,
	"kartwheel": kartwheel.New,
	"ironvale":  ironvale.New,
	"thornwood": thornwood.New,
	"wildbound": wildbound.New,
}

func main() {
	addr := flag.String("addr", ":8080", "listen address")
	root := flag.String("root", ".", "repository root")
	data := flag.String("data", "data/dev", "data directory")
	flag.Parse()

	idDB, err := store.Open(filepath.Join(*data, "identity.db"))
	if err != nil {
		log.Fatal(err)
	}
	key, err := auth.LoadOrCreateKey(filepath.Join(*data, "identity.key"))
	if err != nil {
		log.Fatal(err)
	}
	id, err := identity.New(identity.Config{DB: idDB, Key: key})
	if err != nil {
		log.Fatal(err)
	}

	// Same URL layout as production (deploy/nginx.conf): everything under /games/.
	const site = "/games"
	mux := http.NewServeMux()
	mux.Handle(site+"/id/", http.StripPrefix(site+"/id", id.Handler()))
	mux.Handle(site+"/lib/slop/", noCache(http.StripPrefix(site+"/lib/slop/", http.FileServer(http.Dir(filepath.Join(*root, "client/src"))))))

	manifests := []map[string]any{}
	for name, ctor := range games {
		db, err := store.Open(filepath.Join(*data, name+".db"))
		if err != nil {
			log.Fatal(err)
		}
		srv, err := ctor(game.Config{Name: name, DB: db, PublicKey: id.PublicKey()})
		if err != nil {
			log.Fatal(err)
		}
		srv.EnsureKey(context.Background())
		prefix := site + "/" + name
		h := http.StripPrefix(prefix, srv.Handler())
		mux.Handle(prefix+"/ws", h)
		mux.Handle(prefix+"/status", h)
		mux.Handle(prefix+"/", noCache(http.StripPrefix(prefix+"/", http.FileServer(http.Dir(filepath.Join(*root, "games", name, "client"))))))
		if b, err := os.ReadFile(filepath.Join(*root, "games", name, "manifest.json")); err == nil {
			var m map[string]any
			if json.Unmarshal(b, &m) == nil {
				manifests = append(manifests, m)
			}
		}
	}
	sort.Slice(manifests, func(i, j int) bool { return manifests[i]["name"].(string) < manifests[j]["name"].(string) })
	mux.HandleFunc("GET "+site+"/games.json", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{"games": manifests})
	})
	mux.Handle(site+"/", noCache(http.StripPrefix(site+"/", http.FileServer(http.Dir(filepath.Join(*root, "web"))))))
	mux.Handle("/{$}", http.RedirectHandler(site+"/", http.StatusFound))

	slog.Info("dev server", "url", "http://localhost"+*addr+site+"/")
	srv := &http.Server{Addr: *addr, Handler: mux, ReadHeaderTimeout: 10 * time.Second}
	log.Fatal(srv.ListenAndServe())
}

func noCache(h http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-cache")
		h.ServeHTTP(w, r)
	})
}
