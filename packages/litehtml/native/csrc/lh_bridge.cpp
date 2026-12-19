// HTML layout bridge for @onde/litehtml.
//
// LiteHTML owns parsing and layout. This file only adapts its
// document_container geometry to a deliberately small C ABI implemented by the
// Rust tiny-skia/cosmic-text renderer. The public entry points use the
// onde_lh_native_* prefix; Rust exposes them under the plugin's public C ABI.

#include <litehtml.h>
#include <litehtml/render_item.h>

#include "plugin_master_css.h"

#include <algorithm>
#include <cfloat>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <memory>
#include <string>
#include <vector>

struct LhColor {
    uint8_t r;
    uint8_t g;
    uint8_t b;
    uint8_t a;
};

struct LhRect {
    float x;
    float y;
    float w;
    float h;
};

struct LhRadii {
    float top_left_x;
    float top_left_y;
    float top_right_x;
    float top_right_y;
    float bottom_right_x;
    float bottom_right_y;
    float bottom_left_x;
    float bottom_left_y;
};

struct LhFontMetrics {
    float font_size;
    float height;
    float ascent;
    float descent;
    float x_height;
    float ch_width;
    float sub_shift;
    float super_shift;
    float line_height;
};

struct LhGradientStop {
    float offset;
    LhColor color;
};

extern "C" {
void *onde_rh_renderer_new(uint32_t pixel_width, uint32_t pixel_height, float scale);
void onde_rh_renderer_free(void *renderer);
void onde_rh_renderer_resize(void *renderer, uint32_t pixel_width, uint32_t pixel_height, float scale);
void onde_rh_renderer_clear(void *renderer);
void onde_rh_renderer_clear_region(void *renderer, uint32_t y0_px, uint32_t y1_px);
void onde_rh_renderer_shift_vertical(void *renderer, int32_t dy_px, uint32_t *out_y0,
                                     uint32_t *out_y1);
void onde_rh_renderer_finish(void *renderer);
void onde_rh_renderer_finish_region(void *renderer, uint32_t y0_px, uint32_t y1_px);
void onde_rh_renderer_set_scissor_y(void *renderer, uint32_t y0_px, uint32_t y1_px);
void onde_rh_renderer_clear_scissor_y(void *renderer);
const uint8_t *onde_rh_renderer_data(const void *renderer);
uint32_t onde_rh_renderer_width(const void *renderer);
uint32_t onde_rh_renderer_height(const void *renderer);

uint64_t onde_rh_create_font(void *renderer, const char *family, float size, int32_t weight,
                             int32_t italic, int32_t decoration, LhFontMetrics *out_metrics);
void onde_rh_delete_font(void *renderer, uint64_t font);
float onde_rh_text_width(void *renderer, const char *text, uint64_t font);
void onde_rh_draw_text(void *renderer, const char *text, uint64_t font, LhColor color, float x,
                       float y, float w, float h, const LhRect *clip);

void onde_rh_draw_rect(void *renderer, float x, float y, float w, float h, LhRadii radii,
                       LhColor color, const LhRect *clip);
void onde_rh_draw_linear_gradient(void *renderer, float x, float y, float w, float h,
                                  LhRadii radii, float start_x, float start_y, float end_x,
                                  float end_y, const LhGradientStop *stops, uint32_t stop_count,
                                  const LhRect *clip);
void onde_rh_draw_radial_gradient(void *renderer, float x, float y, float w, float h,
                                  LhRadii radii, float center_x, float center_y, float radius,
                                  const LhGradientStop *stops, uint32_t stop_count,
                                  const LhRect *clip);
void onde_rh_draw_marker(void *renderer, float x, float y, float w, float h, int32_t kind,
                         LhColor color, const LhRect *clip);
}

struct onde_lh_document;

class OndeContainer final : public litehtml::document_container {
  public:
    explicit OndeContainer(onde_lh_document *owner);

    litehtml::uint_ptr create_font(const litehtml::font_description &descr,
                                   const litehtml::document *doc,
                                   litehtml::font_metrics *fm) override;
    void delete_font(litehtml::uint_ptr hFont) override;
    litehtml::pixel_t text_width(const char *text, litehtml::uint_ptr hFont) override;
    void draw_text(litehtml::uint_ptr hdc, const char *text,
                   const litehtml::draw_text_opt &opt) override;
    litehtml::pixel_t pt_to_px(float pt) const override;
    litehtml::pixel_t get_default_font_size() const override;
    const char *get_default_font_name() const override;
    void draw_list_marker(litehtml::uint_ptr hdc, const litehtml::list_marker &marker,
                          const litehtml::clipping *clip) override;
    litehtml::uint_ptr load_image(const std::string &src, const std::string &baseurl,
                                  bool redraw_on_ready) override;
    void get_image_size(litehtml::uint_ptr image_id, litehtml::size &sz) override;
    void draw_image(litehtml::uint_ptr hdc, const litehtml::background_layer &layer,
                    litehtml::uint_ptr image_id, const litehtml::clipping *clip) override;
    void draw_solid_fill(litehtml::uint_ptr hdc, const litehtml::background_layer &layer,
                         const litehtml::web_color &color,
                         const litehtml::clipping *clip) override;
    void draw_linear_gradient(litehtml::uint_ptr hdc, const litehtml::background_layer &layer,
                              const litehtml::background_layer::linear_gradient &gradient,
                              const litehtml::clipping *clip) override;
    void draw_radial_gradient(litehtml::uint_ptr hdc, const litehtml::background_layer &layer,
                              const litehtml::background_layer::radial_gradient &gradient,
                              const litehtml::clipping *clip) override;
    void draw_conic_gradient(litehtml::uint_ptr hdc, const litehtml::background_layer &layer,
                             const litehtml::background_layer::conic_gradient &gradient,
                             const litehtml::clipping *clip) override;
    void draw_borders(litehtml::uint_ptr hdc, const litehtml::borders &borders,
                      const litehtml::position &draw_pos, bool root,
                      const litehtml::clipping *clip) override;
    void draw_combobox_marker(litehtml::uint_ptr hdc, const litehtml::position &pos,
                              const litehtml::web_color &color,
                              const litehtml::clipping *clip) override;
    void draw_checkbox_marker(litehtml::uint_ptr hdc, const litehtml::position &pos,
                              const litehtml::web_color &color,
                              const litehtml::clipping *clip) override;
    void set_caption(const char *caption) override;
    void set_base_url(const char *base_url) override;
    void link(const std::shared_ptr<litehtml::document> &doc,
              const litehtml::element::ptr &el) override;
    void on_anchor_click(const char *url, const litehtml::element::ptr &el) override;
    void on_mouse_event(const litehtml::element::ptr &el,
                        litehtml::mouse_event event) override;
    void set_cursor(const char *cursor) override;
    void transform_text(std::string &text, litehtml::text_transform tt) override;
    void import_css(std::string &text, const std::string &url, std::string &baseurl) override;
    void get_viewport(litehtml::position &viewport) const override;
    litehtml::element::ptr create_element(const char *tag_name,
                                          const litehtml::string_map &attributes,
                                          const std::shared_ptr<litehtml::document> &doc) override;
    void get_media_features(litehtml::media_features &media) const override;
    void get_language(std::string &language, std::string &culture) const override;

    onde_lh_document *owner;
};

struct onde_lh_document {
    std::string html;
    std::string base_url;
    std::string error;
    std::string last_click;
    std::string selection_text;
    std::string cursor;
    std::unique_ptr<OndeContainer> container;
    litehtml::document::ptr doc;
    void *renderer = nullptr;
    const uint8_t *pixels = nullptr;
    uint32_t pixel_w = 0;
    uint32_t pixel_h = 0;
    float width = 0.0f;
    float height = 0.0f;
    float scale = 1.0f;
    float scroll_top = 0.0f;
    int64_t last_scroll_px = 0;
    float content_w = 0.0f;
    float content_h = 0.0f;
    bool has_render = false;
    bool paint_dirty = true;
    bool last_premultiplied = false;
    bool last_scroll_aligned = false;
    bool mouse_down_active = false;
};

namespace {

LhColor to_color(const litehtml::web_color &color) {
    return LhColor{color.red, color.green, color.blue, color.alpha};
}

LhRadii to_radii(const litehtml::border_radiuses &r) {
    return LhRadii{
        static_cast<float>(r.top_left_x),     static_cast<float>(r.top_left_y),
        static_cast<float>(r.top_right_x),    static_cast<float>(r.top_right_y),
        static_cast<float>(r.bottom_right_x), static_cast<float>(r.bottom_right_y),
        static_cast<float>(r.bottom_left_x),  static_cast<float>(r.bottom_left_y),
    };
}

struct ClipInfo {
    bool draw = true;
    bool has = false;
    LhRect rect{0.0f, 0.0f, 0.0f, 0.0f};
};

ClipInfo clipping_info(const litehtml::clipping *clip) {
    ClipInfo out;
    if (!clip) {
        return out;
    }
    float left = -FLT_MAX;
    float top = -FLT_MAX;
    float right = FLT_MAX;
    float bottom = FLT_MAX;
    clip->apply([&](const litehtml::clipping &part) {
        const auto &p = part.pos();
        left = std::max(left, static_cast<float>(p.x));
        top = std::max(top, static_cast<float>(p.y));
        right = std::min(right, static_cast<float>(p.x + p.width));
        bottom = std::min(bottom, static_cast<float>(p.y + p.height));
    });
    if (right <= left || bottom <= top) {
        out.draw = false;
        return out;
    }
    out.has = true;
    out.rect = LhRect{left, top, right - left, bottom - top};
    return out;
}

const LhRect *optional_clip(const ClipInfo &clip) {
    return clip.has ? &clip.rect : nullptr;
}

float px(const litehtml::pixel_t &value) {
    return static_cast<float>(value);
}

struct LineWord {
    std::shared_ptr<litehtml::element> element;
    litehtml::position pos;
};

void collect_line_words(const std::shared_ptr<litehtml::element> &el,
                        std::vector<LineWord> &out) {
    if (!el) {
        return;
    }
    if (el->is_text() && !el->is_space() && !el->is_break()) {
        const auto render = el->get_render_item();
        if (render && render->is_visible()) {
            out.push_back(LineWord{el, el->get_placement()});
        }
    }
    for (const auto &child : el->children()) {
        collect_line_words(child, out);
    }
}

const litehtml::element *line_block(const litehtml::element *el) {
    while (el) {
        const auto display = el->css().get_display();
        if (el->is_block_box() || display == litehtml::display_table_cell ||
            display == litehtml::display_table_caption) {
            return el;
        }
        el = el->parent().get();
    }
    return nullptr;
}

} // namespace

OndeContainer::OndeContainer(onde_lh_document *owner_) : owner(owner_) {}

namespace {

void *renderer_of(onde_lh_document *owner) {
    return owner ? owner->renderer : nullptr;
}

} // namespace

// ---------------------------------------------------------------------------
// litehtml::document_container implementation
// ---------------------------------------------------------------------------

litehtml::uint_ptr OndeContainer::create_font(const litehtml::font_description &descr,
                                              const litehtml::document *,
                                              litehtml::font_metrics *fm) {
    int decoration = 0;
    if (descr.decoration_line & litehtml::text_decoration_line_underline) {
        decoration |= 1;
    }
    if (descr.decoration_line & litehtml::text_decoration_line_line_through) {
        decoration |= 2;
    }
    if (descr.decoration_line & litehtml::text_decoration_line_overline) {
        decoration |= 4;
    }
    LhFontMetrics metrics{};
    const uint64_t id = onde_rh_create_font(
        renderer_of(owner), descr.family.c_str(), px(descr.size), descr.weight,
        descr.style == litehtml::font_style_italic ? 1 : 0, decoration, &metrics);
    if (fm) {
        fm->font_size = metrics.font_size;
        fm->height = metrics.height;
        fm->ascent = metrics.ascent;
        fm->descent = metrics.descent;
        fm->x_height = metrics.x_height;
        fm->ch_width = metrics.ch_width;
        fm->line_height = metrics.line_height;
        fm->draw_spaces = true;
        fm->sub_shift = metrics.sub_shift;
        fm->super_shift = metrics.super_shift;
    }
    return static_cast<litehtml::uint_ptr>(id);
}

void OndeContainer::delete_font(litehtml::uint_ptr hFont) {
    onde_rh_delete_font(renderer_of(owner), static_cast<uint64_t>(hFont));
}

litehtml::pixel_t OndeContainer::text_width(const char *text, litehtml::uint_ptr hFont) {
    if (!text) {
        return 0.0f;
    }
    return onde_rh_text_width(renderer_of(owner), text, static_cast<uint64_t>(hFont));
}

void OndeContainer::draw_text(litehtml::uint_ptr, const char *text,
                              const litehtml::draw_text_opt &opt) {
    if (!text || !opt.font) {
        return;
    }
    const ClipInfo clip = clipping_info(opt.clip);
    if (!clip.draw) {
        return;
    }
    const auto &pos = opt.pos;
    onde_rh_draw_text(renderer_of(owner), text, static_cast<uint64_t>(opt.font),
                      to_color(opt.color), px(pos.x), px(pos.y), px(pos.width), px(pos.height),
                      optional_clip(clip));
}

litehtml::pixel_t OndeContainer::pt_to_px(float pt) const {
    return pt * 96.0f / 72.0f;
}

litehtml::pixel_t OndeContainer::get_default_font_size() const {
    return 16.0f;
}

const char *OndeContainer::get_default_font_name() const {
    return "sans-serif";
}

void OndeContainer::draw_list_marker(litehtml::uint_ptr, const litehtml::list_marker &marker,
                                     const litehtml::clipping *clip) {
    if (marker.image_id.has_value()) {
        return;
    }
    const ClipInfo info = clipping_info(clip);
    if (!info.draw) {
        return;
    }
    const auto &pos = marker.pos;
    switch (marker.marker_type) {
    case litehtml::list_style_type_circle:
        onde_rh_draw_marker(renderer_of(owner), px(pos.x), px(pos.y), px(pos.width),
                            px(pos.height), 1, to_color(marker.color), optional_clip(info));
        break;
    case litehtml::list_style_type_disc:
        onde_rh_draw_marker(renderer_of(owner), px(pos.x), px(pos.y), px(pos.width),
                            px(pos.height), 2, to_color(marker.color), optional_clip(info));
        break;
    case litehtml::list_style_type_square:
        onde_rh_draw_marker(renderer_of(owner), px(pos.x), px(pos.y), px(pos.width),
                            px(pos.height), 3, to_color(marker.color), optional_clip(info));
        break;
    case litehtml::list_style_type_none:
        break;
    default: {
        std::string label = std::to_string(marker.index) + ".";
        onde_rh_draw_text(renderer_of(owner), label.c_str(), static_cast<uint64_t>(marker.font),
                          to_color(marker.color), px(pos.x), px(pos.y), px(pos.width),
                          px(pos.height), optional_clip(info));
        break;
    }
    }
}

litehtml::uint_ptr OndeContainer::load_image(const std::string &, const std::string &, bool) {
    return 0;
}

void OndeContainer::get_image_size(litehtml::uint_ptr, litehtml::size &sz) {
    sz.width = 0.0f;
    sz.height = 0.0f;
}

void OndeContainer::draw_image(litehtml::uint_ptr, const litehtml::background_layer &,
                               litehtml::uint_ptr, const litehtml::clipping *) {}

void OndeContainer::draw_solid_fill(litehtml::uint_ptr, const litehtml::background_layer &layer,
                                    const litehtml::web_color &color,
                                    const litehtml::clipping *clip) {
    const ClipInfo info = clipping_info(clip);
    if (!info.draw) {
        return;
    }
    const auto &box = layer.border_box;
    onde_rh_draw_rect(renderer_of(owner), px(box.x), px(box.y), px(box.width), px(box.height),
                      to_radii(layer.border_radius), to_color(color), optional_clip(info));
}

void OndeContainer::draw_linear_gradient(
    litehtml::uint_ptr, const litehtml::background_layer &layer,
    const litehtml::background_layer::linear_gradient &gradient,
    const litehtml::clipping *clip) {
    const ClipInfo info = clipping_info(clip);
    if (!info.draw) {
        return;
    }
    std::vector<LhGradientStop> stops;
    stops.reserve(gradient.color_points.size());
    for (const auto &point : gradient.color_points) {
        stops.push_back(LhGradientStop{point.offset, to_color(point.color)});
    }
    const auto &box = layer.border_box;
    onde_rh_draw_linear_gradient(
        renderer_of(owner), px(box.x), px(box.y), px(box.width), px(box.height),
        to_radii(layer.border_radius), px(box.x) + gradient.start.x,
        px(box.y) + gradient.start.y, px(box.x) + gradient.end.x,
        px(box.y) + gradient.end.y, stops.data(), static_cast<uint32_t>(stops.size()),
        optional_clip(info));
}

void OndeContainer::draw_radial_gradient(
    litehtml::uint_ptr, const litehtml::background_layer &layer,
    const litehtml::background_layer::radial_gradient &gradient,
    const litehtml::clipping *clip) {
    const ClipInfo info = clipping_info(clip);
    if (!info.draw) {
        return;
    }
    std::vector<LhGradientStop> stops;
    stops.reserve(gradient.color_points.size());
    for (const auto &point : gradient.color_points) {
        stops.push_back(LhGradientStop{point.offset, to_color(point.color)});
    }
    const auto &box = layer.border_box;
    const float radius = std::max(gradient.radius.x, gradient.radius.y);
    onde_rh_draw_radial_gradient(
        renderer_of(owner), px(box.x), px(box.y), px(box.width), px(box.height),
        to_radii(layer.border_radius), px(box.x) + gradient.position.x,
        px(box.y) + gradient.position.y, radius, stops.data(),
        static_cast<uint32_t>(stops.size()), optional_clip(info));
}

void OndeContainer::draw_conic_gradient(
    litehtml::uint_ptr, const litehtml::background_layer &layer,
    const litehtml::background_layer::conic_gradient &gradient,
    const litehtml::clipping *clip) {
    if (!gradient.color_points.empty()) {
        draw_solid_fill(0, layer, gradient.color_points.front().color, clip);
    }
}

void OndeContainer::draw_borders(litehtml::uint_ptr, const litehtml::borders &borders,
                                 const litehtml::position &pos, bool,
                                 const litehtml::clipping *clip) {
    const ClipInfo info = clipping_info(clip);
    if (!info.draw) {
        return;
    }
    const LhRect *cp = optional_clip(info);
    const float x = px(pos.x);
    const float y = px(pos.y);
    const float w = px(pos.width);
    const float h = px(pos.height);
    auto side = [&](const litehtml::border &border, float sx, float sy, float sw, float sh) {
        if (px(border.width) <= 0.0f || border.color.alpha == 0) {
            return;
        }
        if (sw <= 0.0f || sh <= 0.0f) {
            return;
        }
        onde_rh_draw_rect(renderer_of(owner), sx, sy, sw, sh, LhRadii{}, to_color(border.color),
                          cp);
    };
    side(borders.top, x, y, w, px(borders.top.width));
    side(borders.bottom, x, y + h - px(borders.bottom.width), w, px(borders.bottom.width));
    side(borders.left, x, y, px(borders.left.width), h);
    side(borders.right, x + w - px(borders.right.width), y, px(borders.right.width), h);
}

void OndeContainer::draw_combobox_marker(litehtml::uint_ptr, const litehtml::position &,
                                         const litehtml::web_color &,
                                         const litehtml::clipping *) {}

void OndeContainer::draw_checkbox_marker(litehtml::uint_ptr, const litehtml::position &,
                                         const litehtml::web_color &,
                                         const litehtml::clipping *) {}

void OndeContainer::set_caption(const char *) {}

void OndeContainer::set_base_url(const char *base_url) {
    if (owner && base_url && owner->base_url.empty()) {
        owner->base_url = base_url;
    }
}

void OndeContainer::link(const std::shared_ptr<litehtml::document> &,
                         const litehtml::element::ptr &) {}

void OndeContainer::on_anchor_click(const char *url, const litehtml::element::ptr &) {
    if (owner) {
        owner->last_click = url ? url : "";
    }
}

void OndeContainer::on_mouse_event(const litehtml::element::ptr &, litehtml::mouse_event) {}

void OndeContainer::set_cursor(const char *cursor) {
    if (owner) {
        owner->cursor = cursor ? cursor : "";
    }
}

void OndeContainer::transform_text(std::string &text, litehtml::text_transform tt) {
    if (tt == litehtml::text_transform_uppercase) {
        for (char &ch : text) {
            if (ch >= 'a' && ch <= 'z') {
                ch = static_cast<char>(ch - 'a' + 'A');
            }
        }
    } else if (tt == litehtml::text_transform_lowercase) {
        for (char &ch : text) {
            if (ch >= 'A' && ch <= 'Z') {
                ch = static_cast<char>(ch - 'A' + 'a');
            }
        }
    }
}

void OndeContainer::import_css(std::string &text, const std::string &, std::string &) {
    text.clear();
}

void OndeContainer::get_viewport(litehtml::position &viewport) const {
    const float w = owner ? owner->width : 1.0f;
    const float h = owner ? owner->height : 1.0f;
    viewport = litehtml::position(0.0f, 0.0f, w, h);
}

litehtml::element::ptr OndeContainer::create_element(
    const char *, const litehtml::string_map &,
    const std::shared_ptr<litehtml::document> &) {
    return nullptr;
}

void OndeContainer::get_media_features(litehtml::media_features &media) const {
    const float w = owner ? owner->width : 1.0f;
    const float h = owner ? owner->height : 1.0f;
    media.type = litehtml::media_type_screen;
    media.width = w;
    media.height = h;
    media.device_width = w;
    media.device_height = h;
    media.color = 8;
    media.color_index = 0;
    media.monochrome = 0;
    media.resolution = 96.0f;
    media.hover = litehtml::media_hover_hover;
    media.any_hover = litehtml::media_hover_hover;
    media.pointer = litehtml::media_pointer_fine;
    media.any_pointer = litehtml::media_pointer_fine;
}

void OndeContainer::get_language(std::string &language, std::string &culture) const {
    language = "en";
    culture = "US";
}

// ---------------------------------------------------------------------------
// Document lifecycle. These functions are called from Rust's public ABI wrappers.
// ---------------------------------------------------------------------------

extern "C" {

onde_lh_document *onde_lh_native_create() {
    try {
        auto *doc = new onde_lh_document();
        doc->container = std::make_unique<OndeContainer>(doc);
        return doc;
    } catch (...) {
        return nullptr;
    }
}

void onde_lh_native_destroy(onde_lh_document *doc) {
    if (!doc) {
        return;
    }
    doc->doc.reset();
    if (doc->renderer) {
        onde_rh_renderer_free(doc->renderer);
        doc->renderer = nullptr;
    }
    doc->container.reset();
    delete doc;
}

int onde_lh_native_set_html(onde_lh_document *doc, const char *html, const char *base_url) {
    if (!doc) {
        return 0;
    }
    try {
        if (!html) {
            doc->error = "html must not be NULL";
            return 0;
        }
        doc->html = html;
        doc->base_url = base_url ? base_url : "";
        doc->doc.reset();
        doc->pixels = nullptr;
        doc->has_render = false;
        doc->paint_dirty = true;
        doc->mouse_down_active = false;
        doc->last_click.clear();
        doc->selection_text.clear();
        doc->cursor.clear();
        doc->error.clear();
        return 1;
    } catch (const std::exception &e) {
        doc->error = e.what();
    } catch (...) {
        doc->error = "set_html failed";
    }
    return 0;
}

static bool build_document(onde_lh_document *doc) {
    if (!doc->container) {
        doc->container = std::make_unique<OndeContainer>(doc);
    }
    std::string master_css = litehtml::master_css;
    master_css += "\n";
    master_css += kPluginMasterCss;
    doc->doc = litehtml::document::createFromString(doc->html, doc->container.get(), master_css,
                                                    std::string());
    if (!doc->doc) {
        doc->error = "LiteHTML could not create the document";
        return false;
    }
    // Release raw HTML source once LiteHTML has parsed it into the DOM.
    std::string().swap(doc->html);
    return true;
}

static int render_impl(onde_lh_document *doc, float width, float height, float scroll_top,
                       float scale, bool premultiplied) {
    if (!doc) {
        return 0;
    }
    try {
        if (!(width > 0.0f) || !std::isfinite(width) || !(height > 0.0f) ||
            !std::isfinite(height) || !(scale > 0.0f) || !std::isfinite(scale) || scale > 4.0f) {
            doc->error = "render requires positive finite size and scale in (0, 4]";
            return 0;
        }
        doc->error.clear();
        const uint32_t pw = static_cast<uint32_t>(std::max(1.0f, std::ceil(width * scale)));
        const uint32_t ph = static_cast<uint32_t>(std::max(1.0f, std::ceil(height * scale)));
        const bool same_viewport = doc->has_render && doc->renderer &&
                                   doc->pixel_w == pw && doc->pixel_h == ph &&
                                   std::fabs(doc->width - width) < 1e-4f &&
                                   std::fabs(doc->height - height) < 1e-4f &&
                                   std::fabs(doc->scale - scale) < 1e-4f;

        // Fonts are created by LiteHTML during layout, so the renderer must
        // exist and have its final scale before the document is built.
        if (!doc->renderer) {
            doc->renderer = onde_rh_renderer_new(pw, ph, scale);
            if (!doc->renderer) {
                doc->error = "renderer allocation failed";
                return 0;
            }
        } else {
            onde_rh_renderer_resize(doc->renderer, pw, ph, scale);
        }

        const float prev_scroll = doc->scroll_top;
        const int64_t prev_scroll_px = doc->last_scroll_px;
        const float prev_content_w = doc->content_w;
        const float prev_content_h = doc->content_h;
        const bool can_reuse_paint = same_viewport && !doc->paint_dirty &&
                                     doc->last_premultiplied == premultiplied;

        doc->width = width;
        doc->height = height;
        doc->scale = scale;

        bool built = false;
        if (!doc->doc) {
            if (!build_document(doc)) {
                doc->pixels = nullptr;
                doc->has_render = false;
                return 0;
            }
            built = true;
        }
        const float measured = px(doc->doc->render_if_needed(width));
        doc->content_w = px(doc->doc->width());
        doc->content_h = std::max(measured, px(doc->doc->height()));
        if (!(doc->content_h > 0.0f)) {
            doc->content_h = 1.0f;
        }

        const float max_scroll = std::max(0.0f, doc->content_h - height);
        const float requested_scroll =
            std::isfinite(scroll_top) ? std::min(std::max(scroll_top, 0.0f), max_scroll) : 0.0f;
        const double scroll_px_exact = static_cast<double>(requested_scroll) * static_cast<double>(scale);
        const int64_t scroll_px_rounded = static_cast<int64_t>(std::llround(scroll_px_exact));
        const bool scroll_is_logical_int =
            std::fabs(requested_scroll - std::round(requested_scroll)) < 1e-3f;
        const bool scroll_is_pixel_aligned =
            scroll_is_logical_int &&
            std::fabs(scroll_px_exact - static_cast<double>(scroll_px_rounded)) < 1e-2;
        const bool layout_unchanged =
            !built && std::fabs(prev_content_w - doc->content_w) < 1e-4f &&
            std::fabs(prev_content_h - doc->content_h) < 1e-4f;

        // Fast path 1: identical frame (no scroll, no state change) — zero redraw.
        if (can_reuse_paint && layout_unchanged &&
            std::fabs(requested_scroll - prev_scroll) < 1e-4f) {
            doc->pixels = onde_rh_renderer_data(doc->renderer);
            doc->pixel_w = pw;
            doc->pixel_h = ph;
            doc->scroll_top = requested_scroll;
            doc->last_scroll_px = scroll_px_rounded;
            return 1;
        }

        // Fast path 2: pure vertical scroll by integer physical pixels with no fixed boxes.
        const int64_t dy_px = scroll_px_rounded - prev_scroll_px;
        const bool can_shift =
            can_reuse_paint && doc->last_scroll_aligned && layout_unchanged &&
            scroll_is_pixel_aligned && !doc->doc->layout_has_fixed_boxes() && dy_px != 0 &&
            std::llabs(dy_px) < static_cast<int64_t>(ph);

        if (can_shift) {
            uint32_t strip_y0 = 0;
            uint32_t strip_y1 = 0;
            onde_rh_renderer_shift_vertical(doc->renderer, static_cast<int32_t>(dy_px), &strip_y0,
                                            &strip_y1);
            if (strip_y1 > strip_y0) {
                // Pad LiteHTML's clip slightly so boundary rows are never culled;
                // the renderer's exact physical-row scissor keeps writes inside [strip_y0, strip_y1).
                const float clip_top = std::max(0.0f, static_cast<float>(strip_y0) / scale - 1.0f);
                const float clip_bot = std::min(height, static_cast<float>(strip_y1) / scale + 1.0f);
                const litehtml::position strip_clip(0.0f, clip_top, width, clip_bot - clip_top);
                onde_rh_renderer_set_scissor_y(doc->renderer, strip_y0, strip_y1);
                doc->doc->draw(reinterpret_cast<litehtml::uint_ptr>(doc->renderer), 0.0f,
                               -requested_scroll, &strip_clip);
                onde_rh_renderer_clear_scissor_y(doc->renderer);
                if (!premultiplied) {
                    onde_rh_renderer_finish_region(doc->renderer, strip_y0, strip_y1);
                }
            }
        } else {
            onde_rh_renderer_clear_scissor_y(doc->renderer);
            onde_rh_renderer_clear(doc->renderer);
            const litehtml::position viewport(0.0f, 0.0f, width, height);
            doc->doc->draw(reinterpret_cast<litehtml::uint_ptr>(doc->renderer), 0.0f,
                           -requested_scroll, &viewport);
            if (!premultiplied) {
                onde_rh_renderer_finish(doc->renderer);
            }
        }

        doc->pixels = onde_rh_renderer_data(doc->renderer);
        doc->pixel_w = onde_rh_renderer_width(doc->renderer);
        doc->pixel_h = onde_rh_renderer_height(doc->renderer);
        doc->scroll_top = requested_scroll;
        doc->last_scroll_px = scroll_px_rounded;
        doc->last_scroll_aligned = scroll_is_pixel_aligned;
        doc->has_render = true;
        doc->paint_dirty = false;
        doc->last_premultiplied = premultiplied;
        return 1;
    } catch (const std::exception &e) {
        doc->error = e.what();
    } catch (...) {
        doc->error = "render failed";
    }
    return 0;
}

int onde_lh_native_render(onde_lh_document *doc, float width, float height, float scroll_top,
                          float scale) {
    return render_impl(doc, width, height, scroll_top, scale, false);
}

int onde_lh_native_render_premultiplied(onde_lh_document *doc, float width, float height,
                                        float scroll_top, float scale) {
    return render_impl(doc, width, height, scroll_top, scale, true);
}

const uint8_t *onde_lh_native_pixels(const onde_lh_document *doc) {
    return doc ? doc->pixels : nullptr;
}
uint32_t onde_lh_native_pixel_width(const onde_lh_document *doc) {
    return doc ? doc->pixel_w : 0;
}
uint32_t onde_lh_native_pixel_height(const onde_lh_document *doc) {
    return doc ? doc->pixel_h : 0;
}
float onde_lh_native_content_width(const onde_lh_document *doc) {
    return doc ? doc->content_w : 0.0f;
}
float onde_lh_native_content_height(const onde_lh_document *doc) {
    return doc ? doc->content_h : 0.0f;
}
float onde_lh_native_scroll_top(const onde_lh_document *doc) {
    return doc ? doc->scroll_top : 0.0f;
}
const char *onde_lh_native_error(const onde_lh_document *doc) {
    return doc ? doc->error.c_str() : "no document";
}

static void ignore_redraw(const litehtml::position &) {}

const char *onde_lh_native_click(onde_lh_document *doc, float x, float y) {
    if (!doc || !doc->doc || !doc->has_render || !std::isfinite(x) || !std::isfinite(y)) {
        return nullptr;
    }
    try {
        if (x < 0.0f || y < 0.0f || x >= doc->width || y >= doc->height) {
            return nullptr;
        }
        doc->last_click.clear();
        const float doc_y = y + doc->scroll_top;
        doc->doc->on_lbutton_down(x, doc_y, x, y, ignore_redraw);
        doc->doc->on_lbutton_up(x, doc_y, x, y, ignore_redraw);
        return doc->last_click.empty() ? nullptr : doc->last_click.c_str();
    } catch (...) {
        doc->error = "click failed";
        return nullptr;
    }
}

static litehtml::mouse_modifiers selection_modifiers(uint32_t modifiers) {
    return static_cast<litehtml::mouse_modifiers>(modifiers & 3u);
}

static bool clamp_to_viewport(const onde_lh_document *doc, float x, float y, float &out_x,
                              float &out_y) {
    if (!doc || !std::isfinite(x) || !std::isfinite(y) || !(doc->width > 0.0f) ||
        !(doc->height > 0.0f)) {
        return false;
    }
    out_x = std::min(std::max(x, 0.0f), std::max(0.0f, doc->width - 0.01f));
    out_y = std::min(std::max(y, 0.0f), std::max(0.0f, doc->height - 0.01f));
    return true;
}

int onde_lh_native_mouse_down(onde_lh_document *doc, float x, float y, uint32_t modifiers) {
    if (!doc || !doc->doc || !doc->has_render || !std::isfinite(x) || !std::isfinite(y)) {
        return 0;
    }
    try {
        if (x < 0.0f || y < 0.0f || x >= doc->width || y >= doc->height) {
            return 0;
        }
        doc->last_click.clear();
        const float doc_y = y + doc->scroll_top;
        doc->mouse_down_active = true;
        doc->paint_dirty = true;
        doc->doc->on_lbutton_down(x, doc_y, x, y, selection_modifiers(modifiers), ignore_redraw);
        return 1;
    } catch (...) {
        doc->error = "mouse down failed";
        return 0;
    }
}

const char *onde_lh_native_mouse_up(onde_lh_document *doc, float x, float y,
                                    uint32_t modifiers) {
    if (!doc || !doc->doc || !doc->has_render) {
        return nullptr;
    }
    try {
        float vx = 0.0f;
        float vy = 0.0f;
        if (!clamp_to_viewport(doc, x, y, vx, vy)) {
            return nullptr;
        }
        const float doc_y = vy + doc->scroll_top;
        doc->mouse_down_active = false;
        doc->paint_dirty = true;
        doc->doc->on_lbutton_up(vx, doc_y, vx, vy, selection_modifiers(modifiers), ignore_redraw);
        return doc->last_click.empty() ? nullptr : doc->last_click.c_str();
    } catch (...) {
        doc->error = "mouse up failed";
        return nullptr;
    }
}

int onde_lh_native_double_click(onde_lh_document *doc, float x, float y, uint32_t modifiers) {
    if (!doc || !doc->doc || !doc->has_render || !std::isfinite(x) || !std::isfinite(y)) {
        return 0;
    }
    try {
        if (x < 0.0f || y < 0.0f || x >= doc->width || y >= doc->height) {
            return 0;
        }
        const float doc_y = y + doc->scroll_top;
        doc->paint_dirty = true;
        return doc->doc->on_lbutton_double_click(x, doc_y, x, y, selection_modifiers(modifiers),
                                                 ignore_redraw)
                   ? 1
                   : 0;
    } catch (...) {
        doc->error = "double click failed";
        return 0;
    }
}

int onde_lh_native_select_line(onde_lh_document *doc, float x, float y) {
    if (!doc || !doc->doc || !doc->has_render || !std::isfinite(x) || !std::isfinite(y)) {
        return 0;
    }
    try {
        if (x < 0.0f || y < 0.0f || x >= doc->width || y >= doc->height) {
            return 0;
        }
        const auto root = doc->doc->root();
        if (!root) {
            return 0;
        }
        std::vector<LineWord> words;
        collect_line_words(root, words);
        const float doc_y = y + doc->scroll_top;
        LineWord clicked;
        bool found = false;
        float best_distance = FLT_MAX;
        for (const auto &word : words) {
            const float top = px(word.pos.y);
            const float bottom = top + px(word.pos.height);
            if (doc_y < top || doc_y > bottom) {
                continue;
            }
            const float left = px(word.pos.x);
            const float right = left + px(word.pos.width);
            const float dx = x < left ? left - x : (x > right ? x - right : 0.0f);
            if (!found || dx < best_distance) {
                clicked = word;
                best_distance = dx;
                found = true;
            }
        }
        if (!found) {
            return 0;
        }
        const auto *block = line_block(clicked.element.get());
        std::vector<LineWord> line;
        for (const auto &word : words) {
            if (line_block(word.element.get()) != block) {
                continue;
            }
            const float top = px(word.pos.y);
            const float bottom = top + px(word.pos.height);
            const float clicked_top = px(clicked.pos.y);
            const float clicked_bottom = clicked_top + px(clicked.pos.height);
            if (top < clicked_bottom && bottom > clicked_top) {
                line.push_back(word);
            }
        }
        if (line.empty()) {
            return 0;
        }
        std::sort(line.begin(), line.end(), [](const LineWord &a, const LineWord &b) {
            return px(a.pos.x) < px(b.pos.x);
        });
        auto word_center = [&](const LineWord &word, float &out_x, float &out_y) {
            out_x = px(word.pos.x) + px(word.pos.width) * 0.5f;
            out_y = px(word.pos.y) + px(word.pos.height) * 0.5f;
        };
        float first_x = 0.0f;
        float first_y = 0.0f;
        word_center(line.front(), first_x, first_y);
        doc->doc->on_lbutton_down(first_x, first_y, first_x, first_y - doc->scroll_top,
                                  litehtml::mouse_modifier_none, ignore_redraw);
        float last_x = 0.0f;
        float last_y = 0.0f;
        word_center(line.back(), last_x, last_y);
        doc->doc->on_mouse_over(last_x, last_y, last_x, last_y - doc->scroll_top,
                                litehtml::mouse_modifier_none, ignore_redraw);
        // Triple-click is a completed selection command, not an ongoing drag.
        // End LiteHTML's selection gesture here so pointer movement after the
        // click cannot extend the selected line.
        doc->doc->on_button_cancel(ignore_redraw);
        doc->mouse_down_active = false;
        doc->paint_dirty = true;
        return doc->doc->get_selection().empty() ? 0 : 1;
    } catch (...) {
        doc->error = "select line failed";
        return 0;
    }
}

int onde_lh_native_select_all(onde_lh_document *doc) {
    if (!doc || !doc->doc || !doc->has_render) {
        return 0;
    }
    try {
        const bool changed = doc->doc->select_all_text(ignore_redraw);
        if (changed) {
            doc->paint_dirty = true;
        }
        return changed ? 1 : 0;
    } catch (...) {
        doc->error = "select all failed";
        return 0;
    }
}

int onde_lh_native_clear_selection(onde_lh_document *doc) {
    if (!doc || !doc->doc || !doc->has_render) {
        return 0;
    }
    try {
        const bool changed = doc->doc->clear_selection(ignore_redraw);
        if (changed) {
            doc->paint_dirty = true;
        }
        return changed ? 1 : 0;
    } catch (...) {
        doc->error = "clear selection failed";
        return 0;
    }
}

const char *onde_lh_native_selection_text(onde_lh_document *doc) {
    if (!doc || !doc->doc || !doc->has_render) {
        return nullptr;
    }
    try {
        doc->selection_text = doc->doc->get_selection();
        return doc->selection_text.c_str();
    } catch (...) {
        doc->error = "selection text failed";
        return nullptr;
    }
}

const char *onde_lh_native_hover(onde_lh_document *doc, float x, float y) {
    if (!doc || !doc->doc || !doc->has_render || !std::isfinite(x) || !std::isfinite(y)) {
        return nullptr;
    }
    try {
        if (x < 0.0f || y < 0.0f || x >= doc->width || y >= doc->height) {
            doc->cursor.clear();
            return doc->cursor.c_str();
        }
        const std::string prev_cursor = doc->cursor;
        doc->cursor.clear();
        const bool needs_redraw =
            doc->doc->on_mouse_over(x, y + doc->scroll_top, x, y, ignore_redraw);
        if (needs_redraw || doc->mouse_down_active || prev_cursor != doc->cursor) {
            doc->paint_dirty = true;
        }
        return doc->cursor.c_str();
    } catch (...) {
        doc->error = "hover failed";
        return nullptr;
    }
}

} // extern "C"
