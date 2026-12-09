/*
 * gui_shim.h — Portable C ABI for @onde/gui-iup (ADR-0017).
 *
 * All exported signatures use fixed-width integer types (never `long`) and
 * `intptr_t` for opaque OS waker tokens (Unix fd or Win32 HANDLE), with
 * explicit symbol export visibility for MSVC DLL compatibility.
 */

#ifndef ONDE_GUI_SHIM_H
#define ONDE_GUI_SHIM_H

#include <stddef.h>
#include <stdint.h>

#if defined(_WIN32)
#  define ONDE_GUI_EXPORT __declspec(dllexport)
#else
#  define ONDE_GUI_EXPORT __attribute__((visibility("default")))
#endif

#ifdef __cplusplus
extern "C" {
#endif

/* Callback C signature kind. Distinguishes IUP callbacks whose names collide
   across widget classes (e.g. ACTION on Button vs Toggle vs List). */
typedef enum {
    GUI_CB_VOID = 0,        /* int (Ihandle*) */
    GUI_CB_CLOSE = 1,       /* int (Ihandle*) -> returns IUP_IGNORE for JS close-veto */
    GUI_CB_INT = 2,         /* int (Ihandle*, int) */
    GUI_CB_INT2 = 3,        /* int (Ihandle*, int, int) */
    GUI_CB_LIST_ACTION = 4, /* int (Ihandle*, char*, int, int) */
    GUI_CB_INT_STR = 5,     /* int (Ihandle*, int, char*) */
    GUI_CB_STR = 6,         /* int (Ihandle*, char*) */
    GUI_CB_INT2_STR = 7,    /* int (Ihandle*, int, int, char*) */
    GUI_CB_INT3 = 8,        /* int (Ihandle*, int, int, int) */
    GUI_CB_PTR_INT2 = 9     /* int (Ihandle*, Ihandle*, int, int) */
} GuiCallbackKind;

/* Single JS dispatcher callback invoked exclusively during gui_drain(). */
typedef void (*GuiDispatch)(
    void* target,
    const char* callback,
    int32_t msg,
    int32_t arg1,
    int32_t arg2
);

/* Lifecycle */
ONDE_GUI_EXPORT int32_t gui_open(void);
ONDE_GUI_EXPORT void gui_close(void);

/* Event registration & dispatch */
ONDE_GUI_EXPORT void gui_dispatch(GuiDispatch dispatch);
ONDE_GUI_EXPORT int32_t gui_on(void* element, const char* callback, int32_t kind, int32_t msg);
ONDE_GUI_EXPORT void gui_off(void* element, const char* callback);
ONDE_GUI_EXPORT void gui_forget(void* element);

/* Loop integration (called by onde:loop blocking source) */
ONDE_GUI_EXPORT int32_t gui_wait_until(int32_t ms, intptr_t waker, intptr_t signal);
ONDE_GUI_EXPORT int32_t gui_drain(int32_t budget);
ONDE_GUI_EXPORT int32_t gui_queue_count(void);

/* Diagnostics */
ONDE_GUI_EXPORT const char* gui_latency(void);
ONDE_GUI_EXPORT void gui_latency_reset(void);
ONDE_GUI_EXPORT int64_t gui_wait_count(void);
ONDE_GUI_EXPORT void gui_wait_reset(void);
ONDE_GUI_EXPORT int64_t gui_signal_writes(void);

/* --- Internal hooks between gui_shim.c and gui_wait_<os> --- */
void gui_set_signal_waker(intptr_t signal);
void gui_wait_tick(void);

/* Implemented by each platform's gui_wait_<os> translation unit. */
void gui_os_init(void);
void gui_os_cleanup(void);
int32_t gui_os_signal_waker(intptr_t signal);
double gui_os_now_ms(void);

#ifdef __cplusplus
}
#endif

#endif /* ONDE_GUI_SHIM_H */
