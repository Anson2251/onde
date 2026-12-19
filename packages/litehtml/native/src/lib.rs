//! tiny-skia / cosmic-text rasterizer for `@onde/litehtml`.
//!
//! The Rust side knows nothing about HTML or Markdown. The C++ LiteHTML adapter
//! (compiled by `build.rs`) calls these C-ABI drawing primitives with logical
//! CSS-pixel coordinates. They are internal to the plugin.

use cosmic_text::{
    Attrs, Buffer, CacheKey, Family, FontSystem, Metrics, Shaping, Stretch, Style, SwashCache,
    SwashContent, Weight,
};
use std::cell::RefCell;
use std::collections::{HashMap, VecDeque};
use std::ffi::CStr;
use std::os::raw::{c_char, c_void};
use std::rc::Rc;
use tiny_skia::{
    FillRule, GradientStop, Mask, Paint, PathBuilder, Pixmap, Point, Rect, Shader, SpreadMode,
    Stroke, Transform,
};

const FONT_STACK: f32 = 1.2;
const GLYPH_CACHE_MAX_BYTES: usize = 8 * 1024 * 1024;
const SHAPE_CACHE_MAX_ENTRIES: usize = 2048;

thread_local! {
    static SHARED_FONT_SYSTEM: Rc<RefCell<FontSystem>> =
        Rc::new(RefCell::new(FontSystem::new()));
}

#[derive(Clone)]
struct CachedGlyph {
    placement_left: i32,
    placement_top: i32,
    width: u32,
    height: u32,
    content: SwashContent,
    data: Box<[u8]>,
}

struct GlyphCache {
    entries: HashMap<CacheKey, Option<CachedGlyph>>,
    order: VecDeque<(CacheKey, usize)>,
    bytes: usize,
    max_bytes: usize,
}

impl GlyphCache {
    fn new(max_bytes: usize) -> Self {
        Self {
            entries: HashMap::new(),
            order: VecDeque::new(),
            bytes: 0,
            max_bytes,
        }
    }

    fn insert(&mut self, key: CacheKey, glyph: Option<CachedGlyph>) {
        if self.entries.contains_key(&key) {
            return;
        }
        let cost = glyph.as_ref().map_or(16, |g| g.data.len() + 32);
        if cost > self.max_bytes {
            return;
        }
        while self.bytes + cost > self.max_bytes {
            if let Some((old_key, old_cost)) = self.order.pop_front() {
                if self.entries.remove(&old_key).is_some() {
                    self.bytes = self.bytes.saturating_sub(old_cost);
                }
            } else {
                break;
            }
        }
        self.bytes += cost;
        self.order.push_back((key, cost));
        self.entries.insert(key, glyph);
    }

    fn get_or_rasterize(
        &mut self,
        swash: &mut SwashCache,
        font_system: &mut FontSystem,
        key: CacheKey,
    ) -> Option<&CachedGlyph> {
        if !self.entries.contains_key(&key) {
            let rasterized = swash.get_image_uncached(font_system, key).map(|img| {
                CachedGlyph {
                    placement_left: img.placement.left,
                    placement_top: img.placement.top,
                    width: img.placement.width,
                    height: img.placement.height,
                    content: img.content,
                    data: img.data.into_boxed_slice(),
                }
            });
            self.insert(key, rasterized);
        }
        self.entries.get(&key).and_then(|v| v.as_ref())
    }
}

#[derive(Clone, Copy)]
struct CachedShapedGlyph {
    cache_key: CacheKey,
    x: i32,
    y: i32,
    line_y: i32,
}

#[derive(Clone)]
struct CachedRun {
    line_w: f32,
    glyphs: Box<[CachedShapedGlyph]>,
}

struct ShapeCache {
    by_font: HashMap<u64, HashMap<Box<str>, Rc<CachedRun>>>,
    order: VecDeque<(u64, Box<str>)>,
    max_entries: usize,
}

impl ShapeCache {
    fn new(max_entries: usize) -> Self {
        Self {
            by_font: HashMap::new(),
            order: VecDeque::new(),
            max_entries,
        }
    }

    fn clear(&mut self) {
        self.by_font.clear();
        self.order.clear();
    }

    fn get(&self, font_id: u64, text: &str) -> Option<Rc<CachedRun>> {
        self.by_font.get(&font_id)?.get(text).cloned()
    }

    fn insert(&mut self, font_id: u64, text: &str, run: Rc<CachedRun>) {
        if self.order.len() >= self.max_entries {
            if let Some((old_font, old_text)) = self.order.pop_front() {
                if let Some(map) = self.by_font.get_mut(&old_font) {
                    map.remove(old_text.as_ref());
                    if map.is_empty() {
                        self.by_font.remove(&old_font);
                    }
                }
            }
        }
        let key: Box<str> = Box::from(text);
        let map = self.by_font.entry(font_id).or_default();
        if map.insert(key.clone(), run).is_none() {
            self.order.push_back((font_id, key));
        }
    }
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
pub struct LhFontMetrics {
    pub font_size: f32,
    pub height: f32,
    pub ascent: f32,
    pub descent: f32,
    pub x_height: f32,
    pub ch_width: f32,
    pub sub_shift: f32,
    pub super_shift: f32,
    pub line_height: f32,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
pub struct LhColor {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: u8,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
pub struct LhRect {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
pub struct LhRadii {
    pub top_left_x: f32,
    pub top_left_y: f32,
    pub top_right_x: f32,
    pub top_right_y: f32,
    pub bottom_right_x: f32,
    pub bottom_right_y: f32,
    pub bottom_left_x: f32,
    pub bottom_left_y: f32,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
pub struct LhGradientStop {
    pub offset: f32,
    pub color: LhColor,
}

#[derive(Clone)]
struct FontData {
    family: String,
    size: f32, // physical pixels
    weight: Weight,
    style: Style,
    metrics: LhFontMetrics,
    underline: bool,
    strikethrough: bool,
    overline: bool,
}

pub struct Renderer {
    pixmap: Pixmap,
    scale: f32,
    viewport_w: f32,
    viewport_h: f32,
    font_system: Rc<RefCell<FontSystem>>,
    swash_cache: SwashCache,
    glyph_cache: GlyphCache,
    shape_cache: ShapeCache,
    scratch_buffer: Buffer,
    clip_mask: Option<Mask>,
    last_clip_rect: Option<LhRect>,
    last_clip_bbox: Option<(u32, u32, u32, u32)>,
    fonts: HashMap<u64, Rc<FontData>>,
    next_font: u64,
    scissor_y: Option<(u32, u32)>,
}

impl Renderer {
    fn new(pixel_width: u32, pixel_height: u32, scale: f32) -> Option<Self> {
        let pixmap = Pixmap::new(pixel_width.max(1), pixel_height.max(1))?;
        let scale = scale.clamp(0.01, 4.0);
        let font_system = SHARED_FONT_SYSTEM.with(|fs| fs.clone());
        let scratch_buffer = {
            let mut fs = font_system.borrow_mut();
            Buffer::new(&mut fs, Metrics::new(16.0 * scale, (16.0 * scale * FONT_STACK).ceil()))
        };
        Some(Self {
            pixmap,
            scale,
            viewport_w: pixel_width.max(1) as f32 / scale,
            viewport_h: pixel_height.max(1) as f32 / scale,
            font_system,
            swash_cache: SwashCache::new(),
            glyph_cache: GlyphCache::new(GLYPH_CACHE_MAX_BYTES),
            shape_cache: ShapeCache::new(SHAPE_CACHE_MAX_ENTRIES),
            scratch_buffer,
            clip_mask: None,
            last_clip_rect: None,
            last_clip_bbox: None,
            fonts: HashMap::new(),
            next_font: 1,
            scissor_y: None,
        })
    }

    fn resize(&mut self, pixel_width: u32, pixel_height: u32, scale: f32) {
        let pw = pixel_width.max(1);
        let ph = pixel_height.max(1);
        let scale = scale.clamp(0.01, 4.0);
        let scale_changed = (self.scale - scale).abs() > 1e-4;
        self.scale = scale;
        self.viewport_w = pw as f32 / scale;
        self.viewport_h = ph as f32 / scale;
        if scale_changed {
            self.shape_cache.clear();
            self.last_clip_rect = None;
        }
        if self.pixmap.width() != pw || self.pixmap.height() != ph {
            self.pixmap = Pixmap::new(pw, ph).expect("tiny-skia pixmap allocation failed");
            self.clip_mask = None;
            self.last_clip_rect = None;
            self.last_clip_bbox = None;
            self.scissor_y = None;
        }
    }

    fn clear(&mut self) {
        self.pixmap.data_mut().fill(0);
    }

    fn set_scissor_y(&mut self, y0_px: u32, y1_px: u32) {
        let h = self.pixmap.height();
        let y0 = y0_px.min(h);
        let y1 = y1_px.min(h);
        if y0 == 0 && y1 == h {
            self.scissor_y = None;
        } else {
            self.scissor_y = Some((y0, y1));
        }
    }

    fn clear_scissor_y(&mut self) {
        self.scissor_y = None;
    }

    fn effective_clip(&self, clip: Option<LhRect>) -> Option<LhRect> {
        let Some((sy0, sy1)) = self.scissor_y else {
            return clip;
        };
        let s_top = sy0 as f32 / self.scale;
        let s_bot = sy1 as f32 / self.scale;
        match clip {
            None => Some(LhRect {
                x: 0.0,
                y: s_top,
                w: self.viewport_w,
                h: (s_bot - s_top).max(0.0),
            }),
            Some(c) => {
                let top = c.y.max(s_top);
                let bot = (c.y + c.h).min(s_bot);
                Some(LhRect {
                    x: c.x,
                    y: top,
                    w: c.w,
                    h: (bot - top).max(0.0),
                })
            }
        }
    }

    fn clear_region(&mut self, y0_px: u32, y1_px: u32) {
        let w = self.pixmap.width() as usize;
        let h = self.pixmap.height() as usize;
        let y0 = (y0_px as usize).min(h);
        let y1 = (y1_px as usize).min(h);
        if y1 <= y0 {
            return;
        }
        let stride = w * 4;
        let data = self.pixmap.data_mut();
        data[y0 * stride..y1 * stride].fill(0);
    }

    fn shift_vertical(&mut self, dy_px: i32) -> (u32, u32) {
        let w = self.pixmap.width() as usize;
        let h = self.pixmap.height() as usize;
        if dy_px == 0 || h == 0 {
            return (0, 0);
        }
        let abs_dy = dy_px.unsigned_abs() as usize;
        if abs_dy >= h {
            self.clear();
            return (0, h as u32);
        }
        let stride = w * 4;
        let data = self.pixmap.data_mut();
        if dy_px > 0 {
            // Viewport moved down: move surviving bottom rows up to y = 0.
            let src_start = abs_dy * stride;
            let len = (h - abs_dy) * stride;
            data.copy_within(src_start..src_start + len, 0);
            let clear_y0 = h - abs_dy;
            data[clear_y0 * stride..h * stride].fill(0);
            (clear_y0 as u32, h as u32)
        } else {
            // Viewport moved up: move surviving top rows down to y = abs_dy.
            let len = (h - abs_dy) * stride;
            data.copy_within(0..len, abs_dy * stride);
            data[0..abs_dy * stride].fill(0);
            (0, abs_dy as u32)
        }
    }

    fn clip_bounds_px(&self, clip: Option<LhRect>) -> Option<(i32, i32, i32, i32)> {
        let pix_w = self.pixmap.width() as i32;
        let pix_h = self.pixmap.height() as i32;
        let (mut x0, mut y0, mut x1, mut y1) = (0, 0, pix_w, pix_h);
        if let Some(c) = clip {
            if c.w <= 0.0 || c.h <= 0.0 {
                return None;
            }
            let s = self.scale;
            x0 = x0.max((c.x * s).floor().max(0.0) as i32);
            y0 = y0.max((c.y * s).floor().max(0.0) as i32);
            x1 = x1.min(((c.x + c.w) * s).ceil().min(pix_w as f32) as i32);
            y1 = y1.min(((c.y + c.h) * s).ceil().min(pix_h as f32) as i32);
        }
        if let Some((sy0, sy1)) = self.scissor_y {
            y0 = y0.max(sy0 as i32);
            y1 = y1.min(sy1 as i32);
        }
        if x1 <= x0 || y1 <= y0 {
            None
        } else {
            Some((x0, y0, x1, y1))
        }
    }

    fn ensure_clip_mask(&mut self, clip: Option<LhRect>, draw_rect: LhRect) -> bool {
        let Some(c) = clip else {
            return false;
        };
        if c.w <= 0.0 || c.h <= 0.0 {
            return false;
        }
        // Full-viewport clip or clip completely containing the draw bounds needs no mask.
        if c.x <= 0.0 && c.y <= 0.0 && c.x + c.w >= self.viewport_w && c.y + c.h >= self.viewport_h
        {
            return false;
        }
        if draw_rect.x >= c.x
            && draw_rect.y >= c.y
            && draw_rect.x + draw_rect.w <= c.x + c.w
            && draw_rect.y + draw_rect.h <= c.y + c.h
        {
            return false;
        }
        // Reuse existing mask without refilling when consecutive draws share the same clip.
        if let Some(prev) = self.last_clip_rect {
            if (prev.x - c.x).abs() < 1e-3
                && (prev.y - c.y).abs() < 1e-3
                && (prev.w - c.w).abs() < 1e-3
                && (prev.h - c.h).abs() < 1e-3
                && self.clip_mask.is_some()
            {
                return true;
            }
        }
        let s = self.scale;
        let pw = self.pixmap.width();
        let ph = self.pixmap.height();
        let x0 = (c.x * s).max(0.0).min(pw as f32);
        let y0 = (c.y * s).max(0.0).min(ph as f32);
        let x1 = ((c.x + c.w) * s).max(0.0).min(pw as f32);
        let y1 = ((c.y + c.h) * s).max(0.0).min(ph as f32);
        let Some(rect) = Rect::from_xywh(x0, y0, x1 - x0, y1 - y0) else {
            return false;
        };
        let mask = self
            .clip_mask
            .get_or_insert_with(|| Mask::new(pw, ph).expect("tiny-skia mask allocation failed"));
        // Clear only the previously dirtied rows in the reused mask buffer.
        if let Some((_, py0, _, py1)) = self.last_clip_bbox {
            let start = (py0 as usize * pw as usize).min(mask.data().len());
            let end = (py1 as usize * pw as usize).min(mask.data().len());
            if end > start {
                mask.data_mut()[start..end].fill(0);
            }
        } else {
            mask.data_mut().fill(0);
        }
        mask.fill_path(
            &PathBuilder::from_rect(rect),
            FillRule::Winding,
            true,
            Transform::identity(),
        );
        self.last_clip_rect = Some(c);
        self.last_clip_bbox = Some((
            x0.floor() as u32,
            y0.floor() as u32,
            x1.ceil().min(pw as f32) as u32,
            y1.ceil().min(ph as f32) as u32,
        ));
        true
    }

    fn create_font(
        &mut self,
        family: String,
        size: f32,
        weight: i32,
        italic: bool,
        decoration: i32,
    ) -> (u64, LhFontMetrics) {
        let s = self.scale;
        let physical_size = size * s;
        let weight = Weight(weight.clamp(1, 1000) as u16);
        let style = if italic { Style::Italic } else { Style::Normal };
        let line_height = (physical_size * FONT_STACK).ceil();
        let ct_metrics = Metrics::new(physical_size, line_height);
        let family_spec = if family.is_empty() {
            "sans-serif".to_string()
        } else {
            family
        };
        let (family, weight) = {
            let fs = self.font_system.borrow();
            resolve_font_family(fs.db(), &family_spec, weight, style)
        };
        let font_family = family_value(&family);
        let attrs = Attrs::new().family(font_family).weight(weight).style(style);

        // Measure "x" for x_height and "0" for ch_width. These feed
        // LiteHTML's text layout, so they are logical CSS pixels.
        let (x_height, ch_width) = {
            let mut fs = self.font_system.borrow_mut();
            self.scratch_buffer.set_metrics(&mut fs, ct_metrics);
            self.scratch_buffer
                .set_size(&mut fs, Some(f32::MAX), Some(line_height));
            self.scratch_buffer
                .set_text(&mut fs, "x", &attrs, Shaping::Advanced);
            self.scratch_buffer.shape_until_scroll(&mut fs, false);
            let mut x_phys = size * 0.5 * s;
            if let Some(run) = self.scratch_buffer.layout_runs().next() {
                if let Some(glyph) = run.glyphs.iter().next() {
                    let glyph = glyph.physical((0.0, 0.0), 1.0);
                    if let Some(img) =
                        self.glyph_cache
                            .get_or_rasterize(&mut self.swash_cache, &mut fs, glyph.cache_key)
                    {
                        x_phys = img.height as f32;
                    }
                }
            }
            self.scratch_buffer
                .set_text(&mut fs, "0", &attrs, Shaping::Advanced);
            self.scratch_buffer.shape_until_scroll(&mut fs, false);
            let ch_phys = self
                .scratch_buffer
                .layout_runs()
                .flat_map(|run| run.glyphs.iter())
                .map(|g| g.w)
                .next()
                .unwrap_or(size * 0.6 * s);
            (x_phys / s, ch_phys / s)
        };

        let metrics = LhFontMetrics {
            font_size: size,
            height: (size * FONT_STACK).ceil(),
            ascent: (physical_size * 0.8) / s,
            descent: (physical_size * 0.2) / s,
            x_height,
            ch_width,
            sub_shift: size * 0.3,
            super_shift: size * 0.4,
            line_height: (size * FONT_STACK).ceil(),
        };

        let id = self.next_font;
        self.next_font = self.next_font.wrapping_add(1).max(1);
        self.fonts.insert(
            id,
            Rc::new(FontData {
                family,
                size: physical_size,
                weight,
                style,
                metrics,
                underline: (decoration & 1) != 0,
                strikethrough: (decoration & 2) != 0,
                overline: (decoration & 4) != 0,
            }),
        );
        (id, metrics)
    }

    fn delete_font(&mut self, id: u64) {
        self.fonts.remove(&id);
    }

    fn shape_cached(&mut self, text: &str, font_id: u64, font: &FontData) -> Rc<CachedRun> {
        if let Some(hit) = self.shape_cache.get(font_id, text) {
            return hit;
        }
        let s = self.scale;
        let line_height = font.metrics.height * s;
        let ct_metrics = Metrics::new(font.size, line_height);
        let attrs = attrs_for(font);
        let mut line_w = 0.0f32;
        let mut glyphs = Vec::new();
        {
            let mut fs = self.font_system.borrow_mut();
            self.scratch_buffer.set_metrics(&mut fs, ct_metrics);
            self.scratch_buffer
                .set_size(&mut fs, Some(f32::MAX), Some(line_height));
            self.scratch_buffer
                .set_text(&mut fs, text, &attrs, Shaping::Advanced);
            self.scratch_buffer.shape_until_scroll(&mut fs, false);
            for run in self.scratch_buffer.layout_runs() {
                line_w += run.line_w;
                let baseline_y = run.line_y as i32;
                for glyph in run.glyphs.iter() {
                    let physical = glyph.physical((0.0, 0.0), 1.0);
                    glyphs.push(CachedShapedGlyph {
                        cache_key: physical.cache_key,
                        x: physical.x,
                        y: physical.y,
                        line_y: baseline_y,
                    });
                }
            }
        }
        let run = Rc::new(CachedRun {
            line_w,
            glyphs: glyphs.into_boxed_slice(),
        });
        self.shape_cache.insert(font_id, text, run.clone());
        run
    }

    fn text_width(&mut self, text: &str, font_id: u64) -> f32 {
        let Some(font) = self.fonts.get(&font_id).cloned() else {
            return text.len() as f32 * 8.0;
        };
        let run = self.shape_cached(text, font_id, &font);
        run.line_w / self.scale
    }

    fn draw_text(
        &mut self,
        text: &str,
        font_id: u64,
        color: LhColor,
        pos: LhRect,
        clip: Option<LhRect>,
    ) {
        if color.a == 0 {
            return;
        }
        let Some((clip_x0, clip_y0, clip_x1, clip_y1)) = self.clip_bounds_px(clip) else {
            return;
        };
        let Some(font) = self.fonts.get(&font_id).cloned() else {
            return;
        };
        let run = self.shape_cached(text, font_id, &font);
        let s = self.scale;
        let draw_x = (pos.x * s).round() as i32;
        let draw_y = (pos.y * s).round() as i32;

        {
            let mut fs = self.font_system.borrow_mut();
            let pix_w = self.pixmap.width();
            let data = self.pixmap.data_mut();
            let swash = &mut self.swash_cache;
            let cache = &mut self.glyph_cache;
            for glyph in run.glyphs.iter() {
                if let Some(image) = cache.get_or_rasterize(swash, &mut fs, glyph.cache_key) {
                    let gx = draw_x + glyph.x + image.placement_left;
                    let gy = draw_y + glyph.line_y + glyph.y - image.placement_top;
                    let gw = image.width as i32;
                    let gh = image.height as i32;
                    let sx0 = (clip_x0 - gx).max(0);
                    let sy0 = (clip_y0 - gy).max(0);
                    let sx1 = (clip_x1 - gx).min(gw);
                    let sy1 = (clip_y1 - gy).min(gh);
                    if sx1 <= sx0 || sy1 <= sy0 {
                        continue;
                    }
                    match image.content {
                        SwashContent::Mask => {
                            let stride = image.width as usize;
                            for off_y in sy0..sy1 {
                                let py = (gy + off_y) as u32;
                                let row_off = off_y as usize * stride;
                                for off_x in sx0..sx1 {
                                    let alpha = image.data[row_off + off_x as usize];
                                    if alpha != 0 {
                                        let a =
                                            ((alpha as u32 * color.a as u32 + 127) / 255) as u8;
                                        blend_pixel_unmasked(
                                            data,
                                            pix_w,
                                            (gx + off_x) as u32,
                                            py,
                                            color.r,
                                            color.g,
                                            color.b,
                                            a,
                                        );
                                    }
                                }
                            }
                        }
                        SwashContent::Color => {
                            let stride = image.width as usize * 4;
                            for off_y in sy0..sy1 {
                                let py = (gy + off_y) as u32;
                                let row_off = off_y as usize * stride;
                                for off_x in sx0..sx1 {
                                    let i = row_off + off_x as usize * 4;
                                    let a = image.data[i + 3];
                                    if a != 0 {
                                        blend_pixel_unmasked(
                                            data,
                                            pix_w,
                                            (gx + off_x) as u32,
                                            py,
                                            image.data[i],
                                            image.data[i + 1],
                                            image.data[i + 2],
                                            a,
                                        );
                                    }
                                }
                            }
                        }
                        SwashContent::SubpixelMask => {
                            let stride = image.width as usize * 3;
                            for off_y in sy0..sy1 {
                                let py = (gy + off_y) as u32;
                                let row_off = off_y as usize * stride;
                                for off_x in sx0..sx1 {
                                    let i = row_off + off_x as usize * 3;
                                    let alpha = if i + 2 < image.data.len() {
                                        image.data[i + 1]
                                    } else {
                                        0
                                    };
                                    if alpha != 0 {
                                        let a =
                                            ((alpha as u32 * color.a as u32 + 127) / 255) as u8;
                                        blend_pixel_unmasked(
                                            data,
                                            pix_w,
                                            (gx + off_x) as u32,
                                            py,
                                            color.r,
                                            color.g,
                                            color.b,
                                            a,
                                        );
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        // Decorations are drawn as narrow solid rectangles over the run.
        if font.underline || font.strikethrough || font.overline {
            let width = if pos.w > 0.0 {
                pos.w
            } else {
                run.line_w / s
            };
            let thickness = (font.metrics.font_size * 0.06).max(1.0);
            let baseline = pos.y + font.metrics.ascent;
            if font.underline {
                self.draw_rect(
                    pos.x,
                    baseline + thickness,
                    width,
                    thickness,
                    LhRadii::default(),
                    color,
                    clip,
                );
            }
            if font.strikethrough {
                self.draw_rect(
                    pos.x,
                    pos.y + pos.h.max(font.metrics.height) * 0.5,
                    width,
                    thickness,
                    LhRadii::default(),
                    color,
                    clip,
                );
            }
            if font.overline {
                self.draw_rect(
                    pos.x,
                    pos.y,
                    width,
                    thickness,
                    LhRadii::default(),
                    color,
                    clip,
                );
            }
        }
    }

    fn draw_rect(
        &mut self,
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        radii: LhRadii,
        color: LhColor,
        clip: Option<LhRect>,
    ) {
        let clip = self.effective_clip(clip);
        if color.a == 0 || w <= 0.0 || h <= 0.0 || !self.clip_has_area(clip) {
            return;
        }
        let has_radius = radii.top_left_x > 0.0
            || radii.top_left_y > 0.0
            || radii.top_right_x > 0.0
            || radii.top_right_y > 0.0
            || radii.bottom_right_x > 0.0
            || radii.bottom_right_y > 0.0
            || radii.bottom_left_x > 0.0
            || radii.bottom_left_y > 0.0;
        if !has_radius {
            // Intersect axis-aligned rectangles directly with the clip rect — zero mask needed.
            let (mut rx, mut ry, mut rw, mut rh) = (x, y, w, h);
            if let Some(c) = clip {
                let left = rx.max(c.x);
                let top = ry.max(c.y);
                let right = (rx + rw).min(c.x + c.w);
                let bottom = (ry + rh).min(c.y + c.h);
                if right <= left || bottom <= top {
                    return;
                }
                rx = left;
                ry = top;
                rw = right - left;
                rh = bottom - top;
            }
            if let Some(rect) = Rect::from_xywh(rx, ry, rw, rh) {
                let paint = solid_paint(color);
                let transform = Transform::from_scale(self.scale, self.scale);
                self.pixmap.fill_rect(rect, &paint, transform, None);
            }
            return;
        }
        let Some(path) = rounded_rect_path(x, y, w, h, &radii) else {
            return;
        };
        let paint = solid_paint(color);
        let use_mask = self.ensure_clip_mask(clip, LhRect { x, y, w, h });
        let transform = Transform::from_scale(self.scale, self.scale);
        let mask_ref = if use_mask { self.clip_mask.as_ref() } else { None };
        self.pixmap
            .fill_path(&path, &paint, FillRule::Winding, transform, mask_ref);
    }

    fn clip_has_area(&self, clip: Option<LhRect>) -> bool {
        match clip {
            None => true,
            Some(c) => c.w > 0.0 && c.h > 0.0,
        }
    }

    fn draw_linear_gradient(
        &mut self,
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        radii: LhRadii,
        start: Point,
        end: Point,
        stops: &[LhGradientStop],
        clip: Option<LhRect>,
    ) {
        let clip = self.effective_clip(clip);
        if w <= 0.0 || h <= 0.0 || !self.clip_has_area(clip) {
            return;
        }
        if stops.is_empty() {
            return;
        }
        let converted: Vec<GradientStop> = stops
            .iter()
            .map(|stop| {
                let c = stop.color;
                GradientStop::new(
                    stop.offset.clamp(0.0, 1.0),
                    tiny_skia::Color::from_rgba8(c.r, c.g, c.b, c.a),
                )
            })
            .collect();
        if converted.len() < 2 {
            self.draw_rect(x, y, w, h, radii, stops[0].color, clip);
            return;
        }
        let Some(path) = rounded_rect_path(x, y, w, h, &radii) else {
            return;
        };
        let transform = Transform::from_scale(self.scale, self.scale);
        let Some(shader) =
            tiny_skia::LinearGradient::new(start, end, converted, SpreadMode::Pad, transform)
        else {
            return;
        };
        let paint = Paint {
            shader,
            anti_alias: true,
            ..Paint::default()
        };
        let mask_ref = if self.ensure_clip_mask(clip, LhRect { x, y, w, h }) {
            self.clip_mask.as_ref()
        } else {
            None
        };
        self.pixmap
            .fill_path(&path, &paint, FillRule::Winding, transform, mask_ref);
    }

    fn draw_radial_gradient(
        &mut self,
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        radii: LhRadii,
        center: Point,
        radius: f32,
        stops: &[LhGradientStop],
        clip: Option<LhRect>,
    ) {
        let clip = self.effective_clip(clip);
        if w <= 0.0 || h <= 0.0 || !self.clip_has_area(clip) {
            return;
        }
        if stops.is_empty() {
            return;
        }
        let converted: Vec<GradientStop> = stops
            .iter()
            .map(|stop| {
                let c = stop.color;
                GradientStop::new(
                    stop.offset.clamp(0.0, 1.0),
                    tiny_skia::Color::from_rgba8(c.r, c.g, c.b, c.a),
                )
            })
            .collect();
        if converted.len() < 2 {
            self.draw_rect(x, y, w, h, radii, stops[0].color, clip);
            return;
        }
        let Some(path) = rounded_rect_path(x, y, w, h, &radii) else {
            return;
        };
        let transform = Transform::from_scale(self.scale, self.scale);
        let Some(shader) = tiny_skia::RadialGradient::new(
            center,
            center,
            radius.max(0.001),
            converted,
            SpreadMode::Pad,
            transform,
        ) else {
            return;
        };
        let paint = Paint {
            shader,
            anti_alias: true,
            ..Paint::default()
        };
        let mask_ref = if self.ensure_clip_mask(clip, LhRect { x, y, w, h }) {
            self.clip_mask.as_ref()
        } else {
            None
        };
        self.pixmap
            .fill_path(&path, &paint, FillRule::Winding, transform, mask_ref);
    }

    fn draw_marker(
        &mut self,
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        kind: i32,
        color: LhColor,
        clip: Option<LhRect>,
    ) {
        let clip = self.effective_clip(clip);
        if color.a == 0 || w <= 0.0 || h <= 0.0 || !self.clip_has_area(clip) {
            return;
        }
        let paint = solid_paint(color);
        let mask_ref = if self.ensure_clip_mask(clip, LhRect { x, y, w, h }) {
            self.clip_mask.as_ref()
        } else {
            None
        };
        let transform = Transform::from_scale(self.scale, self.scale);
        match kind {
            1 | 2 => {
                let cx = x + w / 2.0;
                let cy = y + h / 2.0;
                let r = w.min(h) / 2.0;
                let Some(path) = PathBuilder::from_circle(cx, cy, r) else {
                    return;
                };
                if kind == 2 {
                    self.pixmap.fill_path(
                        &path,
                        &paint,
                        FillRule::Winding,
                        transform,
                        mask_ref,
                    );
                } else {
                    let stroke = Stroke {
                        width: 1.0,
                        ..Stroke::default()
                    };
                    self.pixmap
                        .stroke_path(&path, &paint, &stroke, transform, mask_ref);
                }
            }
            3 => {
                if let Some(rect) = Rect::from_xywh(x, y, w, h) {
                    self.pixmap
                        .fill_rect(rect, &paint, transform, mask_ref);
                }
            }
            _ => {}
        }
    }

    fn finish_region(&mut self, y0_px: u32, y1_px: u32) {
        // tiny-skia stores premultiplied RGBA. The default public frame contract
        // is straight-alpha RGBA so callers receive ordinary image pixels.
        let w = self.pixmap.width() as usize;
        let h = self.pixmap.height() as usize;
        let y0 = (y0_px as usize).min(h);
        let y1 = (y1_px as usize).min(h);
        if y1 <= y0 {
            return;
        }
        let stride = w * 4;
        for px in self.pixmap.data_mut()[y0 * stride..y1 * stride].chunks_exact_mut(4) {
            let a = px[3] as u32;
            if a == 0 {
                px[0] = 0;
                px[1] = 0;
                px[2] = 0;
            } else if a < 255 {
                px[0] = (((px[0] as u32) * 255 + a / 2) / a).min(255) as u8;
                px[1] = (((px[1] as u32) * 255 + a / 2) / a).min(255) as u8;
                px[2] = (((px[2] as u32) * 255 + a / 2) / a).min(255) as u8;
            }
        }
    }

    fn finish_frame(&mut self) {
        let h = self.pixmap.height();
        self.finish_region(0, h);
    }
}

fn family_value(family: &str) -> Family<'_> {
    match family.to_ascii_lowercase().as_str() {
        "serif" => Family::Serif,
        "sans-serif" | "sans serif" | "system-ui" => Family::SansSerif,
        "monospace" => Family::Monospace,
        "cursive" => Family::Cursive,
        "fantasy" => Family::Fantasy,
        _ => Family::Name(family),
    }
}

fn query_installed_font(
    db: &fontdb::Database,
    family: Family<'_>,
    weight: Weight,
    style: Style,
) -> Option<(String, Weight)> {
    let query = fontdb::Query {
        families: &[family],
        weight,
        stretch: Stretch::Normal,
        style,
    };
    let face = db.face(db.query(&query)?)?;
    let (installed_family, _) = face.families.first()?;
    Some((installed_family.clone(), face.weight))
}

fn resolve_font_family(
    db: &fontdb::Database,
    spec: &str,
    weight: Weight,
    style: Style,
) -> (String, Weight) {
    let mut wants_monospace = false;
    let mut wants_serif = false;
    for part in spec.split(',') {
        let name = part.trim().trim_matches('"').trim_matches('\'').trim();
        if name.is_empty() {
            continue;
        }
        let lower = name.to_ascii_lowercase();
        if lower == "monospace" {
            wants_monospace = true;
        } else if lower == "serif" {
            wants_serif = true;
        }
        if let Some(found) = query_installed_font(db, family_value(name), weight, style) {
            return found;
        }
    }

    // fontdb's generic family names can point at a font that is not installed
    // (for example a Linux fontconfig alias on macOS). Try concrete families
    // that commonly provide sans, serif, and monospace faces on each platform.
    let fallbacks: &[&str] = if wants_monospace {
        &[
            "Menlo",
            "Monaco",
            "SF Mono",
            "DejaVu Sans Mono",
            "Liberation Mono",
            "Noto Sans Mono",
            "Ubuntu Mono",
            "Consolas",
            "Courier New",
        ]
    } else if wants_serif {
        &[
            "Times New Roman",
            "Times",
            "DejaVu Serif",
            "Liberation Serif",
            "Noto Serif",
            "Georgia",
        ]
    } else {
        &[
            "Helvetica Neue",
            "Helvetica",
            "Arial",
            "Liberation Sans",
            "DejaVu Sans",
            "Noto Sans",
            "Ubuntu",
            "Cantarell",
            "Roboto",
            "Segoe UI",
            "Tahoma",
            "Verdana",
        ]
    };
    for fallback in fallbacks {
        if let Some(found) = query_installed_font(db, Family::Name(fallback), weight, style) {
            return found;
        }
    }

    // Last resort: choose the closest-weight installed face of the right kind.
    let mut best: Option<(u16, String, Weight)> = None;
    for face in db.faces() {
        if face.style != style || face.monospaced != wants_monospace {
            continue;
        }
        if let Some((family_name, _)) = face.families.first() {
            let difference = face.weight.0.abs_diff(weight.0);
            if best
                .as_ref()
                .map_or(true, |(best_diff, _, _)| difference < *best_diff)
            {
                best = Some((difference, family_name.clone(), face.weight));
            }
        }
    }
    if let Some((_, family_name, matched_weight)) = best {
        return (family_name, matched_weight);
    }
    ("sans-serif".to_string(), weight)
}

fn attrs_for(font: &FontData) -> Attrs<'_> {
    let family = family_value(&font.family);
    Attrs::new()
        .family(family)
        .weight(font.weight)
        .style(font.style)
}

fn solid_paint(color: LhColor) -> Paint<'static> {
    Paint {
        shader: Shader::SolidColor(tiny_skia::Color::from_rgba8(
            color.r, color.g, color.b, color.a,
        )),
        anti_alias: true,
        ..Paint::default()
    }
}

#[allow(clippy::too_many_arguments)]
#[inline]
fn blend_pixel_unmasked(data: &mut [u8], width: u32, x: u32, y: u32, r: u8, g: u8, b: u8, a: u8) {
    if a == 0 {
        return;
    }
    let idx = (y as usize * width as usize + x as usize) * 4;
    if idx + 3 >= data.len() {
        return;
    }
    let sa = a as u32;
    let sr = (r as u32 * sa + 127) / 255;
    let sg = (g as u32 * sa + 127) / 255;
    let sb = (b as u32 * sa + 127) / 255;
    let dr = data[idx] as u32;
    let dg = data[idx + 1] as u32;
    let db = data[idx + 2] as u32;
    let da = data[idx + 3] as u32;
    let inv = 255 - sa;
    data[idx] = (sr + (dr * inv + 127) / 255).min(255) as u8;
    data[idx + 1] = (sg + (dg * inv + 127) / 255).min(255) as u8;
    data[idx + 2] = (sb + (db * inv + 127) / 255).min(255) as u8;
    data[idx + 3] = (sa + (da * inv + 127) / 255).min(255) as u8;
}

fn rounded_rect_path(x: f32, y: f32, w: f32, h: f32, r: &LhRadii) -> Option<tiny_skia::Path> {
    if w <= 0.0 || h <= 0.0 {
        return None;
    }
    let has = r.top_left_x > 0.0
        || r.top_left_y > 0.0
        || r.top_right_x > 0.0
        || r.top_right_y > 0.0
        || r.bottom_right_x > 0.0
        || r.bottom_right_y > 0.0
        || r.bottom_left_x > 0.0
        || r.bottom_left_y > 0.0;
    if !has {
        return Rect::from_xywh(x, y, w, h).map(PathBuilder::from_rect);
    }
    let mx = w / 2.0;
    let my = h / 2.0;
    let tl_x = r.top_left_x.min(mx);
    let tl_y = r.top_left_y.min(my);
    let tr_x = r.top_right_x.min(mx);
    let tr_y = r.top_right_y.min(my);
    let br_x = r.bottom_right_x.min(mx);
    let br_y = r.bottom_right_y.min(my);
    let bl_x = r.bottom_left_x.min(mx);
    let bl_y = r.bottom_left_y.min(my);
    const K: f32 = 0.552_284_8;
    let mut pb = PathBuilder::new();
    pb.move_to(x + tl_x, y);
    pb.line_to(x + w - tr_x, y);
    if tr_x > 0.0 || tr_y > 0.0 {
        pb.cubic_to(
            x + w - tr_x * (1.0 - K),
            y,
            x + w,
            y + tr_y * (1.0 - K),
            x + w,
            y + tr_y,
        );
    }
    pb.line_to(x + w, y + h - br_y);
    if br_x > 0.0 || br_y > 0.0 {
        pb.cubic_to(
            x + w,
            y + h - br_y * (1.0 - K),
            x + w - br_x * (1.0 - K),
            y + h,
            x + w - br_x,
            y + h,
        );
    }
    pb.line_to(x + bl_x, y + h);
    if bl_x > 0.0 || bl_y > 0.0 {
        pb.cubic_to(
            x + bl_x * (1.0 - K),
            y + h,
            x,
            y + h - bl_y * (1.0 - K),
            x,
            y + h - bl_y,
        );
    }
    pb.line_to(x, y + tl_y);
    if tl_x > 0.0 || tl_y > 0.0 {
        pb.cubic_to(
            x,
            y + tl_y * (1.0 - K),
            x + tl_x * (1.0 - K),
            y,
            x + tl_x,
            y,
        );
    }
    pb.close();
    pb.finish()
}

unsafe fn text_from_ptr<'a>(ptr: *const c_char) -> Option<&'a str> {
    if ptr.is_null() {
        None
    } else {
        CStr::from_ptr(ptr).to_str().ok()
    }
}

unsafe fn clip_from_ptr(ptr: *const LhRect) -> Option<LhRect> {
    if ptr.is_null() {
        None
    } else {
        let c = *ptr;
        if c.w > 0.0 && c.h > 0.0 {
            Some(c)
        } else {
            None
        }
    }
}

macro_rules! renderer_mut {
    ($ptr:expr) => {
        if $ptr.is_null() {
            return;
        } else {
            &mut *$ptr
        }
    };
}

#[no_mangle]
pub extern "C" fn onde_rh_renderer_new(
    pixel_width: u32,
    pixel_height: u32,
    scale: f32,
) -> *mut Renderer {
    match Renderer::new(pixel_width, pixel_height, scale) {
        Some(r) => Box::into_raw(Box::new(r)),
        None => std::ptr::null_mut(),
    }
}

#[no_mangle]
pub unsafe extern "C" fn onde_rh_renderer_free(renderer: *mut Renderer) {
    if !renderer.is_null() {
        drop(Box::from_raw(renderer));
    }
}

#[no_mangle]
pub unsafe extern "C" fn onde_rh_renderer_resize(
    renderer: *mut Renderer,
    pixel_width: u32,
    pixel_height: u32,
    scale: f32,
) {
    let r = renderer_mut!(renderer);
    r.resize(pixel_width, pixel_height, scale);
}

#[no_mangle]
pub unsafe extern "C" fn onde_rh_renderer_clear(renderer: *mut Renderer) {
    let r = renderer_mut!(renderer);
    r.clear();
}

#[no_mangle]
pub unsafe extern "C" fn onde_rh_renderer_clear_region(
    renderer: *mut Renderer,
    y0_px: u32,
    y1_px: u32,
) {
    let r = renderer_mut!(renderer);
    r.clear_region(y0_px, y1_px);
}

#[no_mangle]
pub unsafe extern "C" fn onde_rh_renderer_shift_vertical(
    renderer: *mut Renderer,
    dy_px: i32,
    out_y0: *mut u32,
    out_y1: *mut u32,
) {
    let r = renderer_mut!(renderer);
    let (y0, y1) = r.shift_vertical(dy_px);
    if !out_y0.is_null() {
        *out_y0 = y0;
    }
    if !out_y1.is_null() {
        *out_y1 = y1;
    }
}

#[no_mangle]
pub unsafe extern "C" fn onde_rh_renderer_finish_region(
    renderer: *mut Renderer,
    y0_px: u32,
    y1_px: u32,
) {
    let r = renderer_mut!(renderer);
    r.finish_region(y0_px, y1_px);
}

#[no_mangle]
pub unsafe extern "C" fn onde_rh_renderer_set_scissor_y(
    renderer: *mut Renderer,
    y0_px: u32,
    y1_px: u32,
) {
    let r = renderer_mut!(renderer);
    r.set_scissor_y(y0_px, y1_px);
}

#[no_mangle]
pub unsafe extern "C" fn onde_rh_renderer_clear_scissor_y(renderer: *mut Renderer) {
    let r = renderer_mut!(renderer);
    r.clear_scissor_y();
}

#[no_mangle]
pub unsafe extern "C" fn onde_rh_renderer_data(renderer: *const Renderer) -> *const u8 {
    if renderer.is_null() {
        return std::ptr::null();
    }
    (*renderer).pixmap.data().as_ptr()
}

#[no_mangle]
pub unsafe extern "C" fn onde_rh_renderer_width(renderer: *const Renderer) -> u32 {
    if renderer.is_null() {
        0
    } else {
        (*renderer).pixmap.width()
    }
}

#[no_mangle]
pub unsafe extern "C" fn onde_rh_renderer_height(renderer: *const Renderer) -> u32 {
    if renderer.is_null() {
        0
    } else {
        (*renderer).pixmap.height()
    }
}

#[no_mangle]
pub unsafe extern "C" fn onde_rh_renderer_finish(renderer: *mut Renderer) {
    let r = renderer_mut!(renderer);
    r.finish_frame();
}

#[no_mangle]
pub unsafe extern "C" fn onde_rh_create_font(
    renderer: *mut Renderer,
    family: *const c_char,
    size: f32,
    weight: i32,
    italic: i32,
    decoration: i32,
    out_metrics: *mut LhFontMetrics,
) -> u64 {
    if renderer.is_null() || size <= 0.0 || !size.is_finite() {
        return 0;
    }
    let r = &mut *renderer;
    let family_text = text_from_ptr(family).unwrap_or("").to_string();
    let (id, metrics) = r.create_font(family_text, size, weight, italic != 0, decoration);
    if !out_metrics.is_null() {
        *out_metrics = metrics;
    }
    id
}

#[no_mangle]
pub unsafe extern "C" fn onde_rh_delete_font(renderer: *mut Renderer, font: u64) {
    let r = renderer_mut!(renderer);
    r.delete_font(font);
}

#[no_mangle]
pub unsafe extern "C" fn onde_rh_text_width(
    renderer: *mut Renderer,
    text: *const c_char,
    font: u64,
) -> f32 {
    if renderer.is_null() {
        return 0.0;
    }
    let r = &mut *renderer;
    let text = match text_from_ptr(text) {
        Some(t) => t,
        None => return 0.0,
    };
    r.text_width(text, font)
}

#[no_mangle]
pub unsafe extern "C" fn onde_rh_draw_text(
    renderer: *mut Renderer,
    text: *const c_char,
    font: u64,
    color: LhColor,
    x: f32,
    y: f32,
    w: f32,
    h: f32,
    clip: *const LhRect,
) {
    let r = renderer_mut!(renderer);
    let Some(text) = text_from_ptr(text) else {
        return;
    };
    r.draw_text(
        text,
        font,
        color,
        LhRect { x, y, w, h },
        clip_from_ptr(clip),
    );
}

#[no_mangle]
pub unsafe extern "C" fn onde_rh_draw_rect(
    renderer: *mut Renderer,
    x: f32,
    y: f32,
    w: f32,
    h: f32,
    radii: LhRadii,
    color: LhColor,
    clip: *const LhRect,
) {
    let r = renderer_mut!(renderer);
    r.draw_rect(x, y, w, h, radii, color, clip_from_ptr(clip));
}

#[no_mangle]
pub unsafe extern "C" fn onde_rh_draw_linear_gradient(
    renderer: *mut Renderer,
    x: f32,
    y: f32,
    w: f32,
    h: f32,
    radii: LhRadii,
    start_x: f32,
    start_y: f32,
    end_x: f32,
    end_y: f32,
    stops: *const LhGradientStop,
    stop_count: u32,
    clip: *const LhRect,
) {
    let r = renderer_mut!(renderer);
    if stops.is_null() || stop_count == 0 {
        return;
    }
    let stops = std::slice::from_raw_parts(stops, stop_count as usize);
    r.draw_linear_gradient(
        x,
        y,
        w,
        h,
        radii,
        Point::from_xy(start_x, start_y),
        Point::from_xy(end_x, end_y),
        stops,
        clip_from_ptr(clip),
    );
}

#[allow(clippy::too_many_arguments)]
#[no_mangle]
pub unsafe extern "C" fn onde_rh_draw_radial_gradient(
    renderer: *mut Renderer,
    x: f32,
    y: f32,
    w: f32,
    h: f32,
    radii: LhRadii,
    center_x: f32,
    center_y: f32,
    radius: f32,
    stops: *const LhGradientStop,
    stop_count: u32,
    clip: *const LhRect,
) {
    let r = renderer_mut!(renderer);
    if stops.is_null() || stop_count == 0 {
        return;
    }
    let stops = std::slice::from_raw_parts(stops, stop_count as usize);
    r.draw_radial_gradient(
        x,
        y,
        w,
        h,
        radii,
        Point::from_xy(center_x, center_y),
        radius,
        stops,
        clip_from_ptr(clip),
    );
}

#[no_mangle]
pub unsafe extern "C" fn onde_rh_draw_marker(
    renderer: *mut Renderer,
    x: f32,
    y: f32,
    w: f32,
    h: f32,
    kind: i32,
    color: LhColor,
    clip: *const LhRect,
) {
    let r = renderer_mut!(renderer);
    r.draw_marker(x, y, w, h, kind, color, clip_from_ptr(clip));
}

// ---------------------------------------------------------------------------
// Public plugin C ABI. Rust wrappers guarantee that every exported symbol is
// part of the cdylib's Rust-visible export set; the C++ adapter supplies the
// actual document implementation.
// ---------------------------------------------------------------------------

extern "C" {
    fn onde_lh_native_create() -> *mut c_void;
    fn onde_lh_native_destroy(doc: *mut c_void);
    fn onde_lh_native_set_html(
        doc: *mut c_void,
        html: *const c_char,
        base_url: *const c_char,
    ) -> i32;
    fn onde_lh_native_render(
        doc: *mut c_void,
        width: f32,
        height: f32,
        scroll_top: f32,
        scale: f32,
    ) -> i32;
    fn onde_lh_native_render_premultiplied(
        doc: *mut c_void,
        width: f32,
        height: f32,
        scroll_top: f32,
        scale: f32,
    ) -> i32;
    fn onde_lh_native_pixels(doc: *const c_void) -> *const u8;
    fn onde_lh_native_pixel_width(doc: *const c_void) -> u32;
    fn onde_lh_native_pixel_height(doc: *const c_void) -> u32;
    fn onde_lh_native_content_width(doc: *const c_void) -> f32;
    fn onde_lh_native_content_height(doc: *const c_void) -> f32;
    fn onde_lh_native_scroll_top(doc: *const c_void) -> f32;
    fn onde_lh_native_click(doc: *mut c_void, x: f32, y: f32) -> *const c_char;
    fn onde_lh_native_mouse_down(doc: *mut c_void, x: f32, y: f32, modifiers: u32) -> i32;
    fn onde_lh_native_mouse_up(doc: *mut c_void, x: f32, y: f32, modifiers: u32) -> *const c_char;
    fn onde_lh_native_double_click(doc: *mut c_void, x: f32, y: f32, modifiers: u32) -> i32;
    fn onde_lh_native_select_line(doc: *mut c_void, x: f32, y: f32) -> i32;
    fn onde_lh_native_select_all(doc: *mut c_void) -> i32;
    fn onde_lh_native_clear_selection(doc: *mut c_void) -> i32;
    fn onde_lh_native_selection_text(doc: *mut c_void) -> *const c_char;
    fn onde_lh_native_hover(doc: *mut c_void, x: f32, y: f32) -> *const c_char;
    fn onde_lh_native_error(doc: *const c_void) -> *const c_char;
}

#[no_mangle]
pub extern "C" fn onde_lh_create() -> *mut c_void {
    unsafe { onde_lh_native_create() }
}

#[no_mangle]
pub unsafe extern "C" fn onde_lh_destroy(doc: *mut c_void) {
    onde_lh_native_destroy(doc);
}

#[no_mangle]
pub unsafe extern "C" fn onde_lh_set_html(
    doc: *mut c_void,
    html: *const c_char,
    base_url: *const c_char,
) -> i32 {
    onde_lh_native_set_html(doc, html, base_url)
}

#[no_mangle]
pub unsafe extern "C" fn onde_lh_render(
    doc: *mut c_void,
    width: f32,
    height: f32,
    scroll_top: f32,
    scale: f32,
) -> i32 {
    onde_lh_native_render(doc, width, height, scroll_top, scale)
}

#[no_mangle]
pub unsafe extern "C" fn onde_lh_render_premultiplied(
    doc: *mut c_void,
    width: f32,
    height: f32,
    scroll_top: f32,
    scale: f32,
) -> i32 {
    onde_lh_native_render_premultiplied(doc, width, height, scroll_top, scale)
}

#[no_mangle]
pub unsafe extern "C" fn onde_lh_pixels(doc: *const c_void) -> *const u8 {
    onde_lh_native_pixels(doc)
}

#[no_mangle]
pub unsafe extern "C" fn onde_lh_pixel_width(doc: *const c_void) -> u32 {
    onde_lh_native_pixel_width(doc)
}

#[no_mangle]
pub unsafe extern "C" fn onde_lh_pixel_height(doc: *const c_void) -> u32 {
    onde_lh_native_pixel_height(doc)
}

#[no_mangle]
pub unsafe extern "C" fn onde_lh_content_width(doc: *const c_void) -> f32 {
    onde_lh_native_content_width(doc)
}

#[no_mangle]
pub unsafe extern "C" fn onde_lh_content_height(doc: *const c_void) -> f32 {
    onde_lh_native_content_height(doc)
}

#[no_mangle]
pub unsafe extern "C" fn onde_lh_scroll_top(doc: *const c_void) -> f32 {
    onde_lh_native_scroll_top(doc)
}

#[no_mangle]
pub unsafe extern "C" fn onde_lh_click(doc: *mut c_void, x: f32, y: f32) -> *const c_char {
    onde_lh_native_click(doc, x, y)
}

#[no_mangle]
pub unsafe extern "C" fn onde_lh_mouse_down(
    doc: *mut c_void,
    x: f32,
    y: f32,
    modifiers: u32,
) -> i32 {
    onde_lh_native_mouse_down(doc, x, y, modifiers)
}

#[no_mangle]
pub unsafe extern "C" fn onde_lh_mouse_up(
    doc: *mut c_void,
    x: f32,
    y: f32,
    modifiers: u32,
) -> *const c_char {
    onde_lh_native_mouse_up(doc, x, y, modifiers)
}

#[no_mangle]
pub unsafe extern "C" fn onde_lh_double_click(
    doc: *mut c_void,
    x: f32,
    y: f32,
    modifiers: u32,
) -> i32 {
    onde_lh_native_double_click(doc, x, y, modifiers)
}

#[no_mangle]
pub unsafe extern "C" fn onde_lh_select_line(doc: *mut c_void, x: f32, y: f32) -> i32 {
    onde_lh_native_select_line(doc, x, y)
}

#[no_mangle]
pub unsafe extern "C" fn onde_lh_select_all(doc: *mut c_void) -> i32 {
    onde_lh_native_select_all(doc)
}

#[no_mangle]
pub unsafe extern "C" fn onde_lh_clear_selection(doc: *mut c_void) -> i32 {
    onde_lh_native_clear_selection(doc)
}

#[no_mangle]
pub unsafe extern "C" fn onde_lh_selection_text(doc: *mut c_void) -> *const c_char {
    onde_lh_native_selection_text(doc)
}

#[no_mangle]
pub unsafe extern "C" fn onde_lh_hover(doc: *mut c_void, x: f32, y: f32) -> *const c_char {
    onde_lh_native_hover(doc, x, y)
}

#[no_mangle]
pub unsafe extern "C" fn onde_lh_error(doc: *const c_void) -> *const c_char {
    onde_lh_native_error(doc)
}

fn encode_png_rgba(pixels: &[u8], width: u32, height: u32) -> Result<Vec<u8>, png::EncodingError> {
    let mut output = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut output, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.set_compression(png::Compression::Default);
        let mut writer = encoder.write_header()?;
        writer.write_image_data(pixels)?;
        writer.finish()?;
    }
    Ok(output)
}

/// Render the document (or its full content height when `full_page` is non-zero)
/// and encode the resulting straight-alpha RGBA buffer as PNG. Layout,
/// rasterization and compression stay in native memory. The caller owns the
/// returned PNG buffer and frees it with `onde_lh_free_png_buffer`.
#[no_mangle]
pub unsafe extern "C" fn onde_lh_render_png(
    doc: *mut c_void,
    width: f32,
    height: f32,
    scroll_top: f32,
    scale: f32,
    full_page: i32,
    out_len: *mut usize,
) -> *mut u8 {
    if out_len.is_null() {
        return std::ptr::null_mut();
    }
    *out_len = 0;
    if doc.is_null() {
        return std::ptr::null_mut();
    }
    if !(width > 0.0)
        || !width.is_finite()
        || !(height > 0.0)
        || !height.is_finite()
        || !(scale > 0.0)
        || !scale.is_finite()
        || scale > 4.0
    {
        return std::ptr::null_mut();
    }
    if full_page != 0 {
        if onde_lh_native_render(doc, width, height, 0.0, scale) == 0 {
            return std::ptr::null_mut();
        }
        let content_height = onde_lh_native_content_height(doc);
        if !(content_height > 0.0) || !content_height.is_finite() {
            return std::ptr::null_mut();
        }
        let page_height = content_height.ceil().max(1.0);
        if onde_lh_native_render(doc, width, page_height, 0.0, scale) == 0 {
            return std::ptr::null_mut();
        }
    } else if onde_lh_native_render(doc, width, height, scroll_top, scale) == 0 {
        return std::ptr::null_mut();
    }

    let pixel_width = onde_lh_native_pixel_width(doc);
    let pixel_height = onde_lh_native_pixel_height(doc);
    let pixels_ptr = onde_lh_native_pixels(doc);
    if pixel_width == 0 || pixel_height == 0 || pixels_ptr.is_null() {
        return std::ptr::null_mut();
    }
    let Some(byte_len) = (pixel_width as usize)
        .checked_mul(pixel_height as usize)
        .and_then(|count| count.checked_mul(4))
    else {
        return std::ptr::null_mut();
    };
    let pixels = std::slice::from_raw_parts(pixels_ptr, byte_len);
    match encode_png_rgba(pixels, pixel_width, pixel_height) {
        Ok(output) => {
            let boxed = output.into_boxed_slice();
            let len = boxed.len();
            let ptr = Box::into_raw(boxed) as *mut u8;
            *out_len = len;
            ptr
        }
        Err(_) => std::ptr::null_mut(),
    }
}

/// Deallocate a PNG buffer returned by `onde_lh_render_png`.
#[no_mangle]
pub unsafe extern "C" fn onde_lh_free_png_buffer(ptr: *mut u8, len: usize) {
    if ptr.is_null() || len == 0 {
        return;
    }
    let raw = std::ptr::slice_from_raw_parts_mut(ptr, len);
    drop(Box::from_raw(raw));
}
