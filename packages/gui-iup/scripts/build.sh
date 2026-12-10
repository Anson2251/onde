#!/bin/sh
# Build the single combined native library for @onde/gui-iup (ADR-0017).
#
# Fetches pinned gen2brain/iup-go (IUP 4.1.0, MIT), builds static libiup.a, and
# links it together with gui_shim.c and the host's gui_wait_<os> backend into
# one self-contained shared library (`lib/libonde_gui.dylib` on macOS).
set -eu

root=$(cd "$(dirname "$0")/.." && pwd)
commit=${IUP_COMMIT:-f510b348f2669f2589b21b229508dd52f2a8072f}
src=${IUP_SRC:-$root/.build/iup-go}
host_os=$(uname -s)

if [ "$host_os" != "Darwin" ]; then
    echo "build.sh: macOS (Darwin) is currently supported (Phase 1); Linux GTK (Phase 2) and Windows Win32 (Phase 3) are deferred per ADR-0017" >&2
    exit 1
fi

archs=${ARCHS:-$(uname -m)}
build_dir="$root/.build/cmake-cocoa"

if [ ! -f "$src/iup/external/CMakeLists.txt" ]; then
    echo "fetching gen2brain/iup-go@$commit into $src"
    mkdir -p "$src"
    git init -q "$src"
    git -C "$src" remote remove origin 2>/dev/null || true
    git -C "$src" remote add origin https://github.com/gen2brain/iup-go
    git -C "$src" fetch -q --depth 1 origin "$commit"
    git -C "$src" checkout -q FETCH_HEAD
fi

# Work around upstream iup-go Cocoa bug: cocoaCanvasUnMapMethod releases the canvas view without
# clearing _IUPCOCOA_TRACKINGAREA/_IUPCOCOA_CURSOR_DELEGATE, causing EXC_BAD_ACCESS when a canvas
# (or IupDetachBox's internal grip canvas) is unmapped and remapped via IupReparent.
canvas_m="$src/iup/external/src/cocoa/iupcocoa_canvas.m"
if [ -f "$canvas_m" ] && ! /usr/bin/grep -q "_IUPCOCOA_TRACKINGAREA" "$canvas_m"; then
    python3 - "$canvas_m" <<'PY'
import sys
path = sys.argv[1]
with open(path, "r", encoding="utf-8") as f:
    text = f.read()
needle = "  iupcocoaCommonBaseDestroyContextMenu(ih);\n"
patch = (
    "  iupcocoaCommonBaseDestroyContextMenu(ih);\n"
    "  {\n"
    "    NSTrackingArea* old_area = (NSTrackingArea*)iupAttribGet(ih, \"_IUPCOCOA_TRACKINGAREA\");\n"
    "    if (canvas_view && old_area)\n"
    "      [canvas_view removeTrackingArea:old_area];\n"
    "    iupAttribSet(ih, \"_IUPCOCOA_CURSOR_DELEGATE\", NULL);\n"
    "    iupAttribSet(ih, \"_IUPCOCOA_TRACKINGAREA\", NULL);\n"
    "  }\n"
)
assert needle in text, "expected cocoaCanvasUnMapMethod anchor in iupcocoa_canvas.m"
with open(path, "w", encoding="utf-8") as f:
    f.write(text.replace(needle, patch, 1))
PY
fi

# Work around upstream iup-go Cocoa limitation: cocoaProgressBarSetMarqueeAttrib refuses to toggle
# MARQUEE at runtime if the progress bar was not originally created with MARQUEE=YES.
pbar_m="$src/iup/external/src/cocoa/iupcocoa_progressbar.m"
if [ -f "$pbar_m" ] && /usr/bin/grep -q "if (!ih->data->marquee)" "$pbar_m"; then
    python3 - "$pbar_m" <<'PY'
import sys
path = sys.argv[1]
with open(path, "r", encoding="utf-8") as f:
    text = f.read()
old = """static int cocoaProgressBarSetMarqueeAttrib(Ihandle* ih, const char* value)
{
  if (!ih->data->marquee)
    return 0;

  NSProgressIndicator* progress_bar = cocoaProgressBarGetProgressIndicator(ih);
  if (!progress_bar)
    return 0;

#ifdef GNUSTEP
  if ([progress_bar style] == NSProgressIndicatorStyleSpinning)
    return 0;
#endif

  if (iupStrBoolean(value))
    [progress_bar startAnimation:nil];
  else
    [progress_bar stopAnimation:nil];

  return 1;
}"""
new = """static int cocoaProgressBarSetMarqueeAttrib(Ihandle* ih, const char* value)
{
  NSProgressIndicator* progress_bar = cocoaProgressBarGetProgressIndicator(ih);
  if (!progress_bar)
    return 0;

#ifdef GNUSTEP
  if ([progress_bar style] == NSProgressIndicatorStyleSpinning)
    return 0;
#endif

  if (iupStrBoolean(value))
  {
    ih->data->marquee = 1;
    [progress_bar setIndeterminate:YES];
    [progress_bar startAnimation:nil];
  }
  else
  {
    ih->data->marquee = 0;
    [progress_bar stopAnimation:nil];
    [progress_bar setIndeterminate:NO];
    [progress_bar setMinValue:ih->data->vmin];
    [progress_bar setMaxValue:ih->data->vmax];
    [progress_bar setDoubleValue:ih->data->value];
  }

  return 1;
}"""
assert old in text, "expected cocoaProgressBarSetMarqueeAttrib anchor in iupcocoa_progressbar.m"
with open(path, "w", encoding="utf-8") as f:
    f.write(text.replace(old, new, 1))
PY
fi

# Work around upstream iup-go Cocoa bug: cocoaDialogLayoutUpdateMethod resets
# [NSWindow setContentMinSize:1x1] on every IupRefresh() without restoring MINSIZE/MAXSIZE
# (or honoring content natural size when SHRINK=NO), breaking min-size enforcement whenever
# C-side controls like IupSbox or IupExpander call IupRefresh() internally.
dialog_m="$src/iup/external/src/cocoa/iupcocoa_dialog.m"
if [ -f "$dialog_m" ] && ! /usr/bin/grep -q "_ONDE_EXPLICIT_MINSIZE" "$dialog_m"; then
    python3 - "$dialog_m" <<'PY'
import sys
path = sys.argv[1]
with open(path, "r", encoding="utf-8") as f:
    text = f.read()
old = """    if (!iupAttribGetBoolean(ih, "RESIZE"))
    {
      [the_window setContentMinSize:content_size];
      [the_window setContentMaxSize:content_size];
    }"""
new = """    if (!iupAttribGetBoolean(ih, "RESIZE"))
    {
      [the_window setContentMinSize:content_size];
      [the_window setContentMaxSize:content_size];
    }
    else
    {
      int min_w = 0, min_h = 0, max_w = 0, max_h = 0;
      const char* explicit_min = iupAttribGet(ih, "_ONDE_EXPLICIT_MINSIZE");
      iupStrToIntInt(explicit_min ? explicit_min : iupAttribGet(ih, "MINSIZE"), &min_w, &min_h, 'x');
      iupStrToIntInt(iupAttribGet(ih, "MAXSIZE"), &max_w, &max_h, 'x');
      if (!iupAttribGetBoolean(ih, "SHRINK") && ih->firstchild)
      {
        int nat_w = ih->firstchild->naturalwidth + decor_w;
        int nat_h = ih->firstchild->naturalheight + decor_h;
        if (nat_w > min_w) min_w = nat_w;
        if (nat_h > min_h) min_h = nat_h;
        iupAttribSetStrf(ih, "MINSIZE", "%dx%d", min_w, min_h);
        if (min_w > decor_w && width < min_w - decor_w)
          width = min_w - decor_w;
        if (min_h > decor_h && height < min_h - decor_h)
          height = min_h - decor_h;
        if (width != (int)content_size.width || height != (int)content_size.height)
        {
          content_size = NSMakeSize(width, height);
          [the_window setContentSize:content_size];
        }
      }
      cocoaDialogSetMinMax(ih, min_w, min_h, max_w, max_h);
    }"""
assert old in text, "expected cocoaDialogLayoutUpdateMethod anchor in iupcocoa_dialog.m"
with open(path, "w", encoding="utf-8") as f:
    f.write(text.replace(old, new, 1))
PY
fi

# Patch 4: Enable true per-pixel alpha compositing for transparent canvases/surfaces on macOS.
# - iupcocoaCanvasDrawBuffer uses NSCompositingOperationSourceOver so alpha=0 rounded corners
#   blend over NSBox cards, NSTabView panes, and NSWindow backgrounds instead of replacing pixels.
# - iupdrvDrawCreateCanvas clears the reused HiDPI NSBitmapImageRep to transparent when
#   _ONDE_TRANSPARENT is set on the canvas.
cocoa_canvas="$src/iup/external/src/cocoa/iupcocoa_canvas.m"
if [ -f "$cocoa_canvas" ] && /usr/bin/grep -q 'operation:NSCompositingOperationCopy' "$cocoa_canvas"; then
    python3 - "$cocoa_canvas" <<'PY'
import sys
path = sys.argv[1]
with open(path, "r", encoding="utf-8") as f:
    text = f.read()
old = "           operation:NSCompositingOperationCopy"
new = "           operation:NSCompositingOperationSourceOver"
assert old in text, "expected NSCompositingOperationCopy in iupcocoa_canvas.m"
with open(path, "w", encoding="utf-8") as f:
    f.write(text.replace(old, new, 1))
PY
fi

cocoa_draw="$src/iup/external/src/cocoa/iupcocoa_draw.m"
if [ -f "$cocoa_draw" ] && ! /usr/bin/grep -q '_ONDE_TRANSPARENT' "$cocoa_draw"; then
    python3 - "$cocoa_draw" <<'PY'
import sys
path = sys.argv[1]
with open(path, "r", encoding="utf-8") as f:
    text = f.read()
old = """    CGContextScaleCTM(cgContext, (CGFloat)pixels_w / dc->w, (CGFloat)pixels_h / dc->h);

    NSGraphicsContext* graphicsContext = [NSGraphicsContext graphicsContextWithCGContext:cgContext flipped:YES];"""
new = """    CGContextScaleCTM(cgContext, (CGFloat)pixels_w / dc->w, (CGFloat)pixels_h / dc->h);
    if (iupAttribGet(ih, "_ONDE_TRANSPARENT"))
      CGContextClearRect(cgContext, CGRectMake(0, 0, dc->w, dc->h));

    NSGraphicsContext* graphicsContext = [NSGraphicsContext graphicsContextWithCGContext:cgContext flipped:YES];"""
assert old in text, "expected CGContextScaleCTM anchor in iupcocoa_draw.m"
with open(path, "w", encoding="utf-8") as f:
    f.write(text.replace(old, new, 1))
PY
fi

# Use RelWithDebInfo (-O2 -g -DNDEBUG) rather than Release to avoid IUP's forced
# LTO bitcode in static archives, then strip local symbols from the final dylib.
cmake -S "$src/iup/external" -B "$build_dir" \
    -DIUP_BACKEND=cocoa \
    -DBUILD_SHARED_LIBS=OFF \
    -DCMAKE_POSITION_INDEPENDENT_CODE=ON \
    -DCMAKE_BUILD_TYPE=RelWithDebInfo \
    -DCMAKE_OSX_ARCHITECTURES="$archs"

cmake --build "$build_dir" -j"$(sysctl -n hw.ncpu)"

libiup=$(find "$build_dir" -maxdepth 3 -name 'libiup*.a' | head -n 1)
if [ -z "$libiup" ] || [ ! -f "$libiup" ]; then
    echo "build.sh: failed to locate static libiup.a in $build_dir" >&2
    exit 1
fi

mkdir -p "$root/lib"
out="$root/lib/libonde_gui.dylib"

arch_flags=""
for a in $(printf '%s' "$archs" | tr ';' ' '); do
    arch_flags="$arch_flags -arch $a"
done

echo "linking combined library $out ($archs)"
# shellcheck disable=SC2086
clang -shared -fPIC -O2 $arch_flags \
    -Wall -Wextra -Werror \
    -o "$out" \
    "$root/shim/gui_shim.c" \
    "$root/shim/gui_wait_cocoa.m" \
    -I"$src/iup/external/include" \
    -I"$root/shim" \
    -Wl,-force_load,"$libiup" \
    -Wl,-install_name,@rpath/libonde_gui.dylib \
    -framework Cocoa \
    -framework CoreFoundation \
    -framework QuartzCore \
    -framework ImageIO \
    -framework SystemConfiguration \
    -framework UserNotifications \
    -framework CoreLocation

strip -x "$out"

# Verify both shim and IUP symbols are exported in the single image.
for sym in _gui_open _gui_wait_until _gui_drain _gui_draw_linear_gradient_stops _gui_draw_radial_gradient_stops _gui_draw_rgba _IupOpen _IupStoreAttribute _IupDialog; do
    if ! nm -gU "$out" | /usr/bin/grep -q " $sym\$"; then
        echo "build.sh: missing expected exported symbol $sym in $out" >&2
        exit 1
    fi
done

size=$(stat -f %z "$out")
echo "built $out ($size bytes, $archs)"
