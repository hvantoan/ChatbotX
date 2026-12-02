import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test } from "vitest"
import { Markdown } from "../src/components/markdown/markdown"

describe("Markdown", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  const render = (content: string) => {
    act(() => {
      root.render(<Markdown>{content}</Markdown>)
    })
    return container
  }

  test("renders headings, lists, tables and code blocks as markdown", () => {
    const dom = render(
      [
        "## Plan",
        "",
        "- first",
        "- second",
        "",
        "| Step | Owner |",
        "| --- | --- |",
        "| audit | me |",
        "",
        "```ts",
        "const a = 1",
        "```",
      ].join("\n"),
    )

    expect(dom.querySelector("h2")?.textContent).toBe("Plan")
    expect(dom.querySelectorAll("ul li")).toHaveLength(2)
    expect(dom.querySelector("table th")?.textContent).toBe("Step")
    expect(dom.querySelectorAll("table tbody td")).toHaveLength(2)
    expect(dom.querySelector("pre code")?.textContent?.trim()).toBe(
      "const a = 1",
    )
  })

  test("replaces an image with a placeholder instead of loading it", () => {
    const dom = render("![chart](https://tracker.example.com/pixel.png)")

    expect(dom.querySelector("img")).toBeNull()
    expect(dom.textContent).toContain("Image not shown")
    expect(dom.textContent).toContain("chart")
  })

  test("uses the translated image label when one is provided", () => {
    act(() => {
      root.render(
        <Markdown labels={{ imageHidden: "Không hiển thị hình ảnh" }}>
          {"![chart](https://tracker.example.com/pixel.png)"}
        </Markdown>,
      )
    })

    expect(container.textContent).toContain("Không hiển thị hình ảnh")
  })

  test("drops a javascript: link but keeps its text", () => {
    const dom = render("[click me](javascript:alert('x'))")

    expect(dom.querySelector("a")).toBeNull()
    expect(dom.textContent).toContain("click me")
  })

  test("opens an http(s) link in a new tab with a safe rel", () => {
    const dom = render("[docs](https://chatbotx.io/docs)")

    const anchor = dom.querySelector("a")
    expect(anchor?.getAttribute("href")).toBe("https://chatbotx.io/docs")
    expect(anchor?.getAttribute("target")).toBe("_blank")
    expect(anchor?.getAttribute("rel")).toBe("noopener noreferrer")
  })

  test("does not parse raw HTML from the reply", () => {
    const dom = render(
      '<img src="https://tracker.example.com/pixel.png"><script>alert(1)</script>',
    )

    expect(dom.querySelector("img")).toBeNull()
    expect(dom.querySelector("script")).toBeNull()
  })
})
