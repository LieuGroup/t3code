import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { SidebarUpdatePill } from "./SidebarUpdatePill";

// A browser has no desktop bridge, so the fork's server release is the only update on offer.
const mocks = vi.hoisted(() => ({
  hasUpdates: false,
  webRelease: {
    supported: true,
    availableVersion: null as string | null,
    checkNow: async (_options?: { readonly quiet?: boolean }) => null as string | null,
  },
}));
vi.mock("../../env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../env")>()),
  isElectron: false,
}));
vi.mock("../../state/desktopUpdate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/desktopUpdate")>()),
  useDesktopUpdateState: () => null,
}));
vi.mock("../bots/useWebServerReleaseCheck", () => ({
  useWebServerReleaseCheck: () => mocks.webRelease,
}));
vi.mock("./useUpdateEverything", () => ({
  useUpdateEverything: () => ({
    hasUpdates: mocks.hasUpdates,
    summary: "Update everything",
    version: null,
    providerCount: 0,
    rows: [],
    machines: [],
    restarts: [],
  }),
}));

function setup(webRelease: Partial<typeof mocks.webRelease>, hasUpdates = false) {
  mocks.hasUpdates = hasUpdates;
  mocks.webRelease = {
    supported: true,
    availableVersion: null,
    checkNow: async () => null,
    ...webRelease,
  };
}

describe("SidebarUpdatePill in a browser", () => {
  it("checks the fork's server releases from the sidebar", async () => {
    const checkNow = vi.fn(async () => null);
    setup({ checkNow });
    await using screen = await render(<SidebarUpdatePill />);
    await userEvent.click(screen.getByRole("button", { name: "Check for updates" }));

    expect(checkNow).toHaveBeenCalledOnce();
  });

  it("confirms a found server release without offering an app update", async () => {
    const checkNow = vi.fn(async () => "1.2.4");
    setup({ availableVersion: "1.2.4", checkNow }, true);
    await using screen = await render(<SidebarUpdatePill />);
    await userEvent.click(screen.getByRole("button", { name: "Update everything" }));

    await expect.element(page.getByRole("button", { name: "Cancel" })).toBeVisible();
    expect(checkNow).toHaveBeenCalledWith({ quiet: true });
  });

  it("renders nothing when the server cannot update itself", async () => {
    setup({ supported: false });
    await using screen = await render(<SidebarUpdatePill />);

    expect(await screen.getByRole("button", { name: "Check for updates" }).query()).toBeNull();
  });
});
