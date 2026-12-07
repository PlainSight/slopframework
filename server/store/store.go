// Package store wraps a pure-Go SQLite database with WAL, numbered migrations
// and simple JSON key/value helpers for per-player and per-game data.
package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"

	_ "modernc.org/sqlite"
)

// DB is a thin wrapper around *sql.DB. Use DB.SQL for raw queries.
type DB struct {
	SQL *sql.DB
}

// ErrNotFound is returned by Get helpers when no row exists.
var ErrNotFound = errors.New("store: not found")

// base migrations owned by the framework; games append their own via Migrate.
var frameworkSchema = []string{
	`CREATE TABLE IF NOT EXISTS kv_player (
		player_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL,
		updated INTEGER NOT NULL, PRIMARY KEY (player_id, key));
	 CREATE TABLE IF NOT EXISTS kv_game (
		key TEXT PRIMARY KEY, value TEXT NOT NULL, updated INTEGER NOT NULL);`,
}

// Open opens (creating if needed) the database at path. Use ":memory:" in tests.
func Open(path string) (*DB, error) {
	dsn := path
	if path != ":memory:" {
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			return nil, err
		}
		dsn = "file:" + path
	}
	dsn += "?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=foreign_keys(1)&_pragma=synchronous(NORMAL)"
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	// One connection keeps SQLite simple and avoids SQLITE_BUSY; plenty for one VM.
	db.SetMaxOpenConns(1)
	if err := db.Ping(); err != nil {
		db.Close()
		return nil, err
	}
	s := &DB{SQL: db}
	if _, err := db.Exec(frameworkSchema[0]); err != nil {
		db.Close()
		return nil, err
	}
	return s, nil
}

// Close closes the database.
func (s *DB) Close() error { return s.SQL.Close() }

// Migrate applies migrations[i] for every i >= PRAGMA user_version, in a
// transaction each. Append new migrations; never edit applied ones.
func (s *DB) Migrate(migrations []string) error {
	var v int
	if err := s.SQL.QueryRow("PRAGMA user_version").Scan(&v); err != nil {
		return err
	}
	for i := v; i < len(migrations); i++ {
		tx, err := s.SQL.Begin()
		if err != nil {
			return err
		}
		if _, err := tx.Exec(migrations[i]); err != nil {
			tx.Rollback()
			return fmt.Errorf("store: migration %d: %w", i, err)
		}
		if _, err := tx.Exec(fmt.Sprintf("PRAGMA user_version = %d", i+1)); err != nil {
			tx.Rollback()
			return err
		}
		if err := tx.Commit(); err != nil {
			return err
		}
	}
	return nil
}

// Tx runs fn in a transaction, committing if it returns nil.
func (s *DB) Tx(ctx context.Context, fn func(*sql.Tx) error) error {
	tx, err := s.SQL.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	if err := fn(tx); err != nil {
		tx.Rollback()
		return err
	}
	return tx.Commit()
}

// PlayerGet decodes the JSON value stored for (playerID, key) into out.
func (s *DB) PlayerGet(playerID, key string, out any) error {
	var v string
	err := s.SQL.QueryRow(`SELECT value FROM kv_player WHERE player_id=? AND key=?`, playerID, key).Scan(&v)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	} else if err != nil {
		return err
	}
	return json.Unmarshal([]byte(v), out)
}

// PlayerSet stores value as JSON for (playerID, key).
func (s *DB) PlayerSet(playerID, key string, value any) error {
	b, err := json.Marshal(value)
	if err != nil {
		return err
	}
	_, err = s.SQL.Exec(`INSERT INTO kv_player(player_id,key,value,updated) VALUES(?,?,?,?)
		ON CONFLICT(player_id,key) DO UPDATE SET value=excluded.value, updated=excluded.updated`,
		playerID, key, string(b), time.Now().Unix())
	return err
}

// GameGet decodes the JSON value stored under a game-wide key.
func (s *DB) GameGet(key string, out any) error {
	var v string
	err := s.SQL.QueryRow(`SELECT value FROM kv_game WHERE key=?`, key).Scan(&v)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	} else if err != nil {
		return err
	}
	return json.Unmarshal([]byte(v), out)
}

// GameSet stores a game-wide JSON value.
func (s *DB) GameSet(key string, value any) error {
	b, err := json.Marshal(value)
	if err != nil {
		return err
	}
	_, err = s.SQL.Exec(`INSERT INTO kv_game(key,value,updated) VALUES(?,?,?)
		ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated=excluded.updated`,
		key, string(b), time.Now().Unix())
	return err
}
