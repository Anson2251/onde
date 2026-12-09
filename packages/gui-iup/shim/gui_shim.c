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

static void gui_enqueue(
    Ihandle* target,
    const char* callback,
    int32_t msg,
    int32_t arg1,
    int32_t arg2
)
{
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
    slot->queued_at = gui_os_now_ms();
    slot->dropped = 0;
    strncpy(slot->callback, callback, GUI_NAME_MAX - 1);
    slot->callback[GUI_NAME_MAX - 1] = '\0';

    gui_signal_now();
}

static int gui_offer(
    Ihandle* element,
    const char* callback,
    int32_t arg1,
    int32_t arg2,
    int fallback
)
{
    GuiEntry* entry = gui_find(element, callback);
    if (entry)
        gui_enqueue(element, entry->callback, entry->msg, arg1, arg2);
    if (gui_debug_enabled())
    {
        fprintf(stderr, "[trampoline] t=%.1f %s queued=%d\n",
                gui_os_now_ms(), callback, (int)g_pending_count);
    }
    return fallback;
}

/* --- Typed trampolines per (callback name, C arity) --- */

static int gui_trampoline_action_void(Ihandle* ih)
{
    return gui_offer(ih, "ACTION", 0, 0, IUP_DEFAULT);
}

static int gui_trampoline_action_int(Ihandle* ih, int state)
{
    return gui_offer(ih, "ACTION", (int32_t)state, 0, IUP_DEFAULT);
}

static int gui_trampoline_action_list(Ihandle* ih, char* text, int item, int state)
{
    (void)text;
    return gui_offer(ih, "ACTION", (int32_t)item, (int32_t)state, IUP_DEFAULT);
}

static int gui_trampoline_action_cb(Ihandle* ih)
{
    return gui_offer(ih, "ACTION_CB", 0, 0, IUP_DEFAULT);
}

static int gui_trampoline_close_cb(Ihandle* ih)
{
    /* Always return IUP_IGNORE in C so IUP does not hide/destroy the dialog before JS drains
       and decides whether to veto or close it cleanly. */
    return gui_offer(ih, "CLOSE_CB", 0, 0, IUP_IGNORE);
}

static int gui_trampoline_valuechanged_cb(Ihandle* ih)
{
    return gui_offer(ih, "VALUECHANGED_CB", 0, 0, IUP_DEFAULT);
}

static int gui_trampoline_k_any(Ihandle* ih, int key)
{
    return gui_offer(ih, "K_ANY", (int32_t)key, 0, IUP_DEFAULT);
}

static int gui_trampoline_resize_cb(Ihandle* ih, int width, int height)
{
    return gui_offer(ih, "RESIZE_CB", (int32_t)width, (int32_t)height, IUP_DEFAULT);
}

static int gui_trampoline_dblclick_cb(Ihandle* ih, int item, char* text)
{
    (void)text;
    return gui_offer(ih, "DBLCLICK_CB", (int32_t)item, 0, IUP_DEFAULT);
}

static int gui_trampoline_tabchangepos_cb(Ihandle* ih, int new_pos, int old_pos)
{
    return gui_offer(ih, "TABCHANGEPOS_CB", (int32_t)new_pos, (int32_t)old_pos, IUP_DEFAULT);
}

#define GUI_ICALLBACK(fn) ((Icallback)(void (*)(void))(fn))

static Icallback gui_select_trampoline(const char* callback, int32_t kind)
{
    if (strcmp(callback, "ACTION") == 0)
    {
        if (kind == GUI_CB_VOID) return GUI_ICALLBACK(gui_trampoline_action_void);
        if (kind == GUI_CB_INT) return GUI_ICALLBACK(gui_trampoline_action_int);
        if (kind == GUI_CB_LIST_ACTION) return GUI_ICALLBACK(gui_trampoline_action_list);
        return NULL;
    }
    if (strcmp(callback, "ACTION_CB") == 0 && kind == GUI_CB_VOID)
        return GUI_ICALLBACK(gui_trampoline_action_cb);
    if (strcmp(callback, "CLOSE_CB") == 0 && kind == GUI_CB_CLOSE)
        return GUI_ICALLBACK(gui_trampoline_close_cb);
    if (strcmp(callback, "VALUECHANGED_CB") == 0 && kind == GUI_CB_VOID)
        return GUI_ICALLBACK(gui_trampoline_valuechanged_cb);
    if (strcmp(callback, "K_ANY") == 0 && kind == GUI_CB_INT)
        return GUI_ICALLBACK(gui_trampoline_k_any);
    if (strcmp(callback, "RESIZE_CB") == 0 && kind == GUI_CB_INT2)
        return GUI_ICALLBACK(gui_trampoline_resize_cb);
    if (strcmp(callback, "DBLCLICK_CB") == 0 && kind == GUI_CB_INT_STR)
        return GUI_ICALLBACK(gui_trampoline_dblclick_cb);
    if (strcmp(callback, "TABCHANGEPOS_CB") == 0 && kind == GUI_CB_INT2)
        return GUI_ICALLBACK(gui_trampoline_tabchangepos_cb);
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
            dispatch(pending.target, pending.callback, pending.msg, pending.arg1, pending.arg2);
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
