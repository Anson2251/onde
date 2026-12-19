export type AlignValue = "left" | "center" | "right" | "top" | "bottom";
export type ExpandValue =
    | "no"
    | "yes"
    | "horizontal"
    | "vertical"
    | "horizontalFree"
    | "verticalFree";
export type ResizeValue = "no" | "yes";
export type OrientationValue = "horizontal" | "vertical";
export type DialOrientationValue = "horizontal" | "vertical" | "circular";
export type ExpanderStateValue = "open" | "close";
export type BarPositionValue = "top" | "bottom" | "left" | "right";
export type DirectionValue = "north" | "south" | "east" | "west";
export type SelectionModeValue = "none" | "single" | "multiple";
export type PlacementValue = "top" | "bottom" | "left" | "right";
export type DialogTypeValue = "open" | "save" | "dir";
export type MessageTypeValue = "info" | "error" | "warning" | "question";
export type MessageButtonsValue = "ok" | "okCancel" | "retryCancel" | "yesNo" | "yesNoCancel";

export interface MessageVariant<T extends number = number> {
    readonly name: string;
    readonly value: T;
    toString(): string;
}

export type MessageEnum<M extends Record<string, number>> = Readonly<{
    [K in keyof M]: MessageVariant<M[K]>;
}>;

export interface GuiEvent {
    target: GuiElement | null;
    callback: string;
    arg1: number;
    arg2: number;
    arg3?: number;
    arg4?: number;
    dark?: boolean;
    checked?: boolean;
    index?: number;
    previousIndex?: number;
    selected?: boolean;
    key?: number;
    width?: number;
    height?: number;
    open?: boolean;
    x?: number;
    y?: number;
    state?: number;
    row?: number;
    col?: number;
    nodeId?: number;
    cell?: number;
    type?: number;
    button?: number;
    pressed?: boolean;
    doubleClick?: boolean;
    actionIndex?: number;
    shift?: boolean;
    ctrl?: boolean;
    alt?: boolean;
    meta?: boolean;
    buttons?: number;
    delta?: number;
}

export type EventHandler = ((ev: GuiEvent) => unknown) | MessageVariant | null;

export interface CommonProps {
    key?: string | number;
    ref?: ((el: GuiElement | null) => void) | { current: GuiElement | null };
    name?: string;
    font?: string;
    size?: string;
    rastersize?: string;
    minSize?: string;
    maxSize?: string;
    expand?: ExpandValue;
    align?: AlignValue;
    visible?: boolean;
    active?: boolean;
    fgColor?: string;
    bgColor?: string;
    tip?: string;
    tabTitle?: string;
    cx?: number | string;
    cy?: number | string;
    onKey?: EventHandler;
}

export interface BoxProps extends CommonProps {
    gap?: number | string;
    margin?: string;
    homogeneous?: boolean;
}

export interface GridProps extends BoxProps {
    columns?: number;
    numdiv?: number;
    orientation?: OrientationValue;
    gapcol?: number | string;
    gaplin?: number | string;
}

export interface DialogProps extends CommonProps {
    title?: string;
    position?: string;
    margin?: string;
    minSize?: string;
    maxSize?: string;
    resizable?: boolean;
    shrink?: boolean;
    topmost?: boolean;
    menu?: GuiElement | VNode | null;
    children?: GuiChild | GuiChild[];
    child?: GuiChild;
    onClose?: EventHandler;
    onResize?: EventHandler;
    onShow?: EventHandler;
    onAppearanceChange?: EventHandler;
}

export interface ZboxProps extends CommonProps {
    valuePos?: number | string;
    value?: string;
}

export interface ExpanderProps extends CommonProps {
    title?: string;
    state?: ExpanderStateValue;
    barPosition?: BarPositionValue;
    barSize?: number | string;
    onAction?: EventHandler;
    onToggle?: EventHandler;
    onOpenClose?: EventHandler;
}

export interface MultiBoxProps extends CommonProps {
    orientation?: OrientationValue;
    margin?: string;
    gapHoriz?: number | string;
    gapVert?: number | string;
}

export interface SboxProps extends CommonProps {
    direction?: DirectionValue;
    color?: string;
    barSize?: number | string;
    showGrip?: boolean;
}

export interface BackgroundBoxProps extends CommonProps {
    bgColor?: string;
    backColor?: string;
    border?: boolean;
}

export interface DetachBoxProps extends CommonProps {
    orientation?: OrientationValue;
    color?: string;
    barSize?: number | string;
    showGrip?: boolean;
    restoreWhenClosed?: boolean;
    onDetached?: EventHandler;
    onRestored?: EventHandler;
}

export interface PopoverProps extends CommonProps {
    anchor?: GuiElement | null;
    placement?: PlacementValue;
    arrow?: boolean;
    autoHide?: boolean;
    offsetX?: number | string;
    offsetY?: number | string;
    onShow?: EventHandler;
}

export interface LinkProps extends CommonProps {
    url?: string;
    title?: string;
    text?: string;
    onClick?: EventHandler;
}

export interface DatePickProps extends CommonProps {
    value?: string;
    minDate?: string;
    maxDate?: string;
    order?: string;
    separator?: string;
    onChange?: EventHandler;
}

export interface CalendarProps extends CommonProps {
    value?: string;
    minDate?: string;
    maxDate?: string;
    weekNumbers?: boolean;
    onChange?: EventHandler;
}

export interface TreeProps extends CommonProps {
    addExpanded?: boolean;
    showRename?: boolean;
    showToggle?: boolean;
    value?: string | number;
    onSelect?: EventHandler;
    onBranchOpen?: EventHandler;
    onBranchClose?: EventHandler;
    onExecuteLeaf?: EventHandler;
    onExecuteBranch?: EventHandler;
    onRename?: EventHandler;
    onRightClick?: EventHandler;
    onToggleValue?: EventHandler;
}

export interface TableProps extends CommonProps {
    headers?: string[];
    rows?: Array<Array<string | number | boolean | null | undefined>>;
    numlin?: number;
    numcol?: number;
    selectionMode?: SelectionModeValue;
    showGrid?: boolean;
    editable?: boolean;
    sortable?: boolean;
    alternateRows?: boolean;
    stretchLast?: boolean;
    visibleColumns?: number;
    visibleLines?: number;
    onClick?: EventHandler;
    onRightClick?: EventHandler;
    onSelect?: EventHandler;
    onSort?: EventHandler;
    onChange?: EventHandler;
}

export interface DialProps extends CommonProps {
    orientation?: DialOrientationValue;
    value?: number | string;
    density?: number | string;
    fgColor?: string;
    bgColor?: string;
    flat?: boolean;
    onChange?: EventHandler;
}

export interface ColorBarProps extends CommonProps {
    orientation?: OrientationValue;
    numCells?: number;
    numParts?: number;
    squared?: boolean;
    showSecondary?: boolean;
    onSelect?: EventHandler;
    onSwitch?: EventHandler;
    onExtended?: EventHandler;
}

export interface ColorBrowserProps extends CommonProps {
    rgb?: string;
    hsi?: string;
    bgColor?: string;
    onChange?: EventHandler;
}

export interface ColorDialogProps {
    title?: string;
    value?: string;
    valueHex?: string;
    alpha?: number | string;
    showAlpha?: boolean;
    showColorTable?: boolean;
    onChange?: EventHandler;
}

export interface FontDialogProps {
    title?: string;
    value?: string;
    previewText?: string;
}

export interface ProgressDialogProps {
    title?: string;
    description?: string;
    totalCount?: number;
    count?: number;
    percent?: number;
    onCancel?: EventHandler;
}

export interface TrayProps {
    title?: string;
    tip?: string;
    menu?: GuiElement | null;
    visible?: boolean;
    onClick?: EventHandler;
}

export interface NotifyProps {
    title?: string;
    body?: string;
    icon?: string;
    timeout?: number;
    silent?: boolean;
    onAction?: EventHandler;
    onDismiss?: EventHandler;
}

export interface LabelProps extends CommonProps {
    text?: string;
    title?: string;
}

export interface ButtonProps extends CommonProps {
    text?: string;
    title?: string;
    flat?: boolean;
    onClick?: EventHandler;
}

export interface TextProps extends CommonProps {
    value?: string;
    multiline?: boolean;
    readonly?: boolean;
    password?: boolean;
    placeholder?: string;
    visibleColumns?: number;
    visibleLines?: number;
    padding?: string;
    formatting?: boolean;
    wordWrap?: boolean;
    onChange?: EventHandler;
}

export interface ToggleProps extends CommonProps {
    text?: string;
    title?: string;
    checked?: boolean;
    onChange?: EventHandler;
    onClick?: EventHandler;
}

export interface ListProps extends CommonProps {
    items?: string[];
    dropdown?: boolean;
    multiple?: boolean;
    value?: string;
    onChange?: EventHandler;
    onSelect?: EventHandler;
    onDblClick?: EventHandler;
}

export interface ProgressProps extends CommonProps {
    orientation?: OrientationValue;
    min?: number;
    max?: number;
    value?: number | string;
    marquee?: boolean;
}

export interface SliderProps extends CommonProps {
    orientation?: OrientationValue;
    min?: number;
    max?: number;
    step?: number;
    value?: number | string;
    onChange?: EventHandler;
}

export interface FrameProps extends CommonProps {
    title?: string;
    margin?: string;
}

export interface TabsProps extends CommonProps {
    valuePos?: number | string;
    showClose?: boolean;
    showCloseOnHover?: boolean;
    onChange?: EventHandler;
    onTabChange?: EventHandler;
    onTabClose?: EventHandler;
}

export interface SplitProps extends CommonProps {
    orientation?: OrientationValue;
    value?: number | string;
}

export interface MenuItemProps {
    text?: string;
    title?: string;
    active?: boolean;
    checked?: boolean;
    onClick?: EventHandler;
}

export interface FileDialogProps {
    type?: DialogTypeValue;
    dialogType?: DialogTypeValue;
    title?: string;
    directory?: string;
    filter?: string;
    multiple?: boolean;
}

export interface MessageDialogProps {
    type?: MessageTypeValue;
    buttons?: MessageButtonsValue;
    title?: string;
    message?: string;
    value?: string;
}

export interface GuiElement {
    readonly kind: string;
    readonly destroyed: boolean;
    title: string | undefined;
    text: string | undefined;
    value: string | undefined;
    size: string | undefined;
    rastersize: string | undefined;
    minSize: string | undefined;
    maxSize: string | undefined;
    font: string | undefined;
    gap: string | undefined;
    margin: string | undefined;
    tip: string | undefined;
    tabTitle: string | undefined;
    placeholder: string | undefined;
    align: AlignValue | undefined;
    expand: ExpandValue | undefined;
    orientation: OrientationValue | undefined;
    visible: boolean;
    active: boolean;
    resizable: boolean;
    shrink: boolean;
    topmost: boolean;
    readonly: boolean;
    checked: boolean;
    run: boolean;
    onClick: EventHandler;
    onChange: EventHandler;
    onClose: EventHandler;
    onKey: EventHandler;
    set(attr: string, value: unknown): this;
    get(attr: string): unknown;
    setId(attr: string, id: number, value: unknown): this;
    getId(attr: string, id: number): string | undefined;
    setId2(attr: string, row: number, col: number, value: unknown): this;
    getId2(attr: string, row: number, col: number): string | undefined;
    on(event: string, handler: EventHandler): this;
    off(event: string): this;
    append(child: GuiElement | FactoryInstance<unknown>): this;
    insert(
        refChild: GuiElement | FactoryInstance<unknown> | null,
        child: GuiElement | FactoryInstance<unknown>,
    ): this;
    detach(): this;
    map(): number;
    refresh(): this;
    focus(): this;
    show(): this;
    showXY(x?: number, y?: number): this;
    popup(x?: number, y?: number): number;
    hide(): this;
    destroy(): void;
    [Symbol.dispose](): void;
}

export type ComponentFn<P = Record<string, unknown>> = (
    props: P & { children: GuiChild[] },
    children: GuiChild[],
) => VNode;

export interface VNode {
    readonly type: string | ComponentFn;
    readonly key?: string | number;
    readonly props: Record<string, unknown>;
    readonly children: GuiChild[];
}

export type GuiChild =
    | VNode
    | GuiElement
    | FactoryInstance<unknown>
    | boolean
    | null
    | undefined
    | GuiChild[];

export interface MountedTree {
    readonly root: GuiElement | null;
    update(nextVNode: VNode): GuiElement;
    destroy(): void;
}

export interface AppContext<Msg = unknown> {
    send(msg: Msg, ev?: GuiEvent): void;
    quit(code?: number): void;
}

export interface AppSpec<Model, Msg = unknown> {
    init: Model | (() => Model);
    update?: (model: Model, msg: Msg, ev: GuiEvent | null, ctx: AppContext<Msg>) => Model | void;
    view: (model: Model, ctx: AppContext<Msg>) => VNode;
    onClose?: (model: Model, ev: GuiEvent, ctx: AppContext<Msg>) => boolean | number | void;
    show?: boolean;
    quitOnLastWindow?: boolean;
    handleSignals?: boolean;
}

export interface AppHandle<Model, Msg = unknown> {
    send(msg: Msg, ev?: GuiEvent): void;
    getModel(): Model;
    readonly mount: MountedTree;
    quit(code?: number): void;
    readonly done: Promise<number>;
}

export interface FactoryItemContext<ItemMsg = unknown, Output = unknown> {
    readonly key: string | number;
    index(): number;
    send(msg: ItemMsg): void;
    emit(output: Output): void;
    remove(): boolean;
}

export interface FactorySpec<Data, State = Data, ItemMsg = unknown, Output = unknown> {
    key?: (data: Data) => string | number;
    init?: (data: Data, ctx: FactoryItemContext<ItemMsg, Output>) => State;
    syncItem?: (
        prevState: State,
        nextData: Data,
        ctx: FactoryItemContext<ItemMsg, Output>,
    ) => State;
    update?: (state: State, msg: ItemMsg, ctx: FactoryItemContext<ItemMsg, Output>) => State | void;
    view: (state: State, ctx: FactoryItemContext<ItemMsg, Output>) => VNode;
    container?: "vbox" | "hbox" | "grid" | "tabs";
    props?: BoxProps & GridProps & TabsProps;
    onOutput?: (output: Output, meta: { key: string | number; index: number; item: State }) => void;
}

export interface FactoryMountOptions<State = unknown, Output = unknown> extends BoxProps {
    container?: "vbox" | "hbox" | "grid" | "tabs";
    columns?: number;
    onOutput?: (output: Output, meta: { key: string | number; index: number; item: State }) => void;
}

export interface FactoryInstance<Data, State = Data, ItemMsg = unknown, Output = unknown> {
    readonly element: GuiElement;
    readonly length: number;
    readonly items: State[];
    keys(): Array<string | number>;
    getAt(index: number): State | undefined;
    getByKey(key: string | number): State | undefined;
    onChange(listener: (items: State[]) => void): () => boolean;
    insert(index: number, data: Data): string | number;
    push(...items: Data[]): (string | number) | Array<string | number>;
    unshift(...items: Data[]): (string | number) | Array<string | number>;
    removeAt(index: number): boolean;
    removeByKey(key: string | number): boolean;
    updateByKey(
        key: string | number,
        updater: State | ((prev: State, ctx: FactoryItemContext<ItemMsg, Output>) => State),
    ): boolean;
    updateAt(
        index: number,
        updater: State | ((prev: State, ctx: FactoryItemContext<ItemMsg, Output>) => State),
    ): boolean;
    move(fromIndex: number, toIndex: number): boolean;
    sync(nextItems: Data[]): void;
    clear(): void;
    destroy(): void;
}

export interface FactoryBlueprint<Data, State = Data, Output = unknown, ItemMsg = unknown> {
    mount(
        options?: FactoryMountOptions<State, Output>,
    ): FactoryInstance<Data, State, ItemMsg, Output>;
}

export interface Hyperscript {
    (
        type: string | ComponentFn,
        props?: Record<string, unknown> | GuiChild | null,
        ...children: GuiChild[]
    ): VNode;
    dialog(
        propsOrChildren?: DialogProps | GuiChild | GuiChild[],
        children?: GuiChild | GuiChild[],
    ): VNode;
    vbox(
        propsOrChildren?: BoxProps | GuiChild | GuiChild[],
        children?: GuiChild | GuiChild[],
    ): VNode;
    hbox(
        propsOrChildren?: BoxProps | GuiChild | GuiChild[],
        children?: GuiChild | GuiChild[],
    ): VNode;
    grid(
        propsOrChildren?: GridProps | GuiChild | GuiChild[],
        children?: GuiChild | GuiChild[],
    ): VNode;
    zbox(
        propsOrChildren?: ZboxProps | GuiChild | GuiChild[],
        children?: GuiChild | GuiChild[],
    ): VNode;
    multiBox(
        propsOrChildren?: MultiBoxProps | GuiChild | GuiChild[],
        children?: GuiChild | GuiChild[],
    ): VNode;
    cbox(
        propsOrChildren?: CommonProps | GuiChild | GuiChild[],
        children?: GuiChild | GuiChild[],
    ): VNode;
    tabs(
        propsOrChildren?: TabsProps | GuiChild | GuiChild[],
        children?: GuiChild | GuiChild[],
    ): VNode;
    menu(children?: GuiChild | GuiChild[]): VNode;
    radio(propsOrChild?: CommonProps | GuiChild, child?: GuiChild): VNode;
    frame(propsOrChild?: FrameProps | GuiChild, child?: GuiChild): VNode;
    scroll(propsOrChild?: CommonProps | GuiChild, child?: GuiChild): VNode;
    expander(propsOrChild?: ExpanderProps | GuiChild, child?: GuiChild): VNode;
    sbox(propsOrChild?: SboxProps | GuiChild, child?: GuiChild): VNode;
    backgroundBox(propsOrChild?: BackgroundBoxProps | GuiChild, child?: GuiChild): VNode;
    detachBox(propsOrChild?: DetachBoxProps | GuiChild, child?: GuiChild): VNode;
    popover(propsOrChild?: PopoverProps | GuiChild, child?: GuiChild): VNode;
    split(
        propsOrChildren?: SplitProps | GuiChild[],
        child1?: GuiChild | SplitProps,
        child2?: GuiChild,
    ): VNode;
    submenu(title: string, child?: GuiChild, props?: Record<string, unknown>): VNode;
    label(textOrProps?: string | LabelProps, props?: LabelProps): VNode;
    button(textOrProps?: string | ButtonProps, props?: ButtonProps): VNode;
    toggle(textOrProps?: string | ToggleProps, props?: ToggleProps): VNode;
    item(textOrProps?: string | MenuItemProps, props?: MenuItemProps): VNode;
    link(
        urlOrProps?: string | LinkProps,
        titleOrProps?: string | LinkProps,
        props?: LinkProps,
    ): VNode;
    text(props?: TextProps): VNode;
    list(props?: ListProps): VNode;
    progress(props?: ProgressProps): VNode;
    slider(props?: SliderProps): VNode;
    datePick(props?: DatePickProps): VNode;
    calendar(props?: CalendarProps): VNode;
    tree(props?: TreeProps): VNode;
    table(props?: TableProps): VNode;
    dial(props?: DialProps): VNode;
    colorBar(props?: ColorBarProps): VNode;
    colorBrowser(props?: ColorBrowserProps): VNode;
    canvas(props?: CanvasProps): VNode;
    surface(textOrProps?: string | SurfaceProps, props?: SurfaceProps): VNode;
    htmlview(htmlOrProps?: string | HtmlViewProps, props?: HtmlViewProps): VNode;
    separator(): VNode;
    menuSeparator(): VNode;
    fill(): VNode;
    space(props?: CommonProps): VNode;
}

export const Align: Readonly<Record<"Left" | "Center" | "Right" | "Top" | "Bottom", AlignValue>>;
export const Expand: Readonly<
    Record<
        "No" | "Yes" | "Horizontal" | "Vertical" | "HorizontalFree" | "VerticalFree",
        ExpandValue
    >
>;
export const Resize: Readonly<Record<"No" | "Yes", ResizeValue>>;
export const Orientation: Readonly<Record<"Horizontal" | "Vertical", OrientationValue>>;
export const DialOrientation: Readonly<
    Record<"Horizontal" | "Vertical" | "Circular", DialOrientationValue>
>;
export const ExpanderState: Readonly<Record<"Open" | "Close", ExpanderStateValue>>;
export const BarPosition: Readonly<Record<"Top" | "Bottom" | "Left" | "Right", BarPositionValue>>;
export const Direction: Readonly<Record<"North" | "South" | "East" | "West", DirectionValue>>;
export const SelectionMode: Readonly<Record<"None" | "Single" | "Multiple", SelectionModeValue>>;
export const Placement: Readonly<Record<"Top" | "Bottom" | "Left" | "Right", PlacementValue>>;
export const DialogType: Readonly<Record<"Open" | "Save" | "Dir", DialogTypeValue>>;
export const MessageType: Readonly<
    Record<"Information" | "Error" | "Warning" | "Question", MessageTypeValue>
>;
export const MessageButtons: Readonly<
    Record<"Ok" | "OkCancel" | "RetryCancel" | "YesNo" | "YesNoCancel", MessageButtonsValue>
>;

export const constants: Readonly<Record<string, number>>;
export const diagnostics: Readonly<{
    latency(): { count: number; min: number; avg: number; max: number };
    resetLatency(): void;
    wakes(): number;
    resetWakes(): void;
    signalWrites(): number;
    queueCount(): number;
    readonly libPath: string;
}>;

export function open(): void;
export function close(): void;
export function version(): string;
export function devicePixelRatio(): number;
export function show(el: GuiElement): GuiElement;
export function popup(el: GuiElement, x?: number, y?: number): number;
export function run(options?: {
    quitOnLastWindow?: boolean;
    handleSignals?: boolean;
}): Promise<number>;
export function quit(code?: number): void;
export function dispatch(
    handler: ((msg: MessageVariant | number, ev: GuiEvent) => unknown) | null,
): void;
export { makeEnum as enum };
declare function makeEnum<M extends Record<string, number>>(
    name: string,
    variants: M,
): MessageEnum<M>;

export function setAttribute(el: GuiElement, name: string, value: unknown): void;
export function getAttribute(el: GuiElement, name: string): unknown;
export function focus(el: GuiElement): GuiElement;

export function dialog(options?: DialogProps): GuiElement;
export function vbox(
    children?: Array<GuiElement | FactoryInstance<unknown>>,
    options?: BoxProps,
): GuiElement;
export function hbox(
    children?: Array<GuiElement | FactoryInstance<unknown>>,
    options?: BoxProps,
): GuiElement;
export function grid(
    children?: Array<GuiElement | FactoryInstance<unknown>>,
    options?: GridProps,
): GuiElement;
export function zbox(
    children?: Array<GuiElement | FactoryInstance<unknown>>,
    options?: ZboxProps,
): GuiElement;
export function radio(
    child?: GuiElement | FactoryInstance<unknown> | null,
    options?: CommonProps,
): GuiElement;
export function expander(
    child?: GuiElement | FactoryInstance<unknown> | null,
    options?: ExpanderProps,
): GuiElement;
export function multiBox(
    children?: Array<GuiElement | FactoryInstance<unknown>>,
    options?: MultiBoxProps,
): GuiElement;
export function cbox(
    children?: Array<GuiElement | FactoryInstance<unknown>>,
    options?: CommonProps,
): GuiElement;
export function sbox(
    child?: GuiElement | FactoryInstance<unknown> | null,
    options?: SboxProps,
): GuiElement;
export function backgroundBox(
    child?: GuiElement | FactoryInstance<unknown> | null,
    options?: BackgroundBoxProps,
): GuiElement;
export function detachBox(
    child?: GuiElement | FactoryInstance<unknown> | null,
    options?: DetachBoxProps,
): GuiElement;
export function popover(
    child?: GuiElement | FactoryInstance<unknown> | null,
    options?: PopoverProps,
): GuiElement;
export function frame(
    child?: GuiElement | FactoryInstance<unknown> | null,
    options?: FrameProps,
): GuiElement;
export function scroll(
    child?: GuiElement | FactoryInstance<unknown> | null,
    options?: CommonProps,
): GuiElement;
export function tabs(
    children?: Array<GuiElement | FactoryInstance<unknown>>,
    options?: TabsProps,
): GuiElement;
export function split(
    child1?: GuiElement | FactoryInstance<unknown> | null,
    child2?: GuiElement | FactoryInstance<unknown> | null,
    options?: SplitProps,
): GuiElement;
export function fill(): GuiElement;
export function space(options?: CommonProps): GuiElement;
export function label(text?: string, options?: LabelProps): GuiElement;
export function button(text?: string, options?: ButtonProps): GuiElement;
export function text(options?: TextProps): GuiElement;
export function toggle(title?: string, options?: ToggleProps): GuiElement;
export function list(options?: ListProps): GuiElement;
export function progress(options?: ProgressProps): GuiElement;
export function slider(options?: SliderProps): GuiElement;
export function separator(): GuiElement;
export function link(url?: string, title?: string | LinkProps, options?: LinkProps): GuiElement;
export function datePick(options?: DatePickProps): GuiElement;
export function calendar(options?: CalendarProps): GuiElement;
export function tree(options?: TreeProps): GuiElement;
export function table(options?: TableProps): GuiElement;
export function dial(options?: DialProps): GuiElement;
export function colorBar(options?: ColorBarProps): GuiElement;
export function colorBrowser(options?: ColorBrowserProps): GuiElement;
export function canvas(options?: CanvasProps): CanvasElement;
export function surface(
    textOrOptions?: string | SurfaceProps,
    options?: SurfaceProps,
): SurfaceElement;
export function htmlview(
    htmlOrOptions?: string | HtmlViewProps,
    options?: HtmlViewProps,
): HtmlViewElement;
export function styleSheet(cssText: string): StyleSheet;
export function reactiveStyle<T extends SurfaceStyle = SurfaceStyle>(initial?: T | string): T;
export const theme: GuiTheme;
export function menu(children?: GuiElement[]): GuiElement;
export function submenu(title: string, child?: GuiElement | null): GuiElement;
export function item(title: string, options?: MenuItemProps): GuiElement;
export function menuSeparator(): GuiElement;
export function fileDialog(options?: FileDialogProps): GuiElement;
export function messageDialog(options?: MessageDialogProps): GuiElement;
export function colorDialog(options?: ColorDialogProps): GuiElement;
export function fontDialog(options?: FontDialogProps): GuiElement;
export function progressDialog(options?: ProgressDialogProps): GuiElement;
export function timer(milliseconds: number, handler?: EventHandler): GuiElement;
export function clipboard(): GuiElement;
export namespace clipboard {
    /** Write text to the system clipboard using the plugin's persistent clipboard element. */
    function writeText(text: string): void;
    /** Read UTF-8 text from the system clipboard, or an empty string when unavailable. */
    function readText(): string;
}
export function tray(options?: TrayProps): GuiElement;
export function notify(options?: NotifyProps): GuiElement;

export const h: Hyperscript;
export function mount(vnode: VNode): MountedTree;
export function app<Model, Msg = unknown>(spec: AppSpec<Model, Msg>): AppHandle<Model, Msg>;
export function factory<Data, State = Data, ItemMsg = unknown, Output = unknown>(
    spec: FactorySpec<Data, State, ItemMsg, Output>,
): FactoryBlueprint<Data, State, Output, ItemMsg>;

// --- Canvas, CSS Subset, Theme & Surface (ADR-0018) -------------------------------------------

export type AppearanceMode = "system" | "light" | "dark";
export type CursorValue = "default" | "pointer" | "text" | "move" | "crosshair" | "not-allowed";

export interface RgbaColor {
    r: number;
    g: number;
    b: number;
    a: number;
}

export interface GradientStop {
    offset: number;
    color: string | RgbaColor;
}

export interface SvgDrawOptions {
    x?: number;
    y?: number;
    size?: number;
    width?: number;
    height?: number;
    viewBox?: number;
    rule?: "nonzero" | "evenodd";
}

export interface DrawContext {
    readonly width: number;
    readonly height: number;
    fillStyle: string | RgbaColor;
    strokeStyle: string | RgbaColor;
    lineWidth: number;
    lineStyle: "solid" | "dashed" | "dotted";
    font: string | null;
    textAlign: "left" | "center" | "right";
    clearParent(): void;
    clear(color: string | RgbaColor): void;
    save(): void;
    restore(): void;
    saveLayer(opacity: number): void;
    translate(tx: number, ty: number): void;
    scale(sx: number, sy: number): void;
    rotate(deg: number): void;
    resetTransform(): void;
    clipRect(x: number, y: number, w: number, h: number): void;
    clipRoundRect(x: number, y: number, w: number, h: number, r: number): void;
    resetClip(): void;
    line(x1: number, y1: number, x2: number, y2: number): void;
    fillRect(x: number, y: number, w: number, h: number): void;
    strokeRect(x: number, y: number, w: number, h: number): void;
    fillRoundRect(x: number, y: number, w: number, h: number, r: number): void;
    strokeRoundRect(x: number, y: number, w: number, h: number, r: number): void;
    fillEllipse(x: number, y: number, w: number, h: number): void;
    strokeEllipse(x: number, y: number, w: number, h: number): void;
    arc(
        x: number,
        y: number,
        w: number,
        h: number,
        startDeg: number,
        endDeg: number,
        fill?: boolean,
    ): void;
    linearGradient(
        x: number,
        y: number,
        w: number,
        h: number,
        cssAngleDeg: number,
        stops: GradientStop[],
    ): void;
    radialGradient(cx: number, cy: number, radius: number, stops: GradientStop[]): void;
    fillSvgPath(d: string, opts?: SvgDrawOptions): void;
    strokeSvgPath(d: string, opts?: SvgDrawOptions): void;
    fillText(text: string, x: number, y: number, w?: number, h?: number): void;
    measureText(text: string, font?: string): { width: number; height: number };
    textMetrics(font?: string): { ascent: number; descent: number; lineHeight: number };
    focusRect(x: number, y: number, w: number, h: number): void;
    blitRGBA(
        pixels: Uint8Array,
        x: number,
        y: number,
        w: number,
        h: number,
        imgW?: number,
        imgH?: number,
        options?: { premultiplied?: boolean },
    ): void;
}

export interface CanvasDrawEvent {
    target: CanvasElement;
    width: number;
    height: number;
}

export interface CanvasPointerMoveEvent extends GuiEvent {
    x: number;
    y: number;
    button?: number;
    pressed?: boolean;
    doubleClick: boolean;
    shift: boolean;
    ctrl: boolean;
    alt: boolean;
    meta: boolean;
    buttons: number;
}

export interface CanvasPointerEvent extends CanvasPointerMoveEvent {
    button: number;
    pressed: boolean;
}

export interface CanvasWheelEvent extends GuiEvent {
    delta: number;
    precise: boolean;
    x: number;
    y: number;
    shift: boolean;
    ctrl: boolean;
    alt: boolean;
    meta: boolean;
    buttons: number;
}

export interface CanvasScrollEvent extends GuiEvent {
    op: number;
    x: number;
    y: number;
}

export interface CanvasProps extends CommonProps {
    border?: boolean;
    transparent?: boolean;
    canFocus?: boolean;
    cursor?: CursorValue | string;
    onDraw?: (g: DrawContext, ev: CanvasDrawEvent) => void;
    onResize?: (ev: GuiEvent) => void;
    onPointerDown?: (ev: CanvasPointerEvent) => void;
    onPointerUp?: (ev: CanvasPointerEvent) => void;
    onButton?: (ev: CanvasPointerEvent) => void;
    onPointerMove?: (ev: CanvasPointerMoveEvent) => void;
    onPointerEnter?: (ev: GuiEvent) => void;
    onPointerLeave?: (ev: GuiEvent) => void;
    onWheel?: (ev: CanvasWheelEvent) => void;
    onScroll?: (ev: CanvasScrollEvent) => void;
    onFocus?: (ev: GuiEvent) => void;
    onBlur?: (ev: GuiEvent) => void;
    onMap?: (ev: GuiEvent) => void;
    onKey?: (ev: GuiEvent) => void;
}

export interface CanvasElement extends GuiElement {
    redraw(): void;
    paintNow(): void;
    measureText(text: string, font?: string): { width: number; height: number };
    canFocus: boolean;
    transparent: boolean;
    cursor: string;
    onDraw: ((g: DrawContext, ev: CanvasDrawEvent) => void) | null;
    onPointerDown: ((ev: CanvasPointerEvent) => void) | null;
    onPointerUp: ((ev: CanvasPointerEvent) => void) | null;
    onButton: ((ev: CanvasPointerEvent) => void) | null;
}

export interface StyleSheetRule {
    readonly isRoot: false;
    readonly hasType: boolean;
    readonly id: string | null;
    readonly classes: readonly string[];
    readonly pseudos: readonly string[];
    readonly pseudoRank: number;
    readonly idCount: number;
    readonly classCount: number;
    readonly typeCount: number;
    readonly pseudoCount: number;
    readonly media: "dark" | "light" | null;
    readonly order: number;
    readonly declarations: Readonly<Record<string, string>>;
    readonly customProps: Readonly<Record<string, string>>;
}

export interface StyleSheet {
    readonly __isStyleSheet: true;
    readonly rootVars: Readonly<Record<string, string>>;
    readonly darkRootVars: Readonly<Record<string, string>>;
    readonly lightRootVars: Readonly<Record<string, string>>;
    readonly rules: readonly StyleSheetRule[];
}

export interface SurfaceStyleDeclarations {
    background?: string;
    backgroundColor?: string;
    color?: string;
    opacity?: number | string;
    border?: string;
    borderWidth?: number | string;
    borderStyle?: "none" | "solid" | "dashed" | "dotted";
    borderColor?: string;
    borderRadius?: number | string;
    outline?: string;
    outlineWidth?: number | string;
    outlineStyle?: "none" | "solid" | "dashed" | "dotted";
    outlineColor?: string;
    outlineOffset?: number | string;
    padding?: number | string | number[];
    paddingTop?: number | string;
    paddingRight?: number | string;
    paddingBottom?: number | string;
    paddingLeft?: number | string;
    width?: number | string;
    height?: number | string;
    minWidth?: number | string;
    minHeight?: number | string;
    fontFamily?: string;
    fontSize?: number | string;
    fontWeight?: "normal" | "bold" | number | string;
    fontStyle?: "normal" | "italic";
    textAlign?: "left" | "center" | "right";
    flexDirection?: "row" | "row-reverse" | "column" | "column-reverse";
    justifyContent?: "flex-start" | "center" | "flex-end" | "space-between";
    alignItems?: "flex-start" | "center" | "flex-end";
    gap?: number | string;
    cursor?: CursorValue | string;
    [customProp: `--${string}`]: string | number | undefined;
}

export interface SurfaceStyle extends SurfaceStyleDeclarations {
    ":hover"?: SurfaceStyleDeclarations;
    ":active"?: SurfaceStyleDeclarations;
    ":checked"?: SurfaceStyleDeclarations;
    ":checked:hover"?: SurfaceStyleDeclarations;
    ":checked:active"?: SurfaceStyleDeclarations;
    ":focus"?: SurfaceStyleDeclarations;
    ":disabled"?: SurfaceStyleDeclarations;
    [pseudo: `:${string}`]: SurfaceStyleDeclarations | undefined;
}

export type SurfaceStyleInput =
    | SurfaceStyle
    | string
    | Array<SurfaceStyle | string | false | null | undefined>
    | null;

export type SurfaceIcon =
    | string
    | { svg: string; viewBox?: number; size?: number; color?: string }
    | { rgba: Uint8Array; width: number; height: number; size?: number }
    | null;

export interface SurfaceStateSnapshot {
    hover: boolean;
    active: boolean;
    checked: boolean;
    focused: boolean;
    disabled: boolean;
}

export interface SurfacePaintInfo {
    target: SurfaceElement;
    width: number;
    height: number;
    contentRect: { x: number; y: number; width: number; height: number };
    state: SurfaceStateSnapshot;
    style: Record<string, unknown>;
    theme: GuiTheme;
}

export interface SurfaceProps extends CommonProps {
    name?: string;
    text?: string;
    icon?: SurfaceIcon;
    style?: SurfaceStyleInput;
    className?: string;
    styleSheet?: StyleSheet | null;
    checkable?: boolean;
    checked?: boolean;
    disabled?: boolean;
    canFocus?: boolean;
    scrollbar?: "none" | "vertical" | "horizontal" | "both" | boolean;
    scrollAutoHide?: boolean;
    scrollMin?: number;
    scrollMax?: number;
    scrollPage?: number;
    scrollPosition?: number;
    scrollLineStep?: number;
    onClick?: (ev: {
        target: SurfaceElement;
        x: number;
        y: number;
        button: number;
        shift: boolean;
        ctrl: boolean;
        alt: boolean;
        meta: boolean;
    }) => void;
    onChange?: (ev: { target: SurfaceElement; checked: boolean }) => void;
    onPaint?: (g: DrawContext, info: SurfacePaintInfo) => void;
    onPointerDown?: (ev: CanvasPointerEvent) => void;
    onPointerUp?: (ev: CanvasPointerEvent) => void;
    onPointerMove?: (ev: CanvasPointerMoveEvent) => void;
    onPointerEnter?: (ev: GuiEvent) => void;
    onPointerLeave?: (ev: GuiEvent) => void;
    onWheel?: (ev: CanvasWheelEvent) => void;
    onFocus?: (ev: GuiEvent) => void;
    onBlur?: (ev: GuiEvent) => void;
    onMap?: (ev: GuiEvent) => void;
    onKey?: (ev: GuiEvent) => void;
}

export interface SurfaceElement extends CanvasElement {
    name: string;
    text: string;
    icon: SurfaceIcon;
    style: SurfaceStyle | SurfaceStyle[];
    className: string;
    styleSheet: StyleSheet | null;
    checkable: boolean;
    checked: boolean;
    disabled: boolean;
    scrollbar: "none" | "vertical" | "horizontal" | "both";
    scrollAutoHide: boolean;
    scrollMin: number | undefined;
    scrollMax: number | undefined;
    scrollPage: number | undefined;
    scrollPosition: number | undefined;
    scrollLineStep: number | undefined;
    readonly state: SurfaceStateSnapshot;
    onClick: SurfaceProps["onClick"] | null;
    onChange: SurfaceProps["onChange"] | null;
    onPaint: SurfaceProps["onPaint"] | null;
    onPointerMove: SurfaceProps["onPointerMove"] | null;
    onPointerEnter: SurfaceProps["onPointerEnter"] | null;
    onPointerLeave: SurfaceProps["onPointerLeave"] | null;
    onWheel: SurfaceProps["onWheel"] | null;
    onScroll: SurfaceProps["onScroll"] | null;
    onFocus: SurfaceProps["onFocus"] | null;
    onBlur: SurfaceProps["onBlur"] | null;
    onMap: SurfaceProps["onMap"] | null;
}

export interface HtmlViewProps extends SurfaceProps {
    html?: string;
    baseUrl?: string;
    resetKey?: unknown;
    contextMenu?: boolean;
    onLink?: (url: string) => void;
    onSelectionChange?: (hasSelection: boolean, text: string) => void;
    onCopy?: (text: string) => void;
}

export interface HtmlViewElement extends SurfaceElement {
    html: string;
    baseUrl: string;
    resetKey: unknown;
    scrollTop: number;
    readonly contentHeight: number;
    readonly viewportHeight: number;
    readonly maxScroll: number;
    contextMenu: boolean;
    onLink: ((url: string) => void) | null;
    onSelectionChange: ((hasSelection: boolean, text: string) => void) | null;
    onCopy: ((text: string) => void) | null;
    setHtml(html: string, options?: { resetScroll?: boolean }): boolean;
    scrollBy(delta: number): boolean;
    selectAll(): boolean;
    clearSelection(): boolean;
    selectionText(): string;
    copySelection(): string | null;
}

export interface GuiTheme {
    readonly isDark: boolean;
    appearance: AppearanceMode;
    getVar(name: string): string | undefined;
    setVars(vars: Record<string, string | number | null | undefined>): void;
    clearVars(): void;
    use(sheet: StyleSheet): () => void;
    unuse(sheet: StyleSheet): void;
    addCss(cssText: string): () => void;
    addCssFile(filePath: string): () => void;
    onChange(listener: (theme: GuiTheme) => void): () => void;
    refresh(): void;
}
