import { BotAvatarShape } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { BotAvatar } from "./BotAvatar";

describe("BotAvatar", () => {
  it.each(BotAvatarShape.literals)(
    "renders the %s Frenchie sprite with color backdrop",
    async (shape) => {
      await using screen = await render(
        <BotAvatar avatar={{ shape, coverColor: "teal", faceColor: "black" }} name="Pebble" />,
      );

      const avatar = screen.getByRole("img", { name: "Pebble" });
      await expect.element(avatar).toHaveAttribute("data-shape", shape);
      await expect.element(avatar).toHaveAttribute("data-color", "teal");
      await expect.element(avatar).toHaveAttribute("data-mood", "idle");
      const el = avatar.element();
      expect(
        el.querySelector("img[data-slot=bot-avatar-sprite]")?.getAttribute("src"),
      ).toBeTruthy();
      expect(el.querySelector("[data-slot=bot-avatar-primary]")).toBeNull();
    },
  );

  it("marks the primary bot and reflects active animation mood", async () => {
    await using screen = await render(
      <BotAvatar
        avatar={{ shape: "bell", coverColor: "black", faceColor: "white" }}
        name="Night"
        size="xl"
        mood="working"
        primary
      />,
    );

    const avatar = screen.getByRole("img", { name: "Night, primary bot" });
    await expect.element(avatar).toBeVisible();
    await expect.element(avatar).toHaveAttribute("data-mood", "working");
    expect(avatar.element().querySelector("[data-slot=bot-avatar-primary]")).not.toBeNull();
  });

  it("stays out of the accessibility tree without a name", async () => {
    await using screen = await render(
      <BotAvatar avatar={{ shape: "circle", coverColor: "rose", faceColor: "black" }} />,
    );

    expect(
      screen.container.querySelector("[data-slot=bot-avatar]")?.getAttribute("aria-hidden"),
    ).toBe("true");
  });
});
