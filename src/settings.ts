import {
	PluginSettingTab,
	Setting,
	type App,
	type SettingDefinitionItem,
} from "obsidian";
import type TaskNotesQuickTimerPlugin from "./main";
import { DEFAULT_SETTINGS, type QuickTimerSettings } from "./types";

type SettingKey = keyof QuickTimerSettings;

export class QuickTimerSettingTab extends PluginSettingTab {
	private readonly plugin: TaskNotesQuickTimerPlugin;

	constructor(app: App, plugin: TaskNotesQuickTimerPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	/**
	 * Declarative settings definitions for Obsidian 1.13+ (enables native Settings Search).
	 */
	getSettingDefinitions(): SettingDefinitionItem[] {
		const connectionInfo = this.plugin.getConnectionInfo();
		const statuses = connectionInfo.availableStatuses;
		const statusDesc =
			connectionInfo.status === "connected"
				? `Connected. Tracking field: ${connectionInfo.fieldNames.timeEntries}.`
				: connectionInfo.message;

		const connectionItem: SettingDefinitionItem =
			connectionInfo.status === "connected"
				? {
						id: "tasknotes-connection",
						name: "TaskNotes connection",
						desc: statusDesc,
						searchable: false,
					}
				: {
						id: "tasknotes-connection",
						name: "Reconnect to TaskNotes",
						desc: statusDesc,
						searchable: false,
						action: () => {
							void this.plugin.reconnectTaskNotes().then(() => {
								this.update();
							});
						},
					};

		const statusTargetItem: SettingDefinitionItem =
			statuses.length > 0
				? {
						id: "status-on-start",
						name: "Status to set on start",
						desc: "Task status value applied after a timer starts.",
						visible: () => this.plugin.settings.changeStatusOnStart,
						control: {
							type: "dropdown",
							key: "statusOnStart",
							defaultValue: DEFAULT_SETTINGS.statusOnStart,
							options: this.buildStatusOptions(statuses),
						},
					}
				: {
						id: "status-on-start",
						name: "Status to set on start",
						desc: "Task status value applied after a timer starts.",
						visible: () => this.plugin.settings.changeStatusOnStart,
						control: {
							type: "text",
							key: "statusOnStart",
							defaultValue: DEFAULT_SETTINGS.statusOnStart,
							placeholder: "In-progress",
						},
					};

		return [
			connectionItem,
			{
				type: "group",
				id: "behavior",
				heading: "Behavior",
				items: [
					{
						name: "Change status on start",
						desc: "Automatically update a task's status when you start time tracking. Stopping leaves the status unchanged.",
						control: {
							type: "toggle",
							key: "changeStatusOnStart",
							defaultValue: DEFAULT_SETTINGS.changeStatusOnStart,
						},
					},
					statusTargetItem,
					{
						name: "Cross-device sync fallback",
						desc: "Reconcile active sessions directly from task files to stay accurate with external sync tools such as LiveSync.",
						control: {
							type: "toggle",
							key: "crossDeviceSyncFallback",
							defaultValue: DEFAULT_SETTINGS.crossDeviceSyncFallback,
						},
					},
				],
			},
			{
				type: "group",
				id: "appearance",
				heading: "Appearance",
				items: [
					{
						name: "Replace priority dot",
						desc: "Hide the TaskNotes priority dot on cards with a quick timer button and inherit the task's priority color.",
						control: {
							type: "toggle",
							key: "replacePriorityDot",
							defaultValue: DEFAULT_SETTINGS.replacePriorityDot,
						},
					},
					{
						name: "Hide native active indicator",
						desc: "Hide the default TaskNotes active-tracking border on cards that already display the quick timer.",
						control: {
							type: "toggle",
							key: "hideNativeActiveIndicator",
							defaultValue: DEFAULT_SETTINGS.hideNativeActiveIndicator,
						},
					},
				],
			},
		];
	}

	getControlValue(key: string): unknown {
		return this.plugin.settings[key as SettingKey];
	}

	async setControlValue(key: string, value: unknown): Promise<void> {
		switch (key as SettingKey) {
			case "changeStatusOnStart":
				this.plugin.settings.changeStatusOnStart = Boolean(value);
				await this.plugin.saveSettings();
				this.update();
				return;
			case "statusOnStart":
				this.plugin.settings.statusOnStart = typeof value === "string" ? value.trim() : "";
				await this.plugin.saveSettings();
				return;
			case "crossDeviceSyncFallback":
				this.plugin.settings.crossDeviceSyncFallback = Boolean(value);
				await this.plugin.saveSettings();
				return;
			case "replacePriorityDot":
				this.plugin.settings.replacePriorityDot = Boolean(value);
				await this.plugin.saveSettings();
				return;
			case "hideNativeActiveIndicator":
				this.plugin.settings.hideNativeActiveIndicator = Boolean(value);
				await this.plugin.saveSettings();
				return;
		}
	}

	/**
	 * Imperative fallback for Obsidian versions earlier than 1.13.0.
	 */
	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		const connectionInfo = this.plugin.getConnectionInfo();

		const statusSetting = new Setting(containerEl)
			.setName("TaskNotes connection")
			.setDesc(
				connectionInfo.status === "connected"
					? `Connected. Tracking field: ${connectionInfo.fieldNames.timeEntries}.`
					: connectionInfo.message,
			);

		if (connectionInfo.status !== "connected") {
			statusSetting.addButton((button) => {
				button
					.setButtonText("Reconnect")
					.setCta()
					.onClick(async () => {
						await this.plugin.reconnectTaskNotes();
						this.display();
					});
			});
		}

		new Setting(containerEl).setName("Behavior").setHeading();

		new Setting(containerEl)
			.setName("Change status on start")
			.setDesc(
				"Automatically update a task's status when you start time tracking. Stopping leaves the status unchanged.",
			)
			.addToggle((toggle) => {
				toggle
					.setValue(this.plugin.settings.changeStatusOnStart)
					.onChange(async (value) => {
						this.plugin.settings.changeStatusOnStart = value;
						await this.plugin.saveSettings();
						this.display();
					});
			});

		if (this.plugin.settings.changeStatusOnStart) {
			const statuses = connectionInfo.availableStatuses;
			const targetSetting = new Setting(containerEl)
				.setName("Status to set on start")
				.setDesc("Task status value applied after a timer starts.");

			if (statuses.length > 0) {
				targetSetting.addDropdown((dropdown) => {
					dropdown.addOptions(this.buildStatusOptions(statuses));
					dropdown
						.setValue(this.plugin.settings.statusOnStart)
						.onChange(async (value) => {
							this.plugin.settings.statusOnStart = value;
							await this.plugin.saveSettings();
						});
				});
			} else {
				targetSetting.addText((text) => {
					text
						.setPlaceholder("In-progress")
						.setValue(this.plugin.settings.statusOnStart)
						.onChange(async (value) => {
							this.plugin.settings.statusOnStart = value.trim();
							await this.plugin.saveSettings();
						});
				});
			}
		}

		new Setting(containerEl)
			.setName("Cross-device sync fallback")
			.setDesc(
				"Reconcile active sessions directly from task files to stay accurate with external sync tools such as LiveSync.",
			)
			.addToggle((toggle) => {
				toggle
					.setValue(this.plugin.settings.crossDeviceSyncFallback)
					.onChange(async (value) => {
						this.plugin.settings.crossDeviceSyncFallback = value;
						await this.plugin.saveSettings();
					});
			});

		new Setting(containerEl).setName("Appearance").setHeading();

		new Setting(containerEl)
			.setName("Replace priority dot")
			.setDesc(
				"Hide the TaskNotes priority dot on cards with a quick timer button and inherit the task's priority color.",
			)
			.addToggle((toggle) => {
				toggle
					.setValue(this.plugin.settings.replacePriorityDot)
					.onChange(async (value) => {
						this.plugin.settings.replacePriorityDot = value;
						await this.plugin.saveSettings();
					});
			});

		new Setting(containerEl)
			.setName("Hide native active indicator")
			.setDesc(
				"Hide the default TaskNotes active-tracking border on cards that already display the quick timer.",
			)
			.addToggle((toggle) => {
				toggle
					.setValue(this.plugin.settings.hideNativeActiveIndicator)
					.onChange(async (value) => {
						this.plugin.settings.hideNativeActiveIndicator = value;
						await this.plugin.saveSettings();
					});
			});
	}

	private buildStatusOptions(statuses: { value: string; label: string }[]): Record<string, string> {
		const options: Record<string, string> = {
			"": "Select a status...",
		};
		for (const status of statuses) {
			options[status.value] = status.label;
		}
		const current = this.plugin.settings.statusOnStart;
		if (current !== "" && !(current in options)) {
			options[current] = current;
		}
		return options;
	}
}
