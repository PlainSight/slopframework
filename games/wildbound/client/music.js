// Wildbound's music: three small original chiptunes for ChipMusic, picked by
// what the player's tamer is doing — roaming, creeping through long grass, or
// in a fight. Quiet, rounded voices (soft pulse, triangle bass, light drums).

/** @type {Record<string, import('../lib/slop/index.js').ChipSong>} */
export const SONGS = {
  // Roaming: a bright walking tune in C major.
  roam: {
    bpm: 112, volume: 0.9,
    channels: [
      { wave: 'pulse25', vol: 0.06, vibrato: 0.006, notes: `
        E5 - G5 - C6 - B5 A5 | G5 - E5 - C5 - - . | F5 - A5 - C6 - A5 F5 | G5 - - - D5 - . .
        E5 - G5 - C6 - D6 E6 | D6 - B5 - G5 - E5 G5 | A5 - F5 A5 B5 - D6 B5 | C6 - - - . . . .
        G5 - E5 - C5 - E5 G5 | A5 - G5 - E5 - C5 . | F5 - G5 A5 C6 - A5 G5 | G5 - - - - - . .
        E5 - D5 - C5 - E5 G5 | B5 - A5 - G5 - E5 . | F5 - A5 - G5 - B5 - | C6 - - - - - . .` },
      { wave: 'pulse12', vol: 0.028, notes: `
        C4 E4 G4 E4 C4 E4 G4 E4 | A3 C4 E4 C4 A3 C4 E4 C4 | F3 A3 C4 A3 F3 A3 C4 A3 | G3 B3 D4 B3 G3 B3 D4 B3
        C4 E4 G4 E4 C4 E4 G4 E4 | E3 G3 B3 G3 E3 G3 B3 G3 | F3 A3 C4 A3 G3 B3 D4 B3 | C4 E4 G4 C5 G4 E4 C4 E4` },
      { wave: 'triangle', vol: 0.11, release: 0.03, notes: `
        C3 . C4 . C3 . G3 . | A2 . A3 . A2 . E3 . | F2 . F3 . F2 . C3 . | G2 . G3 . G2 . D3 .
        C3 . C4 . C3 . G3 . | E2 . E3 . E2 . B2 . | F2 . F3 . G2 . G3 . | C3 . G3 . C3 - - .` },
      { wave: 'drums', vol: 0.035, notes: 'k . h . s . h . | k . h k s . h h' },
    ],
  },
  // Long grass: hushed and curious, A minor, sparse.
  grass: {
    bpm: 92, volume: 0.85,
    channels: [
      { wave: 'pulse50', vol: 0.045, vibrato: 0.008, release: 0.12, notes: `
        A4 - - C5 E5 - - . | F5 - E5 - C5 - - . | D5 - F5 - A5 - G5 F5 | E5 - - - G#4 - - .
        A4 - C5 - E5 - A5 - | G5 - F5 - E5 - C5 - | D5 - E5 - F5 - D5 - | E5 - - - - - . .` },
      { wave: 'pulse12', vol: 0.022, notes: `
        A3 C4 E4 A4 E4 C4 A3 C4 | F3 A3 C4 F4 C4 A3 F3 A3 | D3 F3 A3 D4 A3 F3 D3 F3 | E3 G#3 B3 E4 B3 G#3 E3 G#3` },
      { wave: 'triangle', vol: 0.1, release: 0.08, notes: `
        A2 - - - A2 - E2 - | F2 - - - F2 - C3 - | D2 - - - D2 - A2 - | E2 - - - E2 - B2 -` },
      { wave: 'drums', vol: 0.022, notes: 'h . . h . . h . | h . . h . h . .' },
    ],
  },
  // Battle: driving, E minor, quicker.
  battle: {
    bpm: 148, volume: 0.9,
    channels: [
      { wave: 'pulse25', vol: 0.06, notes: `
        E5 - B4 E5 G5 - F#5 E5 | G5 - E5 G5 C6 - B5 A5 | F#5 - D5 F#5 A5 - G5 F#5 | D#5 - F#5 - B5 - - .
        E5 G5 B5 G5 E6 - D6 B5 | C6 - B5 A5 G5 - E5 G5 | A5 - F#5 A5 D6 - C6 A5 | B5 - A5 - F#5 - D#5 -` },
      { wave: 'pulse12', vol: 0.03, notes: `
        . G4 . B4 . G4 . B4 | . E4 . G4 . E4 . G4 | . F#4 . A4 . F#4 . A4 | . D#4 . F#4 . D#4 . F#4` },
      { wave: 'triangle', vol: 0.11, release: 0.02, notes: `
        E2 E3 E2 E3 E2 E3 E2 E3 | C2 C3 C2 C3 C2 C3 C2 C3 | D2 D3 D2 D3 D2 D3 D2 D3 | B1 B2 B1 B2 B1 B2 B1 B2` },
      { wave: 'drums', vol: 0.04, notes: 'k h s h k k s h | k h s h k h s s' },
    ],
  },
};
