import type { QuickTimerSettings } from "./types";
import { formatElapsed } from "./utils";

export const BUTTON_CLASS = "tasknotes-quick-timer";
export const CARD_HAS_TIMER_CLASS = "tqt-has-timer";
export const CARD_HAS_DIRECT_TIMER_CLASS = "tqt-has-direct-timer";
export const ACTIVE_CARD_CLASS = "task-card--actively-tracked";
export const BODY_REPLACE_PRIORITY_CLASS = "tqt-replace-priority-dot";
export const BODY_HIDE_NATIVE_INDICATOR_CLASS = "tqt-hide-native-active-indicator";

export const CARD_SELECTOR = [
	".tasknotes-plugin .task-card--layout-inline[data-task-path]",
	".tasknotes-plugin .task-card-note-widget__card[data-task-path]",
].join(", ");

const SVG_NS = "http://www.w3.org/2000/svg";
const ELEMENT_NODE = 1;

export interface ButtonBinding {
	button: HTMLButtonElement;
	card: HTMLElement;
	timeValueEl: HTMLSpanElement;
	taskPath: string;
	active: boolean;
	lastText: string;
}

export interface DecoratorCallbacks {
	onToggle(taskPath: string): void;
	getStartTime(taskPath: string): number | undefined;
	isActiveSynced(): boolean;
	onCardDiscovered(taskPath: string, cardHasNativeActive: boolean): void;
	onStateDrift(): void;
	onActiveVisibilityChange(): void;
	onWindowActive(): void;
}

interface WindowContext {
	win: Window;
	doc: Document;
	observer: MutationObserver;
	clickListener: (event: MouseEvent) => void;
	pressGuardListener: (event: Event) => void;
	touchStartListener: (event: TouchEvent) => void;
	focusListener: () => void;
	visibilityListener: () => void;
	template: HTMLButtonElement;
	frameId: number | null;
	pendingRoots: Set<Element>;
	fullScanPending: boolean;
}

function isElementNode(value: unknown): value is Element {
	return (
		typeof value === "object" &&
		value !== null &&
		"nodeType" in value &&
		value.nodeType === ELEMENT_NODE
	);
}

function isHtmlElementNode(value: unknown): value is HTMLElement {
	return isElementNode(value) && "dataset" in value;
}

function isButtonElementNode(value: unknown): value is HTMLButtonElement {
	return isHtmlElementNode(value) && value.tagName === "BUTTON";
}

function isSpanElementNode(value: unknown): value is HTMLSpanElement {
	return isHtmlElementNode(value) && value.tagName === "SPAN";
}

function createButtonTemplate(doc: Document): HTMLButtonElement {
	const button = doc.createElement("button");
	button.type = "button";
	button.className = BUTTON_CLASS;
	button.dataset.tnNoDrag = "true";
	button.dataset.tooltipPosition = "top";
	button.draggable = false;

	const svg = doc.createElementNS(SVG_NS, "svg");
	svg.setAttribute("class", "tqt-glyph");
	svg.setAttribute("viewBox", "0 0 24 24");
	svg.setAttribute("fill", "none");
	svg.setAttribute("aria-hidden", "true");
	svg.setAttribute("focusable", "false");

	const ring = doc.createElementNS(SVG_NS, "circle");
	ring.setAttribute("class", "tqt-ring");
	ring.setAttribute("cx", "12");
	ring.setAttribute("cy", "12");
	ring.setAttribute("r", "9.75");
	ring.setAttribute("pathLength", "100");
	svg.appendChild(ring);

	const play = doc.createElementNS(SVG_NS, "path");
	play.setAttribute("class", "tqt-play");
	play.setAttribute("d", "M9.7 8.1 16.4 12 9.7 15.9Z");
	svg.appendChild(play);

	const stop = doc.createElementNS(SVG_NS, "rect");
	stop.setAttribute("class", "tqt-stop");
	stop.setAttribute("x", "8.2");
	stop.setAttribute("y", "8.2");
	stop.setAttribute("width", "7.6");
	stop.setAttribute("height", "7.6");
	stop.setAttribute("rx", "2.2");
	svg.appendChild(stop);

	button.appendChild(svg);

	const timeWrapper = doc.createElement("span");
	timeWrapper.className = "tqt-time";
	const timeValue = doc.createElement("span");
	timeValue.className = "tqt-time__value";
	timeWrapper.appendChild(timeValue);
	button.appendChild(timeWrapper);

	return button;
}

export class DomDecorator {
	private readonly callbacks: DecoratorCallbacks;
	private readonly windows = new Map<Window, WindowContext>();
	private readonly bindingsByPath = new Map<string, Set<ButtonBinding>>();
	private readonly bindingByCard = new WeakMap<HTMLElement, ButtonBinding>();
	private activeButtonCount = 0;
	private currentSettings: QuickTimerSettings;

	constructor(settings: QuickTimerSettings, callbacks: DecoratorCallbacks) {
		this.currentSettings = settings;
		this.callbacks = callbacks;
	}

	attachWindow(win: Window): void {
		if (this.windows.has(win)) {
			return;
		}

		const doc = win.document;
		const template = createButtonTemplate(doc);

		const findTimerButton = (target: EventTarget | null): HTMLButtonElement | null => {
			if (!isElementNode(target)) {
				return null;
			}
			const button = target.closest(`.${BUTTON_CLASS}`);
			return isButtonElementNode(button) ? button : null;
		};

		const clickListener = (event: MouseEvent): void => {
			const button = findTimerButton(event.target);
			if (!button) {
				return;
			}
			event.preventDefault();
			event.stopPropagation();
			const taskPath = button.dataset.taskPath;
			if (taskPath) {
				this.callbacks.onToggle(taskPath);
			}
		};

		// Capture-phase guard prevents CodeMirror inside Live Preview from receiving
		// pointerdown/mousedown and focusing the editor (which pops up the iOS keyboard),
		// while preserving normal single-tap click activation and keyboard Tab/Enter/Space.
		const pressGuardListener = (event: Event): void => {
			if (!findTimerButton(event.target)) {
				return;
			}
			event.preventDefault();
			event.stopPropagation();
		};

		// Stop touchstart propagation without preventDefault so vertical scroll and
		// synthetic click remain intact on iOS WebKit while shielding CodeMirror.
		const touchStartListener = (event: TouchEvent): void => {
			if (!findTimerButton(event.target)) {
				return;
			}
			event.stopPropagation();
		};

		const focusListener = (): void => {
			this.callbacks.onWindowActive();
		};

		const visibilityListener = (): void => {
			if (doc.visibilityState === "visible") {
				this.callbacks.onWindowActive();
			}
		};

		doc.addEventListener("pointerdown", pressGuardListener, true);
		doc.addEventListener("mousedown", pressGuardListener, true);
		doc.addEventListener("touchstart", touchStartListener, { capture: true, passive: true });
		doc.addEventListener("click", clickListener);
		win.addEventListener("focus", focusListener);
		doc.addEventListener("visibilitychange", visibilityListener);

		const ObserverCtor =
			(win as Window & typeof globalThis).MutationObserver ?? MutationObserver;

		const context: WindowContext = {
			win,
			doc,
			observer: new ObserverCtor((mutations: MutationRecord[]) => {
				this.handleMutations(context, mutations);
			}),
			clickListener,
			pressGuardListener,
			touchStartListener,
			focusListener,
			visibilityListener,
			template,
			frameId: null,
			pendingRoots: new Set(),
			fullScanPending: false,
		};

		this.windows.set(win, context);
		this.applyBodyClassesToDocument(doc, this.currentSettings);

		if (doc.body) {
			context.observer.observe(doc.body, { childList: true, subtree: true });
		}
		this.scheduleFullScan(context);
	}

	detachWindow(win: Window): void {
		const context = this.windows.get(win);
		if (!context) {
			return;
		}
		this.windows.delete(win);

		if (context.frameId !== null) {
			context.win.cancelAnimationFrame(context.frameId);
			context.frameId = null;
		}
		context.observer.disconnect();
		context.doc.removeEventListener("pointerdown", context.pressGuardListener, true);
		context.doc.removeEventListener("mousedown", context.pressGuardListener, true);
		context.doc.removeEventListener("touchstart", context.touchStartListener, true);
		context.doc.removeEventListener("click", context.clickListener);
		context.win.removeEventListener("focus", context.focusListener);
		context.doc.removeEventListener("visibilitychange", context.visibilityListener);
		context.doc.body?.classList.remove(
			BODY_REPLACE_PRIORITY_CLASS,
			BODY_HIDE_NATIVE_INDICATOR_CLASS,
		);
		context.doc
			.querySelectorAll(`.${CARD_HAS_TIMER_CLASS}, .${CARD_HAS_DIRECT_TIMER_CLASS}`)
			.forEach((node) => {
				node.classList.remove(CARD_HAS_TIMER_CLASS, CARD_HAS_DIRECT_TIMER_CLASS);
			});
		context.doc.querySelectorAll(`.${BUTTON_CLASS}`).forEach((node) => node.remove());
		this.pruneDisconnected();
	}

	destroy(): void {
		for (const win of [...this.windows.keys()]) {
			this.detachWindow(win);
		}
		this.bindingsByPath.clear();
		this.activeButtonCount = 0;
	}

	applySettings(settings: QuickTimerSettings): void {
		this.currentSettings = settings;
		for (const context of this.windows.values()) {
			this.applyBodyClassesToDocument(context.doc, settings);
		}
	}

	isAnyWindowVisible(): boolean {
		for (const context of this.windows.values()) {
			if (context.doc.visibilityState === "visible") {
				return true;
			}
		}
		return false;
	}

	hasMountedPath(taskPath: string): boolean {
		const set = this.bindingsByPath.get(taskPath);
		if (!set || set.size === 0) {
			return false;
		}
		for (const binding of set) {
			if (binding.button.isConnected) {
				return true;
			}
		}
		return false;
	}

	hasMountedButtons(): boolean {
		for (const set of this.bindingsByPath.values()) {
			for (const binding of set) {
				if (binding.button.isConnected) {
					return true;
				}
			}
		}
		return false;
	}

	hasActiveButtons(): boolean {
		return this.activeButtonCount > 0;
	}

	updatePath(taskPath: string, now: number): void {
		const set = this.bindingsByPath.get(taskPath);
		if (!set || set.size === 0) {
			return;
		}

		let visibilityChanged = false;
		for (const binding of [...set]) {
			if (!binding.button.isConnected) {
				this.removeBinding(binding);
				visibilityChanged = true;
				continue;
			}
			if (this.applyState(binding, now)) {
				visibilityChanged = true;
			}
		}

		if (visibilityChanged) {
			this.callbacks.onActiveVisibilityChange();
		}
	}

	refreshAll(now: number): void {
		let visibilityChanged = false;
		for (const set of [...this.bindingsByPath.values()]) {
			for (const binding of [...set]) {
				if (!binding.button.isConnected) {
					this.removeBinding(binding);
					visibilityChanged = true;
					continue;
				}
				if (this.applyState(binding, now)) {
					visibilityChanged = true;
				}
			}
		}

		if (visibilityChanged) {
			this.callbacks.onActiveVisibilityChange();
		}
	}

	updateElapsedForActive(now: number, activeStarts: ReadonlyMap<string, number>): void {
		let removedActive = false;
		for (const [taskPath, start] of activeStarts) {
			const set = this.bindingsByPath.get(taskPath);
			if (!set || set.size === 0) {
				continue;
			}
			const text = Number.isFinite(start) ? formatElapsed(now - start) : "";
			for (const binding of [...set]) {
				if (!binding.button.isConnected) {
					this.removeBinding(binding);
					removedActive = true;
					continue;
				}
				if (!binding.active) {
					continue;
				}
				this.setElapsedText(binding, text);
			}
		}
		if (removedActive) {
			this.callbacks.onActiveVisibilityChange();
		}
	}

	setBusy(taskPath: string, busy: boolean): void {
		const set = this.bindingsByPath.get(taskPath);
		if (!set) {
			return;
		}
		for (const binding of set) {
			if (!binding.button.isConnected) {
				continue;
			}
			binding.button.classList.toggle("is-busy", busy);
			binding.button.disabled = busy;
		}
	}

	private applyBodyClassesToDocument(doc: Document, settings: QuickTimerSettings): void {
		const body = doc.body;
		if (!body) {
			return;
		}
		body.classList.toggle(BODY_REPLACE_PRIORITY_CLASS, settings.replacePriorityDot);
		body.classList.toggle(BODY_HIDE_NATIVE_INDICATOR_CLASS, settings.hideNativeActiveIndicator);
	}

	private handleMutations(context: WindowContext, mutations: MutationRecord[]): void {
		let hasRelevantAddition = false;
		let hasRemoval = false;

		for (const mutation of mutations) {
			if (mutation.removedNodes.length > 0) {
				hasRemoval = true;
			}

			if (mutation.addedNodes.length === 0) {
				continue;
			}

			// If TaskNotes re-renders the interior of an existing card, re-check that card directly.
			if (isElementNode(mutation.target)) {
				const enclosingCard = mutation.target.closest(CARD_SELECTOR);
				if (enclosingCard) {
					context.pendingRoots.add(enclosingCard);
					hasRelevantAddition = true;
					continue;
				}
			}

			for (let index = 0; index < mutation.addedNodes.length; index++) {
				const node = mutation.addedNodes[index];
				if (!isElementNode(node)) {
					continue;
				}
				if (node.classList.contains(BUTTON_CLASS)) {
					continue;
				}
				// Fast skip: single leaf elements unrelated to TaskNotes cards (e.g., plain typing spans).
				if (
					node.firstElementChild === null &&
					!node.classList.contains("task-card") &&
					!node.classList.contains("task-card-note-widget__card")
				) {
					continue;
				}
				context.pendingRoots.add(node);
				hasRelevantAddition = true;
			}
		}

		if (hasRemoval) {
			this.pruneDisconnected();
		}

		if (hasRelevantAddition) {
			this.scheduleFlush(context);
		}
	}

	private scheduleFullScan(context: WindowContext): void {
		context.fullScanPending = true;
		context.pendingRoots.clear();
		this.scheduleFlush(context);
	}

	private scheduleFlush(context: WindowContext): void {
		if (context.frameId !== null) {
			return;
		}
		context.frameId = context.win.requestAnimationFrame(() => {
			context.frameId = null;
			this.flushContext(context);
		});
	}

	private flushContext(context: WindowContext): void {
		const now = Date.now();
		let drifted = false;
		let visibilityChanged = false;

		const inspectCard = (card: Element): void => {
			if (!isHtmlElementNode(card)) {
				return;
			}
			const result = this.decorateCard(context, card, now);
			if (result.drifted) {
				drifted = true;
			}
			if (result.visibilityChanged) {
				visibilityChanged = true;
			}
		};

		if (context.fullScanPending) {
			context.fullScanPending = false;
			context.pendingRoots.clear();
			context.doc.querySelectorAll(CARD_SELECTOR).forEach(inspectCard);
		} else {
			const roots = [...context.pendingRoots];
			context.pendingRoots.clear();
			for (const root of roots) {
				if (!root.isConnected) {
					continue;
				}
				if (root.matches(CARD_SELECTOR)) {
					inspectCard(root);
				}
				root.querySelectorAll(CARD_SELECTOR).forEach(inspectCard);
			}
		}

		if (drifted) {
			this.callbacks.onStateDrift();
		}
		if (visibilityChanged) {
			this.callbacks.onActiveVisibilityChange();
		}
	}

	private decorateCard(
		context: WindowContext,
		card: HTMLElement,
		now: number,
	): { drifted: boolean; visibilityChanged: boolean } {
		const taskPath = card.dataset.taskPath;
		if (!taskPath) {
			return { drifted: false, visibilityChanged: false };
		}

		let binding = this.bindingByCard.get(card);
		let isNewCard = false;

		if (!binding || !binding.button.isConnected) {
			const existingButton = card.querySelector(`.${BUTTON_CLASS}`);
			if (isButtonElementNode(existingButton)) {
				const existingValue = existingButton.querySelector(".tqt-time__value");
				if (isSpanElementNode(existingValue)) {
					binding = {
						button: existingButton,
						card,
						timeValueEl: existingValue,
						taskPath,
						active: existingButton.classList.contains("is-active"),
						lastText: existingValue.textContent ?? "",
					};
					this.registerBinding(binding);
				}
			}
		}

		if (!binding) {
			const isNoteCard = card.classList.contains("task-card-note-widget__card");
			const anchor = isNoteCard
				? card.querySelector(".task-card__status-dot") ??
					card.querySelector(".task-card__priority-dot")
				: card.querySelector(".task-card__priority-dot") ??
					card.querySelector(".task-card__status-dot");
			const content = card.querySelector(".task-card__content");
			if (!anchor && !content) {
				return { drifted: false, visibilityChanged: false };
			}

			const button = context.template.cloneNode(true) as HTMLButtonElement;
			const timeValueEl = button.querySelector(".tqt-time__value") as HTMLSpanElement;

			if (anchor) {
				anchor.after(button);
			} else if (content) {
				content.before(button);
			}

			binding = {
				button,
				card,
				timeValueEl,
				taskPath,
				active: false,
				lastText: "",
			};
			this.registerBinding(binding);
			isNewCard = true;
		} else if (binding.taskPath !== taskPath) {
			this.rekeyBinding(binding, taskPath);
			isNewCard = true;
		}

		binding.button.dataset.taskPath = taskPath;
		this.syncHostClasses(binding.card, binding.button);
		const cardHasNativeActive = card.classList.contains(ACTIVE_CARD_CLASS);
		if (isNewCard) {
			this.callbacks.onCardDiscovered(taskPath, cardHasNativeActive);
		}

		const visibilityChanged = this.applyState(binding, now);
		const drifted =
			this.callbacks.isActiveSynced() &&
			this.callbacks.getStartTime(taskPath) === undefined &&
			cardHasNativeActive;

		return { drifted, visibilityChanged };
	}

	private applyState(binding: ButtonBinding, now: number): boolean {
		const start = this.callbacks.getStartTime(binding.taskPath);
		const active = this.callbacks.isActiveSynced()
			? start !== undefined
			: start !== undefined || binding.card.classList.contains(ACTIVE_CARD_CLASS);

		const activeChanged = binding.active !== active;
		if (activeChanged) {
			binding.active = active;
			this.activeButtonCount = Math.max(0, this.activeButtonCount + (active ? 1 : -1));
			const label = active ? "Stop time tracking" : "Start time tracking";
			binding.button.classList.toggle("is-active", active);
			binding.button.setAttribute("aria-pressed", String(active));
			binding.button.setAttribute("aria-label", label);
		} else if (!binding.button.hasAttribute("aria-label")) {
			const label = active ? "Stop time tracking" : "Start time tracking";
			binding.button.setAttribute("aria-pressed", String(active));
			binding.button.setAttribute("aria-label", label);
		}

		const text =
			active && start !== undefined && Number.isFinite(start) ? formatElapsed(now - start) : "";
		this.setElapsedText(binding, text);

		return activeChanged;
	}

	private syncHostClasses(card: HTMLElement, button: HTMLButtonElement): void {
		card.classList.add(CARD_HAS_TIMER_CLASS);
		const parent = button.parentElement;
		const isDirectMainRowChild = Boolean(parent?.classList.contains("task-card__main-row"));
		card.classList.toggle(CARD_HAS_DIRECT_TIMER_CLASS, isDirectMainRowChild);
		if (parent?.classList.contains("task-card__inline-controls")) {
			parent.classList.add(CARD_HAS_TIMER_CLASS);
		}
	}

	private setElapsedText(binding: ButtonBinding, text: string): void {
		if (binding.lastText === text) {
			return;
		}
		binding.lastText = text;
		binding.timeValueEl.textContent = text;
		binding.button.classList.toggle("has-time", text !== "");
	}

	private registerBinding(binding: ButtonBinding): void {
		this.bindingByCard.set(binding.card, binding);
		let set = this.bindingsByPath.get(binding.taskPath);
		if (!set) {
			set = new Set();
			this.bindingsByPath.set(binding.taskPath, set);
		}
		set.add(binding);
		if (binding.active) {
			this.activeButtonCount += 1;
		}
	}

	private rekeyBinding(binding: ButtonBinding, nextPath: string): void {
		const previous = this.bindingsByPath.get(binding.taskPath);
		if (previous) {
			previous.delete(binding);
			if (previous.size === 0) {
				this.bindingsByPath.delete(binding.taskPath);
			}
		}
		binding.taskPath = nextPath;
		let next = this.bindingsByPath.get(nextPath);
		if (!next) {
			next = new Set();
			this.bindingsByPath.set(nextPath, next);
		}
		next.add(binding);
	}

	private removeBinding(binding: ButtonBinding): void {
		const set = this.bindingsByPath.get(binding.taskPath);
		if (set) {
			set.delete(binding);
			if (set.size === 0) {
				this.bindingsByPath.delete(binding.taskPath);
			}
		}
		if (binding.active) {
			binding.active = false;
			this.activeButtonCount = Math.max(0, this.activeButtonCount - 1);
		}
	}

	private pruneDisconnected(): void {
		let activeRemoved = false;
		for (const set of [...this.bindingsByPath.values()]) {
			for (const binding of [...set]) {
				if (!binding.button.isConnected) {
					if (binding.active) {
						activeRemoved = true;
					}
					this.removeBinding(binding);
				}
			}
		}
		if (activeRemoved) {
			this.callbacks.onActiveVisibilityChange();
		}
	}
}
