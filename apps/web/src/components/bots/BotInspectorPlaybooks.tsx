import { useAtomValue } from "@effect/atom-react";
import {
  BOT_PLAYBOOK_MAX_BYTES,
  BOT_PLAYBOOK_SLUG_PATTERN,
  type BotPlaybookSlug,
  type BotProfile,
  type EnvironmentId,
} from "@t3tools/contracts";
import { ArrowLeftIcon, FileTextIcon, PlusIcon, RotateCcwIcon, Trash2Icon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { botPlatformEnvironment } from "~/state/botPlatform";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { BotInspectorSection } from "./BotInspectorSection";

const textEncoder = new TextEncoder();

function utf8ByteLength(text: string): number {
  return textEncoder.encode(text).length;
}

function formatBytesCompact(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function formatUpdatedAt(iso: string): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return iso;
  try {
    return new Intl.DateTimeFormat(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(new Date(parsed));
  } catch {
    return iso;
  }
}

type EditorMode =
  | { readonly kind: "list" }
  | { readonly kind: "create" }
  | { readonly kind: "edit"; readonly slug: BotPlaybookSlug };

interface EditDraft {
  readonly slug: BotPlaybookSlug;
  readonly baseline: string;
  readonly content: string;
}

export function BotInspectorPlaybooks({
  environmentId,
  bot,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: BotProfile;
}) {
  const [mode, setMode] = useState<EditorMode>({ kind: "list" });
  const [newSlug, setNewSlug] = useState("");
  const [createContent, setCreateContent] = useState("");
  const [editDraft, setEditDraft] = useState<EditDraft | null>(null);
  const [inlineError, setInlineError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const listQuery = useEnvironmentQuery(
    botPlatformEnvironment.playbooksList({
      environmentId,
      input: { botId: bot.id },
    }),
  );

  const selectedSlug = mode.kind === "edit" ? mode.slug : null;
  const readQuery = useEnvironmentQuery(
    selectedSlug !== null
      ? botPlatformEnvironment.playbooksRead({
          environmentId,
          input: { botId: bot.id, slug: selectedSlug },
        })
      : null,
  );

  const canSave = useAtomValue(botPlatformEnvironment.playbooksSave.permissionAtom(environmentId));
  const canDelete = useAtomValue(
    botPlatformEnvironment.playbooksDelete.permissionAtom(environmentId),
  );
  const savePlaybook = useAtomCommand(botPlatformEnvironment.playbooksSave, {
    reportFailure: false,
  });
  const deletePlaybook = useAtomCommand(botPlatformEnvironment.playbooksDelete, {
    reportFailure: false,
  });

  const loadedPlaybook =
    mode.kind === "edit" && readQuery.data?.playbook.slug === mode.slug
      ? readQuery.data.playbook
      : null;
  const activeEditDraft = mode.kind === "edit" && editDraft?.slug === mode.slug ? editDraft : null;
  const editContent = activeEditDraft?.content ?? loadedPlaybook?.content ?? "";
  const isDirty = activeEditDraft !== null && activeEditDraft.content !== activeEditDraft.baseline;
  const hasExternalUpdate =
    loadedPlaybook !== null &&
    activeEditDraft !== null &&
    isDirty &&
    loadedPlaybook.content !== activeEditDraft.baseline;

  const activeContent = mode.kind === "create" ? createContent : editContent;
  const draftBytes = utf8ByteLength(activeContent);
  const overByteCap = draftBytes > BOT_PLAYBOOK_MAX_BYTES;
  const maxBytesLabel = formatBytesCompact(BOT_PLAYBOOK_MAX_BYTES);

  const openList = () => {
    setMode({ kind: "list" });
    setNewSlug("");
    setCreateContent("");
    setEditDraft(null);
    setInlineError(null);
  };

  const openCreate = () => {
    setMode({ kind: "create" });
    setNewSlug("");
    setCreateContent("# ");
    setEditDraft(null);
    setInlineError(null);
  };

  const openEdit = (slug: BotPlaybookSlug) => {
    setMode({ kind: "edit", slug });
    setEditDraft(null);
    setInlineError(null);
  };

  const handleCreate = async () => {
    if (!canSave || busy) return;
    const normalizedSlug = newSlug.trim();
    if (!BOT_PLAYBOOK_SLUG_PATTERN.test(normalizedSlug)) {
      setInlineError(
        "Slug must be 1–64 lowercase letters, numbers, hyphens, or underscores, starting with a letter or number.",
      );
      return;
    }
    if (overByteCap) {
      setInlineError(
        `Playbook exceeds the ${maxBytesLabel} limit (${formatBytesCompact(draftBytes)}).`,
      );
      return;
    }
    setInlineError(null);
    setBusy(true);
    const result = await savePlaybook({
      environmentId,
      input: {
        botId: bot.id,
        slug: normalizedSlug as BotPlaybookSlug,
        content: createContent,
      },
    });
    setBusy(false);
    if (result._tag !== "Success") {
      setInlineError(formatEnvironmentQueryError(result.cause));
      return;
    }
    const created = result.value.playbook;
    setMode({ kind: "edit", slug: created.slug });
    setCreateContent("");
    setEditDraft(null);
    setNewSlug("");
    toastManager.add({
      type: "success",
      title: "Playbook created",
      description: created.title,
    });
  };

  const handleSaveEdit = async () => {
    if (mode.kind !== "edit" || !canSave || busy) return;
    if (overByteCap) {
      setInlineError(
        `Playbook exceeds the ${maxBytesLabel} limit (${formatBytesCompact(draftBytes)}).`,
      );
      return;
    }
    setInlineError(null);
    setBusy(true);
    const result = await savePlaybook({
      environmentId,
      input: {
        botId: bot.id,
        slug: mode.slug,
        content: editContent,
      },
    });
    setBusy(false);
    if (result._tag !== "Success") {
      setInlineError(formatEnvironmentQueryError(result.cause));
      return;
    }
    setEditDraft(null);
    toastManager.add({
      type: "success",
      title: "Playbook saved",
      description: result.value.playbook.title,
    });
  };

  const handleDelete = async (slug: BotPlaybookSlug, title: string) => {
    if (!canDelete || busy) return;
    const confirmed = await (requestConfirmDialog(
      `Delete playbook "${title}" (${slug}.md)? This cannot be undone.`,
      { variant: "destructive" },
    ) ?? Promise.resolve(false));
    if (!confirmed) return;
    setInlineError(null);
    setBusy(true);
    const result = await deletePlaybook({
      environmentId,
      input: { botId: bot.id, slug },
    });
    setBusy(false);
    if (result._tag !== "Success") {
      setInlineError(formatEnvironmentQueryError(result.cause));
      return;
    }
    toastManager.add({
      type: "success",
      title: "Playbook deleted",
      description: title,
    });
    if (mode.kind === "edit" && mode.slug === slug) {
      openList();
    }
  };

  const playbooks = listQuery.data?.playbooks ?? [];
  const summary =
    listQuery.data === null
      ? "Loading…"
      : playbooks.length === 1
        ? "1 playbook"
        : `${playbooks.length} playbooks`;
  const withSection = (body: ReactNode) => (
    <BotInspectorSection title={"Playbooks"} summary={summary}>
      {body}
    </BotInspectorSection>
  );

  if (mode.kind === "create") {
    const trimmedSlug = newSlug.trim();
    const slugInvalid = trimmedSlug.length > 0 && !BOT_PLAYBOOK_SLUG_PATTERN.test(trimmedSlug);
    return withSection(
      <form
        className="flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void handleCreate();
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <Button size="xs" variant="ghost-muted" type="button" onClick={openList}>
            <ArrowLeftIcon />
            Back
          </Button>
          <span className="text-2xs font-medium text-muted-foreground">New playbook</span>
        </div>
        <div className="flex flex-col gap-1">
          <Input
            autoFocus
            aria-label={"Playbook slug"}
            placeholder={"release-checklist"}
            value={newSlug}
            maxLength={64}
            onChange={(event) => {
              setNewSlug(event.target.value);
              if (inlineError !== null) setInlineError(null);
            }}
          />
          <p
            className={slugInvalid ? "text-2xs text-destructive" : "text-2xs text-muted-foreground"}
          >
            {slugInvalid
              ? "Use 1–64 lowercase letters, numbers, hyphens, or underscores (must start with a letter or number)."
              : "Saved as playbooks/<slug>.md · lowercase letters, numbers, - or _."}
          </p>
        </div>
        <Textarea
          aria-label={"Playbook Markdown content"}
          size="sm"
          rows={8}
          placeholder={"# Release Checklist\n\n1. Verify CI checks are green.\n2. Deploy canary."}
          value={createContent}
          onChange={(event) => {
            setCreateContent(event.target.value);
            if (inlineError !== null) setInlineError(null);
          }}
        />
        <div className="flex items-center justify-between gap-2 text-2xs">
          <span className={overByteCap ? "font-medium text-destructive" : "text-muted-foreground"}>
            {`${formatBytesCompact(draftBytes)} / ${maxBytesLabel}`}
          </span>
          <div className="flex items-center gap-1">
            <Button size="xs" variant="ghost" type="button" disabled={busy} onClick={openList}>
              Cancel
            </Button>
            <Button
              size="xs"
              type="submit"
              disabled={busy || !canSave || trimmedSlug.length === 0 || slugInvalid || overByteCap}
            >
              Create
            </Button>
          </div>
        </div>
        {inlineError !== null ? (
          <p className="text-2xs text-destructive" role="alert">
            {inlineError}
          </p>
        ) : null}
      </form>,
    );
  }

  if (mode.kind === "edit") {
    const title = loadedPlaybook?.title ?? mode.slug;
    const isInitialLoad =
      loadedPlaybook === null &&
      activeEditDraft === null &&
      readQuery.isPending &&
      readQuery.error === null;
    return withSection(
      <form
        className="flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void handleSaveEdit();
        }}
      >
        <div className="flex items-center gap-1">
          <Button size="xs" variant="ghost-muted" type="button" onClick={openList}>
            <ArrowLeftIcon />
            Back
          </Button>
          <span className="min-w-0 flex-1 truncate font-mono text-2xs text-muted-foreground">
            {`${mode.slug}.md`}
          </span>
          {canDelete ? (
            <Button
              size="icon-xs"
              variant="ghost-destructive"
              type="button"
              disabled={busy}
              aria-label={`Delete playbook ${title}`}
              onClick={() => void handleDelete(mode.slug, title)}
            >
              <Trash2Icon />
            </Button>
          ) : null}
        </div>
        {loadedPlaybook !== null ? (
          <div className="flex items-center justify-between gap-2 text-2xs text-muted-foreground">
            <span className="min-w-0 truncate font-medium text-foreground">{title}</span>
            <span className="shrink-0">{formatUpdatedAt(loadedPlaybook.updatedAt)}</span>
          </div>
        ) : null}
        {hasExternalUpdate && loadedPlaybook !== null ? (
          <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-muted/40 px-2 py-1 text-2xs text-muted-foreground">
            <span>Updated externally.</span>
            <Button
              size="micro"
              variant="ghost"
              type="button"
              onClick={() => {
                setEditDraft(null);
                setInlineError(null);
              }}
            >
              <RotateCcwIcon />
              Reload latest
            </Button>
          </div>
        ) : null}
        {isInitialLoad ? (
          <p className="text-xs text-muted-foreground">Loading playbook…</p>
        ) : readQuery.error !== null && loadedPlaybook === null && activeEditDraft === null ? (
          <p className="text-2xs text-destructive" role="alert">
            {readQuery.error}
          </p>
        ) : (
          <>
            <Textarea
              aria-label={`Edit playbook ${mode.slug}`}
              size="sm"
              rows={10}
              readOnly={!canSave}
              value={editContent}
              onChange={(event) => {
                const baseline = activeEditDraft?.baseline ?? loadedPlaybook?.content ?? "";
                setEditDraft({
                  slug: mode.slug,
                  baseline,
                  content: event.target.value,
                });
                if (inlineError !== null) setInlineError(null);
              }}
            />
            <div className="flex items-center justify-between gap-2 text-2xs">
              <span
                className={overByteCap ? "font-medium text-destructive" : "text-muted-foreground"}
              >
                {`${formatBytesCompact(draftBytes)} / ${maxBytesLabel}`}
              </span>
              {canSave ? (
                <div className="flex items-center gap-1">
                  {isDirty ? (
                    <Button
                      size="xs"
                      variant="ghost"
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setEditDraft(null);
                        setInlineError(null);
                      }}
                    >
                      Discard
                    </Button>
                  ) : null}
                  <Button size="xs" type="submit" disabled={busy || !isDirty || overByteCap}>
                    Save
                  </Button>
                </div>
              ) : null}
            </div>
          </>
        )}
        {inlineError !== null ? (
          <p className="text-2xs text-destructive" role="alert">
            {inlineError}
          </p>
        ) : null}
      </form>,
    );
  }

  return withSection(
    <div className="flex flex-col gap-2">
      {listQuery.error !== null ? (
        <p className="text-2xs text-destructive" role="alert">
          {listQuery.error}
        </p>
      ) : null}
      {inlineError !== null ? (
        <p className="text-2xs text-destructive" role="alert">
          {inlineError}
        </p>
      ) : null}
      {playbooks.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {listQuery.isPending
            ? "Loading playbooks…"
            : `${bot.name} has no playbooks yet. Store SOPs and checklists as Markdown (up to ${maxBytesLabel} each).`}
        </p>
      ) : (
        <ul className="-mx-3 divide-y divide-border">
          {playbooks.map((playbook) => (
            <li
              key={playbook.slug}
              className="flex items-start gap-1.5 px-3 py-2 transition-colors hover:bg-muted/40"
            >
              <button
                type="button"
                className="flex min-w-0 flex-1 flex-col gap-0.5 text-left"
                onClick={() => openEdit(playbook.slug)}
              >
                <div className="flex items-center gap-1.5">
                  <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 truncate text-xs font-medium text-foreground">
                    {playbook.title}
                  </span>
                </div>
                {playbook.excerpt.length > 0 ? (
                  <p className="line-clamp-1 text-2xs text-muted-foreground">{playbook.excerpt}</p>
                ) : null}
                <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-2xs text-muted-foreground">
                  <span className="font-mono">{playbook.slug}</span>
                  <span>·</span>
                  <span>{formatBytesCompact(playbook.sizeBytes)}</span>
                  <span>·</span>
                  <span>{formatUpdatedAt(playbook.updatedAt)}</span>
                </div>
              </button>
              {canDelete ? (
                <Button
                  size="icon-xs"
                  variant="ghost-destructive"
                  type="button"
                  disabled={busy}
                  aria-label={`Delete playbook ${playbook.title}`}
                  onClick={() => void handleDelete(playbook.slug, playbook.title)}
                >
                  <Trash2Icon />
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {canSave ? (
        <div className="flex justify-end">
          <Button size="xs" variant="outline" type="button" onClick={openCreate}>
            <PlusIcon />
            New playbook
          </Button>
        </div>
      ) : null}
    </div>,
  );
}
