package auth

import (
	"crypto/ed25519"
	"crypto/rand"
	"testing"
	"time"
)

func TestSignVerify(t *testing.T) {
	pub, priv, _ := ed25519.GenerateKey(rand.Reader)
	now := time.Now()
	tok, err := Sign(priv, Claims{Sub: "p1", Name: "A", Aud: "g", Iat: now.Unix(), Exp: now.Add(time.Minute).Unix()})
	if err != nil {
		t.Fatal(err)
	}
	c, err := Verify(pub, tok, "g", now)
	if err != nil || c.Sub != "p1" {
		t.Fatalf("verify: %v %+v", err, c)
	}
	if _, err := Verify(pub, tok, "other", now); err != ErrAudience {
		t.Fatalf("want audience error, got %v", err)
	}
	if _, err := Verify(pub, tok, "g", now.Add(2*time.Minute)); err != ErrExpired {
		t.Fatalf("want expired, got %v", err)
	}
	other, _, _ := ed25519.GenerateKey(rand.Reader)
	if _, err := Verify(other, tok, "g", now); err != ErrSignature {
		t.Fatalf("want signature error, got %v", err)
	}
	if _, err := Verify(pub, tok[:len(tok)-2]+"AA", "g", now); err == nil {
		t.Fatal("tampered token verified")
	}
}
