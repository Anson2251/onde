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
}

export type EventHandler = ((ev: GuiEvent) => unknown) | MessageVariant | null;

export interface CommonProps {
    key?: string | number;
    ref?: ((el: GuiElement | null) => void) | { current: GuiElement | null };
    font?: string;
    size?: string;
    rastersize?: string;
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
    onChange?: EventHandler;
    onTabChange?: EventHandler;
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
    show(): this;
    showXY(x?: number, y?: number): this;
    popup(x?: number, y?: number): number;
    hide(): this;
    destroy(): void;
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

export interface FactoryInstance<Data, State = Data> {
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
    updateByKey(key: string | number, updater: State | ((prev: State) => State)): boolean;
    updateAt(index: number, updater: State | ((prev: State) => State)): boolean;
    move(fromIndex: number, toIndex: number): boolean;
    sync(nextItems: Data[]): void;
    clear(): void;
    destroy(): void;
}

export interface FactoryBlueprint<Data, State = Data, Output = unknown> {
    mount(options?: FactoryMountOptions<State, Output>): FactoryInstance<Data, State>;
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
    link(urlOrProps?: string | LinkProps, titleOrProps?: string | LinkProps, props?: LinkProps): VNode;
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
export function tray(options?: TrayProps): GuiElement;
export function notify(options?: NotifyProps): GuiElement;

export const h: Hyperscript;
export function mount(vnode: VNode): MountedTree;
export function app<Model, Msg = unknown>(spec: AppSpec<Model, Msg>): AppHandle<Model, Msg>;
export function factory<Data, State = Data, ItemMsg = unknown, Output = unknown>(
    spec: FactorySpec<Data, State, ItemMsg, Output>,
): FactoryBlueprint<Data, State, Output>;
