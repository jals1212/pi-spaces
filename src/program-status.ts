// Program Status Protocol, OSC 7501 (draft rev 0.4, https://www.superlogical.com/rex/docs/build/program-status.md):
// a program tells the terminal what it is doing, as a record the terminal keeps by `id`. Terminal-agnostic: a
// terminal ignores an OSC it does not know, so a report is written to any TTY, with no detection of the terminal.
// Display only; this module is generic (the encoder and the emitter), whatever record a program reports.

/** The states a report may carry (`clear` removes the record addressed by `id`, and the ones beneath it). */
export type ProgramState = "idle" | "working" | "done" | "blocked" | "error" | "clear";

export type ProgramStatus = {
	state: ProgramState;
	/** A path of 1 to 8 segments, `/` apart, each `[A-Za-z0-9_.+-]{1,32}`, 128 bytes in all. Absent: the root record. */
	id?: string;
	/** `[A-Za-z0-9_.+-]{1,32}`: the program's stable identifier. */
	app?: string;
	/** A short label; control characters are removed and it is cut to 192 bytes. */
	title?: string;
	/** One line; control characters are removed and it is cut to 2048 bytes. */
	msg?: string;
};

/** The stream a report goes to: Node's process.stdout is one. */
export type StatusStream = { isTTY?: boolean; write(chunk: string): unknown };

const STATES = new Set<string>(["idle", "working", "done", "blocked", "error", "clear"]);
const SEGMENT = /^[A-Za-z0-9_.+-]{1,32}$/;
const MAX_MSG = 2048;
const MAX_TITLE = 192;
const MAX_REPORT = 4096;
// U+0000-U+001F, U+007F, U+0080-U+009F
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;

function validId(id: string) {
	const segments = id.split("/");
	return Buffer.byteLength(id) <= 128 && segments.length <= 8 && segments.every((segment) => SEGMENT.test(segment));
}

/** `text` without control characters, cut to at most `max` UTF-8 bytes (whole characters), as base64; "" when nothing is left. */
function text(value: string, max: number) {
	let out = "";
	let bytes = 0;
	for (const char of value.replace(CONTROL, "")) {
		bytes += Buffer.byteLength(char);
		if (bytes > max) break;
		out += char;
	}
	return Buffer.from(out, "utf8").toString("base64");
}

/**
 * The report for `status`: `ESC ] 7501 ; state=…:id=…:app=…:title=…:msg=… ESC \`, or null when it cannot be one that
 * a terminal accepts (an unknown state, an `id` or `app` outside the grammar, a report over 4096 bytes). A report
 * replaces its record whole, so each one repeats every key it should keep.
 */
export function programStatusReport({ state, id, app, title, msg }: ProgramStatus): string | null {
	if (!STATES.has(state)) return null;
	if (id !== undefined && !validId(id)) return null;
	if (app !== undefined && !SEGMENT.test(app)) return null;
	const pairs = [`state=${state}`];
	if (id !== undefined) pairs.push(`id=${id}`);
	if (app !== undefined) pairs.push(`app=${app}`);
	const encodedTitle = title === undefined ? "" : text(title, MAX_TITLE);
	if (encodedTitle) pairs.push(`title=${encodedTitle}`);
	const encodedMsg = msg === undefined ? "" : text(msg, MAX_MSG);
	if (encodedMsg) pairs.push(`msg=${encodedMsg}`);
	const report = `\x1b]7501;${pairs.join(":")}\x1b\\`;
	return Buffer.byteLength(report) <= MAX_REPORT ? report : null;
}

/** Writes the report in one write, only to a TTY. Resolves whether it was written: a failure never throws. */
function emit(report: string | null, stream: StatusStream) {
	if (report === null || !stream.isTTY) return false;
	try {
		stream.write(report);
		return true;
	} catch {
		return false;
	}
}

/** Reports `status` to the terminal behind `stream` (process.stdout by default), when it is a TTY. */
export function programStatusSet(status: ProgramStatus, stream: StatusStream = process.stdout) {
	return emit(programStatusReport(status), stream);
}

/** Removes the record `id` (and the ones beneath it) from the terminal behind `stream`, when it is a TTY. */
export function programStatusClear(id: string, stream: StatusStream = process.stdout) {
	return emit(programStatusReport({ state: "clear", id }), stream);
}
