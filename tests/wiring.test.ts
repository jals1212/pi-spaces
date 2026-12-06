// The Pi extension itself (extensions/spaces.ts), loaded with a stand-in Pi: that its session_start reports the space
// to the terminal as an OSC 7501 child record and session_shutdown clears it, and that nothing goes to Herdr's
// socket or to `hc` (the extension speaks OSC 7501 only).
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { register } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { createSpace } from "../src/spaces.ts";

const HERDR_VARS = ["HERDR_ENV", "HERDR_PANE_ID", "HERDR_SOCKET_PATH", "HC_TERMINAL_ID"];
// Tests run in whatever pane they are started from: never report to a real Herdr or herdr-app.
for (const name of HERDR_VARS) delete process.env[name];

register(new URL("./fixture/pi-stubs/hooks.mjs", import.meta.url));
const extension = (await import("../extensions/spaces.ts")).default;

const saved = { ...process.env };
const realStdout = Object.getOwnPropertyDescriptor(process, "stdout")!;
let root: string;
/** The terminal of the session: a fake process.stdout that records its writes; no test writes to the real one. */
let terminal: { isTTY: boolean | undefined; writes: string[]; write: (chunk: string) => boolean };
beforeEach(() => {
	terminal = { isTTY: false, writes: [], write: (chunk) => (terminal.writes.push(chunk), true) };
	Object.defineProperty(process, "stdout", { value: terminal, configurable: true });
	// Only the test's own spaces folder, agent home and config: none of the user's.
	root = realpathSync(mkdtempSync(join(tmpdir(), "pi-spaces-wiring-")));
	for (const name of ["PI_SPACES_BASE_HOME", "PI_SPACES_CONFIG", "PI_SPACE", "PI_SPACE_HOME", "PI_SPACES_COMMAND"]) delete process.env[name];
	Object.assign(process.env, { HOME: root, XDG_CONFIG_HOME: join(root, ".config"), PI_SPACES_DIR: join(root, "spaces") });
	createSpace(join(root, "spaces"), "work", "npm:pi-spaces");
	process.env.PI_CODING_AGENT_DIR = join(root, "spaces", "work", "agent");
});
afterEach(() => {
	Object.defineProperty(process, "stdout", realStdout);
	for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
	Object.assign(process.env, saved);
});

type Handler = (event: unknown, ctx: unknown) => unknown;

/** A session of the extension with a stand-in Pi: start() and shutdown() run its handlers. */
function openSession() {
	const handlers: Record<string, Handler> = {};
	const statuses: (string | undefined)[] = [];
	extension({
		on: (name: string, fn: Handler) => (handlers[name] = fn),
		registerFlag: () => {},
		registerCommand: () => {},
	} as never);
	const ctx = { hasUI: true, ui: { setStatus: (_key: string, text: string | undefined) => statuses.push(text), notify: () => {} } };
	return {
		statuses,
		start: () => handlers.session_start({ reason: "startup" }, ctx),
		shutdown: () => handlers.session_shutdown({}, ctx),
	};
}

const SPACE_SET = "\x1b]7501;state=idle:id=space:app=pi-spaces:title=c3BhY2U=:msg=8J+qkCBwaS93b3Jr\x1b\\";
const SPACE_CLEAR = "\x1b]7501;state=clear:id=space\x1b\\";

test("on a TTY, the session start reports the space as an OSC 7501 child record, and the shutdown clears it", async () => {
	terminal.isTTY = true;
	const session = openSession();
	await session.start();
	assert.deepEqual(terminal.writes, [SPACE_SET]);
	await session.shutdown();
	assert.deepEqual(terminal.writes, [SPACE_SET, SPACE_CLEAR]);
	await session.shutdown();
	assert.deepEqual(terminal.writes, [SPACE_SET, SPACE_CLEAR], "a second shutdown clears nothing more");
});

test("off a TTY, no OSC 7501 is written", async () => {
	const session = openSession();
	await session.start();
	await session.shutdown();
	assert.deepEqual(terminal.writes, []);
});

test("a new session start replaces the record with the new space, and one shutdown clears it", async () => {
	terminal.isTTY = true;
	const session = openSession();
	await session.start();
	await session.start();
	assert.deepEqual(terminal.writes, [SPACE_SET, SPACE_SET]);
	await session.shutdown();
	assert.deepEqual(terminal.writes, [SPACE_SET, SPACE_SET, SPACE_CLEAR]);
});

test("with no space to show (the base home, started plainly), no OSC 7501 is written", async () => {
	terminal.isTTY = true;
	mkdirSync(join(root, "agent"));
	process.env.PI_CODING_AGENT_DIR = join(root, "agent");
	const session = openSession();
	await session.start();
	await session.shutdown();
	assert.deepEqual(terminal.writes, []);
});

test("in a Herdr pane and a herdr-app terminal, only OSC 7501 is written: nothing goes to Herdr's socket or to hc", async () => {
	terminal.isTTY = true;
	// Herdr's socket counts connections; `hc` first on PATH leaves a file when it runs.
	const socket = process.platform === "win32" ? `\\\\.\\pipe\\${basename(root)}` : join(root, "herdr.sock");
	let connections = 0;
	const server = createServer((conn) => (connections++, conn.end()));
	await new Promise<void>((resolve) => server.listen(socket, resolve));
	const bin = mkdtempSync(join(root, "bin-"));
	writeFileSync(join(bin, "hc"), `#!/bin/sh\ntouch '${join(bin, "ran")}'\n`);
	chmodSync(join(bin, "hc"), 0o755);
	Object.assign(process.env, { PATH: `${bin}:${process.env.PATH}`, HERDR_ENV: "1", HERDR_PANE_ID: "w1:p1", HERDR_SOCKET_PATH: socket, HC_TERMINAL_ID: "t7" });
	try {
		const session = openSession();
		await session.start();
		await session.shutdown();
		await new Promise((resolve) => setTimeout(resolve, 100));
		assert.deepEqual(terminal.writes, [SPACE_SET, SPACE_CLEAR]);
		assert.equal(connections, 0);
		assert.equal(existsSync(join(bin, "ran")), false);
	} finally {
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
});
