// slopframework client library — import everything from here:
//   import { createApp, GameClient, RollbackSession } from '../lib/slop/index.js'  (from a game page at <site>/<game>/);

export { App, createApp } from './core/app.js';
export { startLoop } from './core/loop.js';
export { Emitter } from './core/events.js';

export { createGL, Shader, Texture, loadTexture, RenderTarget, FullscreenPass } from './gfx/gl.js';
export { Batch2D } from './gfx/batch2d.js';
export { FontAtlas } from './gfx/font.js';
export { Renderer3D, Mesh, Camera } from './gfx/renderer3d.js';
export { mat4, vec3, clamp, lerp, smoothstep, damp, rng, DEG } from './gfx/math.js';
export { rgba, hsl, mix, shade, alpha, packColor } from './gfx/color.js';

export { UI } from './ui/ui.js';
export { defaultTheme, retroTheme, createTheme } from './ui/theme.js';
export { AccountWidget } from './ui/account.js';
export { TextInputBridge } from './ui/textinput.js';

export { Input } from './input/input.js';
export { Audio } from './audio/audio.js';

export { Identity, identity, siteURL } from './net/identity.js';
export { GameClient } from './net/connection.js';
export { BinaryWriter, BinaryReader, OP, INPUT_FORFEIT } from './net/codec.js';
export { RollbackSession } from './net/rollback.js';
export { SnapshotBuffer } from './net/statesync.js';
