// Package wire holds the protocol constants and the binary codec shared with
// the JS client (client/src/net/codec.js). All integers are little-endian.
package wire

import (
	"encoding/binary"
	"errors"
	"math"
)

// Binary opcodes (first byte of every binary frame).
const (
	OpRelay    byte = 0x01
	OpRBInput  byte = 0x10
	OpRBFrame  byte = 0x11
	OpRBHash   byte = 0x12
	OpSnapshot byte = 0x20
	OpInput    byte = 0x21 // client -> server: predicted-input stream
	OpInputAck byte = 0x22 // server -> client: last input applied (sent before each SNAPSHOT)
	OpUser     byte = 0x30
	OpLSCmd    byte = 0x40 // client -> server: one lockstep command (rest of frame)
	OpLSTurn   byte = 0x41 // server -> client: u32 turn, u8 n, n × (u8 slot, varu len, bytes)
	OpLSHash   byte = 0x42 // client -> server: u32 turn, u32 state hash
)

// ProtocolVersion is sent by clients in the hello message.
const ProtocolVersion = 1

// InputForfeit is set by the server on a rollback slot whose player left.
const InputForfeit uint32 = 1 << 31

// ErrShort is returned when a Reader runs past the end of its buffer.
var ErrShort = errors.New("wire: buffer too short")

// Writer appends little-endian values to a byte slice.
type Writer struct{ B []byte }

// NewWriter returns a Writer with the given initial capacity.
func NewWriter(capacity int) *Writer { return &Writer{B: make([]byte, 0, capacity)} }

func (w *Writer) U8(v uint8) { w.B = append(w.B, v) }
func (w *Writer) I8(v int8)  { w.B = append(w.B, byte(v)) }
func (w *Writer) Bool(v bool) {
	if v {
		w.U8(1)
	} else {
		w.U8(0)
	}
}
func (w *Writer) U16(v uint16)   { w.B = binary.LittleEndian.AppendUint16(w.B, v) }
func (w *Writer) I16(v int16)    { w.U16(uint16(v)) }
func (w *Writer) U32(v uint32)   { w.B = binary.LittleEndian.AppendUint32(w.B, v) }
func (w *Writer) I32(v int32)    { w.U32(uint32(v)) }
func (w *Writer) F32(v float32)  { w.U32(math.Float32bits(v)) }
func (w *Writer) F64(v float64)  { w.B = binary.LittleEndian.AppendUint64(w.B, math.Float64bits(v)) }
func (w *Writer) Bytes(v []byte) { w.B = append(w.B, v...) }

// VarU writes an unsigned LEB128 varint.
func (w *Writer) VarU(v uint64) { w.B = binary.AppendUvarint(w.B, v) }

// Str writes a varint length-prefixed UTF-8 string.
func (w *Writer) Str(s string) { w.VarU(uint64(len(s))); w.B = append(w.B, s...) }

// Reader consumes little-endian values. After an error every read returns zero
// and Err() reports the first error.
type Reader struct {
	B   []byte
	Pos int
	err error
}

// NewReader wraps b.
func NewReader(b []byte) *Reader { return &Reader{B: b} }

func (r *Reader) Err() error     { return r.err }
func (r *Reader) Remaining() int { return len(r.B) - r.Pos }

func (r *Reader) take(n int) []byte {
	if r.err != nil || r.Pos+n > len(r.B) {
		r.err = ErrShort
		return nil
	}
	b := r.B[r.Pos : r.Pos+n]
	r.Pos += n
	return b
}

func (r *Reader) U8() uint8 {
	b := r.take(1)
	if b == nil {
		return 0
	}
	return b[0]
}
func (r *Reader) I8() int8   { return int8(r.U8()) }
func (r *Reader) Bool() bool { return r.U8() != 0 }
func (r *Reader) U16() uint16 {
	b := r.take(2)
	if b == nil {
		return 0
	}
	return binary.LittleEndian.Uint16(b)
}
func (r *Reader) I16() int16 { return int16(r.U16()) }
func (r *Reader) U32() uint32 {
	b := r.take(4)
	if b == nil {
		return 0
	}
	return binary.LittleEndian.Uint32(b)
}
func (r *Reader) I32() int32   { return int32(r.U32()) }
func (r *Reader) F32() float32 { return math.Float32frombits(r.U32()) }
func (r *Reader) F64() float64 {
	b := r.take(8)
	if b == nil {
		return 0
	}
	return math.Float64frombits(binary.LittleEndian.Uint64(b))
}

// Bytes returns the next n bytes (aliasing the buffer).
func (r *Reader) Bytes(n int) []byte { return r.take(n) }

// Rest returns all remaining bytes.
func (r *Reader) Rest() []byte { return r.take(r.Remaining()) }

func (r *Reader) VarU() uint64 {
	if r.err != nil {
		return 0
	}
	v, n := binary.Uvarint(r.B[r.Pos:])
	if n <= 0 {
		r.err = ErrShort
		return 0
	}
	r.Pos += n
	return v
}

func (r *Reader) Str() string {
	n := r.VarU()
	if n > uint64(r.Remaining()) {
		r.err = ErrShort
		return ""
	}
	return string(r.take(int(n)))
}
