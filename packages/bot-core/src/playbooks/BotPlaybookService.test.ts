// @effect-diagnostics nodeBuiltinImport:off -- tests create isolated temporary workspaces with deterministic symlink fixtures.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import type { BotId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as NodeFS from "node:fs";

import {
  BOT_PLAYBOOK_MAX_BYTES,
  BOT_PLAYBOOK_MAX_FILES,
  BotPlaybookService,
  layer as botPlaybookLayer,
} from "./BotPlaybookService.ts";

const botId = "bot-playbooks" as BotId;

const testLayer = () => botPlaybookLayer.pipe(Layer.provideMerge(NodeServices.layer));

const makeWorkspace = Effect.fnUntraced(function* (prefix: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  return yield* fileSystem.makeTempDirectoryScoped({ prefix });
});

describe("BotPlaybookService", () => {
  it.effect("returns an empty list when the playbooks directory does not exist yet", () =>
    Effect.gen(function* () {
      const playbooks = yield* BotPlaybookService;
      const workspace = yield* makeWorkspace("t3-bot-playbooks-empty-");

      const listed = yield* playbooks.listPlaybooks({ botId, workspacePath: workspace });
      assert.deepStrictEqual(listed.playbooks, []);

      const deleted = yield* playbooks.deletePlaybook({
        botId,
        workspacePath: workspace,
        slug: "missing",
      });
      assert.deepStrictEqual(deleted, { deleted: false, slug: "missing" });

      const missingRead = yield* Effect.flip(
        playbooks.readPlaybook({ botId, workspacePath: workspace, slug: "missing" }),
      );
      assert.strictEqual(missingRead._tag, "BotPlaybookNotFoundError");
    }).pipe(Effect.provide(testLayer())),
  );

  it.effect("supports save, read, update, sorted list, title/excerpt extraction, and delete", () =>
    Effect.gen(function* () {
      const playbooks = yield* BotPlaybookService;
      const workspace = yield* makeWorkspace("t3-bot-playbooks-crud-");

      const savedRelease = yield* playbooks.savePlaybook({
        botId,
        workspacePath: workspace,
        slug: "release-checklist",
        content: [
          "# Production Release Checklist",
          "",
          "## Pre-flight",
          "- Verify all CI checks are green before tagging.",
          "- Notify #releases on Slack.",
        ].join("\n"),
      });
      assert.strictEqual(savedRelease.playbook.slug, "release-checklist");
      assert.strictEqual(savedRelease.playbook.title, "Production Release Checklist");
      assert.strictEqual(
        savedRelease.playbook.excerpt,
        "Verify all CI checks are green before tagging.",
      );
      assert.isTrue(savedRelease.playbook.sizeBytes > 0);
      assert.isString(savedRelease.playbook.updatedAt);

      const savedFallback = yield* playbooks.savePlaybook({
        botId,
        workspacePath: workspace,
        slug: "daily_triage",
        content: "Review overnight Sentry alerts and assign owners.",
      });
      assert.strictEqual(savedFallback.playbook.title, "daily_triage");
      assert.strictEqual(
        savedFallback.playbook.excerpt,
        "Review overnight Sentry alerts and assign owners.",
      );

      const listed = yield* playbooks.listPlaybooks({ botId, workspacePath: workspace });
      assert.deepStrictEqual(
        listed.playbooks.map((item) => [item.slug, item.title]),
        [
          ["daily_triage", "daily_triage"],
          ["release-checklist", "Production Release Checklist"],
        ],
      );

      const readBack = yield* playbooks.readPlaybook({
        botId,
        workspacePath: workspace,
        slug: "release-checklist",
      });
      assert.strictEqual(readBack.playbook.content, savedRelease.playbook.content);
      assert.strictEqual(readBack.playbook.title, "Production Release Checklist");

      const updated = yield* playbooks.savePlaybook({
        botId,
        workspacePath: workspace,
        slug: "release-checklist",
        content: "# Release SOP v2\n\nShip canary first, then ramp to 100%.",
      });
      assert.strictEqual(updated.playbook.title, "Release SOP v2");
      assert.strictEqual(updated.playbook.excerpt, "Ship canary first, then ramp to 100%.");

      const deleted = yield* playbooks.deletePlaybook({
        botId,
        workspacePath: workspace,
        slug: "release-checklist",
      });
      assert.deepStrictEqual(deleted, { deleted: true, slug: "release-checklist" });

      const deletedAgain = yield* playbooks.deletePlaybook({
        botId,
        workspacePath: workspace,
        slug: "release-checklist",
      });
      assert.deepStrictEqual(deletedAgain, { deleted: false, slug: "release-checklist" });

      const afterDelete = yield* playbooks.listPlaybooks({ botId, workspacePath: workspace });
      assert.deepStrictEqual(
        afterDelete.playbooks.map((item) => item.slug),
        ["daily_triage"],
      );
    }).pipe(Effect.provide(testLayer())),
  );

  it.effect("rejects invalid slugs on read, save, and delete", () =>
    Effect.gen(function* () {
      const playbooks = yield* BotPlaybookService;
      const workspace = yield* makeWorkspace("t3-bot-playbooks-slug-");
      const invalidSlugs = [
        "",
        "../escape",
        "nested/path",
        "Uppercase",
        "has.dot",
        "-leading-dash",
        "_leading_underscore",
        "has space",
        "a".repeat(65),
      ];

      for (const slug of invalidSlugs) {
        const saveErr = yield* Effect.flip(
          playbooks.savePlaybook({ botId, workspacePath: workspace, slug, content: "# Bad" }),
        );
        assert.strictEqual(saveErr._tag, "BotPlaybookValidationError");
        if (saveErr._tag === "BotPlaybookValidationError") {
          assert.strictEqual(saveErr.field, "slug");
        }

        const readErr = yield* Effect.flip(
          playbooks.readPlaybook({ botId, workspacePath: workspace, slug }),
        );
        assert.strictEqual(readErr._tag, "BotPlaybookValidationError");

        const deleteErr = yield* Effect.flip(
          playbooks.deletePlaybook({ botId, workspacePath: workspace, slug }),
        );
        assert.strictEqual(deleteErr._tag, "BotPlaybookValidationError");
      }
    }).pipe(Effect.provide(testLayer())),
  );

  it.effect(
    "enforces the 64 KB UTF-8 byte cap on save and read, and max file count on create",
    () =>
      Effect.gen(function* () {
        const playbooks = yield* BotPlaybookService;
        const workspace = yield* makeWorkspace("t3-bot-playbooks-limits-");
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;

        // Exact 64 KB succeeds.
        const exactContent = "a".repeat(BOT_PLAYBOOK_MAX_BYTES);
        const exact = yield* playbooks.savePlaybook({
          botId,
          workspacePath: workspace,
          slug: "exact-cap",
          content: exactContent,
        });
        assert.strictEqual(exact.playbook.sizeBytes, BOT_PLAYBOOK_MAX_BYTES);

        // 64 KB + 1 byte fails on save (including multibyte UTF-8).
        const overByOne = yield* Effect.flip(
          playbooks.savePlaybook({
            botId,
            workspacePath: workspace,
            slug: "too-big",
            content: `${"a".repeat(BOT_PLAYBOOK_MAX_BYTES - 1)}é`,
          }),
        );
        assert.strictEqual(overByOne._tag, "BotPlaybookValidationError");
        if (overByOne._tag === "BotPlaybookValidationError") {
          assert.strictEqual(overByOne.field, "content");
        }

        // Direct oversized file on disk is rejected on read.
        yield* fileSystem.writeFileString(
          path.join(workspace, "playbooks", "disk-oversized.md"),
          "x".repeat(BOT_PLAYBOOK_MAX_BYTES + 1),
        );
        const readOversized = yield* Effect.flip(
          playbooks.readPlaybook({
            botId,
            workspacePath: workspace,
            slug: "disk-oversized",
          }),
        );
        assert.strictEqual(readOversized._tag, "BotPlaybookValidationError");
        if (readOversized._tag === "BotPlaybookValidationError") {
          assert.strictEqual(readOversized.field, "content");
        }

        // File count cap rejects creating a playbook beyond the cap while still allowing updates to existing files.
        const capWorkspace = yield* makeWorkspace("t3-bot-playbooks-count-");
        const capDir = path.join(capWorkspace, "playbooks");
        yield* fileSystem.makeDirectory(capDir, { recursive: true });
        for (let index = 0; index < BOT_PLAYBOOK_MAX_FILES; index += 1) {
          yield* fileSystem.writeFileString(path.join(capDir, `p-${index}.md`), `# P ${index}`);
        }
        const overCount = yield* Effect.flip(
          playbooks.savePlaybook({
            botId,
            workspacePath: capWorkspace,
            slug: "one-too-many",
            content: "# Overflow",
          }),
        );
        assert.strictEqual(overCount._tag, "BotPlaybookValidationError");
        if (overCount._tag === "BotPlaybookValidationError") {
          assert.strictEqual(overCount.field, "limit");
        }

        // Updating an existing playbook at the cap still succeeds.
        const updatedExisting = yield* playbooks.savePlaybook({
          botId,
          workspacePath: capWorkspace,
          slug: "p-0",
          content: "# Updated P 0",
        });
        assert.strictEqual(updatedExisting.playbook.title, "Updated P 0");
      }).pipe(Effect.provide(testLayer())),
  );

  it.effect("rejects symlink escapes on list, read, save, and delete", () =>
    Effect.gen(function* () {
      const playbooks = yield* BotPlaybookService;
      const workspace = yield* makeWorkspace("t3-bot-playbooks-links-");
      const outside = yield* makeWorkspace("t3-bot-playbooks-outside-");
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;

      const outsideFile = path.join(outside, "secret.md");
      yield* fileSystem.writeFileString(outsideFile, "# Top Secret");
      const playbooksDir = path.join(workspace, "playbooks");
      yield* fileSystem.makeDirectory(playbooksDir, { recursive: true });
      NodeFS.symlinkSync(outsideFile, path.join(playbooksDir, "escape.md"));

      const listErr = yield* Effect.flip(
        playbooks.listPlaybooks({ botId, workspacePath: workspace }),
      );
      assert.strictEqual(listErr._tag, "BotPlaybookPathError");

      const readErr = yield* Effect.flip(
        playbooks.readPlaybook({ botId, workspacePath: workspace, slug: "escape" }),
      );
      assert.strictEqual(readErr._tag, "BotPlaybookPathError");

      const saveErr = yield* Effect.flip(
        playbooks.savePlaybook({
          botId,
          workspacePath: workspace,
          slug: "escape",
          content: "# Overwrite attempt",
        }),
      );
      assert.strictEqual(saveErr._tag, "BotPlaybookPathError");

      const deleteErr = yield* Effect.flip(
        playbooks.deletePlaybook({ botId, workspacePath: workspace, slug: "escape" }),
      );
      assert.strictEqual(deleteErr._tag, "BotPlaybookPathError");

      // Outside file must remain untouched.
      assert.strictEqual(yield* fileSystem.readFileString(outsideFile), "# Top Secret");

      // Dangling symlink pointing outside is also rejected on save and delete.
      const danglingLink = path.join(playbooksDir, "dangling.md");
      NodeFS.symlinkSync(path.join(outside, "never-created.md"), danglingLink);
      const saveDanglingErr = yield* Effect.flip(
        playbooks.savePlaybook({
          botId,
          workspacePath: workspace,
          slug: "dangling",
          content: "# Should not write outside",
        }),
      );
      assert.strictEqual(saveDanglingErr._tag, "BotPlaybookPathError");
      assert.isFalse(NodeFS.existsSync(path.join(outside, "never-created.md")));

      // Playbooks directory itself being an escaping symlink is rejected.
      const dirEscapeWorkspace = yield* makeWorkspace("t3-bot-playbooks-dir-escape-");
      NodeFS.symlinkSync(outside, path.join(dirEscapeWorkspace, "playbooks"));
      const dirEscapeErr = yield* Effect.flip(
        playbooks.listPlaybooks({ botId, workspacePath: dirEscapeWorkspace }),
      );
      assert.strictEqual(dirEscapeErr._tag, "BotPlaybookPathError");
    }).pipe(Effect.provide(testLayer())),
  );
});
