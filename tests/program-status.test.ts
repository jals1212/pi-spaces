import assert from "node:assert/strict";
import { test } from "node:test";
import { programStatusClear, programStatusReport, programStatusSet } from "../src/program-status.ts";

const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64");
const osc = (body: string) => `\x1b]7501;${body}\x1b\\`;

/** A stream that records each write; `isTTY` is what the emitter checks. */
function fakeStream(isTTY: boolean | undefined) {
	const writes: string[] = [];
	return { isTTY, writes, write: (chunk: string) => (writes.push(chunk), true) };
}

test("programStatusReport is OSC 7501 with every key, text as base64 of UTF-8, ended by ESC \\", () => {
	assert.equal(
		programStatusReport({ state: "idle", id: "space", app: "pi-spaces", title: "space", msg: "🪐 pi/work" }),
		osc("state=idle:id=space:app=pi-spaces:title=c3BhY2U=:msg=8J+qkCBwaS93b3Jr"),
	);
	assert.equal(programStatusReport({ state: "working" }), osc("state=working"));
});

test("programStatusReport takes control characters out of title and msg, and leaves out what is then empty", () => {
	const dirty = "a\x00b\x1bc\nd\te\x7ff\x80g\x9fh\r";
	assert.equal(programStatusReport({ state: "idle", title: dirty, msg: dirty }), osc(`state=idle:title=${b64("abcdefgh")}:msg=${b64("abcdefgh")}`));
	assert.equal(programStatusReport({ state: "idle", title: "\x1b\x07", msg: "" }), osc("state=idle"));
});

test("programStatusReport cuts msg at 2048 bytes and title at 192, never inside a character", () => {
	const msg = programStatusReport({ state: "idle", msg: "x".repeat(5000) }) as string;
	assert.equal(msg, osc(`state=idle:msg=${b64("x".repeat(2048))}`));
	const title = programStatusReport({ state: "idle", title: "y".repeat(500) }) as string;
	assert.equal(title, osc(`state=idle:title=${b64("y".repeat(192))}`));
	// "🪐" is 4 bytes: 193 bytes would split the 49th, so 48 whole ones (192 bytes) stay.
	const emoji = programStatusReport({ state: "idle", title: "🪐".repeat(100) }) as string;
	assert.equal(emoji, osc(`state=idle:title=${b64("🪐".repeat(48))}`));
	// Encoded sizes stay within the limits and the whole report within 4096 bytes.
	const full = programStatusReport({ state: "idle", id: "a/b/c", app: "pi-spaces", title: "🪐".repeat(100), msg: "🪐".repeat(1000) }) as string;
	assert.ok(Buffer.byteLength(full) <= 4096, String(Buffer.byteLength(full)));
	assert.ok(/msg=([^:\x1b]*)/.exec(full)![1].length <= 2732);
	assert.ok(/title=([^:\x1b]*)/.exec(full)![1].length <= 256);
});

test("programStatusReport refuses an id or app that does not match the grammar, a state it does not know", () => {
	for (const id of ["", "a b", "a:b", "a;b", "a//b", "/a", "a/", "é", "x".repeat(33), "a/b/c/d/e/f/g/h/i", Array(5).fill("x".repeat(32)).join("/")]) {
		assert.equal(programStatusReport({ state: "idle", id }), null, `id ${JSON.stringify(id)}`);
	}
	for (const app of ["", "a b", "a:b", "x".repeat(33), "é"]) assert.equal(programStatusReport({ state: "idle", app }), null, `app ${JSON.stringify(app)}`);
	assert.equal(programStatusReport({ state: "busy" as never }), null);
	assert.equal(programStatusReport({ state: "idle", id: "a/b/c/d/e/f/g/h" }), osc("state=idle:id=a/b/c/d/e/f/g/h"));
	assert.equal(programStatusReport({ state: "idle", id: "A_b.c+d-1", app: "x".repeat(32) }), osc(`state=idle:id=A_b.c+d-1:app=${"x".repeat(32)}`));
});

test("a clear report carries the id alone", () => {
	assert.equal(programStatusReport({ state: "clear", id: "space" }), osc("state=clear:id=space"));
});

test("programStatusSet writes the whole report in one write when the stream is a TTY", () => {
	const stream = fakeStream(true);
	assert.equal(programStatusSet({ state: "idle", id: "space", app: "pi-spaces", title: "space", msg: "🪐 pi/work" }, stream), true);
	assert.deepEqual(stream.writes, ["\x1b]7501;state=idle:id=space:app=pi-spaces:title=c3BhY2U=:msg=8J+qkCBwaS93b3Jr\x1b\\"]);
});

test("programStatusClear writes the clear report in one write when the stream is a TTY", () => {
	const stream = fakeStream(true);
	assert.equal(programStatusClear("space", stream), true);
	assert.deepEqual(stream.writes, ["\x1b]7501;state=clear:id=space\x1b\\"]);
});

test("nothing is written when the stream is not a TTY", () => {
	for (const isTTY of [false, undefined]) {
		const stream = fakeStream(isTTY);
		assert.equal(programStatusSet({ state: "idle", id: "space" }, stream), false);
		assert.equal(programStatusClear("space", stream), false);
		assert.deepEqual(stream.writes, []);
	}
});

test("a report that is refused is not written, and a stream that throws never throws out", () => {
	const stream = fakeStream(true);
	assert.equal(programStatusSet({ state: "idle", id: "bad id" }, stream), false);
	assert.deepEqual(stream.writes, []);
	const broken = { isTTY: true, write: () => { throw new Error("EPIPE"); } };
	assert.equal(programStatusSet({ state: "idle", id: "space" }, broken), false);
	assert.equal(programStatusClear("space", broken), false);
	assert.equal(programStatusClear("bad id", stream), false);
	assert.deepEqual(stream.writes, []);
});
