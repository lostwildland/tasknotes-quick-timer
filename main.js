const { Notice, Plugin, TFile, parseYaml } = require("obsidian");

const BUTTON_CLASS = "tasknotes-quick-timer";
const CARD_SELECTOR = [
    ".tasknotes-plugin .task-card--layout-inline[data-task-path]",
    ".tasknotes-plugin .task-card-note-widget__card[data-task-path]",
].join(", ");
const ACTIVE_CARD_CLASS = "task-card--actively-tracked";

const GLYPH = [
    `<svg class="tqt-glyph" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">`,
    `<circle class="tqt-ring" cx="12" cy="12" r="9" pathLength="100"/>`,
    `<path class="tqt-play" d="M9.9 8.4 16.1 12 9.9 15.6Z"/>`,
    `<rect class="tqt-stop" x="8.2" y="8.2" width="7.6" height="7.6" rx="2.2"/>`,
    `</svg>`,
].join("");

function formatElapsed(milliseconds) {
    const seconds = Math.max(0, Math.floor(milliseconds / 1000));
    const pad = (value) => String(value).padStart(2, "0");
    const hours = Math.floor(seconds / 3600);
    if (hours > 0) return `${hours}:${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`;
    return `${Math.floor(seconds / 60)}:${pad(seconds % 60)}`;
}

module.exports = class TaskNotesQuickTimer extends Plugin {
    onload() {
        this.frame = null;
        this.observer = null;
        this.api = null;
        this.ticker = null;
        this.refreshChain = null;
        this.syncTimer = null;
        this.reconcileTimer = null;
        this.activeStarts = new Map();
        this.activeSynced = false;
        this.fileChecks = new Map();
        this.checkingActiveFiles = false;
        this.lastActiveFileCheck = 0;
        this.app.workspace.onLayoutReady(() => this.initialize());
    }

    async initialize() {
        const tasknotes = this.app.plugins.plugins.tasknotes;
        if (!tasknotes?.api) {
            new Notice("TaskNotes Quick Timer requires TaskNotes.");
            return;
        }

        await tasknotes.api.lifecycle.ready();
        this.api = tasknotes.api;

        this.registerDomEvent(document, "click", (event) => {
            const button = event.target.closest?.(`.${BUTTON_CLASS}`);
            if (!button) return;
            event.preventDefault();
            event.stopPropagation();
            this.toggle(button);
        });

        for (const eventName of ["time.started", "time.stopped", "task.updated"]) {
            const ref = this.api.events.on(eventName, () => this.requestSync());
            this.register(() => this.api?.events.off(ref));
        }

        // A synced write from another device surfaces as `task.updated` only.
        // Regaining focus covers changes that landed while this window slept.
        this.registerDomEvent(window, "focus", () => this.requestSync());
        this.registerDomEvent(document, "visibilitychange", () => {
            if (document.visibilityState === "visible") this.requestSync();
        });

        // LiveSync can replace a TaskNote without emitting TaskNotes' local
        // time.started/time.stopped event. Read the changed file itself instead
        // of trusting a possibly stale TaskNotes metadata cache.
        const onFileChanged = (file) => this.scheduleFileCheck(file?.path);
        this.registerEvent(this.app.vault.on("modify", onFileChanged));
        this.registerEvent(this.app.metadataCache.on("changed", onFileChanged));
        this.register(() => {
            for (const timer of this.fileChecks.values()) window.clearTimeout(timer);
            this.fileChecks.clear();
        });

        this.observer = new MutationObserver(() => this.scheduleDecorate());
        this.observer.observe(document.body, { childList: true, subtree: true });
        this.register(() => this.observer?.disconnect());
        this.register(() => this.stopTicker());
        this.register(() => window.clearTimeout(this.syncTimer));
        this.register(() => window.clearInterval(this.reconcileTimer));
        this.register(() => document.querySelectorAll(`.${BUTTON_CLASS}`).forEach((button) => button.remove()));

        // LiveSync can write a TaskNote through the adapter without Obsidian's
        // vault events reaching this window. A slow reconcile keeps the buttons
        // honest even when no event ever arrives.
        this.reconcileTimer = window.setInterval(() => this.refreshActive(), 10000);

        await this.refreshActive();
        this.decorate();
    }

    scheduleDecorate() {
        if (this.frame !== null) return;
        this.frame = requestAnimationFrame(() => {
            this.frame = null;
            this.decorate();
        });
    }

    decorate() {
        let drifted = false;

        document.querySelectorAll(CARD_SELECTOR).forEach((card) => {
            let button = card.querySelector(`.${BUTTON_CLASS}`);
            if (!button) {
                // Sit next to the indicators. Priority can be switched off in
                // TaskNotes' card settings, so fall back to the status dot, then
                // to the content itself — the button must survive either way.
                const anchor = card.querySelector(".task-card__priority-dot")
                    ?? card.querySelector(".task-card__status-dot");
                const content = card.querySelector(".task-card__content");
                if (!anchor && !content) return;

                button = document.createElement("button");
                button.type = "button";
                button.className = BUTTON_CLASS;
                button.dataset.tnNoDrag = "true";
                button.draggable = false;
                button.innerHTML = `${GLYPH}<span class="tqt-time"><span class="tqt-time__value"></span></span>`;

                if (anchor) anchor.after(button);
                else content.before(button);

                // A card we have never seen: its file may already be running
                // from another device, and no event will tell us.
                if (!this.activeStarts.has(card.dataset.taskPath)) {
                    this.scheduleFileCheck(card.dataset.taskPath);
                }
            }

            button.dataset.taskPath = card.dataset.taskPath;
            this.applyState(button, card);

            if (this.activeSynced && !this.activeStarts.has(button.dataset.taskPath) && card.classList.contains(ACTIVE_CARD_CLASS)) {
                drifted = true;
            }
        });

        if (drifted) this.requestSync();
        this.syncTicker();
    }

    applyState(button, card) {
        const taskPath = button.dataset.taskPath;
        const active = this.activeSynced
            ? this.activeStarts.has(taskPath)
            : card.classList.contains(ACTIVE_CARD_CLASS);
        this.setButtonState(button, active);
    }

    setButtonState(button, active) {
        const label = active ? "Stop time tracking" : "Start time tracking";
        button.classList.toggle("is-active", active);
        button.setAttribute("aria-pressed", String(active));
        button.setAttribute("aria-label", label);
        button.title = label;

        const start = active ? this.activeStarts.get(button.dataset.taskPath) : undefined;
        this.setElapsed(button, Number.isFinite(start) ? Date.now() - start : null);
    }

    setElapsed(button, elapsed) {
        const value = button.querySelector(".tqt-time__value");
        if (!value) return;

        const text = elapsed === null ? "" : formatElapsed(elapsed);
        if (value.textContent !== text) value.textContent = text;
        button.classList.toggle("has-time", text !== "");
    }

    /** The vault file is the ground truth: an entry without `endTime` is a
     *  running session. Falls back to TaskNotes' view only when unreadable. */
    async isRunningOnDisk(taskPath) {
        const onDisk = await this.readActiveStart(taskPath);
        if (onDisk !== undefined) return onDisk !== null;

        const sessions = await this.api.time.active();
        return sessions.some((session) => session.taskPath === taskPath);
    }

    /** TaskNotes resolves the session to stop from Obsidian's metadata cache
     *  (`getTaskInfo` -> `metadataCache.getFileCache`). A synced write can
     *  outrun that cache, and then `stop()` throws "No active time tracking
     *  session" — the timer looks unstoppable. Make the same edit TaskNotes
     *  would have made instead of giving up. */
    async stopTracking(taskPath) {
        try {
            await this.api.time.stop(taskPath, { source: "tasknotes-quick-timer" });
        } catch (error) {
            console.warn("TaskNotes Quick Timer: TaskNotes could not stop this session, ending it on disk", error);
        }
        if (typeof (await this.readActiveStart(taskPath)) === "number") await this.writeStop(taskPath);
    }

    async startTracking(taskPath) {
        try {
            await this.api.time.start(taskPath, undefined, { source: "tasknotes-quick-timer" });
        } catch (error) {
            console.warn("TaskNotes Quick Timer: TaskNotes could not start this session, opening one on disk", error);
        }
        if ((await this.readActiveStart(taskPath)) === null) await this.writeStart(taskPath);
        // Only a confirmed start changes status; stopping leaves it untouched.
        if (typeof (await this.readActiveStart(taskPath)) === "number") {
            await this.api.tasks.setStatus(taskPath, "doing", { source: "tasknotes-quick-timer" });
        }
    }

    /** Mirrors TaskNotes' own writer (`bfe`): stamp `endTime` on the open entry. */
    async writeStop(taskPath) {
        const file = this.app.vault.getAbstractFileByPath(taskPath);
        if (!(file instanceof TFile)) return;

        const now = new Date().toISOString();
        await this.app.fileManager.processFrontMatter(file, (frontmatter) => {
            const entries = frontmatter.timeEntries;
            if (!Array.isArray(entries)) return;
            for (let index = entries.length - 1; index >= 0; index--) {
                const entry = entries[index];
                if (entry?.startTime && !entry.endTime) {
                    entry.endTime = now;
                    break;
                }
            }
            frontmatter.dateModified = now;
        });
    }

    /** Mirrors TaskNotes' own writer (`kfe`): append a fresh open entry. */
    async writeStart(taskPath) {
        const file = this.app.vault.getAbstractFileByPath(taskPath);
        if (!(file instanceof TFile)) return;

        const now = new Date().toISOString();
        await this.app.fileManager.processFrontMatter(file, (frontmatter) => {
            if (!Array.isArray(frontmatter.timeEntries)) frontmatter.timeEntries = [];
            frontmatter.timeEntries.push({ startTime: now, description: "Work session" });
            frontmatter.dateModified = now;
        });
    }

    async toggle(button) {
        if (button.disabled || !this.api) return;
        const taskPath = button.dataset.taskPath;
        if (!taskPath) return;

        button.disabled = true;
        button.classList.add("is-busy");
        try {
            if (await this.isRunningOnDisk(taskPath)) await this.stopTracking(taskPath);
            else await this.startTracking(taskPath);
            await this.checkPathOnDisk(taskPath);
        } catch (error) {
            console.error("TaskNotes Quick Timer failed", error);
            new Notice("Could not toggle time tracking for this task.");
            this.requestSync();
        } finally {
            button.classList.remove("is-busy");
            button.disabled = false;
        }
    }

    /** Full snapshot of running sessions; serialized so rapid toggles cannot
     *  leave a stale map behind. Every session is confirmed against its file,
     *  because TaskNotes' cache can still list a session that already ended. */
    refreshActive() {
        this.refreshChain = (this.refreshChain ?? Promise.resolve())
            .then(() => this.syncActiveSessions())
            .catch((error) => console.error("TaskNotes Quick Timer could not read active sessions", error));
        return this.refreshChain;
    }

    /** Coalesces the bursts of events a single write produces. */
    requestSync() {
        if (this.syncTimer !== null) window.clearTimeout(this.syncTimer);
        this.syncTimer = window.setTimeout(() => {
            this.syncTimer = null;
            this.refreshActive();
        }, 150);
    }

    async syncActiveSessions() {
        if (!this.api) return;

        const sessions = await this.api.time.active();
        const starts = new Map();
        for (const session of sessions ?? []) {
            const onDisk = await this.readActiveStart(session.taskPath);
            if (onDisk === null) continue;
            const parsed = Date.parse(session?.entry?.startTime ?? "");
            starts.set(session.taskPath, onDisk ?? (Number.isFinite(parsed) ? parsed : Date.now()));
        }

        this.activeStarts = starts;
        this.activeSynced = true;
        this.refreshButtons();
    }

    refreshButtons() {
        document.querySelectorAll(`.${BUTTON_CLASS}`).forEach((button) => {
            const card = button.closest(CARD_SELECTOR);
            if (card) this.applyState(button, card);
        });
        this.syncTicker();
    }

    async readActiveStart(taskPath) {
        try {
            const content = await this.app.vault.adapter.read(taskPath);
            const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content)?.[1];
            if (frontmatter === undefined) return undefined;
            let entries = parseYaml(frontmatter)?.timeEntries;
            if (typeof entries === "string") entries = JSON.parse(entries);
            if (entries == null) return null;
            if (!Array.isArray(entries)) return undefined;
            for (let index = entries.length - 1; index >= 0; index--) {
                const entry = entries[index];
                if (!entry?.startTime || entry.endTime) continue;
                const start = Date.parse(entry.startTime);
                return Number.isFinite(start) ? start : undefined;
            }
            return null;
        } catch (error) {
            console.error("TaskNotes Quick Timer could not read task file", error);
            return undefined;
        }
    }

    scheduleFileCheck(taskPath) {
        if (!taskPath || this.fileChecks.has(taskPath)) return;
        const visible = [...document.querySelectorAll(`.${BUTTON_CLASS}`)]
            .some((button) => button.dataset.taskPath === taskPath);
        if (!visible && !this.activeStarts.has(taskPath)) return;
        const timer = window.setTimeout(() => {
            this.fileChecks.delete(taskPath);
            this.checkPathOnDisk(taskPath);
        }, 250);
        this.fileChecks.set(taskPath, timer);
    }

    async checkPathOnDisk(taskPath) {
        const start = await this.readActiveStart(taskPath);
        if (start === undefined) return;
        if (start === null) this.activeStarts.delete(taskPath);
        else this.activeStarts.set(taskPath, start);
        this.activeSynced = true;
        this.refreshButtons();
    }

    async verifyActiveFiles() {
        if (this.checkingActiveFiles) return;
        this.checkingActiveFiles = true;
        try {
            for (const taskPath of [...this.activeStarts.keys()]) {
                await this.checkPathOnDisk(taskPath);
            }
        } finally {
            this.checkingActiveFiles = false;
        }
    }

    syncTicker() {
        if (document.querySelector(`.${BUTTON_CLASS}.is-active`)) this.startTicker();
        else this.stopTicker();
    }

    /** Re-align to the wall-clock second so the readout never drifts. */
    startTicker() {
        if (this.ticker !== null) return;
        const step = () => {
            this.ticker = window.setTimeout(step, 1000 - (Date.now() % 1000) + 10);
            this.renderElapsed();
            if (Date.now() - this.lastActiveFileCheck >= 5000) {
                this.lastActiveFileCheck = Date.now();
                this.verifyActiveFiles();
            }
        };
        step();
    }

    stopTicker() {
        if (this.ticker === null) return;
        window.clearTimeout(this.ticker);
        this.ticker = null;
    }

    renderElapsed() {
        const now = Date.now();
        document.querySelectorAll(`.${BUTTON_CLASS}.is-active`).forEach((button) => {
            const start = this.activeStarts.get(button.dataset.taskPath);
            this.setElapsed(button, Number.isFinite(start) ? now - start : null);
        });
    }
};
