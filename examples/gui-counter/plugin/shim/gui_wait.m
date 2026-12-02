/*
 * gui_wait — the blocking half of the loop source (ADR-0014 WP2b).
 *
 * `onde:loop` hands us the deadline and a waker descriptor. We run Cocoa's run loop for at most that
 * long, with the waker attached as a CFFileDescriptor source, then dispatch one IUP event into the
 * shim's queue. Returning "queued something" tells the runtime to route a drain turn.
 *
 * The waker is readiness-only: the runtime drains its own pipe after the wait returns. We must not
 * read it here, or the reactor would lose the wakeup it is about to collect.
 */

#import <Cocoa/Cocoa.h>
#include <CoreFoundation/CoreFoundation.h>
#include <stdio.h>
#include <stdlib.h>

#include "iup.h"

extern int gui_queue_count(void);
extern void gui_set_waker(int fd);
extern void gui_wait_tick(void);
extern long gui_signal_writes(void);

static long g_waker_fires = 0;

static CFFileDescriptorRef g_waker = NULL;

static void gui_waker_callback(CFFileDescriptorRef descriptor, CFOptionFlags flags, void* info)
{
    (void)flags;
    (void)info;
    /* A CFFileDescriptor callback is one-shot: re-arm it, or the waker is dead after the first
       wake and every later timer fire waits for the deadline instead. */
    CFFileDescriptorEnableCallBacks(descriptor, kCFFileDescriptorReadCallBack);
    g_waker_fires += 1;
}

static void gui_waker_install(int fd)
{
    if (g_waker != NULL)
        return;

    CFFileDescriptorContext context = {0, NULL, NULL, NULL, NULL};
    g_waker = CFFileDescriptorCreate(kCFAllocatorDefault, fd, false, gui_waker_callback, &context);
    if (g_waker == NULL)
        return;

    CFFileDescriptorEnableCallBacks(g_waker, kCFFileDescriptorReadCallBack);
    CFRunLoopSourceRef source = CFFileDescriptorCreateRunLoopSource(kCFAllocatorDefault, g_waker, 0);
    if (source != NULL)
    {
        CFRunLoopAddSource(CFRunLoopGetCurrent(), source, kCFRunLoopDefaultMode);
        CFRelease(source);
    }
}

/* Run the loop for at most ms (negative means no deadline), then dispatch one pending IUP event.
   Returns non-zero when the queue holds something for the runtime to drain. */
int gui_wait_until(int ms, int waker_fd, int signal_fd)
{
    @autoreleasepool
    {
        gui_wait_tick();
        if (waker_fd >= 0)
        {
            gui_waker_install(waker_fd);
            gui_set_waker(signal_fd);
            /* Re-arm on every wait: the callback re-enables too, but a wake can arrive while
               JavaScript is running, and a disabled descriptor would then stay deaf. */
            if (g_waker != NULL)
                CFFileDescriptorEnableCallBacks(g_waker, kCFFileDescriptorReadCallBack);
        }

        /* Dispatch anything already queued before sleeping. A click that arrives while JavaScript
           is running sits in NSApp's queue; the run loop's event source may not signal for it, so
           without this flush the click waits for an unrelated wake — the multi-second gaps the
           timestamped run showed, with bursts afterwards. */
        IupFlush();
        if (gui_queue_count() > 0)
            return 1;

        /* NSRunLoop, not CFRunLoopRunInMode: the latter does not service NSTimers the way the
           AppKit run loop does, so IUP's timers starved while clicks (sources) worked. */
        NSDate* deadline = (ms < 0)
            ? [NSDate distantFuture]
            : [NSDate dateWithTimeIntervalSinceNow:((CFTimeInterval)ms / 1000.0)];
        CFAbsoluteTime started = CFAbsoluteTimeGetCurrent();
        [[NSRunLoop currentRunLoop] runMode:NSDefaultRunLoopMode beforeDate:deadline];

        /* The run loop serviced a source or a timer; dispatch what it left queued. */
        IupFlush();

        if (getenv("GUI_WAIT_DEBUG") != NULL)
        {
            fprintf(stderr, "[gui_wait] asked=%d elapsed=%.1f queued=%d writes=%ld fires=%ld read=%d signal=%d ref=%p\n",
                    ms, (CFAbsoluteTimeGetCurrent() - started) * 1000.0, gui_queue_count(),
                    gui_signal_writes(), g_waker_fires, waker_fd, signal_fd, (void*)g_waker);
        }
        return gui_queue_count() > 0;
    }
}
