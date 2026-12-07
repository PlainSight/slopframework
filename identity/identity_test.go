package identity

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/plainsight/slopframework/server/auth"
	"github.com/plainsight/slopframework/server/store"
)

func setup(t *testing.T) (*httptest.Server, *Service) {
	db, err := store.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	_, key, _ := ed25519.GenerateKey(rand.Reader)
	svc, err := New(Config{DB: db, Key: key})
	if err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(svc.Handler())
	t.Cleanup(ts.Close)
	return ts, svc
}

func client() *http.Client {
	jar, _ := cookiejar.New(nil)
	return &http.Client{Jar: jar}
}

func call(t *testing.T, c *http.Client, ts *httptest.Server, path string, body any, out any) int {
	var res *http.Response
	var err error
	if body == nil {
		res, err = c.Get(ts.URL + path)
	} else {
		b, _ := json.Marshal(body)
		req, _ := http.NewRequest("POST", ts.URL+path, bytes.NewReader(b))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", ts.URL)
		res, err = c.Do(req)
	}
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if out != nil {
		json.NewDecoder(res.Body).Decode(out)
	}
	return res.StatusCode
}

const hashA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

func TestGuestClaimLoginToken(t *testing.T) {
	ts, svc := setup(t)
	c := client()
	var me Account
	call(t, c, ts, "/api/me", nil, &me)
	if me.ID == "" || me.Claimed {
		t.Fatalf("guest: %+v", me)
	}
	var again Account
	call(t, c, ts, "/api/me", nil, &again)
	if again.ID != me.ID {
		t.Fatal("cookie did not persist the guest")
	}
	var tok struct{ Token string }
	call(t, c, ts, "/api/token", map[string]string{"aud": "blockfall"}, &tok)
	claims, err := auth.Verify(svc.PublicKey(), tok.Token, "blockfall", time.Now())
	if err != nil || claims.Sub != me.ID {
		t.Fatalf("token: %v %+v", err, claims)
	}
	if code := call(t, c, ts, "/api/claim", map[string]string{"username": "alice", "hash": hashA}, nil); code != 200 {
		t.Fatalf("claim: %d", code)
	}
	if code := call(t, c, ts, "/api/claim", map[string]string{"username": "alice2", "hash": hashA}, nil); code != 409 {
		t.Fatalf("double claim: %d", code)
	}
	// Another browser: taken username, then login.
	c2 := client()
	call(t, c2, ts, "/api/me", nil, nil)
	if code := call(t, c2, ts, "/api/claim", map[string]string{"username": "ALICE", "hash": hashA}, nil); code != 409 {
		t.Fatalf("case-insensitive uniqueness: %d", code)
	}
	if code := call(t, c2, ts, "/api/login", map[string]string{"username": "alice", "hash": strings.Repeat("b", 64)}, nil); code != 401 {
		t.Fatalf("bad password: %d", code)
	}
	var logged Account
	if code := call(t, c2, ts, "/api/login", map[string]string{"username": "alice", "hash": hashA}, &logged); code != 200 || logged.ID != me.ID {
		t.Fatalf("login: %d %+v", code, logged)
	}
	call(t, c2, ts, "/api/me", nil, &again)
	if again.ID != me.ID {
		t.Fatal("login cookie not applied")
	}
	var renamed Account
	call(t, c2, ts, "/api/rename", map[string]string{"name": "Alice  Smith"}, &renamed)
	if renamed.Name != "Alice Smith" {
		t.Fatalf("rename: %+v", renamed)
	}
	call(t, c2, ts, "/api/logout", map[string]string{}, nil)
	call(t, c2, ts, "/api/me", nil, &again)
	if again.ID == me.ID {
		t.Fatal("logout kept the session")
	}
}

func TestCSRF(t *testing.T) {
	ts, _ := setup(t)
	req, _ := http.NewRequest("POST", ts.URL+"/api/token", strings.NewReader(`{"aud":"x"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", "https://evil.example")
	res, _ := http.DefaultClient.Do(req)
	if res.StatusCode != 403 {
		t.Fatalf("cross origin allowed: %d", res.StatusCode)
	}
	req, _ = http.NewRequest("POST", ts.URL+"/api/token", strings.NewReader(`aud=x`))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	res, _ = http.DefaultClient.Do(req)
	if res.StatusCode != 415 {
		t.Fatalf("form post allowed: %d", res.StatusCode)
	}
}
