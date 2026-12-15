import { useState, type ReactNode } from "react";
import { Check, ChevronDown } from "@/icons.tsx";
import {
  conductorModelLabel,
  conductorModels,
  conductorProvider,
  isTestedModel,
  modelsByName,
  providerId,
  type ConductorModelId,
  type ConductorProvider,
} from "@shared/models.ts";
import { roleLabel } from "@shared/agent-setup.ts";
import { useEndpointModels } from "@/endpoint-models.ts";
import { ProviderLogo } from "@/provider-logos.tsx";
import type { ProviderStatus } from "@/settings-dialog.tsx";
import { Popover } from "./popover.tsx";
import "./agent-setup-picker.css";

const providerNames = {
  codex: "ChatGPT (Codex)",
  anthropic: "Claude",
  "opencode-go": "OpenCode Go",
} as const satisfies Record<Exclude<ConductorProvider, "endpoint">, string>;
const listedProviders = Object.keys(providerNames) as (keyof typeof providerNames)[];

/** An endpoint goes by the name the person gave it. */
export const providerName = (id: string): string =>
  providerNames[id as keyof typeof providerNames] ?? id;

/** Codex uses its own login; the others need a key or an address saved in Settings. */
export function connected(id: string, providers: ProviderStatus): boolean {
  if (id === "codex") return true;
  if (id === "anthropic") return providers.anthropic;
  if (id === "opencode-go") return providers.opencodeGo;
  return providers.endpoints.some(({ name }) => name === id);
}

/** An endpoint such as OpenRouter has hundreds; the search finds the rest. */
const shownAtOnce = 40;

/** A role's model: a listed one, one the person's own server has, or any other by its name. */
export function ModelMenu({
  label,
  work,
  value,
  providers,
  onChange,
}: {
  label: string;
  /** What the role does with it: "Building". */
  work: string;
  value: ConductorModelId;
  providers: ProviderStatus;
  onChange(model: ConductorModelId): void;
}) {
  const provider = providerId(value);
  return (
    <Popover
      label={label}
      className="setup-search-menu"
      trigger={({ ref, open, id, toggle }) => (
        <button
          ref={ref}
          type="button"
          className="setup-model-button"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={id}
          aria-label={`${label}: ${conductorModelLabel(value)}`}
          title={
            isTestedModel(value)
              ? undefined
              : `${value}\nCatKit hasn’t tested this model. ${work} needs vision and tool calling.`
          }
          onClick={toggle}
        >
          <ProviderLogo provider={conductorProvider(value)} name={providerName(provider)} />
          <span>{roleLabel({ model: value })}</span>
          <ChevronDown size={14} aria-hidden="true" />
        </button>
      )}
    >
      {(close) => (
        <ModelChoices
          label={label}
          value={value}
          providers={providers}
          onChoose={(model) => {
            onChange(model);
            close();
          }}
        />
      )}
    </Popover>
  );
}

/** What to know about a role's model before using it; nothing for a tested and connected one. */
export function ModelHint({
  value,
  work,
  providers,
}: {
  value: ConductorModelId;
  work: string;
  providers: ProviderStatus;
}) {
  const provider = providerId(value);
  if (!connected(provider, providers))
    return (
      <span className="setup-hint">
        Connect {providerName(provider)} in Settings → Connections to use this model.
      </span>
    );
  if (isTestedModel(value)) return null;
  return (
    <span className="setup-hint">
      CatKit hasn’t tested this model. {work} needs vision and tool calling.
    </span>
  );
}

/** The same function every time, so a row is brought into view only when it appears. */
const reveal = (row: HTMLElement | null) => row?.scrollIntoView({ block: "center" });

function ModelChoices({
  label,
  value,
  providers,
  onChoose,
}: {
  label: string;
  value: ConductorModelId;
  providers: ProviderStatus;
  onChoose(model: ConductorModelId): void;
}) {
  const { endpoints } = providers;
  const answers = useEndpointModels(endpoints);
  const [search, setSearch] = useState("");
  const text = search.trim();
  const matches = (...names: string[]) =>
    names.some((name) => name.toLowerCase().includes(text.toLowerCase()));

  const option = (model: ConductorModelId, name: string, disabled = false) => (
    <button
      key={model}
      ref={model === value ? reveal : undefined}
      type="button"
      role="option"
      aria-selected={model === value}
      disabled={disabled}
      onClick={() => onChoose(model)}
    >
      <span title={model}>{name}</span>
      {model === value && <Check size={15} aria-hidden="true" />}
    </button>
  );

  const listed = (provider: (typeof listedProviders)[number]) => {
    const ready = connected(provider, providers);
    const models = conductorModels.filter(
      (item) => item.provider === provider && matches(item.label, item.id),
    );
    if (!models.length) return null;
    return (
      <ModelGroup
        key={provider}
        provider={provider}
        note={ready ? undefined : "connect in Settings"}
      >
        {models.map((item) => option(item.id, item.label, !ready))}
      </ModelGroup>
    );
  };

  const served = endpoints.flatMap(({ name }) =>
    (answers[name]?.models ?? []).map((model) => `${name}/${model}`),
  );
  const names = endpoints.map(({ name }) => name);
  // Before anything is typed, the model in use still has its row.
  const byName = (text ? modelsByName(text, names) : [value]).filter(
    (model) => !isTestedModel(model) && !served.includes(model),
  );

  return (
    <>
      <input
        className="setup-search-field"
        type="search"
        aria-label="Search, or type any model’s name"
        placeholder="Search, or type any model’s name"
        autoFocus
        value={search}
        onChange={(event) => setSearch(event.target.value)}
      />
      <div className="setup-model-list" role="listbox" aria-label={label}>
        {listedProviders.filter((provider) => connected(provider, providers)).map(listed)}
        {endpoints.map(({ name }) => {
          const { models, error } = answers[name] ?? {};
          const found = models?.filter((model) => matches(`${name}/${model}`)) ?? [];
          if (text && !found.length) return null;
          return (
            <ModelGroup key={name} provider={name} note="not tested by CatKit">
              {found.slice(0, shownAtOnce).map((model) => option(`${name}/${model}`, model))}
              {found.length > shownAtOnce && (
                <p>{found.length - shownAtOnce} more; type to find them.</p>
              )}
              {!found.length && <p>{error ?? (models ? "It lists no models." : "Asking it…")}</p>}
            </ModelGroup>
          );
        })}
        {listedProviders.filter((provider) => !connected(provider, providers)).map(listed)}
        {byName.length > 0 && (
          <div role="group" aria-label="By name">
            <div className="setup-menu-heading">By name, not tested by CatKit</div>
            {byName.map((model) => option(model, model, !connected(providerId(model), providers)))}
          </div>
        )}
        {!text && (
          <p>
            Type the name of any other model. Add Ollama, LM Studio or another server of your own in
            Settings → Connections.
          </p>
        )}
      </div>
    </>
  );
}

function ModelGroup({
  provider,
  note,
  children,
}: {
  provider: string;
  note: string | undefined;
  children: ReactNode;
}) {
  const logo = provider in providerNames ? (provider as ConductorProvider) : "endpoint";
  return (
    <div role="group" aria-label={providerName(provider)}>
      <div className="setup-menu-heading">
        <ProviderLogo provider={logo} />
        {note ? `${providerName(provider)}, ${note}` : providerName(provider)}
      </div>
      {children}
    </div>
  );
}
