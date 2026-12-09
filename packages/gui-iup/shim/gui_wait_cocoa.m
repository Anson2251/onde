/*
 * gui_wait_cocoa.m — macOS Cocoa blocking wait backend for @onde/gui-iup (ADR-0014 / ADR-0017).
 *
 * `onde:loop` hands us the next timer deadline and a waker pipe. We watch the read end via a
 * CFFileDescriptor attached to the current run loop, sleep inside NSRunLoop (so AppKit NSTimers
 * fire on schedule), and flush IUP events into the shim queue.
 *
 * The waker is readiness-only: the runtime drains the pipe after gui_wait_until returns.
 */

#import <Cocoa/Cocoa.h>
#include <CoreFoundation/CoreFoundation.h>
#include <stdio.h>
#include <stdlib.h>
#include <time.h>
#include <unistd.h>

#include "iup.h"
#include "gui_shim.h"

static CFFileDescriptorRef g_waker = NULL;
static CFRunLoopSourceRef g_waker_source = NULL;
static int g_waker_fd = -1;
static int64_t g_waker_fires = 0;

void gui_os_init(void)
{
    /* No extra platform setup required before IupOpen on Cocoa. */
}

void gui_os_cleanup(void)
{
    if (g_waker_source != NULL)
    {
        CFRunLoopRemoveSource(CFRunLoopGetCurrent(), g_waker_source, kCFRunLoopDefaultMode);
        CFRelease(g_waker_source);
        g_waker_source = NULL;
    }
    if (g_waker != NULL)
    {
        CFFileDescriptorInvalidate(g_waker);
        CFRelease(g_waker);
        g_waker = NULL;
    }
    g_waker_fd = -1;
}

int32_t gui_os_signal_waker(intptr_t signal)
{
    if (signal < 0)
        return 0;
    char byte = 1;
    ssize_t written = write((int)signal, &byte, 1);
    return written > 0 ? 1 : 0;
}

double gui_os_now_ms(void)
{
    struct timespec now;
    clock_gettime(CLOCK_MONOTONIC, &now);
    return (double)now.tv_sec * 1000.0 + (double)now.tv_nsec / 1.0e6;
}

static void gui_waker_callback(CFFileDescriptorRef descriptor, CFOptionFlags flags, void* info)
{
    (void)flags;
    (void)info;
    /* CFFileDescriptor callbacks are one-shot; re-arm immediately. */
    CFFileDescriptorEnableCallBacks(descriptor, kCFFileDescriptorReadCallBack);
    g_waker_fires += 1;
}

static void gui_waker_install(int fd)
{
    if (g_waker != NULL && g_waker_fd == fd)
        return;

    gui_os_cleanup();

    CFFileDescriptorContext context = {0, NULL, NULL, NULL, NULL};
    g_waker = CFFileDescriptorCreate(kCFAllocatorDefault, fd, false, gui_waker_callback, &context);
    if (g_waker == NULL)
        return;

    CFFileDescriptorEnableCallBacks(g_waker, kCFFileDescriptorReadCallBack);
    g_waker_source = CFFileDescriptorCreateRunLoopSource(kCFAllocatorDefault, g_waker, 0);
    if (g_waker_source != NULL)
        CFRunLoopAddSource(CFRunLoopGetCurrent(), g_waker_source, kCFRunLoopDefaultMode);
    g_waker_fd = fd;
}

int32_t gui_wait_until(int32_t ms, intptr_t waker, intptr_t signal)
{
    @autoreleasepool
    {
        gui_wait_tick();

        if (waker >= 0)
        {
            gui_waker_install((int)waker);
            gui_set_signal_waker(signal);
            /* Re-arm on every wait in case a wake arrived while JS was running. */
            if (g_waker != NULL)
                CFFileDescriptorEnableCallBacks(g_waker, kCFFileDescriptorReadCallBack);
        }

        /* Flush events that arrived while JS was executing before sleeping. */
        IupFlush();
        if (gui_queue_count() > 0)
            return 1;

        /* NSRunLoop (not CFRunLoopRunInMode) services AppKit NSTimers backing IupTimer. */
        NSDate* deadline = (ms < 0)
            ? [NSDate distantFuture]
            : [NSDate dateWithTimeIntervalSinceNow:((CFTimeInterval)ms / 1000.0)];
        CFAbsoluteTime started = CFAbsoluteTimeGetCurrent();
        [[NSRunLoop currentRunLoop] runMode:NSDefaultRunLoopMode beforeDate:deadline];

        IupFlush();

        if (getenv("GUI_WAIT_DEBUG") != NULL)
        {
            fprintf(stderr,
                    "[gui_wait] asked=%d elapsed=%.1f queued=%d writes=%lld fires=%lld read=%ld signal=%ld\n",
                    (int)ms,
                    (CFAbsoluteTimeGetCurrent() - started) * 1000.0,
                    (int)gui_queue_count(),
                    (long long)gui_signal_writes(),
                    (long long)g_waker_fires,
                    (long)waker,
                    (long)signal);
        }

        return gui_queue_count() > 0 ? 1 : 0;
    }
}
