"use strict";

// Populate an IUP tree from the flat pre-order document nodes. IUP tree ids are
// affected by insertion order, so build a deterministic plan and use INSERT*
// for later siblings (matching the pattern documented by @onde/gui-iup).

function buildPlan(nodes) {
    const idByPath = new Map();
    const pathById = new Map();
    const childCount = new Map();
    const plan = [];

    nodes.forEach((node, index) => {
        const id = index + 1;
        const parentPath = node.parentPath || "";
        const parentId = parentPath ? idByPath.get(parentPath) : 0;
        const safeParentId = parentId === undefined ? 0 : parentId;
        const count = childCount.get(safeParentId) || 0;
        plan.push({
            id,
            path: node.path,
            name: node.name,
            kind: node.kind,
            parentId: safeParentId,
            firstChild: count === 0,
        });
        idByPath.set(node.path, id);
        pathById.set(id, node.path);
        childCount.set(safeParentId, count + 1);
    });
    return { plan, idByPath, pathById };
}

function populateDocTree(tree, nodes, options = {}) {
    if (!tree) {
        return { idByPath: new Map(), pathById: new Map() };
    }
    const rootLabel = options.rootLabel || "Documents";
    const selectedPath = options.selectedPath || "";
    const { plan } = buildPlan(nodes);

    try {
        tree.setId("DELNODE", 0, "CHILDREN");
    } catch {
        // Older IUP builds may refuse DELNODE; clearing is best effort.
    }
    try {
        tree.setId("TITLE", 0, rootLabel);
    } catch {
        // Root title is cosmetic.
    }

    const lastChildId = new Map();
    const actualIdByPath = new Map();
    const actualPathById = new Map();
    for (const entry of plan) {
        const attr = entry.kind === "directory" ? "ADDBRANCH" : "ADDLEAF";
        const insertAttr = entry.kind === "directory" ? "INSERTBRANCH" : "INSERTLEAF";
        const previousSibling = lastChildId.get(entry.parentId);
        try {
            if (entry.firstChild || previousSibling === undefined) {
                tree.setId(attr, entry.parentId, entry.name);
            } else {
                tree.setId(insertAttr, previousSibling, entry.name);
            }
            const added = Number(tree.get("LASTADDNODE"));
            const nodeId = Number.isFinite(added) && added > 0 ? added : entry.id;
            lastChildId.set(entry.parentId, nodeId);
            actualIdByPath.set(entry.path, nodeId);
            actualPathById.set(nodeId, entry.path);
        } catch {
            // Skip a node IUP rejected instead of losing the rest of the tree.
        }
    }

    try {
        tree.setId("STATE", 0, "EXPANDED");
    } catch {
        // The root may refuse expansion until children exist.
    }
    if (selectedPath) {
        const parts = selectedPath.split("/");
        parts.pop();
        let prefix = "";
        for (const part of parts) {
            prefix = prefix ? `${prefix}/${part}` : part;
            const branchId = actualIdByPath.get(prefix);
            if (branchId === undefined) continue;
            try {
                tree.setId("STATE", branchId, "EXPANDED");
            } catch {
                // A collapsed ancestor still lets the document render.
            }
        }
    }

    const selectedId = selectedPath ? actualIdByPath.get(selectedPath) : undefined;
    try {
        tree.set("VALUE", String(selectedId === undefined ? 0 : selectedId));
    } catch {
        // Selection is cosmetic after a rebuild.
    }
    return { idByPath: actualIdByPath, pathById: actualPathById };
}

module.exports = { populateDocTree };
