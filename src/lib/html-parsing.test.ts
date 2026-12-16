import { describe, expect, it } from "vitest";
import html from "../../index.html?raw";
import { parseOgData } from "./html-parsing";

describe("Zhifou link previews", () => {
  it("advertises the public brand icon in the initial HTML", () => {
    const icon = "https://zhifou.io/app-icon.png";
    const { imageUrl } = parseOgData(html);
    const document = new DOMParser().parseFromString(html, "text/html");

    expect(imageUrl).toBe(icon);
    expect(
      document.querySelector('link[rel="image_src"]')?.getAttribute("href"),
    ).toBe(icon);
  });
});
