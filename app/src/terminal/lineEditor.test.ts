import { describe, expect, it } from "vitest";
import { LineEditor, type EditorEvent } from "./lineEditor";

const lines = (evs: EditorEvent[]) => evs.filter((e) => e.kind === "line").map((e) => (e as { text: string }).text);

describe("LineEditor", () => {
  it("enters typed lines", () => {
    const ed = new LineEditor();
    expect(lines(ed.feed("show version\r"))).toEqual(["show version"]);
    expect(ed.line).toBe("");
  });

  it("edits at the cursor", () => {
    const ed = new LineEditor();
    ed.feed("shw");
    ed.feed("\x1b[D"); // left
    ed.feed("o");
    expect(ed.line).toBe("show");
    ed.feed("\x1b[F\x7f"); // End, backspace
    expect(ed.line).toBe("sho");
    ed.feed("\x01\x1b[3~"); // Home, Delete
    expect(ed.line).toBe("ho");
  });

  it("types ? unless ? is the help key, which keeps the line", () => {
    const ed = new LineEditor();
    ed.feed("ping ?");
    expect(ed.line).toBe("ping ?");
    const vyos = new LineEditor();
    vyos.helpKey = true;
    const evs = vyos.feed("show ip\x1b[D?");
    expect(evs.at(-1)).toEqual({ kind: "help", text: "show i", redraw: "show ip\x1b[1D" });
    expect(vyos.line).toBe("show ip");
  });

  it("splits a pasted block into lines, in order", () => {
    const ed = new LineEditor();
    const evs = ed.feed("configure\r\nset system host-name R9\ncommit\r");
    expect(lines(evs)).toEqual(["configure", "set system host-name R9", "commit"]);
  });

  it("recalls history with up and down, keeping the draft", () => {
    const ed = new LineEditor();
    ed.feed("one\rtwo\r");
    ed.feed("dra");
    ed.feed("\x1b[A");
    expect(ed.line).toBe("two");
    ed.feed("\x1b[A\x1b[A");
    expect(ed.line).toBe("one");
    ed.feed("\x1b[B\x1b[B");
    expect(ed.line).toBe("dra");
  });

  it("abandons the line on Ctrl+C and clears it on Ctrl+U", () => {
    const ed = new LineEditor();
    ed.feed("abc");
    expect(ed.feed("\x03")).toContainEqual({ kind: "interrupt" });
    expect(ed.line).toBe("");
    ed.feed("abc\x1b[D\x15");
    expect(ed.line).toBe("c");
  });
});
