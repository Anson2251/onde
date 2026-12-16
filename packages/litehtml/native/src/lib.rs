//! tiny-skia / cosmic-text rasterizer for `@onde/litehtml`.
//!
//! The Rust side knows nothing about HTML or Markdown. The C++ LiteHTML adapter
//! (compiled by `build.rs`) calls these C-ABI drawing primitives with logical
//! CSS-pixel coordinates. They are internal to the plugin.

use cosmic_text::{
    Attrs, Buffer, Family, FontSystem, Metrics, Shaping, Stretch, Style, SwashCache, Weight,
};
use std::collections::HashMap;
use std::ffi::CStr;
use std::os::raw::{c_char, c_void};
use tiny_skia::{
    FillRule, GradientStop, Mask, Paint, PathBuilder, Pixmap, Point, Rect, Shader, SpreadMode,
    Stroke, Transform,
};

const FONT_STACK: f32 = 1.2;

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
    font_system: FontSystem,
    swash_cache: SwashCache,
    fonts: HashMap<u64, FontData>,
    next_font: u64,
}

impl Renderer {
    fn new(pixel_width: u32, pixel_height: u32, scale: f32) -> Option<Self> {
        let pixmap = Pixmap::new(pixel_width.max(1), pixel_height.max(1))?;
        let scale = scale.clamp(0.01, 4.0);
        Some(Self {
            pixmap,
            scale,
            viewport_w: pixel_width as f32 / scale,
            viewport_h: pixel_height as f32 / scale,
            font_system: FontSystem::new(),
            swash_cache: SwashCache::new(),
            fonts: HashMap::new(),
            next_font: 1,
        })
    }

    fn resize(&mut self, pixel_width: u32, pixel_height: u32, scale: f32) {
        let scale = scale.clamp(0.01, 4.0);
        self.scale = scale;
        self.viewport_w = pixel_width.max(1) as f32 / scale;
        self.viewport_h = pixel_height.max(1) as f32 / scale;
        self.pixmap = Pixmap::new(pixel_width.max(1), pixel_height.max(1))
            .expect("tiny-skia pixmap allocation failed");
    }

    fn clear(&mut self) {
        self.pixmap.fill(tiny_skia::Color::TRANSPARENT);
    }

    fn clip_mask(&self, clip: Option<LhRect>) -> Option<Mask> {
        let c = clip?;
        if c.w <= 0.0 || c.h <= 0.0 {
            return None;
        }
        if c.x <= 0.0 && c.y <= 0.0 && c.x + c.w >= self.viewport_w && c.y + c.h >= self.viewport_h
        {
            return None;
        }
        let s = self.scale;
        let rect = Rect::from_xywh(
            (c.x * s).max(0.0),
            (c.y * s).max(0.0),
            (c.w * s).max(0.0),
            (c.h * s).max(0.0),
        )?;
        let mut mask = Mask::new(self.pixmap.width(), self.pixmap.height())?;
        mask.fill_path(
            &PathBuilder::from_rect(rect),
            FillRule::Winding,
            true,
            Transform::identity(),
        );
        Some(mask)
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
        let (family, weight) =
            resolve_font_family(self.font_system.db(), &family_spec, weight, style);
        let font_family = family_value(&family);
        let attrs = Attrs::new().family(font_family).weight(weight).style(style);

        // Measure "x" for x_height and "0" for ch_width. These feed
        // LiteHTML's text layout, so they are logical CSS pixels.
        let x_height = {
            let mut buf = Buffer::new(&mut self.font_system, ct_metrics);
            buf.set_size(&mut self.font_system, Some(f32::MAX), Some(line_height));
            buf.set_text(&mut self.font_system, "x", &attrs, Shaping::Advanced);
            buf.shape_until_scroll(&mut self.font_system, false);
            let mut physical = size * 0.5 * s;
            if let Some(run) = buf.layout_runs().next() {
                if let Some(glyph) = run.glyphs.iter().next() {
                    let glyph = glyph.physical((0.0, 0.0), 1.0);
                    if let Some(img) = self
                        .swash_cache
                        .get_image_uncached(&mut self.font_system, glyph.cache_key)
                    {
                        physical = img.placement.height as f32;
                    }
                }
            }
            physical / s
        };
        let ch_width = {
            let mut buf = Buffer::new(&mut self.font_system, ct_metrics);
            buf.set_size(&mut self.font_system, Some(f32::MAX), Some(line_height));
            buf.set_text(&mut self.font_system, "0", &attrs, Shaping::Advanced);
            buf.shape_until_scroll(&mut self.font_system, false);
            let physical = buf
                .layout_runs()
                .flat_map(|run| run.glyphs.iter())
                .map(|g| g.w)
                .next()
                .unwrap_or(size * 0.6 * s);
            physical / s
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
            FontData {
                family: family.clone(),
                size: physical_size,
                weight,
                style,
                metrics,
                underline: (decoration & 1) != 0,
                strikethrough: (decoration & 2) != 0,
                overline: (decoration & 4) != 0,
            },
        );
        (id, metrics)
    }

    fn delete_font(&mut self, id: u64) {
        self.fonts.remove(&id);
    }

    fn text_width(&mut self, text: &str, font_id: u64) -> f32 {
        let Some(font) = self.fonts.get(&font_id).cloned() else {
            return text.len() as f32 * 8.0;
        };
        let s = self.scale;
        let line_height = font.metrics.height * s;
        let metrics = Metrics::new(font.size, line_height);
        let mut buf = Buffer::new(&mut self.font_system, metrics);
        buf.set_size(&mut self.font_system, Some(f32::MAX), Some(line_height));
        let attrs = attrs_for(&font);
        buf.set_text(&mut self.font_system, text, &attrs, Shaping::Advanced);
        buf.shape_until_scroll(&mut self.font_system, false);
        buf.layout_runs().map(|run| run.line_w).sum::<f32>() / s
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
        let Some(font) = self.fonts.get(&font_id).cloned() else {
            return;
        };
        let s = self.scale;
        let line_height = font.metrics.height * s;
        let ct_metrics = Metrics::new(font.size, line_height);
        let draw_x = (pos.x * s) as i32;
        let draw_y = (pos.y * s) as i32;
        let mask = self.clip_mask(clip);

        {
            let mut buf = Buffer::new(&mut self.font_system, ct_metrics);
            buf.set_size(&mut self.font_system, Some(f32::MAX), Some(line_height));
            let attrs = attrs_for(&font);
            buf.set_text(&mut self.font_system, text, &attrs, Shaping::Advanced);
            buf.shape_until_scroll(&mut self.font_system, false);

            let pix_w = self.pixmap.width() as i32;
            let pix_h = self.pixmap.height() as i32;
            let data = self.pixmap.data_mut();
            let swash = &mut self.swash_cache;
            for run in buf.layout_runs() {
                let baseline_y = run.line_y as i32;
                for glyph in run.glyphs.iter() {
                    let physical = glyph.physical((0.0, 0.0), 1.0);
                    if let Some(image) =
                        swash.get_image_uncached(&mut self.font_system, physical.cache_key)
                    {
                        let gx = draw_x + physical.x + image.placement.left;
                        let gy = draw_y + baseline_y + physical.y - image.placement.top;
                        match image.content {
                            cosmic_text::SwashContent::Mask => {
                                let mut i = 0usize;
                                for off_y in 0..image.placement.height as i32 {
                                    for off_x in 0..image.placement.width as i32 {
                                        let px = gx + off_x;
                                        let py = gy + off_y;
                                        if px >= 0 && px < pix_w && py >= 0 && py < pix_h {
                                            let alpha = image.data[i];
                                            if alpha != 0 {
                                                let a = ((alpha as u32 * color.a as u32 + 127)
                                                    / 255)
                                                    as u8;
                                                blend_pixel(
                                                    data,
                                                    pix_w as u32,
                                                    px as u32,
                                                    py as u32,
                                                    color.r,
                                                    color.g,
                                                    color.b,
                                                    a,
                                                    mask.as_ref(),
                                                );
                                            }
                                        }
                                        i += 1;
                                    }
                                }
                            }
                            cosmic_text::SwashContent::Color => {
                                let mut i = 0usize;
                                for off_y in 0..image.placement.height as i32 {
                                    for off_x in 0..image.placement.width as i32 {
                                        let px = gx + off_x;
                                        let py = gy + off_y;
                                        if px >= 0 && px < pix_w && py >= 0 && py < pix_h {
                                            let r = image.data[i];
                                            let g = image.data[i + 1];
                                            let b = image.data[i + 2];
                                            let a = image.data[i + 3];
                                            if a != 0 {
                                                blend_pixel(
                                                    data,
                                                    pix_w as u32,
                                                    px as u32,
                                                    py as u32,
                                                    r,
                                                    g,
                                                    b,
                                                    a,
                                                    mask.as_ref(),
                                                );
                                            }
                                        }
                                        i += 4;
                                    }
                                }
                            }
                            cosmic_text::SwashContent::SubpixelMask => {
                                let mut i = 0usize;
                                for off_y in 0..image.placement.height as i32 {
                                    for off_x in 0..image.placement.width as i32 {
                                        let px = gx + off_x;
                                        let py = gy + off_y;
                                        if px >= 0 && px < pix_w && py >= 0 && py < pix_h {
                                            let alpha = if i + 2 < image.data.len() {
                                                image.data[i + 1]
                                            } else {
                                                0
                                            };
                                            if alpha != 0 {
                                                let a = ((alpha as u32 * color.a as u32 + 127)
                                                    / 255)
                                                    as u8;
                                                blend_pixel(
                                                    data,
                                                    pix_w as u32,
                                                    px as u32,
                                                    py as u32,
                                                    color.r,
                                                    color.g,
                                                    color.b,
                                                    a,
                                                    mask.as_ref(),
                                                );
                                            }
                                        }
                                        i += 3;
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        // Decorations are drawn as narrow solid rectangles over the run.
        let width = if pos.w > 0.0 {
            pos.w
        } else {
            self.text_width(text, font_id)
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
        if color.a == 0 || w <= 0.0 || h <= 0.0 || !self.clip_has_area(clip) {
            return;
        }
        let Some(path) = rounded_rect_path(x, y, w, h, &radii) else {
            return;
        };
        let paint = solid_paint(color);
        let Some(mask) = self.clip_mask(clip) else {
            let transform = Transform::from_scale(self.scale, self.scale);
            self.pixmap
                .fill_path(&path, &paint, FillRule::Winding, transform, None);
            return;
        };
        let transform = Transform::from_scale(self.scale, self.scale);
        self.pixmap
            .fill_path(&path, &paint, FillRule::Winding, transform, Some(&mask));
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
        let mask = self.clip_mask(clip);
        self.pixmap
            .fill_path(&path, &paint, FillRule::Winding, transform, mask.as_ref());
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
        let mask = self.clip_mask(clip);
        self.pixmap
            .fill_path(&path, &paint, FillRule::Winding, transform, mask.as_ref());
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
        if color.a == 0 || w <= 0.0 || h <= 0.0 || !self.clip_has_area(clip) {
            return;
        }
        let paint = solid_paint(color);
        let mask = self.clip_mask(clip);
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
                        mask.as_ref(),
                    );
                } else {
                    let stroke = Stroke {
                        width: 1.0,
                        ..Stroke::default()
                    };
                    self.pixmap
                        .stroke_path(&path, &paint, &stroke, transform, mask.as_ref());
                }
            }
            3 => {
                if let Some(rect) = Rect::from_xywh(x, y, w, h) {
                    self.pixmap
                        .fill_rect(rect, &paint, transform, mask.as_ref());
                }
            }
            _ => {}
        }
    }

    fn finish_frame(&mut self) {
        // tiny-skia stores premultiplied RGBA. The public frame contract is
        // straight-alpha RGBA so blitRGBA receives ordinary image pixels.
        for px in self.pixmap.data_mut().chunks_exact_mut(4) {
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
fn blend_pixel(
    data: &mut [u8],
    width: u32,
    x: u32,
    y: u32,
    r: u8,
    g: u8,
    b: u8,
    a: u8,
    mask: Option<&Mask>,
) {
    if a == 0 {
        return;
    }
    let pixel_offset = y as usize * width as usize + x as usize;
    let effective_a = if let Some(mask) = mask {
        let mask_data = mask.data();
        if pixel_offset >= mask_data.len() {
            return;
        }
        let mask_val = mask_data[pixel_offset];
        if mask_val == 0 {
            return;
        }
        ((a as u32 * mask_val as u32 + 127) / 255) as u8
    } else {
        a
    };
    if effective_a == 0 {
        return;
    }
    let idx = pixel_offset * 4;
    if idx + 3 >= data.len() {
        return;
    }
    let sa = effective_a as u32;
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
