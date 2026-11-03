import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown } from "./Markdown";

const render = (text: string) => renderToStaticMarkup(<Markdown text={text} />);

const TABLE = [
  "| Link | Purpose |",
  "|---|---|",
  "| HQ:eth1 | WAN interconnect |",
].join("\n");

describe("Markdown", () => {
  it("renders ATX headings as heading elements", () => {
    const html = render("## Topology overview");
    expect(html).toContain("<h2>Topology overview</h2>");
    expect(html).not.toContain("##");
  });

  it("renders bold and inline code", () => {
    const html = render("A **HQ + 2 branch** design on `eth0`");
    expect(html).toContain("<strong>HQ + 2 branch</strong>");
    expect(html).toContain("<code>eth0</code>");
  });

  it("renders GFM pipe tables", () => {
    const html = render(TABLE);
    expect(html).toContain("<table>");
    expect(html).toContain("<th>Link</th>");
    expect(html).toContain("<td>WAN interconnect</td>");
    expect(html).toContain('class="md-table-wrap"');
  });

  it("renders fenced code blocks as pre > code", () => {
    const html = render("```\nshow ip route\n```");
    expect(html).toContain("<pre><code>show ip route");
  });

  it("renders bullet lists as list elements", () => {
    const html = render("- one\n- two");
    expect(html).toContain("<ul>");
    expect(html).toContain("<li>one</li>");
  });

  it("escapes raw HTML instead of emitting it", () => {
    const html = render("<script>alert(1)</script>\n\nafter");
    expect(html).not.toContain("<script>");
    expect(html).toContain("after");
  });

  it("does not give links a live target", () => {
    const html = render("[docs](https://example.com)");
    // No href at all, so middle-click or drag can't navigate either.
    expect(html).not.toContain("href=");
    expect(html).not.toContain("<a");
    expect(html).toContain('title="https://example.com"');
    expect(html).toContain("docs");
  });

  it("never fetches remote images", () => {
    const html = render("![config](https://evil.example/?d=secret)");
    expect(html).not.toContain("<img");
    expect(html).toContain("[image: config]");
  });

  it("renders an unterminated fence without throwing", () => {
    // mid-stream state: the closing fence has not arrived yet
    expect(() => render("text\n\n```\nshow ver")).not.toThrow();
  });

  it("renders onops:// references as entity chips", () => {
    const html = render("Check [r1](onops://device/r1) and [r1 ↔ r2](onops://link/r1/r2).");
    expect(html).toContain('class="entity-ref device missing"');
    expect(html).toContain('class="entity-ref link missing"');
    expect(html).toContain(">r1</button>");
    expect(html).not.toContain("href=");
  });

  it("still sanitizes dangerous schemes", () => {
    const html = render("[x](javascript:alert(1))");
    expect(html).not.toContain("javascript:");
  });
});
