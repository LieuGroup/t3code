import { useAtomValue } from "@effect/atom-react";
import {
  BOT_PLAYBOOK_MAX_BYTES,
  BOT_PLAYBOOK_SLUG_PATTERN,
  type BotPlaybookSlug,
  type BotProfile,
  type EnvironmentId,
} from "@t3tools/contracts";
import { useState, type ReactNode } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { RelativeTime } from "../../components/RelativeTime";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { confirm } from "../../components/ui/Dialog";
import { Sheet } from "../../components/ui/Sheet";
import { botPlatformEnvironment } from "../../state/botPlatform";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { botCommandError } from "./use-bot-platform";

const COMMAND_OPTIONS = { reportFailure: false } as const;

const SLUG_RULE =
  "Use 1–64 lowercase letters, numbers, hyphens, or underscores (must start with a letter or number).";

// Built on first use: the mobile runtime installs its text encoder after module evaluation.
let utf8Encoder: TextEncoder | null = null;

function utf8ByteLength(text: string): number {
  utf8Encoder ??= new TextEncoder();
  return utf8Encoder.encode(text).byteLength;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function SheetBody(props: { readonly children: ReactNode }) {
  const insets = useSafeAreaInsets();
  return (
    <ScrollView
      className="flex-1 bg-sheet-solid"
      contentInsetAdjustmentBehavior="automatic"
      contentContainerClassName="gap-4 p-5"
      contentContainerStyle={{ paddingBottom: insets.bottom + 20 }}
      keyboardShouldPersistTaps="handled"
    >
      {props.children}
    </ScrollView>
  );
}

function FieldLabel(props: { readonly children: string }) {
  return (
    <Text className="px-1 font-t3-medium text-xs text-foreground-muted">{props.children}</Text>
  );
}

/** Writes a new playbook: a validated slug and its Markdown body, saved as playbooks/<slug>.md. */
function CreatePlaybookSheet(props: {
  readonly environmentId: EnvironmentId;
  readonly bot: BotProfile;
  readonly onClose: () => void;
  readonly onCreated: (slug: BotPlaybookSlug) => void;
}) {
  const save = useAtomCommand(botPlatformEnvironment.playbooksSave, COMMAND_OPTIONS);
  const canSave = useAtomValue(
    botPlatformEnvironment.playbooksSave.permissionAtom(props.environmentId),
  );
  const [slug, setSlug] = useState("");
  const [content, setContent] = useState("# ");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const trimmedSlug = slug.trim();
  const slugInvalid = trimmedSlug.length > 0 && !BOT_PLAYBOOK_SLUG_PATTERN.test(trimmedSlug);
  const bytes = utf8ByteLength(content);
  const overByteCap = bytes > BOT_PLAYBOOK_MAX_BYTES;
  const submit = async () => {
    if (!canSave || busy) return;
    if (!BOT_PLAYBOOK_SLUG_PATTERN.test(trimmedSlug)) {
      setError(SLUG_RULE);
      return;
    }
    if (overByteCap) {
      setError(`Playbook exceeds the ${formatBytes(BOT_PLAYBOOK_MAX_BYTES)} limit.`);
      return;
    }
    setBusy(true);
    setError(null);
    const result = await save({
      environmentId: props.environmentId,
      input: { botId: props.bot.id, slug: trimmedSlug as BotPlaybookSlug, content },
    });
    setBusy(false);
    if (result._tag === "Success") props.onCreated(result.value.playbook.slug);
    else setError(botCommandError(result));
  };
  return (
    <Sheet title={"New playbook"} onClose={props.onClose} dismissDisabled={busy}>
      <SheetBody>
        <View className="gap-2">
          <FieldLabel>{"Slug"}</FieldLabel>
          <TextInput
            accessibilityLabel={"Playbook slug"}
            placeholder={"release-checklist"}
            value={slug}
            maxLength={64}
            autoCapitalize="none"
            autoCorrect={false}
            editable={!busy}
            onChangeText={(next) => {
              setSlug(next);
              if (error !== null) setError(null);
            }}
          />
          <Text
            className={`px-1 text-xs ${slugInvalid ? "text-danger-foreground" : "text-foreground-muted"}`}
          >
            {slugInvalid ? SLUG_RULE : "Saved as playbooks/<slug>.md."}
          </Text>
        </View>
        <View className="gap-2">
          <FieldLabel>{"Markdown"}</FieldLabel>
          <TextInput
            accessibilityLabel={"Playbook Markdown content"}
            placeholder={"# Release Checklist\n\n1. Verify CI checks are green.\n2. Deploy canary."}
            value={content}
            editable={!busy}
            multiline
            autoCapitalize="none"
            autoCorrect={false}
            className="min-h-56 font-mono text-sm"
            textAlignVertical="top"
            onChangeText={(next) => {
              setContent(next);
              if (error !== null) setError(null);
            }}
          />
          <Text
            className={`px-1 text-xs ${overByteCap ? "text-danger-foreground" : "text-foreground-muted"}`}
          >
            {`${formatBytes(bytes)} / ${formatBytes(BOT_PLAYBOOK_MAX_BYTES)}`}
          </Text>
        </View>
        {error === null ? null : (
          <Text accessibilityRole="alert" className="px-1 text-sm text-danger-foreground">
            {error}
          </Text>
        )}
        <View className="flex-row gap-3">
          <View className="flex-1">
            <Button
              label={"Cancel"}
              tone="secondary"
              disabled={busy}
              onPress={props.onClose}
              fullWidth
            />
          </View>
          <View className="flex-1">
            <Button
              label={"Create"}
              tone="primary"
              loading={busy}
              disabled={busy || !canSave || trimmedSlug.length === 0 || slugInvalid || overByteCap}
              onPress={() => void submit()}
              fullWidth
            />
          </View>
        </View>
      </SheetBody>
    </Sheet>
  );
}

/** One playbook: its Markdown body, an editor over it, and a confirmed delete. */
function PlaybookSheet(props: {
  readonly environmentId: EnvironmentId;
  readonly bot: BotProfile;
  readonly slug: BotPlaybookSlug;
  readonly onClose: () => void;
  readonly onDeleted: () => void;
}) {
  const insets = useSafeAreaInsets();
  const read = useEnvironmentQuery(
    botPlatformEnvironment.playbooksRead({
      environmentId: props.environmentId,
      input: { botId: props.bot.id, slug: props.slug },
    }),
  );
  const save = useAtomCommand(botPlatformEnvironment.playbooksSave, COMMAND_OPTIONS);
  const remove = useAtomCommand(botPlatformEnvironment.playbooksDelete, COMMAND_OPTIONS);
  const canSave = useAtomValue(
    botPlatformEnvironment.playbooksSave.permissionAtom(props.environmentId),
  );
  const canDelete = useAtomValue(
    botPlatformEnvironment.playbooksDelete.permissionAtom(props.environmentId),
  );
  const [draft, setDraft] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const playbook = read.data?.playbook ?? null;
  const content = draft ?? playbook?.content ?? "";
  const dirty = draft !== null && draft !== (playbook?.content ?? "");
  const bytes = utf8ByteLength(content);
  const overByteCap = bytes > BOT_PLAYBOOK_MAX_BYTES;
  const title = playbook?.title ?? props.slug;
  const saveEdit = async () => {
    if (!canSave || busy || !dirty) return;
    if (overByteCap) {
      setError(`Playbook exceeds the ${formatBytes(BOT_PLAYBOOK_MAX_BYTES)} limit.`);
      return;
    }
    setBusy(true);
    setError(null);
    const result = await save({
      environmentId: props.environmentId,
      input: { botId: props.bot.id, slug: props.slug, content },
    });
    setBusy(false);
    if (result._tag === "Success") {
      setDraft(null);
      setEditing(false);
    } else setError(botCommandError(result));
  };
  const deletePlaybook = () => {
    if (!canDelete || busy) return;
    confirm({
      title: `Delete ${title}?`,
      message: `This removes playbooks/${props.slug}.md from the bot's workspace. It cannot be undone.`,
      confirmText: "Delete",
      destructive: true,
      onConfirm: () => {
        setBusy(true);
        setError(null);
        void remove({
          environmentId: props.environmentId,
          input: { botId: props.bot.id, slug: props.slug },
        }).then((result) => {
          setBusy(false);
          if (result._tag === "Success") props.onDeleted();
          else setError(botCommandError(result));
        });
      },
    });
  };
  return (
    <Sheet title={title} onClose={props.onClose} dismissDisabled={busy}>
      <ScrollView
        className="flex-1 bg-sheet-solid"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-4 p-5"
        contentContainerStyle={{ paddingBottom: insets.bottom + 20 }}
        keyboardShouldPersistTaps="handled"
      >
        <View className="flex-row items-center gap-2">
          <Text
            className="min-w-0 flex-1 font-mono text-xs text-foreground-muted"
            numberOfLines={1}
          >
            {`playbooks/${props.slug}.md`}
          </Text>
          {playbook === null ? null : (
            <Text className="text-xs text-foreground-muted">
              <RelativeTime timestamp={playbook.updatedAt} />
            </Text>
          )}
        </View>
        {read.error === null ? null : (
          <Text accessibilityRole="alert" className="px-1 text-sm text-danger-foreground">
            {read.error}
          </Text>
        )}
        {playbook === null ? (
          <Text className="px-1 text-sm text-foreground-muted">
            {read.isPending ? "Loading playbook…" : "This playbook is no longer there."}
          </Text>
        ) : editing ? (
          <View className="gap-2">
            <TextInput
              accessibilityLabel={`Edit playbook ${props.slug}`}
              value={content}
              editable={!busy && canSave}
              multiline
              autoCapitalize="none"
              autoCorrect={false}
              className="min-h-72 font-mono text-sm"
              textAlignVertical="top"
              onChangeText={(next) => {
                setDraft(next);
                if (error !== null) setError(null);
              }}
            />
            <Text
              className={`px-1 text-xs ${overByteCap ? "text-danger-foreground" : "text-foreground-muted"}`}
            >
              {`${formatBytes(bytes)} / ${formatBytes(BOT_PLAYBOOK_MAX_BYTES)}`}
            </Text>
          </View>
        ) : (
          <View className="rounded-2xl border border-border-subtle bg-grouped-card p-4">
            <Text selectable className="font-mono text-xs leading-5 text-foreground">
              {content}
            </Text>
          </View>
        )}
        {error === null ? null : (
          <Text accessibilityRole="alert" className="px-1 text-sm text-danger-foreground">
            {error}
          </Text>
        )}
        <View className="flex-row flex-wrap gap-3">
          {editing ? (
            <>
              <Button
                label={"Cancel"}
                tone="secondary"
                disabled={busy}
                onPress={() => {
                  setDraft(null);
                  setEditing(false);
                  setError(null);
                }}
              />
              <Button
                label={"Save"}
                tone="primary"
                loading={busy}
                disabled={busy || !dirty || overByteCap}
                onPress={() => void saveEdit()}
              />
            </>
          ) : (
            <Button
              label={"Edit"}
              icon="pencil"
              tone="secondary"
              disabled={busy || !canSave || playbook === null}
              onPress={() => setEditing(true)}
            />
          )}
          {canDelete ? (
            <Button
              label={"Delete"}
              icon="trash"
              tone="danger"
              loading={busy}
              disabled={busy}
              onPress={deletePlaybook}
            />
          ) : null}
        </View>
      </ScrollView>
    </Sheet>
  );
}

/**
 * A bot's playbooks: the SOPs and checklists it keeps as Markdown in its workspace. Rows open a
 * sheet to read, edit, or delete one; the section header opens the create sheet.
 */
export function BotPlaybooksPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly bot: BotProfile;
  /** Set by a section header that owns the "New playbook" button. */
  readonly creating?: boolean;
  readonly onCreatingChange?: (creating: boolean) => void;
}) {
  const [internalCreating, setInternalCreating] = useState(false);
  const [openSlug, setOpenSlug] = useState<BotPlaybookSlug | null>(null);
  const creating = props.creating ?? internalCreating;
  const setCreating = (next: boolean) => {
    props.onCreatingChange?.(next);
    setInternalCreating(next);
  };
  const list = useEnvironmentQuery(
    botPlatformEnvironment.playbooksList({
      environmentId: props.environmentId,
      input: { botId: props.bot.id },
    }),
  );
  const playbooks = list.data?.playbooks ?? [];
  return (
    <View className="gap-3">
      {list.error === null ? null : (
        <Text accessibilityRole="alert" className="px-1 text-sm text-danger-foreground">
          {list.error}
        </Text>
      )}
      {playbooks.length === 0 ? (
        <Text className="px-1 text-sm text-foreground-muted">
          {list.isPending
            ? "Loading playbooks…"
            : `${props.bot.name} has no playbooks yet. Store SOPs and checklists as Markdown (up to ${formatBytes(BOT_PLAYBOOK_MAX_BYTES)} each).`}
        </Text>
      ) : (
        <View className="overflow-hidden rounded-2xl border border-border-subtle bg-grouped-card">
          {playbooks.map((playbook, index) => (
            <Pressable
              key={playbook.slug}
              accessibilityRole="button"
              accessibilityLabel={`${playbook.title}, ${playbook.slug}`}
              onPress={() => setOpenSlug(playbook.slug)}
              className={`gap-1 px-4 py-3 active:bg-subtle ${
                index === 0 ? "" : "border-t border-border-subtle"
              }`}
            >
              <View className="flex-row items-center gap-2">
                <SymbolView
                  name="doc.text"
                  size={16}
                  tintColorClassName="accent-foreground-muted"
                  type="monochrome"
                />
                <Text
                  className="min-w-0 flex-1 font-t3-medium text-sm text-foreground"
                  numberOfLines={1}
                >
                  {playbook.title}
                </Text>
              </View>
              <View className="flex-row items-center gap-1.5 pl-6">
                <Text className="font-mono text-xs text-foreground-muted" numberOfLines={1}>
                  {playbook.slug}
                </Text>
                <Text className="text-xs text-foreground-muted">{"·"}</Text>
                <Text className="text-xs text-foreground-muted">
                  <RelativeTime timestamp={playbook.updatedAt} />
                </Text>
              </View>
            </Pressable>
          ))}
        </View>
      )}
      {props.creating === undefined ? (
        <Button
          label={"New playbook"}
          icon="plus"
          tone="secondary"
          size="compact"
          onPress={() => setCreating(true)}
        />
      ) : null}
      {creating ? (
        <CreatePlaybookSheet
          environmentId={props.environmentId}
          bot={props.bot}
          onClose={() => setCreating(false)}
          onCreated={(slug) => {
            setCreating(false);
            setOpenSlug(slug);
          }}
        />
      ) : null}
      {openSlug === null ? null : (
        <PlaybookSheet
          key={openSlug}
          environmentId={props.environmentId}
          bot={props.bot}
          slug={openSlug}
          onClose={() => setOpenSlug(null)}
          onDeleted={() => setOpenSlug(null)}
        />
      )}
    </View>
  );
}
