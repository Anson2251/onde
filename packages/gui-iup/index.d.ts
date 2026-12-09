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
    tip?: string;
    tabTitle?: string;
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
    tabs(
        propsOrChildren?: TabsProps | GuiChild | GuiChild[],
        children?: GuiChild | GuiChild[],
    ): VNode;
    menu(children?: GuiChild | GuiChild[]): VNode;
    frame(propsOrChild?: FrameProps | GuiChild, child?: GuiChild): VNode;
    scroll(propsOrChild?: CommonProps | GuiChild, child?: GuiChild): VNode;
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
    text(props?: TextProps): VNode;
    list(props?: ListProps): VNode;
    progress(props?: ProgressProps): VNode;
    slider(props?: SliderProps): VNode;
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
export function menu(children?: GuiElement[]): GuiElement;
export function submenu(title: string, child?: GuiElement | null): GuiElement;
export function item(title: string, options?: MenuItemProps): GuiElement;
export function menuSeparator(): GuiElement;
export function fileDialog(options?: FileDialogProps): GuiElement;
export function messageDialog(options?: MessageDialogProps): GuiElement;
export function timer(milliseconds: number, handler?: EventHandler): GuiElement;

export const h: Hyperscript;
export function mount(vnode: VNode): MountedTree;
export function app<Model, Msg = unknown>(spec: AppSpec<Model, Msg>): AppHandle<Model, Msg>;
export function factory<Data, State = Data, ItemMsg = unknown, Output = unknown>(
    spec: FactorySpec<Data, State, ItemMsg, Output>,
): FactoryBlueprint<Data, State, Output>;
