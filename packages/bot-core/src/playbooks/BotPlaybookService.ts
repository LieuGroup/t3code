import {
  BOT_PLAYBOOK_MAX_BYTES,
  BOT_PLAYBOOK_MAX_FILES,
  BOT_PLAYBOOK_SLUG_PATTERN,
  type BotId,
  type BotPlaybookDocument,
  type BotPlaybookSlug,
  type BotPlaybookSummary,
  type BotPlaybooksDeleteResult,
  type BotPlaybooksListResult,
  type BotPlaybooksReadResult,
  type BotPlaybooksSaveResult,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";

import { BOT_WORKSPACE_DIR_MODE } from "../constants.ts";

export { BOT_PLAYBOOK_MAX_BYTES, BOT_PLAYBOOK_MAX_FILES, BOT_PLAYBOOK_SLUG_PATTERN };

export class BotPlaybookStorageError extends Schema.TaggedError<BotPlaybookStorageError>()(
  "BotPlaybookStorageError",
  {
    operation: Schema.String,
    cause: Schema.Unknown,
  },
) {
  override get message(): string {
    return `Bot playbook storage failed during ${this.operation}.`;
  }
}

export class BotPlaybookValidationError extends Schema.TaggedError<BotPlaybookValidationError>()(
  "BotPlaybookValidationError",
  {
    field: Schema.Literals(["slug", "content", "limit"]),
    reason: Schema.String,
  },
) {
  override get message(): string {
    return `Invalid bot playbook ${this.field}: ${this.reason}.`;
  }
}

export class BotPlaybookNotFoundError extends Schema.TaggedError<BotPlaybookNotFoundError>()(
  "BotPlaybookNotFoundError",
  {
    slug: Schema.String,
  },
) {
  override get message(): string {
    return `Playbook '${this.slug}' does not exist.`;
  }
}

export class BotPlaybookPathError extends Schema.TaggedError<BotPlaybookPathError>()(
  "BotPlaybookPathError",
  {
    path: Schema.String,
    reason: Schema.String,
  },
) {
  override get message(): string {
    return `Path '${this.path}' is not usable for bot playbooks: ${this.reason}.`;
  }
}

export type BotPlaybookServiceError =
  | BotPlaybookStorageError
  | BotPlaybookValidationError
  | BotPlaybookNotFoundError
  | BotPlaybookPathError;

export interface BotPlaybookListInput {
  readonly botId: BotId;
  readonly workspacePath: string;
}

export interface BotPlaybookReadInput {
  readonly botId: BotId;
  readonly workspacePath: string;
  readonly slug: string;
}

export interface BotPlaybookSaveInput {
  readonly botId: BotId;
  readonly workspacePath: string;
  readonly slug: string;
  readonly content: string;
}

export interface BotPlaybookDeleteInput {
  readonly botId: BotId;
  readonly workspacePath: string;
  readonly slug: string;
}

export class BotPlaybookService extends Context.Service<
  BotPlaybookService,
  {
    readonly listPlaybooks: (
      input: BotPlaybookListInput,
    ) => Effect.Effect<BotPlaybooksListResult, BotPlaybookServiceError>;
    readonly readPlaybook: (
      input: BotPlaybookReadInput,
    ) => Effect.Effect<BotPlaybooksReadResult, BotPlaybookServiceError>;
    readonly savePlaybook: (
      input: BotPlaybookSaveInput,
    ) => Effect.Effect<BotPlaybooksSaveResult, BotPlaybookServiceError>;
    readonly deletePlaybook: (
      input: BotPlaybookDeleteInput,
    ) => Effect.Effect<BotPlaybooksDeleteResult, BotPlaybookServiceError>;
  }
>()("@t3tools/bot-core/playbooks/BotPlaybookService") {}

const PLAYBOOKS_DIR_NAME = "playbooks";
const PLAYBOOK_TITLE_MAX_CHARS = 160;
const PLAYBOOK_EXCERPT_MAX_CHARS = 180;

const utf8Length = (() => {
  const encoder = new TextEncoder();
  return (text: string) => encoder.encode(text).length;
})();

const isNotFound = (error: PlatformError.PlatformError) => error.reason._tag === "NotFound";

const truncateText = (text: string, maxChars: number): string => {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
};

const extractPlaybookMetadata = (
  slug: BotPlaybookSlug,
  content: string,
): { readonly title: BotPlaybookSummary["title"]; readonly excerpt: string } => {
  const lines = content.split(/\r?\n/);
  let title: string | null = null;
  let excerpt = "";
  let inCodeFence = false;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence || trimmed.length === 0) continue;

    if (title === null) {
      const h1Match = /^#\s+(.+?)\s*#*$/.exec(trimmed);
      if (h1Match?.[1] !== undefined) {
        const cleanedTitle = h1Match[1].trim();
        if (cleanedTitle.length > 0) {
          title = truncateText(cleanedTitle, PLAYBOOK_TITLE_MAX_CHARS);
          continue;
        }
      }
    }

    if (excerpt.length === 0 && !/^#{1,6}\s+/.test(trimmed) && !/^([-*_])\1{2,}$/.test(trimmed)) {
      const cleanedLine = trimmed
        .replace(/^(?:[-*+>]\s+|\d+\.\s+)/, "")
        .replace(/\s+/g, " ")
        .trim();
      if (cleanedLine.length > 0) {
        excerpt = truncateText(cleanedLine, PLAYBOOK_EXCERPT_MAX_CHARS);
      }
    }

    if (title !== null && excerpt.length > 0) break;
  }

  return {
    title: (title ?? slug) as BotPlaybookSummary["title"],
    excerpt,
  };
};

const validateSlug = (slug: string): Effect.Effect<BotPlaybookSlug, BotPlaybookValidationError> => {
  if (!BOT_PLAYBOOK_SLUG_PATTERN.test(slug)) {
    return Effect.fail(
      new BotPlaybookValidationError({
        field: "slug",
        reason:
          "must be 1-64 lowercase alphanumeric characters, hyphens, or underscores, starting with a letter or digit",
      }),
    );
  }
  return Effect.succeed(slug as BotPlaybookSlug);
};

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const storageError = (operation: string) => (cause: unknown) =>
    new BotPlaybookStorageError({ operation, cause });

  const optionalFileSystem = <A>(
    effect: Effect.Effect<A, PlatformError.PlatformError>,
    operation: string,
  ) =>
    effect.pipe(
      Effect.asSome,
      Effect.catchIf(isNotFound, () => Effect.succeedNone),
      Effect.mapError(storageError(operation)),
    );

  let tempFileCounter = 0;

  const isContained = (rootRealPath: string, candidateRealPath: string): boolean => {
    const relative = path.relative(rootRealPath, candidateRealPath);
    return (
      relative === "" ||
      (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
    );
  };

  const resolvePlaybooksRoot = Effect.fnUntraced(function* (
    workspacePath: string,
    operation: string,
    options: { readonly createIfMissing: boolean },
  ) {
    let realWorkspaceOption = yield* optionalFileSystem(
      fileSystem.realPath(workspacePath),
      operation,
    );
    if (Option.isNone(realWorkspaceOption)) {
      if (!options.createIfMissing) return Option.none<string>();
      yield* fileSystem
        .makeDirectory(workspacePath, { recursive: true, mode: BOT_WORKSPACE_DIR_MODE })
        .pipe(Effect.mapError(storageError(operation)));
      realWorkspaceOption = yield* optionalFileSystem(
        fileSystem.realPath(workspacePath),
        operation,
      );
      if (Option.isNone(realWorkspaceOption)) {
        return yield* new BotPlaybookPathError({
          path: workspacePath,
          reason: "workspace directory could not be resolved",
        });
      }
    }
    const realWorkspace = realWorkspaceOption.value;
    const playbooksDir = path.resolve(realWorkspace, PLAYBOOKS_DIR_NAME);
    const dirLstat = yield* optionalFileSystem(fileSystem.lstat(playbooksDir), operation);

    if (Option.isNone(dirLstat)) {
      if (!options.createIfMissing) return Option.none<string>();
      yield* fileSystem
        .makeDirectory(playbooksDir, { recursive: true, mode: BOT_WORKSPACE_DIR_MODE })
        .pipe(Effect.mapError(storageError(operation)));
      yield* fileSystem
        .chmod(playbooksDir, BOT_WORKSPACE_DIR_MODE)
        .pipe(Effect.mapError(storageError(operation)));
    }

    const realPlaybooksDirOption = yield* optionalFileSystem(
      fileSystem.realPath(playbooksDir),
      operation,
    );
    if (Option.isNone(realPlaybooksDirOption)) {
      return yield* new BotPlaybookPathError({
        path: playbooksDir,
        reason: "playbooks directory resolves outside the bot workspace",
      });
    }
    const realPlaybooksDir = realPlaybooksDirOption.value;
    if (!isContained(realWorkspace, realPlaybooksDir)) {
      return yield* new BotPlaybookPathError({
        path: playbooksDir,
        reason: "playbooks directory resolves outside the bot workspace",
      });
    }
    const dirInfo = yield* optionalFileSystem(fileSystem.stat(realPlaybooksDir), operation);
    if (Option.isNone(dirInfo) || dirInfo.value.type !== "Directory") {
      return yield* new BotPlaybookPathError({
        path: playbooksDir,
        reason: "playbooks path is not a directory",
      });
    }
    return Option.some(realPlaybooksDir);
  });

  const resolvePlaybookFile = Effect.fnUntraced(function* (
    realPlaybooksDir: string,
    slug: BotPlaybookSlug,
    operation: string,
  ) {
    const filePath = path.join(realPlaybooksDir, `${slug}.md`);
    const linkInfo = yield* optionalFileSystem(fileSystem.lstat(filePath), operation);
    if (Option.isNone(linkInfo)) {
      return { exists: false as const, filePath };
    }
    const realFileOption = yield* optionalFileSystem(fileSystem.realPath(filePath), operation);
    if (Option.isNone(realFileOption) || !isContained(realPlaybooksDir, realFileOption.value)) {
      return yield* new BotPlaybookPathError({
        path: filePath,
        reason: "playbook resolves outside the playbooks directory",
      });
    }
    const realFile = realFileOption.value;
    const fileInfo = yield* optionalFileSystem(fileSystem.stat(realFile), operation);
    if (Option.isNone(fileInfo) || fileInfo.value.type !== "File") {
      return yield* new BotPlaybookPathError({
        path: filePath,
        reason: "playbook path is not a regular file",
      });
    }
    return {
      exists: true as const,
      filePath,
      realFile,
      info: fileInfo.value,
    };
  });

  const formatUpdatedAt = Effect.fnUntraced(function* (mtime: Option.Option<Date>) {
    if (Option.isSome(mtime)) {
      return DateTime.formatIso(
        DateTime.makeUnsafe(mtime.value.getTime()),
      ) as BotPlaybookSummary["updatedAt"];
    }
    return DateTime.formatIso(yield* DateTime.now) as BotPlaybookSummary["updatedAt"];
  });

  const listPlaybooks: BotPlaybookService["Service"]["listPlaybooks"] = Effect.fn(
    "BotPlaybookService.listPlaybooks",
  )(function* (input) {
    const rootOption = yield* resolvePlaybooksRoot(input.workspacePath, "listPlaybooks", {
      createIfMissing: false,
    });
    if (Option.isNone(rootOption)) {
      return { playbooks: [] };
    }
    const realPlaybooksDir = rootOption.value;
    const entries = yield* fileSystem
      .readDirectoryEntries(realPlaybooksDir)
      .pipe(Effect.mapError(storageError("listPlaybooks")));

    const playbooks: Array<BotPlaybookSummary> = [];
    for (const entry of entries) {
      if (entry.name.startsWith(".") || !entry.name.endsWith(".md")) continue;
      const rawSlug = entry.name.slice(0, -3);
      if (!BOT_PLAYBOOK_SLUG_PATTERN.test(rawSlug)) continue;
      const slug = rawSlug as BotPlaybookSlug;
      const target = yield* resolvePlaybookFile(realPlaybooksDir, slug, "listPlaybooks");
      if (!target.exists) continue;
      const rawSize = Number(target.info.size);
      const updatedAt = yield* formatUpdatedAt(target.info.mtime);
      if (rawSize > BOT_PLAYBOOK_MAX_BYTES) {
        playbooks.push({
          slug,
          title: slug as BotPlaybookSummary["title"],
          excerpt: "",
          sizeBytes: rawSize as BotPlaybookSummary["sizeBytes"],
          updatedAt,
        });
        continue;
      }
      const content = yield* fileSystem
        .readFileString(target.realFile)
        .pipe(Effect.mapError(storageError("listPlaybooks")));
      const { title, excerpt } = extractPlaybookMetadata(slug, content);
      playbooks.push({
        slug,
        title,
        excerpt,
        sizeBytes: utf8Length(content) as BotPlaybookSummary["sizeBytes"],
        updatedAt,
      });
    }

    playbooks.sort((left, right) => left.slug.localeCompare(right.slug));
    return { playbooks };
  });

  const readPlaybook: BotPlaybookService["Service"]["readPlaybook"] = Effect.fn(
    "BotPlaybookService.readPlaybook",
  )(function* (input) {
    const slug = yield* validateSlug(input.slug);
    const rootOption = yield* resolvePlaybooksRoot(input.workspacePath, "readPlaybook", {
      createIfMissing: false,
    });
    if (Option.isNone(rootOption)) {
      return yield* new BotPlaybookNotFoundError({ slug });
    }
    const target = yield* resolvePlaybookFile(rootOption.value, slug, "readPlaybook");
    if (!target.exists) {
      return yield* new BotPlaybookNotFoundError({ slug });
    }
    if (Number(target.info.size) > BOT_PLAYBOOK_MAX_BYTES) {
      return yield* new BotPlaybookValidationError({
        field: "content",
        reason: `playbook exceeds ${BOT_PLAYBOOK_MAX_BYTES} bytes`,
      });
    }
    const content = yield* fileSystem
      .readFileString(target.realFile)
      .pipe(Effect.mapError(storageError("readPlaybook")));
    const sizeBytes = utf8Length(content);
    if (sizeBytes > BOT_PLAYBOOK_MAX_BYTES) {
      return yield* new BotPlaybookValidationError({
        field: "content",
        reason: `playbook exceeds ${BOT_PLAYBOOK_MAX_BYTES} bytes`,
      });
    }
    const { title, excerpt } = extractPlaybookMetadata(slug, content);
    const updatedAt = yield* formatUpdatedAt(target.info.mtime);
    const playbook: BotPlaybookDocument = {
      slug,
      title,
      excerpt,
      sizeBytes: sizeBytes as BotPlaybookDocument["sizeBytes"],
      updatedAt,
      content,
    };
    return { playbook };
  });

  const savePlaybook: BotPlaybookService["Service"]["savePlaybook"] = Effect.fn(
    "BotPlaybookService.savePlaybook",
  )(function* (input) {
    const slug = yield* validateSlug(input.slug);
    const sizeBytes = utf8Length(input.content);
    if (sizeBytes > BOT_PLAYBOOK_MAX_BYTES) {
      return yield* new BotPlaybookValidationError({
        field: "content",
        reason: `playbook exceeds ${BOT_PLAYBOOK_MAX_BYTES} bytes`,
      });
    }
    const rootOption = yield* resolvePlaybooksRoot(input.workspacePath, "savePlaybook", {
      createIfMissing: true,
    });
    if (Option.isNone(rootOption)) {
      return yield* new BotPlaybookPathError({
        path: input.workspacePath,
        reason: "playbooks directory could not be initialized",
      });
    }
    const realPlaybooksDir = rootOption.value;
    const target = yield* resolvePlaybookFile(realPlaybooksDir, slug, "savePlaybook");
    if (!target.exists) {
      const entries = yield* fileSystem
        .readDirectoryEntries(realPlaybooksDir)
        .pipe(Effect.mapError(storageError("savePlaybook")));
      const existingCount = entries.filter(
        (entry) =>
          !entry.name.startsWith(".") &&
          entry.name.endsWith(".md") &&
          BOT_PLAYBOOK_SLUG_PATTERN.test(entry.name.slice(0, -3)),
      ).length;
      if (existingCount >= BOT_PLAYBOOK_MAX_FILES) {
        return yield* new BotPlaybookValidationError({
          field: "limit",
          reason: `cannot exceed ${BOT_PLAYBOOK_MAX_FILES} playbooks`,
        });
      }
    }

    const nowMillis = yield* Clock.currentTimeMillis;
    tempFileCounter += 1;
    const tempPath = path.join(
      realPlaybooksDir,
      `.${slug}.md.${process.pid}.${nowMillis}.${tempFileCounter}.tmp`,
    );
    yield* fileSystem.writeFileString(tempPath, input.content).pipe(
      Effect.andThen(fileSystem.rename(tempPath, target.filePath)),
      Effect.tapError(() => fileSystem.remove(tempPath).pipe(Effect.ignore)),
      Effect.mapError(storageError("savePlaybook")),
    );

    const savedInfo = yield* optionalFileSystem(fileSystem.stat(target.filePath), "savePlaybook");
    const updatedAt = yield* formatUpdatedAt(
      Option.isSome(savedInfo) ? savedInfo.value.mtime : Option.none(),
    );
    const { title, excerpt } = extractPlaybookMetadata(slug, input.content);
    const playbook: BotPlaybookDocument = {
      slug,
      title,
      excerpt,
      sizeBytes: sizeBytes as BotPlaybookDocument["sizeBytes"],
      updatedAt,
      content: input.content,
    };
    return { playbook };
  });

  const deletePlaybook: BotPlaybookService["Service"]["deletePlaybook"] = Effect.fn(
    "BotPlaybookService.deletePlaybook",
  )(function* (input) {
    const slug = yield* validateSlug(input.slug);
    const rootOption = yield* resolvePlaybooksRoot(input.workspacePath, "deletePlaybook", {
      createIfMissing: false,
    });
    if (Option.isNone(rootOption)) {
      return { deleted: false, slug };
    }
    const target = yield* resolvePlaybookFile(rootOption.value, slug, "deletePlaybook");
    if (!target.exists) {
      return { deleted: false, slug };
    }
    yield* fileSystem.remove(target.filePath).pipe(Effect.mapError(storageError("deletePlaybook")));
    return { deleted: true, slug };
  });

  return BotPlaybookService.of({
    listPlaybooks,
    readPlaybook,
    savePlaybook,
    deletePlaybook,
  });
});

export const layer: Layer.Layer<BotPlaybookService, never, FileSystem.FileSystem | Path.Path> =
  Layer.effect(BotPlaybookService, make);
