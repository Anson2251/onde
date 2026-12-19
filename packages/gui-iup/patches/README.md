# Local Cocoa patches for IUP

`scripts/build.sh` applies these git-style patches, in filename order, to the pinned
`gen2brain/iup-go` checkout under `.build/iup-go`. Already-applied patches are skipped so repeated
builds are idempotent.

- `01-cocoa-canvas.patch`: clear canvas tracking state when unmapping; use source-over compositing
  for transparent canvases; use an event-driven `NSScroller` subclass so knob drags do not block
  the JS loop and repaint continuously.
- `02-cocoa-progressbar.patch`: allow toggling marquee mode after creation.
- `03-cocoa-dialog.patch`: preserve minimum/maximum size constraints during Cocoa layout updates.
- `04-cocoa-draw.patch`: clear the reused draw bitmap for `_ONDE_TRANSPARENT` canvases.
- `05-cocoa-scroll-and-image.patch`: use `hasPreciseScrollingDeltas` and `scrollingDeltaY` for
  Cocoa scroll wheel events (setting transient `_ONDE_WHEEL_PRECISE`), and add
  `iupdrvDrawRgbaBuffer()` for direct zero-copy CoreGraphics RGBA/premultiplied blitting.
