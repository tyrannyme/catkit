import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown, FastForward, SlidersHorizontal, Trash2, X } from "@/icons.tsx";
import {
  builtInSetups,
  defaultRoles,
  parseRoles,
  parseSetups,
  researchModels,
  roleChoice,
  roleLabel,
  rolesProviders,
  sameRoles,
  type AgentRoles,
  type AgentSetup,
  type ResearchProvider,
  type RoleChoice,
} from "@shared/agent-setup.ts";
import {
  conductorModelLabel,
  conductorProvider,
  knownConductorModel,
  type ConductorModelId,
  type ConductorProvider,
} from "@shared/models.ts";
import type { ImageModelInfo } from "@shared/image-models.ts";
import { recommendedReasoning } from "@shared/reasoning.ts";
import type { ProviderStatus } from "@/settings-dialog.tsx";
import { ProviderLogo } from "@/provider-logos.tsx";
import { EffortPicker } from "@/effort-picker.tsx";
import { connected, ModelHint, ModelMenu, providerName } from "@/model-menu.tsx";
import { Popover } from "./popover.tsx";
import "./agent-setup-picker.css";

const rolesKey = "catkit.agent-roles";
const setupsKey = "catkit.agent-setups";

function readStorage(key: string): unknown {
  try {
    const text = localStorage.getItem(key);
    return text ? JSON.parse(text) : undefined;
  } catch {
    return undefined;
  }
}

function writeStorage(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // The choice still works for this session when browser storage is unavailable.
  }
}

/** Roles saved before setups existed: the chosen chat model and its provider's effort. */
function earlierRoles(): AgentRoles {
  try {
    const model = knownConductorModel(localStorage.getItem("catkit.conductor-model"));
    if (!model) return defaultRoles;
    const effort = localStorage.getItem(`catkit.reasoning:${conductorProvider(model)}`);
    return { ...defaultRoles, builder: roleChoice(model, effort) };
  } catch {
    return defaultRoles;
  }
}

/** A conversation's own roles; absent for one not opened since each kept its own. */
export function conversationRoles(conversation: string): AgentRoles | undefined {
  const saved = readStorage(`${rolesKey}:${conversation}`);
  return saved ? parseRoles(saved) : undefined;
}

/** A conversation's roles as saved, else the roles chosen last anywhere, else the earlier choice. */
export function savedRoles(conversation: string): AgentRoles {
  const saved = readStorage(`${rolesKey}:${conversation}`) ?? readStorage(rolesKey);
  return saved ? parseRoles(saved) : earlierRoles();
}

/**
 * A conversation's roles and the user's saved setups, kept in browser storage. Each
 * conversation keeps its own roles, so changing one doesn't change what another
 * sends next; a new conversation starts with the roles chosen last anywhere.
 */
export function useAgentSetup(conversation: string) {
  const conversationKey = `${rolesKey}:${conversation}`;
  const [roles, setRolesState] = useState<AgentRoles>(() => savedRoles(conversation));
  const [saved, setSaved] = useState<AgentSetup[]>(() => parseSetups(readStorage(setupsKey)));
  // The seed is the conversation's own from now on, so a setup chosen in another
  // conversation later doesn't change what this one sends when it comes back.
  useEffect(() => {
    if (readStorage(conversationKey) === undefined) writeStorage(conversationKey, roles);
  }, [conversationKey]);
  const setRoles = (next: AgentRoles) => {
    setRolesState(next);
    writeStorage(conversationKey, next);
    writeStorage(rolesKey, next);
  };
  const setSetups = (next: AgentSetup[]) => {
    setSaved(next);
    writeStorage(setupsKey, next);
  };
  return {
    roles,
    setRoles,
    saved,
    /** Saves the active roles; a setup with the same name is replaced. */
    save(name: string) {
      const trimmed = name.trim().slice(0, 40);
      if (!trimmed) return;
      const same = saved.find((item) => item.name.toLowerCase() === trimmed.toLowerCase());
      const setup = { id: same?.id ?? `user-${crypto.randomUUID()}`, name: trimmed, roles };
      setSetups(same ? saved.map((item) => (item === same ? setup : item)) : [...saved, setup]);
    },
    remove(id: string) {
      setSetups(saved.filter((item) => item.id !== id));
    },
  };
}

export type AgentSetupState = ReturnType<typeof useAgentSetup>;

function roleSummary(roles: AgentRoles): string {
  const builder = roleLabel(roles.builder);
  const reviewer = roleLabel(roles.reviewer);
  return builder === reviewer
    ? `${builder} builds and reviews`
    : `${builder} builds · ${reviewer} reviews`;
}

/**
 * The composer's agent control: a quick list of setups (named role configurations)
 * and an Advanced sheet above the composer that edits every role.
 */
export function AgentSetupPicker({
  setup,
  providers,
}: {
  setup: AgentSetupState;
  providers: ProviderStatus;
}) {
  const { roles, saved } = setup;
  const [advanced, setAdvanced] = useState(false);
  // Saved setups first, so a saved copy of a built-in shows under its own name.
  const setups = [...saved, ...builtInSetups];
  const active = setups.find((item) => sameRoles(item.roles, roles));
  const builderProvider = conductorProvider(roles.builder.model);
  const title = `Builder: ${roleLabel(roles.builder)}${roles.builder.reasoning ? ` (${roles.builder.reasoning})` : ""}\nReviewer: ${roles.skipReview ? "skipped" : roleLabel(roles.reviewer)}\nWeb research: ${conductorModelLabel(researchModels[roles.research])}\nConcept images: ${roles.images.model}`;

  return (
    <>
      <Popover
        role="menu"
        label="Agent setup"
        className="setup-menu"
        trigger={({ ref, open, id, toggle }) => (
          <button
            ref={ref}
            type="button"
            className="setup-trigger"
            aria-haspopup="menu"
            aria-expanded={open || advanced}
            aria-controls={id}
            aria-label={`Agent setup: ${active?.name ?? `Custom, ${roleLabel(roles.builder)}`}${roles.skipReview ? ", review skipped" : ""}`}
            title={title}
            onClick={toggle}
          >
            <ProviderLogo provider={builderProvider} />
            <span>{active?.name ?? roleLabel(roles.builder)}</span>
            {roles.skipReview && <FastForward size={13} aria-hidden="true" />}
            <ChevronDown size={14} aria-hidden="true" />
          </button>
        )}
      >
        {(close) => (
          <>
            <div className="setup-menu-heading">Agent setup</div>
            {!active && (
              <SetupOption
                name="Custom"
                detail={roleSummary(roles)}
                provider={builderProvider}
                checked
                onSelect={() => {
                  close();
                  setAdvanced(true);
                }}
              />
            )}
            {setups.map((item) => {
              const missing = [...rolesProviders(item.roles)].filter(
                (provider) => !connected(provider, providers),
              );
              return (
                <SetupOption
                  key={item.id}
                  name={item.name}
                  detail={
                    missing.length
                      ? `Connect ${missing.map(providerName).join(" and ")} in Settings`
                      : roleSummary(item.roles)
                  }
                  provider={conductorProvider(item.roles.builder.model)}
                  checked={item === active}
                  disabled={missing.length > 0}
                  onSelect={() => {
                    // Skipping review and the image model are the user's own choices and stay
                    // when the setup changes.
                    setup.setRoles({
                      ...item.roles,
                      skipReview: setup.roles.skipReview,
                      images: setup.roles.images,
                    });
                    close();
                  }}
                />
              );
            })}
            <div className="setup-menu-separator" role="separator" />
            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={roles.skipReview}
              className="setup-option setup-skip"
              onClick={() => {
                setup.setRoles({ ...roles, skipReview: !roles.skipReview });
                close();
              }}
            >
              <FastForward size={14} aria-hidden="true" />
              <span>
                <strong>Skip review</strong>
                <small>Ready once CatKit’s checks pass, no reviewer</small>
              </span>
              {roles.skipReview && <Check size={15} aria-hidden="true" />}
            </button>
            <button
              type="button"
              role="menuitem"
              className="setup-menu-advanced"
              onClick={() => {
                close();
                setAdvanced(true);
              }}
            >
              <SlidersHorizontal size={15} aria-hidden="true" />
              Advanced…
            </button>
          </>
        )}
      </Popover>
      {advanced && (
        <AdvancedSheet
          setup={setup}
          active={active}
          providers={providers}
          onClose={() => setAdvanced(false)}
        />
      )}
    </>
  );
}

function SetupOption({
  name,
  detail,
  provider,
  checked,
  disabled,
  onSelect,
}: {
  name: string;
  detail: string;
  provider: ConductorProvider;
  checked: boolean;
  disabled?: boolean;
  onSelect(): void;
}) {
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={checked}
      className="setup-option"
      disabled={disabled}
      onClick={onSelect}
    >
      <ProviderLogo provider={provider} />
      <span>
        <strong>{name}</strong>
        <small>{detail}</small>
      </span>
      {checked && <Check size={15} aria-hidden="true" />}
    </button>
  );
}

function AdvancedSheet({
  setup,
  active,
  providers,
  onClose,
}: {
  setup: AgentSetupState;
  active: AgentSetup | undefined;
  providers: ProviderStatus;
  onClose(): void;
}) {
  const { roles, setRoles } = setup;
  const sheet = useRef<HTMLElement>(null);
  const [name, setName] = useState("");
  const userSetup = active && setup.saved.includes(active) ? active : undefined;
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    // Clicks in a popover the sheet opened, such as the effort card, stay inside it.
    const inside = (target: EventTarget | null) =>
      target instanceof Element &&
      (sheet.current?.contains(target) ||
        target.closest(".popover-panel") ||
        target.closest(".setup-trigger"));
    const onPointer = (event: MouseEvent) => {
      if (!inside(event.target)) close.current();
    };
    const onKey = (event: KeyboardEvent) => {
      // An open popover closes first.
      if (event.key === "Escape" && !document.querySelector(".popover-panel")) close.current();
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, []);

  // Another provider's effort scale differs, so a new provider starts at its recommendation.
  const pickModel = (role: RoleChoice, model: ConductorModelId): RoleChoice =>
    roleChoice(
      model,
      conductorProvider(model) === conductorProvider(role.model) ? role.reasoning : undefined,
    );

  return (
    <section ref={sheet} className="setup-sheet" role="dialog" aria-label="Agent setup">
      <header>
        <strong>Agent setup</strong>
        <span>{active?.name ?? "Custom"}</span>
        <button type="button" aria-label="Close" title="Close" onClick={onClose}>
          <X size={15} />
        </button>
      </header>
      <SheetRow label="Builder" hint="Chats and builds">
        <div className="setup-controls">
          <ModelMenu
            label="Builder model"
            work="Building"
            value={roles.builder.model}
            providers={providers}
            onChange={(model) => setRoles({ ...roles, builder: pickModel(roles.builder, model) })}
          />
          <RoleEffort
            role={roles.builder}
            onChange={(builder) => setRoles({ ...roles, builder })}
          />
        </div>
        <ModelHint value={roles.builder.model} work="Building" providers={providers} />
      </SheetRow>
      <SheetRow label="Reviewer" hint="Checks models before ready">
        <div className="setup-controls">
          <ModelMenu
            label="Reviewer model"
            work="Reviewing"
            value={roles.reviewer.model}
            providers={providers}
            onChange={(model) => setRoles({ ...roles, reviewer: pickModel(roles.reviewer, model) })}
          />
          <RoleEffort
            role={roles.reviewer}
            onChange={(reviewer) => setRoles({ ...roles, reviewer })}
          />
        </div>
        <ModelHint value={roles.reviewer.model} work="Reviewing" providers={providers} />
        <div className="setup-fallback">
          <span id="setup-fallback-label">If the reviewer can’t run</span>
          <Segmented
            labelledBy="setup-fallback-label"
            value={roles.reviewUnavailable}
            options={[
              { value: "keep", label: "Keep in progress" },
              { value: "ready", label: "Mark ready" },
            ]}
            onChange={(reviewUnavailable) => setRoles({ ...roles, reviewUnavailable })}
          />
        </div>
      </SheetRow>
      <SheetRow label="Web research" hint="Searches with">
        <Segmented<ResearchProvider>
          label="Web research"
          value={roles.research}
          options={(["codex", "anthropic"] as const).map((provider) => ({
            value: provider,
            label: provider === "codex" ? "ChatGPT" : "Claude",
            icon: <ProviderLogo provider={provider} />,
            title: connected(provider, providers)
              ? `Searches with ${conductorModelLabel(researchModels[provider])}`
              : `Connect ${providerName(provider)} in Settings`,
            disabled: !connected(provider, providers),
          }))}
          onChange={(research) => setRoles({ ...roles, research })}
        />
      </SheetRow>
      <SheetRow label="Concept images" hint="Draws references">
        <ImageModelMenu
          value={roles.images.model}
          connected={providers.openrouter}
          onChange={(model) => setRoles({ ...roles, images: { model } })}
        />
      </SheetRow>
      <footer>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            setup.save(name);
            setName("");
          }}
        >
          <input
            aria-label="Setup name"
            placeholder={
              userSetup ? `Update “${userSetup.name}” or name a new setup` : "Name this setup"
            }
            maxLength={40}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          <button type="submit" disabled={!name.trim()}>
            Save
          </button>
        </form>
        {userSetup && (
          <button
            type="button"
            className="setup-delete"
            aria-label={`Delete setup ${userSetup.name}`}
            title={`Delete “${userSetup.name}”`}
            onClick={() => setup.remove(userSetup.id)}
          >
            <Trash2 size={15} />
          </button>
        )}
      </footer>
    </section>
  );
}

function SheetRow({ label, hint, children }: { label: string; hint: string; children: ReactNode }) {
  return (
    <div className="setup-row">
      <div className="setup-row-label">
        <strong>{label}</strong>
        <small>{hint}</small>
      </div>
      <div className="setup-row-body">{children}</div>
    </div>
  );
}

function RoleEffort({ role, onChange }: { role: RoleChoice; onChange(role: RoleChoice): void }) {
  return (
    <EffortPicker
      value={role.reasoning ?? "high"}
      recommended={recommendedReasoning[conductorProvider(role.model)]}
      onChange={(reasoning) => onChange({ ...role, reasoning })}
    />
  );
}

function Segmented<T extends string>({
  label,
  labelledBy,
  value,
  options,
  onChange,
}: {
  label?: string;
  labelledBy?: string;
  value: T;
  options: Array<{ value: T; label: string; icon?: ReactNode; title?: string; disabled?: boolean }>;
  onChange(value: T): void;
}) {
  return (
    <div
      className="setup-segmented"
      role="radiogroup"
      aria-label={label}
      aria-labelledby={labelledBy}
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={option.value === value}
          title={option.title}
          disabled={option.disabled}
          onClick={() => onChange(option.value)}
        >
          {option.icon}
          {option.label}
        </button>
      ))}
    </div>
  );
}

// Read once per app session; a failed read is forgotten so the next sheet retries.
let imageModelList: Promise<ImageModelInfo[]> | undefined;

export function useImageModels(enabled: boolean) {
  const [state, setState] = useState<{ models?: ImageModelInfo[]; failed?: boolean }>({});
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    imageModelList ??= window.catkit.imageModels().catch((cause: unknown) => {
      imageModelList = undefined;
      throw cause;
    });
    imageModelList.then(
      (models) => current && setState({ models }),
      () => current && setState({ failed: true }),
    );
    return () => {
      current = false;
    };
  }, [enabled]);
  return state;
}

export function referenceLabel(model: ImageModelInfo): string {
  if (!model.acceptsReferences) return "No references";
  if (!model.maxReferences) return "References";
  return `Up to ${model.maxReferences} ${model.maxReferences === 1 ? "reference" : "references"}`;
}

/** OpenRouter's image models, searchable; OpenRouter's list has no prices to show. */
export function ImageModelMenu({
  value,
  connected,
  onChange,
}: {
  value: string;
  connected: boolean;
  onChange(model: string): void;
}) {
  const { models, failed } = useImageModels(connected);
  const [search, setSearch] = useState("");
  const current = models?.find((item) => item.id === value);
  const query = search.trim().toLowerCase();
  const matches = models?.filter((item) => `${item.name} ${item.id}`.toLowerCase().includes(query));
  const hint = !connected
    ? "Connect OpenRouter in Settings → Connections to choose another model."
    : failed
      ? "Couldn’t load OpenRouter’s image models. Check OpenRouter in Settings → Connections."
      : models && !current
        ? "OpenRouter no longer lists this model; choose another."
        : current && !current.acceptsReferences
          ? "Doesn’t accept reference images, so concepts can’t match existing assets."
          : undefined;

  return (
    <>
      <Popover
        label="Concept image model"
        className="setup-search-menu"
        trigger={({ ref, open, id, toggle }) => (
          <button
            ref={ref}
            type="button"
            className="setup-model-button"
            aria-haspopup="dialog"
            aria-expanded={open}
            aria-controls={id}
            aria-label={`Concept image model: ${current?.name ?? value}`}
            title={value}
            disabled={!connected || failed}
            onClick={toggle}
          >
            <span>{current?.name ?? value}</span>
            <ChevronDown size={14} aria-hidden="true" />
          </button>
        )}
      >
        {(close) => (
          <>
            <input
              className="setup-search-field"
              type="search"
              aria-label="Search image models"
              placeholder="Search image models"
              autoFocus
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            <div className="setup-search-list" role="listbox" aria-label="Image models">
              {!matches ? (
                <p>Loading image models…</p>
              ) : matches.length ? (
                matches.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    role="option"
                    aria-selected={item.id === value}
                    onClick={() => {
                      onChange(item.id);
                      close();
                    }}
                  >
                    <span>
                      <strong>{item.name}</strong>
                      <small>{item.id}</small>
                    </span>
                    <em data-references={item.acceptsReferences}>{referenceLabel(item)}</em>
                    {item.id === value && <Check size={15} aria-hidden="true" />}
                  </button>
                ))
              ) : (
                <p>No image models match “{search.trim()}”.</p>
              )}
            </div>
          </>
        )}
      </Popover>
      {hint && <span className="setup-hint">{hint}</span>}
    </>
  );
}
