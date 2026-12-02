// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { click, render, type Rendered } from "./renderForTest";
import { Select, type SelectItem } from "./Select";

const ITEMS: SelectItem[] = [
  {
    group: "Network OS",
    options: [
      { value: "cisco_ios", label: "Cisco IOS" },
      { value: "cisco_xr", label: "Cisco IOS-XR", disabled: true },
      { value: "juniper_junos", label: "Juniper Junos" },
      { value: "vyos", label: "VyOS", hint: "can be simulated" },
    ],
  },
  { group: "Other OSes", options: [{ value: "linux", label: "Linux" }] },
];

let view: Rendered | null = null;
afterEach(() => {
  view?.unmount();
  view = null;
});

function setup(value = "cisco_ios", props: { disabled?: boolean; placeholder?: string } = {}) {
  const onChange = vi.fn();
  view = render(<Select value={value} items={ITEMS} onChange={onChange} {...props} />);
  const field = view.container.querySelector<HTMLButtonElement>("[role=combobox]")!;
  return { onChange, field };
}

const list = () => document.querySelector("[role=listbox]");
const options = () => [...document.querySelectorAll<HTMLElement>("[role=option]")];
const option = (label: string) => options().find((o) => o.textContent?.includes(label))!;
const activeLabel = (field: HTMLElement) =>
  document.getElementById(field.getAttribute("aria-activedescendant") ?? "")?.textContent;

function press(el: HTMLElement, key: string) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  act(() => {
    el.dispatchEvent(event);
  });
  return event;
}

describe("Select", () => {
  it("shows the chosen option's label, or the placeholder when nothing matches", () => {
    expect(setup("vyos").field.textContent).toBe("VyOS");
    view!.unmount();
    expect(setup("", { placeholder: "Choose the OS…" }).field.textContent).toBe("Choose the OS…");
  });

  it("opens a list with group headings, hints and the current value checked", () => {
    const { field } = setup("vyos");
    click(field);
    expect(field.getAttribute("aria-expanded")).toBe("true");
    expect(list()?.textContent).toContain("Network OS");
    expect(list()?.textContent).toContain("Other OSes");
    expect(option("VyOS").textContent).toBe("✓ VyOScan be simulated");
    expect(option("VyOS").getAttribute("aria-selected")).toBe("true");
    expect(option("Linux").textContent).toBe("Linux");
  });

  it("picks a clicked option and closes", () => {
    const { field, onChange } = setup();
    click(field);
    click(option("Linux"));
    expect(onChange).toHaveBeenCalledWith("linux");
    expect(list()).toBeNull();
  });

  it("ignores a click on a disabled option", () => {
    const { field, onChange } = setup();
    click(field);
    click(option("Cisco IOS-XR"));
    expect(onChange).not.toHaveBeenCalled();
    expect(list()).not.toBeNull();
  });

  it("moves with the arrow keys, skipping disabled options, and picks with Enter", () => {
    const { field, onChange } = setup();
    press(field, "ArrowDown");
    expect(activeLabel(field)).toBe("✓ Cisco IOS");
    press(field, "ArrowDown");
    expect(activeLabel(field)).toBe("Juniper Junos");
    press(field, "End");
    expect(activeLabel(field)).toBe("Linux");
    press(field, "Enter");
    expect(onChange).toHaveBeenCalledWith("linux");
    expect(list()).toBeNull();
  });

  it("closes on Escape without changing the value or letting the key through", () => {
    const { field, onChange } = setup();
    const outer = vi.fn();
    document.addEventListener("keydown", outer);
    press(field, "Enter");
    press(field, "Escape");
    document.removeEventListener("keydown", outer);
    expect(list()).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    expect(outer).toHaveBeenCalledTimes(1); // only the Enter that opened it
  });

  it("jumps to a typed letter, open or closed", () => {
    const closed = setup();
    press(closed.field, "l");
    expect(closed.onChange).toHaveBeenCalledWith("linux");
    view!.unmount();

    const { field } = setup();
    press(field, "ArrowDown");
    press(field, "j");
    expect(activeLabel(field)).toBe("Juniper Junos");
  });

  it("closes when the user clicks elsewhere", () => {
    const { field } = setup();
    click(field);
    act(() => {
      document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });
    expect(list()).toBeNull();
  });

  it("doesn't open when disabled", () => {
    const { field } = setup("", { disabled: true, placeholder: "Loading templates…" });
    click(field);
    expect(list()).toBeNull();
  });
});
