// Package auth implements the minimal Ed25519 JWT ("EdDSA") used between the
// identity server (which signs) and game servers (which verify offline).
package auth

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"time"
)

// Claims carried in every player token.
type Claims struct {
	Sub  string `json:"sub"`  // player id
	Name string `json:"name"` // display name at issue time
	Aud  string `json:"aud"`  // game name the token is for
	Iat  int64  `json:"iat"`
	Exp  int64  `json:"exp"`
}

var (
	ErrMalformed = errors.New("auth: malformed token")
	ErrSignature = errors.New("auth: bad signature")
	ErrExpired   = errors.New("auth: token expired")
	ErrAudience  = errors.New("auth: wrong audience")
)

var b64 = base64.RawURLEncoding

const header = `{"alg":"EdDSA","typ":"JWT"}`

// Sign creates a compact JWT.
func Sign(key ed25519.PrivateKey, c Claims) (string, error) {
	payload, err := json.Marshal(c)
	if err != nil {
		return "", err
	}
	signing := b64.EncodeToString([]byte(header)) + "." + b64.EncodeToString(payload)
	sig := ed25519.Sign(key, []byte(signing))
	return signing + "." + b64.EncodeToString(sig), nil
}

// Verify checks signature, expiry and (if aud != "") audience.
func Verify(pub ed25519.PublicKey, token, aud string, now time.Time) (Claims, error) {
	var c Claims
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return c, ErrMalformed
	}
	hdr, err := b64.DecodeString(parts[0])
	if err != nil {
		return c, ErrMalformed
	}
	var h struct{ Alg string }
	if json.Unmarshal(hdr, &h) != nil || h.Alg != "EdDSA" {
		return c, ErrMalformed
	}
	sig, err := b64.DecodeString(parts[2])
	if err != nil {
		return c, ErrMalformed
	}
	if !ed25519.Verify(pub, []byte(parts[0]+"."+parts[1]), sig) {
		return c, ErrSignature
	}
	payload, err := b64.DecodeString(parts[1])
	if err != nil || json.Unmarshal(payload, &c) != nil {
		return c, ErrMalformed
	}
	if now.Unix() >= c.Exp {
		return c, ErrExpired
	}
	if aud != "" && c.Aud != aud {
		return c, ErrAudience
	}
	return c, nil
}

// EncodePublicKey returns the base64url form served at /id/api/pubkey.
func EncodePublicKey(pub ed25519.PublicKey) string { return b64.EncodeToString(pub) }

// DecodePublicKey parses the base64url form.
func DecodePublicKey(s string) (ed25519.PublicKey, error) {
	b, err := b64.DecodeString(s)
	if err != nil || len(b) != ed25519.PublicKeySize {
		return nil, fmt.Errorf("auth: invalid public key")
	}
	return ed25519.PublicKey(b), nil
}

// LoadOrCreateKey reads an Ed25519 seed from path, creating one if missing.
func LoadOrCreateKey(path string) (ed25519.PrivateKey, error) {
	if b, err := os.ReadFile(path); err == nil {
		seed, err := b64.DecodeString(strings.TrimSpace(string(b)))
		if err != nil || len(seed) != ed25519.SeedSize {
			return nil, fmt.Errorf("auth: invalid key file %s", path)
		}
		return ed25519.NewKeyFromSeed(seed), nil
	} else if !os.IsNotExist(err) {
		return nil, err
	}
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return nil, err
	}
	if err := os.WriteFile(path, []byte(b64.EncodeToString(priv.Seed())+"\n"), 0o600); err != nil {
		return nil, err
	}
	return priv, nil
}
