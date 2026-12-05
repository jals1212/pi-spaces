// pi-spaces: named Pi agent homes. Adds /space and shows the active space in the status line.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type ExtensionAPI, getAgentDir } from "@earendil-works/pi-coding-agent";
import { completeSpaceArgs, runSpaceCommand, statusText } from "../src/command.ts";
import { activeProfile } from "../src/config.ts";
import { addSpaceSection, exportSpaceInfo, spaceInfo } from "../src/context.ts";
import { herdrAppTerminal, keepHcLabel, herdrPane, herdrSend, startHerdrToken } from "../src/herdr.ts";
import { programStatusClear, programStatusSet } from "../src/program-status.ts";
import { planStartup, relaunchCommand, runNow, scheduleRelaunch } from "../src/relaunch.ts";
import { findOwnDeclaration, spacesDir } from "../src/spaces.ts";

const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const packageName: string = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8")).name;

export default function (pi: ExtensionAPI) {
	// The profile of the config file that describes this Pi's base home, if any. A file that cannot be used never
	// stops Pi: it is reported once, at session start, and Pi behaves as with no file.
	const { profile, warning } = activeProfile(process.env, homedir(), getAgentDir());
	let warned = false;
	const dir = spacesDir(process.env, homedir(), profile?.dir);

	// `pi --space <name>` is handled here, before the terminal UI starts and before any prompt runs:
	// Pi runs again in the space with every other argument, and this process exits with its code.
	const plan = planStartup({ proc: process, dir, currentHome: getAgentDir(), env: process.env, spaceEnv: profile?.spaceEnv });
	if (plan.kind === "error") {
		process.stderr.write(`pi-spaces: ${plan.message}\n`);
		process.exit(1);
	}
	if (plan.kind === "relaunch") process.exit(runNow(plan.command, plan.env));

	// Where this Pi runs: exported for tools and the programs they start, and told to the model before each run.
	const info = spaceInfo(dir, getAgentDir(), process.env);
	exportSpaceInfo(process.env, info);
	pi.on("before_agent_start", (event) => addSpaceSection(event.systemPromptOptions, info));

	pi.registerFlag("space", { description: "Start Pi in this space (see /space list)", type: "string" });

	// In a Herdr pane, the status line text is also the pane's `$space` sidebar token; in a herdr-app terminal, its
	// `space` label (see src/herdr.ts). Both environments present: both are served. Read at each session start, so a
	// moved pane or terminal gets its own.
	let herdr: { key: string; token: ReturnType<typeof startHerdrToken> } | undefined;
	// A label has no TTL: it is kept once per terminal and value (set again when `hc events` shows it gone), and
	// removed from a terminal the session leaves.
	let label: { terminal: string; value: string; keeper: ReturnType<typeof keepHcLabel> } | undefined;
	const stopToken = async () => {
		const left = herdr;
		herdr = undefined;
		await left?.token.stop();
	};
	const removeLabel = async () => {
		const left = label;
		label = undefined;
		await left?.keeper.stop(); // the removal never overtakes a set
	};
	// The same text is also an OSC 7501 child record (`space`) in the terminal Pi runs in, whichever terminal that
	// is (see src/program-status.ts): reported at each session start, cleared when the session ends. The stream is
	// read when it is used, and only a TTY gets it.
	let reported = false;
	const clearRecord = () => {
		if (reported) programStatusClear("space", process.stdout);
		reported = false;
	};
	const publish = async (status: string | undefined) => {
		if (status === undefined) clearRecord();
		else reported = programStatusSet({ state: "idle", id: "space", app: "pi-spaces", title: "space", msg: status }, process.stdout) || reported;

		const pane = status === undefined ? null : herdrPane(process.env);
		const key = pane && JSON.stringify([pane.pane, pane.socket, status]);
		if (herdr && herdr.key !== key) await stopToken();
		if (pane && key && !herdr) herdr = { key, token: startHerdrToken(status as string, { send: herdrSend(pane) }) };

		const terminal = status === undefined ? null : herdrAppTerminal(process.env);
		if (label && (label.terminal !== terminal || label.value !== status)) await removeLabel();
		if (terminal && status !== undefined && !label) label = { terminal, value: status, keeper: keepHcLabel(terminal, status) };
	};

	pi.on("session_start", async (_event, ctx) => {
		// Without a matching profile this Pi is plain pi, as pi-space names it.
		const status = statusText(dir, getAgentDir(), profile?.name ?? "pi");
		ctx.ui.setStatus("space", status);
		await publish(status);
		if (warning !== undefined && !warned) {
			warned = true;
			if (ctx.hasUI) ctx.ui.notify(`pi-spaces: ${warning}`, "warning");
			else process.stderr.write(`pi-spaces: ${warning}\n`);
		}
	});

	pi.on("session_shutdown", async () => {
		// The sidebar token and label go with the session (the token's TTL would end it anyway), both at once.
		await Promise.all([stopToken(), removeLabel()]);
		clearRecord();
	});

	pi.registerCommand("space", {
		description: "Pick a Pi space to switch to, or list, create, remove and rename spaces (separate agent homes), or pin this one to the repository",
		getArgumentCompletions: (prefix) => completeSpaceArgs(prefix, dir),
		handler: async (args, ctx) => {
			// Without a UI (print and JSON modes) notifications go nowhere, so they go to stderr;
			// stdout stays free for Pi's own output.
			const notify = ctx.hasUI
				? ctx.ui.notify.bind(ctx.ui)
				: (message: string) => void process.stderr.write(`${message}\n`);
			await runSpaceCommand(args, {
				ctx: { mode: ctx.mode, hasUI: ctx.hasUI, shutdown: () => ctx.shutdown(), ui: { notify, confirm: (t, m) => ctx.ui.confirm(t, m), select: (t, o) => ctx.ui.select(t, o) } },
				dir,
				currentHome: getAgentDir,
				env: process.env,
				profile,
				declaration: () => findOwnDeclaration(getAgentDir(), packageName, packageRoot),
				command: () => relaunchCommand(),
				relaunch: scheduleRelaunch,
				cwd: () => ctx.cwd,
				userHome: homedir(),
			});
		},
	});
}
