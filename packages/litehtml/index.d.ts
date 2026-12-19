export interface DocumentOptions {
    baseUrl?: string;
}

export interface RenderOptions {
    width: number;
    height: number;
    scrollTop?: number;
    scale?: number;
    /** When true, return premultiplied RGBA pixels to skip un-premultiplication. */
    premultiplied?: boolean;
}

export interface ImageOptions {
    width: number;
    /** Required for a viewport image; omitted means full-page when fullPage is not set. */
    height?: number;
    scrollTop?: number;
    scale?: number;
    /** When true (or height is omitted), render the complete content height. */
    fullPage?: boolean;
    baseUrl?: string;
}

export interface Frame {
    width: number;
    height: number;
    pixelWidth: number;
    pixelHeight: number;
    contentWidth: number;
    contentHeight: number;
    scrollTop: number;
    premultiplied: boolean;
    /** RGBA, pixelWidth × pixelHeight × 4 bytes (straight by default, or premultiplied). */
    pixels: Uint8Array;
}

export interface NativeDocument {
    setHtml(html: string): void;
    render(options: RenderOptions): Frame;
    /** Encode the requested viewport or full page as a PNG image. */
    renderPng(options: ImageOptions): Uint8Array;
    click(x: number, y: number): string | null;
    /** Start a left-button gesture at the rendered document viewport coordinates. */
    mouseDown(x: number, y: number, modifiers?: number): boolean;
    /** Finish a left-button gesture and return a clicked link, if any. */
    mouseUp(x: number, y: number, modifiers?: number): string | null;
    /** Select the word under the pointer (call after mouseDown in a double-click gesture). */
    doubleClick(x: number, y: number, modifiers?: number): boolean;
    /** Select the visual line (word range) under the pointer; call after mouseDown for triple-click. */
    selectLine(x: number, y: number): boolean;
    selectAll(): boolean;
    clearSelection(): boolean;
    selectionText(): string;
    hover(x: number, y: number): string;
    dispose(): void;
    readonly disposed: boolean;
    [Symbol.dispose](): void;
}

/** Numeric LiteHTML mouse-modifier mask accepted by mouseDown/mouseUp/doubleClick. */
export declare const MouseModifier: Readonly<{
    None: 0;
    Shift: 1;
    Ctrl: 2;
}>;
export declare function createDocument(html: string, options?: DocumentOptions): NativeDocument;
/** Render HTML directly to PNG bytes without keeping a native document. */
export declare function renderToPng(html: string, options: ImageOptions): Uint8Array;
export declare const libPath: string;
