import { expect, it } from "vitest";
import { parseArgs } from "../src/protocol";

it("accepts only normalized standalone font face zero", () => {
  const args = {
    families: [{ family: "Example", styles: ["Regular"] }],
    fontDir: "/tmp/fonts",
    files: [
      {
        fontId: "font_example",
        file: "example.ttf",
        family: "Example",
        style: "Regular",
        faceIndex: 0,
      },
    ],
  };
  expect(() => parseArgs("fonts.set", args)).not.toThrow();
  args.files[0].faceIndex = 1;
  expect(() => parseArgs("fonts.set", args)).toThrow();
});
