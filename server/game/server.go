// Package game is the server half of slopframework. A game binary creates a
// Server, defines room kinds and RPCs, and serves it:
//
//	srv := game.New(game.Config{Name: "mygame", IdentityURL: "http://127.0.0.1:8100"})
//	srv.DefineRoom("match", 4, func() game.RoomHandler { return &Match{} })
//	srv.HandleRPC("hello", func(c *game.Call) (any, error) { return "hi " + c.Session.Name, nil })
//	log.Fatal(srv.ListenAndServe(":8201"))
//
// Each room runs on its own goroutine; every RoomHandler callback and room RPC
// runs on that goroutine, so game code needs no locks.
package game

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
	"github.com/plainsight/slopframework/server/auth"
	"github.com/plainsight/slopframework/server/store"
)

// Config configures a game Server.
type Config struct {
	// Name is the game's name. It is the JWT audience and appears in /status.
	Name string
	// PublicKey of the identity server. If nil it is fetched from IdentityURL.
	PublicKey ed25519.PublicKey
	// IdentityURL, e.g. "http://127.0.0.1:8100" (the identity service root).
	IdentityURL string
	// DB is optional persistent storage, available to handlers via Server.DB().
	DB *store.DB
	// Logger defaults to slog.Default().
	Logger *slog.Logger
	// OriginPatterns are extra allowed WebSocket origins (host patterns).
	// Same-host origins are always allowed.
	OriginPatterns []string
}

// RPCFunc handles an RPC. The returned value is JSON encoded as the result.
// Return an error (its message is sent to the client) to fail the call.
type RPCFunc func(c *Call) (any, error)

// Call is the context of one RPC invocation.
type Call struct {
	Session *Session
	// Room and Player are set for room RPCs (registered via Room.HandleRPC).
	Room   *Room
	Player *Player
	Method string
	Args   json.RawMessage
}

// Bind decodes the call's arguments into v.
func (c *Call) Bind(v any) error {
	if len(c.Args) == 0 || string(c.Args) == "null" {
		return nil
	}
	if err := json.Unmarshal(c.Args, v); err != nil {
		return fmt.Errorf("bad arguments: %v", err)
	}
	return nil
}

type roomKind struct {
	maxPlayers int
	factory    func() RoomHandler
}

// Server is a game server: it accepts WebSocket sessions, authenticates them
// against the identity server and hosts rooms.
type Server struct {
	cfg    Config
	log    *slog.Logger
	pub    ed25519.PublicKey
	nextID atomic.Uint64

	mu       sync.Mutex
	sessions map[string]*Session // by player id
	rooms    map[string]*Room
	codes    map[string]*Room
	kinds    map[string]roomKind
	rpcs     map[string]RPCFunc
	rejoin   map[string]*Room // player id -> lockstep match holding their slot

	onConnect    func(*Session)
	onDisconnect func(*Session)
}

// New creates a Server. Call DefineRoom / HandleRPC before serving.
func New(cfg Config) *Server {
	if cfg.Logger == nil {
		cfg.Logger = slog.Default()
	}
	return &Server{
		cfg:      cfg,
		log:      cfg.Logger.With("game", cfg.Name),
		pub:      cfg.PublicKey,
		sessions: map[string]*Session{},
		rooms:    map[string]*Room{},
		codes:    map[string]*Room{},
		kinds:    map[string]roomKind{},
		rpcs:     map[string]RPCFunc{},
		rejoin:   map[string]*Room{},
	}
}

func (s *Server) setRejoin(id string, r *Room) {
	s.mu.Lock()
	s.rejoin[id] = r
	s.mu.Unlock()
}

func (s *Server) clearRejoin(id string, r *Room) {
	s.mu.Lock()
	if s.rejoin[id] == r {
		delete(s.rejoin, id)
	}
	s.mu.Unlock()
}

// rejoinRoom returns the id of a room holding a slot for player id, or "".
func (s *Server) rejoinRoom(id string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if r := s.rejoin[id]; r != nil {
		return r.ID
	}
	return ""
}

// Name returns the configured game name.
func (s *Server) Name() string { return s.cfg.Name }

// DB returns the configured database (may be nil).
func (s *Server) DB() *store.DB { return s.cfg.DB }

// Log returns the server's logger.
func (s *Server) Log() *slog.Logger { return s.log }

// DefineRoom registers a room kind that clients can create/join/quick-match.
func (s *Server) DefineRoom(kind string, maxPlayers int, factory func() RoomHandler) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.kinds[kind] = roomKind{maxPlayers: maxPlayers, factory: factory}
}

// HandleRPC registers a server-wide RPC. It runs on the calling session's
// goroutine (concurrently with other sessions), so guard shared state.
func (s *Server) HandleRPC(method string, fn RPCFunc) {
	if strings.HasPrefix(method, "room.") {
		panic("game: rpc names starting with room. are reserved")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.rpcs[method] = fn
}

// OnConnect / OnDisconnect register session lifecycle hooks.
func (s *Server) OnConnect(fn func(*Session))    { s.onConnect = fn }
func (s *Server) OnDisconnect(fn func(*Session)) { s.onDisconnect = fn }

// Now returns server time in unix milliseconds (the clock clients sync to).
func Now() float64 { return float64(time.Now().UnixNano()) / 1e6 }

// Handler returns the HTTP handler serving /ws and /status.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /ws", s.serveWS)
	mux.HandleFunc("GET /status", s.serveStatus)
	return mux
}

// ListenAndServe fetches the identity key if needed and serves on addr.
func (s *Server) ListenAndServe(addr string) error {
	if err := s.EnsureKey(context.Background()); err != nil {
		return err
	}
	s.log.Info("listening", "addr", addr)
	srv := &http.Server{Addr: addr, Handler: s.Handler(), ReadHeaderTimeout: 10 * time.Second}
	return srv.ListenAndServe()
}

// EnsureKey fetches the identity public key from IdentityURL if not configured,
// retrying for up to 60 seconds (the identity server may still be starting).
func (s *Server) EnsureKey(ctx context.Context) error {
	if s.pub != nil {
		return nil
	}
	if s.cfg.IdentityURL == "" {
		return errors.New("game: Config needs PublicKey or IdentityURL")
	}
	deadline := time.Now().Add(60 * time.Second)
	for {
		pub, err := fetchPublicKey(ctx, s.cfg.IdentityURL)
		if err == nil {
			s.pub = pub
			return nil
		}
		if time.Now().After(deadline) {
			return fmt.Errorf("game: fetching identity key: %w", err)
		}
		s.log.Warn("identity key unavailable, retrying", "err", err)
		time.Sleep(time.Second)
	}
}

func fetchPublicKey(ctx context.Context, base string) (ed25519.PublicKey, error) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, "GET", strings.TrimRight(base, "/")+"/api/pubkey", nil)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	var body struct{ Alg, Key string }
	if err := json.NewDecoder(res.Body).Decode(&body); err != nil {
		return nil, err
	}
	return auth.DecodePublicKey(body.Key)
}

func (s *Server) serveStatus(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	st := map[string]any{"name": s.cfg.Name, "players": len(s.sessions), "rooms": len(s.rooms)}
	s.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	json.NewEncoder(w).Encode(st)
}

func (s *Server) serveWS(w http.ResponseWriter, r *http.Request) {
	if s.pub == nil {
		http.Error(w, "server starting", http.StatusServiceUnavailable)
		return
	}
	c, err := websocket.Accept(w, r, &websocket.AcceptOptions{OriginPatterns: s.cfg.OriginPatterns})
	if err != nil {
		return
	}
	c.SetReadLimit(1 << 20)
	sess := newSession(s, c)
	sess.run(r.Context())
}

// register binds an authenticated session, replacing any older session for the
// same player (e.g. a reconnect or a second tab).
func (s *Server) register(sess *Session) {
	s.mu.Lock()
	old := s.sessions[sess.PlayerID]
	s.sessions[sess.PlayerID] = sess
	s.mu.Unlock()
	if old != nil {
		old.closeWith(websocket.StatusPolicyViolation, "replaced by a newer connection")
	}
	if s.onConnect != nil {
		s.onConnect(sess)
	}
}

func (s *Server) unregister(sess *Session) {
	s.mu.Lock()
	if s.sessions[sess.PlayerID] == sess {
		delete(s.sessions, sess.PlayerID)
	}
	s.mu.Unlock()
	if s.onDisconnect != nil && sess.PlayerID != "" {
		s.onDisconnect(sess)
	}
}

// SessionByPlayer returns the connected session for a player id, or nil.
func (s *Server) SessionByPlayer(id string) *Session {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.sessions[id]
}

// --- rooms ------------------------------------------------------------------

const codeAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"

func randomCode(n int) string {
	b := make([]byte, n)
	rand.Read(b)
	for i := range b {
		b[i] = codeAlphabet[int(b[i])%len(codeAlphabet)]
	}
	return string(b)
}

// CreateRoom creates a room of a defined kind. Most games let clients do this
// through the built-in room.create / room.quick RPCs.
func (s *Server) CreateRoom(kind string, private bool) (*Room, error) {
	s.mu.Lock()
	k, ok := s.kinds[kind]
	if !ok {
		s.mu.Unlock()
		return nil, fmt.Errorf("unknown room kind %q", kind)
	}
	var code string
	for {
		code = randomCode(5)
		if s.codes[code] == nil {
			break
		}
	}
	r := newRoom(s, kind, code, private, k.maxPlayers, k.factory())
	s.rooms[r.ID] = r
	s.codes[code] = r
	s.mu.Unlock()
	r.start()
	return r, nil
}

func (s *Server) removeRoom(r *Room) {
	s.mu.Lock()
	delete(s.rooms, r.ID)
	delete(s.codes, r.Code)
	s.mu.Unlock()
}

// RoomSummary is the public listing info of a room.
type RoomSummary struct {
	ID         string `json:"id"`
	Code       string `json:"code,omitempty"`
	Kind       string `json:"kind"`
	Phase      string `json:"phase"`
	Players    int    `json:"players"`
	Max        int    `json:"max"`
	Spectators int    `json:"spectators"`
	Open       bool   `json:"open"`
}

// ListRooms returns public rooms of a kind ("" for all), fullest first.
func (s *Server) ListRooms(kind string) []RoomSummary {
	s.mu.Lock()
	out := []RoomSummary{}
	for _, r := range s.rooms {
		sum := r.summary()
		if r.Private || (kind != "" && r.Kind != kind) {
			continue
		}
		sum.Code = ""
		out = append(out, sum)
	}
	s.mu.Unlock()
	sort.Slice(out, func(i, j int) bool {
		if out[i].Players != out[j].Players {
			return out[i].Players > out[j].Players
		}
		return out[i].ID < out[j].ID
	})
	return out
}

func (s *Server) findRoom(idOrCode string) *Room {
	s.mu.Lock()
	defer s.mu.Unlock()
	if r := s.rooms[idOrCode]; r != nil {
		return r
	}
	return s.codes[strings.ToUpper(strings.TrimSpace(idOrCode))]
}

func (s *Server) builtinRPC(sess *Session, method string, args json.RawMessage) (any, error) {
	var a struct {
		Kind    string `json:"kind"`
		Private bool   `json:"private"`
		Code    string `json:"code"`
		ID      string `json:"id"`
	}
	if len(args) > 0 && string(args) != "null" {
		if err := json.Unmarshal(args, &a); err != nil {
			return nil, fmt.Errorf("bad arguments")
		}
	}
	switch method {
	case "room.list":
		return s.ListRooms(a.Kind), nil
	case "room.leave":
		sess.leaveRoom()
		return true, nil
	case "room.create":
		sess.leaveRoom()
		r, err := s.CreateRoom(a.Kind, a.Private)
		if err != nil {
			return nil, err
		}
		return r.join(sess, false)
	case "room.join", "room.spectate":
		key := a.Code
		if key == "" {
			key = a.ID
		}
		r := s.findRoom(key)
		if r == nil {
			return nil, errors.New("room not found")
		}
		if sess.Room() == r {
			return r.info(), nil
		}
		sess.leaveRoom()
		return r.join(sess, method == "room.spectate")
	case "room.quick":
		sess.leaveRoom()
		for _, sum := range s.ListRooms(a.Kind) {
			if !sum.Open || sum.Players >= sum.Max {
				continue
			}
			if r := s.findRoom(sum.ID); r != nil {
				if info, err := r.join(sess, false); err == nil {
					return info, nil
				}
			}
		}
		r, err := s.CreateRoom(a.Kind, false)
		if err != nil {
			return nil, err
		}
		return r.join(sess, false)
	}
	return nil, fmt.Errorf("unknown method %q", method)
}
