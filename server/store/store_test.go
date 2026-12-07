package store

import "testing"

func TestMigrateAndKV(t *testing.T) {
	db, err := Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	m := []string{`CREATE TABLE a(x INTEGER)`, `ALTER TABLE a ADD COLUMN y TEXT`}
	if err := db.Migrate(m[:1]); err != nil {
		t.Fatal(err)
	}
	if err := db.Migrate(m); err != nil {
		t.Fatal(err)
	}
	if err := db.Migrate(m); err != nil {
		t.Fatal("re-running migrations should be a no-op:", err)
	}
	type S struct{ N int }
	if err := db.PlayerGet("p", "k", &S{}); err != ErrNotFound {
		t.Fatal(err)
	}
	db.PlayerSet("p", "k", S{3})
	db.PlayerSet("p", "k", S{4})
	var s S
	if err := db.PlayerGet("p", "k", &s); err != nil || s.N != 4 {
		t.Fatal(err, s)
	}
	db.GameSet("g", []int{1, 2})
	var g []int
	if err := db.GameGet("g", &g); err != nil || len(g) != 2 {
		t.Fatal(err, g)
	}
}
