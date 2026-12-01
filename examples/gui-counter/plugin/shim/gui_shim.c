/*
 * gui_shim — a C-level message layer over IUP.
 *
 * The point is dispatch, not waiting. Instead of one JavaScript closure per widget, the application
 * registers a single dispatcher and tags each widget with a message id. IUP can only hand a callback
 * `Ihandle*`, so the shim installs one trampoline per callback kind and looks the id up by
 * (element, callback name).
 *
 * Since ADR-0014 the trampolines *queue* instead of calling JavaScript inline: the drain runs as a
 * normal loop turn, outside the reactor's block, and an application callback therefore never runs
 * re-entrantly inside a wait. `gui_drain` is called by the `onde:loop` source; `gui_wait_until`
 * (gui_wait.m) owns the thread's sleep.
 *
 * Build: see build-iup.sh. Link: libiup.4.dylib through @loader_path.
 */

#include <string.h>
#include <stdio.h>
#include <stdlib.h>
#include <time.h>
#include <unistd.h>

#include "iup.h"

typedef int (*GuiDispatch)(void* target, const char* callback, int msg);

#define GUI_MAX_ENTRIES 512
#define GUI_MAX_PENDING 256
#define GUI_NAME_MAX 32

typedef struct {
    Ihandle* element;
    char callback[GUI_NAME_MAX];
    int msg;
} GuiEntry;

typedef struct {
    int msg;
    char callback[GUI_NAME_MAX];
    double queued_at;   // monotonic milliseconds, for the dispatch-latency benchmark
} GuiPending;

static GuiEntry g_entries[GUI_MAX_ENTRIES];
static int g_count = 0;
static GuiDispatch g_dispatch = NULL;
static GuiPending g_pending[GUI_MAX_PENDING];
static int g_pending_count = 0;

/* Dispatch latency: queue entry -> handler turn. This is what a user feels between an event and
   the JavaScript handler, and the number that separates a pump from a loop source. */
static long g_latency_count = 0;
static double g_latency_sum = 0.0;
static double g_latency_min = 1.0e9;
static double g_latency_max = 0.0;

/* The runtime's waker, learnt on the first wait. A queued message signals it, so the wait returns
   for a timer fire as well as for an AppKit event: CFRunLoop's "return after a source" does not
   count timers, and without this a 20 ms timer would sit queued until the wait's deadline. */
static int g_waker_fd = -1;
static long g_wait_count = 0;
static long g_signal_writes = 0;

void gui_wait_tick(void)
{
    g_wait_count += 1;
}

long gui_signal_writes(void)
{
    return g_signal_writes;
}

long gui_wait_count(void)
{
    return g_wait_count;
}

void gui_wait_reset(void)
{
    g_wait_count = 0;
}

void gui_set_waker(int fd)
{
    if (fd >= 0)
        g_waker_fd = fd;
}

static double gui_now_ms(void)
{
    struct timespec now;
    clock_gettime(CLOCK_MONOTONIC, &now);
    return (double)now.tv_sec * 1000.0 + (double)now.tv_nsec / 1.0e6;
}

static GuiEntry* gui_find(Ihandle* element, const char* callback)
{
    for (int i = 0; i < g_count; i++)
    {
        if (g_entries[i].element == element && strcmp(g_entries[i].callback, callback) == 0)
            return &g_entries[i];
    }
    return NULL;
}

/* Queue one message. Overflow drops the oldest half rather than the newest: a burst of input should
   not lose the events the user just produced. */
static void gui_enqueue(int msg, const char* callback)
{
    if (g_pending_count >= GUI_MAX_PENDING)
    {
        int drop = GUI_MAX_PENDING / 2;
        memmove(g_pending, g_pending + drop, (size_t)(g_pending_count - drop) * sizeof(GuiPending));
        g_pending_count -= drop;
    }
    GuiPending* pending = &g_pending[g_pending_count++];
    pending->msg = msg;
    pending->queued_at = gui_now_ms();
    strncpy(pending->callback, callback, GUI_NAME_MAX - 1);
    pending->callback[GUI_NAME_MAX - 1] = '\0';

    if (g_waker_fd >= 0)
    {
        char byte = 1;
        ssize_t ignored = write(g_waker_fd, &byte, 1);
        if (ignored > 0) g_signal_writes += 1;
    }
}

int gui_queue_count(void)
{
    return g_pending_count;
}

/* Deliver the queue. Called from JavaScript as a loop turn, never from inside a trampoline. */
void gui_drain(void)
{
    while (g_pending_count > 0)
    {
        GuiPending pending = g_pending[0];
        g_pending_count--;
        memmove(g_pending, g_pending + 1, (size_t)g_pending_count * sizeof(GuiPending));
        double delay = gui_now_ms() - pending.queued_at;
        g_latency_count += 1;
        g_latency_sum += delay;
        if (delay < g_latency_min) g_latency_min = delay;
        if (delay > g_latency_max) g_latency_max = delay;
        if (g_dispatch)
            g_dispatch(NULL, pending.callback, pending.msg);
    }
}

static int gui_offer(Ihandle* element, const char* callback, int fallback)
{
    GuiEntry* entry = gui_find(element, callback);
    if (entry)
        gui_enqueue(entry->msg, entry->callback);
    if (getenv("GUI_WAIT_DEBUG") != NULL)
        fprintf(stderr, "[trampoline] %p %s queued=%d\n", (void*)element, callback, gui_queue_count());
    return fallback;
}

/* One trampoline per callback kind: IUP passes only the element, never the callback name. */
static int gui_trampoline_action(Ihandle* ih)       { return gui_offer(ih, "ACTION", IUP_DEFAULT); }
static int gui_trampoline_close(Ihandle* ih)        { return gui_offer(ih, "CLOSE_CB", IUP_CLOSE); }
static int gui_trampoline_valuechanged(Ihandle* ih) { return gui_offer(ih, "VALUECHANGED_CB", IUP_DEFAULT); }
static int gui_trampoline_timer(Ihandle* ih)       { return gui_offer(ih, "ACTION_CB", IUP_DEFAULT); }

static Icallback gui_trampoline(const char* callback)
{
    if (strcmp(callback, "ACTION") == 0) return gui_trampoline_action;
    if (strcmp(callback, "CLOSE_CB") == 0) return gui_trampoline_close;
    if (strcmp(callback, "VALUECHANGED_CB") == 0) return gui_trampoline_valuechanged;
    if (strcmp(callback, "ACTION_CB") == 0) return gui_trampoline_timer;
    return NULL;
}

/* The one JavaScript callback the shim ever calls, from gui_drain. */
void gui_dispatch(GuiDispatch dispatch)
{
    g_dispatch = dispatch;
}

/* Tag a widget's callback with a message id and install the trampoline. Idempotent per pair. */
int gui_on(void* element, const char* callback, int msg)
{
    Ihandle* ih = (Ihandle*)element;
    if (!ih || !callback)
        return 0;

    Icallback trampoline = gui_trampoline(callback);
    if (!trampoline)
        return 0;

    GuiEntry* entry = gui_find(ih, callback);
    if (!entry)
    {
        if (g_count >= GUI_MAX_ENTRIES)
            return 0;
        entry = &g_entries[g_count++];
        entry->element = ih;
        entry->msg = msg;
        strncpy(entry->callback, callback, GUI_NAME_MAX - 1);
        entry->callback[GUI_NAME_MAX - 1] = '\0';
    }
    else
    {
        entry->msg = msg;
    }

    IupSetCallback(ih, callback, trampoline);
    if (getenv("GUI_WAIT_DEBUG") != NULL)
        fprintf(stderr, "[gui_on] %p %s -> %d\n", (void*)ih, callback, msg);
    return 1;
}

/* Drop every tag for one element, called when the binding destroys it. */
void gui_forget(void* element)
{
    Ihandle* ih = (Ihandle*)element;
    int write = 0;
    for (int read = 0; read < g_count; read++)
    {
        if (g_entries[read].element == ih)
            continue;
        if (write != read)
            g_entries[write] = g_entries[read];
        write++;
    }
    g_count = write;
}

/* Dispatch latency since the last reset, as JSON. */
const char* gui_latency(void)
{
    static char buffer[192];
    double average = g_latency_count > 0 ? g_latency_sum / (double)g_latency_count : 0.0;
    double minimum = g_latency_count > 0 ? g_latency_min : 0.0;
    snprintf(buffer, sizeof(buffer),
             "{\"count\":%ld,\"min\":%.3f,\"avg\":%.3f,\"max\":%.3f}",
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

/* One non-blocking loop step: the fallback pump when `onde:loop` is not available. */
int gui_step(void)
{
    g_wait_count += 1;
    return IupLoopStep();
}
