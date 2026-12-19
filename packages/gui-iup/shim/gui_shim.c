/*
 * gui_shim.c — OS-independent message queue and callback trampoline layer over IUP (ADR-0017).
 *
 * Native IUP callbacks never call into JavaScript directly: each trampoline captures the
 * event into a bounded ring buffer and wakes the runtime via gui_os_signal_waker().
 * JavaScript drains the queue in normal onde:loop completion turns through gui_drain(budget).
 */

#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "iup.h"
#include "iupdraw.h"
#include "gui_shim.h"

#define GUI_INITIAL_ENTRIES 128
#define GUI_QUEUE_CAP 512
#define GUI_NAME_MAX 32

typedef struct {
    Ihandle* element;
    char callback[GUI_NAME_MAX];
    int32_t kind;
    int32_t msg;
} GuiEntry;

typedef struct {
    void* target;
    char callback[GUI_NAME_MAX];
    int32_t msg;
    int32_t arg1;
    int32_t arg2;
    int32_t arg3;
    int32_t arg4;
    double queued_at;
    int32_t dropped;
} GuiPending;

static int32_t g_opened = 0;

static GuiEntry* g_entries = NULL;
static size_t g_count = 0;
static size_t g_capacity = 0;

static GuiDispatch g_dispatch = NULL;

static GuiPending g_pending[GUI_QUEUE_CAP];
static size_t g_head = 0;
static size_t g_tail = 0;
static int32_t g_pending_count = 0;

static intptr_t g_signal_waker = -1;

/* Diagnostics */
static int64_t g_latency_count = 0;
static double g_latency_sum = 0.0;
static double g_latency_min = 1.0e9;
static double g_latency_max = 0.0;
static int64_t g_wait_count = 0;
static int64_t g_signal_writes = 0;

static int gui_debug_enabled(void)
{
    return getenv("GUI_WAIT_DEBUG") != NULL;
}

void gui_wait_tick(void)
{
    g_wait_count += 1;
}

void gui_set_signal_waker(intptr_t signal)
{
    if (signal >= 0)
        g_signal_waker = signal;
}

int64_t gui_signal_writes(void)
{
    return g_signal_writes;
}

int64_t gui_wait_count(void)
{
    return g_wait_count;
}

void gui_wait_reset(void)
{
    g_wait_count = 0;
}

static void gui_signal_now(void)
{
    if (g_signal_waker >= 0)
    {
        if (gui_os_signal_waker(g_signal_waker) > 0)
            g_signal_writes += 1;
    }
}

static GuiEntry* gui_find(Ihandle* element, const char* callback)
{
    for (size_t i = 0; i < g_count; i++)
    {
        if (g_entries[i].element == element && strcmp(g_entries[i].callback, callback) == 0)
            return &g_entries[i];
    }
    return NULL;
}

static int gui_entries_grow(void)
{
    size_t next = g_capacity == 0 ? GUI_INITIAL_ENTRIES : g_capacity * 2;
    GuiEntry* grown = (GuiEntry*)realloc(g_entries, next * sizeof(GuiEntry));
    if (!grown)
        return 0;
    g_entries = grown;
    g_capacity = next;
    return 1;
}

static int32_t gui_pack_status(const char* s)
{
    if (!s || strlen(s) < 8)
        return 0;
    int32_t mask = 0;
    if (iup_isshift(s)) mask |= GUI_MOD_SHIFT;
    if (iup_iscontrol(s)) mask |= GUI_MOD_CTRL;
    if (iup_isalt(s)) mask |= GUI_MOD_ALT;
    if (iup_issys(s)) mask |= GUI_MOD_META;
    if (iup_isdouble(s)) mask |= GUI_MOD_DOUBLE;
    if (iup_isbutton1(s)) mask |= GUI_MOD_BTN1;
    if (iup_isbutton2(s)) mask |= GUI_MOD_BTN2;
    if (iup_isbutton3(s)) mask |= GUI_MOD_BTN3;
    return mask;
}

static void gui_enqueue(
    Ihandle* target,
    const char* callback,
    int32_t msg,
    int32_t arg1,
    int32_t arg2,
    int32_t arg3,
    int32_t arg4
)
{
    /* Coalesce consecutive MOTION_CB, WHEEL_CB, and SCROLL_CB events for the same target. */
    if (g_pending_count > 0)
    {
        size_t last_idx = (g_tail + GUI_QUEUE_CAP - 1) % GUI_QUEUE_CAP;
        GuiPending* last = &g_pending[last_idx];
        if (!last->dropped && last->target == (void*)target &&
            strcmp(last->callback, callback) == 0)
        {
            if (strcmp(callback, "MOTION_CB") == 0)
            {
                last->arg1 = arg1;
                last->arg2 = arg2;
                last->arg3 = arg3;
                last->arg4 = arg4;
                last->queued_at = gui_os_now_ms();
                return;
            }
            if (strcmp(callback, "WHEEL_CB") == 0 && last->arg4 == arg4)
            {
                int64_t sum = (int64_t)last->arg3 + (int64_t)arg3;
                if (sum > INT32_MAX) sum = INT32_MAX;
                else if (sum < INT32_MIN) sum = INT32_MIN;
                last->arg1 = arg1;
                last->arg2 = arg2;
                last->arg3 = (int32_t)sum;
                last->queued_at = gui_os_now_ms();
                return;
            }
            if (strcmp(callback, "SCROLL_CB") == 0 && last->arg1 == arg1)
            {
                last->arg2 = arg2;
                last->arg3 = arg3;
                last->queued_at = gui_os_now_ms();
                return;
            }
        }
    }

    if (g_pending_count >= GUI_QUEUE_CAP)
    {
        /* Ring full: drop oldest item to preserve recent user events. */
        g_head = (g_head + 1) % GUI_QUEUE_CAP;
        g_pending_count -= 1;
    }

    GuiPending* slot = &g_pending[g_tail];
    g_tail = (g_tail + 1) % GUI_QUEUE_CAP;
    g_pending_count += 1;

    slot->target = (void*)target;
    slot->msg = msg;
    slot->arg1 = arg1;
    slot->arg2 = arg2;
    slot->arg3 = arg3;
    slot->arg4 = arg4;
    slot->queued_at = gui_os_now_ms();
    slot->dropped = 0;
    strncpy(slot->callback, callback, GUI_NAME_MAX - 1);
    slot->callback[GUI_NAME_MAX - 1] = '\0';

    gui_signal_now();
}

static int gui_offer4(
    Ihandle* element,
    const char* callback,
    int32_t arg1,
    int32_t arg2,
    int32_t arg3,
    int32_t arg4,
    int fallback
)
{
    GuiEntry* entry = gui_find(element, callback);
    if (entry)
        gui_enqueue(element, entry->callback, entry->msg, arg1, arg2, arg3, arg4);
    if (gui_debug_enabled())
    {
        fprintf(stderr, "[trampoline] t=%.1f %s queued=%d\n",
                gui_os_now_ms(), callback, (int)g_pending_count);
    }
    return fallback;
}

static int gui_offer(
    Ihandle* element,
    const char* callback,
    int32_t arg1,
    int32_t arg2,
    int fallback
)
{
    return gui_offer4(element, callback, arg1, arg2, 0, 0, fallback);
}

/* --- Typed trampolines per (callback name, C arity) --- */

#define GUI_TRAMPOLINE_VOID(fn, cb) \
    static int fn(Ihandle* ih) { return gui_offer(ih, cb, 0, 0, IUP_DEFAULT); }
#define GUI_TRAMPOLINE_INT(fn, cb) \
    static int fn(Ihandle* ih, int a) { return gui_offer(ih, cb, (int32_t)a, 0, IUP_DEFAULT); }
#define GUI_TRAMPOLINE_INT2(fn, cb) \
    static int fn(Ihandle* ih, int a, int b) { \
        return gui_offer(ih, cb, (int32_t)a, (int32_t)b, IUP_DEFAULT); \
    }
#define GUI_TRAMPOLINE_STR(fn, cb) \
    static int fn(Ihandle* ih, char* s) { (void)s; return gui_offer(ih, cb, 0, 0, IUP_DEFAULT); }
#define GUI_TRAMPOLINE_INT_STR(fn, cb) \
    static int fn(Ihandle* ih, int a, char* s) { \
        (void)s; return gui_offer(ih, cb, (int32_t)a, 0, IUP_DEFAULT); \
    }
#define GUI_TRAMPOLINE_INT2_STR(fn, cb) \
    static int fn(Ihandle* ih, int a, int b, char* s) { \
        (void)s; return gui_offer(ih, cb, (int32_t)a, (int32_t)b, IUP_DEFAULT); \
    }
#define GUI_TRAMPOLINE_INT3(fn, cb) \
    static int fn(Ihandle* ih, int a, int b, int c) { \
        uint32_t packed = ((uint32_t)b & 0xFFFFu) | (((uint32_t)c & 0xFFFFu) << 16); \
        return gui_offer(ih, cb, (int32_t)a, (int32_t)packed, IUP_DEFAULT); \
    }
#define GUI_TRAMPOLINE_PTR_INT2(fn, cb) \
    static int fn(Ihandle* ih, Ihandle* other, int x, int y) { \
        (void)other; return gui_offer(ih, cb, (int32_t)x, (int32_t)y, IUP_DEFAULT); \
    }

GUI_TRAMPOLINE_VOID(gui_trampoline_action_void, "ACTION")
GUI_TRAMPOLINE_INT(gui_trampoline_action_int, "ACTION")
GUI_TRAMPOLINE_STR(gui_trampoline_action_str, "ACTION")

static int gui_trampoline_action_list(Ihandle* ih, char* text, int item, int state)
{
    (void)text;
    return gui_offer(ih, "ACTION", (int32_t)item, (int32_t)state, IUP_DEFAULT);
}

GUI_TRAMPOLINE_VOID(gui_trampoline_action_cb, "ACTION_CB")

static int gui_trampoline_close_cb(Ihandle* ih)
{
    /* Always return IUP_IGNORE in C so IUP does not hide/destroy the dialog before JS drains
       and decides whether to veto or close it cleanly. */
    return gui_offer(ih, "CLOSE_CB", 0, 0, IUP_IGNORE);
}

GUI_TRAMPOLINE_VOID(gui_trampoline_valuechanged_cb, "VALUECHANGED_CB")
GUI_TRAMPOLINE_INT2(gui_trampoline_valuechanged_int2, "VALUECHANGED_CB")
GUI_TRAMPOLINE_INT(gui_trampoline_k_any, "K_ANY")
GUI_TRAMPOLINE_INT2(gui_trampoline_resize_cb, "RESIZE_CB")
GUI_TRAMPOLINE_INT_STR(gui_trampoline_dblclick_cb, "DBLCLICK_CB")
GUI_TRAMPOLINE_INT2(gui_trampoline_tabchangepos_cb, "TABCHANGEPOS_CB")

static int gui_trampoline_tabclose_cb(Ihandle* ih, int pos)
{
    /* The JS dispatcher is asynchronous, so it cannot return IUP_IGNORE itself. Return it here:
       IUP must not hide the tab before the model removes it, or the closed tab's native page
       remains hidden and cannot be re-created on reopen. */
    return gui_offer(ih, "TABCLOSE_CB", (int32_t)pos, 0, IUP_IGNORE);
}
GUI_TRAMPOLINE_INT(gui_trampoline_openclose_cb, "OPENCLOSE_CB")
GUI_TRAMPOLINE_PTR_INT2(gui_trampoline_detached_cb, "DETACHED_CB")
GUI_TRAMPOLINE_PTR_INT2(gui_trampoline_restored_cb, "RESTORED_CB")
GUI_TRAMPOLINE_INT(gui_trampoline_show_cb, "SHOW_CB")
GUI_TRAMPOLINE_INT2_STR(gui_trampoline_click_cb, "CLICK_CB")
GUI_TRAMPOLINE_INT2(gui_trampoline_enteritem_cb, "ENTERITEM_CB")
GUI_TRAMPOLINE_INT(gui_trampoline_rightclick_int, "RIGHTCLICK_CB")
GUI_TRAMPOLINE_INT2(gui_trampoline_rightclick_int2, "RIGHTCLICK_CB")
GUI_TRAMPOLINE_INT(gui_trampoline_sort_cb, "SORT_CB")
GUI_TRAMPOLINE_INT2(gui_trampoline_selection_cb, "SELECTION_CB")
GUI_TRAMPOLINE_INT(gui_trampoline_branchopen_cb, "BRANCHOPEN_CB")
GUI_TRAMPOLINE_INT(gui_trampoline_branchclose_cb, "BRANCHCLOSE_CB")
GUI_TRAMPOLINE_INT(gui_trampoline_executeleaf_cb, "EXECUTELEAF_CB")
GUI_TRAMPOLINE_INT(gui_trampoline_executebranch_cb, "EXECUTEBRANCH_CB")
GUI_TRAMPOLINE_INT_STR(gui_trampoline_rename_cb, "RENAME_CB")
GUI_TRAMPOLINE_INT2(gui_trampoline_togglevalue_cb, "TOGGLEVALUE_CB")
GUI_TRAMPOLINE_INT2(gui_trampoline_select_cb, "SELECT_CB")
GUI_TRAMPOLINE_INT2(gui_trampoline_switch_cb, "SWITCH_CB")
GUI_TRAMPOLINE_INT(gui_trampoline_extended_cb, "EXTENDED_CB")
GUI_TRAMPOLINE_VOID(gui_trampoline_colorupdate_cb, "COLORUPDATE_CB")
GUI_TRAMPOLINE_VOID(gui_trampoline_cancel_cb, "CANCEL_CB")
GUI_TRAMPOLINE_INT3(gui_trampoline_trayclick_cb, "TRAYCLICK_CB")
GUI_TRAMPOLINE_INT(gui_trampoline_notify_cb, "NOTIFY_CB")
GUI_TRAMPOLINE_INT(gui_trampoline_dismiss_cb, "DISMISS_CB")
GUI_TRAMPOLINE_INT(gui_trampoline_appearancechanged_cb, "APPEARANCECHANGED_CB")
GUI_TRAMPOLINE_VOID(gui_trampoline_enterwindow_cb, "ENTERWINDOW_CB")
GUI_TRAMPOLINE_VOID(gui_trampoline_leavewindow_cb, "LEAVEWINDOW_CB")
GUI_TRAMPOLINE_VOID(gui_trampoline_getfocus_cb, "GETFOCUS_CB")
GUI_TRAMPOLINE_VOID(gui_trampoline_killfocus_cb, "KILLFOCUS_CB")
GUI_TRAMPOLINE_VOID(gui_trampoline_map_cb, "MAP_CB")

static int gui_trampoline_button_cb(
    Ihandle* ih,
    int button,
    int pressed,
    int x,
    int y,
    char* status
)
{
    int32_t packed = (int32_t)((button & 0xFF) | ((pressed ? 1 : 0) << 8));
    return gui_offer4(ih, "BUTTON_CB", (int32_t)x, (int32_t)y, packed, gui_pack_status(status), IUP_DEFAULT);
}

static int gui_trampoline_motion_cb(Ihandle* ih, int x, int y, char* status)
{
    return gui_offer4(ih, "MOTION_CB", (int32_t)x, (int32_t)y, gui_pack_status(status), 0, IUP_DEFAULT);
}

static int gui_trampoline_wheel_cb(Ihandle* ih, float delta, int x, int y, char* status)
{
    int32_t milli = (int32_t)(delta * 1000.0f);
    int32_t mods = gui_pack_status(status);
    if (IupGetAttribute(ih, "_ONDE_WHEEL_PRECISE") != NULL)
        mods |= GUI_MOD_PRECISE;
    return gui_offer4(ih, "WHEEL_CB", (int32_t)x, (int32_t)y, milli, mods, IUP_DEFAULT);
}

static int gui_trampoline_scroll_cb(Ihandle* ih, int op, float posx, float posy)
{
    return gui_offer4(ih, "SCROLL_CB", (int32_t)op, (int32_t)(posx * 1000.0f),
                      (int32_t)(posy * 1000.0f), 0, IUP_DEFAULT);
}

#define GUI_ICALLBACK(fn) ((Icallback)(void (*)(void))(fn))

static Icallback gui_select_trampoline(const char* callback, int32_t kind)
{
    if (strcmp(callback, "ACTION") == 0)
    {
        if (kind == GUI_CB_VOID) return GUI_ICALLBACK(gui_trampoline_action_void);
        if (kind == GUI_CB_INT) return GUI_ICALLBACK(gui_trampoline_action_int);
        if (kind == GUI_CB_LIST_ACTION) return GUI_ICALLBACK(gui_trampoline_action_list);
        if (kind == GUI_CB_STR) return GUI_ICALLBACK(gui_trampoline_action_str);
        return NULL;
    }
    if (strcmp(callback, "ACTION_CB") == 0 && kind == GUI_CB_VOID)
        return GUI_ICALLBACK(gui_trampoline_action_cb);
    if (strcmp(callback, "CLOSE_CB") == 0 && kind == GUI_CB_CLOSE)
        return GUI_ICALLBACK(gui_trampoline_close_cb);
    if (strcmp(callback, "VALUECHANGED_CB") == 0)
    {
        if (kind == GUI_CB_VOID) return GUI_ICALLBACK(gui_trampoline_valuechanged_cb);
        if (kind == GUI_CB_INT2) return GUI_ICALLBACK(gui_trampoline_valuechanged_int2);
        return NULL;
    }
    if (strcmp(callback, "K_ANY") == 0 && kind == GUI_CB_INT)
        return GUI_ICALLBACK(gui_trampoline_k_any);
    if (strcmp(callback, "RESIZE_CB") == 0 && kind == GUI_CB_INT2)
        return GUI_ICALLBACK(gui_trampoline_resize_cb);
    if (strcmp(callback, "DBLCLICK_CB") == 0 && kind == GUI_CB_INT_STR)
        return GUI_ICALLBACK(gui_trampoline_dblclick_cb);
    if (strcmp(callback, "TABCHANGEPOS_CB") == 0 && kind == GUI_CB_INT2)
        return GUI_ICALLBACK(gui_trampoline_tabchangepos_cb);
    if (strcmp(callback, "TABCLOSE_CB") == 0 && kind == GUI_CB_INT)
        return GUI_ICALLBACK(gui_trampoline_tabclose_cb);
    if (strcmp(callback, "OPENCLOSE_CB") == 0 && kind == GUI_CB_INT)
        return GUI_ICALLBACK(gui_trampoline_openclose_cb);
    if (strcmp(callback, "DETACHED_CB") == 0 && kind == GUI_CB_PTR_INT2)
        return GUI_ICALLBACK(gui_trampoline_detached_cb);
    if (strcmp(callback, "RESTORED_CB") == 0 && kind == GUI_CB_PTR_INT2)
        return GUI_ICALLBACK(gui_trampoline_restored_cb);
    if (strcmp(callback, "SHOW_CB") == 0 && kind == GUI_CB_INT)
        return GUI_ICALLBACK(gui_trampoline_show_cb);
    if (strcmp(callback, "CLICK_CB") == 0 && kind == GUI_CB_INT2_STR)
        return GUI_ICALLBACK(gui_trampoline_click_cb);
    if (strcmp(callback, "ENTERITEM_CB") == 0 && kind == GUI_CB_INT2)
        return GUI_ICALLBACK(gui_trampoline_enteritem_cb);
    if (strcmp(callback, "RIGHTCLICK_CB") == 0)
    {
        if (kind == GUI_CB_INT) return GUI_ICALLBACK(gui_trampoline_rightclick_int);
        if (kind == GUI_CB_INT2) return GUI_ICALLBACK(gui_trampoline_rightclick_int2);
        return NULL;
    }
    if (strcmp(callback, "SORT_CB") == 0 && kind == GUI_CB_INT)
        return GUI_ICALLBACK(gui_trampoline_sort_cb);
    if (strcmp(callback, "SELECTION_CB") == 0 && kind == GUI_CB_INT2)
        return GUI_ICALLBACK(gui_trampoline_selection_cb);
    if (strcmp(callback, "BRANCHOPEN_CB") == 0 && kind == GUI_CB_INT)
        return GUI_ICALLBACK(gui_trampoline_branchopen_cb);
    if (strcmp(callback, "BRANCHCLOSE_CB") == 0 && kind == GUI_CB_INT)
        return GUI_ICALLBACK(gui_trampoline_branchclose_cb);
    if (strcmp(callback, "EXECUTELEAF_CB") == 0 && kind == GUI_CB_INT)
        return GUI_ICALLBACK(gui_trampoline_executeleaf_cb);
    if (strcmp(callback, "EXECUTEBRANCH_CB") == 0 && kind == GUI_CB_INT)
        return GUI_ICALLBACK(gui_trampoline_executebranch_cb);
    if (strcmp(callback, "RENAME_CB") == 0 && kind == GUI_CB_INT_STR)
        return GUI_ICALLBACK(gui_trampoline_rename_cb);
    if (strcmp(callback, "TOGGLEVALUE_CB") == 0 && kind == GUI_CB_INT2)
        return GUI_ICALLBACK(gui_trampoline_togglevalue_cb);
    if (strcmp(callback, "SELECT_CB") == 0 && kind == GUI_CB_INT2)
        return GUI_ICALLBACK(gui_trampoline_select_cb);
    if (strcmp(callback, "SWITCH_CB") == 0 && kind == GUI_CB_INT2)
        return GUI_ICALLBACK(gui_trampoline_switch_cb);
    if (strcmp(callback, "EXTENDED_CB") == 0 && kind == GUI_CB_INT)
        return GUI_ICALLBACK(gui_trampoline_extended_cb);
    if (strcmp(callback, "COLORUPDATE_CB") == 0 && kind == GUI_CB_VOID)
        return GUI_ICALLBACK(gui_trampoline_colorupdate_cb);
    if (strcmp(callback, "CANCEL_CB") == 0 && kind == GUI_CB_VOID)
        return GUI_ICALLBACK(gui_trampoline_cancel_cb);
    if (strcmp(callback, "TRAYCLICK_CB") == 0 && kind == GUI_CB_INT3)
        return GUI_ICALLBACK(gui_trampoline_trayclick_cb);
    if (strcmp(callback, "NOTIFY_CB") == 0 && kind == GUI_CB_INT)
        return GUI_ICALLBACK(gui_trampoline_notify_cb);
    if (strcmp(callback, "DISMISS_CB") == 0 && kind == GUI_CB_INT)
        return GUI_ICALLBACK(gui_trampoline_dismiss_cb);
    if (strcmp(callback, "APPEARANCECHANGED_CB") == 0 && kind == GUI_CB_INT)
        return GUI_ICALLBACK(gui_trampoline_appearancechanged_cb);
    if (strcmp(callback, "ENTERWINDOW_CB") == 0 && kind == GUI_CB_VOID)
        return GUI_ICALLBACK(gui_trampoline_enterwindow_cb);
    if (strcmp(callback, "LEAVEWINDOW_CB") == 0 && kind == GUI_CB_VOID)
        return GUI_ICALLBACK(gui_trampoline_leavewindow_cb);
    if (strcmp(callback, "GETFOCUS_CB") == 0 && kind == GUI_CB_VOID)
        return GUI_ICALLBACK(gui_trampoline_getfocus_cb);
    if (strcmp(callback, "KILLFOCUS_CB") == 0 && kind == GUI_CB_VOID)
        return GUI_ICALLBACK(gui_trampoline_killfocus_cb);
    if (strcmp(callback, "MAP_CB") == 0 && kind == GUI_CB_VOID)
        return GUI_ICALLBACK(gui_trampoline_map_cb);
    if (strcmp(callback, "BUTTON_CB") == 0 && kind == GUI_CB_BUTTON)
        return GUI_ICALLBACK(gui_trampoline_button_cb);
    if (strcmp(callback, "MOTION_CB") == 0 && kind == GUI_CB_MOTION)
        return GUI_ICALLBACK(gui_trampoline_motion_cb);
    if (strcmp(callback, "WHEEL_CB") == 0 && kind == GUI_CB_WHEEL)
        return GUI_ICALLBACK(gui_trampoline_wheel_cb);
    if (strcmp(callback, "SCROLL_CB") == 0 && kind == GUI_CB_SCROLL)
        return GUI_ICALLBACK(gui_trampoline_scroll_cb);
    return NULL;
}

/* --- Exported lifecycle & registration API --- */

int32_t gui_open(void)
{
    if (g_opened)
        return 0;

    gui_os_init();
    int rc = IupOpen(NULL, NULL);
    if (rc != IUP_NOERROR && rc != IUP_OPENED)
        return (int32_t)rc;

    IupSetGlobal("UTF8MODE", "YES");
    IupSetGlobal("UTF8MODE_FILE", "YES");
    g_opened = 1;
    return 0;
}

void gui_close(void)
{
    g_dispatch = NULL;
    free(g_entries);
    g_entries = NULL;
    g_count = 0;
    g_capacity = 0;

    g_head = 0;
    g_tail = 0;
    g_pending_count = 0;
    g_signal_waker = -1;

    gui_os_cleanup();

    if (g_opened)
    {
        IupClose();
        g_opened = 0;
    }
}

void gui_dispatch(GuiDispatch dispatch)
{
    g_dispatch = dispatch;
}

int32_t gui_on(void* element, const char* callback, int32_t kind, int32_t msg)
{
    Ihandle* ih = (Ihandle*)element;
    if (!ih || !callback)
        return 0;

    Icallback trampoline = gui_select_trampoline(callback, kind);
    if (!trampoline)
        return 0;

    GuiEntry* entry = gui_find(ih, callback);
    if (!entry)
    {
        if (g_count >= g_capacity && !gui_entries_grow())
            return 0;
        entry = &g_entries[g_count++];
        entry->element = ih;
        strncpy(entry->callback, callback, GUI_NAME_MAX - 1);
        entry->callback[GUI_NAME_MAX - 1] = '\0';
    }
    entry->kind = kind;
    entry->msg = msg;

    IupSetCallback(ih, callback, trampoline);
    if (gui_debug_enabled())
    {
        fprintf(stderr, "[gui_on] %p %s kind=%d -> %d\n",
                (void*)ih, callback, (int)kind, (int)msg);
    }
    return 1;
}

void gui_off(void* element, const char* callback)
{
    Ihandle* ih = (Ihandle*)element;
    if (!ih || !callback)
        return;

    IupSetCallback(ih, callback, NULL);

    size_t write = 0;
    for (size_t read = 0; read < g_count; read++)
    {
        if (g_entries[read].element == ih && strcmp(g_entries[read].callback, callback) == 0)
            continue;
        if (write != read)
            g_entries[write] = g_entries[read];
        write++;
    }
    g_count = write;
}

void gui_forget(void* element)
{
    Ihandle* ih = (Ihandle*)element;
    if (!ih)
        return;

    size_t write = 0;
    for (size_t read = 0; read < g_count; read++)
    {
        if (g_entries[read].element == ih)
        {
            IupSetCallback(ih, g_entries[read].callback, NULL);
            continue;
        }
        if (write != read)
            g_entries[write] = g_entries[read];
        write++;
    }
    g_count = write;

    /* Mark any queued events targeting this destroyed element as dropped. */
    for (int32_t i = 0; i < g_pending_count; i++)
    {
        size_t idx = (g_head + (size_t)i) % GUI_QUEUE_CAP;
        if (g_pending[idx].target == element)
            g_pending[idx].dropped = 1;
    }
}

int32_t gui_queue_count(void)
{
    return g_pending_count;
}

int32_t gui_drain(int32_t budget)
{
    int32_t limit = budget > 0 ? budget : 32;
    int32_t delivered = 0;

    if (gui_debug_enabled() && g_pending_count > 0)
    {
        fprintf(stderr, "[drain] t=%.1f items=%d budget=%d\n",
                gui_os_now_ms(), (int)g_pending_count, (int)limit);
    }

    while (g_pending_count > 0 && delivered < limit)
    {
        GuiPending pending = g_pending[g_head];
        g_head = (g_head + 1) % GUI_QUEUE_CAP;
        g_pending_count -= 1;

        if (pending.dropped)
            continue;

        double delay = gui_os_now_ms() - pending.queued_at;
        g_latency_count += 1;
        g_latency_sum += delay;
        if (delay < g_latency_min) g_latency_min = delay;
        if (delay > g_latency_max) g_latency_max = delay;

        delivered += 1;
        GuiDispatch dispatch = g_dispatch;
        if (dispatch)
            dispatch(
                pending.target,
                pending.callback,
                pending.msg,
                pending.arg1,
                pending.arg2,
                pending.arg3,
                pending.arg4
            );
    }

    if (g_pending_count > 0)
        gui_signal_now();

    return g_pending_count;
}

const char* gui_latency(void)
{
    static char buffer[192];
    double average = g_latency_count > 0 ? g_latency_sum / (double)g_latency_count : 0.0;
    double minimum = g_latency_count > 0 ? g_latency_min : 0.0;
    snprintf(buffer, sizeof(buffer),
             "{\"count\":%" PRId64 ",\"min\":%.3f,\"avg\":%.3f,\"max\":%.3f}",
             g_latency_count, minimum, average, g_latency_max);
    return buffer;
}

void gui_latency_reset(void)
{
    g_latency_count = 0;
    g_latency_sum = 0.0;
    g_latency_min = 1.0e9;
    g_latency_max = 0.0;
}

/* --- 2D Canvas draw helpers (ADR-0018) --- */

#define GUI_MAX_GRADIENT_STOPS 32
#define GUI_COLOR_BUF_SIZE 1024

static int32_t gui_split_packed_colors(
    const char* packed,
    int32_t max_count,
    char* scratch,
    size_t scratch_size,
    const char** out_ptrs
)
{
    if (!packed || max_count <= 0)
        return 0;
    if (max_count > GUI_MAX_GRADIENT_STOPS)
        max_count = GUI_MAX_GRADIENT_STOPS;

    size_t len = strlen(packed);
    if (len >= scratch_size)
        len = scratch_size - 1;
    memcpy(scratch, packed, len);
    scratch[len] = '\0';

    int32_t n = 0;
    char* p = scratch;
    while (n < max_count && *p != '\0')
    {
        out_ptrs[n++] = p;
        char* nl = strchr(p, '\n');
        if (!nl)
            break;
        *nl = '\0';
        p = nl + 1;
    }
    return n;
}

void gui_draw_linear_gradient_stops(
    void* ih,
    int32_t x1,
    int32_t y1,
    int32_t x2,
    int32_t y2,
    double angle,
    const char* packed_colors,
    const float* offsets,
    int32_t count
)
{
    if (!ih || !packed_colors || !offsets || count < 2)
        return;
    char scratch[GUI_COLOR_BUF_SIZE];
    const char* ptrs[GUI_MAX_GRADIENT_STOPS];
    int32_t n = gui_split_packed_colors(packed_colors, count, scratch, sizeof(scratch), ptrs);
    if (n < 2)
        return;
    IupDrawLinearGradientStops((Ihandle*)ih, (int)x1, (int)y1, (int)x2, (int)y2, angle, ptrs, offsets, (int)n);
}

void gui_draw_radial_gradient_stops(
    void* ih,
    int32_t cx,
    int32_t cy,
    int32_t radius,
    const char* packed_colors,
    const float* offsets,
    int32_t count
)
{
    if (!ih || !packed_colors || !offsets || count < 2 || radius <= 0)
        return;
    char scratch[GUI_COLOR_BUF_SIZE];
    const char* ptrs[GUI_MAX_GRADIENT_STOPS];
    int32_t n = gui_split_packed_colors(packed_colors, count, scratch, sizeof(scratch), ptrs);
    if (n < 2)
        return;
    IupDrawRadialGradientStops((Ihandle*)ih, (int)cx, (int)cy, (int)radius, ptrs, offsets, (int)n);
}

#ifdef __APPLE__
extern int iupdrvDrawRgbaBuffer(
    Ihandle* ih,
    int x,
    int y,
    int w,
    int h,
    const unsigned char* pixels,
    int img_w,
    int img_h,
    int premultiplied
);
#endif

static void gui_draw_rgba_impl(
    void* ih,
    int32_t x,
    int32_t y,
    int32_t w,
    int32_t h,
    const uint8_t* pixels,
    int32_t img_w,
    int32_t img_h,
    int premultiplied
)
{
    if (!ih || !pixels || img_w <= 0 || img_h <= 0 || w <= 0 || h <= 0)
        return;
#ifdef __APPLE__
    if (iupdrvDrawRgbaBuffer((Ihandle*)ih, (int)x, (int)y, (int)w, (int)h,
                             (const unsigned char*)pixels, (int)img_w, (int)img_h,
                             premultiplied))
    {
        return;
    }
#endif
    uint8_t* tmp_straight = NULL;
    const unsigned char* src = (const unsigned char*)pixels;
    if (premultiplied)
    {
        size_t n = (size_t)img_w * (size_t)img_h * 4;
        tmp_straight = (uint8_t*)malloc(n);
        if (!tmp_straight)
            return;
        for (size_t i = 0; i < n; i += 4)
        {
            uint32_t a = pixels[i + 3];
            if (a == 0)
            {
                tmp_straight[i] = 0;
                tmp_straight[i + 1] = 0;
                tmp_straight[i + 2] = 0;
                tmp_straight[i + 3] = 0;
            }
            else if (a < 255)
            {
                uint32_t r = ((uint32_t)pixels[i] * 255u + a / 2u) / a;
                uint32_t g = ((uint32_t)pixels[i + 1] * 255u + a / 2u) / a;
                uint32_t b = ((uint32_t)pixels[i + 2] * 255u + a / 2u) / a;
                tmp_straight[i] = (uint8_t)(r > 255u ? 255u : r);
                tmp_straight[i + 1] = (uint8_t)(g > 255u ? 255u : g);
                tmp_straight[i + 2] = (uint8_t)(b > 255u ? 255u : b);
                tmp_straight[i + 3] = (uint8_t)a;
            }
            else
            {
                tmp_straight[i] = pixels[i];
                tmp_straight[i + 1] = pixels[i + 1];
                tmp_straight[i + 2] = pixels[i + 2];
                tmp_straight[i + 3] = 255;
            }
        }
        src = (const unsigned char*)tmp_straight;
    }
    Ihandle* img = IupImageRGBA((int)img_w, (int)img_h, src);
    free(tmp_straight);
    if (!img)
        return;
    static const char* kScratchName = "__ONDE_GUI_RGBA_SCRATCH__";
    IupSetHandle(kScratchName, img);
    IupDrawImage((Ihandle*)ih, kScratchName, (int)x, (int)y, (int)w, (int)h);
    IupSetHandle(kScratchName, NULL);
    IupDestroy(img);
}

void gui_draw_rgba(
    void* ih,
    int32_t x,
    int32_t y,
    int32_t w,
    int32_t h,
    const uint8_t* pixels,
    int32_t img_w,
    int32_t img_h
)
{
    gui_draw_rgba_impl(ih, x, y, w, h, pixels, img_w, img_h, 0);
}

void gui_draw_rgba_premultiplied(
    void* ih,
    int32_t x,
    int32_t y,
    int32_t w,
    int32_t h,
    const uint8_t* pixels,
    int32_t img_w,
    int32_t img_h
)
{
    gui_draw_rgba_impl(ih, x, y, w, h, pixels, img_w, img_h, 1);
}
