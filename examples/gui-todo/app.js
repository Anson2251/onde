"use strict";

// Native Todo App demo for @onde/gui-iup.
//
// Architecture:
//   - MVU (`gui.app`) owns the single source of truth (`model`: tasks, draft text, filter, status).
//   - Dynamic Collection Factory (`gui.factory`) renders the visible task list with surgical
//     keyed native updates (`sync`), emitting user actions (`toggle`, `remove`) back to MVU.
//   - Async persistence (`fs.promises`) loads/saves `todos.json` without blocking the UI loop.
//
// Setup & run (from repo root):
//   ./packages/gui-iup/scripts/pack.sh --build
//   (cd examples/gui-todo && ../../target/release/onde ../../tuckbox/bin/tuckbox.js plugin add ../../dist/plugins/onde-gui-iup-*.tar.zst)
//   ./target/release/onde examples/gui-todo/app.js

const fs = require("fs");
const os = require("os");
const path = require("path");
const gui = require("gui-iup");

const { h } = gui;

function resolveDefaultStorePath() {
    if (process.env.TODO_FILE) {
        return process.env.TODO_FILE;
    }
    // In unbundled dev mode `__dirname` is an absolute source path; in a compiled/bundled app
    // `__dirname` is a relative payload key (e.g. "."), so save to a user-writable app-data dir
    // rather than inside the app bundle or read-only working directory.
    if (typeof __dirname === "string" && path.isAbsolute(__dirname)) {
        return path.join(__dirname, "todos.json");
    }
    const home = os.homedir();
    if (process.platform === "darwin" && home) {
        return path.join(home, "Library", "Application Support", "Onde Todo", "todos.json");
    }
    if (process.platform === "win32") {
        const base = process.env.APPDATA || (home ? path.join(home, "AppData", "Roaming") : os.tmpdir());
        return path.join(base, "Onde Todo", "todos.json");
    }
    const xdg = process.env.XDG_DATA_HOME || (home ? path.join(home, ".local", "share") : os.tmpdir());
    return path.join(xdg, "onde-todo", "todos.json");
}

const STORE_PATH = resolveDefaultStorePath();
const SAVE_ENABLED = process.env.TODO_NO_SAVE !== "1";

const DEFAULT_TASKS = [
    { id: 1, title: "Learn MVU (Model → View → Update)", done: true },
    { id: 2, title: "Build a native desktop UI with onde", done: false },
    { id: 3, title: "Try filtering and clearing completed tasks", done: false },
];

function visibleTasks(tasks, filter) {
    if (filter === "active") return tasks.filter((t) => !t.done);
    if (filter === "completed") return tasks.filter((t) => t.done);
    return tasks;
}

// Reusable row factory: each task gets its own mounted hbox subtree, patched in place when
// its title/done state changes and cleanly detached/destroyed when filtered out or removed.
const TodoRow = gui.factory({
    key: (task) => task.id,
    init: (task) => ({ ...task }),
    view(task, ctx) {
        return h.hbox({ gap: 8, expand: "horizontal" }, [
            h.toggle(task.done ? `✓ ${task.title}` : task.title, {
                checked: task.done,
                expand: "horizontal",
                onChange: () => ctx.emit({ type: "toggle", id: task.id }),
            }),
            h.button("Delete", {
                size: "68x",
                onClick: () => ctx.emit({ type: "remove", id: task.id }),
            }),
        ]);
    },
});

function createTodoApp(options = {}) {
    const storePath = options.storePath || STORE_PATH;
    const saveEnabled = options.saveEnabled !== undefined ? options.saveEnabled : SAVE_ENABLED;
    let persistTimer = null;

    const todoList = TodoRow.mount({
        container: "vbox",
        gap: 6,
        margin: "4x4",
        expand: "horizontal",
        onOutput(event) {
            app.send(event);
        },
    });

    function scheduleSave(tasks) {
        if (!saveEnabled) return;
        if (persistTimer) clearTimeout(persistTimer);
        persistTimer = setTimeout(() => {
            persistTimer = null;
            fs.promises
                .mkdir(path.dirname(storePath), { recursive: true })
                .then(() =>
                    fs.promises.writeFile(storePath, JSON.stringify(tasks, null, 2) + "\n", "utf8"),
                )
                .then(() => app.send({ type: "saved" }))
                .catch((err) => app.send({ type: "status", text: `Save failed: ${err.message}` }));
        }, 120);
    }

    function syncRows(model) {
        todoList.sync(visibleTasks(model.tasks, model.filter));
    }

    const initialModel = {
        tasks: DEFAULT_TASKS.map((t) => ({ ...t })),
        nextId: 4,
        draft: "",
        filter: "all", // "all" | "active" | "completed"
        status: "Ready",
    };

    syncRows(initialModel);

    // Reusable filter button component (demonstrates function components in `h()`).
    function FilterButton({ label, active, onClick }) {
        return h.button(active ? `[${label}]` : label, {
            expand: "horizontal",
            onClick,
        });
    }

    const app = gui.app({
        show: options.show !== false,
        handleSignals: options.handleSignals !== false,
        init: () => initialModel,

        update(model, msg) {
            let next = model;
            let tasksChanged = false;

            switch (msg.type) {
                case "loaded": {
                    const maxId = msg.tasks.reduce((acc, t) => Math.max(acc, t.id || 0), 0);
                    next = {
                        ...model,
                        tasks: msg.tasks,
                        nextId: maxId + 1,
                        status: `Loaded ${msg.tasks.length} task(s)`,
                    };
                    syncRows(next);
                    return next;
                }

                case "draft":
                    return { ...model, draft: msg.value };

                case "add": {
                    const title = model.draft.trim();
                    if (!title) return { ...model, status: "Enter a task first" };
                    const task = { id: model.nextId, title, done: false };
                    next = {
                        ...model,
                        tasks: [...model.tasks, task],
                        nextId: model.nextId + 1,
                        draft: "",
                        status: `Added "${title}"`,
                    };
                    tasksChanged = true;
                    break;
                }

                case "toggle": {
                    next = {
                        ...model,
                        tasks: model.tasks.map((t) =>
                            t.id === msg.id ? { ...t, done: !t.done } : t,
                        ),
                        status: "Updated task",
                    };
                    tasksChanged = true;
                    break;
                }

                case "remove": {
                    next = {
                        ...model,
                        tasks: model.tasks.filter((t) => t.id !== msg.id),
                        status: "Deleted task",
                    };
                    tasksChanged = true;
                    break;
                }

                case "filter": {
                    if (model.filter === msg.filter) return model;
                    next = { ...model, filter: msg.filter, status: `Showing: ${msg.filter}` };
                    syncRows(next);
                    return next;
                }

                case "clearCompleted": {
                    const remaining = model.tasks.filter((t) => !t.done);
                    const removed = model.tasks.length - remaining.length;
                    if (removed === 0) return model;
                    next = {
                        ...model,
                        tasks: remaining,
                        status: `Cleared ${removed} completed task(s)`,
                    };
                    tasksChanged = true;
                    break;
                }

                case "seed": {
                    const samples = [
                        { id: model.nextId, title: "Read docs/gui-guide.md", done: false },
                        {
                            id: model.nextId + 1,
                            title: "Package a custom plugin with tuckbox",
                            done: false,
                        },
                    ];
                    next = {
                        ...model,
                        tasks: [...model.tasks, ...samples],
                        nextId: model.nextId + 2,
                        status: "Added sample tasks",
                    };
                    tasksChanged = true;
                    break;
                }

                case "saved":
                    return { ...model, status: `Saved to ${path.basename(storePath)}` };

                case "status":
                    return { ...model, status: msg.text };

                default:
                    return model;
            }

            if (tasksChanged) {
                syncRows(next);
                scheduleSave(next.tasks);
            }
            return next;
        },

        view(model, ctx) {
            const total = model.tasks.length;
            const completed = model.tasks.filter((t) => t.done).length;
            const remaining = total - completed;
            const pct = total === 0 ? 0 : Math.round((completed / total) * 100);
            const shown = visibleTasks(model.tasks, model.filter).length;

            const appMenu = h.menu([
                h.submenu(
                    "File",
                    h.menu([
                        h.item("Add Sample Tasks", { onClick: () => ctx.send({ type: "seed" }) }),
                        h.item("Clear Completed", {
                            active: completed > 0,
                            onClick: () => ctx.send({ type: "clearCompleted" }),
                        }),
                        h.menuSeparator(),
                        h.item("Quit", { onClick: () => ctx.quit(0) }),
                    ]),
                ),
            ]);

            return h.dialog(
                {
                    title: `onde Todo (${remaining} left)`,
                    size: "500x400",
                    menu: appMenu,
                },
                [
                    h.vbox({ gap: 8, margin: "12x12", expand: "yes" }, [
                        // Input row
                        h.hbox({ gap: 6, expand: "horizontal" }, [
                            h.text({
                                value: model.draft,
                                placeholder: "What needs to be done?",
                                expand: "horizontal",
                                onChange: (ev) =>
                                    ctx.send({ type: "draft", value: ev.target.value || "" }),
                            }),
                            h.button("Add", {
                                size: "68x",
                                onClick: () => ctx.send({ type: "add" }),
                            }),
                        ]),

                        // Filter bar
                        h.hbox({ gap: 6, expand: "horizontal" }, [
                            h(FilterButton, {
                                label: `All (${total})`,
                                active: model.filter === "all",
                                onClick: () => ctx.send({ type: "filter", filter: "all" }),
                            }),
                            h(FilterButton, {
                                label: `Active (${remaining})`,
                                active: model.filter === "active",
                                onClick: () => ctx.send({ type: "filter", filter: "active" }),
                            }),
                            h(FilterButton, {
                                label: `Done (${completed})`,
                                active: model.filter === "completed",
                                onClick: () => ctx.send({ type: "filter", filter: "completed" }),
                            }),
                        ]),

                        // Completion progress bar
                        h.progress({ min: 0, max: 100, value: pct, expand: "horizontal" }),

                        // Scrollable task list backed by the dynamic TodoRow factory
                        h.scroll(todoList, { expand: "yes", size: "440x180" }),

                        // Empty state hint when filter hides all tasks
                        shown === 0 &&
                            h.label("No tasks match this filter.", {
                                align: "center",
                                expand: "horizontal",
                            }),

                        // Footer bar
                        h.hbox({ gap: 8, expand: "horizontal" }, [
                            h.label(`${remaining} left · ${completed} done — ${model.status}`, {
                                expand: "horizontal",
                            }),
                            h.button("Clear Done", {
                                active: completed > 0,
                                onClick: () => ctx.send({ type: "clearCompleted" }),
                            }),
                        ]),
                    ]),
                ],
            );
        },
    });

    // Async startup effect: load saved tasks from disk if present.
    if (saveEnabled) {
        fs.promises
            .readFile(storePath, "utf8")
            .then((raw) => {
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed)) {
                    app.send({ type: "loaded", tasks: parsed });
                }
            })
            .catch(() => {
                // First run: no saved file yet, keep DEFAULT_TASKS.
            });
    }

    return { app, todoList };
}

if (require.main === module) {
    const { app } = createTodoApp();
    app.done.then((code) => process.exit(code));
}

module.exports = { createTodoApp, visibleTasks };
