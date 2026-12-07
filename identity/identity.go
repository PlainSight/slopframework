// Package identity is the shared identity service. A browser gets a guest
// account on first visit (a long-lived HttpOnly cookie) and may later claim it
// with a username and password. Games obtain short-lived Ed25519 JWTs from it
// and verify them offline with the public key from /api/pubkey.
//
// The service is mounted at /id/ by nginx (which strips the prefix), so its
// routes are /api/... here.
package identity

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/argon2"

	"github.com/plainsight/slopframework/server/auth"
	"github.com/plainsight/slopframework/server/store"
)

// Config configures the identity service.
type Config struct {
	DB         *store.DB
	Key        ed25519.PrivateKey
	CookieName string        // default "slop_sid"
	TokenTTL   time.Duration // default 15m
	// TrustProxy makes the service honour X-Forwarded-Proto / X-Real-IP from nginx.
	TrustProxy bool
	Logger     *slog.Logger
}

// Service implements the identity HTTP API.
type Service struct {
	cfg     Config
	db      *sql.DB
	log     *slog.Logger
	limiter *limiter
}

var migrations = []string{
	`CREATE TABLE accounts (
		id TEXT PRIMARY KEY,
		name TEXT NOT NULL,
		username TEXT UNIQUE COLLATE NOCASE,
		pw_hash BLOB,
		pw_salt BLOB,
		created INTEGER NOT NULL,
		last_seen INTEGER NOT NULL);
	 CREATE TABLE sessions (
		token_hash BLOB PRIMARY KEY,
		account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
		created INTEGER NOT NULL,
		last_seen INTEGER NOT NULL);
	 CREATE INDEX sessions_account ON sessions(account_id);`,
}

// New creates the service and migrates its database.
func New(cfg Config) (*Service, error) {
	if cfg.DB == nil || cfg.Key == nil {
		return nil, errors.New("identity: DB and Key are required")
	}
	if cfg.CookieName == "" {
		cfg.CookieName = "slop_sid"
	}
	if cfg.TokenTTL == 0 {
		cfg.TokenTTL = 15 * time.Minute
	}
	if cfg.Logger == nil {
		cfg.Logger = slog.Default()
	}
	if err := cfg.DB.Migrate(migrations); err != nil {
		return nil, err
	}
	return &Service{cfg: cfg, db: cfg.DB.SQL, log: cfg.Logger.With("svc", "identity"), limiter: newLimiter(20, time.Minute)}, nil
}

// PublicKey returns the token verification key.
func (s *Service) PublicKey() ed25519.PublicKey { return s.cfg.Key.Public().(ed25519.PublicKey) }

// Handler returns the HTTP API.
func (s *Service) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/pubkey", s.pubkey)
	mux.HandleFunc("GET /api/me", s.me)
	mux.HandleFunc("POST /api/token", s.post(s.token))
	mux.HandleFunc("POST /api/rename", s.post(s.rename))
	mux.HandleFunc("POST /api/claim", s.post(s.claim))
	mux.HandleFunc("POST /api/login", s.post(s.login))
	mux.HandleFunc("POST /api/logout", s.post(s.logout))
	return mux
}

// Account is the public view of an account.
type Account struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Username string `json:"username,omitempty"`
	Claimed  bool   `json:"claimed"`
}

type httpError struct {
	code int
	msg  string
}

func (e httpError) Error() string { return e.msg }

func fail(code int, msg string) error { return httpError{code, msg} }

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(v)
}

func (s *Service) writeErr(w http.ResponseWriter, err error) {
	var he httpError
	if errors.As(err, &he) {
		writeJSON(w, he.code, map[string]string{"error": he.msg})
		return
	}
	s.log.Error("internal", "err", err)
	writeJSON(w, 500, map[string]string{"error": "internal error"})
}

// post wraps JSON POST handlers with CSRF checks and body decoding.
func (s *Service) post(fn func(w http.ResponseWriter, r *http.Request, body json.RawMessage) (any, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
			s.writeErr(w, fail(415, "content-type must be application/json"))
			return
		}
		if o := r.Header.Get("Origin"); o != "" {
			u, err := url.Parse(o)
			if err != nil || !strings.EqualFold(u.Host, s.host(r)) {
				s.writeErr(w, fail(403, "cross-origin request refused"))
				return
			}
		}
		var body json.RawMessage
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&body); err != nil {
			body = nil
		}
		res, err := fn(w, r, body)
		if err != nil {
			s.writeErr(w, err)
			return
		}
		writeJSON(w, 200, res)
	}
}

func (s *Service) host(r *http.Request) string {
	if s.cfg.TrustProxy {
		if h := r.Header.Get("X-Forwarded-Host"); h != "" {
			return h
		}
	}
	return r.Host
}

func (s *Service) clientIP(r *http.Request) string {
	if s.cfg.TrustProxy {
		if ip := r.Header.Get("X-Real-IP"); ip != "" {
			return ip
		}
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

func (s *Service) secure(r *http.Request) bool {
	if r.TLS != nil {
		return true
	}
	return s.cfg.TrustProxy && r.Header.Get("X-Forwarded-Proto") == "https"
}

func (s *Service) pubkey(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, 200, map[string]string{"alg": "EdDSA", "key": auth.EncodePublicKey(s.PublicKey())})
}

// --- sessions -----------------------------------------------------------------

func randHex(n int) string {
	b := make([]byte, n)
	rand.Read(b)
	return hex.EncodeToString(b)
}

func hashToken(tok string) []byte {
	h := sha256.Sum256([]byte(tok))
	return h[:]
}

func (s *Service) setCookie(w http.ResponseWriter, r *http.Request, tok string) {
	http.SetCookie(w, &http.Cookie{
		Name: s.cfg.CookieName, Value: tok, Path: "/", MaxAge: 400 * 24 * 3600,
		HttpOnly: true, Secure: s.secure(r), SameSite: http.SameSiteLaxMode,
	})
}

func (s *Service) newSession(w http.ResponseWriter, r *http.Request, accountID string) error {
	tok := randHex(32)
	now := time.Now().Unix()
	if _, err := s.db.Exec(`INSERT INTO sessions(token_hash,account_id,created,last_seen) VALUES(?,?,?,?)`,
		hashToken(tok), accountID, now, now); err != nil {
		return err
	}
	s.setCookie(w, r, tok)
	return nil
}

// current returns the account for the request's cookie, or ok=false.
func (s *Service) current(r *http.Request) (acc Account, tokHash []byte, ok bool, err error) {
	c, cerr := r.Cookie(s.cfg.CookieName)
	if cerr != nil || len(c.Value) != 64 {
		return acc, nil, false, nil
	}
	tokHash = hashToken(c.Value)
	var username sql.NullString
	err = s.db.QueryRow(`SELECT a.id, a.name, a.username FROM sessions s JOIN accounts a ON a.id = s.account_id
		WHERE s.token_hash = ?`, tokHash).Scan(&acc.ID, &acc.Name, &username)
	if errors.Is(err, sql.ErrNoRows) {
		return acc, nil, false, nil
	} else if err != nil {
		return acc, nil, false, err
	}
	acc.Username, acc.Claimed = username.String, username.Valid
	now := time.Now().Unix()
	s.db.Exec(`UPDATE sessions SET last_seen=? WHERE token_hash=?`, now, tokHash)
	s.db.Exec(`UPDATE accounts SET last_seen=? WHERE id=?`, now, acc.ID)
	return acc, tokHash, true, nil
}

// currentOrGuest returns the cookie's account, creating a guest if needed.
func (s *Service) currentOrGuest(w http.ResponseWriter, r *http.Request) (Account, error) {
	acc, _, ok, err := s.current(r)
	if err != nil || ok {
		return acc, err
	}
	acc = Account{ID: "p_" + randHex(10), Name: randomName()}
	now := time.Now().Unix()
	if _, err := s.db.Exec(`INSERT INTO accounts(id,name,created,last_seen) VALUES(?,?,?,?)`, acc.ID, acc.Name, now, now); err != nil {
		return acc, err
	}
	return acc, s.newSession(w, r, acc.ID)
}

func (s *Service) me(w http.ResponseWriter, r *http.Request) {
	acc, err := s.currentOrGuest(w, r)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	writeJSON(w, 200, acc)
}

var audRe = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,31}$`)

func (s *Service) token(w http.ResponseWriter, r *http.Request, body json.RawMessage) (any, error) {
	var req struct{ Aud string }
	json.Unmarshal(body, &req)
	if !audRe.MatchString(req.Aud) {
		return nil, fail(400, "invalid aud")
	}
	acc, err := s.currentOrGuest(w, r)
	if err != nil {
		return nil, err
	}
	now := time.Now()
	exp := now.Add(s.cfg.TokenTTL)
	tok, err := auth.Sign(s.cfg.Key, auth.Claims{Sub: acc.ID, Name: acc.Name, Aud: req.Aud, Iat: now.Unix(), Exp: exp.Unix()})
	if err != nil {
		return nil, err
	}
	return map[string]any{"token": tok, "exp": exp.UnixMilli(), "account": acc}, nil
}

var nameRe = regexp.MustCompile(`^[\p{L}\p{N}_.\- ]{2,20}$`)
var userRe = regexp.MustCompile(`^[a-zA-Z0-9_.\-]{3,20}$`)

func (s *Service) rename(w http.ResponseWriter, r *http.Request, body json.RawMessage) (any, error) {
	var req struct{ Name string }
	json.Unmarshal(body, &req)
	req.Name = strings.Join(strings.Fields(req.Name), " ")
	if !nameRe.MatchString(req.Name) {
		return nil, fail(400, "name must be 2-20 letters, digits, spaces or _.-")
	}
	acc, err := s.currentOrGuest(w, r)
	if err != nil {
		return nil, err
	}
	if _, err := s.db.Exec(`UPDATE accounts SET name=? WHERE id=?`, req.Name, acc.ID); err != nil {
		return nil, err
	}
	acc.Name = req.Name
	return acc, nil
}

// credentials: hash is the client-side PBKDF2 output (64 hex chars).
type credentials struct {
	Username string `json:"username"`
	Hash     string `json:"hash"`
}

func (c *credentials) validate() ([]byte, error) {
	c.Username = strings.TrimSpace(c.Username)
	if !userRe.MatchString(c.Username) {
		return nil, fail(400, "username must be 3-20 letters, digits or _.-")
	}
	h, err := hex.DecodeString(c.Hash)
	if err != nil || len(h) != 32 {
		return nil, fail(400, "invalid password hash")
	}
	return h, nil
}

func serverHash(clientHash, salt []byte) []byte {
	return argon2.IDKey(clientHash, salt, 2, 64*1024, 1, 32)
}

func (s *Service) claim(w http.ResponseWriter, r *http.Request, body json.RawMessage) (any, error) {
	if !s.limiter.allow(s.clientIP(r)) {
		return nil, fail(429, "too many attempts, try again later")
	}
	var c credentials
	json.Unmarshal(body, &c)
	h, err := c.validate()
	if err != nil {
		return nil, err
	}
	acc, err := s.currentOrGuest(w, r)
	if err != nil {
		return nil, err
	}
	if acc.Claimed {
		return nil, fail(409, "account already claimed")
	}
	salt := make([]byte, 16)
	rand.Read(salt)
	_, err = s.db.Exec(`UPDATE accounts SET username=?, pw_hash=?, pw_salt=? WHERE id=? AND username IS NULL`,
		c.Username, serverHash(h, salt), salt, acc.ID)
	if err != nil {
		if strings.Contains(err.Error(), "UNIQUE") {
			return nil, fail(409, "username taken")
		}
		return nil, err
	}
	acc.Username, acc.Claimed = c.Username, true
	return acc, nil
}

func (s *Service) login(w http.ResponseWriter, r *http.Request, body json.RawMessage) (any, error) {
	if !s.limiter.allow(s.clientIP(r)) {
		return nil, fail(429, "too many attempts, try again later")
	}
	var c credentials
	json.Unmarshal(body, &c)
	h, err := c.validate()
	if err != nil {
		return nil, err
	}
	var acc Account
	var stored, salt []byte
	err = s.db.QueryRow(`SELECT id, name, username, pw_hash, pw_salt FROM accounts WHERE username = ?`, c.Username).
		Scan(&acc.ID, &acc.Name, &acc.Username, &stored, &salt)
	if errors.Is(err, sql.ErrNoRows) {
		serverHash(h, make([]byte, 16)) // equalise timing
		return nil, fail(401, "wrong username or password")
	} else if err != nil {
		return nil, err
	}
	if subtle.ConstantTimeCompare(serverHash(h, salt), stored) != 1 {
		return nil, fail(401, "wrong username or password")
	}
	acc.Claimed = true
	if _, old, ok, _ := s.current(r); ok {
		s.db.Exec(`DELETE FROM sessions WHERE token_hash=?`, old)
	}
	if err := s.newSession(w, r, acc.ID); err != nil {
		return nil, err
	}
	return acc, nil
}

func (s *Service) logout(w http.ResponseWriter, r *http.Request, body json.RawMessage) (any, error) {
	if _, tok, ok, _ := s.current(r); ok {
		s.db.Exec(`DELETE FROM sessions WHERE token_hash=?`, tok)
	}
	http.SetCookie(w, &http.Cookie{Name: s.cfg.CookieName, Value: "", Path: "/", MaxAge: -1, HttpOnly: true, SameSite: http.SameSiteLaxMode})
	return map[string]bool{"ok": true}, nil
}

// --- helpers --------------------------------------------------------------------

var adjectives = []string{"Swift", "Quiet", "Brave", "Lucky", "Clever", "Bright", "Cosmic", "Fuzzy", "Mighty", "Nimble", "Sunny", "Witty", "Rapid", "Jolly", "Neon", "Pixel"}
var animals = []string{"Otter", "Falcon", "Panda", "Fox", "Lynx", "Gecko", "Heron", "Koala", "Moose", "Newt", "Orca", "Puffin", "Raven", "Tapir", "Wombat", "Yak"}

func randomName() string {
	b := make([]byte, 3)
	rand.Read(b)
	return fmt.Sprintf("%s%s%02d", adjectives[int(b[0])%len(adjectives)], animals[int(b[1])%len(animals)], int(b[2])%100)
}

type limiter struct {
	mu     sync.Mutex
	max    int
	window time.Duration
	hits   map[string][]time.Time
}

func newLimiter(max int, window time.Duration) *limiter {
	return &limiter{max: max, window: window, hits: map[string][]time.Time{}}
}

func (l *limiter) allow(key string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := time.Now()
	h := l.hits[key]
	i := 0
	for i < len(h) && now.Sub(h[i]) > l.window {
		i++
	}
	h = h[i:]
	if len(h) >= l.max {
		l.hits[key] = h
		return false
	}
	l.hits[key] = append(h, now)
	if len(l.hits) > 10000 { // crude memory bound
		l.hits = map[string][]time.Time{}
	}
	return true
}
