/**
 * Order AE — project organizer for Adobe After Effects
 * ---------------------------------------------------------------------------
 * Sorts every item in the Project panel into type-based folders:
 *
 *   Comps / Images / Design Files / Video / Audio / Data / Solids / Other
 *
 * Any item with a numbered name ("Figs 2", "graph 4", "BG_04", "0704 (1)") is
 * moved into a subfolder of its category, named after the shared base:
 *
 *   Comps
 *    ├─ graph
 *    │   ├─ graph        <- unnumbered item is read as the 1
 *    │   ├─ graph 2
 *    │   └─ graph 4      <- gaps in the numbering are fine
 *    └─ Main Comp
 *
 * Re-running is safe: new imports drop into the existing category folders and
 * join their existing groups, while anything already grouped stays put.
 *
 * Everything runs inside a single undo group, so one Ctrl/Cmd+Z reverts it.
 *
 * Install : copy to  After Effects/Scripts/ScriptUI Panels/  and restart AE,
 *           then open it from  Window > OrderAE.jsx
 * Run once: File > Scripts > Run Script File...
 *
 * Tested on After Effects CC 2019+ (ExtendScript / ES3 compatible).
 *
 * @version 1.5.0
 * @license MIT
 */

(function (thisObj) {

    var SCRIPT_NAME    = "Order AE";
    var SCRIPT_VERSION = "1.5.0";

    // ---------------------------------------------------------------------
    // CONFIG — rename folders, add extensions, or tune grouping here
    // ---------------------------------------------------------------------

    /**
     * How many numbered siblings before a NEW subfolder is made.
     * 2 = a lone "render.mp4 Comp 1" stays put; the folder is created the run
     *     after a "Comp 2" shows up.
     * 1 = every numbered item gets its own folder, even if it is alone.
     * Items always join a matching folder that already exists, whatever this
     * is set to, so re-runs never strand a late arrival.
     */
    var MIN_GROUP_SIZE = 2;

    var FOLDER_NAMES = {
        comps:        "Comps",
        images:       "Images",
        design:       "Design Files",
        video:        "Video",
        audio:        "Audio",
        data:         "Data",
        solids:       "Solids",
        placeholders: "Placeholders",
        other:        "Other"
    };

    var EXTENSIONS = {
        images: "png,jpg,jpeg,jpe,tif,tiff,tga,targa,bmp,gif,webp,exr,dpx,cin,hdr,jp2,j2k,pic,sgi,iff,rla,rpf,heic,heif,avif",
        design: "psd,psb,ai,eps,svg,pdf",
        video:  "mov,mp4,m4v,avi,mkv,mxf,mpg,mpeg,m2v,webm,wmv,flv,r3d,braw,ari,dv,3gp,ts,vob,ogv",
        audio:  "wav,wave,bwf,mp3,aac,aif,aiff,aifc,m4a,m4b,flac,ogg,oga,opus,wma,caf,amr,ac3,eac3,dts,mka,mp2,au,snd,ra,alac,aax",
        data:   "json,mgjson,csv,tsv,txt,xml,jsx,jsxbin,aep,aet,aepx"
    };

    // Order the folders appear in the report.
    var CATEGORY_ORDER = ["comps", "images", "design", "video", "audio", "data", "solids", "placeholders", "other"];

    // ---------------------------------------------------------------------
    // Small ES3-safe helpers (ExtendScript has no Array.indexOf / String.trim)
    // ---------------------------------------------------------------------

    function trim(s) {
        return String(s).replace(/^[\s]+/, "").replace(/[\s]+$/, "");
    }

    // Prefix map keys so names like "toString" can't collide with Object.prototype.
    function mapKey(name) {
        return "#" + String(name).toLowerCase();
    }

    function buildExtensionLookup() {
        var lookup = {};
        for (var category in EXTENSIONS) {
            if (!EXTENSIONS.hasOwnProperty(category)) { continue; }
            var list = EXTENSIONS[category].split(",");
            for (var i = 0; i < list.length; i++) {
                var ext = trim(list[i]).toLowerCase();
                if (ext) { lookup[ext] = category; }
            }
        }
        return lookup;
    }

    var EXT_LOOKUP = buildExtensionLookup();

    /**
     * Drops a trailing file extension so "0628.mp4" is read as "0628" and the
     * 4 is not mistaken for an index. Only extensions listed in EXTENSIONS are
     * stripped, so a comp legitimately named "Take 2.5" keeps its name.
     */
    function stripKnownExtension(name) {
        var raw   = trim(name);
        var match = raw.match(/^(.*)\.([A-Za-z0-9]{1,5})$/);
        if (!match) { return raw; }
        if (!EXT_LOOKUP.hasOwnProperty(match[2].toLowerCase())) { return raw; }

        var stem = trim(match[1]);
        return stem ? stem : raw;
    }


    // ---------------------------------------------------------------------
    // Item inspection
    // ---------------------------------------------------------------------

    /**
     * Best-effort file extension for a project item. Falls back to the item
     * name so offline / missing footage is still classified correctly.
     */
    function getExtension(item) {
        var name = item.name;

        if (item instanceof FootageItem && item.mainSource instanceof FileSource) {
            try {
                if (item.mainSource.file) { name = item.mainSource.file.name; }
            } catch (e) { /* missing footage — keep the item name */ }
        }

        var match = String(name).match(/\.([A-Za-z0-9]+)\s*$/);
        return match ? match[1].toLowerCase() : "";
    }

    /**
     * @returns {String|null} category key, or null for items we never touch.
     */
    function classify(item) {
        if (item instanceof FolderItem) { return null; }
        if (item instanceof CompItem)   { return "comps"; }

        if (item instanceof FootageItem) {
            var source = item.mainSource;
            if (source instanceof SolidSource)       { return "solids"; }
            if (source instanceof PlaceholderSource) { return "placeholders"; }

            var ext = getExtension(item);
            if (ext && EXT_LOOKUP.hasOwnProperty(ext)) { return EXT_LOOKUP[ext]; }

            // No usable extension — fall back to what the media actually is.
            // Catches audio imported without an extension, odd containers, and
            // anything missing from the lists above.
            try {
                if (item.hasAudio && !item.hasVideo) { return "audio"; }
                if (item.hasVideo && item.duration === 0) { return "images"; }
                if (item.hasVideo) { return "video"; }
            } catch (e) { /* fall through */ }
        }

        return "other";
    }

    /**
     * Splits a numbered name into its base and index. The index only has to
     * exist — it does not have to start at 1 or run without gaps.
     *
     *   "graph 4"     -> { base: "graph", index: 4   }
     *   "Text 101"    -> { base: "Text",  index: 101 }
     *   "BG_02"       -> { base: "BG",    index: 2   }
     *   "Scene101"    -> { base: "Scene", index: 101 }
     *   "0704 (1)"    -> { base: "0704",  index: 1   }
     *   "images [3]"  -> { base: "images",index: 3   }
     *   "0628"        -> null  (pure number, no base to name a folder after)
     */
    function parseIndexedName(name) {
        var raw = trim(name);

        // Bracketed index first: "name (1)", "name [2]", "name {3}".
        var match = raw.match(/^(.*?)[\s._\-]*[\(\[\{](\d+)[\)\]\}]$/);
        if (!match) {
            // Plain trailing digits: "name 4", "name_04", "name04".
            match = raw.match(/^(.*?)[\s._\-]*(\d+)$/);
        }
        if (!match) { return null; }

        var base = match[1].replace(/[\s._\-]+$/, "");
        if (!base) { return null; }

        return { base: base, index: parseInt(match[2], 10) };
    }

    // ---------------------------------------------------------------------
    // Folder utilities
    // ---------------------------------------------------------------------

    function sameFolder(a, b) {
        if (!a || !b) { return false; }
        return a.id === b.id;
    }

    function findFolder(name, parent, ignoreCase) {
        var items  = app.project.items;
        var target = ignoreCase ? String(name).toLowerCase() : String(name);

        for (var i = 1; i <= items.length; i++) {
            var item = items[i];
            if (!(item instanceof FolderItem)) { continue; }
            if (!sameFolder(item.parentFolder, parent)) { continue; }

            var itemName = ignoreCase ? String(item.name).toLowerCase() : String(item.name);
            if (itemName === target) { return item; }
        }
        return null;
    }

    function getOrCreateFolder(name, parent, cache) {
        var key = parent.id + "::" + name;
        if (cache && cache.hasOwnProperty(key)) { return cache[key]; }

        var folder = findFolder(name, parent, false);
        if (!folder) {
            folder = app.project.items.addFolder(name);
            folder.parentFolder = parent;
        }

        if (cache) { cache[key] = folder; }
        return folder;
    }

    /**
     * IDs of the script's own category folders sitting at the project root.
     * Items inside these are fair game on a re-run; items inside any other
     * folder (your own structure, AE's "Linked Comp" folders, and the group
     * subfolders this script already made) are left alone.
     */
    function findCategoryFolders() {
        var root  = app.project.rootFolder;
        var index = {};

        for (var key in FOLDER_NAMES) {
            if (!FOLDER_NAMES.hasOwnProperty(key)) { continue; }
            var folder = findFolder(FOLDER_NAMES[key], root, false);
            if (folder) { index[folder.id] = true; }
        }
        return index;
    }

    function removeEmptyFolders() {
        var removed = 0;
        var changed = true;

        while (changed) {
            changed = false;
            var items = app.project.items;
            for (var i = items.length; i >= 1; i--) {
                var item = items[i];
                if (item instanceof FolderItem && item.numItems === 0) {
                    try {
                        item.remove();
                        removed++;
                        changed = true;
                    } catch (e) { /* locked or in use — leave it */ }
                }
            }
        }
        return removed;
    }

    // ---------------------------------------------------------------------
    // Core
    // ---------------------------------------------------------------------

    /**
     * Moves items into subfolders of `parent`.
     *
     *  - File extensions are stripped first, so "0628.mp4" is not read as
     *    base "0628.mp" index 4.
     *  - Grouping is by base name only. Missing numbers, duplicate numbers and
     *    sets that start at 7 all group the same way.
     *  - An unnumbered item whose name matches a base is read as the 1, so
     *    "graph" lands with "graph 2" and "graph 4".
     *  - Identical names group under the full name, and take priority over a
     *    shared numbered base. Linking comps back from Premiere leaves a pile
     *    of identical footage entries; eleven copies of IMG_5572 get their own
     *    folder rather than being swallowed by a generic IMG bucket.
     *  - A set of one is not a set. It stays put until a sibling shows up, and
     *    is filed on the next run.
     *  - If a folder for the base already exists, items join it regardless of
     *    MIN_GROUP_SIZE. That is what makes re-runs absorb new imports.
     */
    function groupItems(items, parent) {
        var groups  = {};
        var order   = [];
        var labels  = [];
        var seen    = {};
        var created = 0;
        var joined  = 0;
        var i, label, key;

        // Pass 1 — how many items share each exact name?
        for (i = 0; i < items.length; i++) {
            label = stripKnownExtension(items[i].name);
            labels.push(label);

            key = mapKey(label);
            seen[key] = (seen.hasOwnProperty(key) ? seen[key] : 0) + 1;
        }

        // Pass 2 — identical names win over a shared numbered base, so eleven
        // copies of IMG_5572 get their own folder instead of being swallowed
        // by a generic IMG bucket.
        for (i = 0; i < items.length; i++) {
            label = labels[i];

            var duplicated = seen[mapKey(label)] > 1;
            var name, groupKey;

            if (duplicated) {
                name     = label;
                groupKey = "dup" + mapKey(label);
            } else {
                var parsed = parseIndexedName(label);
                name     = parsed ? parsed.base : label;
                groupKey = "base" + mapKey(name);
            }

            if (!name) { continue; }

            if (!groups.hasOwnProperty(groupKey)) {
                groups[groupKey] = { name: name, label: label, uniform: true, members: [] };
                order.push(groupKey);
            }

            var group = groups[groupKey];
            if (group.label !== label) { group.uniform = false; }
            group.members.push(items[i]);
        }

        for (i = 0; i < order.length; i++) {
            var g = groups[order[i]];

            // A folder may already exist under the full name (duplicates) or
            // under the shared base (a numbered set). Full name wins.
            var existing = null;
            if (g.uniform) { existing = findFolder(g.label, parent, true); }
            if (!existing) { existing = findFolder(g.name, parent, true); }

            if (!existing && g.members.length < MIN_GROUP_SIZE) { continue; }

            var subFolder = existing;
            if (!subFolder) {
                subFolder = app.project.items.addFolder(g.name);
                subFolder.parentFolder = parent;
                created++;
            }

            for (var j = 0; j < g.members.length; j++) {
                if (existing) { joined++; }
                g.members[j].parentFolder = subFolder;
            }
        }

        return { created: created, joined: joined };
    }

    function organize(options) {
        if (!app.project) {
            alert("Open a project first.", SCRIPT_NAME);
            return null;
        }

        var root            = app.project.rootFolder;
        var categoryFolders = findCategoryFolders();
        var cache           = {};
        var i;

        // Snapshot first — reassigning parentFolder reshuffles app.project.items.
        var snapshot = [];
        for (i = 1; i <= app.project.items.length; i++) {
            snapshot.push(app.project.items[i]);
        }

        var buckets = {};
        var counts  = {};
        for (i = 0; i < CATEGORY_ORDER.length; i++) {
            buckets[CATEGORY_ORDER[i]] = [];
            counts[CATEGORY_ORDER[i]]  = 0;
        }

        var skipped = 0;

        for (i = 0; i < snapshot.length; i++) {
            var item   = snapshot[i];
            var parent = item.parentFolder;

            var eligible = options.includeNested ||
                           sameFolder(parent, root) ||
                           (parent && categoryFolders[parent.id] === true);

            if (!eligible) {
                if (!(item instanceof FolderItem)) { skipped++; }
                continue;
            }

            var category = classify(item);
            if (category === null) { continue; }
            if (category === "solids" && options.leaveSolids) { continue; }

            buckets[category].push(item);
            counts[category]++;
        }

        var groupsCreated = 0;
        var groupsJoined  = 0;

        for (i = 0; i < CATEGORY_ORDER.length; i++) {
            var key   = CATEGORY_ORDER[i];
            var group = buckets[key];
            if (!group.length) { continue; }

            var target = getOrCreateFolder(FOLDER_NAMES[key], root, cache);
            for (var j = 0; j < group.length; j++) {
                group[j].parentFolder = target;
            }

            if (options.groupIndexed) {
                var result = groupItems(group, target);
                groupsCreated += result.created;
                groupsJoined  += result.joined;
            }
        }

        var emptiesRemoved = options.cleanEmpty ? removeEmptyFolders() : 0;

        return {
            counts:         counts,
            groupsCreated:  groupsCreated,
            groupsJoined:   groupsJoined,
            emptiesRemoved: emptiesRemoved,
            skipped:        skipped
        };
    }

    function plural(n, word) {
        return n + " " + word + (n === 1 ? "" : "s");
    }

    function formatReport(result) {
        var total = 0;
        var lines = [];

        for (var i = 0; i < CATEGORY_ORDER.length; i++) {
            var key = CATEGORY_ORDER[i];
            var n   = result.counts[key];
            if (!n) { continue; }
            total += n;
            lines.push("  " + FOLDER_NAMES[key] + ": " + n);
        }

        if (!total) { return "Nothing to sort — everything is already in place."; }

        var report = "Sorted " + plural(total, "item") + ":\n" + lines.join("\n");

        if (result.groupsCreated) {
            report += "\n\nCreated " + plural(result.groupsCreated, "numbered subfolder") + ".";
        }
        if (result.groupsJoined) {
            report += "\nAdded " + plural(result.groupsJoined, "item") + " to existing groups.";
        }
        if (result.emptiesRemoved) {
            report += "\nRemoved " + plural(result.emptiesRemoved, "empty folder") + ".";
        }
        if (result.skipped) {
            report += "\nLeft " + plural(result.skipped, "item") + " inside existing folders untouched.";
        }

        return report;
    }

    function run(options, statusField) {
        if (!app.project) {
            alert("Open a project first.", SCRIPT_NAME);
            return;
        }

        app.beginUndoGroup(SCRIPT_NAME);
        var result = null;
        try {
            result = organize(options);
        } catch (err) {
            alert("Something went wrong on line " + err.line + ":\n" + err.toString(), SCRIPT_NAME);
        } finally {
            app.endUndoGroup();
        }

        if (result) {
            var report = formatReport(result);
            if (statusField) { statusField.text = report; }
            else { alert(report, SCRIPT_NAME); }
        }
    }

    // ---------------------------------------------------------------------
    // UI
    // ---------------------------------------------------------------------

    function buildUI(host) {
        var win = (host instanceof Panel)
            ? host
            : new Window("palette", SCRIPT_NAME, undefined, { resizeable: true });

        if (!win) { return null; }

        win.orientation = "column";
        win.alignChildren = ["fill", "top"];
        win.spacing = 10;
        win.margins = 14;

        var header = win.add("statictext", undefined, SCRIPT_NAME + "  v" + SCRIPT_VERSION);
        try {
            header.graphics.font = ScriptUI.newFont(header.graphics.font.name, ScriptUI.FontStyle.BOLD, 13);
        } catch (e) {}

        var opts = win.add("panel", undefined, "Options");
        opts.orientation = "column";
        opts.alignChildren = ["fill", "top"];
        opts.spacing = 6;
        opts.margins = [12, 16, 12, 12];

        var cbGroup  = opts.add("checkbox", undefined, "Group numbered items into subfolders");
        var cbNested = opts.add("checkbox", undefined, "Also pull items out of other folders");
        var cbSolids = opts.add("checkbox", undefined, "Leave AE solids where they are");
        var cbClean  = opts.add("checkbox", undefined, "Delete leftover empty folders");

        cbGroup.value  = true;
        cbSolids.value = true;

        var runBtn = win.add("button", undefined, "Organize Project");

        var status = win.add("statictext", [0, 0, 260, 120], "Ready.", { multiline: true });

        runBtn.onClick = function () {
            run({
                groupIndexed:  cbGroup.value,
                includeNested: cbNested.value,
                leaveSolids:   cbSolids.value,
                cleanEmpty:    cbClean.value
            }, status);
        };

        win.onResizing = win.onResize = function () { this.layout.resize(); };

        if (win instanceof Window) {
            win.center();
            win.show();
        } else {
            win.layout.layout(true);
            win.layout.resize();
        }

        return win;
    }

    // ---------------------------------------------------------------------

    if (typeof app === "undefined" || !app.project) {
        alert("Run this from inside After Effects.", SCRIPT_NAME);
        return;
    }

    buildUI(thisObj);

})(this);
